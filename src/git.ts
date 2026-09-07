import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { proseSegments, type DecisionCandidate, type DecisionKind } from "./decisions.js";

const run = promisify(execFile);

/**
 * git history as a decision source.
 *
 * Promoted ahead of Jira on 2026-08-25. Jira is blocked because holding a token
 * is permission to *read*, not to build on, and the only Jira reachable here is
 * an employer's. Git history under this workspace is the author's own, so the
 * licensing question does not arise — see CONSTRAINTS.md #3.
 *
 * Why it earns a place next to transcripts: a commit message is the one decision
 * record developers already write, and unlike a transcript it is **not deleted on
 * a retention timer**. Transcripts hold the deliberation; git holds what survived
 * it. Asking "was this decided" wants both.
 *
 * Two shapes are extracted per commit:
 *   subject → what was done, a weak but reliable anchor with a SHA to cite
 *   body    → prose containing conclusions, the same case as a long assistant
 *             turn, so `proseConclusions` handles it unchanged
 */

/** A repository worth reading, discovered rather than configured. */
export interface Repo {
    readonly name: string;
    readonly dir: string;
}

export interface GitOptions {
    /** Directory to scan for repos. Defaults to the workspace holding the cwd's repo. */
    readonly root?: string | undefined;
    /** Most recent N commits per repo. Keeps a 500-commit repo from dominating. */
    readonly maxCommits?: number | undefined;
}

const DEFAULT_MAX_COMMITS = 300;

/** Subjects that record no decision — merges, bumps, and generated noise. */
export const SUBJECT_NOISE =
    /^(merge (branch|pull|remote)|revert "|wip\b|initial commit$|bump |chore\(deps\): |update (readme|changelog)$|\d+\.\d+\.\d+$)/i;

function isRepo(dir: string): boolean {
    return existsSync(path.join(dir, ".git"));
}

/** Does this directory hold repos one level down, i.e. is it a workspace? */
function holdsRepos(dir: string): boolean {
    let entries;
    try {
        entries = readdirSync(dir, { withFileTypes: true });
    } catch {
        return false;
    }
    return entries.some((e) => e.isDirectory() && !e.name.startsWith(".") && isRepo(path.join(dir, e.name)));
}

/**
 * The workspace is the directory that *holds* repos, reached by walking up from
 * the cwd to the repo it sits in and taking that repo's parent — unless the repo
 * itself holds repos, which is the container case (`Products/` has its own repo
 * and every product under it). Outside any repo, read what is here rather than
 * guessing upward.
 */
function discoverWorkspace(from: string): string {
    let dir = from;
    for (;;) {
        if (isRepo(dir)) {
            if (holdsRepos(dir)) return dir;
            const parent = path.dirname(dir);
            return parent === dir ? dir : parent;
        }
        const parent = path.dirname(dir);
        if (parent === dir) return from;
        dir = parent;
    }
}

/**
 * The default used to be `cwd/..`, which is the workspace only when the cwd is
 * itself a product folder. The 2026-08-26 audit measured the cost: `settled ask`
 * had been run 24 times and every one of them from this product's own directory,
 * because anywhere else it read the wrong disk and found nothing. A tool for
 * asking "was this decided?" mid-task has to work from where the task is.
 */
export function resolveRepoRoot(override?: string, cwd: string = process.cwd()): string {
    if (override) return path.resolve(override);
    const fromEnv = process.env["SETTLED_REPO_ROOT"];
    if (fromEnv) return path.resolve(fromEnv);
    return discoverWorkspace(path.resolve(cwd));
}

/**
 * Repos directly under the root. Deliberately one level deep: recursing would
 * wander into node_modules and into whatever else happens to sit on the disk,
 * and the workspace convention is one repo per product folder.
 */
export async function discoverRepos(root: string): Promise<Repo[]> {
    let entries;
    try {
        entries = await fs.readdir(root, { withFileTypes: true });
    } catch {
        return [];
    }
    const repos: Repo[] = [];
    for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const dir = path.join(root, entry.name);
        try {
            await fs.stat(path.join(dir, ".git"));
            repos.push({ name: entry.name, dir });
        } catch {
            /* not a repo */
        }
    }
    return repos;
}

interface Commit {
    readonly sha: string;
    readonly iso: string;
    readonly subject: string;
    readonly body: string;
}

/**
 * Commits are read with a record separator rather than parsed line-by-line,
 * because bodies contain blank lines, bullet lists and quoted diffs — anything
 * that splits on newlines will mis-frame them.
 */
async function readCommits(repo: Repo, maxCommits: number): Promise<Commit[]> {
    // Printable ASCII sentinels, deliberately. NUL would be the natural record
    // separator and git supports it, but Node's execFile rejects arguments
    // containing NUL - and the first version of this used invisible NUL bytes
    // that *looked* like spaces in the source, so all 11 repos failed identically
    // and returned zero decisions. Sentinels you can see cannot do that.
    const SEP = "<<<REC>>>";
    const FIELD = "<<<FLD>>>";
    let stdout: string;
    try {
        ({ stdout } = await run(
            "git",
            ["log", `-${maxCommits}`, `--format=${SEP}%H${FIELD}%aI${FIELD}%s${FIELD}%b`],
            { cwd: repo.dir, maxBuffer: 64 * 1024 * 1024 },
        ));
    } catch (err) {
        // Never fatal — a shallow clone or an unreadable repo must not stop the
        // sweep. But it must not be *silent* either: a swallowed error here looks
        // exactly like a repo with no decisions in it, which is the failure mode
        // this whole project keeps finding.
        console.error(`  ! ${repo.name}: git log failed — ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
        return [];
    }

    const out: Commit[] = [];
    for (const record of stdout.split(SEP)) {
        if (!record.trim()) continue;
        const [sha, iso, subject, body] = record.split(FIELD);
        if (!sha || !iso) continue;
        out.push({ sha: sha.trim(), iso: iso.trim(), subject: (subject ?? "").trim(), body: (body ?? "").trim() });
    }
    return out;
}

/**
 * Decision language in commit bodies, which is NOT the language of chat.
 *
 * Measured over 4,488 body lines across five repos before writing these. The
 * chat conclusion patterns ("my call:", "verdict:") appear 8 times. What commit
 * authors actually write is:
 *
 *     rather than   230      must not / never   113
 *     instead of     40      deliberately        38
 *     chosen         11
 *
 * Reusing the chat patterns found 40 conclusions in 1,147 commits, which looked
 * like commit bodies being thin and was really the wrong vocabulary. "because"
 * is deliberately excluded despite 173 hits: it explains, it does not decide,
 * and at that frequency it would swamp everything with reasoning-flavoured prose.
 */
const COMMIT_PATTERNS: readonly { readonly re: RegExp; readonly weight: number; readonly kind: DecisionKind }[] = [
    // A choice that names what it beat is the most valuable thing in the corpus.
    { re: /\b(rather than|instead of)\b/i, weight: 6, kind: "constraint" },
    { re: /\b(ruled out|rejected|not doing|dropped in favour|cut from)\b/i, weight: 6, kind: "rejection" },
    { re: /\b(must not|never)\b/i, weight: 5, kind: "constraint" },
    { re: /\b(deliberate|deliberately|on purpose|intentionally)\b/i, weight: 5, kind: "recorded" },
    { re: /\b(chose|chosen|going with|settled on)\b/i, weight: 5, kind: "recorded" },
    { re: /\b(the reason|which is why|so the rule is)\b/i, weight: 4, kind: "recorded" },
    { re: /\b(trade-?off|the cost is|accepted cost)\b/i, weight: 4, kind: "recorded" },
];

/** At most this many per commit, so one essay-length body cannot dominate. */
const MAX_PER_COMMIT = 3;

/**
 * Rejoin hard-wrapped lines into paragraphs before sentence splitting.
 *
 * Commit bodies are wrapped at ~72 characters; chat prose is not. Segmenting a
 * wrapped body line-by-line slices sentences mid-clause and produced fragments
 * like "a Go repository returns structure instead of" — which matched the
 * patterns and read as gibberish. Bullet and numbered lines are left alone,
 * because there the line break *is* the boundary.
 */
export function unwrapBody(body: string): string {
    return body
        .split(/\n\s*\n/)
        .map((para) => {
            const isListy = (l: string) => /^\s*([-*•]|\d+[.)])\s/.test(l);
            const out: string[] = [];
            for (const line of para.split("\n")) {
                const t = line.trim();
                if (!t) continue;
                if (isListy(line) || out.length === 0) out.push(t);
                else out[out.length - 1] = `${out[out.length - 1]} ${t}`;
            }
            return out.join("\n");
        })
        .join("\n\n");
}

function commitConclusions(body: string): { text: string; weight: number; kind: DecisionKind }[] {
    const found: { text: string; weight: number; kind: DecisionKind }[] = [];
    for (const segment of proseSegments(unwrapBody(body))) {
        let best: { weight: number; kind: DecisionKind } | null = null;
        for (const { re, weight, kind } of COMMIT_PATTERNS) {
            if (re.test(segment) && (!best || weight > best.weight)) best = { weight, kind };
        }
        if (best) found.push({ text: segment.replace(/\*\*/g, ""), weight: best.weight, kind: best.kind });
    }
    found.sort((a, b) => b.weight - a.weight);
    return found.slice(0, MAX_PER_COMMIT);
}

/** Strip a conventional-commit prefix for readability; the literal text is kept. */
/**
 * The scope of a conventional-commit subject: the `archive` in
 * `feat(archive): register hourly scheduled task`.
 *
 * withoutTypePrefix strips it along with the type, which threw away the
 * author's own one-word statement of what the commit is about. That cost a real
 * answer: the commit above is the decision that set the archiver's cadence, and
 * with the scope gone it shared no vocabulary with "how often does the archive
 * run". Kept as searchable context rather than as part of the decision text,
 * because the scope is provenance, not something anybody said.
 */
export function commitScope(subject: string): string | null {
    const m = /^[a-z]+\(([^)]*)\)!?:\s/i.exec(subject);
    const scope = m?.[1]?.trim();
    return scope ? scope : null;
}

export function withoutTypePrefix(subject: string): string {
    return subject.replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, "");
}

export async function findGitDecisions(options: GitOptions = {}): Promise<DecisionCandidate[]> {
    const root = resolveRepoRoot(options.root);
    const maxCommits = options.maxCommits ?? DEFAULT_MAX_COMMITS;
    const repos = await discoverRepos(root);

    const out: DecisionCandidate[] = [];

    for (const repo of repos) {
        for (const commit of await readCommits(repo, maxCommits)) {
            const short = commit.sha.slice(0, 8);
            const cite = { sessionId: short, sessionTitle: withoutTypePrefix(commit.subject), projectSlug: repo.name };
            const scope = commitScope(commit.subject);

            if (commit.subject && !SUBJECT_NOISE.test(commit.subject)) {
                out.push({
                    source: "git",
                    kind: "directive",
                    text: withoutTypePrefix(commit.subject),
                    // Nothing is narrowed for git: a subject is already the whole
                    // of what it says, so citation and haystack are one text.
                    searchText: withoutTypePrefix(commit.subject),
                    // The scope, when the author gave one: searchable provenance,
                    // not words anybody spoke.
                    context: scope,
                    // Below a body conclusion on purpose: a subject says what was
                    // done, a body says why, and "why" is what a decision query wants.
                    score: 3,
                    timestamp: commit.iso,
                    turnIndex: 0,
                    ...cite,
                });
            }

            for (const conclusion of commitConclusions(commit.body)) {
                out.push({
                    source: "git",
                    kind: conclusion.kind,
                    text: conclusion.text,
                    searchText: conclusion.text,
                    // The subject is genuine context here, unlike the transcript case:
                    // a commit body is always about its own subject.
                    context: [scope, withoutTypePrefix(commit.subject)].filter(Boolean).join(": ") || null,
                    score: conclusion.weight,
                    timestamp: commit.iso,
                    turnIndex: 0,
                    ...cite,
                });
            }
        }
    }

    return out;
}

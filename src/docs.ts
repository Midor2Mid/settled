import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import type { DecisionCandidate, DecisionKind } from "./decisions.js";
import { discoverRepos, resolveRepoRoot, type Repo } from "./git.js";

const run = promisify(execFile);

/**
 * Repo docs as a decision source, third after transcripts and git.
 *
 * The gap this closes is embarrassing and was found by an eval question the tool
 * could not answer: **this product records its own decisions in `ROADMAP.md`, as
 * a dated table, and could not read it.** Transcripts hold the deliberation, git
 * holds what survived it, and the docs hold what somebody sat down and wrote as
 * settled — which is the most deliberate record of the three and the only one
 * written to be read later.
 *
 * Denied at publication before this reader existed (`NEVER_PUBLISH_SOURCES` in
 * export.ts), on the same reasoning as Jira: repos discovered under the
 * workspace root are not all mine, and a client repo's README is readable
 * locally without being mine to publish. Read locally, publish only what is
 * yours.
 *
 * Deliberately narrow on what it reads. Only the files a repo puts decisions in,
 * only prose, and never a fenced code block — extracting fences would turn every
 * example command into a decision. That has an honest cost: the archiver's
 * daily-09:00 cadence exists only as a shell comment inside a usage fence, so it
 * stays unfindable, and the right fix for that is to write the sentence rather
 * than to widen the parser.
 */

export interface DocsOptions {
    /** Directory to scan for repos. Defaults to the workspace holding the cwd's repo. */
    readonly root?: string | undefined;
}

/**
 * The files a repo puts decisions in. A glob over every `*.md` would pull in
 * changelogs, vendored docs and generated API pages, none of which is somebody
 * deciding something.
 */
export const DOC_FILES: readonly string[] = [
    "ROADMAP.md",
    "DECISIONS.md",
    "CONSTRAINTS.md",
    "PRODUCT.md",
    "README.md",
    "NOTES.md",
    "ARCHITECTURE.md",
    "CONTRIBUTING.md",
];

/** Keeps one long README from dominating a query. */
const MAX_PER_FILE = 40;

/**
 * A decisions-table row: `| 2026-08-24 | the decision | why |`.
 *
 * Gated on the first cell parsing as a date, which is what separates a decisions
 * log from any other table in a README. A row that passes is the
 * highest-confidence shape in the whole product — somebody wrote a date, a
 * decision and a reason in three columns on purpose — so it outscores every
 * prose pattern below.
 */
const TABLE_ROW = /^\|\s*(\d{4}-\d{2}-\d{2})\s*\|(.+)$/;

/**
 * Decision shapes in written prose. Docs are *written* to be read later, so the
 * bar is lower than for chat, but not absent: a sentence still has to record a
 * choice rather than describe a mechanism.
 */
const DOC_PATTERNS: readonly { readonly re: RegExp; readonly kind: DecisionKind; readonly weight: number }[] = [
    { re: /\bnever\b/i, kind: "constraint", weight: 4 },
    { re: /\balways\b/i, kind: "constraint", weight: 3 },
    { re: /\b(deliberately|on purpose|by design)\b/i, kind: "recorded", weight: 3 },
    { re: /\b(rather than|instead of)\b/i, kind: "preference", weight: 3 },
    { re: /\b(must|has to|have to)\b/i, kind: "constraint", weight: 2 },
    { re: /\b(chose|chosen|decided|settled on|ruled out)\b/i, kind: "recorded", weight: 4 },
];

/** Markdown emphasis, links and inline code are presentation, not words. */
function plain(md: string): string {
    return md
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/~~([^~]+)~~/g, "$1")
        .replace(/\s+/g, " ")
        .trim();
}

function truncate(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

interface DocFinding {
    readonly kind: DecisionKind;
    readonly text: string;
    readonly context: string | null;
    readonly weight: number;
    /** From a table row's own first column, when there is one. */
    readonly dated: string | null;
    readonly line: number;
}

/**
 * Candidates from one document's text. Exported so the shapes can be tested
 * without a repo on disk.
 */
export function docCandidates(markdown: string): DocFinding[] {
    const out: DocFinding[] = [];
    let inFence = false;

    const lines = markdown.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i] ?? "";

        // Fences toggle, and everything between them is example text.
        if (/^\s*(```|~~~)/.test(raw)) {
            inFence = !inFence;
            continue;
        }
        if (inFence) continue;

        // Headings name sections; they never decide anything.
        if (/^\s*#{1,6}\s/.test(raw)) continue;
        // Table scaffolding.
        if (/^\s*\|[\s|:-]+\|?\s*$/.test(raw)) continue;

        const row = TABLE_ROW.exec(raw);
        if (row) {
            const cells = (row[2] ?? "").split("|").map((c) => plain(c));
            const decision = cells[0] ?? "";
            const why = cells[1] ?? "";
            if (decision) {
                out.push({
                    kind: "recorded",
                    text: truncate(decision, 400),
                    context: why ? truncate(why, 260) : null,
                    // Top of the doc shapes, but deliberately *below* a transcript
                    // conclusion at 6. Three columns written on purpose is the
                    // most deliberate record there is, and also a derivative one:
                    // it usually summarises a decision the transcript already
                    // holds, and the transcript is the better citation because it
                    // is the moment itself rather than the write-up.
                    weight: 5,
                    dated: row[1] ?? null,
                    line: i + 1,
                });
            }
            continue;
        }

        // A header row of a table with no date is scaffolding, not prose.
        if (/^\s*\|/.test(raw)) continue;

        const text = plain(raw.replace(/^\s*[-*+]\s+/, "").replace(/^\s*\d+\.\s+/, ""));
        if (text.length < 20) continue;

        let best: { kind: DecisionKind; weight: number } | null = null;
        for (const p of DOC_PATTERNS) {
            if (!p.re.test(text)) continue;
            if (!best || p.weight > best.weight) best = { kind: p.kind, weight: p.weight };
        }
        if (!best) continue;

        out.push({ kind: best.kind, text: truncate(text, 400), context: null, weight: best.weight, dated: null, line: i + 1 });
    }

    out.sort((a, b) => b.weight - a.weight);
    return out.slice(0, MAX_PER_FILE);
}

/**
 * When each line of a doc was written, per line, from `git blame`.
 *
 * The first version used the file's last commit date and it was wrong in the
 * direction that matters: it *forward*-dates everything. Editing one line of a
 * README moves every decision in that file to today, so "what did we know before
 * Tuesday" silently drops the whole file. Found on the real repo — committing a
 * README change moved a bullet written on 2026-08-24 to 2026-09-02, and the
 * fixed-window eval stopped seeing any docs at all.
 *
 * One blame per file, not one log per line: `--line-porcelain` reports
 * `author-time` for every line in a single call, which is the difference between
 * ~90 git invocations and several thousand.
 */
async function blameDates(repo: Repo, file: string): Promise<Map<number, string>> {
    const dates = new Map<number, string>();
    try {
        const { stdout } = await run("git", ["blame", "--line-porcelain", "--", file], {
            cwd: repo.dir,
            maxBuffer: 64 * 1024 * 1024,
        });
        let line = 0;
        for (const l of stdout.split("\n")) {
            // `<sha> <orig-line> <final-line> [<count>]` opens each line's block.
            const header = /^[0-9a-f]{40} \d+ (\d+)/.exec(l);
            if (header) {
                line = Number(header[1]);
                continue;
            }
            const at = /^author-time (\d+)/.exec(l);
            if (at && line > 0) dates.set(line, new Date(Number(at[1]) * 1000).toISOString());
        }
    } catch {
        // Uncommitted, or not a repo git will blame. No dates rather than wrong ones.
    }
    return dates;
}

export async function findDocsDecisions(options: DocsOptions = {}): Promise<DecisionCandidate[]> {
    const root = resolveRepoRoot(options.root);
    const repos = await discoverRepos(root);
    const out: DecisionCandidate[] = [];

    for (const repo of repos) {
        for (const name of DOC_FILES) {
            const full = path.join(repo.dir, name);
            let markdown: string;
            try {
                markdown = await fs.readFile(full, "utf8");
            } catch {
                continue; // most repos have most of these missing; that is normal
            }

            const findings = docCandidates(markdown);
            if (findings.length === 0) continue;
            const blamed = findings.some((f) => f.dated === null) ? await blameDates(repo, name) : new Map<number, string>();

            for (const f of findings) {
                out.push({
                    source: "docs",
                    kind: f.kind,
                    text: f.text,
                    // A doc finding is already a single row or sentence; there is
                    // no wider text it was cut from.
                    searchText: f.text,
                    context: f.context,
                    score: f.weight,
                    // A row states its own date; otherwise the line's own blame date.
                    timestamp: f.dated ? `${f.dated}T00:00:00.000Z` : (blamed.get(f.line) ?? null),
                    sessionId: `${name}:${f.line}`,
                    sessionTitle: name,
                    projectSlug: repo.name,
                    turnIndex: 0,
                });
            }
        }
    }

    return out;
}

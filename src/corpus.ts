import path from "node:path";
import fs from "node:fs/promises";
import { listTranscriptFiles, readSession, type Session } from "./reader.js";
import { findDecisions, queryTerms, scoreAgainstQuery, termWeights, type DecisionCandidate } from "./decisions.js";
import { findGitDecisions } from "./git.js";
import { findDocsDecisions } from "./docs.js";
import { resolveSourceRoots } from "./sources.js";

/**
 * Reading the corpus and ranking it - the pipeline behind `ask`, shared so that
 * nothing has to shell out to get it.
 *
 * Extracted from cli.ts on 2026-09-13 for one measured reason: `eval.test.ts`
 * ran 29 `node dist/cli.js ask` subprocesses, each re-reading and re-parsing the
 * whole 3.1 GB corpus, at roughly 40 s apiece - about 19 minutes for three
 * tests. The repo's own rule is that a changed number must be corrected in the
 * commit that earns it, and a 19-minute feedback loop is a standing argument
 * against obeying it.
 *
 * It could not simply be imported: cli.ts calls `main()` at module scope, so
 * importing it runs the CLI. The pipeline had to leave that file to be reusable
 * at all.
 */

/** Size and mtime of every transcript under a root, keyed by filename. */
async function statByName(root: string): Promise<Map<string, { size: number; mtimeMs: number }>> {
    const out = new Map<string, { size: number; mtimeMs: number }>();
    for (const file of await listTranscriptFiles(root)) {
        try {
            const st = await fs.stat(file);
            out.set(path.basename(file), { size: st.size, mtimeMs: st.mtimeMs });
        } catch {
            // Unreadable here simply means "not known to be a twin", and the
            // live copy gets read as usual. Failing open costs time, never truth.
        }
    }
    return out;
}

/**
 * Is this live transcript already in the archive, unchanged?
 *
 * Same size AND not written since the archive copy. Size alone would be the
 * inference `archive.ts` deliberately refuses - "same size but a newer write:
 * treat as changed rather than assume identical" - and this is the same
 * judgement, so it uses the same rule. Transcripts are append-only JSONL, so
 * equal size means equal content in practice; the mtime clause covers the
 * rewrite that practice does not.
 *
 * Failing open matters more than the saving: a wrong `true` here makes the tool
 * answer from a stale copy, which is the misleading silence it exists to remove.
 */
async function isArchivedTwin(file: string, archived: Map<string, { size: number; mtimeMs: number }>): Promise<boolean> {
    const twin = archived.get(path.basename(file));
    if (!twin) return false;
    try {
        const st = await fs.stat(file);
        return st.size === twin.size && st.mtimeMs <= twin.mtimeMs;
    } catch {
        return false;
    }
}

/**
 * Sessions from the archive *and* the live Claude directory.
 *
 * Reading the archive alone is a correctness bug for a "was this decided?" tool:
 * the archive lags up to an hour behind the scheduled run, so a decision taken
 * twenty minutes ago is answered with "never settled" — the misleading silence
 * this product exists to remove. Live wins on ties, since a growing session file
 * is a superset of the copy taken earlier.
 */
export async function loadSessions(archiveDir: string, includeSidechains: boolean, liveDir?: string): Promise<Session[]> {
    const roots = [archiveDir, liveDir ?? resolveSourceRoots().claudeDir];
    const byKey = new Map<string, Session>();
    // What the archive already holds, by filename. Reading a live file whose
    // archived twin is byte-for-byte the same is pure waste, and it was half of
    // all the work this function did: 1,263 of 2,555 files, 14 s of a 28 s read.
    const archived = await statByName(roots[0]!);

    for (const root of roots) {
        const live = root !== roots[0];
        for (const file of await listTranscriptFiles(root)) {
            if (live && (await isArchivedTwin(file, archived))) continue;
            let s: Session;
            try {
                s = await readSession(file);
            } catch {
                continue; // one unreadable transcript must not abort the listing
            }
            if (!includeSidechains && s.isSidechain) continue;
            // Sidechains share the parent's sessionId, so the filename must be
            // part of the identity or they collapse into one another.
            const key = `${s.id ?? "?"}|${path.basename(s.filePath)}`;
            const existing = byKey.get(key);
            if (!existing || s.turns.length >= existing.turns.length) byKey.set(key, s);
        }
    }

    return [...byKey.values()].sort((a, b) => Date.parse(b.startedAt ?? "0") - Date.parse(a.startedAt ?? "0"));
}


export async function collectDecisions(
    archiveDir: string,
    project?: string,
    sources: { transcripts: boolean; git: boolean; docs: boolean } = { transcripts: true, git: true, docs: true },
): Promise<DecisionCandidate[]> {
    const needle = project?.toLowerCase();
    const all: DecisionCandidate[] = [];

    if (sources.transcripts) {
        // Sidechains excluded: subagent turns are instructions I wrote to an agent,
        // not decisions taken with a human.
        for (const s of await loadSessions(archiveDir, false)) {
            if (needle && !s.projectSlug.toLowerCase().includes(needle)) continue;
            all.push(...findDecisions(s));
        }
    }

    if (sources.git) {
        // Transcripts hold the deliberation; git holds what survived it, and is
        // not deleted on a retention timer. "Was this decided" wants both.
        for (const c of await findGitDecisions()) {
            if (needle && !c.projectSlug.toLowerCase().includes(needle)) continue;
            all.push(c);
        }
    }

    if (sources.docs) {
        // The docs hold what somebody sat down and wrote as settled — including
        // this project's own dated decisions table, which the tool could not read
        // until 2026-09-02. Never published; see NEVER_PUBLISH_SOURCES.
        for (const c of await findDocsDecisions()) {
            if (needle && !c.projectSlug.toLowerCase().includes(needle)) continue;
            all.push(c);
        }
    }

    return all;
}


/** Undated candidates are kept: a missing timestamp is not evidence of lateness. */
export function beforeFilter(before: number | undefined): (c: DecisionCandidate) => boolean {
    if (before === undefined) return () => true;
    return (c) => {
        if (!c.timestamp) return true;
        const at = Date.parse(c.timestamp);
        return Number.isNaN(at) || at < before;
    };
}


/**
 * A `--before` value as a timestamp. Returns null when it cannot be read.
 *
 * Arg parsing stays in cli.ts; this is the part the evals need too, and it is
 * the part with the bug in it. A bare date means LOCAL midnight, because every
 * line it filters is printed in local time. `Date.parse("2026-09-02")` is UTC,
 * which at +07:00 left a seven-hour window where "before 2026-09-02" still
 * returned 2026-09-02 entries - and that window is exactly where the session
 * running the eval lived, so the eval went on measuring itself while apparently
 * scoped away from itself. Reimplementing this in a second place would reopen
 * it, which is why the tests call this rather than parsing a date themselves.
 */
export function beforeTimestamp(raw: string): number | null {
    const bare = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (bare) {
        const [, y, m, d] = bare;
        return new Date(Number(y), Number(m) - 1, Number(d)).getTime();
    }
    const at = Date.parse(raw);
    return Number.isNaN(at) ? null : at;
}

/**
 * Rank candidates against a question. The whole of `ask`'s scoring, in one
 * place so that a caller cannot accidentally rank differently.
 *
 * `cmdAsk`, `cmdIngestThread` and the evals all route through here; the two CLI
 * commands previously carried byte-identical copies of this block, including
 * the sort comparator, which is the part that drifts silently.
 */
export function rankAgainst(all: readonly DecisionCandidate[], terms: readonly string[]): DecisionCandidate[] {
    // How selective each word is, measured over the candidates actually being
    // searched rather than assumed.
    const weights = termWeights(all, terms);
    return all
        .map((c) => ({ c, s: scoreAgainstQuery(c, terms, weights) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || Date.parse(b.c.timestamp ?? "0") - Date.parse(a.c.timestamp ?? "0"))
        .map((x) => x.c);
}

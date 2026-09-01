import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveArchiveDir } from "./archive.js";

const run = promisify(execFile);
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "cli.js");

/**
 * The known-answer eval: the product's only real regression guard.
 *
 * Extraction quality has no ground truth in general — "was that a decision or
 * thinking aloud?" is unanswerable in the abstract. But a *known-answer set* is
 * possible: twelve decisions that were definitely taken in one real session,
 * each paired with the query a person would plausibly type to find it.
 *
 * That number is not decoration. It found three real bugs on the day it was
 * written — the archive-only read that answered "never settled" for a decision
 * taken twenty minutes earlier, the ranking that put commit confirmations above
 * the turn that literally said "use TypeScript", and the context pairing that
 * attached an unrelated commit summary to a language choice.
 *
 * It lived in a scratch directory for a day, which meant the guard would have
 * vanished with the next cleanup. It belongs here.
 *
 * Skipped when no corpus is present — a fresh clone has nothing to measure, and
 * a skip is honest where a pass would not be.
 */

interface Case {
    readonly query: string;
    readonly expect: RegExp;
    readonly note: string;
}

const CASES: readonly Case[] = [
    { query: "typescript", expect: /use TypeScript/i, note: "language choice" },
    { query: "archive job", expect: /archive job|archive first/i, note: "day-1 priority" },
    { query: "scheduled task", expect: /register the scheduled task/i, note: "scheduling" },
    { query: "decision extraction", expect: /build the decision extraction/i, note: "the extractor itself" },
    { query: "red team operator", expect: /run it through the red team|past the red team/i, note: "review process" },
    { query: "set it up", expect: /set it up/i, note: "product folder" },
    { query: "transcript formats", expect: /transcript formats/i, note: "format census" },
    { query: "more ideas", expect: /more ideas/i, note: "ideation" },
    { query: "commit", expect: /commit/i, note: "commit instruction" },
    { query: "creativity", expect: /creativity/i, note: "rejection by redo request" },
    { query: "teams knowledge", expect: /teams/i, note: "constraint stated in prose" },
    { query: "bigger scale", expect: /bigger scale|worth a year/i, note: "constraint stated" },
];

/** Decision lines start with a local timestamp; citations are indented. */
const DECISION_LINE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}\s{2}\S/;

async function corpusPresent(): Promise<boolean> {
    try {
        await fs.stat(path.join(resolveArchiveDir(), "projects"));
        return true;
    } catch {
        return false;
    }
}

test("known-answer eval: every decision ranks first for its query", async (t) => {
    if (!(await corpusPresent())) {
        t.skip("no archive on this machine — run `settled archive` first");
        return;
    }

    const misses: string[] = [];

    for (const c of CASES) {
        let stdout = "";
        try {
            ({ stdout } = await run("node", [CLI, "ask", c.query, "--limit", "3"], { maxBuffer: 16 * 1024 * 1024 }));
        } catch (err) {
            // `ask` exits non-zero when nothing matches, which is itself a miss.
            stdout = (err as { stdout?: string }).stdout ?? "";
        }

        const lines = stdout.split("\n").filter((l) => DECISION_LINE.test(l));
        const rank = lines.findIndex((l) => c.expect.test(l));
        if (rank !== 0) {
            misses.push(`"${c.query}" (${c.note}) — ${rank < 0 ? "not in top 3" : `ranked ${rank + 1}`}`);
        }
    }

    assert.deepEqual(misses, [], `${CASES.length - misses.length}/${CASES.length} at rank 1. Regressions: ${misses.join("; ")}`);
});

/**
 * The second eval: questions as a person would type them.
 *
 * The 2026-08-26 audit's sharpest criticism of the 12/12 above was that the
 * queries were chosen to hit — keywords, not questions. It was right, and it
 * demonstrated it: "why not teams" returned, at rank 1, a comic project's IPC
 * traffic, while the corpus held "Never Teams (protected APIs, Microsoft's
 * review board, metered billing, Copilot Memory GA)" all along.
 *
 * So these eight questions were written down *before* any of them was run, and
 * the recorded outcome is whatever they gave: 6 of 8 when first measured on
 * 2026-09-02, **7 of 8** the same afternoon once the tie-break landed. The
 * remaining miss is named rather than removed, because a metric you may edit
 * after seeing it measures nothing.
 *
 * The 7th was earned, not tuned: "what did we decide about injecting context"
 * moved from rank 4 to rank 3 because "Never inject into a model's context" is
 * short and names its subject early, which is what the tie-break rewards. It
 * was verified to be real 2026-08-24 material and not this session's own
 * transcript, which the corpus also contains while this is being written.
 *
 * The assertion is the exact set, not a threshold, so an improvement fails this
 * test too — and the number in the README has to be corrected before it passes.
 */
interface NaturalCase {
    readonly query: string;
    readonly expect: RegExp;
    /** Whether the answer is in the top 3 today. False is a recorded miss. */
    readonly found: boolean;
    readonly note: string;
}

const NATURAL: readonly NaturalCase[] = [
    { query: "why not teams", expect: /never teams/i, found: true, note: "rank 1 and rank 2 among recorded decisions" },
    { query: "why typescript and not c#", expect: /use TypeScript/i, found: true, note: "rank 3" },
    { query: "should we build the archiver first", expect: /archive first|archive job/i, found: true, note: "rank 2" },
    { query: "is jira allowed as a source", expect: /jira/i, found: true, note: "rank 1" },
    {
        query: "how often does the archive run",
        expect: /hourly|scheduled task/i,
        found: false,
        note: "MISS — the cadence lives in the scheduled-task install, and no turn states it as a decision",
    },
    { query: "did we decide to publish the decision log", expect: /publish/i, found: true, note: "rank 1" },
    {
        query: "what did we decide about injecting context",
        expect: /inject/i,
        found: true,
        note: "rank 3, was a rank-4 miss until the 2026-09-02 tie-break lifted it",
    },
    { query: "why is teams blocked", expect: /never teams/i, found: true, note: "rank 3" },
];

test("natural-phrasing eval: the recorded hit rate, misses included", async (t) => {
    if (!(await corpusPresent())) {
        t.skip("no archive on this machine — run `settled archive` first");
        return;
    }

    const changed: string[] = [];
    let found = 0;

    for (const c of NATURAL) {
        let stdout = "";
        try {
            ({ stdout } = await run("node", [CLI, "ask", c.query, "--limit", "3"], { maxBuffer: 16 * 1024 * 1024 }));
        } catch (err) {
            stdout = (err as { stdout?: string }).stdout ?? "";
        }
        const lines = stdout.split("\n").filter((l) => DECISION_LINE.test(l));
        const hit = lines.some((l) => c.expect.test(l));
        if (hit) found++;
        if (hit !== c.found) {
            changed.push(`"${c.query}" is now ${hit ? "FOUND (better than recorded)" : "a MISS (regression)"} — recorded: ${c.note}`);
        }
    }

    assert.deepEqual(
        changed,
        [],
        `natural-phrasing hit rate is ${found}/${NATURAL.length}, recorded as ${NATURAL.filter((c) => c.found).length}/${NATURAL.length}. Update the table and the README together: ${changed.join("; ")}`,
    );
});

test("finding nothing says so, rather than returning something irrelevant", async (t) => {
    if (!(await corpusPresent())) {
        t.skip("no archive on this machine");
        return;
    }
    // Misleading silence is the failure this product exists to remove, but so is
    // a confident irrelevant answer. A query for something never discussed must
    // come back empty rather than dredging up the nearest match.
    //
    // The query is deliberately all-nonsense. An earlier version used "zzqqxx
    // nonexistent topic" and failed — because "topic" is a real word that matches
    // real material, and partial matches are returned by design, ranked below
    // full ones. The test was wrong, not the behaviour.
    let stdout = "";
    try {
        ({ stdout } = await run("node", [CLI, "ask", "zzqqxx wwvvbb", "--limit", "3"], { maxBuffer: 1024 * 1024 }));
    } catch (err) {
        stdout = (err as { stdout?: string }).stdout ?? "";
    }
    assert.match(stdout, /Nothing decided about/i, "an absent topic must be reported as absent");
});

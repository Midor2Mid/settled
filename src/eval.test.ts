import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveArchiveDir } from "./archive.js";
import { beforeFilter, beforeTimestamp, collectDecisions, rankAgainst } from "./corpus.js";
import { queryTerms, type DecisionCandidate } from "./decisions.js";
import { discoverRepos, resolveRepoRoot } from "./git.js";

const run = promisify(execFile);
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "cli.js");

/**
 * Every eval question is asked *as of* this date, and the reason is that the
 * evals were caught measuring themselves.
 *
 * `ask` reads the live Claude directory by design, so the session running these
 * tests is part of the corpus they search. On 2026-09-02 that produced two false
 * hits: "what did we decide about injecting context" matched an assistant turn
 * from ten minutes earlier that quoted the query while discussing the eval, and
 * "why is teams blocked" matched the human turn asking for "Never Teams" to be
 * ranked first. Both looked like retrieval working. Neither was.
 *
 * A fixed date makes the corpus a fixed corpus, so the number means the same
 * thing on two different days. It has to be moved forward deliberately, which is
 * the point: widening the window is a decision, not a side effect of time
 * passing.
 */
const AS_OF = "2026-09-02";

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

/**
 * The repos whose git history the recorded outcomes were measured against.
 *
 * The corpus is three sources, and only one of them is the archive. Git and
 * docs are read from the repos beside this checkout, so the same machine with
 * the same archive scored the blind holdout 6/8 from the workspace and 4/8 from
 * a clone in a temp folder (2026-10-13): "em dashes" is answered by a
 * dev-cockpit commit and "astro" by a personal-site one, and neither repo sits
 * beside a stray clone. The archive gate let that through as a regression.
 *
 * Listed, not inferred: a gate that compared against "whatever is there" could
 * not fail. Point `SETTLED_REPO_ROOT` at the workspace to run from elsewhere.
 */
const WORKSPACE_REPOS = ["settled", "dev-cockpit", "personal-site"] as const;

/** Why these evals cannot mean anything here, or null when they can. */
async function evalSkipReason(): Promise<string | null> {
    if (!(await corpusPresent())) return "no archive on this machine — run `settled archive` first";
    const root = resolveRepoRoot();
    const present = new Set((await discoverRepos(root)).map((r) => r.name));
    const missing = WORKSPACE_REPOS.filter((name) => !present.has(name));
    if (missing.length > 0) {
        return `the workspace these evals were measured in is not at ${root} (missing ${missing.join(", ")}) — set SETTLED_REPO_ROOT`;
    }
    return null;
}

/**
 * The corpus, read ONCE for the whole file.
 *
 * These three evals used to run 29 `node dist/cli.js ask` subprocesses, each
 * re-reading and re-parsing 3.1 GB: about 19 minutes, and every one of them
 * wanted the same candidate set. Collecting once and ranking in-process runs the
 * same code over the same inputs - `collectDecisions` then `rankAgainst`, which
 * is exactly what `cmdAsk` does - so the numbers below mean what they did
 * before, and the refactor that made this possible was proven output-identical
 * on four real queries first.
 *
 * What it deliberately stops covering: CLI argument parsing and the rendering in
 * `printCandidate`. "finding nothing says so" still shells out, so one
 * end-to-end path stays exercised.
 *
 * One subtlety worth keeping: the old code matched `expect` against the PRINTED
 * line, which carried a timestamp and a kind label as well as the text. This
 * matches against the text alone. No case depends on the difference - the
 * recorded outcomes are unchanged - but a future `expect` that tries to match a
 * label will silently never fire, so match text.
 */
let corpusOnce: Promise<readonly DecisionCandidate[]> | null = null;
function askCorpus(): Promise<readonly DecisionCandidate[]> {
    corpusOnce ??= (async () => {
        const before = beforeTimestamp(AS_OF);
        assert.notEqual(before, null, "AS_OF must be a date corpus.ts can read");
        return (await collectDecisions(resolveArchiveDir())).filter(beforeFilter(before ?? undefined));
    })();
    return corpusOnce;
}

/**
 * Where `expect` first matches within the top 3 - the same slice
 * `ask --limit 3` prints. -1 means "not in the top 3", which is what a miss is.
 */
async function rankOf(query: string, expect: RegExp): Promise<number> {
    const terms = queryTerms(query);
    if (terms.length === 0) return -1;
    return rankAgainst(await askCorpus(), terms)
        .slice(0, 3)
        .findIndex((c) => expect.test(c.text));
}

test("known-answer eval: every decision ranks first for its query", async (t) => {
    const skip = await evalSkipReason();
    if (skip) {
        t.skip(skip);
        return;
    }

    const misses: string[] = [];

    for (const c of CASES) {
        const rank = await rankOf(c.query, c.expect);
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
 * the recorded outcome is whatever they gave. It went 6 of 8, then 7 of 8 once
 * the tie-break landed, then **8 of 8** — but only the first two of those were
 * measured honestly, and the story of the third is the useful part.
 *
 * The 8/8 was first reported while two cases were being satisfied by *this
 * session's own transcript*: `ask` reads the live Claude directory, so an
 * assistant turn discussing the eval matched "injecting context", and the human
 * turn asking for "Never Teams" to rank first matched "why is teams blocked".
 * Hence `AS_OF` above. A third case passed on a pattern of my own that was too
 * loose — `/hourly|scheduled task/` let a line that merely *verified* the task
 * count as an answer to "how often", so it is `/hourly/` now.
 *
 * Re-measured against a fixed corpus with the tightened pattern, and every hit
 * read by eye rather than by regex: 8 of 8, the last one earned by keeping the
 * conventional-commit scope searchable so `feat(archive): register hourly
 * scheduled task` could be reached by a question about the archive.
 *
 * The assertion is the exact set, not a threshold, so an improvement fails this
 * test too — and the number in the README has to be corrected before it passes.
 * See the blind holdout below for the check on whether these eight got tuned.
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
        // Tightened 2026-09-02 after auditing by eye: "scheduled task" is not a
        // frequency, and it let a line that merely verified the task pass as an
        // answer to "how often".
        expect: /hourly/i,
        found: true,
        note: "rank 3 — the cadence commit itself, reachable once its feat(archive) scope became searchable",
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
    const skip = await evalSkipReason();
    if (skip) {
        t.skip(skip);
        return;
    }

    const changed: string[] = [];
    let found = 0;

    for (const c of NATURAL) {
        const hit = (await rankOf(c.query, c.expect)) !== -1;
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


/**
 * The third eval: a blind holdout, and the reason it exists.
 *
 * By 2026-09-02 three ranking mechanisms had been added to close one miss in the
 * eight questions above — cadence aliases, IDF term weighting, and a required
 * interrogative. Eight questions is a small target and that is exactly how a
 * ranking gets tuned to its own test, so these eight were written down *before*
 * any of them was run, and before the last of those mechanisms was built.
 *
 * Recorded outcome: **6 of 8** in the top 3, having been 5 of 8 until repo docs
 * became a source. That is the honest number and it is
 * lower than the automated one. Judged by regex alone the script said 6 of 8;
 * two of those were coincidences — "how often does the doctor run" matched the
 * word "daily" inside an unrelated 400-character conclusion, and "what did we
 * decide about astro" matched a technical observation about Astro's module graph
 * rather than any decision. **A pattern that can be satisfied by a non-answer
 * inflates the score**, so both were checked by eye and one was tightened.
 *
 * The misses were all the same shape as the original one: the answer exists in a
 * doc, an installer or a config rather than in any turn or commit. One of them
 * turned out to be a missing *capability* rather than a boundary — the answer was
 * in README.md and this tool could not read docs at all — so docs are a source
 * now, and that miss became a rank-1 hit.
 *
 * The two that remain are declined rather than unsolved, and the reasons differ.
 * "What language is settled written in" is reachable but ranks below a genuine
 * two-of-three lexical match ("ADR-0002 already settled the fidelity question …
 * tree-sitter and language servers"), and closing it needs an alias from
 * `language` to a list of language names — a list that never closes, unlike the
 * eight ways to say a frequency. "How often does the doctor run" has its answer
 * in exactly one place: a shell comment inside a README usage fence. Extracting
 * fences would make every example command a decision. The honest fix there is to
 * write the sentence, and writing it *in order to* move this number would be
 * tuning the corpus to the test.
 */
interface HoldoutCase {
    readonly query: string;
    readonly expect: RegExp;
    readonly found: boolean;
    readonly note: string;
}

const HOLDOUT: readonly HoldoutCase[] = [
    { query: "did we decide to block jira", expect: /block jira/i, found: true, note: "rank 1" },
    { query: "why did we stop re-copying the whole file", expect: /append the tail/i, found: true, note: "rank 1" },
    { query: "what did we agree about em dashes", expect: /em dashes/i, found: true, note: "rank 1" },
    { query: "when did we decide to publish the decision log", expect: /publish the decision log/i, found: true, note: "rank 1" },
    {
        query: "what language is settled written in",
        expect: /typescript/i,
        found: false,
        note: "MISS — the decision says 'use TypeScript', and the question says 'language'",
    },
    {
        // Tightened: bare /daily/ matched the word inside an unrelated conclusion,
        // which is a coincidence rather than an answer about the doctor.
        query: "how often does the doctor run",
        expect: /(?=.*doctor)(?=.*daily)/i,
        found: false,
        note: "MISS — the 09:00 daily cadence lives in the scheduled-task installer, not in any turn",
    },
    {
        query: "should the archiver ever delete anything",
        expect: /never delete|read-only|read only/i,
        found: true,
        note: "rank 1 in README.md, once repo docs became a source — it was never a ranking problem",
    },
    {
        // Tightened: bare /astro/ was also satisfied by `Chuong08.astro` and
        // `Cast.astro` — file paths, not decisions. The lookbehind drops the
        // extension case and keeps "Astro's built-in slide is replaced".
        query: "what did we decide about astro",
        expect: /(?<!\.)\bastro\b/i,
        found: true,
        note: "rank 2 — 'Astro's built-in slide is replaced rather than retimed'",
    },
];

test("blind-holdout eval: written before it was run, recorded as it came out", async (t) => {
    const skip = await evalSkipReason();
    if (skip) {
        t.skip(skip);
        return;
    }

    const changed: string[] = [];
    let found = 0;

    for (const c of HOLDOUT) {
        const hit = (await rankOf(c.query, c.expect)) !== -1;
        if (hit) found++;
        if (hit !== c.found) {
            changed.push(`"${c.query}" is now ${hit ? "FOUND (better than recorded)" : "a MISS (regression)"} — recorded: ${c.note}`);
        }
    }

    assert.deepEqual(
        changed,
        [],
        `blind-holdout hit rate is ${found}/${HOLDOUT.length}, recorded as ${HOLDOUT.filter((c) => c.found).length}/${HOLDOUT.length}: ${changed.join("; ")}`,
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

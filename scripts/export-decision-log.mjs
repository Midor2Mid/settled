#!/usr/bin/env node
/**
 * Generates the data behind the published decision log.
 *
 * The page was hand-transcribed from terminal output for two days. That is how
 * its rejection count drifted out of step with the tool — and the drift is what
 * exposed a real extractor bug, so the hand-copying was not harmless, it was a
 * silent divergence between what was published and what was true.
 *
 * The split this script enforces:
 *
 *   generated here  — entries, timestamps, counts. Facts the tool already holds.
 *   hand-written    — phase names, glosses, the framing prose on the page.
 *                     Editorial judgement, which no tool should be inventing.
 *
 * PUBLISHING RULES, as opposed to extraction rules, live here on purpose. The
 * extractor's job is to find candidates; deciding what a public page shows is a
 * different question with a different owner, and keeping them in separate files
 * means neither can quietly change the other.
 *
 * Usage: node scripts/export-decision-log.mjs <output.json>
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");

/**
 * Rule 1: rejections are counted, never quoted.
 *
 * Publishing the fact that someone turned an idea down is a different decision
 * from publishing the exact words they used. The count still appears, because
 * removing the trace entirely would misrepresent the day.
 */
const WITHHOLD_KINDS = new Set(["rejection"]);

/**
 * Rule 2: known false positives, excluded by hand and disclosed on the page.
 *
 * Matched on a text prefix rather than a timestamp so the exclusion survives
 * re-extraction. Each entry needs a reason; an unexplained exclusion is
 * indistinguishable from hiding something inconvenient.
 */
const EXCLUDE = [
    {
        startsWith: "Approach this as the design lead",
        why: "a design skill's instructions, injected as user text with no marker — reads like an instruction because it is one, just not from a person",
    },
];

/** Rule 3: hours, not minutes. A record of a day, not a keystroke log. */
const toHour = (iso) => `${String(new Date(iso).getHours()).padStart(2, "0")}h`;

async function decisions(args) {
    const { stdout } = await run("node", [CLI, "decisions", ...args, "--json", "--limit", "0"], {
        maxBuffer: 128 * 1024 * 1024,
    });
    return JSON.parse(stdout);
}

const out = process.argv[2];
if (!out) {
    console.error("usage: node scripts/export-decision-log.mjs <output.json>");
    process.exit(2);
}

// Day one is a conversation, so it comes from transcripts. Day two is recorded
// in commits, so it comes from git. Each source is asked for what it holds.
const fromTranscripts = await decisions(["--project", "New-Products", "--no-git"]);
const fromGit = await decisions(["--project", "settled", "--git-only"]);

const raw = [...fromTranscripts.candidates, ...fromGit.candidates].filter((c) => c.timestamp);

const excluded = [];
const withheld = [];
const entries = [];

for (const c of raw) {
    const hit = EXCLUDE.find((e) => c.text.startsWith(e.startsWith));
    if (hit) {
        excluded.push({ text: c.text.slice(0, 80), why: hit.why });
        continue;
    }
    if (WITHHOLD_KINDS.has(c.kind)) {
        withheld.push({ iso: c.timestamp, hour: toHour(c.timestamp) });
        continue;
    }
    entries.push({
        iso: c.timestamp,
        hour: toHour(c.timestamp),
        kind: c.kind,
        text: c.text,
        source: c.source,
        // Only a git entry has a commit to cite; a transcript entry has none.
        ...(c.source === "git" ? { cite: c.sessionId } : {}),
    });
}

entries.sort((a, b) => Date.parse(a.iso) - Date.parse(b.iso));
withheld.sort((a, b) => Date.parse(a.iso) - Date.parse(b.iso));

const data = {
    generatedAt: new Date().toISOString(),
    stats: {
        decisionsInLog: entries.length,
        withheld: withheld.length,
        corpusCandidates: null, // filled below
        sources: 2,
    },
    entries,
    withheld,
    excluded,
};

// The whole-corpus figure is a separate question from this project's slice.
const corpus = await decisions([]);
data.stats.corpusCandidates = corpus.total;

await fs.mkdir(path.dirname(path.resolve(out)), { recursive: true });
await fs.writeFile(path.resolve(out), `${JSON.stringify(data, null, 2)}\n`, "utf8");

console.log(`wrote ${out}`);
console.log(`  entries   ${entries.length}`);
console.log(`  withheld  ${withheld.length} (${[...WITHHOLD_KINDS].join(", ")})`);
console.log(`  excluded  ${excluded.length}`);
console.log(`  corpus    ${data.stats.corpusCandidates}`);

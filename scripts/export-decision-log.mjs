#!/usr/bin/env node
/**
 * Generates the data behind the published decision log.
 *
 * The page was hand-transcribed from terminal output for two days. That is how
 * its rejection count drifted out of step with the tool — and the drift is what
 * exposed a real extractor bug, so the hand-copying was not harmless. It was a
 * silent divergence between what was published and what was true.
 *
 * The split this enforces:
 *
 *   generated here  — entries, timestamps, counts. Facts the tool already holds.
 *   hand-written    — phase names, glosses, the framing prose on the page.
 *                     Editorial judgement, which no tool should be inventing.
 *
 * This file is a thin wrapper. The publishing rules and the sanity floors live
 * in src/export.ts, because they are on the path that produces published content
 * and things on that path get tested.
 *
 * Usage: node scripts/export-decision-log.mjs <output.json> [--force]
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildExport, checkSanity } from "../dist/export.js";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "..", "dist", "cli.js");

const out = process.argv[2];
const force = process.argv.includes("--force");
if (!out || out.startsWith("--")) {
    console.error("usage: node scripts/export-decision-log.mjs <output.json> [--force]");
    process.exit(2);
}

async function decisions(args) {
    const { stdout } = await run("node", [CLI, "decisions", ...args, "--json", "--limit", "0"], {
        maxBuffer: 128 * 1024 * 1024,
    });
    return JSON.parse(stdout);
}

// Day one is a conversation, so it comes from transcripts. Day two is recorded
// in commits, so it comes from git. Each source is asked for what it holds.
const fromTranscripts = await decisions(["--project", "New-Products", "--no-git"]);
const fromGit = await decisions(["--project", "settled", "--git-only"]);
const corpus = await decisions([]);

const data = buildExport([...fromTranscripts.candidates, ...fromGit.candidates], corpus.total);

// Compare against what is already published, so a collapse is caught before it
// ships rather than after someone notices the page looks thin.
const target = path.resolve(out);
let previousEntryCount = null;
try {
    previousEntryCount = JSON.parse(await fs.readFile(target, "utf8")).entries?.length ?? null;
} catch {
    /* first run, or unreadable — no baseline to compare against */
}

const verdict = checkSanity(data, previousEntryCount);
if (!verdict.ok && !force) {
    console.error(`REFUSED: ${verdict.reason}`);
    console.error("  nothing written. The previously published data is untouched.");
    process.exit(1);
}
if (!verdict.ok && force) {
    console.error(`WARNING (forced): ${verdict.reason}`);
}

await fs.mkdir(path.dirname(target), { recursive: true });
await fs.writeFile(target, `${JSON.stringify(data, null, 2)}\n`, "utf8");

console.log(`wrote ${out}`);
console.log(`  entries   ${data.entries.length}${previousEntryCount === null ? "" : ` (was ${previousEntryCount})`}`);
console.log(`  withheld  ${data.withheld.length}`);
console.log(`  excluded  ${data.excluded.length}`);
// Denials are printed, never silent. The ticket-key backstop is deliberately
// crude and will sometimes withhold an innocent line; if that count drifts
// upward unnoticed, the log quietly loses content for no reason.
console.log(`  denied    ${data.denied.length}`);
for (const d of data.denied) {
    console.log(`              ${d.source}: ${d.reason}`);
}
console.log(`  corpus    ${data.stats.corpusCandidates}`);

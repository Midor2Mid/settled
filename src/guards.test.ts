import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Guards against the class of bug that has cost this project the most time:
 * something invisible in the source that looks correct when read.
 *
 * Twice in one afternoon a separator and a set of word boundaries were written
 * as control characters rather than the text they resembled — NUL bytes that
 * looked like spaces, and `\x08` backspaces that looked like `\b`. Both compiled,
 * both typechecked, and both silently matched nothing. Neither was findable by
 * reading the file; both took a byte dump.
 *
 * A test is the only thing that sees bytes rather than glyphs.
 */

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

async function sourceFiles(): Promise<string[]> {
    const entries = await fs.readdir(SRC, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && e.name.endsWith(".ts")).map((e) => path.join(SRC, e.name));
}

test("no source file contains control characters", async () => {
    // Tab, newline and carriage return are the only legitimate ones.
    const allowed = new Set([0x09, 0x0a, 0x0d]);
    const offenders: string[] = [];

    for (const file of await sourceFiles()) {
        const text = await fs.readFile(file, "utf8");
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            if (code < 0x20 && !allowed.has(code)) {
                const line = text.slice(0, i).split("\n").length;
                offenders.push(`${path.basename(file)}:${line} U+${code.toString(16).padStart(4, "0")}`);
                break; // one report per file is enough to fail and locate it
            }
        }
    }

    assert.deepEqual(offenders, [], `control characters found: ${offenders.join(", ")}`);
});

test("decision patterns actually match the language they were written for", async () => {
    // Replaces an earlier test that scanned source text for regex literals. It
    // could not tell a regex from a JSDoc comment and reported 36 false alarms —
    // a check that cries wolf is as useless as one that cannot fail.
    //
    // This is the behavioural equivalent, and it is what would have caught the
    // real bug: when `\b` word boundaries were silently backspace characters,
    // these patterns compiled fine and matched nothing.
    const { unwrapBody } = await import("./git.js");
    const { findDecisions } = await import("./decisions.js");

    // A commit-shaped body whose decision is phrased the way commit authors
    // actually phrase them, measured across 4,488 body lines.
    const body = "Covered by a new call-graph test rather than by editing the guard.";
    assert.ok(unwrapBody(body).includes("rather than"), "unwrapping must not eat the phrase");

    // And a transcript-shaped conclusion, to prove the chat patterns still bite.
    const essay =
        "Some analysis that decides nothing, at length, for a while. ".repeat(5) +
        "Never Teams. " +
        "More trailing prose that also decides nothing at all.";
    const found = findDecisions({
        id: "t", title: null, agentName: null, artifacts: [], projectSlug: "p", cwd: null, gitBranch: null,
        cliVersion: null, startedAt: null, endedAt: null, humanTurns: 0, assistantTurns: 1,
        unknownLineTypes: {}, malformedLines: 0, filePath: "f", isSidechain: false,
        turns: [{ uuid: "a", parentUuid: null, role: "assistant", text: essay, timestamp: null }],
    });
    assert.ok(found.some((c) => c.text.includes("Never Teams")), "conclusion patterns must match");
});

test("npm test is not vacuous", async () => {
    // This suite exists because `npm test` previously reported "pass 0, fail 0"
    // and was treated as green. A test count of zero must never read as success.
    const files = await sourceFiles();
    const tests = files.filter((f) => f.endsWith(".test.ts"));
    assert.ok(tests.length >= 3, `expected several test files, found ${tests.length}`);
});

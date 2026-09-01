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
 * The CLI's own contract: a flag that `--help` documents must do something.
 *
 * `--kind` was parsed in `cmdDecisions` and never read by `cmdAsk`, while the
 * help text listed it under "ask / decisions options". So `ask --kind recorded`
 * returned constraints and rejections unchanged, and `ask --kind nonsense` was
 * accepted in silence where `decisions --kind nonsense` exits 2. A filter that
 * silently does not filter is the same defect as a check that cannot fail: the
 * output looks like an answer.
 */

/** `<when>  <label>  <text>` — the label sits between the two double-spaces. */
const LABELLED = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}\s{2}(\S+)\s{2}/;

async function corpusPresent(): Promise<boolean> {
    try {
        await fs.stat(path.join(resolveArchiveDir(), "projects"));
        return true;
    } catch {
        return false;
    }
}

async function ask(args: readonly string[]): Promise<{ stdout: string; code: number }> {
    try {
        const { stdout } = await run("node", [CLI, "ask", ...args], { maxBuffer: 16 * 1024 * 1024 });
        return { stdout, code: 0 };
    } catch (err) {
        const e = err as { stdout?: string; stderr?: string; code?: number };
        return { stdout: `${e.stdout ?? ""}${e.stderr ?? ""}`, code: e.code ?? 1 };
    }
}

test("ask honours --kind, because --help says it does", async (t) => {
    if (!(await corpusPresent())) {
        t.skip("no archive on this machine — run `settled archive` first");
        return;
    }
    const { stdout } = await ask(["teams", "--kind", "recorded", "--limit", "8"]);
    const labels = stdout
        .split("\n")
        .map((l) => LABELLED.exec(l)?.[1])
        .filter((l): l is string => l !== undefined);

    assert.ok(labels.length > 0, "the query must still return something to filter");
    assert.deepEqual([...new Set(labels)], ["said"], `only recorded decisions may survive --kind recorded, got ${labels.join(",")}`);
});

test("ask rejects an unknown --kind instead of accepting it in silence", async (t) => {
    if (!(await corpusPresent())) {
        t.skip("no archive on this machine");
        return;
    }
    const { stdout, code } = await ask(["teams", "--kind", "zzznotakind"]);
    assert.notEqual(code, 0, "an unknown kind must not exit 0");
    assert.match(stdout, /--kind must be one of/i, "and must say what the kinds are");
});

test("--help lists every kind the extractor can produce", async () => {
    const { stdout } = await run("node", [CLI, "--help"], { maxBuffer: 1024 * 1024 });
    // rejection and defect were added 2026-08-24 and never reached the help text,
    // so the two highest-value kinds were undiscoverable from the CLI.
    for (const kind of ["directive", "constraint", "approval", "preference", "recorded", "rejection", "defect"]) {
        assert.match(stdout, new RegExp(kind), `--help must mention the ${kind} kind`);
    }
});

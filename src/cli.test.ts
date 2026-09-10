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

test("ask can be asked what was known before a date", async (t) => {
    if (!(await corpusPresent())) {
        t.skip("no archive on this machine");
        return;
    }
    // Measurement integrity, not a convenience. `ask` reads the live Claude
    // directory by design, so an eval that shells out to it while the session
    // being measured is still being written is measuring itself: on 2026-09-02
    // two eval cases were satisfied by this conversation's own transcript
    // quoting the query. A time-scoped question is reproducible.
    const { stdout } = await ask(["teams", "--before", "2026-08-26", "--limit", "8"]);
    const dates = stdout
        .split("\n")
        .map((l) => /^(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}\s{2}\S/.exec(l)?.[1])
        .filter((d): d is string => d !== undefined);

    assert.ok(dates.length > 0, "the query must still return something");
    for (const d of dates) assert.ok(d < "2026-08-26", `--before must exclude ${d}`);
});

test("an unparseable --before is refused rather than ignored", async (t) => {
    if (!(await corpusPresent())) {
        t.skip("no archive on this machine");
        return;
    }
    const { stdout, code } = await ask(["teams", "--before", "last tuesday"]);
    assert.notEqual(code, 0, "a date it cannot read must not silently pass everything");
    assert.match(stdout, /--before/i);
});

test("--before excludes the cutoff day in local time, the time the output is printed in", async (t) => {
    if (!(await corpusPresent())) {
        t.skip("no archive on this machine");
        return;
    }
    // The first version of --before compared against UTC midnight while every
    // line is printed in local time. At +07:00 that left a seven-hour window in
    // which "before 2026-09-02" still returned 2026-09-02 lines, which is how
    // the eval kept measuring the session that was running it. The boundary day
    // is the only case worth testing; the interior was never in doubt.
    const cutoff = "2026-09-02";
    const { stdout } = await ask(["teams", "--before", cutoff, "--limit", "8"]);
    const dates = stdout
        .split("\n")
        .map((l) => /^(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}\s{2}\S/.exec(l)?.[1])
        .filter((d): d is string => d !== undefined);

    assert.ok(dates.length > 0, "the query must still return something");
    for (const d of dates) assert.ok(d < cutoff, `--before ${cutoff} must exclude a line printed as ${d}`);
});

/**
 * `ingest-thread`: a pasted chat thread, answered and then forgotten.
 *
 * The command exists because reading Teams properly needs a tenant admin, a
 * Microsoft-reviewed request form and per-message billing (CONSTRAINTS.md #3),
 * while a paste needs nobody. Two of its properties are constraints rather than
 * behaviour, so they are tested rather than trusted: it stores nothing, and it
 * publishes nothing.
 */
const THREAD_PASTE = [
    "Alice Nguyen",
    "9:03 AM",
    "the payment callback retry is unlimited and it hammered UAT overnight",
    "",
    "Bao Tran",
    "9:08 AM",
    "ok let's cap it at 3 attempts with a 30 second backoff",
    "",
    "Bao Tran",
    "9:31 AM",
    "one more thing - do not deploy this to PROD on Friday, UAT only until Monday",
].join("\n");

/** Runs the CLI with text on stdin. Resolves on any exit code; a miss exits 1. */
function runWithStdin(args: readonly string[], stdin: string): Promise<{ code: number; out: string; err: string }> {
    return new Promise((resolve, reject) => {
        const child = execFile("node", [CLI, ...args]);
        let out = "";
        let err = "";
        child.stdout?.on("data", (d) => (out += d));
        child.stderr?.on("data", (d) => (err += d));
        child.on("error", reject);
        child.on("close", (code) => resolve({ code: code ?? 0, out, err }));
        child.stdin?.end(stdin);
    });
}

test("ingest-thread answers a question about a pasted thread, with the speaker", async () => {
    const { code, out } = await runWithStdin(["ingest-thread", "--date", "2026-09-09", "--ask", "how many attempts"], THREAD_PASTE);
    assert.equal(code, 0);
    assert.match(out, /cap it at 3 attempts/, "the decision itself");
    assert.match(out, /Bao Tran, in the pasted thread/, "who said it - the whole value of a chat source");
});

test("ingest-thread reports the speakers it parsed, so a mis-parse is visible", async () => {
    const { out } = await runWithStdin(["ingest-thread"], THREAD_PASTE);
    assert.match(out, /3 messages from Alice Nguyen, Bao Tran/);
});

test("ingest-thread refuses to publish, because chat is other people's words", async () => {
    // NEVER_PUBLISH_SOURCES denies chat structurally; this is the same rule at
    // the command's edge, so nobody can get a citable document out of a paste.
    const { code, err } = await runWithStdin(["ingest-thread", "--markdown"], THREAD_PASTE);
    assert.equal(code, 2);
    assert.match(err, /never published/);
});

test("ingest-thread refuses a paste it cannot read rather than reporting an empty thread", async () => {
    const { code, err } = await runWithStdin(["ingest-thread"], "just some prose\nwith no speakers at all\n");
    assert.equal(code, 2);
    assert.match(err, /could not find any speaker/);
    assert.match(err, /What arrived instead/, "and it shows what it got, so the fix is obvious");
});

test("ingest-thread says so when the thread does not answer the question", async () => {
    const { code, out } = await runWithStdin(["ingest-thread", "--ask", "who owns the mobile app"], THREAD_PASTE);
    assert.equal(code, 1, "a miss is a non-zero exit, like ask");
    assert.match(out, /Nothing in this thread decided/);
});

test("ingest-thread stores nothing", async () => {
    // The constraint, not a detail. CONSTRAINTS.md #2 is "pull, not push - never
    // accumulated for a hypothetical future reader", and a folder of saved
    // threads is exactly the landfill it exists to prevent.
    const store = resolveArchiveDir(undefined);
    const before = await fs.readdir(path.dirname(store)).catch(() => [] as string[]);
    await runWithStdin(["ingest-thread", "--ask", "how many attempts"], THREAD_PASTE);
    const after = await fs.readdir(path.dirname(store)).catch(() => [] as string[]);
    assert.deepEqual(after.sort(), before.sort(), "a pasted thread must leave nothing behind");
});

test("ingest-thread refuses a --date it cannot read, instead of ignoring it", async () => {
    // It used to be dropped in silence: every candidate printed "(no time)" and
    // the command exited 0, so the flag looked applied. Same failure class as a
    // filter that does not filter.
    const { code, err } = await runWithStdin(["ingest-thread", "--date", "2026-9-9"], THREAD_PASTE);
    assert.equal(code, 2);
    assert.match(err, /--date needs the form YYYY-MM-DD/);
});

test("ingest-thread refuses a --limit that is not a number, before printing anything", async () => {
    // parseInt("abc") is NaN and slice(0, NaN) returns nothing, so a typo printed
    // an empty list and exited 0 - which reads as "there is nothing here".
    const { code, out, err } = await runWithStdin(["ingest-thread", "--limit", "abc"], THREAD_PASTE);
    assert.equal(code, 2);
    assert.match(err, /--limit needs a whole number/);
    assert.equal(out, "", "flags are validated before any output");
});

test("decisions --markdown applies the publication guard", async () => {
    // `--markdown` is a publication path and had no guard at all, while
    // buildExport had two. `docs` is a never-published source, so a docs-only
    // document must come out empty and say why.
    const { code, out, err } = await run("node", [CLI, "decisions", "--docs-only", "--markdown", "--limit", "5"])
        .then((r) => ({ code: 0, out: r.stdout, err: r.stderr }))
        .catch((e: { code?: number; stdout?: string; stderr?: string }) => ({ code: e.code ?? 1, out: e.stdout ?? "", err: e.stderr ?? "" }));
    assert.equal(code, 0);
    assert.equal(/^- \*\*/m.test(out), false, "a denied source must not appear as an entry");
    assert.match(err, /withheld from this document/);
});

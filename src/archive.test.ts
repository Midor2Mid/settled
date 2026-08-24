import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runArchive, resolveArchiveDir } from "./archive.js";

/**
 * The archive is the one component whose failure is unrecoverable: a transcript
 * missed here is deleted by retention and gone for good. So these tests are
 * about not losing bytes, not about speed.
 *
 * The append-only optimisation is the risky part. Re-copying whole files was
 * wasteful — measured at ~150 MB per hourly run against ~4 MB of new material —
 * but it was safe. Appending is only safe if the overlap is verified rather than
 * assumed, and that is what is checked here.
 */

async function scratch(): Promise<{ source: string; dest: string }> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "settled-archive-test-"));
    const source = path.join(root, "claude");
    const dest = path.join(root, "archive");
    await fs.mkdir(path.join(source, "projects", "p"), { recursive: true });
    return { source, dest };
}

const opts = (source: string, dest: string) => ({ destDir: dest, sourceDir: source, dryRun: false, verbose: false });

test("a growing transcript is appended, not re-copied", async () => {
    const { source, dest } = await scratch();
    const file = path.join(source, "projects", "p", "s.jsonl");
    const first = `${"x".repeat(200_000)}\n`;
    await fs.writeFile(file, first, "utf8");

    const r1 = await runArchive(opts(source, dest));
    assert.equal(r1.copied, 1);
    assert.ok(r1.bytesCopied >= first.length, "first run copies the whole file");

    // Append a little, as a live session does.
    const added = `${"y".repeat(500)}\n`;
    await fs.appendFile(file, added, "utf8");

    const r2 = await runArchive(opts(source, dest));
    assert.equal(r2.copied, 1);
    assert.ok(
        r2.bytesCopied < first.length / 10,
        `expected only the tail to be written, got ${r2.bytesCopied} bytes for a ${added.length}-byte append`,
    );

    // And the archived copy must be byte-identical to the source.
    const archived = await fs.readFile(path.join(dest, "projects", "p", "s.jsonl"), "utf8");
    assert.equal(archived, first + added, "appending must not corrupt or truncate the archived file");
});

test("a rewritten file falls back to a full copy rather than appending garbage", async () => {
    const { source, dest } = await scratch();
    const file = path.join(source, "projects", "p", "s.jsonl");
    await fs.writeFile(file, `${"a".repeat(100_000)}\n`, "utf8");
    await runArchive(opts(source, dest));

    // Same-prefix assumption broken: the file is rewritten, not appended to.
    const rewritten = `${"b".repeat(150_000)}\n`;
    await fs.writeFile(file, rewritten, "utf8");

    await runArchive(opts(source, dest));
    const archived = await fs.readFile(path.join(dest, "projects", "p", "s.jsonl"), "utf8");
    assert.equal(archived, rewritten, "a changed prefix must trigger a full copy, never a blind append");
});

test("a partial append self-heals on the next run", async () => {
    // A crash mid-append leaves a valid prefix of the source. The overlap check
    // must recognise it and continue from there rather than duplicating bytes.
    const { source, dest } = await scratch();
    const file = path.join(source, "projects", "p", "s.jsonl");
    const full = `${"m".repeat(80_000)}\n${"n".repeat(40_000)}\n`;
    await fs.writeFile(file, full, "utf8");

    const archivedPath = path.join(dest, "projects", "p", "s.jsonl");
    await fs.mkdir(path.dirname(archivedPath), { recursive: true });
    // Simulate the torn state directly: a strict prefix of the source.
    await fs.writeFile(archivedPath, full.slice(0, 90_000), "utf8");

    await runArchive(opts(source, dest));
    assert.equal(await fs.readFile(archivedPath, "utf8"), full, "the archive must converge on the full source");
});

test("the source is never modified", async () => {
    const { source, dest } = await scratch();
    const file = path.join(source, "projects", "p", "s.jsonl");
    const content = `${"z".repeat(50_000)}\n`;
    await fs.writeFile(file, content, "utf8");
    const before = await fs.stat(file);

    await runArchive(opts(source, dest));
    await fs.appendFile(file, "more\n", "utf8");
    await runArchive(opts(source, dest));

    const after = await fs.stat(file);
    assert.equal(await fs.readFile(file, "utf8"), `${content}more\n`);
    assert.ok(after.size > before.size, "only the test appended; the archiver must not have touched it");
});

test("an unchanged file is skipped entirely", async () => {
    const { source, dest } = await scratch();
    await fs.writeFile(path.join(source, "projects", "p", "s.jsonl"), "line\n", "utf8");
    await runArchive(opts(source, dest));
    const second = await runArchive(opts(source, dest));
    assert.equal(second.copied, 0);
    assert.equal(second.skipped, 1);
});

test("archive location resolves by explicit argument, then env, then default", () => {
    // Tests precedence rather than the ambient value. An earlier version asserted
    // the default directly and failed the moment the suite was run with
    // SETTLED_ARCHIVE_DIR set — an environment-dependent test, which is a test
    // that reports on the machine rather than on the code.
    const saved = process.env["SETTLED_ARCHIVE_DIR"];
    try {
        process.env["SETTLED_ARCHIVE_DIR"] = path.join(os.tmpdir(), "from-env");
        assert.equal(resolveArchiveDir(), path.resolve(path.join(os.tmpdir(), "from-env")), "env is used when set");
        assert.equal(
            resolveArchiveDir(path.join(os.tmpdir(), "explicit")),
            path.resolve(path.join(os.tmpdir(), "explicit")),
            "an explicit argument beats the env",
        );

        delete process.env["SETTLED_ARCHIVE_DIR"];
        assert.ok(resolveArchiveDir().includes("settled"), "the default is namespaced under settled");
    } finally {
        if (saved === undefined) delete process.env["SETTLED_ARCHIVE_DIR"];
        else process.env["SETTLED_ARCHIVE_DIR"] = saved;
    }
});

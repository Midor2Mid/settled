import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { checkHealth, type Status } from "./health.js";

/**
 * These tests exist to prove the health check can FAIL.
 *
 * A monitor that always returns green is worse than no monitor: it converts an
 * unknown into a false reassurance, and this repo has already been caught by
 * that shape three times — `npm test` reporting "pass 0", an archiver silently
 * skipping 184 files, an XML patcher reporting "already correct" after decoding
 * garbage. Asserting the healthy path only would repeat it.
 *
 * So every check below is driven to red on purpose.
 */

async function scratch(): Promise<{ archive: string; source: string }> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "settled-health-"));
    const archive = path.join(root, "archive");
    const source = path.join(root, "claude");
    await fs.mkdir(path.join(archive, "projects", "p"), { recursive: true });
    await fs.mkdir(path.join(source, "projects", "p"), { recursive: true });
    return { archive, source };
}

async function addRun(archive: string, record: object, stamp = new Date().toISOString()): Promise<void> {
    const dir = path.join(archive, "_runs");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `${stamp.replace(/[:.]/g, "-")}.json`), JSON.stringify(record), "utf8");
}

const statusOf = (checks: readonly { name: string; status: Status }[], name: string) => checks.find((c) => c.name === name)?.status;

test("a missing archive fails, it does not pass quietly", async () => {
    const { source } = await scratch();
    const report = await checkHealth(path.join(os.tmpdir(), "settled-health-does-not-exist"), source);
    assert.equal(statusOf(report.checks, "archive exists"), "fail");
    assert.equal(report.worst, "fail");
});

test("a source that moved or emptied fails", async () => {
    // The dangerous version of this: Claude Code changes where it writes, the
    // archiver keeps succeeding, and it copies nothing for weeks.
    const { archive } = await scratch();
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), "settled-empty-"));
    await addRun(archive, { startedAt: new Date().toISOString(), failed: 0 });
    const report = await checkHealth(archive, empty);
    assert.equal(statusOf(report.checks, "source reachable"), "fail");
});

test("a stale last run fails — this is the check that catches a dead scheduled task", async () => {
    const { archive, source } = await scratch();
    await fs.writeFile(path.join(source, "projects", "p", "s.jsonl"), "{}\n", "utf8");
    const longAgo = new Date(Date.now() - 9 * 3_600_000).toISOString();
    await addRun(archive, { startedAt: longAgo, failed: 0 }, longAgo);
    const report = await checkHealth(archive, source);
    assert.equal(statusOf(report.checks, "ran recently"), "fail");
    assert.match(report.checks.find((c) => c.name === "ran recently")!.detail, /9\.\d h ago|9\.\dh ago/);
});

test("no run records at all fails", async () => {
    const { archive, source } = await scratch();
    await fs.writeFile(path.join(source, "projects", "p", "s.jsonl"), "{}\n", "utf8");
    const report = await checkHealth(archive, source);
    assert.equal(statusOf(report.checks, "ran recently"), "fail");
});

test("a run that fired but failed to copy files is a failure, not a success", async () => {
    // Worse than not firing: the log looks busy.
    const { archive, source } = await scratch();
    await fs.writeFile(path.join(source, "projects", "p", "s.jsonl"), "{}\n", "utf8");
    await addRun(archive, { startedAt: new Date().toISOString(), failed: 3 });
    const report = await checkHealth(archive, source);
    assert.equal(statusOf(report.checks, "last run clean"), "fail");
});

test("transcripts present in the source but not the archive are surfaced", async () => {
    const { archive, source } = await scratch();
    for (const n of ["a", "b", "c"]) await fs.writeFile(path.join(source, "projects", "p", `${n}.jsonl`), "{}\n", "utf8");
    await fs.writeFile(path.join(archive, "projects", "p", "a.jsonl"), "{}\n", "utf8");
    await addRun(archive, { startedAt: new Date().toISOString(), failed: 0 });
    const report = await checkHealth(archive, source);
    assert.equal(statusOf(report.checks, "coverage"), "warn");
    assert.match(report.checks.find((c) => c.name === "coverage")!.detail, /2 source transcripts not yet/);
});

test("a collapsing retention window warns", async () => {
    // The canary: if the window narrows, deletion is outpacing the schedule.
    const { archive, source } = await scratch();
    await fs.writeFile(path.join(source, "projects", "p", "s.jsonl"), "{}\n", "utf8");
    const now = new Date().toISOString();
    await addRun(archive, {
        startedAt: now,
        failed: 0,
        oldestSourceIso: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        newestSourceIso: now,
    });
    const report = await checkHealth(archive, source);
    assert.equal(statusOf(report.checks, "retention window"), "warn");
});

test("a gap between runs warns even when the latest run is recent", async () => {
    // A single fresh run hides a long outage before it.
    const { archive, source } = await scratch();
    await fs.writeFile(path.join(source, "projects", "p", "s.jsonl"), "{}\n", "utf8");
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    for (const h of [30, 29, 1, 0]) await addRun(archive, { startedAt: hoursAgo(h), failed: 0 }, hoursAgo(h));
    const report = await checkHealth(archive, source);
    assert.equal(statusOf(report.checks, "cadence"), "warn");
});

test("a fully healthy archive reports ok", async () => {
    // The positive case matters too — a check that only ever fails is noise.
    const { archive, source } = await scratch();
    await fs.writeFile(path.join(source, "projects", "p", "s.jsonl"), "{}\n", "utf8");
    await fs.writeFile(path.join(archive, "projects", "p", "s.jsonl"), "{}\n", "utf8");
    const now = new Date().toISOString();
    await addRun(archive, {
        startedAt: now,
        failed: 0,
        oldestSourceIso: new Date(Date.now() - 14 * 86_400_000).toISOString(),
        newestSourceIso: now,
    });
    const report = await checkHealth(archive, source);
    assert.equal(report.worst, "ok", `expected ok, got: ${JSON.stringify(report.checks)}`);
});

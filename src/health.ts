import fs from "node:fs/promises";
import path from "node:path";
import { resolveSourceRoots } from "./sources.js";

/**
 * Health of the archiver — the one component whose failure is unrecoverable.
 *
 * Everything else here can be rebuilt from the corpus. The archive cannot: a
 * transcript missed while retention deletes it is gone, and the loss is silent.
 * On 2026-08-25 that stopped being hypothetical — asked what happened to a
 * product deleted in June, the tool correctly returned nothing, because the
 * transcripts that would have said were pruned before archiving existed.
 *
 * The design constraint is the one this project keeps relearning: **a check that
 * cannot fail is worse than none.** Every check below has a real failure mode
 * that has either happened or plausibly will, and the command exits non-zero
 * when any of them trips, so it can be scheduled and its silence trusted.
 *
 * What it deliberately does NOT do: repair anything. A health check that fixes
 * things hides the frequency of the problem, and the frequency is the signal.
 */

export type Status = "ok" | "warn" | "fail";

export interface Check {
    readonly name: string;
    readonly status: Status;
    readonly detail: string;
}

export interface HealthReport {
    readonly checks: readonly Check[];
    readonly worst: Status;
}

interface RunRecord {
    startedAt?: string;
    copied?: number;
    failed?: number;
    scanned?: number;
    oldestSourceIso?: string | null;
    newestSourceIso?: string | null;
    archiveBytesTotal?: number;
}

/** Hourly schedule plus slack for a missed firing and a slow run. */
const STALE_AFTER_HOURS = 3;
/** Below this, retention is deleting faster than the schedule can rescue. */
const WINDOW_ALARM_DAYS = 4;

async function readRuns(archiveDir: string): Promise<RunRecord[]> {
    const dir = path.join(archiveDir, "_runs");
    let names: string[];
    try {
        names = await fs.readdir(dir);
    } catch {
        return [];
    }
    const runs: RunRecord[] = [];
    // Newest last; filenames are ISO stamps, so lexical order is chronological.
    for (const name of names.sort().slice(-24)) {
        try {
            runs.push(JSON.parse(await fs.readFile(path.join(dir, name), "utf8")) as RunRecord);
        } catch {
            /* a torn record is not worth failing the whole check over */
        }
    }
    return runs;
}

async function countTranscripts(root: string): Promise<number> {
    let n = 0;
    const walk = async (dir: string): Promise<void> => {
        let entries;
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const e of entries) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) await walk(p);
            else if (e.isFile() && e.name.endsWith(".jsonl")) n++;
        }
    };
    await walk(root);
    return n;
}

export async function checkHealth(archiveDir: string, sourceDir?: string, now: Date = new Date()): Promise<HealthReport> {
    const checks: Check[] = [];
    const add = (name: string, status: Status, detail: string) => checks.push({ name, status, detail });

    const roots = resolveSourceRoots(sourceDir);
    const runs = await readRuns(archiveDir);
    const last = runs.at(-1);

    // 1. Is the archive there at all? Everything downstream is meaningless if not.
    try {
        await fs.stat(path.join(archiveDir, "projects"));
        add("archive exists", "ok", archiveDir);
    } catch {
        add("archive exists", "fail", `no projects/ under ${archiveDir} — nothing has ever been archived here`);
    }

    // 2. Is the source still where we think? Claude Code could move it, and the
    //    archiver would keep succeeding while copying nothing.
    const sourceCount = await countTranscripts(path.join(roots.claudeDir, "projects"));
    if (sourceCount === 0) {
        add("source reachable", "fail", `no transcripts under ${roots.claudeDir}/projects — moved, renamed, or emptied`);
    } else {
        add("source reachable", "ok", `${sourceCount} transcripts under ${roots.claudeDir}`);
    }

    // 3. Has it run recently? This is the check that catches the scheduled task
    //    being disabled, deleted, or silently failing to fire.
    if (!last?.startedAt) {
        add("ran recently", "fail", "no run records at all — the scheduled task has never completed");
    } else {
        const hours = (now.getTime() - Date.parse(last.startedAt)) / 3_600_000;
        const detail = `last run ${hours.toFixed(1)}h ago (${last.startedAt})`;
        add("ran recently", hours > STALE_AFTER_HOURS ? "fail" : "ok", detail);
    }

    // 4. Did it succeed? A run that fires and fails is worse than one that does
    //    not fire, because the log looks busy.
    if (last) {
        const failed = last.failed ?? 0;
        add("last run clean", failed === 0 ? "ok" : "fail", failed === 0 ? "0 file failures" : `${failed} files failed to copy`);
    }

    // 5. Is the archive keeping up with the source? The direct question: is
    //    anything unarchived right now?
    const archivedCount = await countTranscripts(path.join(archiveDir, "projects"));
    const missing = sourceCount - archivedCount;
    if (sourceCount === 0) {
        add("coverage", "warn", "cannot compare — no source transcripts found");
    } else if (missing > 0) {
        add("coverage", "warn", `${missing} source transcripts not yet in the archive (normal briefly after a new session starts)`);
    } else {
        add("coverage", "ok", `${archivedCount} archived vs ${sourceCount} in source`);
    }

    // 6. The retention canary. If the window narrows, deletion is outpacing the
    //    schedule and the archive is the only copy sooner than expected.
    if (last?.oldestSourceIso && last?.newestSourceIso) {
        const days = (Date.parse(last.newestSourceIso) - Date.parse(last.oldestSourceIso)) / 86_400_000;
        const detail = `${days.toFixed(1)} days of history still on disk (oldest ${last.oldestSourceIso.slice(0, 10)})`;
        add("retention window", days < WINDOW_ALARM_DAYS ? "warn" : "ok", detail);
    }

    // 7. Cadence. A single recent run can hide a long gap before it.
    if (runs.length >= 3) {
        let biggestGapH = 0;
        for (let i = 1; i < runs.length; i++) {
            const a = runs[i - 1]?.startedAt;
            const b = runs[i]?.startedAt;
            if (!a || !b) continue;
            biggestGapH = Math.max(biggestGapH, (Date.parse(b) - Date.parse(a)) / 3_600_000);
        }
        add(
            "cadence",
            biggestGapH > STALE_AFTER_HOURS ? "warn" : "ok",
            `largest gap in the last ${runs.length} runs: ${biggestGapH.toFixed(1)}h`,
        );
    }

    const worst: Status = checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "warn") ? "warn" : "ok";
    return { checks, worst };
}

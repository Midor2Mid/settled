import path from "node:path";
import fs from "node:fs/promises";
import { homedir } from "node:os";
import { discoverSourceFiles, resolveSourceRoots, type SourceFile } from "./sources.js";

/**
 * The archive job. Constraint #1 of this product is "never inject"; the
 * equivalent rule here is **never mutate the source**. This module opens
 * ~/.claude strictly for reading, and never deletes anything in the archive.
 *
 * Why this exists at all: Claude Code prunes old transcripts on a retention
 * timer. Measured 2026-08-24, only ~2 weeks survived on this machine. Whatever
 * is not copied out is eventually gone, so this runs before any parsing or
 * extraction feature.
 */

export type CopyReason = "new" | "grown" | "changed";

export interface ArchiveOptions {
    readonly destDir: string;
    readonly sourceDir?: string | undefined;
    readonly dryRun: boolean;
    readonly verbose: boolean;
    readonly includeFileHistory?: boolean | undefined;
}

export interface ArchiveResult {
    readonly startedAt: string;
    readonly finishedAt: string;
    readonly destDir: string;
    readonly scanned: number;
    readonly copied: number;
    readonly skipped: number;
    readonly failed: number;
    readonly bytesCopied: number;
    readonly archiveBytesTotal: number;
    /** Oldest surviving source transcript — the retention canary. */
    readonly oldestSourceIso: string | null;
    readonly newestSourceIso: string | null;
    readonly dryRun: boolean;
    readonly failures: readonly { relPath: string; error: string }[];
}

export function resolveArchiveDir(override?: string): string {
    if (override) return path.resolve(override);
    const fromEnv = process.env["SETTLED_ARCHIVE_DIR"];
    if (fromEnv) return path.resolve(fromEnv);
    const localAppData = process.env["LOCALAPPDATA"];
    const base = localAppData ?? path.join(homedir(), ".local", "share");
    return path.join(base, "settled", "archive");
}

/**
 * Decide whether a source file needs copying. Transcripts are append-only
 * within a live session, so a size increase is the common case and is not a
 * conflict — the newer, longer file simply supersedes what we hold.
 */
async function needsCopy(src: SourceFile, destPath: string): Promise<CopyReason | null> {
    let destStat;
    try {
        destStat = await fs.stat(destPath);
    } catch {
        return "new";
    }
    if (src.sizeBytes > destStat.size) return "grown";
    if (src.sizeBytes !== destStat.size) return "changed";
    // Same size but a newer write: treat as changed rather than assume identical.
    if (src.modifiedMs > destStat.mtimeMs + 1000) return "changed";
    return null;
}

/**
 * Append only the new tail of a growing file.
 *
 * Transcripts are append-only JSONL, and re-copying them whole is what the
 * archive was doing: measured over eight hourly runs, each copied ~150 MB while
 * the archive itself grew ~4 MB. Roughly 36 bytes rewritten for every new byte
 * preserved, about 3.6 GB of writes a day, and worsening as sessions grow.
 *
 * Safety rests on verifying the overlap rather than assuming it. The last window
 * of the destination is compared against the same byte range of the source; only
 * on an exact match is the remainder appended. Any mismatch — a rewritten file, a
 * truncation, a format change — falls back to a full copy.
 *
 * A crash mid-append is self-healing: a partial append is still a valid prefix of
 * the source, so the next run's overlap check succeeds and continues from the new
 * length. And the reader already tolerates a torn final line, because a live
 * session produces one anyway.
 */
const OVERLAP_WINDOW = 64 * 1024;

/**
 * Whether the archived copy is a verified prefix of the source, so only the
 * tail needs writing. Split out from the append itself so the dry-run can ask
 * the same question without writing: a prediction computed by different
 * reasoning than the copy is a prediction that drifts, and this one drifted
 * high: measured 2026-09-02, two grown transcripts whose copy wrote 132 KB were
 * predicted at 1,541 KB, the sum of both whole files.
 */
async function appendableFrom(src: string, dest: string, destSize: number): Promise<boolean> {
    if (destSize === 0) return false;
    const window = Math.min(OVERLAP_WINDOW, destSize);
    const start = destSize - window;

    let srcHandle;
    let destHandle;
    try {
        srcHandle = await fs.open(src, "r");
        destHandle = await fs.open(dest, "r");

        const a = Buffer.alloc(window);
        const b = Buffer.alloc(window);
        await srcHandle.read(a, 0, window, start);
        await destHandle.read(b, 0, window, start);
        return a.equals(b);
    } catch {
        return false;
    } finally {
        await srcHandle?.close().catch(() => {});
        await destHandle?.close().catch(() => {});
    }
}

/** Bytes a copy of this file will actually write, without writing them. */
async function bytesToWrite(src: SourceFile, destPath: string, reason: CopyReason): Promise<number> {
    if (reason !== "grown") return src.sizeBytes;
    const destSize = (await fs.stat(destPath).catch(() => null))?.size ?? 0;
    return (await appendableFrom(src.absPath, destPath, destSize)) ? src.sizeBytes - destSize : src.sizeBytes;
}

async function tryAppendTail(src: string, dest: string, destSize: number): Promise<boolean> {
    if (!(await appendableFrom(src, dest, destSize))) return false;

    let srcHandle;
    try {
        srcHandle = await fs.open(src, "r");
        const tail = await srcHandle.readFile();
        await fs.appendFile(dest, tail.subarray(destSize));
        return true;
    } catch {
        // A failed append falls back to a whole-file copy, which self-heals a
        // partial write on the next run.
        return false;
    } finally {
        await srcHandle?.close().catch(() => {});
    }
}

/**
 * Copy via a temp file in the destination directory, then rename. A crash
 * mid-copy therefore leaves the previous good copy intact rather than a
 * truncated one.
 *
 * Note: a live session file may be appended to *while* we read it. A torn
 * final line is acceptable and recoverable — the format is line-delimited, and
 * the next run supersedes it with a longer copy.
 */
async function copyAtomic(src: string, dest: string): Promise<void> {
    await fs.mkdir(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.settled-tmp-${process.pid}`;
    try {
        await fs.copyFile(src, tmp);
        await fs.rename(tmp, dest);
    } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
    }
}

async function directorySize(dir: string): Promise<number> {
    let total = 0;
    const walk = async (d: string): Promise<void> => {
        let entries;
        try {
            entries = await fs.readdir(d, { withFileTypes: true });
        } catch {
            return;
        }
        for (const e of entries) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) await walk(p);
            else if (e.isFile()) {
                try {
                    total += (await fs.stat(p)).size;
                } catch {
                    /* vanished mid-walk; ignore */
                }
            }
        }
    };
    await walk(dir);
    return total;
}

export async function runArchive(options: ArchiveOptions): Promise<ArchiveResult> {
    const startedAt = new Date();
    const roots = resolveSourceRoots(options.sourceDir);
    const sources = await discoverSourceFiles(roots, { includeFileHistory: options.includeFileHistory });

    let copied = 0;
    let skipped = 0;
    let bytesCopied = 0;
    const failures: { relPath: string; error: string }[] = [];

    for (const src of sources) {
        const destPath = path.join(options.destDir, src.relPath);
        let reason: CopyReason | null;
        try {
            reason = await needsCopy(src, destPath);
        } catch (err) {
            failures.push({ relPath: src.relPath, error: String(err) });
            continue;
        }

        if (!reason) {
            skipped++;
            if (options.verbose) console.log(`  skip   ${src.relPath}`);
            continue;
        }

        if (options.dryRun) {
            copied++;
            bytesCopied += await bytesToWrite(src, destPath, reason);
            console.log(`  ${reason.padEnd(7)}${src.relPath}`);
            continue;
        }

        try {
            let wrote = src.sizeBytes;
            if (reason === "grown") {
                const destSize = (await fs.stat(destPath).catch(() => null))?.size ?? 0;
                if (await tryAppendTail(src.absPath, destPath, destSize)) {
                    wrote = src.sizeBytes - destSize;
                } else {
                    await copyAtomic(src.absPath, destPath);
                }
            } else {
                await copyAtomic(src.absPath, destPath);
            }
            copied++;
            bytesCopied += wrote;
            if (options.verbose) console.log(`  ${reason.padEnd(7)}${src.relPath}`);
        } catch (err) {
            failures.push({ relPath: src.relPath, error: err instanceof Error ? err.message : String(err) });
        }
    }

    const finishedAt = new Date();
    // Only transcripts age out, so the retention window must be measured on
    // transcripts alone. Curated memory files survive far longer and would
    // otherwise make the window look reassuringly wide.
    const transcripts = sources.filter((s) => s.isTranscript);
    const result: ArchiveResult = {
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        destDir: options.destDir,
        scanned: sources.length,
        copied,
        skipped,
        failed: failures.length,
        bytesCopied,
        archiveBytesTotal: options.dryRun ? 0 : await directorySize(options.destDir),
        oldestSourceIso: transcripts[0] ? new Date(transcripts[0].modifiedMs).toISOString() : null,
        newestSourceIso: transcripts.at(-1) ? new Date(transcripts.at(-1)!.modifiedMs).toISOString() : null,
        dryRun: options.dryRun,
        failures,
    };

    if (!options.dryRun) {
        // Append-only run log. Doubles as the record of when the window was
        // observed, which is the only way to notice retention shrinking.
        const runsDir = path.join(options.destDir, "_runs");
        await fs.mkdir(runsDir, { recursive: true });
        const stamp = startedAt.toISOString().replace(/[:.]/g, "-");
        await fs.writeFile(path.join(runsDir, `${stamp}.json`), JSON.stringify(result, null, 2), "utf8");
    }

    return result;
}

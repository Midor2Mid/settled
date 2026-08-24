import { homedir } from "node:os";
import path from "node:path";
import fs from "node:fs/promises";

/**
 * Discovery of what Claude Code leaves on disk.
 *
 * Measured 2026-08-24 (see ROADMAP decisions log). Under ~/.claude:
 *
 *   projects/<slug>/<session>.jsonl                    session transcript
 *   projects/<slug>/<session>/subagents/*.jsonl|.json  sidechain transcripts + meta
 *   projects/<slug>/<session>/tool-results/*.txt       offloaded tool output
 *   projects/<slug>/memory/*.md                        curated per-project facts
 *   projects/<slug>/sessions-index.json                session index
 *   history.jsonl, CLAUDE.md, settings.json            global
 *   plans/, agents/, commands/                         authored artifacts
 *
 * Design rule, learned the hard way: **do not pattern-match filenames.** The
 * first version of this module archived only `*.jsonl` plus `subagents/`, and
 * silently missed 184 files — including `memory/*.md`, which is the highest-signal
 * material in the corpus and the *only* surviving record for 19 projects whose
 * transcripts retention had already deleted. Recurse and take everything; an
 * unknown file is a file worth keeping, not a file to skip.
 */

export interface SourceFile {
    /** Absolute path on disk. */
    readonly absPath: string;
    /** Path relative to the archive root, preserving the source layout. */
    readonly relPath: string;
    readonly sizeBytes: number;
    readonly modifiedMs: number;
    /** True for session/sidechain transcripts — the files retention deletes. */
    readonly isTranscript: boolean;
}

export interface SourceRoots {
    readonly claudeDir: string;
    readonly projectsDir: string;
}

/** What to sweep, relative to ~/.claude. Directories are taken recursively. */
const DIRECTORY_SPECS = [
    "projects", // transcripts, subagents, tool-results, per-project memory
    "plans",
    "agents",
    "commands",
] as const;

const FILE_SPECS = ["history.jsonl", "CLAUDE.md", "settings.json"] as const;

/**
 * Excluded deliberately. `file-history/` is ~21 MB across 1,235 edit snapshots
 * and carries no decision content the transcripts don't already hold. Opt in
 * with `--include-file-history` if that judgement turns out to be wrong.
 */
const OPTIONAL_DIRECTORY_SPECS = ["file-history"] as const;

export function resolveSourceRoots(override?: string): SourceRoots {
    const claudeDir = override ?? process.env["SETTLED_CLAUDE_DIR"] ?? path.join(homedir(), ".claude");
    return { claudeDir, projectsDir: path.join(claudeDir, "projects") };
}

async function statSafe(p: string) {
    try {
        return await fs.stat(p);
    } catch {
        return null;
    }
}

/** A transcript is what retention deletes; everything else is comparatively durable. */
function looksLikeTranscript(relPath: string): boolean {
    if (!relPath.startsWith("projects")) return false;
    return relPath.endsWith(".jsonl");
}

async function walk(absDir: string, relDir: string, out: SourceFile[]): Promise<void> {
    let entries;
    try {
        entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
        return; // missing or unreadable — not an error, just nothing to archive
    }
    for (const entry of entries) {
        const abs = path.join(absDir, entry.name);
        const rel = path.join(relDir, entry.name);
        if (entry.isDirectory()) {
            await walk(abs, rel, out);
            continue;
        }
        if (!entry.isFile()) continue; // skip sockets, symlinks, oddities
        if (entry.name.includes(".settled-tmp-")) continue; // our own partial copies
        const st = await statSafe(abs);
        if (!st) continue;
        out.push({
            absPath: abs,
            relPath: rel,
            sizeBytes: st.size,
            modifiedMs: st.mtimeMs,
            isTranscript: looksLikeTranscript(rel),
        });
    }
}

export interface DiscoverOptions {
    readonly includeFileHistory?: boolean | undefined;
}

/**
 * Everything worth archiving, ordered oldest-modified first — so a run
 * interrupted partway through has still rescued whatever is closest to deletion.
 */
export async function discoverSourceFiles(roots: SourceRoots, options: DiscoverOptions = {}): Promise<SourceFile[]> {
    const found: SourceFile[] = [];

    const dirs: readonly string[] = options.includeFileHistory
        ? [...DIRECTORY_SPECS, ...OPTIONAL_DIRECTORY_SPECS]
        : DIRECTORY_SPECS;

    for (const spec of dirs) {
        await walk(path.join(roots.claudeDir, spec), spec, found);
    }

    for (const name of FILE_SPECS) {
        const abs = path.join(roots.claudeDir, name);
        const st = await statSafe(abs);
        if (st?.isFile()) {
            found.push({ absPath: abs, relPath: name, sizeBytes: st.size, modifiedMs: st.mtimeMs, isTranscript: false });
        }
    }

    found.sort((a, b) => a.modifiedMs - b.modifiedMs);
    return found;
}

#!/usr/bin/env node
import { runArchive, resolveArchiveDir } from "./archive.js";
import { resolveSourceRoots } from "./sources.js";

const USAGE = `settled — answers "was this decided, and where?"

Usage:
  settled archive [options]     Copy Claude Code transcripts somewhere durable

Options:
  --dest <dir>      Archive destination (default: %LOCALAPPDATA%\\settled\\archive,
                    or $SETTLED_ARCHIVE_DIR)
  --source <dir>    Claude directory to read (default: ~/.claude, or
                    $SETTLED_CLAUDE_DIR)
  --dry-run         Show what would be copied. Writes nothing.
  --verbose, -v     List every file, not just the summary.
  --include-file-history
                    Also archive file-history/ (~21 MB of edit snapshots,
                    judged to carry no decision content). Off by default.
  --help, -h        This.

Why archive first: Claude Code prunes old transcripts on a retention timer.
Whatever is not copied out is eventually gone, so this runs before any
extraction feature exists. It only ever reads the source, and never deletes
anything in the archive.
`;

function flagValue(argv: readonly string[], name: string): string | undefined {
    const i = argv.indexOf(name);
    if (i === -1) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) {
        console.error(`Error: ${name} needs a value.`);
        process.exit(2);
    }
    return v;
}

function formatBytes(n: number): string {
    if (n < 1024) return `${n} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let v = n / 1024;
    let u = 0;
    while (v >= 1024 && u < units.length - 1) {
        v /= 1024;
        u++;
    }
    return `${v.toFixed(1)} ${units[u]}`;
}

function daysBetween(aIso: string, bIso: string): number {
    return Math.round((Date.parse(bIso) - Date.parse(aIso)) / 86_400_000);
}

async function cmdArchive(argv: readonly string[]): Promise<number> {
    const destDir = resolveArchiveDir(flagValue(argv, "--dest"));
    const sourceDir = flagValue(argv, "--source");
    const dryRun = argv.includes("--dry-run");
    const verbose = argv.includes("--verbose") || argv.includes("-v");
    const includeFileHistory = argv.includes("--include-file-history");

    const roots = resolveSourceRoots(sourceDir);
    console.log(`source  ${roots.claudeDir}`);
    console.log(`archive ${destDir}${dryRun ? "  (dry run — nothing will be written)" : ""}`);
    console.log("");

    const r = await runArchive({ destDir, sourceDir, dryRun, verbose, includeFileHistory });

    console.log("");
    console.log(`scanned ${r.scanned} files — copied ${r.copied}, unchanged ${r.skipped}, failed ${r.failed}`);
    console.log(`${dryRun ? "would copy" : "copied"} ${formatBytes(r.bytesCopied)}`);
    if (!dryRun) console.log(`archive now holds ${formatBytes(r.archiveBytesTotal)}`);

    if (r.oldestSourceIso && r.newestSourceIso) {
        const span = daysBetween(r.oldestSourceIso, r.newestSourceIso);
        console.log("");
        console.log(`retention window on disk: ${span} day(s)`);
        console.log(`  oldest surviving transcript  ${r.oldestSourceIso}`);
        console.log(`  newest                       ${r.newestSourceIso}`);
        if (span <= 3) {
            console.log("");
            console.log("  WARNING: the window is very short. Anything not already archived is likely gone.");
        }
    }

    if (r.failures.length > 0) {
        console.log("");
        console.log("failures:");
        for (const f of r.failures.slice(0, 20)) console.log(`  ${f.relPath}: ${f.error}`);
        if (r.failures.length > 20) console.log(`  ...and ${r.failures.length - 20} more`);
        return 1;
    }
    return 0;
}

async function main(): Promise<number> {
    const argv = process.argv.slice(2);
    if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
        console.log(USAGE);
        return argv.length === 0 ? 2 : 0;
    }
    const command = argv[0];
    switch (command) {
        case "archive":
            return cmdArchive(argv.slice(1));
        default:
            console.error(`Unknown command: ${command}\n`);
            console.log(USAGE);
            return 2;
    }
}

main().then(
    (code) => process.exit(code),
    (err) => {
        console.error(err instanceof Error ? err.stack : String(err));
        process.exit(1);
    },
);

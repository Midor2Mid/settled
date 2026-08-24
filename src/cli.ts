#!/usr/bin/env node
import { runArchive, resolveArchiveDir } from "./archive.js";
import { resolveSourceRoots } from "./sources.js";
import { listTranscriptFiles, readSession, type Session, type TurnRole } from "./reader.js";

const USAGE = `settled — answers "was this decided, and where?"

Usage:
  settled archive [options]        Copy Claude Code transcripts somewhere durable
  settled sessions [options]       List archived sessions, newest first
  settled show <id-prefix> [opts]  Print one session's conversation

Common options:
  --archive <dir>   Archive location (default: %LOCALAPPDATA%\\settled\\archive,
                    or $SETTLED_ARCHIVE_DIR)
  --help, -h        This.

archive options:
  --source <dir>    Claude directory to read (default: ~/.claude, or
                    $SETTLED_CLAUDE_DIR)
  --dry-run         Show what would be copied. Writes nothing.
  --verbose, -v     List every file, not just the summary.
  --include-file-history
                    Also archive file-history/ (~21 MB of edit snapshots,
                    judged to carry no decision content). Off by default.

sessions options:
  --project <text>  Only sessions whose project slug contains <text>.
  --limit <n>       How many to list (default 30). Use 0 for all.
  --sidechains      Include subagent transcripts (hidden by default).

show options:
  --thinking        Include the assistant's reasoning blocks.
  --tools           Include tool_use / tool_result markers.
  --full            Do not truncate long turns.

Why archive first: Claude Code prunes old transcripts on a retention timer.
Whatever is not copied out is eventually gone, so the archive runs before any
reading feature. It only ever reads the source, and never deletes.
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

/** Local-time day + minute, which is how a person remembers when they worked. */
function localStamp(iso: string | null): string {
    if (!iso) return "(no time)  ";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "(bad time) ";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function oneLine(text: string, max: number): string {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

async function cmdArchive(argv: readonly string[]): Promise<number> {
    const destDir = resolveArchiveDir(flagValue(argv, "--dest") ?? flagValue(argv, "--archive"));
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

async function loadSessions(archiveDir: string, includeSidechains: boolean): Promise<Session[]> {
    const files = await listTranscriptFiles(archiveDir);
    const sessions: Session[] = [];
    for (const file of files) {
        try {
            const s = await readSession(file);
            if (!includeSidechains && s.isSidechain) continue;
            sessions.push(s);
        } catch {
            // A single unreadable transcript must not abort the listing.
        }
    }
    return sessions;
}

async function cmdSessions(argv: readonly string[]): Promise<number> {
    const archiveDir = resolveArchiveDir(flagValue(argv, "--archive"));
    const project = flagValue(argv, "--project");
    const limitRaw = flagValue(argv, "--limit");
    const limit = limitRaw === undefined ? 30 : Number.parseInt(limitRaw, 10);
    const includeSidechains = argv.includes("--sidechains");

    if (Number.isNaN(limit) || limit < 0) {
        console.error("Error: --limit needs a non-negative number.");
        return 2;
    }

    let sessions = await loadSessions(archiveDir, includeSidechains);
    if (sessions.length === 0) {
        console.log(`No transcripts found under ${archiveDir}.`);
        console.log(`Run "settled archive" first.`);
        return 1;
    }

    const total = sessions.length;
    if (project) {
        const needle = project.toLowerCase();
        sessions = sessions.filter((s) => s.projectSlug.toLowerCase().includes(needle));
    }
    const matched = sessions.length;
    const shown = limit === 0 ? sessions : sessions.slice(0, limit);

    for (const s of shown) {
        const id = (s.id ?? "????????").slice(0, 8);
        const title =
            s.title ??
            (s.agentName ? `[agent] ${s.agentName}` : null) ??
            oneLine(s.turns.find((t) => t.role === "human")?.text ?? "(no human turns)", 58);
        console.log(
            `${localStamp(s.startedAt)}  ${id}  ${String(s.humanTurns).padStart(3)}h ${String(s.assistantTurns).padStart(3)}a  ${oneLine(title, 58)}`,
        );
        console.log(`${" ".repeat(18)}  ${s.projectSlug}`);
    }

    console.log("");
    console.log(
        `${shown.length} shown of ${matched} matching${project ? ` "${project}"` : ""} (${total} archived${includeSidechains ? ", sidechains included" : ""})`,
    );

    const unknown = new Map<string, number>();
    let malformed = 0;
    for (const s of sessions) {
        malformed += s.malformedLines;
        for (const [k, v] of Object.entries(s.unknownLineTypes)) unknown.set(k, (unknown.get(k) ?? 0) + v);
    }
    if (unknown.size > 0) {
        // Surfaced, not swallowed: an unfamiliar line type is how a vendor format
        // change announces itself.
        console.log(`unhandled line types: ${[...unknown].map(([k, v]) => `${k}×${v}`).join(", ")}`);
    }
    if (malformed > 0) console.log(`malformed lines skipped: ${malformed} (torn final lines in live sessions are normal)`);
    return 0;
}

const ROLE_LABEL: Record<TurnRole, string> = {
    human: "you",
    assistant: "claude",
    thinking: "(thinking)",
    tool_use: "-> tool",
    tool_result: "<- tool",
    meta: "(injected)",
};

async function cmdShow(argv: readonly string[]): Promise<number> {
    const prefix = argv[0];
    if (!prefix || prefix.startsWith("--")) {
        console.error("Error: show needs a session id prefix. Try: settled sessions");
        return 2;
    }
    const archiveDir = resolveArchiveDir(flagValue(argv, "--archive"));
    const withThinking = argv.includes("--thinking");
    const withTools = argv.includes("--tools");
    const full = argv.includes("--full");

    const sessions = await loadSessions(archiveDir, true);
    const matches = sessions.filter((s) => (s.id ?? "").startsWith(prefix));
    if (matches.length === 0) {
        console.error(`No archived session id starts with "${prefix}".`);
        return 1;
    }

    // Subagent transcripts carry the PARENT's sessionId, so an id resolves to the
    // main session plus one file per sidechain. Split them rather than calling it
    // an ambiguous match.
    const mains = matches.filter((m) => !m.isSidechain);
    const sidechains = matches.filter((m) => m.isSidechain);

    if (mains.length === 0) {
        console.error(`"${prefix}" matches only sidechain transcripts, with no main session archived.`);
        for (const m of sidechains.slice(0, 10)) console.error(`  ${m.filePath}`);
        return 1;
    }
    if (mains.length > 1) {
        const distinct = new Set(mains.map((m) => m.id));
        console.error(`"${prefix}" matches ${distinct.size} sessions. Be more specific:`);
        for (const m of mains.slice(0, 10)) console.error(`  ${m.id}  ${m.projectSlug}`);
        return 2;
    }

    const s = mains[0]!;
    console.log(`${s.title ?? "(untitled)"}`);
    console.log(`id       ${s.id}`);
    console.log(`project  ${s.projectSlug}`);
    console.log(`cwd      ${s.cwd ?? "(unknown)"}${s.gitBranch ? `   branch ${s.gitBranch}` : ""}`);
    console.log(`when     ${localStamp(s.startedAt)} → ${localStamp(s.endedAt)}`);
    console.log(`turns    ${s.humanTurns} human, ${s.assistantTurns} assistant, ${s.turns.length} total`);
    if (s.agentName) console.log(`agent    ${s.agentName}`);
    console.log(`file     ${s.filePath}`);
    if (sidechains.length > 0) {
        const totals = sidechains.reduce((n, c) => n + c.turns.length, 0);
        console.log(`sidechns ${sidechains.length} subagent transcript(s), ${totals} turns — see --sidechains on "settled sessions"`);
    }
    for (const a of s.artifacts) console.log(`artifact ${a.title ?? "(untitled)"}  ${a.url ?? ""}`);
    console.log("");

    const wanted = new Set<TurnRole>(["human", "assistant"]);
    if (withThinking) wanted.add("thinking");
    if (withTools) {
        wanted.add("tool_use");
        wanted.add("tool_result");
    }

    for (const turn of s.turns) {
        if (!wanted.has(turn.role)) continue;
        const label = turn.role === "tool_use" ? `-> ${turn.toolName ?? "tool"}` : ROLE_LABEL[turn.role];
        const when = turn.timestamp ? localStamp(turn.timestamp).slice(11) : "     ";
        if (turn.role === "tool_use" || turn.role === "tool_result") {
            console.log(`${when} ${label}`);
            continue;
        }
        console.log(`${when} ${label}:`);
        const body = full ? turn.text.trimEnd() : oneLine(turn.text, 600);
        for (const line of body.split("\n")) console.log(`  ${line}`);
        console.log("");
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
        case "sessions":
            return cmdSessions(argv.slice(1));
        case "show":
            return cmdShow(argv.slice(1));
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

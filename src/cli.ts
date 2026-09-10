#!/usr/bin/env node
import path from "node:path";
import { runArchive, resolveArchiveDir } from "./archive.js";
import { resolveSourceRoots } from "./sources.js";
import { listTranscriptFiles, readSession, type Session, type TurnRole } from "./reader.js";
import { findDecisions, queryTerms, scoreAgainstQuery, termWeights, type DecisionCandidate } from "./decisions.js";
import { findGitDecisions } from "./git.js";
import { findDocsDecisions } from "./docs.js";
import { NEVER_PUBLISH_SOURCES, forbiddenTicketKeys } from "./export.js";
import { parseChatThread, type ChatRoleMapping } from "./chat.js";
import { checkHealth, type Status } from "./health.js";

const USAGE = `settled - answers "was this decided, and where?"

Usage:
  settled archive [options]        Copy Claude Code transcripts somewhere durable
  settled sessions [options]       List archived sessions, newest first
  settled show <id-prefix> [opts]  Print one session's conversation
  settled ask "<question>"         Was this decided, and where?
  settled decisions [options]      Every decision candidate, newest first
  settled ingest-thread [options]  Read a pasted chat thread on stdin and answer
                                   questions about it. Stores nothing.
  settled doctor [options]         Is the archiver healthy? Exits non-zero if not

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

ask / decisions options:
  --project <text>  Only sessions or repos whose name contains <text>.
  --no-git          Skip git history. By default it is read too.
  --no-docs         Skip repo docs (README/ROADMAP/CONSTRAINTS and friends).
  --git-only        Git history only.
  --docs-only       Repo docs only.
  --limit <n>       How many to show (ask: 8, decisions: 40). 0 for all.
  --kind <k>        Only directive | constraint | rejection | defect | approval |
                    preference | recorded.
  --before <date>   Only what was decided before <date>, e.g. 2026-08-26.
  --context         Show what each decision was a reply to.
  --markdown        Emit a citable Markdown log instead of terminal output.
  --json            Emit the candidates as JSON, for generating a page from.

ingest-thread options:
  --ask "<q>"       Rank the thread against a question. Without it, list every
                    candidate the thread contains.
  --mapping <m>     all-human (default) or others-as-assistant. Chat has no
                    assistant, so all-human is almost always right; the other
                    mapping is kept for completeness and rarely finds anything.
  --me <name>       Your display name, exactly as it appears in the paste.
                    Required by others-as-assistant, ignored by all-human.
  --date <date>     Anchor the clock times, e.g. 2026-09-09. Teams pastes carry
                    a time but no day; without this, timestamps stay empty.
  --limit <n>       How many to show (with --ask: 8, otherwise 40). 0 for all.
  --kind <k>        As above.
  --context         Show what each decision was a reply to.

  Nothing is stored, deliberately: a folder of saved threads is the supply-push
  landfill this tool exists not to be. Nothing is published either - chat is
  denied in NEVER_PUBLISH_SOURCES, so --markdown is refused here. Those are
  other people's words, in someone else's tenant.

  Paste shapes it reads:
    Alice Nguyen / 10:32 AM / message   (name line, time line, body)
    Alice Nguyen<TAB>10:32 AM           (name and time on one line)
    [10:32 AM] Alice Nguyen: message    (inline)
  It refuses a paste it cannot read rather than reporting an empty thread.

Extraction is deterministic and citation-first: every line is literal text from
a transcript, so it can be wrong but never invented. It finds candidates; you
judge them.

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
    console.log(`archive ${destDir}${dryRun ? "  (dry run - nothing will be written)" : ""}`);
    console.log("");

    const r = await runArchive({ destDir, sourceDir, dryRun, verbose, includeFileHistory });

    console.log("");
    console.log(`scanned ${r.scanned} files - copied ${r.copied}, unchanged ${r.skipped}, failed ${r.failed}`);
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

/**
 * Sessions from the archive *and* the live Claude directory.
 *
 * Reading the archive alone is a correctness bug for a "was this decided?" tool:
 * the archive lags up to an hour behind the scheduled run, so a decision taken
 * twenty minutes ago is answered with "never settled" — the misleading silence
 * this product exists to remove. Live wins on ties, since a growing session file
 * is a superset of the copy taken earlier.
 */
async function loadSessions(archiveDir: string, includeSidechains: boolean, liveDir?: string): Promise<Session[]> {
    const roots = [archiveDir, liveDir ?? resolveSourceRoots().claudeDir];
    const byKey = new Map<string, Session>();

    for (const root of roots) {
        for (const file of await listTranscriptFiles(root)) {
            let s: Session;
            try {
                s = await readSession(file);
            } catch {
                continue; // one unreadable transcript must not abort the listing
            }
            if (!includeSidechains && s.isSidechain) continue;
            // Sidechains share the parent's sessionId, so the filename must be
            // part of the identity or they collapse into one another.
            const key = `${s.id ?? "?"}|${path.basename(s.filePath)}`;
            const existing = byKey.get(key);
            if (!existing || s.turns.length >= existing.turns.length) byKey.set(key, s);
        }
    }

    return [...byKey.values()].sort((a, b) => Date.parse(b.startedAt ?? "0") - Date.parse(a.startedAt ?? "0"));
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
        console.log(`sidechns ${sidechains.length} subagent transcript(s), ${totals} turns - see --sidechains on "settled sessions"`);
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

const KIND_LABEL: Record<string, string> = {
    directive: "did",
    constraint: "won't",
    rejection: "no",
    defect: "broke",
    approval: "ok'd",
    preference: "wants",
    recorded: "said",
};

async function collectDecisions(
    archiveDir: string,
    project?: string,
    sources: { transcripts: boolean; git: boolean; docs: boolean } = { transcripts: true, git: true, docs: true },
): Promise<DecisionCandidate[]> {
    const needle = project?.toLowerCase();
    const all: DecisionCandidate[] = [];

    if (sources.transcripts) {
        // Sidechains excluded: subagent turns are instructions I wrote to an agent,
        // not decisions taken with a human.
        for (const s of await loadSessions(archiveDir, false)) {
            if (needle && !s.projectSlug.toLowerCase().includes(needle)) continue;
            all.push(...findDecisions(s));
        }
    }

    if (sources.git) {
        // Transcripts hold the deliberation; git holds what survived it, and is
        // not deleted on a retention timer. "Was this decided" wants both.
        for (const c of await findGitDecisions()) {
            if (needle && !c.projectSlug.toLowerCase().includes(needle)) continue;
            all.push(c);
        }
    }

    if (sources.docs) {
        // The docs hold what somebody sat down and wrote as settled — including
        // this project's own dated decisions table, which the tool could not read
        // until 2026-09-02. Never published; see NEVER_PUBLISH_SOURCES.
        for (const c of await findDocsDecisions()) {
            if (needle && !c.projectSlug.toLowerCase().includes(needle)) continue;
            all.push(c);
        }
    }

    return all;
}

/**
 * `--kind`, validated once for both commands whose help advertises it.
 *
 * It lived inside `cmdDecisions` and `cmdAsk` never read it, so for a week
 * `ask --kind recorded` returned constraints and rejections unchanged and
 * `ask --kind nonsense` was accepted in silence. Validation belongs next to the
 * flag, not inside one of its two callers.
 */
/**
 * `--before <date>`: what was decided up to a point, excluding everything since.
 *
 * Added for measurement integrity before convenience. `ask` reads the live
 * Claude directory by design, so an eval that shells out to it while the session
 * under measurement is still being written is measuring itself — on 2026-09-02
 * two of eight eval cases were satisfied by this conversation's own transcript
 * quoting the query back. A time-scoped question is reproducible; an unscoped
 * one against a live corpus is not.
 *
 * It refuses a date it cannot read rather than passing everything, because a
 * filter that silently does not filter is this project's most-repeated bug.
 */
function requestedBefore(argv: readonly string[]): { ok: true; before: number | undefined } | { ok: false } {
    const raw = flagValue(argv, "--before");
    if (raw === undefined) return { ok: true, before: undefined };

    // A bare date means local midnight, because every line this filters is
    // *printed* in local time. Date.parse treats "2026-09-02" as UTC, which at
    // +07:00 left a seven-hour window where "before 2026-09-02" still returned
    // 2026-09-02 entries — and that window is exactly where the session running
    // the eval lived, so the eval went on measuring itself while apparently
    // scoped away from itself.
    const bareDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (bareDate) {
        const [, y, m, d] = bareDate;
        return { ok: true, before: new Date(Number(y), Number(m) - 1, Number(d)).getTime() };
    }

    const at = Date.parse(raw);
    if (Number.isNaN(at)) {
        console.error(`Error: --before needs a date this can read, e.g. --before 2026-08-26. Got "${raw}".`);
        return { ok: false };
    }
    return { ok: true, before: at };
}

/** Undated candidates are kept: a missing timestamp is not evidence of lateness. */
function beforeFilter(before: number | undefined): (c: DecisionCandidate) => boolean {
    if (before === undefined) return () => true;
    return (c) => {
        if (!c.timestamp) return true;
        const at = Date.parse(c.timestamp);
        return Number.isNaN(at) || at < before;
    };
}

/**
 * `--limit`, validated. `Number.parseInt("abc", 10)` is NaN, and `slice(0, NaN)`
 * returns nothing - so a typo printed an empty list and exited 0, which reads as
 * "there is nothing here". A negative value silently dropped the last entries.
 * Same failure class as a flag that does not filter.
 */
function requestedLimit(argv: readonly string[], fallback: number): { ok: true; limit: number } | { ok: false } {
    const raw = flagValue(argv, "--limit");
    if (raw === undefined) return { ok: true, limit: fallback };
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) {
        console.error(`Error: --limit needs a whole number of 0 or more (0 means all). Got "${raw}".`);
        return { ok: false };
    }
    return { ok: true, limit: n };
}

function requestedKind(argv: readonly string[]): { ok: true; kind: string | undefined } | { ok: false } {
    const kind = flagValue(argv, "--kind");
    if (kind !== undefined && !(kind in KIND_LABEL)) {
        console.error(`Error: --kind must be one of ${Object.keys(KIND_LABEL).join(", ")}`);
        return { ok: false };
    }
    return { ok: true, kind };
}

function printCandidate(c: DecisionCandidate, withContext: boolean): void {
    const when = c.timestamp ? localStamp(c.timestamp) : "(no time)";
    const id = (c.sessionId ?? "????????").slice(0, 8);
    console.log(`${when}  ${KIND_LABEL[c.kind] ?? c.kind}  ${c.text}`);
    if (withContext && c.context) console.log(`${" ".repeat(18)}  ↳ on: ${c.context}`);
    // A git subject is its own citation title, so printing both repeats the line.
    const title = c.sessionTitle && c.sessionTitle !== c.text ? `${c.sessionTitle} · ` : "";
    const mark = c.source === "git" ? "git" : "  ·";
    console.log(`${" ".repeat(18)}  ${mark} ${id} · ${title}${c.projectSlug}`);
    console.log("");
}

function printMarkdown(candidates: readonly DecisionCandidate[], heading: string): void {
    console.log(`# ${heading}`);
    console.log("");
    console.log(
        `Extracted from archived Claude Code transcripts and git history. Every entry is literal text from its source, with a citation - run \`settled show <id>\` to read the surrounding conversation of a transcript entry.`,
    );
    console.log("");
    let lastDay = "";
    for (const c of candidates) {
        const day = c.timestamp ? localStamp(c.timestamp).slice(0, 10) : "undated";
        if (day !== lastDay) {
            console.log(`## ${day}`);
            console.log("");
            lastDay = day;
        }
        const time = c.timestamp ? localStamp(c.timestamp).slice(11) : "--:--";
        console.log(`- **${time}** - ${c.text}`);
        if (c.context) console.log(`  - *on:* ${c.context}`);
        console.log(`  - \`${(c.sessionId ?? "").slice(0, 8)}\` · ${c.sessionTitle ?? "(untitled)"} · ${c.projectSlug}`);
    }
}

async function cmdAsk(argv: readonly string[]): Promise<number> {
    const query = argv.filter((a) => !a.startsWith("--"))[0];
    if (!query) {
        console.error('Error: ask needs a question, e.g. settled ask "which language"');
        return 2;
    }
    const archiveDir = resolveArchiveDir(flagValue(argv, "--archive"));
    const project = flagValue(argv, "--project");
    const wanted = requestedKind(argv);
    if (!wanted.ok) return 2;
    const scoped = requestedBefore(argv);
    if (!scoped.ok) return 2;
    const limitRaw = flagValue(argv, "--limit");
    const limit = limitRaw === undefined ? 8 : Number.parseInt(limitRaw, 10);

    const sources = {
        transcripts: !argv.includes("--git-only") && !argv.includes("--docs-only"),
        git: !argv.includes("--no-git") && !argv.includes("--docs-only"),
        docs: !argv.includes("--no-docs") && !argv.includes("--git-only"),
    };

    const terms = queryTerms(query);
    if (terms.length === 0) {
        console.error("Error: no searchable words in that question.");
        return 2;
    }

    const collected = (await collectDecisions(archiveDir, project, sources)).filter(beforeFilter(scoped.before));
    const all = wanted.kind ? collected.filter((c) => c.kind === wanted.kind) : collected;
    // How selective each word of the question is, measured over the candidates
    // actually being searched rather than assumed.
    const weights = termWeights(all, terms);
    const ranked = all
        .map((c) => ({ c, s: scoreAgainstQuery(c, terms, weights) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || Date.parse(b.c.timestamp ?? "0") - Date.parse(a.c.timestamp ?? "0"));

    if (ranked.length === 0) {
        console.log(`Nothing decided about "${query}" in ${all.length} candidates across the archive.`);
        console.log(`That is an answer: either it was never settled, or it was settled somewhere this cannot see.`);
        return 1;
    }

    console.log(`"${query}" - ${ranked.length} of ${all.length} candidates match`);
    console.log("");
    for (const { c } of limit === 0 ? ranked : ranked.slice(0, limit)) printCandidate(c, true);
    if (limit !== 0 && ranked.length > limit) console.log(`…${ranked.length - limit} more. --limit 0 for all.`);
    return 0;
}

async function cmdDecisions(argv: readonly string[]): Promise<number> {
    const archiveDir = resolveArchiveDir(flagValue(argv, "--archive"));
    const project = flagValue(argv, "--project");
    const wanted = requestedKind(argv);
    if (!wanted.ok) return 2;
    const kind = wanted.kind;
    const limitRaw = flagValue(argv, "--limit");
    const limit = limitRaw === undefined ? 40 : Number.parseInt(limitRaw, 10);
    const withContext = argv.includes("--context");
    const markdown = argv.includes("--markdown");
    const asJson = argv.includes("--json");
    const sources = {
        transcripts: !argv.includes("--git-only") && !argv.includes("--docs-only"),
        git: !argv.includes("--no-git") && !argv.includes("--docs-only"),
        docs: !argv.includes("--no-docs") && !argv.includes("--git-only"),
    };

    const scoped = requestedBefore(argv);
    if (!scoped.ok) return 2;
    let all = (await collectDecisions(archiveDir, project, sources)).filter(beforeFilter(scoped.before));
    if (kind) all = all.filter((c) => c.kind === kind);
    all.sort((a, b) => Date.parse(b.timestamp ?? "0") - Date.parse(a.timestamp ?? "0"));
    const shown = limit === 0 ? all : all.slice(0, limit);

    if (asJson) {
        // Machine-readable, so a published page can be generated rather than
        // hand-transcribed. Hand-copying is how the page's rejection count drifted
        // out of step with the tool and hid a real bug for a day.
        console.log(
            JSON.stringify(
                {
                    generatedAt: new Date().toISOString(),
                    query: { project: project ?? null, kind: kind ?? null, sources },
                    counts: Object.fromEntries([...new Map(all.map((c) => [c.kind, all.filter((x) => x.kind === c.kind).length]))]),
                    total: all.length,
                    candidates: shown,
                },
                null,
                2,
            ),
        );
        return 0;
    }

    if (markdown) {
        // `--markdown` is a publication path, and until 2026-09-11 it was the one
        // publication path with no guard on it at all. `buildExport` denies a
        // forbidden source and scans for ticket keys; this printed raw
        // candidates, so `decisions --docs-only --markdown` emitted a denied
        // source under a heading reading "Decision log", together with the
        // context, session title and project slug that `buildExport` never
        // emits. `ingest-thread` was given a refusal for exactly this reason a
        // week earlier while the older route stayed open.
        //
        // Same two layers as the artifact path, and the count is reported rather
        // than the omission being silent - a document that quietly drops entries
        // is its own kind of wrong.
        const safe = shown.filter(
            (c) => !NEVER_PUBLISH_SOURCES.has(c.source) && forbiddenTicketKeys(`${c.text} ${c.searchText}`).length === 0,
        );
        const withheld = shown.length - safe.length;
        printMarkdown(safe, `Decision log${project ? ` - ${project}` : ""}`);
        if (withheld > 0) {
            console.error(
                `note: ${withheld} candidate(s) withheld from this document - a never-published source, or text carrying a ticket key.`,
            );
        }
        return 0;
    }

    for (const c of shown) printCandidate(c, withContext);
    console.log(`${shown.length} shown of ${all.length} candidate(s)${project ? ` in "${project}"` : ""}`);
    const byKind = new Map<string, number>();
    for (const c of all) byKind.set(c.kind, (byKind.get(c.kind) ?? 0) + 1);
    console.log([...byKind].map(([k, v]) => `${k} ${v}`).join(", "));
    return 0;
}

const MARK: Record<Status, string> = { ok: "ok  ", warn: "WARN", fail: "FAIL" };

async function cmdDoctor(argv: readonly string[]): Promise<number> {
    const archiveDir = resolveArchiveDir(flagValue(argv, "--archive"));
    const sourceDir = flagValue(argv, "--source");

    const report = await checkHealth(archiveDir, sourceDir);
    for (const c of report.checks) console.log(`  ${MARK[c.status]}  ${c.name.padEnd(18)} ${c.detail}`);
    console.log("");

    // Exit codes exist so this can be scheduled and its silence trusted. A health
    // check that always exits 0 is the thing this project keeps finding.
    if (report.worst === "fail") {
        console.log("UNHEALTHY - the archive is the only copy of anything retention has already deleted.");
        return 1;
    }
    if (report.worst === "warn") {
        console.log("Healthy, with warnings.");
        return 0;
    }
    console.log("Healthy.");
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
        case "ask":
            return cmdAsk(argv.slice(1));
        case "decisions":
            return cmdDecisions(argv.slice(1));
        case "ingest-thread":
            return cmdIngestThread(argv.slice(1));
        case "doctor":
            return cmdDoctor(argv.slice(1));
        default:
            console.error(`Unknown command: ${command}\n`);
            console.log(USAGE);
            return 2;
    }
}


async function readStdin(): Promise<string> {
    if (process.stdin.isTTY) return "";
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString("utf8");
}

const MAPPINGS: readonly ChatRoleMapping[] = ["all-human", "others-as-assistant"];

/**
 * A chat candidate, with the speaker on the citation line.
 *
 * `printCandidate` renders a session id and a project slug, which for a pasted
 * thread are "????????" and "chat" - noise standing where the only citation that
 * matters should be. Who said it is the whole value of a chat source, and it was
 * the one thing the probe could not carry: `DecisionCandidate` has no speaker
 * field, and prefixing the name into `text` broke four rules that anchor on `^`,
 * taking the probe from 4 decisions to 1.
 *
 * The command does not need the field. It still holds the parsed thread, and
 * `turnIndex` indexes straight into it, so attribution is resolved here at the
 * point of display and the evidence stays verbatim.
 */
function printChatCandidate(c: DecisionCandidate, speaker: string | undefined, withContext: boolean): void {
    const when = c.timestamp ? localStamp(c.timestamp) : "(no time)";
    console.log(`${when}  ${KIND_LABEL[c.kind] ?? c.kind}  ${c.text}`);
    if (withContext && c.context) console.log(`${" ".repeat(18)}  ↳ on: ${c.context}`);
    console.log(`${" ".repeat(18)}  · ${speaker ?? "unattributed"}, in the pasted thread`);
    console.log("");
}

/**
 * Read a pasted chat thread on stdin and answer questions about it.
 *
 * **Nothing is stored.** That is a constraint, not an omission: `CONSTRAINTS.md`
 * #2 is "pull, not push - produced when someone asks a blocking question, never
 * accumulated for a hypothetical future reader", and a folder of saved threads
 * is the landfill that constraint exists to prevent. Paste in, answer out, the
 * process exits and the thread is gone.
 *
 * It also never publishes. Chat candidates are in `NEVER_PUBLISH_SOURCES`
 * because a pasted thread is the one source whose words were written by other
 * people, inside an employer's tenant, and whose whole value is who said them -
 * so `--markdown` is refused here rather than quietly emitting a document that
 * says "extracted from archived Claude Code transcripts".
 *
 * Why a paste and not the Graph API: reading Teams needs tenant-admin consent, a
 * Microsoft-reviewed request form and per-message billing (`CONSTRAINTS.md` #3).
 * A paste needs nobody, which is the only reason this can be put in front of a
 * colleague at all.
 */
async function cmdIngestThread(argv: readonly string[]): Promise<number> {
    if (argv.includes("--markdown")) {
        console.error("Error: a pasted thread is never published. --markdown is not available here.");
        console.error("Chat is denied in NEVER_PUBLISH_SOURCES: those are other people's words, in someone else's tenant.");
        return 2;
    }

    const mappingRaw = flagValue(argv, "--mapping") ?? "all-human";
    if (!MAPPINGS.includes(mappingRaw as ChatRoleMapping)) {
        console.error(`Error: --mapping must be one of ${MAPPINGS.join(" | ")}, got "${mappingRaw}".`);
        return 2;
    }
    const mapping = mappingRaw as ChatRoleMapping;
    const wanted = requestedKind(argv);
    if (!wanted.ok) return 2;
    // Every flag is checked before stdin is read and before anything prints.
    // Validating late meant a bad --limit produced a summary line and THEN an
    // error, which reads as a partial result rather than a rejected command.
    const question = flagValue(argv, "--ask");
    const wantLimit = requestedLimit(argv, question === undefined ? 40 : 8);
    if (!wantLimit.ok) return 2;
    const limit = wantLimit.limit;

    const raw = await readStdin();
    if (raw.trim().length === 0) {
        console.error("Error: nothing on stdin. Paste a thread into this command, e.g.");
        console.error("  settled ingest-thread < thread.txt");
        console.error('  Get-Clipboard | settled ingest-thread --ask "what did we agree about retries"');
        return 2;
    }

    // An unreadable --date used to be dropped in silence: every candidate printed
    // "(no time)" and the command exited 0, so the flag looked applied. `--before`
    // already refuses one it cannot read; this now matches it.
    const dateRaw = flagValue(argv, "--date");
    if (dateRaw !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) {
        console.error(`Error: --date needs the form YYYY-MM-DD, e.g. --date 2026-09-11. Got "${dateRaw}".`);
        return 2;
    }

    let thread;
    try {
        thread = parseChatThread(raw, {
            mapping,
            me: flagValue(argv, "--me"),
            date: dateRaw,
        });
    } catch (err) {
        // The parser's messages name what it expected and what arrived. A paste
        // that read as zero messages must never look like a thread with no
        // decisions in it.
        console.error(`Error: ${(err as Error).message}`);
        return 2;
    }

    const found = findDecisions(thread.session, { source: "chat" });
    const all = wanted.kind ? found.filter((c) => c.kind === wanted.kind) : found;

    // Printed before any answer, so a mis-parse is obvious at a glance rather
    // than being read as "this thread decided nothing".
    console.log(`${thread.messages.length} messages from ${thread.speakers.join(", ")} - ${all.length} decision candidates`);
    console.log("");

    const withContext = argv.includes("--context");

    if (question === undefined) {
        if (all.length === 0) {
            console.log("Nothing decision-shaped in this thread.");
            return 1;
        }
        for (const c of limit === 0 ? all : all.slice(0, limit))
            printChatCandidate(c, thread.messages[c.turnIndex]?.speaker, withContext);
        return 0;
    }

    const terms = queryTerms(question);
    if (terms.length === 0) {
        console.error("Error: no searchable words in that question.");
        return 2;
    }
    const weights = termWeights(all, terms);
    const ranked = all
        .map((c) => ({ c, s: scoreAgainstQuery(c, terms, weights) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || Date.parse(b.c.timestamp ?? "0") - Date.parse(a.c.timestamp ?? "0"));

    if (ranked.length === 0) {
        console.log(`Nothing in this thread decided "${question}".`);
        console.log("That is an answer: the thread may not be where it was settled.");
        return 1;
    }
    console.log(`"${question}" - ${ranked.length} of ${all.length} candidates match`);
    console.log("");
    for (const { c } of limit === 0 ? ranked : ranked.slice(0, limit))
        printChatCandidate(c, thread.messages[c.turnIndex]?.speaker, true);
    if (limit !== 0 && ranked.length > limit) console.log(`…${ranked.length - limit} more. --limit 0 for all.`);
    return 0;
}

main().then(
    (code) => process.exit(code),
    (err) => {
        console.error(err instanceof Error ? err.stack : String(err));
        process.exit(1);
    },
);

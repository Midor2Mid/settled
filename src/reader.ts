import fs from "node:fs/promises";
import path from "node:path";

/**
 * Reads Claude Code transcripts into a normalised session model.
 *
 * Shapes below were measured over 34,659 lines across 15 sampled sessions on
 * 2026-08-24, not inferred from documentation (there is none). The two findings
 * that shape this module:
 *
 * 1. **Only ~6% of `user` lines are the human speaking.** 6,928 of 7,403 sampled
 *    `user` lines carry a `tool_result` block — tool output wearing the user
 *    role. Treating "user line" as "what the human said" would be 94% wrong,
 *    which for a decision-extraction tool is fatal.
 *
 * 2. **Not every genuine-looking human line is the human.** Skill loads, command
 *    expansions and system reminders are injected as user text too. They are
 *    classified `meta` here rather than `human`.
 *
 * Line types seen, in frequency order: assistant, user, attachment, last-prompt,
 * mode, permission-mode, ai-title, system, pr-link, queue-operation,
 * file-history-delta, file-history-snapshot, atis-latch. Unknown types are
 * counted, never fatal — a vendor release must not break the reader.
 */

export type TurnRole = "human" | "assistant" | "thinking" | "tool_use" | "tool_result" | "meta";

export interface Turn {
    readonly uuid: string | null;
    readonly parentUuid: string | null;
    readonly role: TurnRole;
    readonly text: string;
    readonly timestamp: string | null;
    /** Present on tool_use / tool_result turns where it could be determined. */
    readonly toolName?: string | undefined;
}

/** A page published from a session — an output, and therefore decision-adjacent. */
export interface PublishedArtifact {
    readonly title: string | null;
    readonly url: string | null;
    readonly timestamp: string | null;
}

export interface Session {
    readonly id: string | null;
    /** Claude Code's own generated title, if it produced one. */
    readonly title: string | null;
    /** Set when the session was a named agent run rather than an interactive one. */
    readonly agentName: string | null;
    /** Artifacts published during the session, from `frame-link` lines. */
    readonly artifacts: readonly PublishedArtifact[];
    /** Directory-slug the transcript was filed under, e.g. D--Personal-... */
    readonly projectSlug: string;
    readonly cwd: string | null;
    readonly gitBranch: string | null;
    readonly cliVersion: string | null;
    readonly startedAt: string | null;
    readonly endedAt: string | null;
    readonly turns: readonly Turn[];
    readonly humanTurns: number;
    readonly assistantTurns: number;
    /** Line types encountered that this reader has no handling for. */
    readonly unknownLineTypes: Readonly<Record<string, number>>;
    readonly malformedLines: number;
    readonly filePath: string;
    /** True when read from a subagents/ directory — a sidechain, not a main session. */
    readonly isSidechain: boolean;
}

/**
 * Text that arrives in the user role but was injected by the harness rather than
 * typed by a person. Anything matching is classified `meta`.
 *
 * This list is a heuristic and will drift. It is deliberately conservative:
 * misfiling harness noise as human speech pollutes every downstream decision,
 * whereas misfiling a real message as meta merely loses one line — and the
 * `meta` turns are retained, not discarded, so nothing is unrecoverable.
 */
const INJECTION_MARKERS: readonly string[] = [
    "<system-reminder>",
    "<command-name>",
    "<command-message>",
    "<local-command-stdout>",
    "Base directory for this skill:",
    "Caveat: The messages below were generated",
    "[Request interrupted",
    "This session is being continued from a previous conversation",
    // Found by auditing undetected short human turns: these were being counted as
    // the human speaking, which inflates human-turn counts and pollutes extraction.
    "(Re-invocation of",
    "Re-invocation of /",
    // Another process talking. The 2026-08-26 audit found one of these ranked
    // first for "why not teams" — a comic's IPC traffic read as a decision this
    // person took. A notification is not speech, whoever it is about.
    "Another Claude session sent a message",
    "<cross-session-message",
    "[SYSTEM NOTIFICATION - NOT USER INPUT]",
];

/** Pasted-image placeholders, e.g. "image original 2082x1295". Not speech. */
const IMAGE_PLACEHOLDER = /^\s*image\s+original\s+\d+x\d+/i;

function looksInjected(text: string): boolean {
    if (IMAGE_PLACEHOLDER.test(text)) return true;
    const head = text.slice(0, 400);
    return INJECTION_MARKERS.some((m) => head.includes(m));
}

/** Content is either a plain string or an array of typed blocks. Both occur. */
function textFromBlocks(content: unknown, wanted: string): string {
    if (typeof content === "string") return wanted === "text" ? content : "";
    if (!Array.isArray(content)) return "";
    const parts: string[] = [];
    for (const block of content) {
        if (typeof block !== "object" || block === null) continue;
        const b = block as Record<string, unknown>;
        if (b["type"] !== wanted) continue;
        const value = wanted === "thinking" ? b["thinking"] : b["text"];
        if (typeof value === "string") parts.push(value);
    }
    return parts.join("\n");
}

function hasBlock(content: unknown, type: string): boolean {
    if (!Array.isArray(content)) return false;
    return content.some((b) => typeof b === "object" && b !== null && (b as Record<string, unknown>)["type"] === type);
}

function blockNames(content: unknown, type: string): string[] {
    if (!Array.isArray(content)) return [];
    const out: string[] = [];
    for (const block of content) {
        if (typeof block !== "object" || block === null) continue;
        const b = block as Record<string, unknown>;
        if (b["type"] !== type) continue;
        const name = b["name"];
        if (typeof name === "string") out.push(name);
    }
    return out;
}

/** Line types that carry no conversational content and are intentionally ignored. */
const IGNORED_LINE_TYPES = new Set([
    "mode",
    "permission-mode",
    "atis-latch",
    "file-history-snapshot",
    "file-history-delta",
    "queue-operation",
    "pr-link",
    "attachment",
    "last-prompt",
    "ai-title", // consumed separately, for the title
    "system",
    // Surfaced by the unhandled-type census on 2026-08-25, from artifact
    // watching. Bookkeeping, no conversational content.
    "artifact-comment-monitor",
    "artifact-autoreact-ledger",
]);

export async function readSession(filePath: string): Promise<Session> {
    let raw: string;
    try {
        raw = await fs.readFile(filePath, "utf8");
    } catch (err) {
        throw new Error(`cannot read transcript ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
    }

    const turns: Turn[] = [];
    const unknown: Record<string, number> = {};
    let malformed = 0;
    let id: string | null = null;
    let title: string | null = null;
    let agentName: string | null = null;
    const artifacts: PublishedArtifact[] = [];
    let cwd: string | null = null;
    let gitBranch: string | null = null;
    let cliVersion: string | null = null;
    let first: string | null = null;
    let last: string | null = null;

    for (const line of raw.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        let obj: Record<string, unknown>;
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (typeof parsed !== "object" || parsed === null) {
                malformed++;
                continue;
            }
            obj = parsed as Record<string, unknown>;
        } catch {
            // A live session's final line can be torn mid-write. Expected, not fatal.
            malformed++;
            continue;
        }

        if (typeof obj["sessionId"] === "string") id ??= obj["sessionId"];
        if (typeof obj["cwd"] === "string") cwd ??= obj["cwd"];
        if (typeof obj["gitBranch"] === "string") gitBranch ??= obj["gitBranch"];
        if (typeof obj["version"] === "string") cliVersion ??= obj["version"];

        const timestamp = typeof obj["timestamp"] === "string" ? obj["timestamp"] : null;
        if (timestamp) {
            first ??= timestamp;
            last = timestamp;
        }

        const type = typeof obj["type"] === "string" ? obj["type"] : "(no type)";

        // Later titles supersede earlier ones — Claude Code rewrites it as the
        // session's subject becomes clearer.
        if (type === "ai-title" && typeof obj["aiTitle"] === "string") {
            title = obj["aiTitle"];
            continue;
        }
        // Sessions launched as a named agent carry their name instead of a title.
        if (type === "agent-name" && typeof obj["agentName"] === "string") {
            agentName = obj["agentName"];
            continue;
        }
        // A published page is an output of the session, so worth keeping.
        if (type === "frame-link") {
            artifacts.push({
                title: typeof obj["title"] === "string" ? obj["title"] : null,
                url: typeof obj["frameUrl"] === "string" ? obj["frameUrl"] : null,
                timestamp,
            });
            continue;
        }
        if (IGNORED_LINE_TYPES.has(type)) continue;

        const uuid = typeof obj["uuid"] === "string" ? obj["uuid"] : null;
        const parentUuid = typeof obj["parentUuid"] === "string" ? obj["parentUuid"] : null;
        const message = obj["message"];
        const content = typeof message === "object" && message !== null ? (message as Record<string, unknown>)["content"] : undefined;

        if (type === "user") {
            // Tool output in user clothing — the 94% case.
            if (hasBlock(content, "tool_result")) {
                turns.push({ uuid, parentUuid, role: "tool_result", text: "", timestamp });
                continue;
            }
            const text = textFromBlocks(content, "text");
            if (!text.trim()) continue;
            turns.push({ uuid, parentUuid, role: looksInjected(text) ? "meta" : "human", text, timestamp });
            continue;
        }

        if (type === "assistant") {
            const thinking = textFromBlocks(content, "thinking");
            if (thinking.trim()) turns.push({ uuid, parentUuid, role: "thinking", text: thinking, timestamp });

            const text = textFromBlocks(content, "text");
            if (text.trim()) turns.push({ uuid, parentUuid, role: "assistant", text, timestamp });

            for (const name of blockNames(content, "tool_use")) {
                turns.push({ uuid, parentUuid, role: "tool_use", text: "", timestamp, toolName: name });
            }
            continue;
        }

        unknown[type] = (unknown[type] ?? 0) + 1;
    }

    const parts = filePath.split(path.sep);
    const projectsIndex = parts.lastIndexOf("projects");
    const projectSlug = projectsIndex >= 0 && parts[projectsIndex + 1] ? parts[projectsIndex + 1]! : "(unknown)";

    return {
        id,
        title,
        agentName,
        artifacts,
        projectSlug,
        cwd,
        gitBranch,
        cliVersion,
        startedAt: first,
        endedAt: last,
        turns,
        humanTurns: turns.filter((t) => t.role === "human").length,
        assistantTurns: turns.filter((t) => t.role === "assistant").length,
        unknownLineTypes: unknown,
        malformedLines: malformed,
        filePath,
        isSidechain: parts.includes("subagents"),
    };
}

/** Every transcript under a root containing a `projects/` directory, newest first. */
export async function listTranscriptFiles(rootDir: string): Promise<string[]> {
    const root = path.join(rootDir, "projects");
    const found: { file: string; mtime: number }[] = [];

    const walk = async (dir: string): Promise<void> => {
        let entries;
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const p = path.join(dir, entry.name);
            if (entry.isDirectory()) await walk(p);
            else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
                try {
                    found.push({ file: p, mtime: (await fs.stat(p)).mtimeMs });
                } catch {
                    /* vanished mid-walk */
                }
            }
        }
    };

    await walk(root);
    found.sort((a, b) => b.mtime - a.mtime);
    return found.map((f) => f.file);
}

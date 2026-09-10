import type { Session, Turn, TurnRole } from "./reader.js";

/**
 * A pasted human-to-human chat thread, shaped into the Session the existing
 * extractor already consumes.
 *
 * Why a paste rather than an API: reading Teams needs a tenant admin, a
 * Microsoft review board and per-message billing (`CONSTRAINTS.md` #3). A paste
 * needs nobody. That makes this the only Teams-shaped thing that can be put in
 * front of a colleague this week, which is the step every product in this
 * workspace has died at.
 *
 * What this module deliberately does NOT do: extract decisions. `findDecisions`
 * already does that, and the entire question this probe exists to answer is
 * whether it can - on a stream whose two roles are not the two roles it was
 * built for. Adding chat-specific extraction rules would answer a different,
 * easier question and hide the real one.
 */

export interface ChatMessage {
    readonly speaker: string;
    /** As written in the paste, e.g. "10:32 AM". Null when the shape carried none. */
    readonly time: string | null;
    readonly text: string;
}

/**
 * How chat speakers map onto the transcript roles.
 *
 * Neither mapping is right, and that is the finding rather than a defect here.
 * `findDecisions` treats its two roles asymmetrically on purpose: seven of its
 * eight rules are human-only (directives, approvals, rejections - the shapes a
 * short message takes), while sentence-level prose mining runs only for
 * assistant turns over 220 characters, and `precedingProposal` only ever returns
 * an assistant turn. A thread of colleagues has neither role.
 *
 * - `all-human` keeps the directive/approval rules for everyone, and loses prose
 *   mining entirely - so a colleague who explains a decision in a paragraph is
 *   invisible. That is precisely the gap that hid "Never Teams" until the
 *   assistant path was split out.
 * - `others-as-assistant` gets prose mining and real proposal context for
 *   colleagues, but the seven human rules stop applying to them - and "let's go
 *   with option B" from a colleague is the most decision-shaped sentence in a
 *   work chat.
 *
 * The probe runs both and counts what each finds.
 */
export type ChatRoleMapping = "all-human" | "others-as-assistant";

export interface ParseChatOptions {
    /** Display name of the person pasting, exactly as it appears in the thread. */
    readonly me?: string | undefined;
    readonly mapping?: ChatRoleMapping | undefined;
    /** `YYYY-MM-DD` to anchor clock times against; without it timestamps stay null. */
    readonly date?: string | undefined;
    readonly title?: string | undefined;
}

export interface ChatThread {
    readonly session: Session;
    readonly messages: readonly ChatMessage[];
    /** Distinct speakers, so a mis-parse is obvious without reading the output. */
    readonly speakers: readonly string[];
}

/** `10:32`, `10:32 AM`, `10:32:07 PM`, `9:05 p.m.` */
const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AaPp]\.?[Mm]\.?)?`;
const TIME_ONLY = new RegExp(`^(${TIME})$`);
/** `[10:32 AM] Alice Nguyen: text` */
const INLINE = new RegExp(String.raw`^\[\s*(${TIME})\s*\]\s*([^:]{1,60}?)\s*:\s*(.*)$`);
/** `Alice Nguyen  10:32 AM` - name and time on one line, separated by run of space or a tab. */
const NAME_THEN_TIME = new RegExp(String.raw`^(.{1,60}?)(?:\s{2,}|\t+)(${TIME})$`);

/**
 * Whether a line could be a person's display name.
 *
 * Deliberately strict. The cost of a false positive is worse than a false
 * negative: a mid-body line mistaken for a header steals the rest of the message
 * from whoever actually said it, and the output still looks plausible. A missed
 * header merely joins two messages, which is visible.
 */
function looksLikeName(line: string): boolean {
    const s = line.trim();
    if (s.length === 0 || s.length > 60) return false;
    if (/[.!?,;:]$/.test(s)) return false; // sentences end in punctuation; names do not
    const words = s.split(/\s+/);
    if (words.length > 5) return false;
    // Every word starts uppercase, or is a lowercase particle like van/de/bin.
    return words.every((w) => /^[A-ZÀ-Ý]/.test(w) || /^(van|von|de|da|del|bin|binti|al)$/i.test(w));
}

function pushMessage(out: ChatMessage[], speaker: string | null, time: string | null, body: string[]): void {
    if (speaker === null) return;
    const text = body.join("\n").trim();
    if (text.length === 0) return; // a header with no body is a reaction or a join notice
    out.push({ speaker, time, text });
}

/**
 * Split a pasted thread into messages.
 *
 * Throws rather than returning a doubtful parse. `ask` answering "nothing was
 * decided in this thread" because the paste failed to read is a wrong answer
 * that looks exactly like a right one, and this repo has been bitten by that
 * class of bug twice (see the module header of `scripts/patch-task-power.mjs`).
 */
export function parseChatMessages(raw: string): ChatMessage[] {
    const lines = raw.replace(/\r\n?/g, "\n").split("\n");
    const out: ChatMessage[] = [];

    let speaker: string | null = null;
    let time: string | null = null;
    let body: string[] = [];

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const trimmed = line.trim();

        const inline = INLINE.exec(trimmed);
        if (inline && looksLikeName(inline[2]!)) {
            pushMessage(out, speaker, time, body);
            speaker = inline[2]!.trim();
            time = inline[1]!.trim();
            body = [inline[3]!];
            continue;
        }

        // `trimmed`, not `line`: NAME_THEN_TIME anchors on `$`, so a single
        // trailing space after "Alice Nguyen<TAB>9:02 AM" made the header
        // unrecognisable and threw the whole paste out as unreadable. Clipboard
        // text routinely carries trailing spaces.
        const oneLine = NAME_THEN_TIME.exec(trimmed);
        if (oneLine && looksLikeName(oneLine[1]!)) {
            pushMessage(out, speaker, time, body);
            speaker = oneLine[1]!.trim();
            time = oneLine[2]!.trim();
            body = [];
            continue;
        }

        // Desktop shape: a name on its own line, immediately followed by a time.
        // Requiring the time is what keeps a capitalised body line from opening a
        // message - a name alone is far too common inside prose.
        const next = lines[i + 1]?.trim();
        if (next !== undefined && looksLikeName(trimmed) && TIME_ONLY.test(next)) {
            pushMessage(out, speaker, time, body);
            speaker = trimmed;
            time = next;
            body = [];
            i++; // consume the time line
            continue;
        }

        if (speaker !== null) body.push(line);
    }
    pushMessage(out, speaker, time, body);

    if (out.length === 0) {
        const sample = lines
            .filter((l) => l.trim().length > 0)
            .slice(0, 3)
            .map((l) => `    ${l.trim().slice(0, 70)}`)
            .join("\n");
        throw new Error(
            "could not find any speaker in this paste.\n" +
                "Expected one of:\n" +
                "    Alice Nguyen / 10:32 AM / message      (name line, time line, body)\n" +
                "    Alice Nguyen<tab>10:32 AM              (name and time on one line)\n" +
                "    [10:32 AM] Alice Nguyen: message       (inline)\n" +
                (sample ? `What arrived instead:\n${sample}` : "The input was empty."),
        );
    }
    if (out.length === 1) {
        throw new Error(
            `parsed only 1 message, from "${out[0]!.speaker}". A single match is more likely a false ` +
                "positive than a thread worth asking about - check the paste kept its speaker lines.",
        );
    }
    return out;
}

/** `10:32 AM` + `2026-09-04` -> ISO. Returns null when either is missing or unreadable. */
function toIso(date: string | undefined, time: string | null): string | null {
    if (!date || !time) return null;
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp])?/.exec(time);
    if (!m) return null;
    let hour = Number(m[1]);
    const half = m[4]?.toLowerCase();
    if (half === "p" && hour < 12) hour += 12;
    if (half === "a" && hour === 12) hour = 0;
    const d = new Date(`${date}T${String(hour).padStart(2, "0")}:${m[2]}:${m[3] ?? "00"}`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function parseChatThread(raw: string, options: ParseChatOptions = {}): ChatThread {
    const messages = parseChatMessages(raw);
    const mapping: ChatRoleMapping = options.mapping ?? "all-human";
    const speakers = [...new Set(messages.map((m) => m.speaker))];

    if (mapping === "others-as-assistant") {
        if (!options.me) {
            throw new Error(
                "--me <name> is required for the others-as-assistant mapping: it decides which side of " +
                    `the transcript model each speaker lands on. Speakers in this thread: ${speakers.join(", ")}`,
            );
        }
        if (!speakers.includes(options.me)) {
            throw new Error(
                `"${options.me}" does not appear in this thread. Speakers found: ${speakers.join(", ")}. ` +
                    "The name must match the paste exactly.",
            );
        }
    }

    const turns: Turn[] = messages.map((m, i) => {
        const role: TurnRole = mapping === "all-human" || m.speaker === options.me ? "human" : "assistant";
        return {
            uuid: `chat-${i}`,
            parentUuid: i > 0 ? `chat-${i - 1}` : null,
            role,
            // Verbatim, with the speaker deliberately NOT prefixed. The first
            // version wrote `${speaker}: ${text}` so the citation would name who
            // said it, and the probe measured what that costs: the approval rule
            // is `^\s*(yes|ok|agreed|...)` and four of the eight rules anchor to
            // the start of the turn, so ten characters of "Bao Tran: " silently
            // took the extractor from 4 decisions found to 1. Attribution needs a
            // field on DecisionCandidate, not a prefix on the evidence.
            text: m.text,
            timestamp: toIso(options.date, m.time),
        };
    });

    const timestamps = turns.map((t) => t.timestamp).filter((t): t is string => t !== null);
    const session: Session = {
        id: null,
        title: options.title ?? "pasted chat thread",
        agentName: null,
        artifacts: [],
        projectSlug: "chat",
        cwd: null,
        gitBranch: null,
        cliVersion: null,
        startedAt: timestamps[0] ?? null,
        endedAt: timestamps[timestamps.length - 1] ?? null,
        turns,
        humanTurns: turns.filter((t) => t.role === "human").length,
        assistantTurns: turns.filter((t) => t.role === "assistant").length,
        unknownLineTypes: {},
        malformedLines: 0,
        filePath: "<pasted>",
        isSidechain: false,
    };

    return { session, messages, speakers };
}

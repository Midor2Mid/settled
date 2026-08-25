import type { DecisionCandidate } from "./decisions.js";

/**
 * Publishing rules for the decision log — as opposed to extraction rules.
 *
 * These live apart from the extractor on purpose. Finding candidates and
 * deciding what a public page shows are different questions with different
 * owners, and keeping them in separate modules means neither can quietly change
 * the other.
 *
 * This is TypeScript rather than a script because it is now on the path that
 * produces published content, and things on that path get tested.
 */

export interface PublishedEntry {
    readonly iso: string;
    readonly hour: string;
    readonly kind: string;
    readonly text: string;
    readonly source: string;
    readonly cite?: string;
}

export interface ExportResult {
    readonly generatedAt: string;
    readonly stats: {
        readonly decisionsInLog: number;
        readonly withheld: number;
        readonly corpusCandidates: number;
        readonly sources: number;
    };
    readonly entries: readonly PublishedEntry[];
    readonly withheld: readonly { iso: string; hour: string }[];
    readonly excluded: readonly { text: string; why: string }[];
}

/**
 * Rule 1: rejections are counted, never quoted. Publishing that someone turned
 * an idea down is a different decision from publishing the words they used.
 */
export const WITHHOLD_KINDS: ReadonlySet<string> = new Set(["rejection"]);

/**
 * Rule 2: known false positives. Matched on a text prefix rather than a
 * timestamp so an exclusion survives re-extraction, and each carries a reason —
 * an unexplained exclusion is indistinguishable from hiding something.
 */
export const EXCLUDE: readonly { startsWith: string; why: string }[] = [
    {
        startsWith: "Approach this as the design lead",
        why: "a design skill's instructions, injected as user text with no marker - reads like an instruction because it is one, just not from a person",
    },
];

/** Rule 3: hours, not minutes. A record of a day, not a keystroke log. */
export function toHour(iso: string): string {
    return `${String(new Date(iso).getHours()).padStart(2, "0")}h`;
}

export function buildExport(candidates: readonly DecisionCandidate[], corpusTotal: number): ExportResult {
    const entries: PublishedEntry[] = [];
    const withheld: { iso: string; hour: string }[] = [];
    const excluded: { text: string; why: string }[] = [];

    for (const c of candidates) {
        if (!c.timestamp) continue;
        const hit = EXCLUDE.find((e) => c.text.startsWith(e.startsWith));
        if (hit) {
            excluded.push({ text: c.text.slice(0, 80), why: hit.why });
            continue;
        }
        if (WITHHOLD_KINDS.has(c.kind)) {
            withheld.push({ iso: c.timestamp, hour: toHour(c.timestamp) });
            continue;
        }
        entries.push({
            iso: c.timestamp,
            hour: toHour(c.timestamp),
            kind: c.kind,
            text: c.text,
            source: c.source,
            // Only a git entry has a commit to cite.
            ...(c.source === "git" ? { cite: c.sessionId ?? "" } : {}),
        });
    }

    entries.sort((a, b) => Date.parse(a.iso) - Date.parse(b.iso));
    withheld.sort((a, b) => Date.parse(a.iso) - Date.parse(b.iso));

    return {
        generatedAt: new Date().toISOString(),
        stats: { decisionsInLog: entries.length, withheld: withheld.length, corpusCandidates: corpusTotal, sources: 2 },
        entries,
        withheld,
        excluded,
    };
}

export interface SanityVerdict {
    readonly ok: boolean;
    readonly reason?: string;
}

/**
 * Refuse to publish an implausible export.
 *
 * A generator that writes whatever it is given can blank a published page in
 * silence — the same shape as a test that reports "pass 0, fail 0" and is read
 * as green. Two floors, both crude on purpose:
 *
 *   nothing at all      never legitimate; the corpus is never empty in practice
 *   a collapse          more than half the previous entries vanishing means a
 *                       filter changed or a source broke, not that a day's work
 *                       was undone
 *
 * A real drop is possible — pruning, a narrowed project filter — so this blocks
 * rather than decides. `--force` exists for when the drop is intended.
 */
export function checkSanity(next: ExportResult, previousEntryCount: number | null): SanityVerdict {
    if (next.entries.length === 0) {
        return { ok: false, reason: "produced zero entries — refusing to blank the published page" };
    }
    if (previousEntryCount !== null && previousEntryCount > 0 && next.entries.length < previousEntryCount / 2) {
        return {
            ok: false,
            reason: `entries collapsed from ${previousEntryCount} to ${next.entries.length} (more than half). Re-run with --force if that is intended`,
        };
    }
    return { ok: true };
}

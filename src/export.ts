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
    /** A fragment id, so one decision can be linked to. See `anchorsFor`. */
    readonly id: string;
    readonly iso: string;
    readonly hour: string;
    readonly kind: string;
    readonly text: string;
    readonly source: string;
    readonly cite?: string;
}

/**
 * Sources that must NEVER reach a published page, whatever the query asked for.
 *
 * Jira is readable locally — the token is held, and 329 archived transcripts
 * already contain Atlassian MCP calls — but a business rule decided in a Jira
 * comment is a *client's* rule, not the author's. Scoping the export to one
 * project happens to exclude it today; that is a coincidence of the query, not a
 * guarantee. This is the guarantee.
 *
 * Written before Jira exists as a source, deliberately. A deny added after the
 * fact protects nothing that already leaked.
 *
 * `chat` joins it on 2026-09-04 on the same terms, before any chat reader is
 * wired to anything. A pasted thread is the only source here whose text was
 * written by other people, inside an employer's tenant, and whose whole value is
 * who said it - so it is the one source where publication is not a judgement
 * call.
 */
export const NEVER_PUBLISH_SOURCES: ReadonlySet<string> = new Set(["jira", "docs", "chat"]);

/**
 * Ticket-key shaped text, e.g. PROJ-1234.
 *
 * The structural deny above cannot catch a Jira comment quoted inside a
 * transcript, and transcripts are a permitted source. This is the content-level
 * backstop: any candidate carrying something ticket-shaped is withheld, whatever
 * its source claims to be.
 */
export const TICKET_KEY = /\b[A-Za-z][A-Za-z0-9]{1,9}\s*[-‐-―]\s*\d{1,8}\b/;

/**
 * Prefixes that are ticket-shaped but are public identifiers, not tickets.
 *
 * Measured, not guessed: of 20 candidates in the real corpus carrying a
 * ticket-shaped string, the matches were UTF-8, RFC-3161, CVE-2024, ADR-0001
 * through ADR-0003, NEW-2, and four keys from a client Jira project.
 * Only those four are tickets. (Tests use the made-up key ACME-3043.)
 *
 * ADR earns its place because an architecture decision record is the single most
 * decision-shaped artefact there is - withholding those is this tool refusing to
 * publish its own subject matter. CVE is a public advisory number by definition;
 * there is nothing to leak.
 *
 * Deliberately short. Every prefix added here is a hole in a publication guard,
 * so the bar is "provably a public identifier", not "probably harmless". UTF and
 * RFC are still denied - they are false positives, but nobody needs them in a
 * decision log, and a guard that is slightly annoying is cheaper than one that is
 * slightly permissive.
 */
export const PUBLISHABLE_PREFIXES: ReadonlySet<string> = new Set(["ADR", "CVE"]);

const TICKET_KEY_GLOBAL = new RegExp(TICKET_KEY.source, "g");

/**
 * Every ticket-shaped string in `text` that is NOT an allowlisted public
 * identifier.
 *
 * Scans for all matches rather than testing for one, because "ADR-0001 supersedes
 * ACME-3043" must be denied. An allowlisted prefix earns nothing for the rest of
 * the sentence.
 */
export function forbiddenTicketKeys(text: string): readonly string[] {
    return [...text.matchAll(TICKET_KEY_GLOBAL)]
        .map((m) => m[0])
        .filter((key) => !PUBLISHABLE_PREFIXES.has(prefixOf(key)));
}

/**
 * The allowlist prefix of a ticket-shaped string, normalised.
 *
 * Widened 2026-09-11 along with the key shape, after an adversarial pass put
 * five variants of a client-style ticket key on the page: `ACME-1234567` (seven digits
 * beat `\d{1,6}`), `acme-3043` (lowercase), `ACME‑3043` (non-breaking hyphen),
 * `ACME - 3043` (spaces around the dash) and a key split across a newline.
 *
 * Uppercasing here is what keeps the widening safe: `adr-0001` stays allowed
 * while `acme-3043` stays denied. Making the pattern case-blind without making
 * the allowlist case-blind would have turned `ADR` into the hole.
 */
function prefixOf(key: string): string {
    const cut = key.search(/\s*[-‐-―]/);
    return key.slice(0, cut === -1 ? key.length : cut).trim().toUpperCase();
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
    /** Withheld because they came from, or quote, a source that must not be published. */
    readonly denied: readonly { reason: string; source: string }[];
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

/**
 * Fragment ids for sorted entries: `d-2026-09-02-04h-3` is the third entry in
 * that local hour.
 *
 * Coarse on purpose. An id is rendered: it sits in the DOM and in every link
 * someone shares, so it is bound by rule 3 exactly as `hour` is. A full
 * timestamp would be the obvious unique key and would put minutes back on the
 * page that promises not to show them.
 *
 * Not derived from the text, because the text is what extractor fixes change:
 * citation narrowing rewrote 605 of them on 2026-09-07, and a link should survive
 * its decision being cited better. The cost is the ordinal: a new candidate
 * found inside an already-published hour shifts the ids after it in that hour.
 */
export function anchorsFor(isos: readonly string[]): string[] {
    const seen = new Map<string, number>();
    return isos.map((iso) => {
        const d = new Date(iso);
        const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        const bucket = `d-${day}-${toHour(iso)}`;
        const n = (seen.get(bucket) ?? 0) + 1;
        seen.set(bucket, n);
        return `${bucket}-${n}`;
    });
}

export function buildExport(candidates: readonly DecisionCandidate[], corpusTotal: number): ExportResult {
    const entries: Omit<PublishedEntry, "id">[] = [];
    const withheld: { iso: string; hour: string }[] = [];
    const excluded: { text: string; why: string }[] = [];
    const denied: { reason: string; source: string }[] = [];

    for (const c of candidates) {
        if (!c.timestamp) continue;

        // Structural deny first: never publish these sources at all.
        if (NEVER_PUBLISH_SOURCES.has(c.source)) {
            denied.push({ reason: "source is never published", source: c.source });
            continue;
        }
        // Content backstop: a permitted source can still quote a forbidden one.
        // The reason is deliberately generic and never names the offending key:
        // this whole result is serialised onto the published page, so quoting the
        // key here would publish the thing being denied.
        //
        // Scans BOTH surfaces, and that is not belt-and-braces. When the citation
        // narrowed to the operative sentence on 2026-09-07, scanning `text` alone
        // silently weakened this guard: a turn reading "ACME-3043 is blocking, so
        // never retry more than three times" cites only the second clause, and the
        // key it came from would have stopped being visible to the check. A guard
        // that a display change can quietly narrow is not a guard. Publication is
        // decided on the widest text the candidate carries, whatever is shown.
        if (forbiddenTicketKeys(`${c.text} ${c.searchText}`).length > 0) {
            denied.push({ reason: "text contains a ticket key", source: c.source });
            continue;
        }
        // Both surfaces, for the same reason as the backstop above: an exclusion
        // names a turn by its opening, and the citation may start mid-turn.
        const hit = EXCLUDE.find((e) => c.text.startsWith(e.startsWith) || c.searchText.startsWith(e.startsWith));
        if (hit) {
            excluded.push({ text: c.searchText.slice(0, 80), why: hit.why });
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
    const ids = anchorsFor(entries.map((e) => e.iso));

    return {
        generatedAt: new Date().toISOString(),
        stats: { decisionsInLog: entries.length, withheld: withheld.length, corpusCandidates: corpusTotal, sources: 2 },
        entries: entries.map((e, i) => ({ id: ids[i]!, ...e })),
        withheld,
        excluded,
        denied,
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
        return { ok: false, reason: "produced zero entries - refusing to blank the published page" };
    }
    if (previousEntryCount !== null && previousEntryCount > 0 && next.entries.length < previousEntryCount / 2) {
        return {
            ok: false,
            reason: `entries collapsed from ${previousEntryCount} to ${next.entries.length} (more than half). Re-run with --force if that is intended`,
        };
    }
    return { ok: true };
}

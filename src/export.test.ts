import { test } from "node:test";
import assert from "node:assert/strict";
import { buildExport, checkSanity, toHour, EXCLUDE, WITHHOLD_KINDS, NEVER_PUBLISH_SOURCES, TICKET_KEY, PUBLISHABLE_PREFIXES, forbiddenTicketKeys } from "./export.js";
import type { DecisionCandidate } from "./decisions.js";

/**
 * The export is on the path that produces published content, so its failures are
 * public. The one that matters most is silent: writing an empty or collapsed file
 * blanks a live page and looks exactly like success.
 */

let n = 0;
function candidate(over: Partial<DecisionCandidate> = {}): DecisionCandidate {
    n++;
    return {
        source: "transcript",
        kind: "directive",
        text: `decision ${n}`,
        searchText: `decision ${n}`,
        context: null,
        score: 5,
        timestamp: `2026-08-24T0${(n % 9) + 1}:00:00+07:00`,
        sessionId: `sess${n}`,
        sessionTitle: null,
        projectSlug: "p",
        turnIndex: 0,
        ...over,
    };
}

test("rejections are counted, never quoted", () => {
    const out = buildExport([candidate(), candidate({ kind: "rejection", text: "more ideas" })], 100);
    assert.equal(out.entries.length, 1, "the rejection must not appear as an entry");
    assert.equal(out.withheld.length, 1, "but it must still be counted");
    assert.ok(
        !JSON.stringify(out.entries).includes("more ideas"),
        "a withheld rejection's words must not reach the published data at all",
    );
});

test("excluded false positives carry a reason", () => {
    const out = buildExport([candidate({ text: `${EXCLUDE[0]!.startsWith} and then some more text` })], 100);
    assert.equal(out.entries.length, 0);
    assert.equal(out.excluded.length, 1);
    assert.ok(out.excluded[0]!.why.length > 20, "an exclusion without a reason is indistinguishable from hiding it");
});

test("exclusions match on text, not timestamp, so they survive re-extraction", () => {
    // The same decision extracted again gets the same text but may be re-dated.
    const a = buildExport([candidate({ text: `${EXCLUDE[0]!.startsWith} x`, timestamp: "2026-08-24T15:38:00+07:00" })], 1);
    const b = buildExport([candidate({ text: `${EXCLUDE[0]!.startsWith} x`, timestamp: "2027-01-01T09:00:00+07:00" })], 1);
    assert.equal(a.excluded.length, 1);
    assert.equal(b.excluded.length, 1, "a re-dated entry must still be excluded");
});

test("an exclusion still applies after the citation narrows past its opening", () => {
    // Found re-exporting on 2026-10-14: since citations quote the operative
    // sentence (2026-09-07), the design-skill turn is cited from its middle, so
    // `text` no longer starts with the excluded opening and the false positive the
    // page says was removed by hand was about to be published twice.
    const out = buildExport(
        [
            candidate({
                kind: "constraint",
                text: "If the accent fights the ground, shift it toward analogous.",
                searchText: `${EXCLUDE[0]!.startsWith} at a small studio. If the accent fights the ground, shift it toward analogous.`,
            }),
        ],
        1,
    );
    assert.equal(out.entries.length, 0, "an excluded turn must stay excluded however it is cited");
    assert.equal(out.excluded.length, 1);
});

test("only git entries carry a commit citation", () => {
    const out = buildExport(
        [candidate({ source: "git", sessionId: "abc1234" }), candidate({ source: "transcript" })],
        100,
    );
    const git = out.entries.find((e) => e.source === "git");
    const chat = out.entries.find((e) => e.source === "transcript");
    assert.equal(git?.cite, "abc1234");
    assert.ok(chat && !("cite" in chat), "a transcript entry has no commit to cite");
});

test("entries are ordered oldest first", () => {
    const out = buildExport(
        [
            candidate({ timestamp: "2026-08-24T15:00:00+07:00", text: "later" }),
            candidate({ timestamp: "2026-08-24T09:00:00+07:00", text: "earlier" }),
        ],
        100,
    );
    assert.equal(out.entries[0]?.text, "earlier");
});

test("every entry has a unique anchor, and same-hour entries are numbered in order", () => {
    const out = buildExport(
        [
            candidate({ timestamp: "2026-08-24T15:38:11+07:00", text: "first" }),
            candidate({ timestamp: "2026-08-24T15:38:11+07:00", text: "second" }),
            candidate({ timestamp: "2026-08-24T15:59:00+07:00", text: "third" }),
            candidate({ timestamp: "2026-08-24T16:01:00+07:00", text: "next hour" }),
        ],
        100,
    );
    const ids = out.entries.map((e) => e.id);
    assert.equal(new Set(ids).size, ids.length, "two entries sharing an anchor makes one of them unlinkable");
    assert.deepEqual(ids, ["d-2026-08-24-15h-1", "d-2026-08-24-15h-2", "d-2026-08-24-15h-3", "d-2026-08-24-16h-1"]);
});

test("an anchor survives its decision being cited differently", () => {
    // Extractor fixes rewrite text (605 citations on 2026-09-07); a shared link
    // must keep pointing at the same decision when that happens.
    const a = buildExport([candidate({ timestamp: "2026-08-24T15:38:11+07:00", text: "the whole long turn" })], 1);
    const b = buildExport([candidate({ timestamp: "2026-08-24T15:38:11+07:00", text: "the turn" })], 1);
    assert.equal(a.entries[0]?.id, b.entries[0]?.id);
});

test("an anchor carries no minutes, because it is rendered", () => {
    const out = buildExport([candidate({ timestamp: "2026-08-24T15:38:11+07:00" })], 1);
    const id = out.entries[0]!.id;
    assert.match(id, /^d-\d{4}-\d{2}-\d{2}-\d\dh-\d+$/);
    assert.ok(!id.includes("38"), "minutes in a fragment id are minutes on the page");
});

test("the rendered hour carries no minutes", () => {
    // The page claims timestamps are coarsened to the hour, and that claim is
    // about what a READER sees. `iso` is deliberately retained in the data so the
    // page can bucket entries into phases; it is never rendered, and Astro inlines
    // only rendered values at build time — verified against the built and live
    // HTML, both of which contain zero full timestamps.
    //
    // An earlier version of this test asserted that minutes never enter the data
    // at all, which failed on a field that is never published. Assert the
    // invariant that matters, not the one that is easiest to check.
    assert.match(toHour("2026-08-24T15:38:11+07:00"), /^\d\dh$/);
    const out = buildExport([candidate({ timestamp: "2026-08-24T15:38:11+07:00" })], 1);
    assert.equal(out.entries[0]?.hour, "15h");
    assert.ok(!out.entries[0]!.hour.includes(":"), "the rendered field must never carry minutes");
});

test("a denied source never reaches the published entries", () => {
    // Written before Jira exists as a source. A deny added after the fact
    // protects nothing that already leaked.
    const out = buildExport([candidate(), candidate({ source: "jira", text: "the retry cap is three" })], 100);
    assert.equal(out.entries.length, 1);
    assert.equal(out.denied.length, 1);
    assert.ok(!JSON.stringify(out.entries).includes("retry cap"), "denied text must not appear anywhere in the output");
});

test("a permitted source quoting a ticket key is still denied", () => {
    // The structural deny cannot catch a Jira comment quoted inside a transcript,
    // and transcripts are permitted. This is the backstop.
    const out = buildExport([candidate({ source: "transcript", text: "PROJ-1234 says invoices round half-up" })], 100);
    assert.equal(out.entries.length, 0);
    assert.equal(out.denied[0]?.reason, "text contains a ticket key");
});

test("the ticket-key backstop errs toward withholding", () => {
    // It will catch innocent strings like UTF-8. That is the correct direction:
    // a false withhold costs one line, a false publish costs a client's rule.
    assert.ok(TICKET_KEY.test("PROJ-1234"), "must catch a real key");
    assert.ok(TICKET_KEY.test("UTF-8 encoding"), "documented false positive, kept deliberately");
    assert.ok(!TICKET_KEY.test("no key here at all"), "must not deny ordinary prose");
});

test("allowlisted public identifiers are published, not withheld", () => {
    // An architecture decision record is the most decision-shaped artefact there
    // is. Withholding those is the tool refusing to publish its own subject.
    const out = buildExport([
        candidate({ text: "ADR-0001 settles the storage format" }),
        candidate({ text: "patched for CVE-2024 before release" }),
    ], 100);
    assert.equal(out.entries.length, 2);
    assert.equal(out.denied.length, 0);
});

test("an allowlisted prefix earns nothing for the rest of the sentence", () => {
    // The one that makes the allowlist safe: scanning for ALL matches, not one.
    const out = buildExport([candidate({ text: "ADR-0001 supersedes ACME-3043" })], 100);
    assert.equal(out.entries.length, 0);
    assert.equal(out.denied.length, 1);
    assert.deepEqual(forbiddenTicketKeys("ADR-0001 supersedes ACME-3043"), ["ACME-3043"]);
});

test("a denial never names the key it denied", () => {
    // ExportResult is serialised straight onto the published page, so putting the
    // offending key in the reason would publish the very thing being withheld.
    const out = buildExport([candidate({ text: "ACME-3043 sets the invoice rule" })], 100);
    assert.ok(!JSON.stringify(out).includes("ACME"), "the key must not survive anywhere in the output");
});

test("UTF and RFC stay denied — the allowlist is short on purpose", () => {
    // False positives, kept. Every prefix added is a hole in a publication guard,
    // and nobody needs UTF-8 in a decision log.
    assert.equal(forbiddenTicketKeys("UTF-8 encoding").length, 1);
    assert.equal(forbiddenTicketKeys("RFC-3161 timestamps").length, 1);
});

test("the allowlist is what the docs claim", () => {
    assert.deepEqual([...PUBLISHABLE_PREFIXES], ["ADR", "CVE"]);
});

test("the deny list is what the docs claim", () => {
    // If this set grows, CONSTRAINTS.md #3 becomes wrong, so the two are pinned
    // to each other.
    assert.deepEqual([...NEVER_PUBLISH_SOURCES], ["jira", "docs", "chat"]);
});

test("an empty export is refused rather than published", () => {
    // A generator that writes whatever it is given can blank a live page in
    // silence, which is the same shape as a test reporting "pass 0" as green.
    const empty = buildExport([], 0);
    const verdict = checkSanity(empty, 100);
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason ?? "", /zero entries/i);
});

test("a collapse against the previous publish is refused", () => {
    const small = buildExport([candidate(), candidate()], 10);
    assert.equal(checkSanity(small, 100).ok, false, "2 entries where there were 100 must not ship silently");
    assert.match(checkSanity(small, 100).reason ?? "", /collapsed/i);
});

test("normal growth and a first run both pass", () => {
    const grown = buildExport(Array.from({ length: 120 }, () => candidate()), 500);
    assert.equal(checkSanity(grown, 118).ok, true, "growth is the normal case");
    assert.equal(checkSanity(grown, null).ok, true, "a first run has no baseline and must not be blocked");
    // A modest, plausible drop is allowed — only a collapse is blocked.
    const slightlyFewer = buildExport(Array.from({ length: 80 }, () => candidate()), 500);
    assert.equal(checkSanity(slightlyFewer, 100).ok, true, "a 20% drop is plausible and must not block");
});

test("the withhold set is exactly what the page claims", () => {
    // The page states that only rejections are withheld. If that set grows, the
    // page's wording becomes false, so the two must be checked against each other.
    assert.deepEqual([...WITHHOLD_KINDS], ["rejection"]);
});

test("a docs-sourced candidate cannot reach a published page", () => {
    // `docs` is denied at publication before any docs reader exists, which is
    // the same order the Jira guard was built in and for the same reason: the
    // repos discovered under the workspace root are not all mine. A client
    // repo's README is readable locally and is not mine to publish.
    const out = buildExport([candidate(), candidate({ source: "docs", text: "the archive runs hourly" })], 100);
    assert.equal(out.entries.length, 1, "only the permitted source is published");
    assert.ok(
        out.denied.some((d) => d.source === "docs"),
        `a docs candidate must be denied and counted, got ${JSON.stringify(out.denied)}`,
    );
    assert.ok(
        !JSON.stringify(out).includes("the archive runs hourly"),
        "and its text must not appear anywhere in the export, including the denial record",
    );
});

test("a pasted chat thread is denied publication, before any chat reader is wired up", () => {
    // Same discipline as the Jira case above, and for a stronger reason: a chat
    // candidate's text was written by a colleague inside an employer's tenant,
    // and attribution is the point of it. There is no version of publishing that
    // which is a judgement call.
    const out = buildExport([candidate(), candidate({ source: "chat", text: "cap the retry at three" })], 100);
    assert.equal(out.entries.length, 1);
    assert.equal(out.denied.length, 1);
    assert.ok(!JSON.stringify(out.entries).includes("cap the retry"), "denied text must not appear anywhere in the output");
});

test("a ticket key outside the citation still denies publication", () => {
    // The regression this prevents is a consequence of narrowing citations
    // (2026-09-07): the reader sees only the operative sentence, so a key that
    // sat elsewhere in the same turn is no longer in `text`. If the backstop
    // scanned only what is displayed, the key would publish. It scans the widest
    // surface instead, so a display change can never loosen publication.
    const out = buildExport(
        [
            candidate(),
            candidate({
                text: "never retry more than three times",
                searchText: "ACME-3043 is blocking, so never retry more than three times",
            }),
        ],
        100,
    );
    assert.equal(out.entries.length, 1);
    assert.equal(out.denied.length, 1);
    assert.ok(!JSON.stringify(out.entries).includes("never retry"), "the narrowed citation must not publish either");
});

test("ticket keys are denied in the shapes people actually write them", () => {
    // Every row here reached the published page before 2026-09-11.
    for (const text of [
        "per ACME-1234567 we cap retries",       // 7 digits beat \d{1,6}
        "per acme-3043 we cap retries",          // lowercase
        "per ACME\u20113043 we cap retries",     // non-breaking hyphen
        "per ACME - 3043 we cap retries",        // spaces around the dash
        "per ACME-\n3043 we cap retries",        // split across a newline
    ]) {
        assert.ok(forbiddenTicketKeys(text).length > 0, `should be denied: ${JSON.stringify(text)}`);
    }
});

test("widening the key shape did not widen the allowlist into a hole", () => {
    // The allowlist has to be as case-blind as the pattern feeding it, or a
    // lowercase real key slips through the prefix check.
    assert.deepEqual(forbiddenTicketKeys("ADR-0001"), []);
    assert.deepEqual(forbiddenTicketKeys("adr-0001"), []);
    assert.deepEqual(forbiddenTicketKeys("CVE-2024-1234"), []);
    assert.ok(forbiddenTicketKeys("ADR-0001 supersedes ACME-3043").length > 0);
});

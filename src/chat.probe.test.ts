import { test } from "node:test";
import assert from "node:assert/strict";
import { parseChatThread, type ChatRoleMapping } from "./chat.js";
import { findDecisions } from "./decisions.js";

/**
 * The probe: can the existing extractor find decisions in a human-to-human
 * thread at all?
 *
 * This is not a feature test. It is the question that decides whether a Teams
 * source is worth building, asked as cheaply as it can be asked. `findDecisions`
 * was built for a stream with two asymmetric roles - a human issuing short
 * directives, an assistant whose conclusions sit inside prose. A work chat has
 * neither, so both role mappings are run here and scored against decisions
 * written down BEFORE the extractor was pointed at them. A fixture scored
 * afterwards measures the author, not the tool.
 *
 * Recorded outcomes are asserted exactly, the way `eval.test.ts` does it: an
 * improvement fails this test too, and the numbers must be corrected in the
 * commit that earns them.
 *
 * Two predictions were written into this file before it first ran, and both were
 * wrong in the same direction - they assumed the extractor would do better than
 * it does. They are recorded in the git history of this file rather than here.
 */

/**
 * A thread in the shape this workspace's owner actually works in - a C# team on
 * Jira with a UAT-then-PROD flow. Written as messages first, deliberately
 * including greetings, a question with no decision in it, an emoji ack and an
 * off-topic tail, because a fixture made only of decisions would flatter any
 * extractor pointed at it.
 */
export const THREAD = [
    "Alice Nguyen",
    "9:02 AM",
    "morning all",
    "",
    "Alice Nguyen",
    "9:03 AM",
    "quick one on the payment callback retry - right now it is unlimited and it hammered UAT overnight",
    "",
    "Bao Tran",
    "9:05 AM",
    "how many times did it fire",
    "",
    "Alice Nguyen",
    "9:06 AM",
    "about 400 in ten minutes",
    "",
    "Bao Tran",
    "9:08 AM",
    "ok let's cap it at 3 attempts with a 30 second backoff",
    "",
    "Chi Le",
    "9:11 AM",
    "agreed, 3 is what the gateway doc recommends anyway",
    "",
    "Dan Pham",
    "9:15 AM",
    "I want to push back on the backoff being a flat number. A fixed 30 seconds means every failed",
    "callback in a batch retries at the same instant, so we rebuild the same thundering herd we are",
    "trying to avoid, just thirty seconds later. We saw this on the old notification job and it took",
    "two days to work out why the spikes were so regular. The gateway also rate limits per client",
    "rather than per request, so synchronised retries are the worst possible shape for us. We should",
    "use exponential backoff starting at 5 seconds instead of a flat 30.",
    "",
    "Bao Tran",
    "9:20 AM",
    "fine, exponential from 5s",
    "",
    "Alice Nguyen",
    "9:22 AM",
    "who is picking it up",
    "",
    "Chi Le",
    "9:25 AM",
    "I'll take it",
    "",
    "Bao Tran",
    "9:31 AM",
    "one more thing - do not deploy this to PROD on Friday, UAT only until Monday",
    "",
    "Alice Nguyen",
    "9:33 AM",
    "👍",
    "",
    "Dan Pham",
    "10:02 AM",
    "unrelated but standup moved to 9:45 from tomorrow",
].join("\n");

/**
 * Ground truth, written before the extractor was run over this thread. `must` is
 * the operative fragment - the words that carry the decision. A candidate only
 * counts if it quotes them, because a citation that stops short of the decision
 * is not a citation.
 */
const EXPECTED = [
    { id: "D1", shape: "short directive", must: /cap it at 3 attempts/i },
    { id: "D2", shape: "short approval", must: /agreed, 3 is what the gateway doc/i },
    { id: "D3", shape: "decision in the last sentence of a long message", must: /exponential backoff starting at 5 seconds/i },
    { id: "D4", shape: "short approval, worded 'fine'", must: /exponential from 5s/i },
    { id: "D5", shape: "short constraint", must: /do not deploy this to PROD on Friday/i },
] as const;

function candidates(mapping: ChatRoleMapping) {
    const { session } = parseChatThread(THREAD, {
        mapping,
        me: mapping === "others-as-assistant" ? "Alice Nguyen" : undefined,
        date: "2026-09-04",
    });
    return findDecisions(session);
}

const cited = (mapping: ChatRoleMapping): string[] =>
    EXPECTED.filter((e) => candidates(mapping).some((c) => e.must.test(c.text))).map((e) => e.id);

test("PROBE: all-human cites 4 of 5 decisions", () => {
    // 3 of 5 when first recorded on 2026-09-04; 4 of 5 once the truncation the
    // probe found was fixed the same day - see the test below. D4 is the one
    // remaining miss, and it is a vocabulary gap rather than a structural one.
    assert.deepEqual(cited("all-human"), ["D1", "D2", "D3", "D5"]);
});

test("PROBE: others-as-assistant cites none of them", () => {
    // 0 of 5, and it is structural rather than unlucky. Mapping colleagues to
    // `assistant` leaves them eligible for exactly one rule (`my call`,
    // `decided`, `going with`, `the answer is`...) plus prose mining, while the
    // seven rules that recognise directives, approvals and constraints are
    // human-only. Every decision in this thread was made by a colleague, so
    // every one of them falls outside what that half of the extractor looks for.
    // This mapping is dead; the probe keeps it only so the number is on record.
    assert.deepEqual(cited("others-as-assistant"), []);
});

test("FIXED: the long message is cited by its operative sentence, not its opening", () => {
    // This test is the reason the probe was worth running, and it has been
    // inverted rather than deleted so the history stays legible.
    //
    // As first recorded: D3 was not missed. `findDecisions` matched the message
    // as a `constraint` (on "avoid"/"rather than"/"instead of") and emitted it -
    // but `collapse(text, 400)` on a 541-character message whose operative
    // sentence came LAST put 400 characters of reasoning and an ellipsis in the
    // log, with no decision in it. Worse than a miss, because a miss is visible.
    //
    // Now the citation is the sentence that justified the match. Note what it
    // costs: the fixture wraps that sentence across a line break after "We
    // should", and `proseSegments` splits per line before it splits per
    // sentence, so the quote begins at "use exponential backoff". Still the
    // decision, and still verbatim - but a sentence broken mid-way by a newline
    // is quoted from the break. That is a known edge of segmentation, shared
    // with the assistant path, and not something this fix changed.
    const dan = candidates("all-human").find((x) => /exponential backoff/i.test(x.text));
    assert.ok(dan, "the decision sentence should be the citation");
    assert.equal(dan.kind, "constraint");
    assert.match(dan.text, /exponential backoff starting at 5 seconds instead of a flat 30\./);
    assert.equal(dan.text.endsWith("…"), false, "and it should not be truncated at all");
});

test("FINDING: 'fine' is not an approval word, so D4 is not extracted at all", () => {
    // The approval rule reads `^\s*(yes|yep|yeah|ok|sure|approved?|agreed?|go
    // ahead|proceed|ship it|lgtm|correct|right|exactly|do that|that one)\b`.
    // "fine, exponential from 5s" is a plain approval in workplace English and
    // matches nothing. Unlike the truncation above this one is a clean miss -
    // cheap to fix, and cheap only because the probe named it.
    const c = candidates("all-human");
    assert.equal(
        c.some((x) => /exponential from 5s/i.test(x.text)),
        false,
    );
});

test("FINDING: prose mining is tuned to Claude's register, not a colleague's", () => {
    // Why `others-as-assistant` could not rescue D3 either. `CONCLUSION_PATTERNS`
    // looks for decisions that announce themselves - "my call:", "verdict:",
    // "decided:", "never X", "I'd go with", "we're going with", "the answer is",
    // "ruled out". Those are the shapes an AI assistant writes when it concludes.
    // "We should use exponential backoff starting at 5 seconds instead of a flat
    // 30." is how a person writes, and matches none of them.
    //
    // This is the deepest of the three findings: the half of the extractor built
    // for long-form reasoning was tuned on a corpus of one author, and that
    // author is a model.
    const dan = candidates("others-as-assistant").filter((x) => /backoff/i.test(x.text));
    assert.deepEqual(dan, []);
});

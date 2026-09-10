import { test } from "node:test";
import assert from "node:assert/strict";
import {
    findDecisions,
    proseSegments,
    queryTerms,
    scoreAgainstQuery,
    termWeights,
    type DecisionCandidate,
    type DecisionKind,
} from "./decisions.js";
import type { Session, Turn } from "./reader.js";

/**
 * Every case here is a bug that actually shipped, not a hypothetical. The
 * extractor has no ground truth in general, so the only durable check is a set
 * of examples whose correct classification is known because getting it wrong
 * was observed.
 */

let uid = 0;
function turn(role: Turn["role"], text: string): Turn {
    uid++;
    return { uuid: `u${uid}`, parentUuid: null, role, text, timestamp: "2026-08-25T00:00:00.000Z" };
}

function session(turns: Turn[]): Session {
    return {
        id: "test-session",
        title: "test",
        agentName: null,
        artifacts: [],
        projectSlug: "test-project",
        cwd: null,
        gitBranch: null,
        cliVersion: null,
        startedAt: "2026-08-25T00:00:00.000Z",
        endedAt: "2026-08-25T00:00:00.000Z",
        turns,
        humanTurns: turns.filter((t) => t.role === "human").length,
        assistantTurns: turns.filter((t) => t.role === "assistant").length,
        unknownLineTypes: {},
        malformedLines: 0,
        filePath: "test.jsonl",
        isSidechain: false,
    };
}

function kindsFor(text: string, role: Turn["role"] = "human"): DecisionKind[] {
    return findDecisions(session([turn(role, text)])).map((c) => c.kind);
}

test("a short redo request is a rejection", () => {
    // The reframe that took detected rejections from 3 to 18: asking for more
    // means what was given failed.
    assert.ok(kindsFor("more ideas").includes("rejection"));
    assert.ok(kindsFor("give me better ideas").includes("rejection"));
    assert.ok(kindsFor("Can put more creativity into it?").includes("rejection"));
});

test('"No need" opens with "no" but rejects nothing', () => {
    // Observed false positive: "No need to confirm the deploy, just review the
    // blog" was classified as a rejection because it starts with "no".
    const kinds = kindsFor("No need to confirm the deploy, just review the blog");
    assert.ok(!kinds.includes("rejection"), `expected no rejection, got ${kinds.join(",")}`);
});

test("explicit rejection beats generic negation on a tie", () => {
    // "I don't like this idea, more ideas?" matches both the rejection rule and
    // the generic-negation constraint rule. Both scored 5, and ties go to
    // whichever is listed first — so the clearest rejection in the corpus was
    // silently filed as a constraint. A specific match must beat a generic one.
    const kinds = kindsFor("I don't like this idea, more ideas?");
    assert.ok(kinds.includes("rejection"), `expected rejection, got ${kinds.join(",")}`);
    assert.ok(!kinds.includes("constraint"), "generic negation must not win the tie");
});

test("a long additive message is not a redo request", () => {
    // Observed false positive: "another idea like ..." inside a 340-character
    // message is additive. Length is the discriminator, not sentiment.
    const long =
        "I think #3 is quite good, I'm also thinking about building something like a personal assistant for me, " +
        "another idea like connect all the AI chat history so different tools can see each other's conversations " +
        "and link them together, and a few more things along those lines that I want to explore properly later on.";
    assert.ok(long.length > 140);
    assert.ok(!kindsFor(long).includes("rejection"), "long additive text must not read as a redo request");
});

test("defects are distinguished from rejections", () => {
    // "I don't want this" and "this is broken" lead to different follow-up work.
    assert.ok(kindsFor("The switching between menu does not look smooth").includes("defect"));
    assert.ok(kindsFor("Why no board?").includes("defect"));
});

test("a long assistant turn yields sentences, not the whole turn", () => {
    // Excluding long assistant turns hid "Never Teams". The fix was to change the
    // unit of extraction to the sentence, not to drop the turn.
    const essay =
        "Here is a long stretch of analysis that goes on for a while and covers several unrelated points in detail. " +
        "It continues describing background that decides nothing at all, at length, for quite some time. " +
        "Never Teams. " +
        "And then it carries on afterwards with yet more explanatory material that also decides nothing.";
    const found = findDecisions(session([turn("assistant", essay)]));
    assert.ok(found.length > 0, "expected at least one conclusion");
    const texts = found.map((c) => c.text);
    assert.ok(
        texts.some((t) => t.includes("Never Teams")),
        `expected the concluding sentence, got: ${texts.join(" | ")}`,
    );
    assert.ok(
        texts.every((t) => t.length < essay.length),
        "a conclusion must be a sentence, never the entire turn",
    );
});

test("misleading context is dropped rather than attached", () => {
    // Pairing a reply with whatever came last is wrong when the subject changes.
    // Observed: "use TypeScript" paired with an unrelated commit summary.
    const s = session([
        turn("assistant", "Committed abc1234. Three commits on master now, and the branch is clean and pushed."),
        turn("human", "use TypeScript for the parser rewrite"),
    ]);
    const found = findDecisions(s).filter((c) => c.text.startsWith("use TypeScript"));
    assert.equal(found.length, 1);
    assert.equal(found[0]?.context, null, "unrelated preceding turn must not be attached as context");
});

test("a bare approval keeps its context, because it can only mean what just came", () => {
    const s = session([
        turn("assistant", "I would register the scheduled task now so the archive runs hourly without being remembered."),
        turn("human", "yes"),
    ]);
    const found = findDecisions(s).filter((c) => c.kind === "approval");
    assert.equal(found.length, 1);
    assert.ok(found[0]?.context, "an approval must carry the proposal it approves");
});

test("harness noise is not treated as a decision", () => {
    assert.deepEqual(kindsFor("continue"), []);
    assert.deepEqual(kindsFor("go"), []);
});

test("proseSegments splits sentences and strips markdown scaffolding", () => {
    const out = proseSegments("- **First point.** Second sentence here.\n1. A numbered item entirely.");
    assert.ok(out.length >= 2, `expected several segments, got ${out.length}`);
    assert.ok(!out.some((s) => s.startsWith("-") || /^\d+\./.test(s)), "list markers must be stripped");
});

/**
 * A question's filler words must not outrank its subject.
 *
 * Measured 2026-08-26: asking "why not teams" returned, at rank 1, a commit body
 * about a skill count in another repo. The corpus does hold the answer — "Never
 * Teams (protected APIs, Microsoft's review board, metered billing, Copilot
 * Memory GA)" — and asking "teams" alone found it. Adding "why not" pushed it
 * off the page, because long prose containing "why" and "not" scored two term
 * hits against the real answer's one.
 */

const candidate = (text: string, over: Partial<DecisionCandidate> = {}): DecisionCandidate => ({
    source: "transcript",
    kind: "constraint",
    text,
    // Defaults to `text`, so a case that says nothing about ranking surfaces
    // behaves as it did when the two were one field. Override to test the split.
    searchText: text,
    context: null,
    score: 5,
    timestamp: "2026-08-24T11:38:00.000Z",
    sessionId: "s1",
    sessionTitle: null,
    projectSlug: "p",
    turnIndex: 0,
    ...over,
});

test("question filler is not a search term", () => {
    assert.deepEqual(queryTerms("why not teams"), ["teams"]);
    assert.deepEqual(queryTerms("should we use typescript"), ["use", "typescript"]);
    // "it" survives: the eval measured it deciding "set it up" against "set up X".
    assert.deepEqual(queryTerms("set it up"), ["set", "it", "up"]);
    // A query made only of filler still has to search for something.
    assert.deepEqual(queryTerms("why not"), ["why", "not"]);
});

test("the subject outranks prose that merely contains the question's filler", () => {
    const answer = candidate("Never Teams (protected APIs, Microsoft's review board, metered billing, Copilot Memory GA).");
    const bystander = candidate(
        "It is deliberately separable: the count and the set are different facts and neither one checks the other, which is why scripts/check-enumerations.mjs exists alongside this and not instead of it.",
        { source: "git", kind: "rejection", score: 6 },
    );
    const terms = queryTerms("why not teams");
    assert.ok(
        scoreAgainstQuery(answer, terms) > scoreAgainstQuery(bystander, terms),
        `the Teams decision must outrank the bystander: ${scoreAgainstQuery(answer, terms)} vs ${scoreAgainstQuery(bystander, terms)}`,
    );
});

test("a whole word outranks the same letters inside a longer one", () => {
    // Rank 1 for "teams" was a commit about a Teams *app manifest* — the word
    // only ever appears there inside `teamsAppId`. Someone asking about Teams
    // wants the decision that names it, not an identifier that contains it.
    const answer = candidate("Never Teams (protected APIs, Microsoft's review board, metered billing, Copilot Memory GA).");
    const identifier = candidate(
        "`npm run package` resolves appManifest/manifest.json against BOT_ID from .env and a fresh teamsAppId, and writes the two required icons.",
        { source: "git", kind: "rejection" },
    );
    const terms = queryTerms("why not teams");
    assert.ok(
        scoreAgainstQuery(answer, terms) > scoreAgainstQuery(identifier, terms),
        `whole word must win: ${scoreAgainstQuery(answer, terms)} vs ${scoreAgainstQuery(identifier, terms)}`,
    );
});

test("a query term made of regex metacharacters is matched, not executed", () => {
    // `settled ask ".net"` died with "Unterminated group". The escape inside
    // containsWord had been corrupted into a literal string, so `.` `+` `(`
    // reached `new RegExp` unescaped. It survived every test and every live
    // query because "teams" contains no metacharacter — and in a .NET
    // developer's corpus, ".net" is close to the most likely query there is.
    const dotted = candidate("The .NET/EF analyser is a separate track, not built.");
    assert.ok(scoreAgainstQuery(dotted, [".net"]) > 0, ".net must match as a whole word");

    const plussed = candidate("C++ was ruled out for this.");
    assert.ok(scoreAgainstQuery(plussed, ["c++"]) > 0, "c++ must match as a whole word");

    // And an absent metacharacter term must simply not match, not throw.
    assert.equal(scoreAgainstQuery(dotted, ["node.js"]), 0);
});

test("on a tie, the decision that states its subject beats prose about deciding", () => {
    // Measured 2026-09-02: both of these are weight-6 prose conclusions, one on
    // `^never\s`, the other on `my answer:`. With "why not teams" reducing to
    // ["teams"], every query bonus was identical and the order fell out of
    // corpus position — so "Never Teams", the actual constraint, sat at rank 2
    // behind a sentence that reaches the word at character 61 of 268.
    const decision = candidate(
        "Never Teams (protected APIs, Microsoft's review board, metered billing, Copilot Memory GA).",
        { kind: "recorded", score: 6 },
    );
    const discussion = candidate(
        `What would change my answer: a stream you control that isn't Teams, or an angle Copilot structurally can't cover — and *"linked to the code"* is the only candidate I've found there, which doubles the permission surface to reach one square metre Microsoft hasn't paved.`,
        { kind: "recorded", score: 6 },
    );
    const terms = queryTerms("why not teams");
    assert.ok(
        scoreAgainstQuery(decision, terms) > scoreAgainstQuery(discussion, terms),
        `the constraint must win the tie: ${scoreAgainstQuery(decision, terms)} vs ${scoreAgainstQuery(discussion, terms)}`,
    );
});

test("the tie-break cannot overturn a real score difference", () => {
    // The whole reason it is bounded. A short, subject-first candidate that the
    // extractor scored a point lower must stay below the higher-scored one.
    const weak = candidate("Teams.", { score: 5 });
    const strong = candidate(
        "After weighing the alternatives at some length, and reviewing what the platform actually permits today, the decision recorded here is to never build on Teams.",
        { score: 6 },
    );
    const terms = queryTerms("teams");
    assert.ok(
        scoreAgainstQuery(strong, terms) > scoreAgainstQuery(weak, terms),
        `score must dominate the tie-break: ${scoreAgainstQuery(strong, terms)} vs ${scoreAgainstQuery(weak, terms)}`,
    );
});

test("a question about frequency reaches an answer that states a frequency", () => {
    // "how often does the archive run" scored the real answer at zero and
    // excluded it: the question says "often", the record says "hourly", and the
    // two share no vocabulary at all. No amount of ranking reaches across that.
    const answer = candidate("register hourly scheduled task, hidden and battery-safe", {
        source: "git",
        kind: "directive",
        score: 3,
    });
    assert.ok(scoreAgainstQuery(answer, ["often"]) > 0, `"how often" must reach "hourly", got ${scoreAgainstQuery(answer, ["often"])}`);
    assert.ok(scoreAgainstQuery(candidate("run the daily doctor at 09:00"), ["often"]) > 0, "and reach a daily cadence too");

    // And it must stay a frequency question, not a wildcard.
    assert.equal(scoreAgainstQuery(candidate("rename the column and backfill it"), ["often"]), 0, "unrelated text must not match");
});

test("a term matching most of the corpus counts for less than one that narrows it", () => {
    // Measured on the real corpus for "how often does the archive run":
    // run df=354, often df=94, archive df=14. The word deciding the ranking was
    // the least informative one in the question, which is what put "run
    // package:dir" and "yes run #1 past the red team" above the answer.
    const corpus = [
        ...Array.from({ length: 40 }, (_, i) => candidate(`run step ${i}`)),
        candidate("archive the transcripts before parsing"),
    ];
    const terms = ["archive", "run"];
    const weights = termWeights(corpus, terms);
    assert.ok(
        (weights.get("archive") ?? 0) > (weights.get("run") ?? 0),
        `archive must outweigh run: ${weights.get("archive")} vs ${weights.get("run")}`,
    );

    // And it must change the order, not just the numbers: a higher-scored
    // candidate matching only the common word has to lose to a lower-scored one
    // matching the rare word.
    const generic = candidate("run the thing", { score: 10 });
    const specific = candidate("archive the thing", { score: 3 });
    assert.ok(scoreAgainstQuery(generic, terms) > scoreAgainstQuery(specific, terms), "unweighted, the base score wins");
    assert.ok(scoreAgainstQuery(specific, terms, weights) > scoreAgainstQuery(generic, terms, weights), "weighted, specificity wins");
});

test("an answer with no frequency in it cannot answer a frequency question", () => {
    // With IDF alone, rank 1 for "how often does the archive run" was "build the
    // archive job" — the most selective match in the question, and no answer at
    // all to the word that makes it a question. The interrogative is not just
    // another term to cover: it is the shape the answer has to have.
    const terms = queryTerms("how often does the archive run");
    const noCadence = candidate("build the archive job", { score: 10 });
    const cadence = candidate("register hourly scheduled task, hidden and battery-safe", { source: "git", score: 3 });

    assert.equal(scoreAgainstQuery(noCadence, terms), 0, "a selective match is still not an answer to 'how often'");
    assert.ok(scoreAgainstQuery(cadence, terms) > 0, "and one that names the cadence is");

    // The cadence must be in the decision itself, not its surroundings: the
    // session title "Daily product ideas brainstorm" is not a statement about
    // how often anything runs.
    const titledDaily = candidate("build the archive job", { score: 10, sessionTitle: "Daily product ideas brainstorm" });
    assert.equal(scoreAgainstQuery(titledDaily, terms), 0, "a session called Daily does not answer a frequency question");

    // A query with no interrogative of this kind is unaffected.
    assert.ok(scoreAgainstQuery(noCadence, queryTerms("the archive job")) > 0, "plain queries must not be narrowed");
});

/**
 * Citation of long turns. Added 2026-09-07 with the truncation fix.
 *
 * The bug: a candidate's text was `collapse(text, 400)`, the OPENING of the
 * turn. That is right only when the decision is stated first. When it is not,
 * the log carried 400 characters of reasoning, an ellipsis, and no decision -
 * a well-formed citation of a real turn that omits the thing it was cited for.
 * Found by `chat.probe.test.ts`; measured at 531 of 1,157 transcript candidates
 * truncated at the time of the fix.
 */
const LEAD =
    "I have been going back and forth on how the retry should behave when the gateway is the thing " +
    "that is failing rather than the network, because the two look identical from our side and the " +
    "logs do not distinguish them at all. Everything upstream assumes a transient fault, which is " +
    "why the current code just loops, and that assumption is the part I now think is wrong here. ";

test("a long turn is cited by the sentence that matched, not by its opening", () => {
    const text = `${LEAD}Never retry more than three times.`;
    assert.ok(text.length > 400, "fixture must exceed the citation limit to exercise this");
    const [c] = findDecisions(session([turn("human", text)]));
    assert.equal(c?.kind, "constraint");
    assert.equal(c?.text, "Never retry more than three times.");
});

test("the latest matching sentence wins, because a conclusion comes last", () => {
    // Two sentences match the same rule. The opening one is reasoning about a
    // constraint; the closing one is the constraint. Citing the first would
    // reproduce the bug in a turn short enough to look fine.
    const text = `${LEAD}We should avoid a flat delay. Never retry more than three times.`;
    const [c] = findDecisions(session([turn("human", text)]));
    assert.equal(c?.text, "Never retry more than three times.");
});

test("a turn inside the limit is still quoted whole", () => {
    // The fix must not change short turns - they are the structural signal the
    // extractor is built on, and every recorded eval number depends on them.
    const [c] = findDecisions(session([turn("human", "never use Teams as a source")]));
    assert.equal(c?.text, "never use Teams as a source");
});

test("a long turn with no quotable sentence falls back to the opening, visibly", () => {
    // The one case the fix cannot improve: `proseSegments` drops any sentence
    // over 400 characters, so a single 500-character sentence yields nothing to
    // quote and the citation reverts to the old truncated opening. Pinned rather
    // than left as a surprise - this is the old behaviour, and the old behaviour
    // is the bug, so it should be visible if it ever becomes common.
    const oneSentence = `never ${"a".repeat(500)}`;
    assert.equal(proseSegments(oneSentence).length, 0, "no segment should be quotable");
    const [c] = findDecisions(session([turn("human", oneSentence)]));
    assert.equal(c?.kind, "constraint");
    assert.ok(c!.text.endsWith("…"), "falls back to a visibly truncated opening");
});

/**
 * The approval vocabulary, widened 2026-09-08.
 *
 * "fine, exponential from 5s" is a plain approval and matched nothing. Found by
 * `chat.probe.test.ts`, whose thread was written before the extractor was
 * pointed at it - and worth knowing where it was NOT found: running both
 * versions over the 1.4 GB archive produced **zero new candidates**, because no
 * turn in it begins with "fine". That delta is the authoritative measurement:
 * same corpus, same reader, only the rule changed.
 *
 * A crude grep alongside it suggests why - leading "ok" appears on the order of
 * 700 times and "yes" a few dozen, while "sure", "agreed" and "right", all
 * already in this rule, appear never. Those counts are a lower bound only, since
 * the grep sees string-valued content and not turns stored as block arrays, so
 * treat the ranking as indicative and the zero as measured. The register of this
 * corpus is one person instructing an AI; "fine" is how people talk to each
 * other, which is the chat source, not this one.
 */
test("fine is an approval", () => {
    assert.deepEqual(kindsFor("fine, exponential from 5s"), ["approval"]);
    assert.deepEqual(kindsFor("fine"), ["approval"]);
    assert.deepEqual(kindsFor("fair enough, go with the second one"), ["approval"]);
});

test("a caveat outranks the concession in front of it", () => {
    // "fine, but ..." is a rejection of the thing it is qualifying, and rejection
    // outranks approval on purpose. Before `fine` was an approval word neither
    // rule claimed this shape; afterwards the approval rule would have claimed it
    // alone, filing a pushback as agreement - the worst possible misread.
    assert.deepEqual(kindsFor("fine, but can we do it next sprint instead"), ["rejection"]);
    assert.deepEqual(kindsFor("ok, but I would rather use the other approach"), ["rejection"]);
});

test("fine only counts at the start of a turn, and never before a hyphen", () => {
    // The anchor keeps the common uses out: "works fine" is a status report, not
    // a decision. The hyphen guard is separate - \b sits happily before "-", so
    // the bare word matched "fine-grained locking is the way", filing a technical
    // opinion as approval of whatever preceded it.
    assert.deepEqual(kindsFor("works fine on my machine"), []);
    assert.deepEqual(kindsFor("that runs fine now"), []);
    assert.deepEqual(kindsFor("fine-grained locking is the way"), []);
    assert.deepEqual(kindsFor("fine-tune the weights"), []);
});

/**
 * The register problem, fixed for chat only (2026-09-08).
 *
 * `CONCLUSION_PATTERNS` recognises decisions that announce themselves - "my
 * call:", "verdict:", "decided:", "I'd go with". That is the register of the
 * only author the assistant path has ever read, which on this corpus is Claude.
 * A colleague writes "We should use exponential backoff instead of a flat 30",
 * which matches none of it.
 *
 * Two obvious fixes were measured against the real archive and both are worse
 * than the gap, which is why this one is scoped to `chat`:
 *
 *   - Widening CONCLUSION_PATTERNS reopens the noise bug the 2026-08-24 decision
 *     closed. The assistant path runs on ~1,460 long turns per 400 transcripts.
 *   - Letting human turns match past the opening 600 characters floods worse.
 *     515 of 1,018 human turns exceed 600 characters and 312 carry plain-register
 *     phrasing only past that mark - but twelve sampled at random were twelve
 *     PASTED CODE DIFFS, matching inside code comments, on turns up to 120,283
 *     characters. The head gate is what keeps pasted files out of the log.
 *
 * A long human turn in a transcript is a paste. In a chat it is someone talking.
 * That difference is the whole justification for `minePlainProse`.
 */
const LONG_SPEECH = [
    "The overnight batch finished at 04:12 today, which is roughly forty minutes later than last",
    "week, and the window closes at 05:00. Ops raised it because the reconciliation step now",
    "overlaps the start of the morning feed, and when those two run together the shared connection",
    "pool saturates. That happened twice in August and both times it cleared on its own, so nobody",
    "wrote it up. This week the volume is higher because of the promotion, so the margin is thinner",
    "than usual. I pulled the timings for the last fourteen days and the trend is steadily worse",
    "each day. The same pattern showed up on the staging box last Thursday, and the on-call notes",
    "from that night line up with what we saw here. We should move the cutover to Saturday morning.",
].join("\n");

test("the fixture really does isolate the register path", () => {
    // Proof rather than eyeballing: the decision sits past the 600-character head
    // gate, and nothing rule-shaped precedes it, so with mining off this turn
    // yields nothing at all. If a future rule starts matching the preamble this
    // test fails and says so, instead of the register test passing for the wrong
    // reason.
    assert.ok(LONG_SPEECH.indexOf("We should move") > 600, "the decision must sit past the head gate");
    assert.deepEqual(findDecisions(session([turn("human", LONG_SPEECH)])), []);
});

test("a chat source mines plain-register conclusions out of a long human turn", () => {
    const found = findDecisions(session([turn("human", LONG_SPEECH)]), { source: "chat" });
    assert.equal(found.length, 1);
    assert.equal(found[0]?.text, "We should move the cutover to Saturday morning.");
    assert.equal(found[0]?.kind, "recorded");
    assert.equal(found[0]?.source, "chat");
});

test("a transcript never gets plain-register mining, whatever the turn looks like", () => {
    // The measurement above is the reason. Enabling this for transcripts would
    // mine code comments out of pasted diffs and attribute them to the person who
    // pasted them, as decisions they made.
    assert.deepEqual(findDecisions(session([turn("human", LONG_SPEECH)]), { source: "transcript" }), []);
});

test("plain mining never displaces what the rules already found", () => {
    // Additive, not a replacement: a long chat turn that the rules DO match must
    // keep the rule candidate, with its kind and its structural score. Mining
    // instead of matching would have cost the probe its constraint on D3.
    //
    // The constraint goes FIRST on purpose. Appending it instead produced only
    // the `recorded` candidate, and the reason is the head gate: rules test the
    // opening 600 characters, so a sentence after that is invisible to them no
    // matter how decisive it reads. That is the same gate the measurement above
    // says to keep, and it is worth seeing it bite in a test.
    const text = `Do not ship it on a Friday.\n${LONG_SPEECH}`;
    const found = findDecisions(session([turn("human", text)]), { source: "chat" });
    const kinds = found.map((c) => c.kind).sort();
    assert.deepEqual(kinds, ["constraint", "recorded"]);
    assert.ok(
        found.some((c) => c.text === "We should move the cutover to Saturday morning."),
        "the plain conclusion survives alongside the rule match",
    );
});

/**
 * Fixes from the 2026-09-11 multi-agent review. Each case is a defect that was
 * reproduced against the built binary before it was fixed.
 */

test("an anchored rule cites the turn's opening, not a later sentence that starts alike", () => {
    // The rule fires because the TURN opens with "Yes,". Re-testing the same
    // ^-anchored pattern per sentence re-anchors it, so "Right now the tests are
    // red..." matched on the `right` alternative and stole the citation - the
    // quote then contradicted the decision and the kind printed beside it.
    // Must exceed the citation limit, or the turn is quoted whole and
    // citedSegment - the thing under test - never runs at all.
    const filler = "Some intervening detail that decides nothing and merely pads this turn past the citation limit. ".repeat(5);
    const text = `Yes, ship the caching change as proposed.\n${filler} Right now the tests are red on main, so hold the merge.`;
    const [c] = findDecisions(session([turn("human", text)]));
    assert.equal(c?.kind, "approval");
    assert.equal(c?.text, "Yes, ship the caching change as proposed.");
});

test("every candidate's searchText contains its own citation", () => {
    // The invariant `searchText` is named for. It was false: searchText was the
    // turn's first 400 characters while the citation could come from beyond
    // them, so the tool displayed a decision and then reported it did not exist.
    const long =
        "The gateway keeps timing out and the logs do not separate the attempts, which is why nobody spotted it. ".repeat(4) +
        "Never retry more than three times against the zebra endpoint.";
    const all = [
        ...findDecisions(session([turn("human", long)])),
        ...findDecisions(session([turn("human", long)]), { source: "chat" }),
        ...findDecisions(session([turn("assistant", `${"Analysis that concludes nothing. ".repeat(12)} My call: use the queue.`)])),
    ];
    assert.ok(all.length > 0, "fixtures must produce candidates");
    for (const c of all) {
        assert.ok(
            c.searchText.includes(c.text.replace(/…$/, "")),
            `citation outside its own haystack: ${c.text.slice(0, 60)}`,
        );
    }
});

test('"lets" the verb is not a decision', () => {
    const long = `${"Background that decides nothing at all. ".repeat(12)}This lets the cache expire on its own, which is what ops asked for.`;
    assert.deepEqual(findDecisions(session([turn("human", long)]), { source: "chat" }), []);
});

test("a hyphenated fine is neither an approval nor a rejection", () => {
    // The approval rule was guarded with fine(?!-); the soft-rejection pattern
    // added a day later reintroduced the same false positive at weight 6.
    assert.deepEqual(kindsFor("Fine-grained locking is fast, but it is a lot of code for the first cut."), []);
    assert.deepEqual(kindsFor("fine-grained locking is the way"), []);
});

test("one decision in one turn is logged once", () => {
    // For a turn between SHORT_TURN_CHARS and the citation limit the rule path
    // quotes the WHOLE turn, so an equality-based dedupe let the sentence inside
    // it through again and the same decision appeared twice.
    const text = `Use the gateway's own retry header rather than a fixed delay, because it already carries the backoff the provider wants. ${"Some supporting detail. ".repeat(4)}We should also log every attempt to the audit table.`;
    assert.ok(text.length > 220 && text.length <= 400, "fixture must sit between the two thresholds");
    const found = findDecisions(session([turn("human", text)]), { source: "chat" });
    const texts = found.map((c) => c.text);
    assert.equal(new Set(texts).size, texts.length, `duplicate citation: ${texts.join(" || ")}`);
    assert.equal(texts.filter((t) => t.includes("log every attempt")).length, 1);
});

test("plain-register mining follows the source, and cannot be switched on for a transcript", () => {
    // These were two independent knobs, and both inconsistent states were
    // reachable: a chat that silently lost mining, and a transcript that gained
    // the pasted-code-diff flood the measurement rejected.
    // LONG_SPEECH is the fixture built earlier to sit past the 600-character
    // head gate. A shorter one puts "We should" inside the head, where the
    // preference rule legitimately matches it and the test proves nothing.
    assert.deepEqual(findDecisions(session([turn("human", LONG_SPEECH)]), { source: "transcript" }), []);
    assert.equal(findDecisions(session([turn("human", LONG_SPEECH)]), { source: "chat" }).length, 1);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    findDecisions,
    proseSegments,
    queryTerms,
    scoreAgainstQuery,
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

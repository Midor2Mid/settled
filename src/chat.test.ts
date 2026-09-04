import { test } from "node:test";
import assert from "node:assert/strict";
import { parseChatMessages, parseChatThread } from "./chat.js";

/**
 * The chat reader's job is the same as the transcript reader's: survive a format
 * it does not control. The difference is that a pasted thread has no schema at
 * all - it is whatever the clipboard produced - so the only defence is to be
 * narrow about what counts as a speaker header and loud when nothing matches.
 *
 * The failure this file exists to prevent: a paste that parses as ONE message
 * with a wall of text, or as zero, and reports neither. That is the shape of
 * every silent-no-op bug in this repo (see patch-task-power.mjs's header, and
 * the reader's tool-output-wearing-the-user-role case).
 */

const DESKTOP = [
    "Alice Nguyen",
    "10:32 AM",
    "Can we cap the retry at 3?",
    "",
    "Bao Tran",
    "10:35 AM",
    "Yes, 3 is fine. Anything more and the queue backs up.",
].join("\n");

test("parses the Teams desktop shape: name line, time line, body", () => {
    const msgs = parseChatMessages(DESKTOP);
    assert.equal(msgs.length, 2);
    assert.equal(msgs[0]!.speaker, "Alice Nguyen");
    assert.equal(msgs[0]!.time, "10:32 AM");
    assert.equal(msgs[0]!.text, "Can we cap the retry at 3?");
    assert.equal(msgs[1]!.speaker, "Bao Tran");
    assert.equal(msgs[1]!.text, "Yes, 3 is fine. Anything more and the queue backs up.");
});

test("parses the inline shape: [time] Name: text", () => {
    const msgs = parseChatMessages("[10:32 AM] Alice Nguyen: cap the retry at 3\n[10:33] Bao Tran: agreed");
    assert.equal(msgs.length, 2);
    assert.equal(msgs[0]!.speaker, "Alice Nguyen");
    assert.equal(msgs[0]!.text, "cap the retry at 3");
    assert.equal(msgs[1]!.time, "10:33");
    assert.equal(msgs[1]!.text, "agreed");
});

test("a multi-line message stays one message", () => {
    // The whole point of a chat source is the long explanatory message. If body
    // lines split into separate messages, every such message is shredded into
    // fragments too short for any rule to match.
    const raw = [
        "Alice Nguyen",
        "10:32 AM",
        "We should cap the retry at 3.",
        "",
        "Anything more and the queue backs up overnight,",
        "which is what happened last Thursday.",
        "",
        "Bao Tran",
        "10:35 AM",
        "Agreed.",
    ].join("\n");
    const msgs = parseChatMessages(raw);
    assert.equal(msgs.length, 2);
    assert.match(msgs[0]!.text, /last Thursday/);
    assert.equal(msgs[1]!.text, "Agreed.");
});

test("a sentence that merely looks like a name is not a speaker header", () => {
    // Without this, "Thanks Alice" or a capitalised sentence starts a new message
    // and steals the rest of the body from whoever actually said it.
    // A second real speaker keeps this test about header detection: with only
    // one message the one-message guard fires first and proves nothing.
    const raw = [
        "Alice Nguyen",
        "10:32 AM",
        "Bao Tran said the same thing",
        "Thanks Bao",
        "",
        "Chi Le",
        "10:40 AM",
        "Noted.",
    ].join("\n");
    const msgs = parseChatMessages(raw);
    assert.equal(msgs.length, 2, "a name mentioned mid-sentence must not open a message");
    assert.match(msgs[0]!.text, /Thanks Bao/);
    assert.equal(msgs[1]!.speaker, "Chi Le");
});

test("refuses a paste it cannot read, rather than returning nothing", () => {
    // "Nothing found" and "I could not read this" must never look the same. A
    // thread that silently parses to zero messages would be reported as "no
    // decisions in this thread", which is a wrong answer wearing a right one.
    assert.throws(
        () => parseChatMessages("just some prose\nwith no speakers at all\nand no timestamps"),
        /could not find any speaker/i,
    );
});

test("one message is not enough to trust the parse", () => {
    // A header pattern that matches once is far more likely to be a false
    // positive than a one-message thread worth asking questions about.
    assert.throws(() => parseChatMessages("Alice Nguyen\n10:32 AM\nhello"), /only 1 message/i);
});

test("all-human mapping makes every speaker a human turn", () => {
    const { session } = parseChatThread(DESKTOP, { mapping: "all-human" });
    assert.deepEqual(
        session.turns.map((t) => t.role),
        ["human", "human"],
    );
});

test("others-as-assistant puts me on the human side and everyone else opposite", () => {
    const { session } = parseChatThread(DESKTOP, { mapping: "others-as-assistant", me: "Bao Tran" });
    assert.deepEqual(
        session.turns.map((t) => t.role),
        ["assistant", "human"],
    );
});

test("others-as-assistant without a name is refused, not guessed", () => {
    assert.throws(() => parseChatThread(DESKTOP, { mapping: "others-as-assistant" }), /--me/);
});

test("times anchor to a given date, and are null without one", () => {
    const anchored = parseChatThread(DESKTOP, { date: "2026-09-04" }).session;
    assert.equal(anchored.turns[0]!.timestamp, new Date("2026-09-04T10:32:00").toISOString());
    const bare = parseChatThread(DESKTOP, {}).session;
    assert.equal(bare.turns[0]!.timestamp, null);
});

test("speakers are reported so a bad parse is visible at a glance", () => {
    const { speakers } = parseChatThread(DESKTOP, {});
    assert.deepEqual([...speakers].sort(), ["Alice Nguyen", "Bao Tran"]);
});

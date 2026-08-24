import { test } from "node:test";
import assert from "node:assert/strict";
import { unwrapBody, withoutTypePrefix, SUBJECT_NOISE } from "./git.js";
import { proseSegments } from "./decisions.js";

/**
 * Commit bodies differ from chat prose in two ways that each caused a bug:
 * they are hard-wrapped, and they use different decision vocabulary.
 */

test("hard-wrapped lines rejoin into whole sentences", () => {
    // The observed failure: line-based segmenting produced the fragment
    // "a Go repository returns structure instead of", which matched a pattern
    // and read as gibberish.
    const wrapped = ["Three languages register and a Go repository returns", "structure instead of silence."].join("\n");
    const segments = proseSegments(unwrapBody(wrapped));
    assert.equal(segments.length, 1, `expected one sentence, got ${segments.length}: ${segments.join(" | ")}`);
    assert.ok(segments[0]?.endsWith("silence."), `sentence was cut: ${segments[0]}`);
});

test("bullet lines keep their own boundaries", () => {
    // In a list the line break IS the boundary, so unwrapping must not merge them.
    const body = ["Two corrections rather than quiet edits:", "- first correction here", "- second correction here"].join("\n");
    const out = unwrapBody(body).split("\n");
    assert.equal(out.length, 3, `bullets must stay separate, got: ${JSON.stringify(out)}`);
});

test("paragraphs stay separate from each other", () => {
    const body = "First paragraph wrapped\nover two lines.\n\nSecond paragraph.";
    const out = unwrapBody(body);
    assert.ok(out.includes("\n\n"), "paragraph break must survive");
    assert.ok(out.includes("First paragraph wrapped over two lines."), "wrapped lines must join");
});

test("conventional-commit prefixes are stripped for readability", () => {
    assert.equal(withoutTypePrefix("feat(git): read commit history"), "read commit history");
    assert.equal(withoutTypePrefix("docs: block Jira as a source"), "block Jira as a source");
    assert.equal(withoutTypePrefix("fix!: urgent"), "urgent");
    // A subject that merely contains a colon is not a prefix.
    assert.equal(withoutTypePrefix("Close stage 3: pay register item 7"), "Close stage 3: pay register item 7");
});

test("noise subjects are recognised as recording no decision", () => {
    for (const s of ["Merge branch 'main'", "wip", "bump 1.2.3", "Initial commit", "chore(deps): update"]) {
        assert.ok(SUBJECT_NOISE.test(s), `expected noise: ${s}`);
    }
    for (const s of ["read commit history as a second decision source", "block Jira as a source"]) {
        assert.ok(!SUBJECT_NOISE.test(s), `expected signal: ${s}`);
    }
});

test("unwrapping is safe on empty and single-line bodies", () => {
    assert.equal(unwrapBody(""), "");
    assert.equal(unwrapBody("One line."), "One line.");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { unwrapBody, withoutTypePrefix, SUBJECT_NOISE, resolveRepoRoot, commitScope } from "./git.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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

/**
 * Where the root comes from when nobody says.
 *
 * The audit of 2026-08-26 measured that `settled ask` had only ever been run
 * from this product's own folder — 24 invocations, one session, all from
 * `Products/settled`. The reason was the default: `cwd/..`. That is the
 * workspace only when the cwd happens to be a product folder, so the tool
 * silently read the wrong disk anywhere else, which is every place a developer
 * actually asks "was this decided?".
 *
 * The rule these tests pin down: the workspace is the directory that *holds*
 * repos, found by walking up from the cwd — not blindly one level up.
 */

async function repoFixture(): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "settled-root-test-"));
    // A workspace holding two product repos, one of them with nested source.
    for (const name of ["prod-a", "prod-b"]) {
        await fs.mkdir(path.join(root, "ws", name, ".git"), { recursive: true });
    }
    await fs.mkdir(path.join(root, "ws", "prod-a", "src", "deep"), { recursive: true });
    return path.join(root, "ws");
}

test("the root is the workspace above the repo, from anywhere inside that repo", async () => {
    const ws = await repoFixture();
    // The failing case: two levels down inside a product, `cwd/..` names the
    // product's own src/, and discovery finds nothing at all.
    const deep = path.join(ws, "prod-a", "src", "deep");
    assert.equal(resolveRepoRoot(undefined, deep), ws);
    assert.equal(resolveRepoRoot(undefined, path.join(ws, "prod-a")), ws);
});

test("a workspace that is itself a repo is the root, not its parent", async () => {
    const ws = await repoFixture();
    // Products/ has its own container repo. Walking to the nearest .git and
    // taking the parent would step outside the workspace entirely.
    await fs.mkdir(path.join(ws, ".git"), { recursive: true });
    assert.equal(resolveRepoRoot(undefined, ws), ws);
});

test("outside any repo the root is the cwd, not a guess above it", async () => {
    const ws = await repoFixture();
    const orphan = path.join(ws, "..", "orphan");
    await fs.mkdir(orphan, { recursive: true });
    assert.equal(resolveRepoRoot(undefined, orphan), path.resolve(orphan));
});

test("an explicit root still wins over discovery", async () => {
    const ws = await repoFixture();
    assert.equal(resolveRepoRoot(ws, path.join(ws, "prod-a")), ws);
});

test("a commit's conventional scope is kept, because it says what the commit is about", () => {
    // `feat(archive): register hourly scheduled task, hidden and battery-safe`
    // is the decision that set the archiver's cadence, and withoutTypePrefix
    // discarded the one word linking it to the question "how often does the
    // archive run". The scope is the author's own statement of the area — the
    // cheapest provenance in the data, and it was being thrown away.
    assert.equal(commitScope("feat(archive): register hourly scheduled task"), "archive");
    assert.equal(commitScope("fix(git)!: breaking change"), "git");
    assert.equal(commitScope("docs: no scope on this one"), null);
    assert.equal(commitScope("Close stage 3: pay register item 7"), null);
});

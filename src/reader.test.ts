import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readSession } from "./reader.js";

/**
 * The reader's job is to survive a format it does not control. Every case here
 * is a shape observed in the real corpus, including the one that would have made
 * the extractor 94% wrong about who said what.
 */

async function transcript(lines: object[]): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "settled-test-"));
    const file = path.join(dir, "projects", "test-project", "session.jsonl");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, lines.map((l) => JSON.stringify(l)).join("\n"), "utf8");
    return file;
}

const base = { sessionId: "s1", timestamp: "2026-08-25T00:00:00.000Z", cwd: "/tmp", version: "1.0.0" };

test("tool output wearing the user role is not the human speaking", async () => {
    // The measurement that shaped the reader: 6,928 of 7,403 `user` lines carry a
    // tool_result block. Treating them as human would be 94% wrong.
    const file = await transcript([
        { ...base, type: "user", message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } },
        { ...base, type: "user", message: { role: "user", content: "actually me typing" } },
    ]);
    const s = await readSession(file);
    assert.equal(s.humanTurns, 1, "only the typed line is human");
    assert.ok(s.turns.some((t) => t.role === "tool_result"));
});

test("harness injections are classified meta, and kept", () => {
    // Skill loads and re-invocations arrive in the user role. Misfiling them as
    // human pollutes extraction; discarding them would lose recoverable material.
    return transcript([
        { ...base, type: "user", message: { role: "user", content: "(Re-invocation of /superpowers:brainstorming — loaded)" } },
        { ...base, type: "user", message: { role: "user", content: "image original 2082x1295" } },
        { ...base, type: "user", message: { role: "user", content: "a real instruction" } },
    ]).then(async (file) => {
        const s = await readSession(file);
        assert.equal(s.humanTurns, 1, `expected 1 human turn, got ${s.humanTurns}`);
        assert.equal(s.turns.filter((t) => t.role === "meta").length, 2, "injections must be kept as meta");
    });
});

test("a torn final line is counted, not thrown", async () => {
    // A live session can be appended to mid-read. The format is line-delimited,
    // so a partial last line is expected rather than exceptional.
    const file = await transcript([{ ...base, type: "user", message: { role: "user", content: "hello" } }]);
    await fs.appendFile(file, '\n{"type":"user","message":{"role":"user","conte', "utf8");
    const s = await readSession(file);
    assert.equal(s.malformedLines, 1);
    assert.equal(s.humanTurns, 1, "the good line still parses");
});

test("unknown line types are counted rather than swallowed", async () => {
    // An unfamiliar type is how a vendor format change announces itself.
    const file = await transcript([{ ...base, type: "some-future-type", payload: 1 }]);
    const s = await readSession(file);
    assert.equal(s.unknownLineTypes["some-future-type"], 1);
});

test("ai-title and agent-name become session metadata", async () => {
    const file = await transcript([
        { type: "ai-title", aiTitle: "First title", sessionId: "s1" },
        { type: "ai-title", aiTitle: "Better title", sessionId: "s1" },
        { type: "agent-name", agentName: "some-agent", sessionId: "s1" },
    ]);
    const s = await readSession(file);
    assert.equal(s.title, "Better title", "a later title supersedes an earlier one");
    assert.equal(s.agentName, "some-agent");
});

test("published artifacts are captured from frame-link", async () => {
    const file = await transcript([
        { type: "frame-link", sessionId: "s1", title: "A page", frameUrl: "https://example.test/a", timestamp: base.timestamp },
    ]);
    const s = await readSession(file);
    assert.equal(s.artifacts.length, 1);
    assert.equal(s.artifacts[0]?.url, "https://example.test/a");
});

test("assistant thinking and text are separate turns", async () => {
    const file = await transcript([
        {
            ...base,
            type: "assistant",
            message: {
                role: "assistant",
                content: [
                    { type: "thinking", thinking: "internal reasoning" },
                    { type: "text", text: "the visible answer" },
                    { type: "tool_use", name: "Bash" },
                ],
            },
        },
    ]);
    const s = await readSession(file);
    assert.ok(s.turns.some((t) => t.role === "thinking"));
    assert.ok(s.turns.some((t) => t.role === "assistant" && t.text === "the visible answer"));
    assert.ok(s.turns.some((t) => t.role === "tool_use" && t.toolName === "Bash"));
});

test("a message from another Claude session is not this human deciding", async () => {
    // The 2026-08-26 audit's rank-1 result for "why not teams" was this shape:
    // one session's IPC notification, read as a decision taken by the person at
    // the keyboard. It is another process talking, and it arrives in the user
    // role like any other injection.
    const file = await transcript([
        {
            ...base,
            type: "user",
            message: {
                role: "user",
                content:
                    'Another Claude session sent a message: <cross-session-message from="uds:\\.\pipe\LOCAL\cc-msg-abc" from-name="personal-site-b0" from-mode="bypass"> CHECKS.md is in: comics 3bafde9 — the check-arms row next to yours.</cross-session-message>',
            },
        },
        { ...base, type: "user", message: { role: "user", content: "[SYSTEM NOTIFICATION - NOT USER INPUT]\nBackground command completed." } },
        { ...base, type: "user", message: { role: "user", content: "a real instruction" } },
    ]);
    const s = await readSession(file);
    assert.equal(s.humanTurns, 1, `expected 1 human turn, got ${s.humanTurns}`);
    assert.equal(s.turns.filter((t) => t.role === "meta").length, 2, "both injections must be kept as meta");
});

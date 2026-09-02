import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { findDocsDecisions, docCandidates } from "./docs.js";

const run = promisify(execFile);

/**
 * Docs as a source, and the reason it is worth having beyond one eval question.
 *
 * This product writes its decisions into `ROADMAP.md` deliberately — a dated
 * table, one row per decision, with the reasoning in the third column. It is the
 * densest decision record in the workspace, and until now the tool that answers
 * "was this decided?" could not read it. That is the whole gap: transcripts hold
 * the deliberation, git holds what survived it, and the docs hold what somebody
 * sat down and wrote as settled.
 *
 * Denied at publication from the first commit (`NEVER_PUBLISH_SOURCES`), before
 * this reader existed, for the same reason Jira is: the repos discovered under
 * the workspace root are not all mine, and a client repo's README is readable
 * locally without being mine to publish.
 */

async function fixture(): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "settled-docs-test-"));
    const repo = path.join(root, "ws", "prod-a");
    await fs.mkdir(path.join(repo, ".git"), { recursive: true });

    await fs.writeFile(
        path.join(repo, "ROADMAP.md"),
        [
            "## Decisions log",
            "",
            "| Date | Decision | Why |",
            "|------|----------|-----|",
            "| 2026-08-24 | **TypeScript**, not C# | Distribution decides it; npm reaches the people who would use this. |",
            "| 2026-08-25 | Jira unblocked for ingestion, denied for publication | The line is publication, not access. |",
            "",
        ].join("\n"),
        "utf8",
    );

    await fs.writeFile(
        path.join(repo, "README.md"),
        [
            "# prod-a",
            "",
            "- **Reads only.** It never writes to `~/.claude`, and never deletes anything in the archive.",
            "- **Incremental.** Re-running copies only what is new.",
            "",
            "Some ordinary prose that decides nothing at all and should stay out.",
            "",
            "```",
            "install.cmd   # registers it daily at 09:00, and this line is inside a fence",
            "```",
            "",
        ].join("\n"),
        "utf8",
    );

    return path.join(root, "ws");
}

test("a dated decisions-table row is a decision, with the row's own date", async () => {
    const root = await fixture();
    const found = await findDocsDecisions({ root });

    const ts = found.find((c) => /TypeScript/.test(c.text));
    assert.ok(ts, `expected the TypeScript row, got ${found.map((c) => c.text).join(" | ")}`);
    assert.equal(ts.source, "docs");
    assert.ok(ts.timestamp?.startsWith("2026-08-24"), `the row's date is the decision's date, got ${ts.timestamp}`);
    // Markdown emphasis is presentation, not words anybody said.
    assert.ok(!ts.text.includes("**"), `emphasis must be stripped: ${ts.text}`);
    // The third column is why, which is exactly what context is for.
    assert.match(ts.context ?? "", /distribution decides it/i);
    assert.match(ts.projectSlug, /prod-a/);
});

test("a prose line that records a constraint is a decision", async () => {
    const root = await fixture();
    const found = await findDocsDecisions({ root });
    assert.ok(
        found.some((c) => /never deletes anything in the archive/.test(c.text)),
        `expected the read-only bullet, got ${found.map((c) => c.text).join(" | ")}`,
    );
});

test("prose that decides nothing stays out", async () => {
    const root = await fixture();
    const found = await findDocsDecisions({ root });
    assert.ok(
        !found.some((c) => /ordinary prose/.test(c.text)),
        "a sentence with no decision shape must not become a candidate",
    );
});

test("a fenced code block is not prose", async () => {
    const root = await fixture();
    const found = await findDocsDecisions({ root });
    // The doctor's daily cadence lives in exactly this shape in the real README:
    // a shell comment inside a usage fence. Extracting fences would turn every
    // example command into a decision, so it is left out — and the honest
    // consequence is that "how often does the doctor run" has no answer to find,
    // because nobody ever wrote the cadence as a sentence.
    assert.ok(
        !found.some((c) => /inside a fence/.test(c.text)),
        `code fences must not be extracted, got ${found.map((c) => c.text).join(" | ")}`,
    );
});

test("headings and table scaffolding are not decisions", () => {
    const out = docCandidates(
        ["## Decisions log", "| Date | Decision | Why |", "|------|----------|-----|", "### Never mind the heading"].join("\n"),
    );
    assert.deepEqual(out, [], `scaffolding must produce nothing, got ${JSON.stringify(out)}`);
});

test("a doc line is dated when that line was written, not when the file was last touched", async () => {
    // A file-level date is wrong twice over. It backdates nothing and it
    // *forward*-dates everything: editing one line of a README moves every
    // decision in it to today, so "what did we know before Tuesday" silently
    // drops the whole file. Measured on the real repo — committing today's
    // README changes moved a bullet written on 2026-08-24 to 2026-09-02, which
    // is how this was found. `git blame` gives the line its own date in one
    // call per file.
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "settled-blame-test-"));
    const repo = path.join(root, "ws", "prod-a");
    await fs.mkdir(repo, { recursive: true });

    const git = (args: readonly string[], env: Record<string, string> = {}) =>
        run("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo, env: { ...process.env, ...env } });

    await git(["init", "-q"]);
    await fs.writeFile(path.join(repo, "README.md"), "- The source is never mutated, and nothing is ever deleted.\n", "utf8");
    await git(["add", "README.md"]);
    await git(["commit", "-q", "-m", "docs: the read-only rule"], {
        GIT_AUTHOR_DATE: "2026-08-24T10:00:00+07:00",
        GIT_COMMITTER_DATE: "2026-08-24T10:00:00+07:00",
    });

    // A later commit touching a *different* line must not redate the first.
    await fs.appendFile(path.join(repo, "README.md"), "- Runs are always incremental.\n", "utf8");
    await git(["add", "README.md"]);
    await git(["commit", "-q", "-m", "docs: a second line"], {
        GIT_AUTHOR_DATE: "2026-09-02T07:00:00+07:00",
        GIT_COMMITTER_DATE: "2026-09-02T07:00:00+07:00",
    });

    const found = await findDocsDecisions({ root: path.join(root, "ws") });
    const first = found.find((c) => /never mutated/.test(c.text));
    const second = found.find((c) => /always incremental/.test(c.text));

    assert.ok(first, `expected the first bullet, got ${found.map((c) => c.text).join(" | ")}`);
    assert.ok(second, "expected the second bullet too");
    assert.ok(first.timestamp?.startsWith("2026-08-24"), `the first line keeps its own date, got ${first.timestamp}`);
    assert.ok(second.timestamp?.startsWith("2026-09-02"), `the second line has its own date, got ${second.timestamp}`);
});

test("no doc candidate outscores a transcript conclusion, because docs are derivative", async () => {
    // The first version weighted a decisions-table row at 7 — above every
    // transcript conclusion — on the reasoning that three columns written on
    // purpose is the most deliberate record there is. Deliberate, but derivative:
    // a doc row usually *summarises* a decision the transcript already holds,
    // and the transcript is the better citation because it is the moment itself.
    //
    // Measured cost of getting this backwards: "One CONTEXT.md per legacy repo",
    // a table row matching one query word, displaced "Never inject into a
    // model's context" and took the natural-phrasing eval from 8/8 to 7/8.
    const root = await fixture();
    const found = await findDocsDecisions({ root });
    assert.ok(found.length > 0, "the fixture must produce candidates to bound");
    for (const c of found) {
        assert.ok(c.score <= 5, `a doc candidate must not outweigh a transcript conclusion (6): ${c.score} for "${c.text}"`);
    }
});

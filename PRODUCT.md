# Settled (working name — trivial to rename now, painful later)

> Answers one question — **"was this decided, and where?"** — with a citation, by extracting decisions from the streams you already have permission to build on: your AI agent transcripts, and your own git history.

## The problem

- **Who has this problem?** Me, on day one, with no other user required. Then: developers doing ticket-driven work through AI agents, especially on outsourced or enterprise teams where requirements are owned by someone else and context arrives in a stream.
- **What is the pain?** Decisions get made in a stream and lost. An agent session settles how retries work, a Jira comment settles a business rule, a chat settles who owns a boundary — and six weeks later nobody can answer "did we decide this, and what did we decide?" The thread is gone, the reasoning is gone, and the cost shows up as re-litigation, contradictory work, or a rule quietly re-invented differently.
- **How is it solved today?** Mostly not. Scroll back and hope. Ask the person who might remember. ADRs, for the small number of teams with the discipline to write them. `Ctrl+F` in Jira, which searches titles and descriptions while the decision sits in a comment.
- **Why now?** Agent transcripts are a *new stream* that did not exist two years ago, they contain a high density of real decisions, they sit on local disk needing nobody's permission, and their volume grows with agent adoption. That is a genuinely new input, not a new UI over an old one.

## The value proposition

- **What we offer:** a pull-based answer with provenance. You ask whether something was settled; you get the decision, the reasoning, and a link back to where it happened.
- **Why it's better than the status quo:** every predecessor moved unread content from a stream into a wiki, where it decayed with a citation attached. This produces nothing until someone is blocked and asks — the Stack Overflow shape, which is the only chat-to-knowledge shape that has ever survived in developer culture.
- **What we deliberately are NOT doing:** see `CONSTRAINTS.md`. Those four limits are the product, not preferences. Briefly: it never writes into a model's context, it never asks you to curate, it never reads Teams, and the published output — not the tool — is the deliverable.

## Validation

Ordered by what it costs to learn.

- [ ] **Week 6 publish gate.** One real decision log, published publicly, extracted from my own transcripts. Requires no stranger's permission. If this does not happen, the project is the eleventh folder and stops. See `ROADMAP.md`.
- [ ] **Self-use signal.** I reach for it to answer a "was this decided?" question at least 3 times in one week, unprompted, without being the person who wants it to work.
- [ ] **Parallel, unrelated to this product:** 3 conversations asking a delivery director to price a `.NET`/EF cost-and-correctness report they haven't seen. This tests a *different* idea (see `NOTES.md`) and is on the list only because it costs hours, resolves the largest open commercial question in the workspace, and would be the first customer interview completed across eleven products. Reuse `../decision-align/DISCOVERY.md` — the script is sound, only the subject changes.
- **Evidence / quotes:** capture verbatim in `NOTES.md`.

## Success metrics

1. **Published by week 6.** Binary. This is the kill criterion, not a KPI.
2. **Unprompted self-use ≥3×/week** by week 4. Below this, the pull framing is wrong and no amount of extraction quality saves it.
3. **One stranger asks it a question** without me having contacted them. This is the only metric that has never been true of anything in this workspace.

## Scope

- **Platform:** CLI first. A query, an answer, a citation.
- **Sources, strictly in order of permission already held:** Claude Code transcripts → git history. **Never Teams** (permanently - see `CONSTRAINTS.md` #3). Jira is readable but **never publishable**: the deny lives in `src/export.ts` and was written before any Jira reader, because access, licence and distribution are three questions and only the last one was ever the risk. Read locally, publish only what is yours. (Codex, Gemini and Antigravity readers were cut after measurement showed they hold essentially no data — see the `ROADMAP.md` decisions log.)
- **Tech stack:** **TypeScript** (Node, distributed via `npm`/`npx`). Decided 2026-08-24 — see the `ROADMAP.md` decisions log. Chosen for distribution reach over home-language velocity, because constraint #4 makes distribution the point.
- **MVP:** see `ROADMAP.md`.

## Open questions / risks

- **Extraction quality is partly measurable — this risk was overstated.** "Was that a decision or thinking aloud?" has no ground truth in general, but a *known-answer set* does: twelve decisions known to have been taken in one real session, each with the query someone would plausibly type. That gives a regression number (currently 12/12 at rank 1) and it caught three real bugs. Its own weakness is that the twelve queries are keywords chosen to find their answers, which a 2026-08-26 audit demonstrated by asking a real question and getting another session's IPC traffic — so a second eval asks eight questions as a person would phrase them, written before any was run, and records **8 of 8 in the top 3**, checked against a third eval of eight questions written blind that scores **6 of 8**. Both run against a fixed corpus window, because an eval that reads the live transcript directory ends up measuring the session that is running it. What remains genuinely unverifiable is recall across the whole corpus — there is no way to know what it never found. So the original mitigation still holds: it is allowed to be wrong and must still be worth reading. Extraction is deterministic and citation-first precisely so that being wrong is visible and auditable rather than invisible.
- **The corpus is a rolling window, not an archive — this is the dominant risk.** Verified 2026-08-24: Claude Code transcripts on this machine span only **2026-08-10 to today, about two weeks**, across 581 session files and 445 MB. `~/.claude/.last-cleanup` last ran 2026-08-23, and `cleanupPeriodDays` is unset so the default retention applies. **Everything older is already deleted.** So this is not "mine my history" — it is "start capturing today, or keep losing it." Archiving out of the retention window is therefore the *first* thing built, before any extraction.
- **Transcript formats are undocumented internals with no stability contract.** Claude Code's JSONL carries 10+ distinct line types and shifting key sets, and no vendor is obliged to keep any of it stable. Real but smaller than feared, now that it is one reader instead of four.
- **The picture is partial — say so in the output.** Good news from the 2026-08-24 check: subagent transcripts *are* on disk at `<session>/subagents/agent-*.jsonl` plus a `.meta.json`, so sidechain work is recoverable. Still invisible: anything pruned by retention, and anything that ran cloud-side. A knowledge tool that is quietly incomplete is worse than none, so state the window it can actually see.
- **The ADR graveyard is real** (adr-tools, Log4brains, Backstage ADR plugins). They died because writing decision records is nobody's job. The only defence is that this asks nothing of anyone.
- **Commercially this is a personal tool, not a business.** Both external reviews landed there independently. Building it as a business is the documented failure mode; see `NOTES.md`.

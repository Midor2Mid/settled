# Settled (working name — trivial to rename now, painful later)

> Answers one question — **"was this decided, and where?"** — with a citation, by extracting decisions from the streams you already have permission to read: your AI agent transcripts, your Jira comments, your git history.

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
- **Sources, strictly in order of permission already held:** local agent transcripts (4 tools) → Jira comments → git history. **Never Teams.**
- **Tech stack:** **TypeScript** (Node, distributed via `npm`/`npx`). Decided 2026-08-24 — see the `ROADMAP.md` decisions log. Chosen for distribution reach over home-language velocity, because constraint #4 makes distribution the point.
- **MVP:** see `ROADMAP.md`.

## Open questions / risks

- **Extraction quality is unverifiable.** "Was that a decision or thinking aloud?" has no ground truth. Mitigation: it is allowed to be wrong sometimes, and must still be worth reading. If it needs to be right to be useful, it fails.
- **Transcript formats are undocumented internals with no stability contract.** Four tools shipping roughly monthly implies frequent breakage, each landing on a weeknight, with no vendor obliged to care. Size this honestly before starting; it is the single largest recurring cost.
- **The picture is silently partial.** Cloud-side and background agent sessions never touch local disk. A knowledge tool that is quietly incomplete is worse than none — so say what it cannot see, in the output.
- **The ADR graveyard is real** (adr-tools, Log4brains, Backstage ADR plugins). They died because writing decision records is nobody's job. The only defence is that this asks nothing of anyone.
- **Commercially this is a personal tool, not a business.** Both external reviews landed there independently. Building it as a business is the documented failure mode; see `NOTES.md`.

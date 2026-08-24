# Roadmap — Settled

The MVP is the smallest thing that can answer one question with a citation. Everything else is in "Later".

Read `CONSTRAINTS.md` first. The four constraints bound this roadmap and several obvious-looking features are explicitly forbidden.

## MVP (prove the core value) — 6 weeks, hard gate

- [x] **Week 0:** ~~pick the language and commit~~ — **TypeScript.** Decided 2026-08-24, reasoning in the decisions log. Closed. Do not revisit in week 3.
- [ ] **Week 1–2:** transcript readers for the local session files of the 4 tools in daily use (Claude Code, Codex, Gemini, Antigravity). Read-only. Expect undocumented formats and no stability contract — write them so one breaking is not all four breaking.
- [ ] **Week 2–3:** decision extraction. Given a transcript, emit candidate decisions with reasoning and a citation back to the source. Allowed to be wrong. Not allowed to be unreadable.
- [ ] **Week 3–4:** the query path — `settled "was the retry cap decided?"` → answer, reasoning, citation, and an explicit statement of what it could not see.
- [ ] **Week 5:** run it over my own real history. Fix what is embarrassing. Do not add features.
- [ ] **Week 6:** **publish one real decision log publicly.** Gate, not a milestone.

**Definition of done for the MVP:** a stranger can read a published decision log and understand what was decided and why, and I have used the query path unprompted to answer a real question at least 3 times in one week.

**Kill criterion:** week 6 arrives with nothing published → stop. This is the eleventh folder and the pattern has won again.

## Next (only after the week-6 gate passes)

- [ ] Jira comments as a second source — the token is already held, and it is the one source where the reader is genuinely blocked and asking. Reuse `functional-precedent`.
- [ ] git history as a third source.
- [ ] Whatever the published log's readers actually ask for. Not what I imagine they will.

## Later / maybe (parking lot)

- Team-shared decision history. Note honestly: this requires a hosted server, auth, and proprietary code leaving laptops — a security review and a DPA. Both external reviews judged the team tier to be where this stops being permissionless. Do not start it to feel ambitious.
- Packaging as a Claude Code plugin (distribution, not product).

## Explicitly not doing — ever

- Teams as a source. See `CONSTRAINTS.md` #3.
- Injecting context into a model. See `CONSTRAINTS.md` #1.
- A dashboard, a curation UI, or a waitlist. See the anti-features list.

## Decisions log

| Date | Decision | Why |
|------|----------|-----|
| 2026-08-24 | Build the automatic decision log; sources in order of permission already held | Survived a three-lens review (user / commercial / adversarial) across three rounds. Only candidate that passed the adversarial criteria: I am user #1 on day one, value is visible in one session, distribution is pull, it is not a platform checkbox, and it uses assets I already hold. |
| 2026-08-24 | **Never Teams.** Sources: agent transcripts → Jira → git | Teams message APIs are protected APIs: tenant-admin consent *plus* a Microsoft-reviewed request form, plus metered per-message billing. M365 Copilot Memory GA'd Jan 2026 and Teams already ships proactive catch-up. Two strangers, a bill, and a bundled competitor. |
| 2026-08-24 | Never inject into a model's context | The cross-tool context spine died here: retrieval failure is invisible and misattributed, so improvement cannot be told from regression. Also already occupied — Mem0 OpenMemory MCP (May 2025) and Pieces. |
| 2026-08-24 | Pull, not push — answer a blocking question, never accumulate for a hypothetical reader | The chat-to-knowledge graveyard (Obie→Seismic, Tettra, Guru, Stepsize, Swimm) died by moving unread content into a wiki where it decayed. Demand-pull survives; supply-push does not. |
| 2026-08-24 | The output is the deliverable; publish at a dated week 6 | All ten prior folders stalled at the step where a stranger had to see it, and every time the thing to be shown was the tool. A published log needs nobody's permission. |
| 2026-08-24 | `decision-align` parked as superseded, not abandoned | Same idea, wrong pipe. Its research is sound and reusable — `DISCOVERY.md` in particular. The Graph feasibility note and security one-pager were an accurate walk to a real wall, not wasted work. |
| 2026-08-24 | **TypeScript** (Node, shipped via `npm`/`npx`), not C# | Distribution decides this, and constraint #4 makes distribution the whole point. The channels that reach the only people who would ever use this are Node-shaped: the Claude Code plugin marketplace, `npx <tool>` with zero install ceremony, `r/ClaudeAI`. Reading four tools' JSON/JSONL session files is native work for Node. A .NET CLI would need a runtime or a self-contained build per platform before a stranger could try it — friction at exactly the step where all ten prior folders died. **Accepted cost:** C# is the stronger home language, so early velocity is worse and the `.NET`/EF analyser (below) shares no code with this. That trade is deliberate: this project optimises for a stranger running it, not for me writing it. |
| 2026-08-24 | The `.NET`/EF cost-and-correctness analyser is a *separate* track, tested by 3 conversations, not built | Commercially the stronger idea and the only output in the whole review a non-engineer would pay for ("your payroll app issues 340 queries per payslip run"). But its first step is selling, which is the step that has never happened here. Test it cheaply in parallel; do not start it. |

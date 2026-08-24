# Roadmap — Settled

The MVP is the smallest thing that can answer one question with a citation. Everything else is in "Later".

Read `CONSTRAINTS.md` first. The four constraints bound this roadmap and several obvious-looking features are explicitly forbidden.

## MVP (prove the core value) — 6 weeks, hard gate

- [x] **Week 0:** ~~pick the language and commit~~ — **TypeScript.** Decided 2026-08-24, reasoning in the decisions log. Closed. Do not revisit in week 3.
- [x] **Week 1, day 1 — archive first, before any feature.** ✅ Done 2026-08-24. `settled archive` — read-only, incremental, atomic per file, reports the retention window every run. First run rescued 1,052 files / 447 MB. Registered hourly as the `settled-archive` scheduled task (hidden window, runs on battery, catches up missed runs) and verified end-to-end.
- [ ] **Week 1–2:** one transcript reader — **Claude Code only.** JSONL, one file per session, plus `<session>/subagents/agent-*.jsonl` for sidechains. Useful fields already confirmed present: `sessionId`, `timestamp`, `cwd`, `gitBranch`, `parentUuid` (the turn graph is a tree, not a list), `isSidechain`, `type`, `message`, `toolUseResult`. Do **not** write Codex, Gemini or Antigravity readers — see the 2026-08-24 decisions-log entry.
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
| 2026-08-24 | **"Nothing to change" must never be indistinguishable from "I could not read the file"** | Second silent no-op of the day, same class as the discovery bug. The task-XML patcher hardcoded UTF-16LE because that is what `schtasks /Query /XML` prints to a console — but redirected to a file it emits **UTF-8 with no BOM**. It decoded 1,374 bytes into 687 characters of garbage, matched no patterns, and reported "already correct." It looked exactly like success. Fix: sniff the BOM, verify the decoded text really is Task Scheduler XML before touching it, and exit non-zero when an expected element is absent rather than shrugging. That loud failure then immediately caught a second, real thing — `StartWhenAvailable` is omitted by schtasks when at its default, so absent tags must be *inserted*, not treated as fatal. **Any check that cannot fail is not a check.** |
| 2026-08-24 | **Windows power defaults would have silently broken the archive** | `schtasks /Create` applies "don't start on battery, stop if the machine unplugs." For a job whose entire purpose is racing a retention timer, that loses precisely the sessions done while unplugged — and loses them invisibly. No `schtasks` flag exposes these, so the installer exports the XML, patches three settings, and reimports. Also added a hidden-window `.vbs` shim, because the alternative way to suppress the hourly console flash is storing account credentials in Task Scheduler. |
| 2026-08-24 | **Discovery recurses and takes everything; it never pattern-matches filenames** | The first archive implementation matched `*.jsonl` plus `subagents/` and silently missed **184 files**, found only by comparing archived counts against source counts. Among them: `memory/*.md` (145 files) — curated per-project facts that are the highest-signal, most decision-shaped material in the corpus, and the **only surviving record for 19 projects whose transcripts retention had already deleted**; plus `tool-results/*.txt` (offloaded tool output the transcripts cite, including Jira query results) and `sessions-index.json`. An unknown file is a file worth keeping, not a file to skip. Corollary for the retention-window figure: measure it on transcripts alone, since curated memory survives far longer and makes the window look reassuringly wide. |
| 2026-08-24 | **One reader, not four: Claude Code only.** Codex, Gemini and Antigravity readers cut from the MVP | Measured on this machine rather than assumed. Claude Code: **445 MB, 581 session files, 33 projects**, written to continuously. Codex: **3 sessions, all July–August 2025**, in an older `{session, items}` single-document shape, unused for a year. Gemini CLI: **5 `logs.json` files, 3 of them effectively empty**, largest 7 KB, all mid-2025. Antigravity CLI: `conversations/` **empty**, `conversation_summaries.db` has **0 rows**, one 217-byte `.pb`. Three of the four readers would have been built for no data. Antigravity additionally stores **protobuf + SQLite**, not JSON, so if it is ever adopted it is a separate piece of work, not a fourth parser. |
| 2026-08-24 | **Archiving beats extraction. Build the copy-out job on day 1.** | Claude Code transcripts are a **rolling window, not an archive** — verified span is 2026-08-10 to 2026-08-24, roughly two weeks, with `.last-cleanup` having run 2026-08-23 and `cleanupPeriodDays` unset. Everything older is already gone. This inverts the premise: the value is not in mining accumulated history, because there is barely any. It is in stopping the ongoing loss. Also revises the "silently partial" risk — subagent transcripts *are* on disk under `<session>/subagents/`, so the real blind spots are retention and cloud-side runs, not sidechains. |
| 2026-08-24 | **TypeScript** (Node, shipped via `npm`/`npx`), not C# | Distribution decides this, and constraint #4 makes distribution the whole point. The channels that reach the only people who would ever use this are Node-shaped: the Claude Code plugin marketplace, `npx <tool>` with zero install ceremony, `r/ClaudeAI`. Reading four tools' JSON/JSONL session files is native work for Node. A .NET CLI would need a runtime or a self-contained build per platform before a stranger could try it — friction at exactly the step where all ten prior folders died. **Accepted cost:** C# is the stronger home language, so early velocity is worse and the `.NET`/EF analyser (below) shares no code with this. That trade is deliberate: this project optimises for a stranger running it, not for me writing it. |
| 2026-08-24 | The `.NET`/EF cost-and-correctness analyser is a *separate* track, tested by 3 conversations, not built | Commercially the stronger idea and the only output in the whole review a non-engineer would pay for ("your payroll app issues 340 queries per payslip run"). But its first step is selling, which is the step that has never happened here. Test it cheaply in parallel; do not start it. |

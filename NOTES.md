# Notes — Settled

Running log. Capture user quotes **verbatim** — exact words are gold.

## Origin: how this was chosen (2026-08-24)

Chosen at the end of a long ideation session in which roughly thirty ideas were generated and rejected, then a shortlist was run through three independent reviewers — a working-developer lens, a commercial lens, and an adversarial red team — across three rounds, with the red team instructed to kill everything it could.

**The finding that mattered** was not about any individual idea:

> Every idea I generate myself is about *decisions being lost in a stream*. The idea is right. The pipe is always wrong — production data, a client repo, a bank's tenant, Microsoft Teams. Fix the pipe, keep the idea.

Second finding, on the ten stalled folders in this workspace:

> He is not choosing ideas that stall; he is choosing ideas *made of* the stall. The first user is an organisation rather than him, so nothing works until a stranger grants access.

Third, and the fairest reading of why `decision-align` stopped:

> The five interviews weren't skipped from avoidance — the first engineering step was "obtain a tenant admin," so the interviews *were* the product, and he correctly sensed he couldn't win them alone.

Arriving at this idea twice, independently, months apart, validates the **pain**. It does not validate the **source**.

## Ideas killed on the way here, with the reason

Kept so they are not re-invented a fourth time.

| Idea | Killed by |
|---|---|
| Cross-tool context spine (inject shared history into every tool) | Retrieval failure is invisible and misattributed. Occupied: Mem0 **OpenMemory MCP** (local-first, cross-client, May 2025) and **Pieces** (personal cross-tool workflow memory). `AGENTS.md` already falsified the "context is lock-in so portability will never ship" theory. |
| Diff-scoped mutation testing | Stryker.NET already ships `--since` / `--diff` and incremental mode. Deeper kill: Google found developers judged **85% of reported mutants unproductive** — speed was never the blocker, signal was. |
| Agent-facing debugger (queryable time-travel traces) | `windbg-mcp` already wraps TTD for LLM agents; Undo.io repositioned its whole company here; Replay.io burned out and pivoted. TTD carries 10–50x slowdown and needs the bug to reproduce *under the recorder*. |
| Semantic merge for parallel agents | SemanticMerge (the best implementation ever built) absorbed into Unity and no longer sold. Mergiraf is free and its own docs concede line-based merge already succeeds most of the time. `gfix` already ships the AI-fallback version. |
| Agent supervision cockpit | Free, commoditised, consolidating. Terragon shut Jan 2026, Bloop Apr 2026, Vibe Kanban sunsetting. CLIs ship subagents and worktrees natively. |
| Trust-calibrated review queue | Macroscope ships "Approvability"; teams build it in a weekend; auto-approval is a governance decision needing a VP's signature. |
| Dependency gate | Socket.dev — reportedly $60M at $1B — does exactly "should this package exist". |
| Test selection for CI cost | "Run only impacted tests" is a **checkbox in Azure Pipelines**. Launchable to CloudBees. CI cost is the manager's pain, not the developer's. |
| Test-integrity / scope police for agent diffs | The real one: **it is short the model.** Priced off a defect rate that is falling. Correctly rejected on that basis after being the surviving favourite for two rounds. |
| Release-evidence pack for regulated SEA | **Kosli** is this product almost verbatim; Chainloop is the OSS evidence store. Buyer is a bank's risk function: 9-month cycle. |
| Vendor-acceptance gate for outsourced delivery | I am employed on the *vendor* side — IP and career hazard before it is a product. Also: free users would be the population the paid product polices. |
| Equivalence harness for legacy migrations | GitHub Scientist has been the canonical old-vs-new harness for a decade. Moat is consulting hours, re-earned per migration. |
| PII-safe test data with SEA rulesets | Redgate Data Masker owns SQL Server; Tonic owns synthetic; jurisdiction rules are a YAML file. |
| Agent audit proxy for regulated codebases | **Microsoft Entra Agent ID is GA** — per-agent identity and activity logging, free, aimed at the same banks. Fastest absorption found. |
| Teams to project knowledge (`decision-align`) | Protected APIs + Microsoft review board + tenant admin + metered billing. M365 Copilot Memory GA Jan 2026. See `CONSTRAINTS.md` #3. |
| JARVIS / ambient proactive assistant | **Facebook M** is the definitive corpse: proactive, ambient, secretly human-powered, killed Jan 2018 after two years in permanent beta. Plus Google Now, Cortana, Humane, Rabbit. Cause is structural: proactive interruption bills attention, and one wrong interrupt costs more than ten right ones. **Build privately for myself; never ship.** |
| Model diversity as verification (2nd model reviews the 1st) | Models sharing context have *correlated* failures exactly on the cases that matter — both are agreeable to a plausible diff. Already free via subagents. |

## The parallel track (not this product)

**.NET / EF cost-and-correctness analyser.** Deterministic detection of resource footguns on a diff: query-in-loop, remote-call-in-loop, unpaged unfiltered set, materialise-before-filter. Assessed as commercially the strongest idea in the whole review, for one reason:

> Cost findings are the only output in this entire exercise that a non-engineer will pay for. "Your payroll app issues 340 queries per payslip run" survives translation to a CTO in a way "this hunk is out of ticket scope" never will.

Also the only rule family that is **long the model**: a model will keep getting better at writing correct code, and will never know that a table has forty million rows, what the traffic shape is, or which index exists. That is a structural blind spot, not a decaying defect rate.

Tension between reviewers, unresolved and worth keeping visible: the commercial lens called the Azure SQL / EF wedge company-shaped and priced a first engagement at **$8–15k** (fixed-fee assessment, 60–90 days, reachable via VN vendor relationships). The red team called it a **rule pack, not a product** — EF Core's own perf guidance, a Roslyn EF/LINQ analyser, and JetBrains Dynamic Program Analysis already flag N+1 at runtime.

**Test, do not build:** 3 conversations asking a delivery director to price a report they have not seen. Reuse `../decision-align/DISCOVERY.md`; only the subject changes.

**The assumption that decides it:** will a buyer pay for findings expressed in *queries* rather than *dollars*? If the first question is always "what does that save on the Azure bill," the answer needs production telemetry, then security review, then the stall. If nobody will name a number, the honest verdict on everything reviewed is: one good personal tool, one publishable artifact, and one dead product.

Reference points, read as ceilings not promises: **Infracost** — YC-backed, 3,500 companies, 10% of the Fortune 500, and only a $15M Series A in Nov 2025. **Kubecost** — roughly $6.2M revenue, absorbed by IBM Sept 2024.

## User feedback

> "&lt;exact quote&gt;" — who, when

## Things learned

- Idea quality was never the binding constraint. Distribution is — and every "worth a year, bigger scale" idea wanted distribution that does not exist yet.
- Both external reviewers independently concluded this is an excellent personal tool and not a business. That is a legitimate reason to build it, and an illegitimate reason to sell it.
- The staged path from free dev tool to enterprise cheque works only when the enterprise buys **the same object plus a mandate** — enforcement or money. Snyk blocks a build; SonarQube's gate is named in audits. Shared knowledge has no mandate, which is why CodeSee, Stepsize, Swimm and Tettra are all gone.
- SonarSource bootstrapped on **consulting revenue** before SonarQube became the gate banks name. Services-first is a precedent, not a failure.

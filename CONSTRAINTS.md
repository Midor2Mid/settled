# Constraints — Settled

**These are not preferences. Each one is the corpse of a specific idea that was killed on 2026-08-24.** Every constraint deletes a failure mode that killed something adjacent. Relaxing one re-opens the grave it came from.

Read this before adding a feature. If a proposed feature violates one of these, the feature is wrong — not the constraint.

---

## 1. It never writes into a model's context

**No injection. No "helpful" context loading. Read-only, human-facing output.**

*The kill it came from:* the cross-tool context spine — a layer that reads all your agent transcripts and feeds relevant history back into new sessions. It died on retrieval relevance, and specifically on the fact that **its failure mode is invisible and misattributed.** Inject a decision that was later reversed, the agent produces confidently wrong work, and the user blames the model. There is no unit test for "was that the right context," so improvement cannot be distinguished from regression. One poisoned session ends trust permanently and you never learn why.

This single constraint also deletes: the retrieval research project, the invisible-harm problem, and the competitive collision with Mem0's OpenMemory MCP and Pieces, both of which occupy the injection space.

## 2. Pull, not push

**The artifact is produced when someone asks a blocking question. Never accumulated for a hypothetical future reader.**

An answer with a citation is the product. A dashboard of captured decisions is a landfill with good search.

*The kill it came from:* the chat-to-knowledge graveyard. Obie.ai (Slack Q&A over Confluence/Jira — the closest ancestor) was acquired into Lessonly, then Seismic, and became a sales-enablement feature. Tettra was absorbed after $1.82M raised. Guru raised $68M and pivoted off knowledge cards. Stepsize pivoted to sprint reports; Swimm pivoted to code-coupled docs — both *off this exact thesis*. The mechanism of death: **you move unread content from a stream into a wiki, where it decays with a citation.** The only chat-to-knowledge shape that survives in developer culture is the Stack Overflow / GitHub-issue shape, because it is produced when someone is blocked and asks. Demand-pull works. Supply-push is a landfill.

Corollary: **it may never ask me to curate.** Fully automatic, wrong sometimes, still worth reading. The moment it requests curation it dies exactly like every ADR tool.

## 3. Never Teams

**Sources strictly in order of permission already held: local agent transcripts → git history.**

*The kill it came from:* `../decision-align/` — this same idea, with Teams as the pipe. It is the most thoroughly documented folder in this workspace and it never shipped, because the first engineering step was "obtain a tenant admin."

The access reality, which is worse than it looks:
- `Chat.Read.All` and `ChannelMessage.Read.All` are **protected APIs** — beyond app registration and tenant-admin consent, Microsoft requires a separate request form that **Microsoft itself reviews**, batched weekly. That is two strangers.
- The change-notification path is **metered**: you pay Microsoft per message ingested, via an Azure subscription, before earning a dollar.
- Every permissionless escape closes. Delegated own-chats consent is off by default in enterprise tenants. Custom-app upload is usually disabled. Reading the local Teams client cache is undocumented Chromium storage *and* precisely what an employer's DLP exists to catch — that is not a stall, that is an incident.
- **M365 Copilot Memory went GA in January 2026**, and Teams now shows a proactive "want me to catch you up?" prompt when you join late. The stated pain is a shipped, bundled feature.

~~Jira is the human-stream source that satisfies this constraint.~~ **Corrected 2026-08-25, and the correction is the more useful rule.**

This constraint is about **access** — whether a source can be read without a stranger's permission. Jira passes that test: the token is held, an Atlassian MCP connection exists, and `functional-precedent` already mines closed tickets. It fails a *different* test, recorded the same day this project started:

> Never ingest your employer's tickets or house-style skill. The moment it does, it's employer IP and the stall reopens.

**Holding a token is permission to read. It is not permission to build a product on.** The only Jira reachable here is the employer's, so ingesting it makes this product carry employer IP — a licensing question, which no amount of held credentials answers.

So Jira is **blocked, not deferred**, and git history takes its place in the order. It unblocks only if a Jira exists that is not the employer's.

Keep the two questions distinct for every future source: *can I reach it* and *may I build on it* have different answers, and only the first is about permissions. This constraint conflated them for a day. The contradiction was caught by running `settled ask "jira employer tickets"` over this project's own transcripts — the product working on itself, before any code was written against the wrong source.

## 4. The output is the deliverable, not the tool

**Publish one real decision log by week 6, using my own as the sample content.**

*The kill it came from:* ten product folders in this workspace, all stalled at the same step — the moment a stranger had to see it — and every time the thing to be shown was *the tool*. Invert it. A decision log is publishable the day it exists: no repo access, no interview, no procurement, no permission. It is simultaneously the product, the demo, and the distribution.

If week 6 arrives with nothing published, this is the eleventh folder. Stop.

---

## Anti-features (things that look like progress and are not)

- A web dashboard of all captured decisions — violates #2.
- An MCP server that feeds decisions to agents — violates #1.
- A Teams connector "just for my own chats" — violates #3.
- A tagging or confirmation UI so extraction gets more accurate — violates #2's corollary.
- A landing page, waitlist, or pricing page before week 6 — violates #4 by substituting a tool-shaped artifact for an output-shaped one.
- Monetising at the first sign of an audience. Documented failure mode: deciding at 3,000 stars to turn a free utility into a business is how the following nine months disappear.

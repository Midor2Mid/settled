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

~~Jira is the human-stream source that satisfies this constraint.~~ ~~Jira is blocked, not deferred.~~ **Revised twice on 2026-08-25. The second revision is the one that holds, and both wrong versions are left standing because the shape of the error is the lesson.**

This constraint is about **access** - whether a source can be read without a stranger's permission. Jira passes that test: the token is held, an Atlassian MCP connection exists, and `functional-precedent` already mines closed tickets.

The morning's correction then blocked it anyway, on the grounds that reading employer tickets makes this product carry employer IP. That reasoning was checked against the machine it runs on, and the premise turned out to be false:

- **14 employer project folders are already in the local archive.** The archiver takes everything under `~/.claude`, and always has.
- **329 archived transcripts contain `mcp__atlassian` tool calls.** Jira content arrived here months before this product existed.
- **6 archived files are literally Jira query results.**
- **`functional-precedent` (skill) and `functional-analyst` (agent) exist to mine closed employer tickets**, and are accepted practice on this team.

So the block would not have prevented a single byte of employer data from reaching this machine. It would only have stopped the tool from *reading what is already sitting in its own archive* - a rule with all of the cost and none of the effect.

**The real line is publication, not ingestion.** Reading your employer's tickets on your employer's machine to answer your own question is what the tickets are for. Publishing a business rule decided in a client's Jira comment onto a personal website is a different act entirely, and it is the one that was always the risk. Conflating them produced a rule that felt strict while protecting nothing.

The rule that replaces it: **read locally, publish only what is yours.**

That is not a promise, it is `src/export.ts`:

- `NEVER_PUBLISH_SOURCES` - a structural deny; a `jira`-sourced candidate cannot reach a published page whatever the query asked for.
- `TICKET_KEY` - a content backstop, because a *permitted* source can quote a forbidden one. A transcript containing `ACME-3043` is withheld.
- `PUBLISHABLE_PREFIXES` - a deliberately short allowlist, currently `ADR` and `CVE`. An architecture decision record is the most decision-shaped artefact there is, so withholding those is the tool refusing to publish its own subject matter; a CVE number is a public advisory by definition. Measured on the real corpus: of 20 ticket-shaped candidates, 12 are ADR records and are now published, and every `ACME` ticket stays denied. `UTF-8` and `RFC-3161` also stay denied - false positives, kept, because every prefix added here is a hole in a publication guard and nobody needs `UTF-8` in a decision log. The bar for adding one is "provably a public identifier", not "probably harmless".
- The allowlist scans for **every** ticket-shaped string, not the first: `ADR-0001 supersedes ACME-3043` is denied. An allowlisted prefix earns nothing for the rest of the sentence.
- A denial never names the key it denied. `ExportResult` is serialised straight onto the published page, so quoting the offending key in the reason would publish the very thing being withheld.

Both were written and tested **before any Jira reader exists**. A deny added after the fact protects nothing that already leaked. The published log and its generated data were checked at the time of writing and contain zero ticket keys, so this is a guard, not a repair.

Keep the two questions distinct for every future source: *can I reach it*, *may I build on it*, and now a third that the first two kept hiding - *may I publish it*. Access, licence, and distribution have three different answers, and this constraint has now confused each pair in turn within a single day.

Both corrections were found the same way: by running `settled ask` over this project's own transcripts. The product's only proven user is the product.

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

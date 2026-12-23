# Settled

> Answers one question — **"was this decided, and where?"** — with a citation, extracted from the streams I already have permission to read.

See `PRODUCT.md` for the problem and target user, and **`CONSTRAINTS.md` before touching anything** — its four limits are the product, and each one is the corpse of a specific idea that was killed getting here.

## Status

**Stage:** MVP — **week-6 gate met**

| | |
|---|---|
| **Kill criterion** | ✅ **Met 2026-08-24** — [the decision log](https://personal-site.raymondtran.workers.dev/decision-log), published the same day it documents. Tool output, not hand-written; scoped to this project only. |
| **Sources, in order of permission already held** | Claude Code transcripts → git history → repo docs. **Never Teams.** Jira is unblocked for reading but not built yet; docs and Jira are both denied at *publication*, in code — see `CONSTRAINTS.md` #3 |
| **Commercial expectation** | None. Two independent reviews concluded this is an excellent personal tool and not a business. Building it is justified; selling it is the documented failure mode. |

## Documents

| Document | Purpose |
|---|---|
| `PRODUCT.md` | Problem, target user, value proposition, success metrics |
| `CONSTRAINTS.md` | The four hard limits and the kill each one came from. Read first. |
| `ROADMAP.md` | Six-week MVP, the week-6 gate, and the decisions log |
| `NOTES.md` | How this was chosen, every idea killed on the way, and the parallel commercial track |

## Relationship to `decision-align`

`../decision-align/` is this same idea with Microsoft Teams as the pipe. It is parked as **superseded, not abandoned** — its research is sound and reusable, particularly `DISCOVERY.md`. Its Graph feasibility note and security one-pager were an accurate walk to a real wall, which is why that wall is now constraint #3.

## Getting started

**TypeScript** on Node ≥20, distributed via `npm` / `npx` — decided 2026-08-24, reasoning in the `ROADMAP.md` decisions log.

```bash
npm install
npm run build              # or: npm run dev -- archive   (tsx, no build step)

node dist/cli.js archive --dry-run    # show what would be copied, write nothing
node dist/cli.js archive              # do it

node dist/cli.js sessions             # list archived sessions, newest first
node dist/cli.js sessions --project devdeck --limit 10
node dist/cli.js show 2287cc94        # print one session's conversation
node dist/cli.js show 2287cc94 --thinking --tools --full
```

### `settled archive`

Copies Claude Code's on-disk material somewhere durable, because **Claude Code prunes old transcripts on a retention timer** — measured at ~14 days on this machine. Whatever isn't copied out is eventually gone, which is why this exists before any extraction feature.

- **Reads only.** It never writes to `~/.claude`, and never deletes anything in the archive.
- **Incremental.** Re-running copies only what is new or has grown. A first run moves ~445 MB; subsequent runs move only live sessions.
- **Atomic per file.** Copies to a temp name then renames, so a crash mid-copy leaves the previous good copy intact.
- **Reports the retention window** every run — the oldest surviving transcript is the canary. If that number shrinks, the archive is the only place the history still exists.

Default destination is `%LOCALAPPDATA%\settled\archive`. Override with `--dest <dir>` or `SETTLED_ARCHIVE_DIR`. Source defaults to `~/.claude`, override with `--source` or `SETTLED_CLAUDE_DIR`.

What it archives: session transcripts, subagent (sidechain) transcripts and their metadata, offloaded `tool-results/`, per-project `memory/*.md`, `sessions-index.json`, plus `history.jsonl`, `CLAUDE.md`, `settings.json`, `plans/`, `agents/`, `commands/`. It skips `file-history/` — tens of MB of editor snapshots with no decision content in them — unless you pass `--include-file-history`.

### `settled sessions` and `settled show`

Read-only browsing of the archive — no extraction, no model, no writes. This is deliberately the whole of it for now: the red team's judgement was that a read-only history browser has no way to poison anything, which is why constraint #1 is satisfied by construction.

`sessions` lists each session with its local start time, short id, human/assistant turn counts, Claude Code's own generated title, and the project slug. `show <id-prefix>` prints the conversation, with `--thinking`, `--tools` and `--full` to widen it.

**The finding that shapes the reader**, measured over 34,659 lines across 15 sessions:

> Only about **6%** of `user` lines are the human speaking. 6,928 of 7,403 sampled `user` lines carry a `tool_result` block — tool output wearing the user role.

Treating "user line" as "what the human said" would have been 94% wrong, which for a decision-extraction tool is fatal rather than untidy. A second trap sits behind it: skill loads, command expansions and system reminders are *also* injected as user text. Those are classified `meta`, kept rather than discarded, so a misclassification loses nothing permanently.

Unhandled line types are reported at the end of `sessions` rather than swallowed, because an unfamiliar type is how a vendor format change announces itself. That surfacing immediately found two the census had missed — `agent-name` (which titles agent-run sessions) and `frame-link` (published artifacts, with URLs), both now captured as session metadata.

One structural quirk worth knowing: **subagent transcripts carry the parent's `sessionId`**, so an id resolves to the main session plus one file per sidechain. `show` resolves to the main session and reports how many sidechains exist.

### `settled ask` and `settled decisions`

The product. `ask` is the pull interface — constraint #2 — and `decisions --markdown` emits the citable log that constraint #4 makes the actual deliverable.

```
settled ask "typescript"
settled ask "which language" --limit 3
settled decisions --project settled --markdown > decisions.md
settled decisions --kind rejection --context
```

**Extraction is deterministic and citation-first.** No model is involved. Every line is literal text lifted from a transcript with a pointer back to it, so it can be *wrong* but never *invented*. An LLM extractor would carry exactly the disease constraint #1 exists to prevent: it fabricates a decision, the reader cannot tell, and there is no ground truth to check against. This finds candidates; you judge them.

**The load-bearing insight is structural, not lexical.** The real decision points are short human replies landing on a long preceding proposal — "use TypeScript", "commit it", "set it up". The decision itself is barely any words. Keyword matching alone finds *discussion* of decisions; the pairing finds decisions.

Seven kinds, ranked by value: `rejection`, `defect` and `constraint` first, because they are the only record of why an obvious-looking option was *not* taken, or why something later changed — the things nobody writes down. Then `directive`, `approval`, `preference`, `recorded`.

**Rejection detection was rebuilt from data, not intuition.** The first version looked for "I don't like this" and found 3 rejections in 916 human turns, which was obviously a detection failure rather than a behavioural fact. Auditing 269 undetected short human turns showed explicit rejection is rare, and the real shapes are:

| shape | example from the corpus |
|---|---|
| redo request | *"more ideas"*, *"give me better ideas"* |
| soft rejection | *"Stick man seems OK, but can add more illustration styles?"* |
| too-X | *"just wall of text is too boring"* |
| defect report | *"does not look smooth"*, *"Why no board?"*, *"can you fix it?"* |

A redo request **is** a rejection: asking for more means what was given failed. Reading it that way took detected rejections from 3 to 18 and closed the last eval gap, taking the score to **12/12**.

Two false positives were then removed by mechanisms worth knowing. *"**No** need to confirm the deploy"* opens with "no" but decides nothing against the proposal, so `no need`/`no problem`/`no worries` are excluded explicitly. And *"another idea like…"* inside a 340-character message is additive rather than rejecting — so redo patterns are **length-gated at 140 characters**, since brevity is what makes those phrasings decisive. Length was the discriminator the data supported, and it needs no sentiment analysis.

**Two units of extraction, because the two roles differ.** A human's instruction is a decision by virtue of having been given, so the unit is the **turn**. An assistant's conclusion is buried in prose, so the unit is the **sentence** — a 4,000-word turn may contain one sentence that decides something, capped at two per turn so no single essay floods the log. Excluding long assistant turns wholesale was a real bug: it hid *"Never Teams"*, one of the most consequential constraints in the project.

**Measured quality, and three numbers rather than the flattering one.** Twelve decisions known to have been taken in one real session, each with the query someone would plausibly type: **12/12 found at rank 1.** The last gap closed when redo requests were recognised as rejections — "can put more creativity into it?" is a rejection of what was just offered, not a neutral question. But those twelve queries are *keywords*, and an audit on 2026-08-26 demonstrated what that hides: asked "why not teams", the tool returned another session's IPC traffic at rank 1, while the corpus held *"Never Teams (protected APIs, Microsoft's review board, metered billing, Copilot Memory GA)"* the whole time. So there is a second eval — eight questions phrased as a person would ask them, written down before any was run: **8 of 8 put the answer in the top 3**, and a third eval exists because that number needed checking: eight *more* questions written blind, scoring **6 of 8** — 5 until repo docs became a source, which is what one of those misses turned out to need. Both are asked as of a fixed date, because the evals were caught measuring themselves — `ask` reads the live Claude directory, so the session running the tests was in the corpus they searched, and two cases were being answered by that session's own transcript quoting the query. Both sets assert their exact recorded outcome, so an *improvement* fails the test too and these numbers must be corrected before it passes. Recall is deliberately wide, since a false positive costs one skimmed line while a miss is a wrong answer to "was this decided?".

**These figures describe the author's workspace, and you cannot reproduce them from a clone.** The answer keys are decisions from the author's own archived transcripts and the git history of sibling repos, none of which ship with this repository. On a fresh clone the three evals skip with the reason, not pass - a skip is honest where a pass would not be. Even on the author's machine, a clone outside the workspace scored the blind holdout 4/8, because two hits come from sibling repos it cannot see. Read them as a measurement of one real corpus, not a benchmark: to know how `settled` does on yours, write your own known-answer questions before running it.

Three fixes came directly from reading real output rather than from theory, and each is a bug worth knowing about:

- **`ask` reads the live Claude directory as well as the archive.** Reading only the archive meant anything decided since the last hourly run was answered with "never settled" — the misleading silence this product exists to remove.
- **A match in the decision's own words outranks a match in its surroundings.** Without that, asking about "typescript" ranked two commit confirmations above the turn that literally said "use TypeScript".
- **Misleading context is worse than no context.** The naive "pair it with whatever the assistant last said" is wrong whenever you change the subject — it paired "use TypeScript" with an unrelated commit summary that happened to quote an old commit message. Context is now dropped unless the reply genuinely shares vocabulary with the proposal.

### git history as a second source

Added 2026-08-25, promoted ahead of Jira, which was believed blocked that morning — `CONSTRAINTS.md` #3 was revised twice the same day and now permits reading it (unbuilt), denying it at publication instead. The promotion stands on its own merits; the reason given for it did not survive the afternoon. Repos are discovered one level under the workspace root; override with `--repos <dir>` or `SETTLED_REPO_ROOT`. `--no-git` reads transcripts only, `--git-only` skips them.

Why it belongs next to transcripts: a commit message is the one decision record developers already write, and unlike a transcript it is **not deleted on a retention timer**. Transcripts hold the deliberation; git holds what survived it.

**Commit bodies do not speak the language of chat**, which was measured before writing a single pattern. Across 4,488 body lines in five repos:

| phrase | hits |
|---|---|
| `rather than` | 230 |
| `because` | 173 (deliberately excluded — it explains, it does not decide) |
| `must not` / `never` | 113 |
| `instead of` | 40 |
| `deliberately` | 38 |
| `my call` / `verdict` | **8** — the chat vocabulary |

Reusing the chat conclusion patterns found 40 conclusions in 1,147 commits (measured 2026-08-25; the corpus has grown since, which is why this figure is dated rather than refreshed — 856 was counted against those same 1,147). That looked like commit bodies being thin; it was the wrong vocabulary. With commit-specific patterns it finds 856, and the most valuable ones are the choices that *name what they beat* — "covered by a new test **rather than** by editing the guard".

Two things had to be right before any of that worked, and both were invisible:

- **The record separator was NUL bytes that looked like spaces**, so `execFile` rejected every call and all 11 repos returned zero decisions, identically. The separators are now printable sentinels you can see.
- **`` word boundaries were backspace characters (``)**, so the patterns matched nothing. Both came from generating code through string escaping; both were found by inspecting raw bytes rather than reading the source.

And commit bodies are hard-wrapped at ~72 characters while chat prose is not, so line-based segmenting sliced sentences mid-clause into fragments like *"a Go repository returns structure instead of"*. Bodies are unwrapped into paragraphs first; bullet lines are left alone, because there the break *is* the boundary.

### `settled ingest-thread`

The one Teams-shaped thing that needs nobody's permission. Reading Teams properly
means tenant-admin consent, a Microsoft-reviewed request form and per-message
billing (`CONSTRAINTS.md` #3); a paste means none of that, which is the only
reason this can be put in front of a colleague at all.

```
Get-Clipboard | settled ingest-thread --date 2026-09-09 --ask "how many attempts"
settled ingest-thread < thread.txt          # every candidate in the thread
```

```
3 messages from Alice Nguyen, Bao Tran - 2 decision candidates

"how many attempts" - 1 of 2 candidates match

2026-09-09 09:08  ok'd  ok let's cap it at 3 attempts with a 30 second backoff
                    · Bao Tran, in the pasted thread
```

Who said it is the whole value of a chat source, and it is the one thing the
extractor could not carry: `DecisionCandidate` has no speaker field, and
prefixing the name into the evidence broke four rules that anchor on `^` - it
took the probe from four decisions found to one. The command still holds the
parsed thread and `turnIndex` indexes into it, so attribution is resolved at the
point of display and the quote stays verbatim.

**It stores nothing, and that is a constraint rather than an omission.**
Constraint #2 is "pull, not push - never accumulated for a hypothetical future
reader", and a folder of saved threads is precisely the landfill it exists to
prevent. Paste in, answer out, the process exits. **It publishes nothing
either**: chat is denied in `NEVER_PUBLISH_SOURCES`, so `--markdown` is refused
here rather than quietly emitting a document. Those are other people's words,
inside someone else's tenant. Both properties are tested, not trusted.

Long messages in a chat get sentence-level mining that transcripts deliberately
do not, because a long human turn in a transcript is a **paste** and in a chat it
is someone talking - twelve of twelve long human turns sampled from the archive
were code diffs. See the 2026-09-08 rows in `ROADMAP.md`.

Known edges, none of them hidden: term matching is literal, so asking about
"retries" finds nothing when the decision says "attempts"; and a Teams paste
carries a time but no date, so `--date` is needed for timestamps.

### `settled doctor`

The archiver is the only component whose failure is unrecoverable — everything else can be rebuilt from the corpus, but a transcript missed while retention deletes it is gone. On 2026-08-25 that stopped being hypothetical: asked what happened to a product deleted in June, the tool correctly returned nothing, because the transcripts were pruned before archiving existed.

```
settled doctor            # exits 1 if unhealthy, 0 if not
scripts\install-task.cmd   # registers it daily at 09:00, alongside the hourly archive
```

Seven checks, each with a failure mode that has happened or plausibly will:

| check | what it catches |
|---|---|
| archive exists | nothing was ever archived here |
| source reachable | Claude Code moved its directory and the archiver keeps "succeeding" while copying nothing |
| ran recently | the scheduled task is disabled, deleted, or silently not firing |
| last run clean | it fired and failed — worse than not firing, because the log looks busy |
| coverage | transcripts in the source that are not in the archive |
| retention window | the canary: deletion outpacing the schedule |
| cadence | a long outage hidden behind one recent run |

**It is built to be able to say no.** A monitor that always returns green converts an unknown into false reassurance, and this repo has been caught by that shape three times — `npm test` reporting "pass 0", the archiver skipping 184 files, an XML patcher reporting "already correct" after decoding garbage. So nine tests drive every check to red deliberately, and the healthy path is only one of them.

**A failure leaves something behind.** A health check whose only output is a log you never open is worth what you paid for it, so an unhealthy run appends to `%LOCALAPPDATA%\settled\ARCHIVER-UNHEALTHY.txt` — appends, never overwrites, because the history of failures is the signal and one bad night should still be visible a week later. Verified by driving the real scheduled path to failure and back.

**It repairs nothing, deliberately.** A health check that fixes things hides how often the problem occurs, and the frequency is what you actually need to know.

### Publishing the log

The published page's entries are generated, not hand-copied:

```
npm run build
node scripts/export-decision-log.mjs <site>/src/data/decision-log.json [--force]
```

Entries, timestamps and counts come from the tool. Phase names and glosses stay hand-written in the page, because deciding what a day *meant* is not a tool's job.

**Why it is generated at all.** The page was hand-transcribed for two days, and its rejection count drifted out of step with the tool. Noticing that drift is what exposed a real extractor bug — so the hand-copying was not harmless, it was a silent divergence between what was published and what was true.

**Publishing rules live in `src/export.ts`, not in the extractor.** Finding candidates and deciding what a public page shows are different questions with different owners; separate modules mean neither can quietly change the other. Three rules: rejections are counted and never quoted; known false positives are excluded by *text prefix* rather than timestamp so an exclusion survives re-extraction, each carrying a written reason; hours, not minutes.

**It refuses to publish an implausible export.** A generator that writes whatever it is handed can blank a live page in silence — the same shape as a test reporting "pass 0, fail 0" and being read as green. Two floors, both deliberately crude:

- **zero entries** — never legitimate, and it would blank the page
- **a collapse** — more than half the previous entries vanishing means a filter changed or a source broke, not that a day's work was undone

Both refuse, exit non-zero, and leave the previously published data untouched. `--force` exists for when the drop is intended, and says so loudly.

### Scheduling

It is worth nothing if it only runs when remembered. Registered hourly as `settled-archive`:

```
scripts\install-task.cmd          REM register or update the hourly task
schtasks /Run    /TN "settled-archive"     REM run now
schtasks /Query  /TN "settled-archive" /V /FO LIST
schtasks /Delete /TN "settled-archive" /F  REM uninstall
type %LOCALAPPDATA%\settled\archive-last-run.log
```

Re-running the installer is safe — it recreates the task and re-applies settings, so the end state is always correct.

**Why the install script is more than one `schtasks` line:**

- **`archive-hidden.vbs`** — a task running as the logged-on user pops a console window every time it fires. Hourly, forever, that is intolerable. Hiding it otherwise means "run whether logged on or not", which requires storing account credentials in Task Scheduler. The `.vbs` shim needs no password and shows nothing.
- **`patch-task-power.mjs`** — `schtasks /Create` applies Windows' default power policy: *don't start on battery, stop if the machine unplugs*. For a job racing a retention timer that silently loses exactly the sessions you did unplugged. There are no `schtasks` flags for these, so the installer exports the task XML, patches three settings, and reimports: run on battery, survive unplugging, and catch up a missed run rather than waiting a full hour.

**Logging.** `archive-last-run.log` holds only the most recent run and is overwritten each time, so it cannot grow without bound. The durable history is one JSON file per run under `<archive>\_runs\`, which is also the only way to notice the retention window shrinking over time.

# Settled

> Answers one question — **"was this decided, and where?"** — with a citation, extracted from the streams I already have permission to read.

See `PRODUCT.md` for the problem and target user, and **`CONSTRAINTS.md` before touching anything** — its four limits are the product, and each one is the corpse of a specific idea that was killed getting here.

## Status

**Stage:** Idea → MVP

| | |
|---|---|
| **Kill criterion** | One real decision log published publicly **by week 6**. If that does not happen, this is the eleventh folder and it stops. |
| **Sources, in order of permission already held** | local agent transcripts → Jira comments → git history. **Never Teams.** |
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
node dist/cli.js archive --verbose    # list every file
```

### `settled archive`

Copies Claude Code's on-disk material somewhere durable, because **Claude Code prunes old transcripts on a retention timer** — measured at ~14 days on this machine. Whatever isn't copied out is eventually gone, which is why this exists before any extraction feature.

- **Reads only.** It never writes to `~/.claude`, and never deletes anything in the archive.
- **Incremental.** Re-running copies only what is new or has grown. A first run moves ~445 MB; subsequent runs move only live sessions.
- **Atomic per file.** Copies to a temp name then renames, so a crash mid-copy leaves the previous good copy intact.
- **Reports the retention window** every run — the oldest surviving transcript is the canary. If that number shrinks, the archive is the only place the history still exists.

Default destination is `%LOCALAPPDATA%\settled\archive`. Override with `--dest <dir>` or `SETTLED_ARCHIVE_DIR`. Source defaults to `~/.claude`, override with `--source` or `SETTLED_CLAUDE_DIR`.

What it archives: session transcripts, subagent (sidechain) transcripts and their metadata, offloaded `tool-results/`, per-project `memory/*.md`, `sessions-index.json`, plus `history.jsonl`, `CLAUDE.md`, `settings.json`, `plans/`, `agents/`, `commands/`. It skips `file-history/` (~21 MB of edit snapshots, no decision content) unless you pass `--include-file-history`.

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

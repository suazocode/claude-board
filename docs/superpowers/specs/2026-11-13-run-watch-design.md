# Run limits and watches (2026-11-13)

## Problem

A QA run (a delegated child of the Task Orchestrator) waited 30 minutes on a long local build, polling it. The flat
`run_timeout_min` cap killed it, the work was lost (failed runs did not resume), and the root run failed with it.

## Design

1. **Two limits** (`src/runner/runner.js`). `run_idle_min` (default 20) stops a run after that long with no stdout or
   stderr; output anywhere below a run counts for it (a manager waiting on a delegate call is silent). `run_timeout_min`
   (default 240) is the wall-clock ceiling. Errors: `no output for N min (idle limit)`, `ran past the N min ceiling`.
   Tests set `cfg.idleMs` / `cfg.ceilingMs`.
2. **Resume after a limit.** `start()` resumes the latest root run on the ticket+agent+folder that is `done` or failed
   with one of the two limit errors. Children never resume.
3. **Watches.** Every run gets a per-run token and MCP config (once the board is listening). The board MCP server lists
   `wait_for` always and `delegate` only with reports; `--strict-mcp-config` only for agents with reports.
   `wait_for` posts to `POST /api/delegate/watch` (run token). The watch is recorded against the ROOT run of the
   caller's chain (only roots resume); a child is told to finish with `PARKED:`. At most 3 waiting watches per ticket,
   one per description.
   - `src/runner/watch-check.js`: shell-free tokenizer, per-program argument rules, stages spawned directly with pipes
     wired by the board, 30 s timeout, last 4000 chars of output, `childEnv()` + HOME.
   - `src/runner/watch-monitor.js`: `WatchMonitor` ticks every 15 s (not in the first 5 s after start), skips busy
     tickets and checks not yet due, expires past the deadline, passes on exit 0, ends in `error` after 3 checks in a
     row that cannot start; each end comments on the ticket and resumes the root session with a message
     (`runner.start(..., author: 'system')`). A refused resume keeps the end state, comments and notifies.
   - UI: a box per waiting watch in the thread (Check now, Cancel), a "watching" badge on board and home cards.

## Decisions

- A run gets the MCP config only when the board has a base URL (it always has one in the app); without it the tool
  could not reach the board.
- The "do not poll, use wait_for" line goes in first prompts and child prompts, not in resumed prompts (the session
  already has it, and the tool description repeats it).
- **Security review changed the design.** The first version parsed shell-style commands and filtered them by program. An adversarial review confirmed bypasses (sort --compress-program, uniq writing files, git fetch --upload-pack, gh api -iXPOST via combined flags, ps/pgrep exposing the app token, environment and file reads, a timeout that did not kill grandchildren). A blacklist over general programs cannot be made safe, so checks became six fixed types instead.
- Check output is fenced as data in the resume message; a run that starts while a check runs undoes the pass and the next tick resumes.
- Board system comments are left out of a resumed prompt (the resume message already says what happened).
- The "could not start" streak is kept in memory, so a restart forgives it.

## Deferred

- Resuming a parked child session directly instead of its root.
- Watches that ask dbt Cloud about a job run (today: have the job write a flag file).
- Per-agent or per-ticket limits instead of the two global settings.
- A live countdown in the watch box (it updates when the thread reloads).

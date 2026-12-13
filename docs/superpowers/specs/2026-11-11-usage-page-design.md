# Usage page — design

Date: 2026-11-11. Status: approved (Chris asked for "a page for the claude usage, if it is possible" and said to build it tonight without further questions; scope decided from what the Mac already records).

## What

A `Usage` page (`#usage`, in the nav after Agents) that shows how much Claude Chris is using, from two local sources:

1. **Claude Code on this Mac.** Every Claude Code session writes a transcript under `~/.claude/projects/<project>/<session>.jsonl`, and each subagent it starts writes its own at `~/.claude/projects/<project>/<session>/subagents/agent-<id>.jsonl` (about 620 files together, 1.4 GB today, back to 2026-08-12). The scanner reads every `*.jsonl` under `projects/` at any depth. Assistant lines with all-zero usage (Claude Code's `"model":"<synthetic>"` messages, no API call behind them) are skipped. Each `assistant` line carries `message.usage` (`input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens`, plus `cache_creation.ephemeral_1h_input_tokens` / `ephemeral_5m_input_tokens`), `message.model`, `message.id`, `requestId`, `timestamp`, `sessionId` and `cwd`. One API call is written once per content block, so the same `message.id` + `requestId` repeats; the first occurrence counts and the rest are ignored.
2. **Board runs.** The app's own `runs` table (`cost_usd` reported by `claude -p`, `model`, `agent_id`, `ticket_id`, `started_at`, `status`).

The page reports tokens and an **API-equivalent cost** for the transcripts (Chris is on a subscription, so this is what the same traffic would cost at list price, labelled as such), and the `cost_usd` that `claude -p` reports for board runs (a list-price figure too; those runs' calls are also in the transcripts, so the chart draws board spend inside the Claude Code bar rather than on top of it).

## Server

- `src/usage/pricing.js`: a table of list prices per million tokens keyed by model family (`claude-fable-5-2`, `claude-opus-5-5`, …, an id matches its family exactly, or followed by an 8-digit date suffix, or by the `[1m]` context tag; anything else, such as an unknown point release, is unpriced rather than mispriced): `input`, `output`, `cacheRead`, with cache writes at 1.25× input (5 minute) and 2× input (1 hour). `costOf(model, usage)` returns dollars, or `null` for an unknown model (the page shows those tokens as "unpriced").
- `src/usage/scanner.js` (`UsageScanner`, one per server, started like `SlackInbox`): walks `config.claudeHome/projects` recursively, keeps `usage_files (path PRIMARY KEY, size, mtime_ms, offset, scanned_at)` and reads only the bytes appended since the last scan (transcripts are append-only; a file whose size shrank is re-read from 0 after its rows are deleted). A file that disappears keeps its rows and its `usage_files` row: Claude Code prunes old transcripts and the 90d / All views should not lose them. If the `projects` directory cannot be listed, nothing is forgotten; a missing directory is simply no data, any other failure (EACCES) lands in `last_error`. Each file is read synchronously in 1 MB buffers split on the newline byte, so the stored offset is exact in bytes and the insert transaction never spans an `await` (other routes can write while a scan runs); the scan yields to the event loop between files. Lines are only JSON-parsed when they contain `"type":"assistant"`. Each call becomes one row in `claude_calls (key PRIMARY KEY = message.id + ':' + requestId, file, ts, day, model, project (cwd), session_id, input, cache_write_5m, cache_write_1h, cache_read, output, cost REAL NULL)`, inserted with `INSERT OR IGNORE` so duplicates across lines and across scan boundaries fall away. A partial trailing line (still being written) is left for the next scan. `day` is the local date of `timestamp`, and a window of N days is the N local dates ending today (calendar arithmetic, not 24-hour steps). The scan runs on start, every 5 minutes, and on demand; it never runs twice at once; errors land in `last_error` and never throw out of the loop. The first full scan is a background job of a minute or so; the page shows it as "scanning".
- `src/usage/report.js`: pure SQL aggregations for a window of N days (7 / 30 / 90 / all): per day, per model, per project, totals, plus board runs per day, per agent, per ticket (top 10 by spend), totals, failed/stopped counts.
- Routes: `GET /api/usage?days=30` → `{ scan, claude, runs }`; `POST /api/usage/scan` → `{ started: true|false }` (false when one is already running). Schema v7 adds the two tables (no change to existing tables).

## Page

Top: period segmented control (7d / 30d / 90d / All) and a scan status line ("614 files · 38,120 calls · scanned 2 min ago · Rescan"; "scanning…" while running; the error when there is one). Four tiles: API-equivalent cost, tokens in (input + cache write + cache read, with the cache share), tokens out, board run spend. Then a daily bar chart (inline SVG, no library) of API-equivalent cost per day with board spend drawn as a narrow bar inside each day's bar (it is part of that cost, not added to it). Then three tables side by side: by model (calls, in, out, cost), by project (shortened cwd with `~`), board runs by agent and by ticket (link to the ticket). Unpriced tokens get a one-line note naming the model.

## Not in scope

Reading the subscription's own usage limits (the Claude Code `/usage` view) needs the Claude Code OAuth credential from the Keychain; the app does not touch other apps' credentials. Live cost while a run streams. Per-session drill-down.

## Testing

Node: pricing math (each family, cache tiers, unknown → null); scanner on a temp dir with fixture transcripts (dedup within a file, resume from offset after append, re-read after truncation, partial trailing line, ignores non-assistant lines and malformed JSON, local-day bucketing); report sums; API routes (including `started: false` while scanning). Vitest: the page renders tiles, chart bars and tables from a stubbed `/api/usage`, the period control refetches with `days=`, Rescan posts.

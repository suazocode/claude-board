# Claude Board Desktop: design

Date: 2026-11-10
Status: draft, awaiting review

## Goal

Turn the claude-board web app (`http://127.0.0.1:3210`) into a local desktop app that is the
single place for Chris to:

1. Manage all tasks assigned to him, including tasks created from his Jira tickets.
2. Run Claude from each ticket's comments.
3. See his Obsidian vault ("second brain").
4. Tag tasks with tickets, PRs, test results, documentation and similar.
5. Use a sleek, modern UI.
6. Set up scheduled tasks.
7. See a home page of active tasks, each with an update and next steps.
8. Set up and see his agents as an organisation chart (CEO, Architect, Engineer, Tester ...),
   where each agent has a persona, a skill set and a default model, and agents delegate to
   the agents that report to them.

## Decisions already made

| Topic | Decision |
|---|---|
| App shell | Electron. Keeps the existing Node + `node:sqlite` backend. |
| Front end | Rebuilt in React + Vite + Tailwind. Existing plain-JS front end is replaced. |
| Claude runs | Headless `claude -p`, one session per ticket (resumed on every later comment). |
| Jira | Poll tickets assigned to Chris. New keys land in a From Jira lane; Accept places them. Built in slice 6. |
| Obsidian | Browse, search, attach notes to tickets, and write a markdown note per ticket into the vault. Files are the source of truth. No Obsidian plugin. |
| Schedules | Recurring Claude runs, firing while the app is open (menu bar icon, launch at login). No launchd jobs. |
| Home page | Update and next steps come from the end of each Claude run, with manual override. |
| Org chart | Reporting lines drive delegation. App-managed, multi-level: each delegated task is a separate Claude session with its own thread. |

## Architecture

Electron's main process starts the existing Node server in-process. The server listens on
`127.0.0.1` only, on a random port, with a per-launch token that the renderer must send. The
React window calls it with normal requests and receives Claude output over server-sent events.
The server still runs standalone (`npm start`) so the API and tests work without Electron.

| Piece | Job | Depends on |
|---|---|---|
| `electron/` | Window, menu bar icon, launch at login, start/stop server | `server/` |
| `server/tickets` (exists) | Tasks, status, events | SQLite |
| `server/agents` (replaces personas) | Agent templates and reporting lines | SQLite, skills catalogue |
| `server/runner` (new) | Start and resume `claude -p`, stream output, save as comments | agents, tickets, claude binary |
| `server/delegation` (new) | Local MCP server exposing `delegate(agent, task)`; creates child runs | runner, agents |
| `server/recap` (new) | Extract update and next steps from a finished run | runner |
| `server/jira` (new) | Poll assigned tickets into the Inbox; promote to task | Atlassian API token (Keychain) |
| `server/links` (new) | Typed tags on a task | tickets |
| `server/vault` (new) | Read, search, write markdown in the vault | filesystem |
| `server/scheduler` (new) | Cron-style schedules that start runs | runner |
| `web/` (rebuilt) | Home, Board, Inbox, Agents (org chart), Vault, Schedules, Settings; ticket drawer (Thread, Links, Notes); command palette | server API |

Kept from the current app: tickets, board, markdown import, Slack watcher sync (read-only),
skills catalogue scan. Dropped unless Chris asks to keep it: the Paperclip import.

## Data model changes

New tables:

- `agents`: id, name, role, emoji, persona (system prompt), skills (JSON list), default_model
  (nullable = inherit), reports_to (nullable FK to agents), allowed_tools, max_budget_usd,
  area, active. Replaces `personas`; existing rows are migrated, `tickets.persona_id` becomes
  `tickets.agent_id`.
- `comments`: id, ticket_id, author (`you` | `claude` | `jira` | `system`), agent_id, run_id,
  body, created_at.
- `runs`: id, ticket_id, agent_id, parent_run_id (nullable), session_id, model, status
  (`queued` | `running` | `done` | `failed` | `stopped`), prompt, result, cost_usd,
  started_at, ended_at.
- `links`: id, ticket_id, kind (`jira` | `pr` | `test` | `doc` | `note` | `file` | `url`), ref,
  label, state (nullable, for example PR open/merged), created_at.
- `jira_inbox`: key, summary, status, url, payload (JSON), seen_at, promoted_ticket_id.
- `schedules`: id, name, cron, prompt, agent_id, repo, target (`new_ticket` | `ticket_id`),
  enabled, last_run_at, next_run_at.

Changed tables: `tickets` gets `update_text`, `next_steps`, `update_source` (`claude` | `you`),
`update_at`, `jira_key` is kept, `model_override` and `budget_usd`.

## Claude runs

1. Chris comments on a ticket and picks an agent (default: the ticket's agent).
2. The runner starts `claude -p --output-format stream-json` in the ticket's repo or worktree
   with the agent's persona (`--append-system-prompt`), model (`--model`), allowed tools and
   a budget (`--max-budget-usd`).
3. The first run gets `--session-id <uuid>`; later runs use `--resume <uuid>`. The session id
   is stored on the run, so each ticket keeps its own conversation.
4. Output streams to the UI over server-sent events and is saved as a `claude` comment when
   the run ends.
5. Each run's prompt asks Claude to end with a short block: `UPDATE:` and `NEXT STEPS:`. The
   recap module parses it into the ticket. If the block is missing, the last paragraph is
   used and the ticket is flagged "recap not structured".

The `claude` binary is inside the Claude desktop app and not on PATH. Settings has a "Claude
binary" path, auto-detected from `~/Library/Application Support/Claude/claude-code/*/`,
newest version first.

## Delegation

- Each run gets one extra tool, `delegate(agent, task)`, through a local MCP server passed with
  `--mcp-config` and `--strict-mcp-config` plus the run's normal tools. The tool accepts only
  the caller's direct reports.
- A call creates a child run: its own session, persona, skills and model, `parent_run_id` set.
  The child's final answer is returned to the caller as the tool result.
- A child can delegate to its own reports in the same way.
- The thread view shows the chain as nested, collapsible threads labelled with agent and model.

Limits, per ticket, with defaults that Chris can change:

- Maximum depth: 3 levels.
- Maximum children one agent can start in one run: 5.
- Chain budget cap: tracked by summing `cost_usd`; new delegations are refused once it is
  reached. Each run also gets its own `--max-budget-usd`.
- A Stop button that kills every running process in the chain and marks the runs `stopped`.

## Org chart

- A page at `#agents` shows the tree top-down. Each card shows name, role, model and skill count,
  plus a badge when the agent is running.
- Drag a card onto another to change who it reports to. Cycles are rejected.
- Click a card to edit persona, skills (ticked from the catalogue), default model, tools,
  budget.
- Seed tree, editable: CEO → Architect, Engineer, Tester, Reviewer.
- Model choice per ticket overrides the agent's default.

## Jira

Built in slice 6 (plan: `docs/superpowers/plans/2026-11-11-slice6-jira-sync.md`). It differs from the first sketch: a lane, not an Inbox page.

- Settings holds the Atlassian site (`jira_base_url`), email (`jira_email`) and poll interval (`jira_poll_min`, default 5). The API token is stored in the macOS Keychain (account `jira_token`), never in SQLite or the repo. It is an Atlassian API token used with Basic auth, so there are no scopes. Requests go only to the origin of `jira_base_url`.
- Jira endpoints used (all GET, read-only): `/rest/api/3/myself` to confirm the token, `/rest/api/3/search/jql` with `assignee = currentUser() AND statusCategory != Done` (paged by `nextPageToken`), `key in (...)` in chunks of 50 for keys that dropped out, and `/rest/api/3/issue/{key}/comment?orderBy=-created&maxResults=1` for the latest comment, only for issues whose `updated` changed. A Sync now button in Settings and `POST /api/jira/sync` run the same poll.
- A key the board has not seen creates a `source = 'jira'` ticket with `jira_inbox = 1` and shows in the From Jira lane above the columns. Accept, Accept all, or dragging it into a column places it; placing does not lock it. A macOS notification ("New from Jira") fires when a sync adds tickets.
- Placed tickets follow Jira's status and priority unless `status_locked` is set. A hand move of a Jira ticket sets the lock (the same rule as the Slack watcher).
- A ticket that drops out of the query is looked up by key. Done moves it to Done (a locked ticket stays), reassigned keeps it where it is with an "assigned to <name>" chip, and an unknown key shows `not found`.
- Title is never refreshed, the body is filled only while empty, tags are merged and never removed. A ticket from another source that carries the same `jira_key` gets its `jira_*` columns refreshed only.
- The latest Jira comment shows on the card's Jira chip tooltip and in the drawer's Jira section.
- Jira is read-only. No writes back to Jira.

## Links (tags)

A ticket has typed links: Jira ticket, PR, test result, documentation, Obsidian note, file, URL.
PR links show open/merged state, read with the `gh` CLI. Test results are a link plus a pass/fail
label that Chris or a run can set. Links are searchable and filterable on the board.

## Obsidian

- Vault path comes from Obsidian's own config
  (`~/Library/Application Support/obsidian/obsidian.json`), currently
  `~/Developer/obsidian/Chris_Accelerant`, and can be changed in Settings.
- The Vault page lists, searches and renders notes, resolves `[[wikilinks]]`, and shows
  backlinks. Attaching a note to a ticket creates a `note` link.
- Each ticket gets a note at `Board/<KEY or id> <title>.md` with front matter (status, links)
  and sections for update, next steps and run recaps. The app owns that file's front matter and
  the sections it wrote; text Chris adds outside those sections is never overwritten.
- Parsing `- [ ]` items from daily notes into tickets is out of scope for this version.

## Schedules

- A schedule has a cron expression, a prompt, an agent and a target: open a new ticket each
  time, or add a comment to a chosen ticket.
- The scheduler runs inside the server while the app is open. The Electron menu bar icon keeps
  the app alive after the window is closed, and the app can launch at login.
- On startup, a missed run within the last 24 hours is reported as "missed" with a Run now
  button. Missed runs are not run automatically.

## Home page

Active tasks (In progress and Waiting on Chris) as cards, each with: title, agent, update,
next steps, linked Jira/PR chips, and a Run or Reply button. Cards show whether the text came
from Claude or from Chris, and its age. Chris can edit either field, which sets the source to
`you` until the next run replaces it. A top strip shows runs in progress and the next scheduled
run.

Refined on 2026-11-11 in `2026-11-11-home-page-design.md`: two-column dashboard, compact cards,
today = due/overdue plus active, a live Slack inbox (DMs and mentions without a reply), status
counts and what moved in 24 h. Recap parsing is specified there too.

## UI

Dark and light themes, one accent colour, command palette (Cmd+K) for jumping to a ticket and
for running actions, keyboard shortcuts on the board, smooth drawers, rendered markdown, and
streaming text in the thread. Layout works at laptop widths; no mobile layout.

## Security and privacy

- The server binds to `127.0.0.1` and requires the launch token. No CORS.
- Secrets (Atlassian token) live in the Keychain only.
- `claude` runs with each agent's allowed tools; permission mode defaults to the safest mode
  that still lets headless runs proceed, and is set per agent.
- Briefs, comments and notes stay on the machine. Nothing is sent anywhere except through
  `claude` itself and the Jira API calls.

## Testing

- Server modules are tested with `node:test` against a temp database, as now.
- The runner and delegation are tested with a fake `claude` executable that prints canned
  stream-json, so limits, depth, Stop and recap parsing are tested without spending money.
- Jira is tested against recorded API responses.
- The vault module is tested against a temp directory.
- Front end: component tests for the org chart drag-and-drop and the thread; one end-to-end
  Electron smoke test (launch, create ticket, run with the fake `claude`).
- One manual check with the real `claude` binary and a tiny budget before calling the runner
  done.

## Build order

Each slice leaves a working app.

1. Electron shell and the React UI on the existing board.
2. Agent templates and the org chart (no delegation yet).
3. Claude runs from comments, single agent, with streaming.
4. Delegation: `delegate` tool, child threads, limits, Stop.
5. Home page and recaps.
6. Jira sync and the From Jira lane (built; merge pending).
7. Typed links.
8. Obsidian panel and write-back.
9. Schedules and the menu bar icon.
10. PR auto-review (requested 2026-11-11, see below).
11. Slack auto-reply from the second brain (requested 2026-11-11, see below).

Each slice gets its own implementation plan. Slices 1 and 2 are merged; slice 6 is built and waiting to merge.

## Requested additions (2026-11-11)

Both need the runner (slice 3) and the scheduler (slice 9) underneath them, so they come after
those. They are recorded here so the slice 3 design leaves room for them: the runner must be
callable without a ticket comment, and runs must be able to post their result somewhere other
than the ticket thread.

### PR auto-review

Any analytics-engineering pull request that nobody has picked up within an hour of being ready
for review is reviewed by the app. The app runs the `aedp-peer-review` skill through a headless
Claude run and posts the result, clearly labelled as an initial automated review and not a
sign-off. It then creates a high-priority task on the board for Chris to do the final review and
alerts him.

Decided 2026-11-11: non-draft PRs in the accelins `data-domain-*` and `exposure-*` repos
(list editable in Settings), Chris's own included, with no assigned reviewer, no review and no
comment within 60 minutes of becoming ready. The result is posted as one GitHub review comment
on the PR headed "Initial automated review — not a sign-off", and stored on the board task.
Chris is alerted by a macOS notification that opens the task.

### Slack auto-reply from the second brain

The app watches chosen Slack channels. For each new message it checks whether the answer is
already known in the second brain (the Obsidian vault and the memory folder). When the answer
is factual and the app is fully confident, it replies on Chris's behalf; otherwise it does
nothing (or drafts a reply for Chris to approve). Every automatic reply is recorded on the
board with the source it relied on.

Decided 2026-11-11: draft-only first. The first version creates a board task holding the
drafted reply and the vault note it relied on; Chris posts it with one click. A per-channel
switch later allows direct posting, marked as automated. "Confident" means a direct, cited match
to a vault note or memory file; anything inferred is never auto-sent. Channels are chosen in
Settings. Alerts for drafts awaiting approval use the same macOS notification as PR reviews.

### Run button on ticket cards (slice 3)

Each card and the ticket drawer get a Run button: the ticket's agent (or the CEO when none is
set) receives the ticket title, body and next steps as the prompt and implements it, streaming
into the thread. This is the same runner slice 3 builds for comments; the button is the
no-typing entry point. Running tickets show a badge on the card.

### Board populated from Jira (done by hand 2026-11-11, automated in slice 6)

Slice 6 now keeps this up to date on its own; the From Jira lane holds only keys the board has never seen, and the 35 tickets imported by hand never enter it.

The board was cleared and repopulated with Chris's 40 open Jira tickets (`source = 'jira'`,
`source_ref = <key>`). Status mapping used: To Do → Backlog; In Progress, Up Next, Discovery →
In progress; In Review → Waiting on Chris. Priority: Highest/High → P1, Medium → P2, Low/Lowest →
P3. Tags: issue type, parent key, labels. Slice 6 must keep this mapping and treat `source_ref`
as the upsert key so re-syncs update rather than duplicate. Only tickets whose Jira assignee is
Chris are synced; an unassigned ticket waits in Jira until it is assigned to him. Epics get their
own horizontal swimlane at the top of the board (slice 3), separate from the four status columns. The Slack watcher's done threads
will reappear in Done on the next sync until that source is retired in slice 3.

## Out of scope for this version

- Writing back to Jira (comments, transitions).
- Two-way sync of `- [ ]` tasks in daily notes.
- Schedules that run when the app is closed.
- Mobile or tablet layouts.
- Windows or Linux packaging.
- The Slack dispatch route and Paperclip import.

## Open items to settle during planning

- Default budget and depth numbers (above are starting values).
- Whether to retire the Slack watcher ticket source once runs happen inside the app. It stays
  as a read-only source until then.
- Exact permission mode per seed agent.

# Claude Board

A local web app for raising and tracking the jobs Chris hands to Claude. Home and work
sit on one board. Named agents (role, system prompt, allowed skills, default repo, model) can be
assigned to tickets. The Slack task watcher's `state.json` is read as a ticket source, so
every Slack thread the watcher handles shows up here without being typed twice.

Tickets can be run: the ticket's agent works in a headless Claude session and reports back in
the ticket's thread. The home page (`#home`, the landing page) shows runs in progress, today's tasks with the update and next steps from their last run, messages waiting for a reply (Slack, Teams, Gmail), status counts and what moved in the last 24 hours.

## Run it

Desktop app (Electron):

```bash
cd ~/Developer/claude-board
npm install
node node_modules/electron/install.js   # one-off: npm 11 does not run Electron's binary download for you
npm run electron        # builds the React front end, then opens the window
npm run electron:dev   # rebuilds web/dist on change; press Cmd+R in the window to reload
npm run dist            # builds release/mac-arm64/Claude Board.app; drag it to /Applications
```

### On Windows

It runs from source: the same `npm install`, `node node_modules/electron/install.js` and `npm run electron` (or `npm start` for the browser version) work in PowerShell. The board finds `claude.exe` from the native installer, npm, PATH or the Claude desktop app, and `git` and `gh` from their usual folders or PATH. Slack, Jira and monday.com tokens are saved in `%LOCALAPPDATA%\Claude Board\secrets`, encrypted by Windows for your account (DPAPI), where this README says Keychain. Not there yet: links to Windows file paths, a packaged app (`npm run dist` is macOS only), and most of the test suite (`node --test test/windows.test.js test/secrets-windows.test.js` is the part that covers Windows).

### Installing it and sharing it

`npm run dist` builds `release/mac-arm64/Claude Board.app`, ad-hoc signed (no Apple developer account) with a requirement that names the app rather than one build (`build/after-sign.cjs`), so the privacy approvals macOS asks for survive a rebuild, using the Electron already in `node_modules`, so it needs no download. Copy it to `/Applications` (`ditto "release/mac-arm64/Claude Board.app" "/Applications/Claude Board.app"`), open it, and use Keep in Dock on its icon. The icon is drawn by `node build/make-icon.mjs`.

The installed app can make a copy of itself for a colleague: **Settings > Share this app > Create a copy for a colleague** zips the app into Downloads and shows it in Finder. The copy holds only the app. On a colleague's first start it seeds the starter team and one welcome ticket (the `CLAUDE_BOARD_STARTER` switch Electron sets for an installed app), finds the Claude desktop app's bundled `claude` by itself, and keeps its own data under their `~/Library/Application Support/Claude Board/`. Because the app is not notarised, macOS blocks the first open; the colleague runs `xattr -dr com.apple.quarantine "/Applications/Claude Board.app"` once (the Settings panel shows this). Notarising needs an Apple Developer ID. The zip is for Apple-silicon Macs; an Intel Mac needs its own `npm run dist`.

The desktop app keeps its database, `workspaces/` and `logs/server.log` in
`~/Library/Application Support/Claude Board/`. To carry over a database from the standalone
server, copy `data/board.db` there before the first launch. Only one instance runs at a time;
launching again focuses the open window.

Browser development (hot reload):

```bash
npm run dev             # server on http://127.0.0.1:3210 (no token) + Vite on http://localhost:5173
```

Standalone server only (API on 3210, plus the built front end if `web/dist` exists):

```bash
npm start
npm run web:build       # rebuild web/dist; restart the server to pick up a new build
```

In Electron the server listens on a random 127.0.0.1 port and every `/api` request must carry a
per-launch token (`Authorization: Bearer ...`). `npm start` without `CLAUDE_BOARD_TOKEN` is open
on localhost, which is what `npm run dev` and the tests rely on; cross-site browser requests are
refused by an Origin check either way.

Tests:

```bash
npm test                # node:test (server + Electron URL policy) + vitest (web)
```

First start seeds the database (`board.db` wherever the server was pointed):

- the starter org chart: Task Orchestrator → Architect, Engineer, QA, Reviewer
- 8 top-level agents carried over from slice 1 (work: Analytics Engineer, PR Reviewer, Exposure SME,
  Sprint Admin, EMCP App Dev; home: Shelfline Builder, Home Admin; both: Second Brain Librarian)
- every Paperclip agent found under `~/.paperclip/instances/default/companies/*/agents/*/instructions/AGENTS.md`,
  imported as an inactive agent you can switch on
- a skills catalogue scanned from `~/.claude/skills`, `~/.claude/commands` and the plugin cache
- one ticket per thread in `~/Developer/.claude/slack-watcher/state.json`
- 3 example home tickets

Other commands:

```bash
npm run sync                              # re-read state.json by hand
npm run import-md -- ~/notes/2026-11-09.md home   # import a markdown note as tickets
PORT=3300 CLAUDE_BOARD_DB=/tmp/x.db npm start     # env overrides; see src/config.js
```

To wipe and reseed: quit the app or stop the server, delete `board.db*`, start again. Opening an older database migrates it in place and first leaves a copy next to it as `board.db.pre-v<N>.bak` (N = the schema version being applied). `board.db.pre-v5.bak` is written on the first launch after the home page slice, `board.db.pre-v6.bak` on the first launch after the Jira sync slice.

## What it does

**Board** (`#board`): four columns, Backlog / In progress / Waiting on Chris / Done. Filter All /
Work / Home, by agent, or search. Drag a card to change status. Click a card to edit it: title,
body, area, status, priority, agent, repo, model (override the agent's default), Jira key, tags, due date, update and next steps, and a status lock.
History of every status move, assignment, recap and sync is kept per ticket.

**Archive.** A Done ticket has an Archive button on its card and in the drawer, and the Done column has Archive all, which archives the cards shown under the current filters after a count to confirm. Archiving only sets `archived_at` (schema v11): the ticket keeps its runs, comments, links, events and cost, and leaves the board and the Home Done count. A ticket with a live run or a waiting watch is refused (Archive all skips it and says how many). Show archived (remembered) puts archived tickets back into Done, dimmed, with Unarchive; the drawer has the same button, and the Home "moved" list shows both events. Moving a ticket out of Done by drag, edit, or a watcher or Jira move clears the flag, so an open ticket is never hidden. Syncs and the markdown importer still find archived tickets by key or source reference, so none come back as duplicates. Design: [docs/superpowers/specs/2026-11-25-archive-done-tickets-design.md](docs/superpowers/specs/2026-11-25-archive-done-tickets-design.md).

Each ticket has a Thread tab: write a message and press Run, and the ticket's agent (or the Task Orchestrator) runs it in a headless Claude session in the ticket's repo, with the agent's persona, model, allowed tools and budget; output streams into the thread and the result is saved as a comment. Press Command+Enter (or Control+Enter) in the message box to send it, the same as Run; it does nothing on an empty box or while a run is going. Add comment saves a note without running anything. A later message resumes the same session. ▶ Run on a card does the same with no message, and a running badge shows on cards with a live run. A card turns amber when the agent has finished and the next move is yours: its latest run ended and you have not replied since, or a Fable request or subtask proposal is waiting for your decision. A card turns red when its latest run failed. Replying, starting another run or moving the ticket to Done clears either tint; a run you stopped yourself gets none. Stop ends a run. A macOS notification fires when a run ends; clicking it opens the ticket. Epics sit in their own lane above the columns.

**Delegation.** An agent whose org-chart reports are active gets one extra tool in its run, `delegate(agent, task)`, served by a small MCP server the board ships (`src/runner/mcp-server.js`) and attached per run with `--mcp-config`. Calling it starts a child run for that report on the same ticket and folder, with the report's own persona, model, tools and budget; the child's reply comes back as the tool result, and a child can delegate to its own reports. The thread shows the chain nested under the run that asked. Settings cap the depth (`delegate_max_depth`, default 3 levels including the root), children per run (`delegate_max_children`, default 5; 0 turns delegation off) and the chain's total spend (`delegate_chain_budget_usd`, default $10; each child's cap is the smaller of its own and what the chain has left). Stop on the root run stops every run below it; a parent that ends takes its children with it. A delegating run keeps your user-level connectors (Slack, Microsoft 365, Atlassian) next to the board's tools, like every other run; see Messages. Ticket model and budget overrides apply to the root run only.

**Home** (`#home`). Today's tasks are tickets due today or overdue plus everything In progress or Waiting on Chris (epics excluded), ordered overdue, due today, waiting, in progress, then priority, then last updated. Ticket text (body, update, next steps, thread comments including delegated replies, and the synced Jira comment) is markdown and is shown rendered; one-line previews and tooltips show it as plain text, and the live run box stays raw until the run ends. In the drawer, click a field or its Edit link to get the textarea; Escape or Done returns to the rendered view. Each card leads with next steps and folds the last update under it; both come from the `UPDATE:` / `NEXT STEPS:` block every root run is asked to end with (`src/runner/recap.js`). The parser takes the last such block in the reply. A run without the headings puts its last paragraph into the update, leaves next steps alone, and the card says "recap not structured". Editing either field in the drawer marks it as yours until the next run replaces it; the next run's prompt carries your edit. Run on a card starts the agent with an empty message. Jira keys on cards and in the drawer link to the issue (`jira_base_url` setting; blank turns the links off).

**Integrations.** Settings > Integrations lists the tools the board can read, connected ones first, each with how it stands (`src/integrations.js`, `GET /api/integrations`) and its own Connect, options and Disconnect; these save by themselves, without the page's Save button. The tools are Slack, Microsoft Teams and Gmail for messages waiting for you, Jira and monday.com for work (`use_slack`, `use_teams`, `use_gmail`, `use_jira`, `use_monday`; Slack and Jira start on, the others off). Any mix works, both trackers at once included. **Turn off** stops a tool's checks, hides its section on Home, and keeps its token and the tickets it brought in; **Disconnect** also removes the token saved here (a connection made in Claude stays there). It does not change which connectors an agent has in a run (see Messages).

**Gmail.** The board reads Gmail itself, with no model call, so a check uses no tokens (`src/gmail/`). It signs in to `imap.gmail.com` over TLS with your address and a Google [app password](https://support.google.com/accounts/answer/185833), which needs 2-Step Verification and is often not offered on work or school accounts. Every `gmail_poll_min` minutes (default 5, 1 to 60) it lists inbox conversations of the last `comms_days` days (default 7) where a person wrote last and you have not written after them. Fixed rules leave out mailing lists, newsletters (anything with a `List-Id` or `List-Unsubscribe` header), automatic mail, no-reply senders and the Promotions, Social, Updates and Forums tabs; a colleague's mail to a mailing list is left out with them. The rules cannot tell a question from a thank-you: press Done on those. The client sends only sign-in, list, search and fetch commands, opens the mailbox read-only and does not mark mail as read. An app password itself gives full access to the mailbox, so it is stored like the other tokens (account `gmail_password`), checked before it is stored, and sent nowhere else; Disconnect removes it with the listed mail. After a refused sign-in the timer waits an hour. All Mail has to be visible to IMAP (Gmail > Settings > Labels). Setting **Who checks Gmail** (`gmail_source`) to Claude uses Claude's Gmail connection instead, which judges what needs an answer and costs a model call per check.

**Teams, and Gmail through Claude.** These use Claude's own connections (Claude Settings > Connectors: Microsoft 365 for Teams, which needs a work or school account and an administrator's consent, and Gmail), in the same way as *Slack without a token* below: `claude -p` with the small model, only that connector's read tools, every write tool denied by name, and a schema-checked answer (`src/comms/`). Teams lists mentions of you in channels; chats are left out, as Slack's direct messages are. Every check is a model call, so the timer runs only between 06:00 and 20:00, every `comms_poll_min` minutes (default 120, 15 to 720), looking back `comms_days` days; Refresh on the Home page checks at once.

For both tools the sender, the subject or channel and the first 600 characters are kept in `comms_inbox`. Done hides a message; one that is no longer listed counts as answered.

**Slack inbox.** With a Slack user token saved in Settings, the server polls every `slack_poll_min` minutes (default 2) for @mentions of you in channels from the last `slack_mention_days` days (default 7) with no reply from you in that thread. Direct messages and group direct messages are left out entirely, including a mention that lands in one, and any old direct-message rows are removed on the next poll. Bot and app messages are skipped. Rows are cached in `slack_inbox` so the page loads at once. Done hides one; a reply in Slack clears it on the next poll; anything older than the window is dropped. A reply posted in the channel rather than in the mention's thread does not clear the mention (press Done). The token lives in the macOS Keychain (service "Claude Board", written over stdin to `security -i` and read back to verify). It is never written to the database or returned by the API, and is only sent to `https://slack.com/api/`. The app remembers which Slack user the inbox belongs to (`slack_owner_id`, set by the app), so a rotated token for the same person keeps your dismissals, while a different person's token starts a fresh inbox. Token scopes: `search:read`, `channels:history`, `groups:history`, `users:read`. If the Keychain cannot be read, the page shows the Slack section as not configured, with the error.

**Slack without a token.** Creating the token above needs a Slack app, which many workspaces do not allow. Setting **Where Slack comes from** (Settings > Integrations > Slack) to *Claude's Slack connection*, or leaving it on *Automatic* with no token set, makes the board ask Claude instead: it starts `claude -p` with the small model, read-only Slack tools from the claude.ai connector (Claude Settings > Connectors), no built-in tools and every Slack write tool denied, and asks for the mentions of you in channels that are waiting for a reply (never direct messages or group direct messages) as schema-checked JSON (`src/slack/claude-source.js`). The rows go into the same `slack_inbox` table. A check is a model call (measured on one week of messages: about 2.5 minutes and $0.43), so the timer runs only between 06:00 and 20:00 local time, every `slack_claude_poll_min` minutes (default 120, 15 to 720), and the Home page Refresh button runs one at once. `SlackHub` (`src/slack/hub.js`) picks the source; with a token set, *Automatic* keeps using the token. To stop Slack altogether, press Disconnect there. An `off` stored in this setting by an older version is read as *Automatic*.

**Jira.** With the site, your email and an API token set in Settings, the server polls every `jira_poll_min` minutes (default 5) for open issues assigned to you (`assignee = currentUser() AND statusCategory != Done`) and for any key already on the board that stopped coming back. A key the board has never seen lands in the **From Jira** lane above the columns, with its mapped status shown on the card; Accept (or Accept all) or dragging it onto its mapped column places it without a lock; dragging it onto any other column places it and locks the status, so the next sync does not move it back. After that the ticket's status follows Jira (To Do -> Backlog; In Progress, Up Next, Discovery -> In progress; In Review, Review Complete -> Waiting on Chris; Done -> Done; anything else by Jira's status category) unless it is locked, and a hand move of a Jira ticket sets the lock (untick "Lock status" in the drawer to hand it back). Priority follows Jira under the same lock. A ticket on Done stays there: Jira closing it changes nothing, and Jira reopening it leaves the board's Done alone (only the `jira_*` columns refresh). Deleting a Jira ticket from the board records its key in `jira_dismissed`, and later syncs skip that key (counted as `dismissed` in the sync result) until it is un-dismissed with `DELETE /api/jira/dismissed/:key`, after which the next sync imports it into the lane again; `GET /api/jira/dismissed` lists them. A ticket that drops out of the query is looked up by key: closed moves it to Done (with a history event; a locked ticket stays put), reassigned leaves it where it is and puts a "assigned to <name>" chip on the card, and a key Jira no longer returns shows `not found`. Jira is read-only except for one thing: creating a sub-task when you approve a subtask proposal with its Jira tick on (see Subtasks). A sync refreshes the `jira_*` columns, tags (added, never removed, and a tag already there in another case is not added again), an empty body, and status and priority where the lock allows; it never touches the title, area, agent, repo, update, next steps or due date. A ticket from another source that carries the same `jira_key` gets only its `jira_*` columns refreshed. The latest Jira comment is fetched when an issue's `updated` time moves and shows on the card's Jira chip tooltip and in the drawer's Jira section. When a sync adds tickets to the lane, one macOS notification ("New from Jira", with the first summary as the body) opens that ticket. The token is stored in the macOS Keychain (account `jira_token`, written over stdin to `security -i`, read back to verify), never in the database or the API output, and requests go only to the origin of `jira_base_url`. It is an API token, so there are no scopes to grant. Saving the token does not start a poll: press Sync now, or the next poll runs within `jira_poll_min` minutes. Changing the site or email makes the next poll check who the token belongs to again.

**monday.com.** With a personal API token (monday.com: your picture > Developers > API token) and at least one board picked in Settings, the server asks every `monday_poll_min` minutes (default 15, 1 to 60) for items on those boards that are assigned to you in any people column. New ones that are not done arrive in the **From monday.com** lane, and Accept, Reject, dragging, locking, Done and deleting work as they do for Jira (`monday_dismissed` holds what was rejected or deleted; `GET` and `DELETE /api/monday/dismissed/:id` list and undo). The status is the column called Status (else the first status column that is not a priority). The board's own done mark means Done; otherwise the words decide: review or approval -> In review; working, progress, doing, started, active, stuck or blocked -> In progress; anything else -> Backlog. A Priority column sets the priority. A new ticket's body holds the board, group, link and any long text columns, and the latest update shows in the drawer. An item that leaves your list is looked up by id: reassigned, archived, deleted or not found is shown on the card and the ticket stays. monday.com is only ever read (`src/monday/client.js` refuses anything but a query), the token is stored like the Jira one (account `monday_token`), and requests go only to `https://api.monday.com/v2` with API version 2026-10. monday.com limits calls per day (200 on a free plan); a quiet check is one call for up to 200 items a board. Not covered: subitems, the newer multi-level boards in the board list, tracking an item that is not yours, and creating subitems from a subtask proposal.

**Settings** (`#settings`): the integrations (see Integrations), the claude binary (Detect finds the desktop app's copy), default model, git root (`~/Developer/git` by default), per-run budget (`run_budget_usd`, default $2), run limits (`run_idle_min`, default 20 minutes with no output; `run_timeout_min`, the hard ceiling, default 240 minutes; see Long waits), and the Slack watcher switch (off by default now that the board is Jira-driven; changing it needs an app restart), the Slack inbox (`slack_poll_min`, default 2 minutes; `slack_mention_days`, default 7), the Jira site (`jira_base_url`, default `https://accelins.atlassian.net`; blank turns the links and the sync off), the Jira email (`jira_email`) and poll interval (`jira_poll_min`, default 5, 1-60), the PR refresh interval (`links_pr_poll_min`, default 10, 0 = off, see Links), and the Slack and Jira tokens, which go in through their own sections and into the Keychain, not the settings table. `slack_owner_id` is managed by the app; do not set it by hand.

**Agents** (`#agents`): an org chart. Each agent is a template: name, role, area, emoji, default
repo, persona (system prompt), allowed skills, allowed tools, a per-run budget, a default model
(Opus / Sonnet / Haiku, or inherit from the agent it reports to) and a reporting line. Drag a card
onto another to change who it reports to; drop it on "Top level" to clear the line. Reporting
lines cannot loop. Inactive agents are hidden from the chart unless "Show inactive" is ticked;
keyboard users change the reporting line from the drawer's "Reports to" select. A starter tree
(Task Orchestrator → Architect, Engineer, QA, Reviewer) is seeded on first start; the eight slice-1
personas are top-level agents you can re-parent or retire. Paperclip agents found on disk are
imported as inactive agents at first seed; `POST /api/sync/paperclip` re-imports them (no button
in the UI). "Rescan skills" refreshes the catalogue. Reporting lines drive delegation from slice 4;
today they only set the inherited model.

### Personas

The five starter personas follow one template of five headings: **Mission**, **How you work**, **Hard rules**, **Done means** and **Hand-off**. In the agent editor, **Insert template** adds the headings (or only the ones a filled persona lacks), a counter shows the length against the 20,000-character limit, and a quiet "Missing:" line lists absent headings; none of it blocks Save. A new agent starts with the template, and a persona left as the untouched template is saved blank. The text lives in `src/team/starter.team.json`; boards that already seeded get it through **Restore starter team**, per agent. The design is in [docs/superpowers/specs/2026-11-20-agent-personas-design.md](docs/superpowers/specs/2026-11-20-agent-personas-design.md).

### Team files

The Agents page can hand a team to a colleague and take one back. **Export team…** opens a list of agents (active ones ticked) and writes one `claude-board-team-YYYY-MM-DD.json` to Downloads (a number is added if the name exists), shown in Finder. **Import team…** reads such a file. **Restore starter team** runs the same import over the starter team built into the app (`src/team/starter.team.json`), which is also what a fresh board seeds.

- **What the file holds:** per agent, the name, role, emoji, area, persona text, skills, default model, reporting line (by the manager's name), directs-only and active flags, and permissions (mode, allowed tools, spend cap).
- **What it never holds:** ids, default repo folders, tickets, run history, comments, settings, tokens. The persona is the only free text, so read it before sending: it may mention company names or rules you do not want to share.
- **The preview:** nothing changes until you press Import. Each agent is labelled *New*, *Same as yours* or *Different from yours* (with the fields that differ and the two personas side by side on request). Skills the importer does not have are listed as not installed here but still imported, since skills are matched by name at run time.
- **The three choices:** a new agent is *Add* (default) or *Skip*. A different agent is *Skip* (default), *Replace yours* (updated in place: it keeps its id, tickets, default repo and active flag) or *Keep both* (the imported one is added as `Name (2)`). Reporting lines are resolved by name after the choices; a line that would loop is not applied and a note says so.
- **Permissions:** shown per agent with a warning when looser than your defaults. They are imported only if you tick *Also import permissions*; otherwise new agents get the defaults and replaced agents keep their own. `bypassPermissions` is never accepted, and allowed-tool patterns must pass the same check the runner uses.
- **Safety:** the file is untrusted text. The server keeps only known fields, checks and trims every value, refuses files over 2 MB or with more than 50 agents, and re-parses the file on Import, so the browser's preview is never trusted. Import is one database transaction: all or nothing.

Routes: `POST /api/team/export` (`{ ids }`), `POST /api/team/preview` and `POST /api/team/import` (`{ text }` or `{ starter: true }`; import also takes `choices` and `with_permissions`). The design is in [docs/superpowers/specs/2026-11-20-team-import-export-design.md](docs/superpowers/specs/2026-11-20-team-import-export-design.md).

**Import notes** (`#import`): paste a daily note or todo list, or give a file path. `- [ ] text`
becomes a ticket (`[x]` = done). Inline markers: `#home` `#work` `#p1`..`#p3` `@persona-name`
`due:YYYY-MM-DD` `AC-12345`. Other `#tags` and the nearest heading become tags. Front matter
`area: home` sets the default. Re-importing the same file updates the same tickets (matched on
file and line number).

**Watcher sync**: runs on start, on every change to `state.json` (file watch, 1.5 s debounce), on
the Sync button, and via `npm run sync`. `state.json` is only ever read.

**Usage** (`#usage`): Claude Code token use and cost, covering sessions and their subagents, over
7 / 30 / 90 days or all time, with a daily chart and tables by model, project, board agent and ticket.
The Claude Code cost is API-equivalent at list price (a subscription is not billed per token), so read
it as what the same traffic would cost through the API. The data comes from every transcript under
`~/.claude/projects` (`<project>/<session>.jsonl` and `<project>/<session>/subagents/agent-*.jsonl`),
read-only, scanned on start and every 5 minutes (Rescan asks for one now); nothing is sent anywhere.
Calls stay counted after Claude Code prunes an old transcript. Board run spend is the cost `claude -p`
reports for each run (a list-price figure, and those calls are also in the transcript totals).

The old About page is gone; the paths it showed are in the Run it section above.

## Ticket fields and how they map to the watcher

| Ticket field | Watcher (`state.json` thread) |
|---|---|
| `source` = `slack-watcher`, `source_ref` = thread ts | the thread key |
| `slack_thread_ts`, `slack_link` | thread ts; link built from `workspace_url` + `channel_id` |
| `repo`, `cwd`, `worktree` | same names |
| `worker_session_id`, `worker_session_name` | `session_id`, `session_name` |
| `watcher_status` | raw `status` (`starting`, `awaiting_repo`, `running`, `done`, `failed`) |
| `status` | mapped: starting -> backlog, awaiting_repo / failed -> waiting_on_chris, running -> in_progress, done -> done |
| `jira_key` | first `AC-nnnnn` in the text |
| `area` | guessed once from the text (`Personal`, Shelfline, trading tool -> home), then yours |
| `title` | `session_name` if set, else the first line of the text |
| `update_text`, `next_steps` | **not synced** (the watcher does not store recaps); filled from a run's `UPDATE:` / `NEXT STEPS:` block or by you |
| `update_source`, `update_at`, `recap_structured` | `claude` or `you`, when the two fields last changed, and whether the last Claude write had both headings |

Fields the watcher owns are refreshed on every sync. Title, area, agent, update, next steps, tags, priority
and due date are never overwritten. Moving a watcher ticket by hand sets `status_locked`, so the
next sync leaves the status alone; untick "Lock status" in the drawer to hand it back.

The Jira sync adds ten columns to `tickets` (schema v6):

| Column | Meaning |
|---|---|
| `jira_inbox` | 1 while the ticket sits in the From Jira lane |
| `jira_status`, `jira_status_category` | Jira's status name and category (`new`, `indeterminate`, `done`); `not found` when the key no longer resolves |
| `jira_assignee` | blank = you; otherwise the other person's name, or `unassigned` |
| `jira_type` | issue type |
| `jira_updated` | Jira's `updated` time (UTC); a change triggers a comment fetch |
| `jira_comment`, `jira_comment_by`, `jira_comment_at` | the latest comment as plain text (2000 characters), its author and time |
| `jira_synced_at` | when the sync last touched the row |

It also adds a `jira_dismissed` table (`key`, `dismissed_at`): Jira keys deleted from the board, which the sync does not import again.

The monday.com sync (schema v14) keeps its own `monday_*` columns (url, board, status, done, assignee, updated, latest update, synced), so a monday.com ticket can carry a Jira key as well. `source` is `monday`, `source_ref` the item id, and `jira_inbox` is 1 while it sits in the From monday.com lane.

## Messages

Every prompt an agent gets (the first message, every resumed message and every delegated task) carries message rules (`MESSAGE_RULES` and `CHILD_MESSAGE_RULES` in `src/runner/prompt.js`):

- **No signature.** An agent never signs or tags a message as Claude or as an AI: no "— Claude", no "sent by Claude", no AI footer, no co-author line in a message.
- **Ask first.** An agent sends a Slack message, an email or a Teams message only when the ticket or your own text tells it to send one. Otherwise it writes the draft in its UPDATE and asks you to confirm. "Told" means the ticket body or a message from you in the thread. An idea of the agent's own, or of a manager agent, to send something is not an instruction. A delegated run has no UPDATE section, so it sends only when its task says you asked for it to be sent, and otherwise puts the draft in its reply to the manager and says it needs your confirmation.
- **Settings > Integrations does not change this.** It picks what the board reads, not what an agent may send. The setting "Let agents push branches and open pull requests when a ticket calls for it" covers pushes and pull requests only; messages follow the ask-first rule whether it is on or off.

What this costs: runs for agents with reports used to start with `--strict-mcp-config`, which left them no Slack, no Microsoft 365 and no Atlassian. They no longer do, so a delegating run loads every connector you have signed in to Claude (measured on 2026-11-25: 217 tools, against 27 in strict mode). That makes the first prompt of each session bigger (a few cents), and it means a delegating agent can reach every connector, not only Slack. That is why the ask-first rule names email and Teams too. The rule lives in the prompt: the model follows it. Whether a send can happen at all depends on the tools: sending needs the connector's send tool to be permitted for that run (agents have no allow list by default, and the CLI refuses tools that are not allowed). A send that is blocked becomes a draft in the UPDATE (in the reply to the manager, for a delegated run), and the rules tell the agent to say what blocked it.

## How a run is kept safe

- The command line is built from allowlisted values only: tools matching `Name` or `Name(args)`, models `opus|sonnet|haiku` (Fable only through an approved request, see Fable on request), permission modes `acceptEdits|plan`.
- The prompt goes in on stdin; the persona goes in as `--append-system-prompt=` with a 20k cap.
- Runs execute under the git root or `~/Library/Application Support/Claude Board/workspaces/ticket-<id>` only.
- Nested-session environment variables are stripped.
- One run per ticket at a time.
- An idle limit, a hard ceiling and a per-run budget cap apply by default.
- Watch checks (`wait_for`) never go through a shell: each pipe stage must be an allowlisted read-only program with allowed arguments (see Long waits).
- The delegate tool talks to the board with a per-run token. The token lets its holder delegate as that run and read that run's children's replies, nothing else; the board's own token never reaches a run. Token files live in the app's data folder (`mcp/`, 0600), outside the repos and workspaces, so a run's file tools cannot reach them. A run allowed Bash can read anything the user can (true of every local file), which is why Bash stays off unless an agent's allowed tools name it. Delegate requests are checked against the org chart (direct reports only) and the limits before a child starts.
- Every run gets the board's MCP server (`wait_for`; `delegate` too for agents with reports). No run uses `--strict-mcp-config`, so every run also sees the user's own MCP servers (Slack, Microsoft 365, Atlassian...); the message rules in Messages cover what they may send.
- Subtasks are made only by a click of Chris's: `POST /api/subtask-proposals/:id/create`, `.../retry-jira` and `POST /api/tickets/:id/subtasks` refuse a run token, and in the app need the decide secret. An agent can only propose. The one Jira write (create a sub-task) is a separate function with a fixed path, never a general POST.
- The per-run MCP config lives in `mcp/<session>.json` in the app's data folder (0600, in a 0700 folder) and is deleted when the run ends.

## Long waits

A run has two limits (Settings):

- **Idle limit** (`run_idle_min`, default 20, 0 = off): the run is stopped after that many minutes with no output at all. Output from a delegated child counts for its parents, so a manager waiting on a delegate call is not idle.
- **Ceiling** (`run_timeout_min`, default 240, 0 = none): wall clock for one claude process, however busy.

Either ends the run `failed` (`no output for N min (idle limit)` / `ran past the N min ceiling`) and keeps the text it streamed. Pressing Run again **resumes that session** instead of starting over.

Agents should not sit in a session waiting for a build, CI or a deploy. Every run has a `wait_for` tool: the agent starts the long job detached (`nohup ... > log 2>&1 &`), calls `wait_for` with a description and one check, and ends its turn. The board runs the check on a timer (default every 120 s, 30-3600; gives up after 480 minutes by default, at most 1440) with no model and no tokens, and resumes the ticket's root session with a message saying what finished, that it gave up, or that the check could not run three times in a row. It never resumes while a run is active on the ticket. A delegated child that calls `wait_for` parks its root run and finishes with `PARKED: ...`; the manager ends its turn and is resumed later. At most 3 waiting watches per ticket. The thread shows each waiting watch with Check now and Cancel; cards show a "watching" badge. Waiting watches survive an app restart.

A check is one of six fixed forms, never a command: `file-exists PATH`, `file-missing PATH`, `file-contains PATH "TEXT"` (plain text in the last 1 MB), `pid-exited PID`, `gh-pr-checks NUMBER OWNER/REPO` (done when no check on the PR is still pending; the resume message says if one failed) and `gh-run-done RUN_ID OWNER/REPO` (done when the Actions run has completed). The board answers the file and process checks itself and runs `gh` with arguments it builds, in its own process group with a tiny environment (no tokens), so there is no shell and no way to write, run or read anything else. File paths must be inside the run's folder or a temp folder. A first design that accepted shell-style commands filtered by program was attacked in review and had real bypasses, so it was replaced. Output goes back to the agent fenced as data. For a build, have the detached job write a flag file or a final log line, and check that.

## Links

A ticket carries typed links, shown in the drawer's **Links** tab (the first row is the ticket's own Jira key, read-only) and as up to two chips on cards, pull request first, then tests, then "+n". Kinds:

- `pr`: a GitHub pull request URL. State (open, draft, merged, closed), review (approved, changes requested, review required) and check counts are read with the `gh` command line.
- `test`: a URL or a short description such as "dbt build, 12 unit tests", with a pass, fail or pending result you set in the tab (or an agent sets).
- `jira` (an issue key), `doc` (Confluence, Google Docs, Notion, SharePoint, Miro), `file` (an absolute path; **Reveal** shows it in Finder) and `url`.
- `note` is reserved for the Obsidian slice and cannot be added yet.

**Where links come from.** By hand: paste a URL, a Jira key or a path in the Links tab; the kind is guessed and can be changed before Add. From recaps: when a root run finishes, full GitHub pull request URLs in its result are added (at most 5 a run, source "found in a recap"). From agents: every run has a `link` tool (same MCP server as `wait_for`) to record a pull request it opened or a test result; it writes to the root run's ticket (at most 30 agent links per ticket). Delete a link you did not add and it is not added again. Only `http`, `https`, `file://`, Jira keys and absolute paths are accepted (no `javascript:`), refs are capped at 500 characters and labels at 200.

**PR state and `gh`.** The board reads PR state with `gh pr view` using arguments it builds from the validated URL (never from text), in its own process group with a 30 second deadline and a tiny environment, so it uses your `gh` keyring login and ignores any `GH_TOKEN`. Open and draft PRs are re-read every `links_pr_poll_min` minutes (Settings, default 10, 0 = off, at most 120) while their ticket is not Done, one at a time, at most 30 a pass; a merged or closed PR is final and is not polled again. Refresh on a PR row, or Refresh PRs in the tab, reads now. A colleague without `gh`, or without access to the repo, still gets plain working links: the state reads "unknown" and the reason is shown on the row.

**Searching and filtering.** The board search also matches a link's address and label. The **Links** filter next to the agent filter takes Any, Has a PR, PR open, PR merged, Tests failing or No links (`GET /api/board?link=pr|pr:open|pr:merged|test:fail|none`, or any `kind` or `kind:state`).

**Reveal.** Reveal (`POST /api/links/:id/reveal`) works in the installed app only: the server checks that the file exists and that its real path (symlinks resolved) is inside your home folder, then asks the app, which checks again and selects the file in Finder. Nothing is opened or run. With `npm start` there is no app to ask and the route answers "Reveal works in the app".

Routes: `GET|POST /api/tickets/:id/links` · `PATCH|DELETE /api/links/:id` (a PR's state cannot be set by hand) · `POST /api/links/:id/refresh` · `POST /api/tickets/:id/links/refresh` · `POST /api/links/:id/reveal` · `POST /api/delegate/link` (run token only).

## Fable on request

Fable is the most capable and most expensive model (list price about 4 times Sonnet). It is never a normal choice: it is not in the model dropdowns, ticket or agent overrides, team files or the Settings default. An agent asks, and nothing runs on Fable until Chris approves.

- **Ask.** The agent running a ticket (the root run, usually the Orchestrator) has a `request_fable` tool with a plain reason of 20 to 1,500 characters: what it tried, why its model will not do, what Fable would change. A delegated agent cannot ask; it says so in its reply and its manager decides. One request can be pending per ticket. Settings > "Let agents ask to use Fable" (default on) switches the tool off; it then refuses with a plain message.
- **Park.** The board records the request, moves the ticket to In Review, writes a system comment with the reason and sends a notification. The agent ends its turn; nothing polls.
- **Decide.** The ticket drawer shows a card: who asked, the reason, the model it would have used, the budget cap for the run (or "no cap"), and list prices side by side. **Approve for one run** or **Deny**, with an optional note. Both are disabled while the agent's run is still finishing, because either answer resumes its session. Board cards and Home rows show a "Fable request" badge.
- **Resume.** Approve resumes the same session on Fable for that run only, with the reason and your note in the message; the next run on the ticket uses the normal model. Deny resumes it on the normal model with your note. If the earlier run was stopped or failed, so its session cannot be resumed, the answer starts a fresh session instead. The ticket goes back to In progress if you have not moved it.
- **Cancelled.** Moving the ticket to Done cancels a pending request; deleting the ticket removes it. Stop does not cancel it.
- **Record.** Ticket events (`fable`), the system comments, and the run row's model (`fable`) keep every request, decision and resulting run. The run's own cost shows on its row.

The existing budget chain applies to the Fable run (ticket, then agent, then the `run_budget_usd` setting). Only you can decide: `POST /api/model-requests/:id/decide` refuses a run token, and in the installed app it also needs a secret that only the app window holds (the app's main process makes it at start and passes it to the server over a private channel, never through the command line or environment, so an agent's shell cannot read it). Run with `npm start` there is no such separation, as for every other route. Under the hood `GATED_MODELS = ['fable']` is accepted by `runner.start` only with an approved, unused request id, and `checkModel` stays strict everywhere else.

Routes: `POST /api/delegate/fable` (run token only) · `GET /api/model-requests?ticket_id=` · `POST /api/model-requests/:id/decide` (`{ decision: 'approve'|'deny', note }`, board token only). Spec: `docs/superpowers/specs/2026-11-25-fable-requests-design.md`.

## Subtasks

One ticket can be split into subtasks. Each is its own board ticket with its own agent and its own run, so several agents work side by side and you watch them from the parent.

- **Propose.** The agent running a ticket (the root run) has a `propose_subtasks` tool: 1 to 8 items, each with a title (3 to 140 characters), a body (up to 4,000), an agent name (or none) and a reason (up to 400). It is refused for a delegated run, for a ticket that is already a subtask, while one proposal is pending, and when Settings > "Let agents propose splitting a ticket into subtasks" (default on) is off. The board moves the ticket to In Review, writes a system comment and sends a notification.
- **Decide.** The drawer shows a card: each item with a tick, an editable title, an agent picker, its reason and "Also create in Jira" (only when the parent has a Jira key; disabled with the reason when no Jira token is set). **Create selected** or **Dismiss**; "Add an item" adds one by hand. Creating makes the board tickets first (Backlog, the chosen agent, the parent's area and repo, a link to the parent) and moves the parent back to In progress. Nothing starts: **Run all** is a separate click.
- **Jira.** A ticked item becomes a real Jira sub-task (a Story or Task parent) or a standard task under an Epic parent, assigned to you so the sync keeps it; a Jira sub-task parent is refused. The type is found by Jira's sub-task flag, not by name. The description is the item body as plain paragraphs, with nothing added. A Jira failure marks only that item and leaves the board subtask; **Retry Jira** in the Subtasks section retries the failed ones and never makes one twice. While a Jira create is running the sync holds back its apply step, so it cannot import the new issue as a duplicate. A create that timed out may still have succeeded in Jira, so check Jira for the sub-task before you press Retry Jira. Deleting a board ticket that carries a Jira key remembers the key, so the sync does not bring it back.
- **Run.** **Run all** on the parent starts its Backlog subtasks that have an agent (each moves to In progress). At most `parallel_runs` (Settings, default 3) subtask runs go at once; the rest wait in an in-memory queue and start as runs end, so after a restart they are simply still in Backlog. **Stop all** stops the running subtasks and empties the queue. Each subtask is a normal root run with its own session, budget chain and Stop.
- **Watch.** The parent drawer lists each subtask with its status, agent, Running or Queued, cost so far, latest update and Jira key, and sums their costs next to its own. The parent's card shows "2/5 done, 3 running"; a subtask's card shows "Subtask of #N". When the last subtask is moved to Done you get one notification; the parent's status is never changed for you.
- **Cancelled.** Moving the parent to Done cancels a pending proposal; deleting it removes the proposal and leaves its subtasks as ordinary tickets. Stop does not cancel a proposal. Depth is one: a subtask cannot have subtasks.

Not in this slice: nested subtasks, subtasks made without your approval, changing the parent's status from its children, resuming the parent with its children's results, updating or transitioning Jira issues, and a queue that survives a restart.

Routes: `POST /api/delegate/subtasks` (run token only) · `GET /api/subtask-proposals?ticket_id=` · `POST /api/subtask-proposals/:id/create` (`{ items: [{ index, title, agent_id, jira }], parent_key }`, or `{ title, body, agent_id, jira }` for an item typed by hand; gated) · `POST /api/subtask-proposals/:id/dismiss` · `POST /api/subtask-proposals/:id/retry-jira` (gated) · `POST /api/tickets/:id/subtasks` (gated). The three gated routes take `parent_key`, the Jira key the card showed for the parent, and answer 409 if it is missing (when a Jira tick is on) or no longer the parent's key · `POST /api/tickets/:id/run-all` · `POST /api/tickets/:id/stop-all`. `GET /api/tickets/:id` carries `subtasks`, `subtask_cost`, `own_cost`, `subtask_proposal` and `jira_write`; board rows carry `subtask_counts`. Spec: `docs/superpowers/specs/2026-12-01-ticket-subtasks-design.md`.

## Known limits

- **Agent enforcement.** "Allowed skills" and the system prompt go into the prompt as text. Nothing
  stops a worker using other skills.
- **Paperclip import is one-way and name-guessing.** Paperclip keeps agent names in Postgres;
  on disk there are only the instructions, so the first heading (or "You are the ...") becomes
  the name. The three generic "You are an agent at Paperclip company" files import as
  "Paperclip agent".

## Decisions taken

- Node + `node:sqlite` for the server, React + Vite + Tailwind for the front end, Electron for the
  window. The server still runs on its own for tests and browser development; Electron forks it
  with a random port and a per-launch token and loads the UI from the server's own origin.
- Separate database from the watcher. `state.json` stays the watcher's; the board keeps its own
  SQLite file and treats the watcher as read-only. Deleting a watcher ticket here brings it back
  on the next sync by design.
- One ticket table for home and work with an `area` column, rather than two boards. Agents
  carry an area too (`both` is allowed) so the drop-down shows which side they belong to.
- Agents are plain rows with a reporting line, not Paperclip agents. Paperclip's model (companies,
  heartbeats, budgets, approvals) is more than this needs today; its agent instructions are imported
  as text so nothing is lost if Chris wants to go the other way later. The reporting line drives
  model inheritance now and delegation from slice 4.
- Port 3210, bound to 127.0.0.1 only. Paperclip uses 3100, EMCP local dev uses others.

## Open decisions for Chris

1. Markdown source of truth: should the board write ticks back to the note when a ticket is
   done (two-way), or stay one-way import? One-way today.
2. Which Paperclip agents to switch on, and whether to retire Paperclip for this use.
3. Where daily notes live (the `~/Developer/obsidian/Chris_Accelerant` vault is empty apart from
   the welcome note), so the importer can be pointed at a folder and run on a schedule.

## Layout

```
server.js              HTTP server, static files, startup seed and sync, state.json file watch
src/config.js          paths and port (env overrides)
src/db.js              schema (agents, tickets, ticket_events, skills, settings, slack_inbox)
src/api.js             JSON API
src/settings.js        typed settings
src/home.js            the /api/home queries
src/subtasks.js        subtask proposals, creating subtasks and their Jira sub-tasks
src/slack/            secrets (Keychain, or DPAPI on Windows), client (slack.com only), inbox (poll loop)
src/jira/             adf (description to text), client (reads, plus the one create-issue call), map (status and priority), sync (applyIssues, settleMissing, JiraSync)
src/runner/           policy, args, stream parser, prompt, claude-bin, limits, mcp-config, mcp-server, runner, sse, watch-monitor, fable (requests and decisions), subtask-queue (Run all)
src/seed.js            seed agents, example tickets, Paperclip import
src/sources/watcher.js read-only state.json -> tickets
src/sources/paperclip.js  AGENTS.md -> agent
src/sources/skills.js  skills catalogue scan
src/importers/markdown.js todo/daily-note parser and importer
src/http.js            request handler: token check, Origin check, /api routing, static files
src/agents.js          tree, model inheritance, cycle guard
src/team/             team files: file (build, parse, check), import (preview, apply), io (Downloads, starter file), starter.team.json
src/models.js          model aliases the claude CLI accepts
web/                   React + Vite + Tailwind front end (web/src/pages, components, lib)
electron/              main.cjs (window + server process), preload.cjs (token bridge), policy.cjs (URL rules)
bin/                   seed, sync, import-md CLIs
test/                  node:test suites + fixtures
data/board.db          SQLite (gitignored)
```

## API

`GET /api/home` · `GET /api/board?area=all|work|home&q=&agent_id=&archived=1` · `POST /api/tickets/:id/archive` · `POST /api/tickets/:id/unarchive` · `POST /api/tickets/archive` (`{ids}`, up to 500, answers `{archived, skipped}`) · `GET|POST /api/tickets` · `GET|PATCH|DELETE /api/tickets/:id` (PATCH takes `update_text` and `next_steps`, no longer `recap`) ·
`POST /api/tickets/:id/events` · `GET /api/tickets/:id/thread` · `POST /api/tickets/:id/comments` · `POST /api/tickets/:id/runs` · `GET /api/runs/:id` · `GET /api/runs/:id/stream` (SSE, `?token=`) · `POST /api/runs/:id/stop` · `GET|PATCH /api/settings` · `POST /api/settings/detect-claude` ·
`POST /api/slack/refresh` · `POST /api/slack/:channel/:ts/dismiss` · `GET /api/secrets` · `PUT|DELETE /api/secrets/slack_token` · `PUT|DELETE /api/secrets/jira_token` · `PUT|DELETE /api/secrets/gmail_password` · `GET /api/integrations` ·
`GET /api/jira` · `POST /api/jira/sync` · `POST /api/jira/accept` (`{ids}`, all lane tickets when omitted) · `GET /api/jira/dismissed` · `DELETE /api/jira/dismissed/:key` ·
`GET /api/agents?all=1` · `GET /api/agents/tree` · `GET|POST /api/agents` · `GET|PATCH|DELETE /api/agents/:id` · `POST /api/team/export|preview|import` · `GET /api/models` · `GET /api/skills` · `POST /api/skills` ·
`POST /api/skills/refresh` · `POST /api/sync/watcher` · `POST /api/sync/paperclip` ·
`POST /api/import/markdown` (`{text|path, area, name}`) · `POST /api/import/markdown/preview` · `GET /api/health` ·
`GET /api/delegate/reports` · `POST /api/delegate/runs` · `GET /api/delegate/runs/:id` · `POST /api/delegate/watch` (run token only) · `POST /api/delegate/link` (run token only) · links routes: see Links · `GET /api/tickets/:id/watches` · `POST /api/watches/:id/cancel` · `POST /api/watches/:id/check`

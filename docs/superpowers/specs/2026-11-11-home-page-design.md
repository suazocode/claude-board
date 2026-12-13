# Home page design (slice 5)

Date: 2026-11-11. Status: approved by Chris, ready for a plan.

Refines the "Home page" section of `2026-11-10-claude-board-desktop-design.md`. That spec
sketched active tasks with an update and next steps, plus a strip of runs in progress. Chris
added three things on 2026-11-11: today's tasks, Slack messages he needs to address, and a
summary of tickets. This spec covers all of it, including the recap parsing the main spec
assigned to slice 5.

## Decisions made during brainstorming

| Topic | Decision |
|---|---|
| Layout | Two-column dashboard: runs strip, counts row, then today's tasks (wide, left) beside Slack and "what moved" (narrow, right). |
| Task card | Compact: leads with next steps, the update is a collapsed one-liner. Editing happens in the ticket drawer, not on the card. |
| Today's tasks | Tickets due today or overdue, plus everything In progress or Waiting on Chris. |
| Slack source | The app polls Slack itself with a user token kept in the macOS Keychain. Not the retired watcher, not slice 11 drafts. |
| Slack scope | DMs where the last message is not Chris's, and @mentions of Chris in the last 7 days with no reply from him in that thread. |
| Ticket summary | Status counts that click through to the board, plus tickets that changed in the last 24 hours. |
| Landing page | `#home` is the first nav entry and the default route. |

Out of scope: replying to Slack from the app (slice 11), the next scheduled run in the strip
(slice 9), Jira counts (slice 6), a mobile layout.

## 1. Recap into the ticket

Every root run prompt already ends with `RECAP_INSTRUCTIONS` asking for `UPDATE:` and
`NEXT STEPS:` headings. Nothing parses them yet. Slice 5 adds `src/runner/recap.js`:

```
parseRecap(text) -> { update, nextSteps, structured }
```

- `structured` is true when both headings are found on their own lines (case-insensitive,
  optional trailing colon). `update` is the text between them, `nextSteps` the text after the
  second heading, both trimmed. A `NEXT STEPS:` body of `none` (any case) gives an empty
  `nextSteps`. The parser takes the *last* UPDATE / NEXT STEPS pair in the text. A bold heading
  with the colon outside the bold (`**Update**:`) is accepted. A structured block whose two
  parts are both empty leaves the ticket alone.
- When the headings are missing, `update` is the last non-empty paragraph of the text (at most
  600 characters), `nextSteps` is `null` meaning "leave as is", and `structured` is false.
- Empty or whitespace text gives `{ update: '', nextSteps: null, structured: false }` and the
  ticket is not changed.

`Runner.finish` calls it (`applyRecap`) for root runs (`depth === 0`) that end with status
`done`, inside `finish`'s `try` block right after it writes the run row, the comment and the run
event. It is not a transaction. Child runs never touch the ticket.
Failed, stopped and timed-out runs leave the fields alone.

New ticket columns (schema v5, see Data below):

| Column | Meaning |
|---|---|
| `update_text` | What happened and where it stands |
| `next_steps` | What should happen next |
| `update_source` | `claude` or `you`; `''` when never set |
| `update_at` | ISO time the fields last changed |
| `recap_structured` | 1 when the last Claude write came from the headings, 0 when the last paragraph was used, 1 by default |

Editing either text field in the drawer sets `update_source = 'you'`, `update_at = now` and
`recap_structured = 1` (the flag describes Claude's last write); the next successful root run
overwrites both fields with `update_source = 'claude'`. A manual edit that leaves both fields
unchanged does not touch source or time.

The existing `recap` column is copied into `update_text` by the migration where `update_text`
is empty and `recap` is not (source `you`, time = `updated_at`). The column stays in the table
but leaves `TICKET_FIELDS`, the drawer and the prompt. The prompt's "Last recap:" block becomes:

```
Last update (<Claude|Chris>, <update_at as UTC YYYY-MM-DD HH:MM>):
<update_text>
Next steps:
<next_steps>
```

The label names Chris, not "you": the prompt is addressed to the agent. The block is emitted
only for the parts that are non-empty, always on the first message of a session, and on a
resume only when Chris edited the fields (`update_source = 'you'`), since the session already
knows its own recap. The `ticket_events` kind `recap` is reused for both Claude writes (detail:
first 500 chars of the update, prefixed `claude: `) and manual edits (prefixed `you: `, or
`you (next steps): ` when only the next steps changed).

## 2. Slack inbox

New module `src/slack/` with three files:

| File | Job |
|---|---|
| `secrets.js` | Keychain read/write/delete through the `security` CLI |
| `client.js` | Thin Slack Web API client over `fetch` (slack.com only) |
| `inbox.js` | Poll loop, "needs a reply" logic, cache table |

### Token

A user token (`xoxp-...`) pasted once into Settings. Stored in the Keychain
(service `Claude Board`, account `slack_token`) by writing an `add-generic-password -U` command
over stdin to `security -i`, so the token is never a process argument, then read back with
`find-generic-password -w` to verify. A token with a newline or shorter than 8 printable ASCII
characters is rejected. The token is never written to the DB, logs or any API response, and is
only ever sent to `https://slack.com/api/*`; the client redacts it from every error message.
A new app-managed settings key, `slack_owner_id`, records whose inbox the cache is: a rotated
token for the same Slack user keeps the dismissals, a different user's token starts a fresh
inbox. Scopes
needed on the token: `search:read`, `im:history`, `channels:history`, `groups:history`,
`mpim:history`, `users:read`. Settings shows whether a token is set and the `auth.test` result
(`signed in as @name`), or the error.

On a non-macOS host `secrets.js` reports "Keychain not available": the token routes answer
400 with that error and the Slack section shows it; nothing else in the app changes.

### Poll

While the server runs and a token is set, `inbox.js` polls every `slack_poll_min` minutes
(default 2) and on `POST /api/slack/refresh`. One poll:

1. `auth.test` whenever the identity is unknown (the first poll after start, and after an auth
   error cleared it) to learn Chris's user id and name (cached in memory).
2. `search.messages` with query `is:dm after:<today - slack_mention_days>` for DMs, and
   `<@USERID> after:<...>` for mentions, sorted by timestamp, up to 100 each. Messages from
   Chris himself are ignored. Bot and app messages are skipped (`bot_id`, `subtype`
   `bot_message`, or no `user`). For DMs only the newest message per conversation matters: older
   rows in that conversation are marked replied when the newest is Chris's, and deleted
   otherwise. Candidates are deduped by channel + ts.
   (Both queries were checked through the Slack connector on 2026-11-11; `is:dm` returns 1:1
   DMs, group DMs are covered through mentions.)
3. For each hit not already known to be replied or dismissed, look for a reply from Chris
   after it: for DMs, `conversations.history` on the channel with `oldest = ts`; for mentions,
   `conversations.replies` on the thread (`thread_ts` or the message's own `ts`). A message from
   Chris with a later `ts` marks the hit `replied_at`. If one lookup fails, the row is stored
   without a reply check and the poll carries on (a 429 still ends it).
4. Upsert into `slack_inbox`; delete every row older than the mention window, answered or not.

A 429 answer ends the poll early and reports the `Retry-After` wait; the next tick retries. Any
other failure is kept as `last_error` and shown on the home page; the cached rows stay.
`token_revoked`, `account_inactive`, `not_authed` and `invalid_auth` also clear the cached
identity. A poll waits for a token switch in progress before it starts. Rows
older than the window are deleted whether or not they were answered: the window defines the
list.

### Table

```
slack_inbox (
  channel TEXT, ts TEXT,                 -- primary key
  thread_ts TEXT, kind TEXT,             -- dm | mention
  author_id TEXT, author_name TEXT, channel_name TEXT,
  text TEXT, permalink TEXT,
  posted_at TEXT, fetched_at TEXT,
  replied_at TEXT, dismissed_at TEXT
)
```

A row is "to address" when both `replied_at` and `dismissed_at` are null. `channel_name` is
`''` for DMs; the card then says "DM". Author names come from the search result's `username`,
falling back to `users.info` once per unknown id (cached in memory for the server's life).

## 3. Home endpoint

`GET /api/home` returns one object:

```
{
  runs:   [{ run_id, ticket_id, title, agent_name, agent_emoji, started_at, elapsed_s }],   // active root runs
  tasks:  [{ id, title, status, priority, due_date, due_state,                              // overdue | today | none
             agent_name, agent_emoji, update_text, next_steps, update_source, update_at,
             updated_at, recap_structured, jira_key, running_run_id, last_run_at, last_run_cost }],
  slack:  { configured, user, items: [slack_inbox rows to address, newest first], fetched_at, last_error },
  counts: { backlog, in_progress, waiting_on_chris, done_7d },
  moved:  [{ ticket_id, title, kind, detail, created_at }]                                   // last 24 h, newest first, max 10
}
```

- `tasks` = tickets where `status in (in_progress, waiting_on_chris)` or (`due_date <> ''`
  and `due_date <= today` and `status <> done`). Order: overdue, due today, waiting_on_chris,
  in_progress; then priority, then `updated_at` desc. "Today" is the local date on the server.
- `done_7d` counts tickets with `status = done` and `updated_at` in the last 7 days.
- `moved` reads `ticket_events` of kind `status`, `run` and `created` in the last 24 hours,
  one row per event, joined to the ticket title. Of the `run` events only top-level run
  endings count (`run #N done ($0.07)`), not starts or delegated runs, so one delegation chain
  cannot fill the list. Deleted tickets disappear with their events.
- `running_run_id` comes from the runner's active list, not the DB, so a crashed run does not
  show as running.

Other routes:

| Route | Does |
|---|---|
| `POST /api/slack/refresh` | Runs one poll now; returns the `slack` object |
| `POST /api/slack/:channel/:ts/dismiss` | Sets `dismissed_at`; returns 404 if unknown |
| `PUT /api/secrets/slack_token` `{ token }` | Stores it, runs `auth.test`, returns `{ ok, user }` or 400 with Slack's error (token not stored on failure). A malformed token (newline, too short) is also a 400 |
| `DELETE /api/secrets/slack_token` | Waits for a token switch or poll in flight (as the PUT does), then removes it and clears the cache |
| `GET /api/secrets` | `{ slack_token: { set, user, checked_at } }`, never the value |
| `PATCH /api/tickets/:id` | Also accepts `update_text` and `next_steps` |
| `PATCH /api/settings` | `slack_owner_id` in the body is ignored (the app writes it); the Settings page does not send it |

## 4. Web

Route `#home`, first in `NAV`, the default when the hash is empty. Files under
`web/src/pages/home/`:

| Component | Shows |
|---|---|
| `Home.jsx` | Fetches `/api/home`, lays out the strip, counts row and two columns; refetches every 30 s while the document is visible and after every action on the page |
| `RunsStrip.jsx` | One pill per active run (emoji, ticket title, elapsed, Stop); "No runs in progress" when empty. Click opens the thread |
| `CountsRow.jsx` | Four tiles; each links to `#board` |
| `TaskCard.jsx` | Due flag (red "Overdue 2d" / "Due today"), title, `agent · status · last run <age> · $cost`, **Next steps** with source badge and age, a collapsed "▸ Update from Claude, 2h ago: …" line that expands in place, a red "recap not structured" flag when `recap_structured` is 0, chips (`jira_key`), buttons Open (drawer) and Run, or a running badge with Stop |
| `SlackList.jsx` | One item per message: `author · #channel or DM · age`, text (up to 3 lines), Open in Slack, Done. Header shows the fetch age, a Refresh button, and the last error if any. "Set a Slack token in Settings" when not configured |
| `MovedList.jsx` | Lines like `<ticket title> → Done, 3h ago` (the title, not the Jira key), click opens the ticket |
| `JiraLink` (`web/src/components/`) | The Jira key as a chip that links to `<jira_base_url>/browse/<key>`; used on TaskCard, the board Card and the drawer; no link when `jira_base_url` is blank |

Run from a card starts a run with an empty text (the prompt then carries the update and next
steps, as in section 1). Stop calls the existing stop route.

The ticket drawer replaces the Recap field with an **Update** section: two textareas (Update,
Next steps), each with the source badge and age above it. Saving the drawer sends both fields
only when they changed. The Jira key in the drawer is a `JiraLink`. Home is the Electron start
page (`electron/main.cjs` loads `#home`).

A Slack permalink is a normal `<a target="_blank" rel="noreferrer">`: Electron's existing
window-open handler already hands https links to the OS. The server stores a permalink only
when its host is `slack.com` or ends in `.slack.com`, so the allow-list sits where the data
enters.

## 5. Settings

A **Slack** section on the Settings page: token field (`type=password`, write-only; after a
successful save shows "Set · signed in as @name · checked <age>" with a Clear button), poll
interval in minutes and mention window in days. New settings keys:

| Key | Default | Range |
|---|---|---|
| `slack_poll_min` | `2` | 1–30 |
| `slack_mention_days` | `7` | 1–30 |

Two more keys: `jira_base_url` (default `https://accelins.atlassian.net`; blank turns the Jira
links off; the Settings page has a Jira field for it) and `slack_owner_id` (app-managed, default
`''`). The token is not a settings key; it goes through `/api/secrets`.

## 6. Data

Schema version 5. Migration (with the generic `board.db.pre-v5.bak` backup from slice 4):

- `ALTER TABLE tickets ADD COLUMN` for `update_text`, `next_steps`, `update_source`,
  `update_at`, `recap_structured` (defaults `''`, `''`, `''`, `''`, `1`).
- Copy `recap` into `update_text` as described in section 1.
- Create `slack_inbox`.

## 7. Security and privacy

- The Slack token lives only in the Keychain. The server reads it per poll and holds it in
  memory; it is never logged (the client redacts the `Authorization` header in error messages).
- Outbound requests from the Slack client go to `https://slack.com/api/` only; the client
  refuses any other host.
- Slack message text is cached locally in the app DB. It is never put into a Claude prompt by
  this slice.
- Permalinks are stored only when they point at slack.com, so a crafted one cannot open anything else.

## 8. Testing

- `test/recap.test.js`: structured, missing headings, `none`, empty, headings in the wrong
  order, lowercase headings.
- `test/runner.test.js` additions: a done root run writes the ticket fields; a child run, a
  failed run and a stopped run do not; manual edit then run flips the source back to `claude`.
- `test/home.test.js`: the `tasks` query order and windows (overdue, today, waiting, in
  progress, done ticket due yesterday excluded, no due date), `done_7d`, `moved` 24 h cut-off
  and the 10-row cap, a running run from the runner's active list.
- `test/slack-inbox.test.js`: against a fake `fetch` with recorded `auth.test`,
  `search.messages`, `conversations.history`, `conversations.replies` and `users.info` bodies:
  DM without a reply is listed, DM with a later reply from Chris is not, mention replied in
  thread is not, own messages ignored, 429 ends the poll and keeps rows, bad token sets
  `last_error`, non-slack.com URL refused. The reviews checked these tests by mutation: revert each fix and a
  test must fail. That is the bar for the inbox tests.
- `test/secrets.test.js`: against a fake `security` runner (set, get, delete, missing item,
  non-macOS platform).
- `test/api.test.js` additions: `/api/home` shape, dismiss 404, secrets routes never return the
  token, PATCH with the new fields sets `update_source = 'you'`.
- Vitest: `Home.test.jsx` (every section renders from a fixture payload, empty states, refetch
  after Done), `TaskCard.test.jsx` (due flag, expand update, unstructured flag, running state),
  `SlackList.test.jsx` (Done calls dismiss, not configured message), drawer shows the Update
  section and source badges.
- Manual, before merge: real token in Settings, real DM and mention appear and clear after a
  reply; a real run fills the ticket's update and next steps; Electron opens a permalink in
  Slack; `board.db.pre-v5.bak` written on first launch; a token containing `"` and `\` round-trips through
  the real Keychain.

## 9. Files

| Path | Change |
|---|---|
| `src/runner/recap.js` | new |
| `src/runner/runner.js` | call `parseRecap` in `finish` for done root runs |
| `src/runner/prompt.js` | "Last update / Next steps" block replaces "Last recap" |
| `src/slack/{secrets,client,inbox}.js` | new |
| `src/home.js` | the `/api/home` queries |
| `src/db.js` | schema v5, migration |
| `src/api.js` | new routes, `TICKET_FIELDS` change |
| `src/settings.js` | four keys |
| `server.js` | start the Slack poll loop, stop it on shutdown |
| `electron/main.cjs` | start page is `#home`; the existing window-open handler covers Slack links |
| `web/src/App.jsx`, `web/src/lib/router.js` | home route and default |
| `web/src/pages/home/*` | new |
| `web/src/lib/jira.js`, `web/src/components/{JiraLink,Pill}.jsx` | new: Jira link helper and chip, shared pill |
| `web/src/pages/board/Card.jsx` | Jira chip |
| `web/src/pages/board/TicketDrawer.jsx` | Update section |
| `web/src/pages/Settings.jsx` | Slack section, Jira field |
| `README.md` | Home page, Slack inbox, secrets, new settings |

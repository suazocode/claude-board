# Archive Done tickets — design

Date: 2026-11-25. Status: approved by Chris on 2026-11-25 (design read in chat); spec waiting for review.

## What

The Done column only grows. Chris wants to clear it down without losing anything. This adds an Archive button on Done tickets, an Archive all button on the column, and a way to bring archived tickets back.

## Behaviour

- **Archive** is a flag, not a deletion. An archived ticket keeps its runs, comments, links, events and cost history. It stops showing on the board and on Home.
- Each card in Done has a small **Archive** button. The Done column header has **Archive all**, which archives only the cards visible under the current filters (area, search, agent, sprint, link) and asks for confirmation with the count first.
- A **Show archived** toggle on the board adds archived tickets back into the Done column, dimmed, each with an **Unarchive** button. The ticket drawer of an archived ticket shows the same button.
- Archiving writes a ticket event ("archived") so Home's "moved in the last 24 hours" list can show it; unarchiving writes "unarchived".

## Rules

1. Only tickets in Done can be archived. Anything else is refused with a plain message.
2. A ticket with an active run or a waiting watch is refused ("a run is still active" / "a watch is waiting"). Archive all skips those and says how many it skipped.
3. When a ticket's status moves away from Done, by drag, edit, or a Jira sync reopening it, `archived_at` is cleared. A ticket that is open is never hidden.
4. The Jira sync, the Slack watcher and the markdown importer still find archived tickets by key or source reference, so none come back as duplicates. They treat an archived ticket like any other Done ticket.
5. Archived tickets are excluded from the board query, Home counts, Home tasks, and the agent "open tickets" count (already Done-only). They stay in `GET /api/tickets` (the full list used by import checks) with the flag visible.
6. The existing "Done older than 14 days is hidden" board rule stays. Show archived ignores it for archived tickets.

## Data and API

- Schema v11 (or v12 if the Fable work lands first): `ALTER TABLE tickets ADD COLUMN archived_at TEXT NOT NULL DEFAULT ''`. The migration is additive and old rows get an empty string.
- `POST /api/tickets/:id/archive` and `POST /api/tickets/:id/unarchive`. Both return the ticket.
- `POST /api/tickets/archive` with `{ ids: [...] }` for Archive all. Returns `{ archived, skipped }`. At most 500 ids per call.
- `GET /api/board` gains `?archived=1`: returns archived tickets in the Done column as well, flagged `archived: true`. Without it they are absent.
- Status changes through `PATCH /api/tickets/:id` and the Jira sync clear `archived_at` when the new status is not `done`.

## UI

- `Card.jsx`: an Archive button shown only when `ticket.status === 'done'` and the ticket is not archived; archived cards show Unarchive and a dimmed style. The button must not start a drag or open the drawer.
- `Column.jsx`: the Done header shows Archive all when it has at least one archivable card.
- `Board.jsx`: Show archived toggle, remembered in localStorage like the area filter; confirmation uses the app's existing confirm pattern.
- `TicketDrawer.jsx`: Archive or Unarchive button for Done or archived tickets.

## Not in this slice

- Auto-archive after N days.
- Archiving from other columns.
- A separate archive page or search across archives (the Show archived toggle plus the existing search box covers it).

## Testing

Node: archive and unarchive happy paths; refusal when not Done, when a run is active, when a watch is waiting; bulk archive returns archived and skipped counts; status change away from Done clears the flag (PATCH and Jira sync); board query hides and shows archived; Home counts ignore archived; schema migration on a v10 database keeps all rows. Vitest: Archive button only on Done cards, does not open the drawer, Archive all confirms with the count and calls the bulk route, Show archived toggle and Unarchive.

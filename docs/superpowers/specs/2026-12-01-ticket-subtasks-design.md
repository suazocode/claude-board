# Ticket subtasks, run in parallel — design

Date: 2026-12-01. Status: design approved by Chris on 2026-12-01 (read in chat); spec waiting for review. Decisions marked **(chosen)** were made with Chris.

## What

One ticket can be split into subtasks, each its own board ticket with its own agent and its own run, so several agents work side by side and Chris watches them from one place. Where the parent has a Jira key, the subtasks can be created in Jira too.

## Decisions

- **The agent proposes, Chris approves (chosen).** The agent on the parent ticket proposes the split. Nothing is created on the board or in Jira until Chris clicks Create. He can also add a subtask by hand.
- **Jira is a tick per subtask, on by default (chosen).** Each proposed subtask carries "Also create in Jira". Ticked ones become real Jira sub-tasks. If no Jira token is set, the board subtasks are still made and the Jira part is skipped with a plain note.
- **Approving does not start anything; Run all is a separate click (chosen).** Subtasks are created in Backlog. Run all on the parent, or the normal Run on one subtask, starts them. At most N run at once (Settings, default 3); the rest wait in a queue.

## Flow

1. **Propose.** A new board tool, `propose_subtasks`, root runs only (the same rule as `request_fable`). Input: `items`, 1 to 8 entries, each `title` (3 to 140 characters), `body` (up to 4,000), `agent` (the name of an agent on the board, or empty), `reason` (one or two sentences, up to 400). Refused when the caller is not a root run, when the ticket is itself a subtask, when it already has a pending proposal, or when the setting is off. A refusal is a plain message the agent can act on.
2. **Park.** The proposal is recorded and the ticket moves to In Review. The agent is told: "Proposal recorded. End your turn with an UPDATE saying you are waiting for Chris to approve the split." A notification arrives like a Fable request.
3. **Decide.** The ticket drawer shows a Subtasks card: each item with a tick, an editable title, an agent picker (starts as the agent's suggestion), the reason, and "Also create in Jira" (shown only when the parent has a Jira key). Buttons: **Create selected** and **Dismiss**. Chris can add items by hand in the same card.
4. **Create.** For each ticked item: create the board ticket (parent link, Backlog, chosen agent, same area and repo as the parent), then, if ticked, create the Jira sub-task and store its key on the board ticket. The parent moves from In Review back to In progress.
5. **Run.** Run all starts the parent's Backlog subtasks that have an agent and no active run. Each is a normal root run on its own ticket: its own session, its own budget chain, its own Stop.
6. **Watch.** See Monitoring.

## Data

- Schema v13: `tickets.parent_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL` (deleting a parent keeps its subtasks as ordinary tickets), indexed. Depth is one level: a ticket with a parent cannot have children, enforced when creating.
- New table `subtask_proposals`: `id`, `ticket_id`, `run_id`, `agent_id`, `status` (pending | created | dismissed | cancelled), `items` (JSON array, each item keeps `title`, `body`, `agent_id`, `reason`, `jira` tick, and after creation `ticket_id`, `jira_key` or `jira_error`), `created_at`, `decided_at`. One pending row per ticket (partial unique index).
- Setting `subtask_proposals` (default on) and `parallel_runs` (default 3, range 1 to 8).

## Jira write path

Today the Jira client is GET-only by design. This slice adds one narrow write: create a single issue. It cannot update, transition, comment on or delete anything.

- A new function beside the client, not a general POST: `createIssue({ parentKey, summary, description, assigneeAccountId })`. POST to `/rest/api/3/issue` on the site's own origin only, `redirect: 'error'`, token redacted from errors, same timeout as reads.
- It first reads the parent (`GET /rest/api/3/issue/<key>?fields=issuetype,project`). A parent that is itself a Jira sub-task is refused ("a Jira sub-task cannot have sub-tasks"). A parent that is an Epic gets a child of the project's standard task type; any other parent gets the project's sub-task type. The type is found by the Jira `subtask` flag on the project's issue types, not by name, because sites rename them.
- The new issue is assigned to Chris (account id from `/myself`, already cached by the sync) so the sync keeps it.
- The description is the subtask body as plain paragraphs. Nothing is added to it: no footer, no tag.
- **Sync race.** The sync could poll between the Jira create and the board storing the key, and import a duplicate into the From Jira lane. The create path holds a short in-process lock (`jira.withCreateLock`) and the sync defers its apply step while one is held. The board ticket is created first with an empty key, so a failed Jira call never loses the board subtask.
- **Failure per item.** A Jira failure marks that item with its error and leaves the board subtask in place. The card offers **Retry Jira** for failed items only; an item that already has a key is never created twice.
- Missing token, site or email: the Jira tick is disabled with the reason, and Create still makes the board subtasks.

## Safety

- Only Chris decides. The create route is on the same gate as a Fable decision: run tokens refused, and, in the app, the decide secret held only by the app window. An agent cannot create subtasks or Jira issues, only propose.
- The proposal is data, shown as text. Titles and bodies are length-limited and rendered as plain text or the board's markdown, never as HTML.
- Run all spends money, so it is a UI action with the board token like the existing Run button. It never starts a ticket without an agent. The queue is in memory: after a restart, queued subtasks are simply still in Backlog.
- A pending proposal is cancelled when the ticket moves to Done, removed with the ticket on delete, and left alone by Stop (the same rules as Fable).

## Monitoring

- **Parent drawer, Subtasks section:** one row per subtask with status, agent, a live Running or Queued pill, run cost so far, the latest UPDATE line, and its Jira key as a link. Clicking a row opens that subtask's drawer. Buttons: Run all, Stop all (stops running subtasks; queued ones go back to idle), and Add subtask.
- **Parent card on the board:** "2/5 done, 3 running" under the title. Subtask cards show "Subtask of #N" and sit in the board like any ticket.
- **Home:** the runs strip already lists every running root run, so parallel subtasks appear without a change. Today's tasks lists subtasks like other tickets.
- **Notification:** one when the last subtask reaches Done ("All 5 subtasks of <title> are done"). The parent's own status is never changed automatically.
- **Cost:** the parent drawer shows the sum of its subtasks' run costs next to the parent's own.

## API

- `POST /api/delegate/subtasks` (run token, root only) for the tool.
- `GET /api/subtask-proposals?ticket_id=`.
- `POST /api/subtask-proposals/:id/create` with `{ items: [{ index, title, agent_id, jira }] }` and `POST /api/subtask-proposals/:id/dismiss`. Create is gated as above. `POST /api/subtask-proposals/:id/retry-jira`.
- `POST /api/tickets/:id/subtasks` for a hand-added subtask (same creation code, same Jira tick).
- `POST /api/tickets/:id/run-all` and `POST /api/tickets/:id/stop-all`.
- `GET /api/tickets/:id` gains `subtasks` (summary rows) and `subtask_cost`; board rows gain `subtask_counts`.

## Not in this slice

Nested subtasks; the agent creating subtasks without approval; changing the parent's status from its children; resuming the parent session with its children's results (the parent's agent can be run again by hand and read the Subtasks rows); updating or transitioning Jira issues from the board; a queue that survives a restart.

## Testing

Node: the tool is refused for non-root runs, for a subtask, when off, when one is pending, and with out-of-range items; creating makes board tickets with `parent_id`, the chosen agents and Backlog; a depth-2 attempt is refused; the Jira path with a fake fetch covers the Sub-task, Epic child and parent-is-sub-task cases, the assignee, a failure on one item leaving the board ticket and the others, retry never double-creating, and the sync-lock race (a sync apply during a create does not import a duplicate); create is refused for a run token and without the decide secret; Run all starts only Backlog subtasks with an agent, respects the limit, queues the rest and starts the next when one ends; Stop all; the done-notification fires once; cancel on Done and on delete; the v13 migration on a v12 database. Vitest: the card (ticks, edits, Jira tick hidden without a key, disabled without a token), the Subtasks section and its pills, the parent card counts. No real `claude` call anywhere in the build: runs use the fake CLI, Jira uses a fake fetch. One real Jira create is an optional last check and needs Chris's yes.

## Changes made while planning

The plan (`docs/superpowers/plans/2026-12-01-ticket-subtasks.md`) lists nine small deviations and why. The ones that change what Chris sees: the hand-added subtask route is behind the same app-window gate as Create; Retry Jira is in the Subtasks section; Run all moves each subtask it starts to In progress so a second click does not run it again; the concurrency limit counts only subtask runs.

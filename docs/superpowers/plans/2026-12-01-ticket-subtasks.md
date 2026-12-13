# Ticket subtasks, run in parallel: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let one ticket be split into subtasks, each its own board ticket with its own agent and its own run, so several agents work side by side. The agent on the parent proposes the split, Chris approves it, ticked subtasks can also be made as real Jira sub-tasks, and Run all starts the Backlog subtasks with a limit on how many go at once.

**Architecture:** A new column `tickets.parent_id` (schema v13) and a new table `subtask_proposals` hold the data. One module, `src/subtasks.js`, does the proposal, creation, Jira push, cancel and payload work in plain SQL. A second, `src/runner/subtask-queue.js`, holds the in-memory queue for Run all and starts the next subtask when a root run ends (it listens to the runner's existing `end` event). A new board tool `propose_subtasks` (MCP server, root runs only) calls `POST /api/delegate/subtasks`. Creating is a board route behind the same gate as a Fable decision (run tokens refused, decide secret in the app). Jira gets exactly one new write, `makeJiraCreator` in `src/jira/client.js` (create one issue under a parent), and `JiraSync.withCreateLock` makes the sync wait while a create is in flight so it cannot import a duplicate. The web adds `SubtasksCard.jsx` (the proposal), `SubtasksSection.jsx` (the parent's list) and small changes to the cards, the drawer and Settings.

**Tech Stack:** Node 22 (`node:test`, `node:sqlite`), zero-dependency server, React 19 + vitest.

Spec: `docs/superpowers/specs/2026-12-01-ticket-subtasks-design.md`.

Conventions for every task: work in a worktree (`git worktree add ../claude-board-wt-subtasks -b feat/ticket-subtasks`, then `ln -s /Users/chrisredgrave/Developer/claude-board/node_modules node_modules` and `ln -s /Users/chrisredgrave/Developer/claude-board/web/node_modules web/node_modules` inside it; git does not ignore a symlink, so add files by name and never `git add -A`). Write the failing test first, run it, then the code. Server tests: `node --no-warnings --test "test/<file>.test.js"`. Web tests: `rtk proxy npx vitest run --config web/vite.config.js <path>`. Use `rtk proxy grep` for grep (the rtk hook hides counts). Never a bare `git stash`; no `timeout` on macOS. Commits are signed (`-S`) and carry the trailer as a second `-m`: `git commit -S -m "<type>(subtasks): ..." -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"`. **No real `claude` call, no real Jira call and no model spend anywhere in this plan:** every run in a test is the fake CLI in `test/fixtures/fake-claude`, and every Jira call in a test goes through a fake `fetch` (`test/jira-fake.js`). The one optional real Jira create is in Task 12 and needs Chris's yes first.

**Schema version.** `SCHEMA_VERSION` goes from 12 to 13 in Task 1. No test in this plan hard-codes the number: they compare against the exported constant.

## Deviations from the spec

Nothing in the spec is impossible against the code on main today. The runner has no "run ended" hook, but it already emits an `event` with `kind: 'end'` from `finish()`, which is enough for the queue, so the runner itself is not changed for that. These points differ from, or go past, the spec, each for a reason:

1. **The hand-added subtask route is behind the decide gate too.** The spec gates Create (and the task brief adds Retry Jira), but `POST /api/tickets/:id/subtasks` runs the same Jira create. In the installed app the board token is readable by a shell an agent runs, so a gate on Create alone would leave a way to make Jira issues without the app window. `DECIDE_ROUTE` in `src/http.js` covers it, and the web sends it with `decideApi`.
2. **Retry Jira lives in the Subtasks section, not on the proposal card.** Once Create has run, the proposal is `created` and the card is gone, so the card cannot offer a retry. The failed items show on their rows in the Subtasks section with one Retry Jira button per proposal.
3. **Run all moves each subtask it starts from Backlog to In progress** (with a status event). The spec says Run all starts "Backlog subtasks that have an agent and no active run"; without the move, a finished subtask is still Backlog and the next Run all would run it again and spend money twice. A subtask waiting in the queue stays in Backlog.
4. **The `parallel_runs` limit counts running root runs on subtask tickets (any parent).** The spec says "at most N run at once" without saying what is counted. Ordinary tickets' runs do not use a slot.
5. **Jira creation happens inside the Create request**, one issue at a time, and the answer comes back when they are done (each Jira call has the 20 second timeout). The board tickets are made first, in one transaction, so a slow or failed Jira call never loses them. The card shows "Creating..." meanwhile.
6. **Create accepts hand-added items.** An entry with no `index` but a `title` (and optional `body`) is an extra subtask Chris typed into the card. The spec says he can add items by hand in the same card; this is how the route takes them.
7. **The all-done notice is checked when a ticket is moved to Done through `PATCH /api/tickets/:id`.** Board-made subtasks have `source = 'manual'`, which the Jira sync never moves, so that is the only road to Done.
8. **Dismiss leaves the parent's status alone** (only Create moves it from In Review back to In progress, as the spec says).
9. **Subtask tickets copy area and repo from the parent, as the spec says, and nothing else** (not priority, working folder, model or budget).

## File map

| File | Action | Responsibility |
|---|---|---|
| `src/db.js` | modify | `SCHEMA_VERSION` 13, `tickets.parent_id` and its index, `SUBTASK_PROPOSALS_DDL`, used by `SCHEMA` and `migrate` |
| `src/subtasks.js` | create | `SubtaskRefused`, `LIMITS`, store helpers, `createProposal`, `createSubtaskTicket`, `createFromProposal`, `addSubtask`, `retryJira`, `dismissProposal`, `cancelPendingProposal`, `describeProposal`, `listProposals`, `checkSubtasksDone`, `subtaskPayload`, `subtaskCounts` |
| `src/runner/subtask-queue.js` | create | `SubtaskQueue`: `runAll`, `stopAll`, `pump`, `isQueued`, `ids`, the in-memory queue |
| `src/jira/client.js` | modify | private `makeTransport` shared by `makeJiraClient` (GET only) and the new `makeJiraCreator` (one fixed POST), `textToAdf` |
| `src/jira/sync.js` | modify | `JiraSync.createIssue`, `writeStatus`, `withCreateLock`, and the poll waits for creates before it applies issues |
| `src/settings.js` | modify | `subtask_proposals` default `'1'`, `parallel_runs` default `'3'` |
| `src/runner/mcp-config.js` | modify | `SUBTASKS_TOOL` |
| `src/runner/args.js` | modify | `subtasks` option allows `propose_subtasks` |
| `src/runner/runner.js` | modify | `subtasksOn()`, passes `subtasks` to `buildArgs` and the prompt |
| `src/runner/mcp-server.js` | modify | the `propose_subtasks` tool, listed for root runs only |
| `src/runner/prompt.js` | modify | `SUBTASK_LINE`, first messages only |
| `src/http.js` | modify | `DECIDE_ROUTE` also covers create, retry-jira and hand-add |
| `src/api.js` | modify | `POST /api/delegate/subtasks`, `GET /api/subtask-proposals`, create / dismiss / retry-jira, `POST /api/tickets/:id/subtasks`, run-all, stop-all, setting validation, cancel on Done, the all-done check, payload fields |
| `server.js` | modify | builds the queue and passes it to `makeApi` |
| `test/fixtures/fake-claude` | modify | a `PROPOSE_SUBTASKS <json>` line calls the tool |
| `web/src/pages/board/SubtasksCard.jsx`, `SubtasksSection.jsx` | create | the proposal card and the parent's Subtasks section |
| `web/src/pages/board/TicketDrawer.jsx`, `Card.jsx`, `web/src/pages/Settings.jsx` | modify | cards, section, "Subtask of #N", counts, Settings |
| `README.md` | modify | a "Subtasks" section, the Jira sentence, the safety list, the layout |
| tests | create | `test/jira-fake.js`, `test/subtask-helpers.js` (helpers, not suites), `test/subtask-schema.test.js`, `jira-create.test.js`, `jira-create-sync.test.js`, `subtask-propose.test.js`, `subtask-mcp.test.js`, `subtask-e2e.test.js`, `subtask-create.test.js`, `subtask-decide-secret.test.js`, `subtask-cancel.test.js`, `subtask-queue.test.js`, `subtask-payloads.test.js`, `subtask-prompt.test.js`, and the web tests `SubtasksCard.test.jsx`, `SubtasksSection.test.jsx`, `Card.subtasks.test.jsx`, `TicketDrawer.subtasks.test.jsx`, `web/src/pages/Settings.subtasks.test.jsx` |

Existing tests that change: `test/runner.test.js` (two `allowedTools` lines, Task 4), `test/fable-mcp.test.js` (one tool list, Task 4), `test/helpers.js` and `test/http.test.js` (Task 8).

---

### Task 1: Schema v13, settings and the store helpers

**Files:**
- Modify: `src/db.js`, `src/settings.js`, `src/api.js`
- Create: `src/subtasks.js`
- Test: `test/subtask-schema.test.js`

- [ ] **Step 1: Write the failing tests**

```js
// test/subtask-schema.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openDb, initDb, run, get, SCHEMA_VERSION } from '../src/db.js';
import { getSetting } from '../src/settings.js';
import { pendingProposal, proposalsFor, parseItems } from '../src/subtasks.js';
import { testApp } from './helpers.js';

const ticket = (d, title = 't', parent = null) => Number(run(d, 'INSERT INTO tickets (title, parent_id) VALUES (?, ?)', title, parent).lastInsertRowid);
const propose = (d, ticketId, status = 'pending', items = '[]') => Number(run(d, 'INSERT INTO subtask_proposals (ticket_id, status, items) VALUES (?, ?, ?)', ticketId, status, items).lastInsertRowid);
const columns = (d, t) => d.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const indexes = (d) => d.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);

test('the proposals table has the spec columns and its defaults', () => {
  const d = openDb(':memory:');
  assert.deepEqual(columns(d, 'subtask_proposals'), ['id', 'ticket_id', 'run_id', 'agent_id', 'status', 'items', 'created_at', 'decided_at']);
  const row = get(d, 'SELECT * FROM subtask_proposals WHERE id = ?', propose(d, ticket(d)));
  assert.deepEqual([row.status, row.items, row.decided_at, row.run_id, row.agent_id], ['pending', '[]', '', null, null]);
  assert.match(row.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
});

test('only the four statuses are accepted, and one pending proposal per ticket', () => {
  const d = openDb(':memory:');
  const a = ticket(d, 'a'); const b = ticket(d, 'b');
  assert.throws(() => propose(d, a, 'maybe'), /CHECK/);
  for (const s of ['created', 'dismissed', 'cancelled']) assert.doesNotThrow(() => propose(d, a, s));
  const first = propose(d, a);
  assert.throws(() => propose(d, a), /UNIQUE/);
  propose(d, b); // another ticket has its own
  run(d, "UPDATE subtask_proposals SET status = 'dismissed' WHERE id = ?", first);
  propose(d, a); // the old one is decided, so a new one may be pending
  assert.equal(get(d, "SELECT count(*) n FROM subtask_proposals WHERE ticket_id = ? AND status = 'pending'", a).n, 1);
});

test('proposals go with their ticket and survive their agent', () => {
  const d = openDb(':memory:');
  run(d, "INSERT INTO agents (name) VALUES ('Boss')");
  const t = ticket(d);
  const id = propose(d, t);
  run(d, 'UPDATE subtask_proposals SET agent_id = 1 WHERE id = ?', id);
  run(d, 'DELETE FROM agents WHERE id = 1');
  assert.equal(get(d, 'SELECT agent_id FROM subtask_proposals WHERE id = ?', id).agent_id, null);
  run(d, 'DELETE FROM tickets WHERE id = ?', t);
  assert.equal(get(d, 'SELECT count(*) n FROM subtask_proposals').n, 0);
});

test('tickets.parent_id is empty by default, indexed, and deleting a parent keeps its subtasks as ordinary tickets', () => {
  const d = openDb(':memory:');
  const parent = ticket(d, 'parent');
  const child = ticket(d, 'child', parent);
  assert.equal(get(d, 'SELECT parent_id FROM tickets WHERE id = ?', parent).parent_id, null);
  assert.ok(columns(d, 'tickets').includes('parent_id') && indexes(d).includes('tickets_parent'));
  run(d, 'DELETE FROM tickets WHERE id = ?', parent);
  assert.deepEqual({ ...get(d, 'SELECT id, parent_id FROM tickets WHERE id = ?', child) }, { id: child, parent_id: null });
});

test('a v12 database gains parent_id, its index and the proposals table in place, keeping its rows', () => {
  const d = new DatabaseSync(':memory:');
  d.exec('PRAGMA foreign_keys = ON;');
  d.exec(`CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'backlog');
    INSERT INTO tickets (title) VALUES ('kept'); PRAGMA user_version = 12;`);
  initDb(d);
  assert.ok(columns(d, 'tickets').includes('parent_id'));
  const fk = d.prepare('PRAGMA foreign_key_list(tickets)').all().find((f) => f.from === 'parent_id');
  assert.deepEqual([fk.table, fk.on_delete], ['tickets', 'SET NULL']);
  assert.ok(indexes(d).includes('tickets_parent') && indexes(d).includes('subtask_proposals_one_pending') && indexes(d).includes('subtask_proposals_ticket'));
  assert.equal(get(d, "SELECT title FROM tickets WHERE title = 'kept'").title, 'kept');
  assert.equal(d.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  const child = ticket(d, 'child', 1);
  run(d, 'DELETE FROM tickets WHERE id = 1');
  assert.equal(get(d, 'SELECT parent_id FROM tickets WHERE id = ?', child).parent_id, null);
  initDb(d); // a second open adds nothing and loses nothing
  assert.equal(get(d, 'SELECT count(*) n FROM tickets').n, 1);
});

test('settings: subtask_proposals defaults to 1 and parallel_runs to 3, and both are validated', async () => {
  assert.equal(getSetting(openDb(':memory:'), 'subtask_proposals'), '1');
  const { api } = testApp();
  const s = await api('GET', '/api/settings', {}, {});
  assert.deepEqual([s.subtask_proposals, s.parallel_runs], ['1', '3']);
  assert.equal((await api('PATCH', '/api/settings', {}, { subtask_proposals: '0' })).subtask_proposals, '0');
  for (const bad of ['yes', '', '2', 'true']) await assert.rejects(api('PATCH', '/api/settings', {}, { subtask_proposals: bad }), /subtask_proposals must be 0 or 1/);
  for (const good of ['1', '5', '8']) assert.equal((await api('PATCH', '/api/settings', {}, { parallel_runs: good })).parallel_runs, good);
  for (const bad of ['0', '9', 'abc', '2.5', '']) await assert.rejects(api('PATCH', '/api/settings', {}, { parallel_runs: bad }), /parallel_runs must be 1 to 8/);
  assert.equal((await api('GET', '/api/settings', {}, {})).parallel_runs, '8', 'a refused value changes nothing');
});

test('parent_id cannot be set through the ticket API', async () => {
  const { api } = testApp();
  const p = await api('POST', '/api/tickets', {}, { title: 'p', area: 'work' });
  const c = await api('POST', '/api/tickets', {}, { title: 'c', area: 'work', parent_id: p.id });
  assert.equal(c.parent_id, null);
  const patched = await api('PATCH', `/api/tickets/${c.id}`, {}, { parent_id: p.id, title: 'c2' });
  assert.deepEqual([patched.parent_id, patched.title], [null, 'c2']);
});

test('store helpers: the pending row, newest-first history, and tolerant item parsing', () => {
  const d = openDb(':memory:');
  const a = ticket(d, 'a');
  assert.equal(pendingProposal(d, a), null);
  const old = propose(d, a, 'dismissed');
  const now = propose(d, a, 'pending', JSON.stringify([{ title: 'x' }]));
  assert.equal(pendingProposal(d, a).id, now);
  assert.deepEqual(proposalsFor(d, a).map((r) => r.id), [now, old]);
  assert.deepEqual(proposalsFor(d, 999), []);
  assert.deepEqual(parseItems(pendingProposal(d, a)), [{ title: 'x' }]);
  assert.deepEqual([parseItems({ items: 'not json' }), parseItems({ items: '{"a":1}' })], [[], []]);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/subtask-schema.test.js`
Expected: FAIL, `Cannot find module '../src/subtasks.js'`.

- [ ] **Step 3: Change `src/db.js`**

Replace `export const SCHEMA_VERSION = 12;` with:

```js
export const SCHEMA_VERSION = 13;

// An agent's proposal to split a ticket into subtasks, and what Chris did with it. One pending row per ticket.
// items is a JSON array: { title, body, agent_id, reason, jira } and, once created, { ticket_id, jira_key, jira_error }.
export const SUBTASK_PROPOSALS_DDL = `
CREATE TABLE IF NOT EXISTS subtask_proposals (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  run_id INTEGER,                                 -- the root run that proposed (NULL for a subtask added by hand)
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'created', 'dismissed', 'cancelled')),
  items TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS subtask_proposals_ticket ON subtask_proposals (ticket_id);
CREATE UNIQUE INDEX IF NOT EXISTS subtask_proposals_one_pending ON subtask_proposals (ticket_id) WHERE status = 'pending';
`;
```

In the `tickets` table text inside `SCHEMA`, add this line directly above the line that starts `  created_at TEXT NOT NULL DEFAULT (datetime('now')),` and follows `archived_at` (the `tickets` one, not the one in another table):

```
  parent_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL, -- v13: the ticket this is a subtask of. Depth is one: a subtask has no subtasks (enforced in src/subtasks.js)
```

Directly under the line `CREATE UNIQUE INDEX IF NOT EXISTS tickets_source_ref ON tickets(source, source_ref) WHERE source_ref <> '';` add:

```
CREATE INDEX IF NOT EXISTS tickets_parent ON tickets(parent_id);
```

Replace the last line of `SCHEMA`, ``${MODEL_REQUESTS_DDL}`;``, with:

```
${MODEL_REQUESTS_DDL}${SUBTASK_PROPOSALS_DDL}`;
```

In `migrate`, directly under the line `      add('archived_at', "TEXT NOT NULL DEFAULT ''");   // v11: archived from Done; the board and Home skip it` add:

```js
      add('parent_id', 'INTEGER REFERENCES tickets(id) ON DELETE SET NULL'); // v13: SQLite allows a REFERENCES column here because its default is NULL
```

and directly under the line `    db.exec(MODEL_REQUESTS_DDL); // v12: ...` add:

```js
    db.exec(SUBTASK_PROPOSALS_DDL); // v13: the same statements SCHEMA runs; the tickets_parent index comes from SCHEMA, which runs after migrate
```

- [ ] **Step 4: Settings and validation**

`src/settings.js`: add these two lines directly above the line that starts `  links_pr_poll_min: '10',`:

```js
  subtask_proposals: '1',           // '1' lets agents propose splitting a ticket into subtasks (Chris approves every split); '0' makes the tool refuse
  parallel_runs: '3',               // subtask runs that go at once (1 to 8); the rest of Run all waits in a queue
```

`src/api.js`: add these two lines directly under the line `      if (k === 'fable_requests' && !['0', '1'].includes(s)) throw new HttpError(400, 'fable_requests must be 0 or 1');`:

```js
      if (k === 'subtask_proposals' && !['0', '1'].includes(s)) throw new HttpError(400, 'subtask_proposals must be 0 or 1');
      if (k === 'parallel_runs' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 8)) throw new HttpError(400, 'parallel_runs must be 1 to 8');
```

- [ ] **Step 5: Create `src/subtasks.js`**

```js
// Subtasks: an agent proposes a split, Chris decides, the board makes the tickets (and, when he asks, the Jira sub-tasks).
// Plain SQL and no model. Spec: docs/superpowers/specs/2026-12-01-ticket-subtasks-design.md.
import { all, get } from './db.js';

// status is the HTTP status the API answers with.
export class SubtaskRefused extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

export const LIMITS = { items: 8, title: { min: 3, max: 140 }, body: 4000, reason: 400, create: 12 };

export const pendingProposal = (db, ticketId) => get(db, "SELECT * FROM subtask_proposals WHERE ticket_id = ? AND status = 'pending'", ticketId) ?? null;
export const proposalsFor = (db, ticketId) => all(db, 'SELECT * FROM subtask_proposals WHERE ticket_id = ? ORDER BY id DESC', ticketId);
export function parseItems(row) {
  try { const v = JSON.parse(row.items); return Array.isArray(v) ? v : []; } catch { return []; }
}
```

- [ ] **Step 6: Run to confirm it passes, and that the version tests still agree**

Run: `node --no-warnings --test test/subtask-schema.test.js test/db.test.js test/settings.test.js test/fable-schema.test.js test/agents.test.js`
Expected: PASS (8 tests in the new file; the older files compare with the exported `SCHEMA_VERSION` and `settings.test.js` compares the key list with `SETTING_DEFAULTS`, so neither breaks).

- [ ] **Step 7: Commit**

```bash
git add src/db.js src/settings.js src/api.js src/subtasks.js test/subtask-schema.test.js
git commit -S -m "feat(subtasks): schema v13 with parent_id and subtask_proposals, two settings" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 2: The narrow Jira create call

**Files:**
- Modify: `src/jira/client.js`
- Create: `test/jira-fake.js`
- Test: `test/jira-create.test.js`

The client stays GET-only to callers. Its checks (origin, no redirects, timeout, token redaction) move into a private `makeTransport`; `makeJiraClient` uses it for GET, and the new `makeJiraCreator` uses it for reads of the parent and the project and for one fixed POST to `/rest/api/3/issue`. Nothing exports a general request.

- [ ] **Step 1: The shared fake Jira (not a test suite)**

```js
// test/jira-fake.js: a fake fetch and fixtures for Jira tests. Nothing here touches the network.
import { DatabaseSync } from 'node:sqlite';
import { initDb, run } from '../src/db.js';

export const SITE = 'https://acme.atlassian.net';
export const TOKEN = 'ATATT-test-token-value';
export const NOW_MS = Date.parse('2026-12-01T12:00:00Z');
export const ME = { accountId: 'me', displayName: 'Chris' };

export const reply = (body, { status = 200, headers = {} } = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) });
export const fakeSecrets = (token) => ({ available: true, store: new Map(token ? [['jira_token', token]] : []), async get(k) { return this.store.get(k) || ''; }, async set(k, v) { this.store.set(k, v); }, async del(k) { this.store.delete(k); } });
export const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A database with the Jira settings written (empty strings stay empty: they are rows, not defaults).
export function freshDb({ site = SITE, email = 'chris@example.com' } = {}) {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db);
  run(db, "INSERT INTO settings (key, value) VALUES ('jira_base_url', ?), ('jira_email', ?)", site, email);
  return db;
}

// routes: { 'GET /path' | 'POST /path' | '/path': body | { __status, __body } | (entry) => body }. Read live, so a test can change it mid-way.
// Every request is logged as { method, path, query, body, auth, redirect, contentType }. A POST that answers a body answers 201.
export function jiraFetch(routes = {}, log = []) {
  return async (url, init) => {
    const table = { '/rest/api/3/myself': ME, '/rest/api/3/search/jql': { issues: [] }, ...routes };
    const u = new URL(url);
    const entry = { method: init.method, path: u.pathname, query: Object.fromEntries(u.searchParams), body: init.body ? JSON.parse(init.body) : null, auth: init.headers.authorization, redirect: init.redirect, contentType: init.headers['content-type'] ?? null };
    log.push(entry);
    let r = table[`${init.method} ${u.pathname}`] ?? table[u.pathname];
    if (typeof r === 'function') r = await r(entry);
    if (r === undefined) return reply({ errorMessages: [`unstubbed ${init.method} ${u.pathname}`] }, { status: 404 });
    if (r && r.__status) return reply(r.__body ?? {}, { status: r.__status });
    return reply(r, { status: init.method === 'POST' ? 201 : 200 });
  };
}

export const PROJECT = { issueTypes: [
  { id: '10000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
  { id: '10001', name: 'Task', subtask: false, hierarchyLevel: 0 },
  { id: '10002', name: 'Story', subtask: false, hierarchyLevel: 0 },
  { id: '10003', name: 'Sub-task', subtask: true, hierarchyLevel: -1 },
] };
export const parentIssue = (key, typeName = 'Story', subtask = false) => ({ key, fields: { issuetype: { id: '10002', name: typeName, subtask }, project: { key: key.split('-')[0] } } });

// AC-10 is a Story, AC-20 an Epic, AC-30 a Jira sub-task. The POST makes AC-900, AC-901... (next.n counts up on each success).
export function standardRoutes(next = { n: 900 }) {
  return {
    'GET /rest/api/3/issue/AC-10': parentIssue('AC-10', 'Story'),
    'GET /rest/api/3/issue/AC-20': parentIssue('AC-20', 'Epic'),
    'GET /rest/api/3/issue/AC-30': parentIssue('AC-30', 'Sub-task', true),
    'GET /rest/api/3/project/AC': PROJECT,
    'POST /rest/api/3/issue': () => ({ id: String(next.n), key: `AC-${next.n++}` }),
  };
}

// An issue as the assigned-to-me search returns it.
export const issueRow = (key, over = {}) => ({ key, fields: { summary: `Summary ${key}`, description: null, status: { name: 'To Do', statusCategory: { key: 'new' } }, priority: { name: 'Medium' },
  issuetype: { name: 'Sub-task' }, labels: [], assignee: ME, updated: '2026-12-01T10:00:00.000+0000', ...over } });
```

- [ ] **Step 2: Write the failing tests**

```js
// test/jira-create.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeJiraClient, makeJiraCreator, textToAdf, JiraError } from '../src/jira/client.js';
import { SITE, TOKEN, jiraFetch, standardRoutes, PROJECT, parentIssue } from './jira-fake.js';

const make = (routes, log = []) => makeJiraCreator({ baseUrl: SITE, email: 'c@x.com', token: TOKEN, fetchImpl: jiraFetch(routes, log) });
const ARGS = { parentKey: 'AC-10', summary: 'Write the loader', description: 'Load the file.\n\nDone when counts match.', assigneeAccountId: 'me' };
const para = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

test('a Story parent gets the sub-task type: parent read, project read, then one POST with the fixed fields', async () => {
  const log = [];
  const create = make(standardRoutes(), log);
  assert.deepEqual(await create(ARGS), { key: 'AC-900', type: 'Sub-task' });
  assert.deepEqual(log.map((l) => `${l.method} ${l.path}`), ['GET /rest/api/3/issue/AC-10', 'GET /rest/api/3/project/AC', 'POST /rest/api/3/issue']);
  assert.deepEqual(log[0].query, { fields: 'issuetype,project' });
  const post = log[2];
  assert.deepEqual(post.body, { fields: { project: { key: 'AC' }, parent: { key: 'AC-10' }, issuetype: { id: '10003' }, summary: 'Write the loader', assignee: { accountId: 'me' },
    description: { type: 'doc', version: 1, content: [para('Load the file.'), para('Done when counts match.')] } } });
  assert.deepEqual([post.redirect, post.contentType, post.auth], ['error', 'application/json', `Basic ${Buffer.from(`c@x.com:${TOKEN}`).toString('base64')}`]);
  assert.ok(log.every((l) => l.auth === post.auth));
});

test('the sub-task type is found by its subtask flag, not by name', async () => {
  const log = [];
  const types = [{ id: '1', name: 'Story', subtask: false, hierarchyLevel: 0 }, { id: '7', name: 'Mini job', subtask: true, hierarchyLevel: -1 }];
  const out = await make({ ...standardRoutes(), 'GET /rest/api/3/project/AC': { issueTypes: types } }, log)(ARGS);
  assert.deepEqual([out.type, log[2].body.fields.issuetype.id], ['Mini job', '7']);
});

test('an Epic parent (by name, or by level 1) gets the standard Task type, never a sub-task', async () => {
  const log = [];
  assert.equal((await make(standardRoutes(), log)({ ...ARGS, parentKey: 'AC-20' })).type, 'Task');
  assert.deepEqual([log[2].body.fields.issuetype.id, log[2].body.fields.parent.key], ['10001', 'AC-20']);
  // renamed Epic, found by its level; no type called Task, so the first standard type is used
  const routes = { ...standardRoutes(), 'GET /rest/api/3/issue/AC-21': { key: 'AC-21', fields: { issuetype: { id: '9', name: 'Initiative', subtask: false, hierarchyLevel: 1 }, project: { key: 'AC' } } },
    'GET /rest/api/3/project/AC': { issueTypes: [{ id: '9', name: 'Initiative', subtask: false, hierarchyLevel: 1 }, { id: '4', name: 'Chore', subtask: false, hierarchyLevel: 0 }, { id: '5', name: 'Mini', subtask: true, hierarchyLevel: -1 }] } };
  const log2 = [];
  assert.equal((await make(routes, log2)({ ...ARGS, parentKey: 'AC-21' })).type, 'Chore');
  assert.equal(log2[2].body.fields.issuetype.id, '4');
});

test('a Jira sub-task parent is refused before anything is written', async () => {
  const log = [];
  await assert.rejects(make(standardRoutes(), log)({ ...ARGS, parentKey: 'AC-30' }), (e) => e instanceof JiraError && /a Jira sub-task cannot have sub-tasks/.test(e.message));
  assert.deepEqual(log.map((l) => l.method), ['GET']);
});

test('a project with no suitable type is refused, with a plain message, and nothing is written', async () => {
  const log = [];
  const noSub = { ...standardRoutes(), 'GET /rest/api/3/project/AC': { issueTypes: [{ id: '1', name: 'Task', subtask: false, hierarchyLevel: 0 }] } };
  await assert.rejects(make(noSub, log)(ARGS), /project AC has no sub-task type/);
  const noPlain = { ...standardRoutes(), 'GET /rest/api/3/project/AC': { issueTypes: [{ id: '3', name: 'Epic', subtask: false, hierarchyLevel: 1 }] } };
  await assert.rejects(make(noPlain, log)({ ...ARGS, parentKey: 'AC-20' }), /project AC has no standard task type/);
  assert.equal(log.some((l) => l.method === 'POST'), false);
});

test('the summary is one line of at most 255 characters; a blank body sends no description; single newlines are line breaks', async () => {
  const log = [];
  const create = make(standardRoutes(), log);
  await create({ ...ARGS, summary: `  ${'a b\n'.repeat(120)}  `, description: '   ' });
  const f = log.find((l) => l.method === 'POST').body.fields;
  assert.ok(f.summary.length === 255 && !/\n/.test(f.summary));
  assert.equal('description' in f, false);
  await create({ ...ARGS, description: 'one\ntwo' });
  assert.deepEqual(log.filter((l) => l.method === 'POST')[1].body.fields.description.content, [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }, { type: 'hardBreak' }, { type: 'text', text: 'two' }] }]);
});

test('errors become JiraError without the token; 401/403 carry code auth; a reply with no key is an error', async () => {
  const failing = (post) => make({ ...standardRoutes(), 'POST /rest/api/3/issue': post });
  await assert.rejects(failing({ __status: 400, __body: { errors: { summary: `bad ${TOKEN}` } } })(ARGS), (e) => e.status === 400 && /jira http 400: bad \[redacted\]/.test(e.message) && !e.message.includes(TOKEN));
  await assert.rejects(failing({ __status: 403, __body: { errorMessages: ['no permission'] } })(ARGS), (e) => e.status === 403 && e.code === 'auth');
  await assert.rejects(failing({ id: '1' })(ARGS), /did not return the new issue key/);
  const down = makeJiraCreator({ baseUrl: SITE, email: 'c@x.com', token: TOKEN, fetchImpl: async () => { throw new Error(`ECONNRESET ${TOKEN}`); } });
  await assert.rejects(down(ARGS), (e) => /unreachable/.test(e.message) && !e.message.includes(TOKEN));
});

test('bad inputs are refused before any request is made', async () => {
  const log = [];
  const create = make(standardRoutes(), log);
  await assert.rejects(create({ ...ARGS, parentKey: 'not a key' }), /not a Jira key/);
  await assert.rejects(create({ ...ARGS, parentKey: '../../admin' }), /not a Jira key/);
  await assert.rejects(create({ ...ARGS, summary: '  ' }), /needs a summary/);
  await assert.rejects(create({ ...ARGS, assigneeAccountId: '' }), /who you are/);
  assert.equal(log.length, 0);
  assert.throws(() => makeJiraCreator({ baseUrl: 'http://acme.atlassian.net', email: 'c@x.com', token: TOKEN }), /https/);
  assert.throws(() => makeJiraCreator({ baseUrl: SITE, email: '', token: TOKEN }), /email/);
});

test('the only write in the client is the one POST to /rest/api/3/issue; makeJiraClient still only reads', async () => {
  const src = fs.readFileSync(new URL('../src/jira/client.js', import.meta.url), 'utf8');
  assert.equal((src.match(/'POST'/g) || []).length, 1);
  assert.equal(/'(PUT|PATCH|DELETE)'/.test(src), false);
  assert.ok(src.includes("send('POST', '/rest/api/3/issue'"));
  const log = [];
  const get = makeJiraClient({ baseUrl: SITE, email: 'c@x.com', token: TOKEN, fetchImpl: jiraFetch({ '/rest/api/3/issue': { ok: true } }, log) });
  await get('/rest/api/3/issue');
  assert.deepEqual(log.map((l) => l.method), ['GET']);
  assert.equal(parentIssue('AC-1').fields.project.key, 'AC'); assert.ok(PROJECT.issueTypes.length);
});

test('textToAdf: blank gives null, blank lines split paragraphs, CRLF is read as newlines', () => {
  assert.equal(textToAdf(''), null);
  assert.equal(textToAdf(undefined), null);
  assert.deepEqual(textToAdf('a\r\n\r\nb'), { type: 'doc', version: 1, content: [para('a'), para('b')] });
});
```

- [ ] **Step 3: Run to confirm it fails**

Run: `node --no-warnings --test test/jira-create.test.js`
Expected: FAIL, `The requested module '../src/jira/client.js' does not provide an export named 'makeJiraCreator'`.

- [ ] **Step 4: Replace `src/jira/client.js` with this**

```js
export class JiraError extends Error {
  constructor(message, { status = 0, retryAfter = 0, code = '' } = {}) { super(message); this.status = status; this.retryAfter = retryAfter; this.code = code; }
}

// One connection to one Jira Cloud site: Basic auth (email:token), every request on the site's origin, redirects refused, a 20 second
// timeout, the token redacted from every error. Not exported: makeJiraClient hands out GET only and makeJiraCreator one fixed POST,
// so no caller can reach a general write.
function makeTransport({ baseUrl, email, token, fetchImpl = fetch }) {
  let origin;
  try { const u = new URL(baseUrl); if (u.protocol !== 'https:') throw 0; origin = u.origin; } catch { throw new Error('jira site must be an https:// URL'); }
  if (typeof email !== 'string' || !email.includes('@')) throw new Error('jira email required');
  if (typeof token !== 'string' || token.length < 8 || !/^[\x21-\x7e]+$/.test(token)) throw new Error('jira token must be at least 8 printable characters without spaces');
  const auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
  const redact = (s) => String(s).split(token).join('[redacted]');
  return async function send(method, path, query = {}, body = undefined) {
    if (typeof path !== 'string' || !path.startsWith('/')) throw new JiraError('jira path must start with /');
    const url = new URL(path, origin); // '//evil.example/x' resolves to another origin and is refused below
    if (url.origin !== origin) throw new JiraError('refusing to leave the jira site');
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    const headers = { authorization: auth, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
    let res;
    try { res = await fetchImpl(url, { method, redirect: 'error', headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) }); }
    catch (e) { throw new JiraError(`jira unreachable: ${redact(e.cause?.code || e.message)}`); }
    if (res.status === 429) throw new JiraError('jira rate limit', { status: 429, retryAfter: Math.min(Math.max(Number(res.headers.get('retry-after')) || 60, 1), 3600) });
    if (!res.ok) {
      let detail = '';
      try { const b = await res.json(); detail = [...(b.errorMessages || []), ...Object.values(b.errors || {})].map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('; '); } catch { /* no body */ }
      throw new JiraError(`jira http ${res.status}${detail ? `: ${redact(detail)}` : ''}`, { status: res.status, code: res.status === 401 || res.status === 403 ? 'auth' : '' });
    }
    try { return await res.json(); } catch { throw new JiraError('jira sent non-JSON'); }
  };
}

// get(path, query) against one Jira Cloud site. GET only.
export function makeJiraClient(opts) {
  const send = makeTransport(opts);
  return (path, query = {}) => send('GET', path, query);
}

const KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const isEpicType = (t) => String(t?.name ?? '').toLowerCase() === 'epic' || t?.hierarchyLevel === 1;
// The project's everyday task type: not a sub-task, not above task level. A type called Task wins; otherwise the first one.
const standardType = (types) => { const plain = types.filter((t) => !t.subtask && !(t.hierarchyLevel > 0)); return plain.find((t) => /^task$/i.test(String(t.name))) || plain[0]; };

// Plain text as an Atlassian document: blank lines separate paragraphs, a single newline is a line break. Blank text gives null.
export function textToAdf(text) {
  const paragraphs = String(text ?? '').replace(/\r\n?/g, '\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (!paragraphs.length) return null;
  return { type: 'doc', version: 1, content: paragraphs.map((p) => ({ type: 'paragraph', content: p.split('\n').flatMap((line, i) => [...(i ? [{ type: 'hardBreak' }] : []), { type: 'text', text: line.trimEnd() }]) })) };
}

// The one write this app makes to Jira: a new issue under a parent. It cannot update, transition, comment on or delete anything: the
// only POST is to /rest/api/3/issue, on the site's own origin, with the fields built below. The type is found by Jira's `subtask` flag,
// not by name, because sites rename them. An Epic parent gets a standard task as its child; a Jira sub-task cannot be a parent.
export function makeJiraCreator(opts) {
  const send = makeTransport(opts);
  return async function createIssue({ parentKey, summary, description = '', assigneeAccountId }) {
    if (!KEY.test(String(parentKey))) throw new JiraError('the parent is not a Jira key');
    const title = String(summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 255);
    if (!title) throw new JiraError('a Jira issue needs a summary');
    if (typeof assigneeAccountId !== 'string' || !assigneeAccountId) throw new JiraError('Jira did not say who you are; sync Jira first');
    const parent = await send('GET', `/rest/api/3/issue/${encodeURIComponent(parentKey)}`, { fields: 'issuetype,project' });
    const parentType = parent.fields?.issuetype;
    const projectKey = parent.fields?.project?.key;
    if (!parentType || !projectKey) throw new JiraError(`jira did not return the type or project of ${parentKey}`);
    if (parentType.subtask) throw new JiraError('a Jira sub-task cannot have sub-tasks');
    const project = await send('GET', `/rest/api/3/project/${encodeURIComponent(projectKey)}`);
    const types = Array.isArray(project.issueTypes) ? project.issueTypes : [];
    const epic = isEpicType(parentType);
    const kind = epic ? standardType(types) : types.find((t) => t.subtask);
    if (!kind) throw new JiraError(`project ${projectKey} has no ${epic ? 'standard task' : 'sub-task'} type`);
    const fields = { project: { key: projectKey }, parent: { key: parentKey }, issuetype: { id: String(kind.id) }, summary: title, assignee: { accountId: assigneeAccountId } };
    const doc = textToAdf(description);
    if (doc) fields.description = doc;
    const made = await send('POST', '/rest/api/3/issue', {}, { fields });
    if (!made || !KEY.test(String(made.key))) throw new JiraError('jira did not return the new issue key');
    return { key: made.key, type: kind.name || '' };
  };
}
```

- [ ] **Step 5: Run to confirm it passes, plus every Jira test that uses the client**

Run: `node --no-warnings --test test/jira-create.test.js test/jira-client.test.js test/jira-sync.test.js test/jira-loop.test.js test/jira-track.test.js test/jira-reject.test.js test/jira-map.test.js`
Expected: PASS (10 new tests; the older Jira files are unchanged behaviour: `makeJiraClient` still sends `GET` with `redirect: 'error'`, Basic auth and `accept`).

- [ ] **Step 6: Commit**

```bash
git add src/jira/client.js test/jira-fake.js test/jira-create.test.js
git commit -S -m "feat(subtasks): one narrow Jira write, create a sub-task or an epic child" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The create lock and the sync deferral

**Files:**
- Modify: `src/jira/sync.js`
- Test: `test/jira-create-sync.test.js`

The race: a poll could fetch the assigned issues after Jira made the new issue but before the board stored the key on its ticket, and then import it as a new ticket in the From Jira lane. `applyIssues` runs synchronously straight after the paging loop, so the fix is one `await` before it: the poll waits until no create is running or queued. Creates run one at a time through `withCreateLock`, and the callback stores the key before the lock opens.

- [ ] **Step 1: Write the failing tests**

```js
// test/jira-create-sync.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, get } from '../src/db.js';
import { JiraSync } from '../src/jira/sync.js';
import { SITE, TOKEN, NOW_MS, freshDb, fakeSecrets, jiraFetch, standardRoutes, issueRow, deferred, sleep } from './jira-fake.js';

const ARGS = { parentKey: 'AC-10', summary: 'Write the loader', description: 'Load it.' };
const syncOf = (db, routes, log = [], token = TOKEN) => new JiraSync({ db, secrets: fakeSecrets(token), fetchImpl: jiraFetch(routes, log), now: () => NOW_MS });

test('createIssue assigns the new issue to the token owner and asks /myself only once', async () => {
  const log = [];
  const sync = syncOf(freshDb(), standardRoutes(), log);
  assert.deepEqual(await sync.createIssue(ARGS), { key: 'AC-900', type: 'Sub-task' });
  assert.deepEqual(await sync.createIssue(ARGS), { key: 'AC-901', type: 'Sub-task' });
  const posts = log.filter((l) => l.method === 'POST');
  assert.deepEqual(posts.map((p) => p.body.fields.assignee.accountId), ['me', 'me']);
  assert.equal(log.filter((l) => l.path === '/rest/api/3/myself').length, 1);
  assert.ok(log.every((l) => l.path.startsWith('/rest/api/3/')));
});

test('createIssue refuses when Jira is not set up, and makes no call', async () => {
  const log = [];
  await assert.rejects(syncOf(freshDb(), standardRoutes(), log, '').createIssue(ARGS), /set up Jira in Settings first/);
  await assert.rejects(syncOf(freshDb({ email: '' }), standardRoutes(), log).createIssue(ARGS), /set up Jira in Settings first/);
  assert.equal(log.length, 0);
});

test('writeStatus says what is missing, in plain words, and turns ok once a poll has seen the token', async () => {
  assert.deepEqual(syncOf(freshDb({ site: '' }), {}).writeStatus(), { ok: false, reason: 'Set the Jira site in Settings.' });
  assert.deepEqual(syncOf(freshDb({ email: '' }), {}).writeStatus(), { ok: false, reason: 'Set your Jira email in Settings.' });
  const sync = syncOf(freshDb(), {});
  assert.deepEqual(sync.writeStatus(), { ok: false, reason: 'Add a Jira API token in Settings.' });
  await sync.poll();
  assert.deepEqual(sync.writeStatus(), { ok: true, reason: '' });
});

test('withCreateLock runs creates one at a time in order, returns the value, and opens again after a throw', async () => {
  const sync = syncOf(freshDb(), {});
  const order = [];
  const gate = deferred();
  const first = sync.withCreateLock(async () => { order.push('first start'); await gate.promise; order.push('first end'); return 'one'; });
  const second = sync.withCreateLock(async () => { order.push('second start'); return 'two'; });
  await sleep(20);
  assert.deepEqual(order, ['first start'], 'the second waits its turn');
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), ['one', 'two']);
  assert.deepEqual(order, ['first start', 'first end', 'second start']);
  await assert.rejects(sync.withCreateLock(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await sync.withCreateLock(async () => 'after'), 'after');
  assert.equal(sync.creating, 0);
});

// The board makes its ticket first (no key), then creates the issue and stores the key. The search already shows the new issue.
function raceSetup() {
  const db = freshDb();
  const parent = Number(run(db, "INSERT INTO tickets (title, jira_key) VALUES ('Parent', 'AC-10')").lastInsertRowid);
  const sub = Number(run(db, "INSERT INTO tickets (title, parent_id, source) VALUES ('Sub', ?, 'manual')", parent).lastInsertRowid);
  const gate = deferred();
  const routes = { ...standardRoutes(), 'POST /rest/api/3/issue': async () => { await gate.promise; return { id: '900', key: 'AC-900' }; },
    '/rest/api/3/search/jql': (req) => (req.query.jql.startsWith('key in') ? { issues: [] } : { issues: [issueRow('AC-900')] }) };
  const sync = syncOf(db, routes);
  const create = async () => { const made = await sync.createIssue(ARGS); run(db, 'UPDATE tickets SET jira_key = ? WHERE id = ?', made.key, sub); return made; };
  return { db, sub, gate, sync, create };
}

test('a poll that runs while a create is in flight waits for it, so the issue is not imported a second time', async () => {
  const { db, sub, gate, sync, create } = raceSetup();
  const creating = sync.withCreateLock(create);
  const polling = sync.poll();
  let polled = false;
  polling.then(() => { polled = true; });
  await sleep(80);
  assert.equal(polled, false, 'the poll is holding its apply step');
  assert.equal(get(db, 'SELECT count(*) n FROM tickets').n, 2, 'nothing was imported yet');
  gate.resolve();
  await creating; await polling;
  assert.equal(get(db, "SELECT count(*) n FROM tickets WHERE jira_key = 'AC-900' OR source_ref = 'AC-900'").n, 1, 'one ticket carries the key');
  assert.deepEqual({ ...get(db, 'SELECT jira_key, jira_status, source, jira_inbox FROM tickets WHERE id = ?', sub) }, { jira_key: 'AC-900', jira_status: 'To Do', source: 'manual', jira_inbox: 0 });
  assert.equal(get(db, 'SELECT count(*) n FROM tickets WHERE jira_inbox = 1').n, 0, 'nothing landed in the From Jira lane');
});

test('without the lock the same poll imports a duplicate (this is the bug the lock prevents)', async () => {
  const { db, gate, sync, create } = raceSetup();
  const creating = create(); // no withCreateLock
  await sync.poll();
  assert.equal(get(db, 'SELECT count(*) n FROM tickets').n, 3);
  assert.equal(get(db, 'SELECT count(*) n FROM tickets WHERE jira_inbox = 1').n, 1);
  gate.resolve();
  await creating;
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/jira-create-sync.test.js`
Expected: FAIL, `sync.createIssue is not a function`.

- [ ] **Step 3: Implement in `src/jira/sync.js`**

Replace `import { makeJiraClient, JiraError } from './client.js';` with:

```js
import { makeJiraClient, makeJiraCreator, JiraError } from './client.js';
```

In the constructor, replace the line `    this.timer = null; this.polling = null; this.started = false; this.gen = 0; this.switching = null;` with:

```js
    this.timer = null; this.polling = null; this.started = false; this.gen = 0; this.switching = null;
    this.creating = 0; this.createChain = Promise.resolve(); this.createWakers = []; // creates running or waiting (see withCreateLock)
```

Insert these methods directly above the line `  #client(token) {`:

```js
  // Can the board create Jira issues now? The reason is shown next to the disabled tick on the subtask card.
  writeStatus() {
    const { site, email } = this.#site();
    if (!site) return { ok: false, reason: 'Set the Jira site in Settings.' };
    if (!email) return { ok: false, reason: 'Set your Jira email in Settings.' };
    if (!this.hasToken) return { ok: false, reason: 'Add a Jira API token in Settings.' };
    return { ok: true, reason: '' };
  }

  // Creates one issue under a parent (the only write this app makes to Jira; see makeJiraCreator) and assigns it to the token owner,
  // so the sync keeps it. Call it inside withCreateLock and store the key on the board ticket before the callback ends.
  async createIssue({ parentKey, summary, description }) {
    const token = await this.secrets.get(ACCOUNT).catch(() => '');
    this.hasToken = !!token;
    if (!token || !this.configured()) throw new JiraError('set up Jira in Settings first: the site, your email and an API token');
    const { site, email } = this.#site();
    let create;
    try { create = makeJiraCreator({ baseUrl: site, email, token, fetchImpl: this.fetchImpl }); } catch (e) { throw new JiraError(e.message); }
    if (!this.user) { this.user = await this.#whoami(this.#client(token)); this.checkedAt = sqlNow(this.now()); }
    return create({ parentKey, summary, description, assigneeAccountId: this.user.accountId });
  }

  // Runs fn when no other create is running (creates go one at a time). While any create is running or waiting, a poll holds back the
  // step that applies issues to the board (see #poll), so it cannot import an issue the board has made but not yet linked to its ticket.
  async withCreateLock(fn) {
    const before = this.createChain;
    let release;
    this.createChain = new Promise((r) => { release = r; });
    this.creating++;
    try { await before; return await fn(); }
    finally {
      this.creating--;
      release();
      if (this.creating === 0) for (const wake of this.createWakers.splice(0)) wake();
    }
  }
  async #createsIdle() { while (this.creating > 0) await new Promise((r) => this.createWakers.push(r)); }

```

In `#poll`, replace the two lines

```js
      } while (pageToken);
      const now = sqlNow(this.now());
```

with:

```js
      } while (pageToken);
      await this.#createsIdle(); // a create in flight finishes, and links its ticket to the new key, before any issue is applied
      const now = sqlNow(this.now());
```

- [ ] **Step 4: Run to confirm it passes, and the older sync tests still do**

Run: `node --no-warnings --test test/jira-create-sync.test.js test/jira-sync.test.js test/jira-loop.test.js test/jira-track.test.js`
Expected: PASS (6 new tests).

- [ ] **Step 5: Commit**

```bash
git add src/jira/sync.js test/jira-create-sync.test.js
git commit -S -m "feat(subtasks): Jira create lock; the sync waits for creates before applying issues" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 4: The `propose_subtasks` tool and its delegate route

**Files:**
- Modify: `src/subtasks.js`, `src/runner/mcp-config.js`, `src/runner/args.js`, `src/runner/runner.js`, `src/runner/mcp-server.js`, `src/api.js`, `test/fixtures/fake-claude`, `test/runner.test.js`, `test/fable-mcp.test.js`
- Create: `test/subtask-helpers.js`
- Test: `test/subtask-propose.test.js`, `test/subtask-mcp.test.js`, `test/subtask-e2e.test.js`

The tool is offered to root runs (depth 0) like `request_fable`; the route refuses everything else with a message the agent can act on. The setting is already there from Task 1.

- [ ] **Step 1: Shared test helpers (not a suite)**

```js
// test/subtask-helpers.js: helpers for the subtask suites.
import http from 'node:http';
import { createHandler } from '../src/http.js';
import { streamRun } from '../src/runner/sse.js';
import { get, run } from '../src/db.js';
import { JiraSync } from '../src/jira/sync.js';
import { testApp } from './helpers.js';
import { SITE, TOKEN, NOW_MS, fakeSecrets, jiraFetch } from './jira-fake.js';

export async function serve({ api, runner, db, token = '', decide = undefined }) {
  const server = http.createServer(createHandler({ api, token, ...(decide ? { decide } : {}), onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }), delegateAuth: (t) => runner.callerFor(t) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  runner.baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { base: runner.baseUrl, close: () => new Promise((r) => server.close(r)) };
}
export const reviewer = (db) => get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
export const engineer = (db) => get(db, "SELECT id FROM agents WHERE name = 'Analytics Engineer'").id;
export const mkParent = (api, db, over = {}) => api('POST', '/api/tickets', {}, { title: 'Parent', area: 'work', agent_id: reviewer(db), status: 'in_progress', ...over });
export const item = (title, over = {}) => ({ title, body: `Do ${title}.`, agent_id: null, reason: 'because', jira: true, ...over });
export const propose = (db, ticketId, items, agentId = null) => Number(run(db, 'INSERT INTO subtask_proposals (ticket_id, run_id, agent_id, items) VALUES (?, 1, ?, ?)', ticketId, agentId, JSON.stringify(items)).lastInsertRowid);
export const create = (api, id, items) => api('POST', `/api/subtask-proposals/${id}/create`, {}, { items });

// An app whose Jira is a JiraSync over a fake fetch. Call `await jira.poll()` once to make it see its token. `log` records every Jira request.
export function jiraApp({ routes = {}, log = [] } = {}) {
  const app = testApp({ jira: (db) => {
    run(db, "INSERT INTO settings (key, value) VALUES ('jira_base_url', ?), ('jira_email', ?)", SITE, 'chris@example.com');
    return new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: jiraFetch(routes, log), now: () => NOW_MS });
  } });
  return { ...app, log };
}
```

- [ ] **Step 2: Write the failing unit tests**

```js
// test/subtask-propose.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run, get, all } from '../src/db.js';
import { getSetting, setSetting } from '../src/settings.js';
import { createProposal, SubtaskRefused, PARKED, parseItems, LIMITS } from '../src/subtasks.js';
import { buildArgs } from '../src/runner/args.js';
import { SUBTASKS_TOOL } from '../src/runner/mcp-config.js';

const ITEMS = [
  { title: 'Write the loader', body: 'Load the file into staging.\n\nDone when the row count matches.', agent: 'qa', reason: 'It does not depend on the mart.' },
  { title: 'Add the mart model', body: 'Build it on top of the loader.', agent: '', reason: 'Can be written while the loader is built.' },
];

// Run 1 is the root run of ticket 1; run 2 is its delegated child. Ticket 2 is spare. The fake runner is only what createProposal reads.
function setup() {
  const db = openDb(':memory:');
  run(db, "INSERT INTO agents (name) VALUES ('Task Orchestrator')");
  run(db, "INSERT INTO agents (name) VALUES ('QA')");
  run(db, "INSERT INTO tickets (title, agent_id, status) VALUES ('Big job', 1, 'in_progress')");
  run(db, "INSERT INTO tickets (title) VALUES ('Other')");
  run(db, "INSERT INTO runs (ticket_id, agent_id, session_id, model, status, prompt, cwd) VALUES (1, 1, 's', 'sonnet', 'running', 'p', '/tmp')");
  run(db, 'UPDATE runs SET root_run_id = 1 WHERE id = 1');
  run(db, "INSERT INTO runs (ticket_id, agent_id, parent_run_id, root_run_id, depth, session_id, model, status, prompt, cwd) VALUES (1, 2, 1, 1, 1, 's2', 'haiku', 'running', 'p', '/tmp')");
  const notes = [];
  const runner = { active: new Map([[1, { rootId: 1, parentId: null, ticketId: 1 }], [2, { rootId: 1, parentId: 1, ticketId: 1 }]]), notify: (n) => notes.push(n) };
  return { db, runner, notes };
}

test('a root run records a pending proposal, parks the ticket in In Review, writes a comment and events, and notifies', () => {
  const { db, runner, notes } = setup();
  const r = createProposal({ db, runner, callerRunId: 1, items: ITEMS });
  assert.deepEqual(r, { id: 1, message: PARKED });
  assert.equal(PARKED, 'Proposal recorded. End your turn with an UPDATE saying you are waiting for Chris to approve the split.');
  const row = get(db, 'SELECT * FROM subtask_proposals WHERE id = 1');
  assert.deepEqual([row.ticket_id, row.run_id, row.agent_id, row.status, row.decided_at], [1, 1, 1, 'pending', '']);
  assert.deepEqual(parseItems(row), [
    { title: 'Write the loader', body: 'Load the file into staging.\n\nDone when the row count matches.', agent_id: 2, reason: 'It does not depend on the mart.', jira: true },
    { title: 'Add the mart model', body: 'Build it on top of the loader.', agent_id: null, reason: 'Can be written while the loader is built.', jira: true },
  ]);
  assert.equal(get(db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_review');
  assert.deepEqual(all(db, 'SELECT kind, detail FROM ticket_events ORDER BY id').map((e) => [e.kind, e.detail]),
    [['status', 'in_progress -> in_review (subtask proposal)'], ['subtasks', 'subtask proposal #1 by Task Orchestrator (2 items)']]);
  assert.equal(get(db, "SELECT body FROM comments WHERE author = 'system'").body, 'Subtasks proposed by Task Orchestrator (2):\n1. Write the loader\n2. Add the mart model');
  assert.deepEqual(notes, [{ title: 'Subtask proposal', body: 'Big job: Task Orchestrator proposes 2 subtasks', ticket_id: 1 }]);
});

test('refused with a plain message: a delegated run, a finished run, switched off, a subtask ticket, and every bad item', () => {
  const { db, runner } = setup();
  const refuse = (args, re) => assert.throws(() => createProposal({ db, runner, callerRunId: 1, items: ITEMS, ...args }), (e) => e instanceof SubtaskRefused && e.status === 400 && re.test(e.message));
  const one = (over) => [{ ...ITEMS[0], ...over }];
  refuse({ callerRunId: 2 }, /only the agent running the ticket/);
  refuse({ callerRunId: 9 }, /calling run has ended/);
  for (const items of [undefined, [], 'x', Array.from({ length: 9 }, () => ITEMS[0])]) refuse({ items }, /items must be a list of 1 to 8/);
  refuse({ items: ['x'] }, /item 1 must be an object/);
  refuse({ items: one({ title: 'ab' }) }, /item 1: title must be 3 to 140 characters \(it is 2\)/);
  refuse({ items: one({ title: 'x'.repeat(141) }) }, /title must be 3 to 140/);
  refuse({ items: one({ title: undefined }) }, /title is required/);
  refuse({ items: one({ body: 'b'.repeat(4001) }) }, /body is longer than 4000/);
  refuse({ items: one({ reason: ' ' }) }, /reason is required/);
  refuse({ items: one({ reason: 'r'.repeat(401) }) }, /reason is longer than 400/);
  refuse({ items: one({ agent: 'Nobody' }) }, /no agent named "Nobody" \(agents on the board: QA, Task Orchestrator\)/);
  setSetting(db, 'subtask_proposals', '0');
  refuse({}, /switched off in Settings/);
  setSetting(db, 'subtask_proposals', '1');
  run(db, 'UPDATE tickets SET parent_id = 2 WHERE id = 1');
  refuse({}, /already a subtask/);
  run(db, 'UPDATE tickets SET parent_id = NULL WHERE id = 1');
  assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 0);
  assert.equal(get(db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_progress', 'a refusal moves nothing');
});

test('limits are inclusive, one proposal can be pending per ticket, and a decided one no longer blocks', () => {
  const { db, runner } = setup();
  const edge = { title: 'abc', body: 'b'.repeat(LIMITS.body), agent: 'QA', reason: 'r'.repeat(LIMITS.reason) };
  const eight = Array.from({ length: 8 }, (_, i) => ({ ...edge, title: i === 7 ? 'x'.repeat(140) : `job ${i}` }));
  createProposal({ db, runner, callerRunId: 1, items: eight });
  assert.equal(parseItems(get(db, 'SELECT * FROM subtask_proposals WHERE id = 1')).length, 8);
  assert.throws(() => createProposal({ db, runner, callerRunId: 1, items: ITEMS }), (e) => e instanceof SubtaskRefused && /already has a pending subtask proposal/.test(e.message));
  run(db, "UPDATE subtask_proposals SET status = 'dismissed'");
  createProposal({ db, runner, callerRunId: 1, items: ITEMS });
  assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 2);
});

test('the setting defaults to on', () => {
  assert.equal(getSetting(openDb(':memory:'), 'subtask_proposals'), '1');
});

test('buildArgs allows the tool only when asked, after request_fable, and only with a board config', () => {
  const base = { model: 'sonnet', systemPrompt: '', tools: ['Read'], budgetUsd: null, permissionMode: '', sessionId: '0b2a1f6e-7c1d-4a3b-9e8f-1234567890ab', resume: false };
  assert.equal(SUBTASKS_TOOL, 'mcp__board__propose_subtasks');
  const on = buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json', fable: true, subtasks: true });
  assert.deepEqual(on.slice(on.indexOf('--allowedTools') + 1), ['Read', 'mcp__board__wait_for', 'mcp__board__link', 'mcp__board__request_fable', 'mcp__board__propose_subtasks']);
  assert.equal(buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json' }).includes(SUBTASKS_TOOL), false);
  assert.equal(buildArgs({ ...base, subtasks: true }).includes(SUBTASKS_TOOL), false);
});
```

```js
// test/subtask-mcp.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'runner', 'mcp-server.js');
const OK = 'Proposal recorded. End your turn with an UPDATE saying you are waiting for Chris to approve the split.';

// A stand-in board: says how deep the caller is, and answers the subtasks route.
async function fakeBoard({ depth, refuse = '' } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      const send = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/delegate/reports') return send(200, { caller: { run_id: 1, agent: 'CEO', ...(depth === undefined ? {} : { depth }) }, reports: [] });
      if (req.url === '/api/delegate/subtasks' && req.method === 'POST') return refuse ? send(400, { error: refuse }) : send(200, { id: 3, message: OK });
      send(404, { error: 'no route' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}

function startMcp(url) {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, DELEGATE_URL: url, DELEGATE_TOKEN: 'tok', DELEGATE_POLL_MS: '20' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); waiting.delete(m.id); });
  const call = (id, method, params) => new Promise((res) => { waiting.set(id, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { child, call, exited: new Promise((res) => child.on('exit', res)) };
}
const names = async (mcp) => (await mcp.call(1, 'tools/list', {})).result.tools.map((t) => t.name);
const ITEMS = [{ title: 'Write the loader', body: 'Load it.', agent: 'QA', reason: 'Independent.' }];

test('a root run (depth 0) is offered propose_subtasks after request_fable; its description says Chris approves and to end the turn', async () => {
  const board = await fakeBoard({ depth: 0 });
  const mcp = startMcp(board.url);
  try {
    const tools = (await mcp.call(1, 'tools/list', {})).result.tools;
    assert.deepEqual(tools.map((t) => t.name), ['wait_for', 'link', 'request_fable', 'propose_subtasks']);
    const t = tools[3];
    assert.deepEqual(t.inputSchema.required, ['items']);
    assert.deepEqual(t.inputSchema.properties.items.items.required, ['title', 'reason']);
    for (const re of [/Chris approves/, /nothing is created until he does/, /1 to 8 items/, /END YOUR TURN/, /cannot be split again/]) assert.match(t.description, re);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('a delegated run (depth 1), or a caller the board did not describe, is not offered the tool', async () => {
  for (const depth of [1, undefined]) {
    const board = await fakeBoard({ depth });
    const mcp = startMcp(board.url);
    try { assert.deepEqual(await names(mcp), ['wait_for', 'link']); } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
  }
});

test('a call sends the items to the board and returns its message; a refusal and an empty call come back as error results', async () => {
  const board = await fakeBoard({ depth: 0 });
  const mcp = startMcp(board.url);
  try {
    const r = await mcp.call(2, 'tools/call', { name: 'propose_subtasks', arguments: { items: ITEMS } });
    assert.deepEqual(r.result, { content: [{ type: 'text', text: OK }], isError: false });
    assert.deepEqual(board.calls.filter((c) => c.url === '/api/delegate/subtasks').map((c) => [c.method, c.auth, c.body]), [['POST', 'Bearer tok', { items: ITEMS }]]);
    for (const args of [{}, { items: [] }, { items: 'x' }]) {
      const blank = await mcp.call(3, 'tools/call', { name: 'propose_subtasks', arguments: args });
      assert.equal(blank.result.isError, true);
      assert.match(blank.result.content[0].text, /propose_subtasks needs items/);
    }
    assert.equal(board.calls.filter((c) => c.url === '/api/delegate/subtasks').length, 1, 'an empty call never reaches the board');
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
  const refusing = await fakeBoard({ depth: 0, refuse: 'Subtask proposals are switched off in Settings.' });
  const mcp2 = startMcp(refusing.url);
  try {
    const r = await mcp2.call(2, 'tools/call', { name: 'propose_subtasks', arguments: { items: ITEMS } });
    assert.equal(r.result.isError, true);
    assert.equal(r.result.content[0].text, 'propose_subtasks refused: Subtask proposals are switched off in Settings.');
  } finally { mcp2.child.stdin.end(); await mcp2.exited; await refusing.close(); }
});
```

```js
// test/subtask-e2e.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setSetting } from '../src/settings.js';
import { all, get, run } from '../src/db.js';
import { testApp, ended } from './helpers.js';
import { serve, reviewer } from './subtask-helpers.js';

const ITEMS = [{ title: 'Write the loader', body: 'Load it.', agent: 'Analytics Engineer', reason: 'Independent of the mart.' }, { title: 'Add the mart model', body: 'Build it.', agent: '', reason: 'Can run alongside.' }];
const ASK = `PROPOSE_SUBTASKS ${JSON.stringify(ITEMS)}`;

test('propose_subtasks end to end: a root run proposes, the ticket parks in In Review with a pending proposal, a comment and a notice', async () => {
  const { api, db, runner } = testApp();
  const notes = [];
  runner.notify = (n) => notes.push(n);
  const s = await serve({ api, runner, db, token: 'boardtok' });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Big job', area: 'work', agent_id: reviewer(db), status: 'in_progress' });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: ASK });
    await ended(runner, r.id);
    assert.match(get(db, 'SELECT result FROM runs WHERE id = ?', r.id).result, /^PROPOSED\. Proposal recorded\. End your turn with an UPDATE saying you are waiting for Chris to approve the split\./);
    const row = get(db, 'SELECT * FROM subtask_proposals WHERE ticket_id = ?', t.id);
    assert.deepEqual([row.status, row.run_id, row.agent_id], ['pending', r.id, reviewer(db)]);
    assert.deepEqual(JSON.parse(row.items).map((i) => [i.title, i.agent_id === null]), [['Write the loader', false], ['Add the mart model', true]]);
    assert.equal(get(db, 'SELECT status FROM tickets WHERE id = ?', t.id).status, 'in_review');
    const thread = await api('GET', `/api/tickets/${t.id}/thread`, {}, {});
    assert.ok(thread.comments.some((c) => c.author === 'system' && c.body.startsWith('Subtasks proposed by PR Reviewer (2):')));
    assert.deepEqual(notes.filter((n) => n.title === 'Subtask proposal').map((n) => [n.body, n.ticket_id]), [['Big job: PR Reviewer proposes 2 subtasks', t.id]]);
    // the tool is a run-token route: the board token does not open it
    const res = await fetch(`${s.base}/api/delegate/subtasks`, { method: 'POST', headers: { authorization: 'Bearer boardtok', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
  } finally { await s.close(); }
});

test('a delegated run is not offered the tool, so a manager owns the decision to split', async () => {
  const { api, db, runner } = testApp();
  const top = reviewer(db);
  run(db, "INSERT INTO agents (name, role, reports_to) VALUES ('Engineer', 'Builds it', ?)", top);
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Delegated', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `DELEGATE Engineer: ${ASK}` });
    await ended(runner, r.id);
    assert.equal(get(db, 'SELECT result FROM runs WHERE parent_run_id = ?', r.id).result, 'no propose_subtasks tool');
    assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 0);
  } finally { await s.close(); }
});

test('refused when switched off, on a subtask ticket and with a bad item; recorded once; refused while that one is pending', async () => {
  const { api, db, runner } = testApp();
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Gate', area: 'work', agent_id: reviewer(db) });
    const ask = async (id, line = ASK) => { const r = await api('POST', `/api/tickets/${id}/runs`, {}, { text: line }); await ended(runner, r.id); return get(db, 'SELECT result FROM runs WHERE id = ?', r.id).result; };
    setSetting(db, 'subtask_proposals', '0');
    assert.match(await ask(t.id), /^Could not propose\. propose_subtasks refused: Subtask proposals are switched off in Settings/);
    setSetting(db, 'subtask_proposals', '1');
    assert.match(await ask(t.id, `PROPOSE_SUBTASKS ${JSON.stringify([{ title: 'ab', reason: 'r' }])}`), /^Could not propose\. propose_subtasks refused: item 1: title must be 3 to 140/);
    assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 0);
    assert.match(await ask(t.id), /^PROPOSED\. Proposal recorded\./);
    assert.match(await ask(t.id), /^Could not propose\. propose_subtasks refused: this ticket already has a pending subtask proposal/);
    assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 1);
    const child = Number(run(db, 'INSERT INTO tickets (title, agent_id, parent_id) VALUES (?, ?, ?)', 'Child', reviewer(db), t.id).lastInsertRowid);
    assert.match(await ask(child), /^Could not propose\. propose_subtasks refused: this ticket is already a subtask/);
    assert.equal(all(db, 'SELECT id FROM subtask_proposals').length, 1);
  } finally { await s.close(); }
});
```

- [ ] **Step 3: Run to confirm they fail**

Run: `node --no-warnings --test test/subtask-propose.test.js test/subtask-mcp.test.js test/subtask-e2e.test.js`
Expected: FAIL, `The requested module '../src/subtasks.js' does not provide an export named 'createProposal'`.

- [ ] **Step 4: Implement the proposal function**

In `src/subtasks.js`, replace the line `import { all, get } from './db.js';` with:

```js
import { all, get, run, addEvent } from './db.js';
import { getSetting } from './settings.js';
```

and append:

```js
export const PARKED = 'Proposal recorded. End your turn with an UPDATE saying you are waiting for Chris to approve the split.';
const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

// One proposed item as the tool sent it ({ title, body, agent, reason }) to what is stored. agent is a name; it becomes an id.
function cleanItem(db, raw, n) {
  const at = `item ${n + 1}`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SubtaskRefused(`${at} must be an object with title, body, agent and reason`);
  if (typeof raw.title !== 'string') throw new SubtaskRefused(`${at}: title is required`);
  const title = oneLine(raw.title);
  if (title.length < LIMITS.title.min || title.length > LIMITS.title.max) throw new SubtaskRefused(`${at}: title must be ${LIMITS.title.min} to ${LIMITS.title.max} characters (it is ${title.length})`);
  const body = String(raw.body ?? '').trim();
  if (body.length > LIMITS.body) throw new SubtaskRefused(`${at}: body is longer than ${LIMITS.body} characters`);
  const reason = String(raw.reason ?? '').trim();
  if (!reason) throw new SubtaskRefused(`${at}: reason is required (one or two sentences on why this is its own subtask)`);
  if (reason.length > LIMITS.reason) throw new SubtaskRefused(`${at}: reason is longer than ${LIMITS.reason} characters`);
  const name = String(raw.agent ?? '').trim();
  let agent_id = null;
  if (name) {
    const a = get(db, 'SELECT id FROM agents WHERE active = 1 AND lower(name) = lower(?)', name);
    if (!a) throw new SubtaskRefused(`${at}: no agent named "${name}" (agents on the board: ${all(db, 'SELECT name FROM agents WHERE active = 1 ORDER BY name LIMIT 40').map((x) => x.name).join(', ')})`);
    agent_id = a.id;
  }
  return { title, body, agent_id, reason, jira: true }; // the Jira tick starts on; Chris can untick it on the card
}

// The tool's work. Only a root run may propose, and not on a ticket that is itself a subtask. The proposal belongs to the root run's
// ticket and agent. The ticket moves to In Review so it shows as waiting on Chris; nothing is created until he decides.
export function createProposal({ db, runner, callerRunId, items }) {
  const caller = runner.active.get(callerRunId);
  if (!caller) throw new SubtaskRefused('the calling run has ended');
  if (caller.parentId != null) throw new SubtaskRefused('only the agent running the ticket can propose subtasks. Say in your reply that you think the ticket should be split; your manager decides whether to propose it.');
  if (getSetting(db, 'subtask_proposals') !== '1') throw new SubtaskRefused('Subtask proposals are switched off in Settings. Carry on with the ticket as it is, or say what blocks you.');
  const root = get(db, 'SELECT id, ticket_id, agent_id FROM runs WHERE id = ?', caller.rootId);
  if (!root) throw new SubtaskRefused('the root run was not found');
  const ticket = get(db, 'SELECT title, status, parent_id FROM tickets WHERE id = ?', root.ticket_id);
  if (ticket.parent_id != null) throw new SubtaskRefused('this ticket is already a subtask; subtasks cannot be split again. Do the work, or say what blocks you.');
  if (pendingProposal(db, root.ticket_id)) throw new SubtaskRefused('this ticket already has a pending subtask proposal. End your turn and wait for Chris.');
  if (!Array.isArray(items) || items.length < 1 || items.length > LIMITS.items) throw new SubtaskRefused(`items must be a list of 1 to ${LIMITS.items} subtasks`);
  const clean = items.map((raw, n) => cleanItem(db, raw, n));
  const name = get(db, 'SELECT name FROM agents WHERE id = ?', root.agent_id)?.name || 'An agent';
  const id = Number(run(db, 'INSERT INTO subtask_proposals (ticket_id, run_id, agent_id, items) VALUES (?, ?, ?, ?)', root.ticket_id, root.id, root.agent_id, JSON.stringify(clean)).lastInsertRowid);
  if (ticket.status !== 'in_review') {
    // Leaving Done un-archives, as the PATCH route does: a ticket waiting on Chris must never be hidden from the board.
    run(db, "UPDATE tickets SET status = 'in_review', archived_at = '' WHERE id = ?", root.ticket_id);
    addEvent(db, root.ticket_id, 'status', `${ticket.status} -> in_review (subtask proposal)`);
  }
  addEvent(db, root.ticket_id, 'subtasks', `subtask proposal #${id} by ${name} (${clean.length} items)`);
  run(db, "INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, 'system', ?, ?, ?)", root.ticket_id, root.agent_id, root.id, `Subtasks proposed by ${name} (${clean.length}):\n${clean.map((it, i) => `${i + 1}. ${it.title}`).join('\n')}`);
  run(db, "UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", root.ticket_id);
  try { runner.notify?.({ title: 'Subtask proposal', body: `${ticket.title}: ${name} proposes ${clean.length} subtasks`, ticket_id: root.ticket_id }); } catch (e) { console.error('subtask notify failed', e); }
  return { id, message: PARKED };
}
```

- [ ] **Step 5: The tool, the flags and the route**

`src/runner/mcp-config.js`: after the line starting `export const FABLE_TOOL =` add:

```js
export const SUBTASKS_TOOL = `mcp__${MCP_SERVER_NAME}__propose_subtasks`;
```

`src/runner/args.js`: replace `import { DELEGATE_TOOL, WAIT_TOOL, LINK_TOOL, FABLE_TOOL } from './mcp-config.js';` with `import { DELEGATE_TOOL, WAIT_TOOL, LINK_TOOL, FABLE_TOOL, SUBTASKS_TOOL } from './mcp-config.js';`, replace `allowGated = false, fable = false }) {` with `allowGated = false, fable = false, subtasks = false }) {`, and replace `...(mcp && fable ? [FABLE_TOOL] : [])];` with `...(mcp && fable ? [FABLE_TOOL] : []), ...(mcp && subtasks ? [SUBTASKS_TOOL] : [])];`. Extend the comment above the function with: `// subtasks (root runs only) also allows propose_subtasks.`

`src/runner/runner.js`: in `#launch` replace `allowGated: gated, fable: parentId == null }));` with `allowGated: gated, fable: parentId == null, subtasks: parentId == null }));`.

`src/runner/mcp-server.js`:

- Replace the line `  if (method === 'tools/list') { const r = await reportsOrNone(); return { tools: [...(r.reports.length ? [toolDef(r)] : []), WAIT_TOOL, LINK_TOOL, ...(r.caller?.depth === 0 ? [FABLE_TOOL] : [])] }; } // only a root run (depth 0) may ask for Fable` with:

```js
  if (method === 'tools/list') { const r = await reportsOrNone(); return { tools: [...(r.reports.length ? [toolDef(r)] : []), WAIT_TOOL, LINK_TOOL, ...(r.caller?.depth === 0 ? [FABLE_TOOL, SUBTASKS_TOOL] : [])] }; } // only a root run (depth 0) may ask for Fable or propose subtasks
```

- Insert before the line `function toolDef({ reports: list }) {`:

```js
const SUBTASKS_TOOL = {
  name: 'propose_subtasks',
  description: [
    'Propose splitting this ticket into subtasks that other agents can work on side by side.',
    'Use it only when the ticket is big enough to be worth splitting. Chris approves the split and nothing is created until he does.',
    'Give 1 to 8 items. Each has a title (3 to 140 characters), a body (what to do and what done looks like, up to 4000 characters), optionally the name of the agent on the board who should do it, and a reason (one or two sentences on why it is its own subtask).',
    'After calling it, END YOUR TURN at once with a short UPDATE saying you are waiting for Chris to approve the split.',
    'Only the agent running the ticket can propose, and a subtask cannot be split again.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      items: {
        type: 'array', minItems: 1, maxItems: 8,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'A short title, 3 to 140 characters' },
            body: { type: 'string', description: 'What to do and what done looks like, up to 4000 characters' },
            agent: { type: 'string', description: 'The name of an agent on the board, or empty to let Chris choose' },
            reason: { type: 'string', description: 'One or two sentences, up to 400 characters' },
          },
          required: ['title', 'reason'],
        },
      },
    },
    required: ['items'],
  },
};

```

- Insert before the two lines `  if (method === 'tools/call') {` and `    if (params.name !== 'delegate')` (keep both lines as they are):

```js
  if (method === 'tools/call' && params.name === 'propose_subtasks') {
    const a = params.arguments || {};
    if (!Array.isArray(a.items) || !a.items.length) return text('propose_subtasks needs items: a list of 1 to 8 subtasks, each with a title, body, agent and reason', true);
    try {
      const r = await board('POST', '/api/delegate/subtasks', { items: a.items });
      return text(r.message || 'Proposal recorded. End your turn now.');
    } catch (e) { return text(`propose_subtasks refused: ${e.message}`, true); }
  }
```

`src/api.js`: add an import under the line `import { createFableRequest, decideFableRequest, ... } from './runner/fable.js';`:

```js
import { createProposal, SubtaskRefused } from './subtasks.js';
```

and add the route directly above the line `  // link: an agent records a PR, a test result or any other link on the ticket it works on (the root run's ticket).`:

```js
  // propose_subtasks: a root run proposes splitting its ticket. Run token only; creating is a board route (see Subtask proposals below).
  on('POST', '/api/delegate/subtasks', ({ ctx, body }) => {
    if (ctx.callerRunId == null) throw new HttpError(401, 'run token required');
    try { return createProposal({ db, runner, callerRunId: ctx.callerRunId, items: body.items }); }
    catch (e) { if (e instanceof SubtaskRefused) throw new HttpError(e.status, e.message); throw e; }
  });
```

`test/fixtures/fake-claude`: seven edits.

- After the header line that starts `// REQUEST_FABLE <reason> on a line of its own`, add the line `// PROPOSE_SUBTASKS <json list of items> on a line of its own calls propose_subtasks the same way and answers "PROPOSED. <reply>" (or "Could not propose. <reply>").`
- After `  const fableLine = /^REQUEST_FABLE (.+)$/m.exec(prompt);` add `  const subLine = /^PROPOSE_SUBTASKS (.+)$/m.exec(prompt);`
- Replace the line `  if ((want || wait || linkLine || fableLine) && !at('--mcp-config')) { ... }` with `  if ((want || wait || linkLine || fableLine || subLine) && !at('--mcp-config')) { textDelta('no board tools'); return done(want ? 'no delegate tool' : wait ? 'no wait_for tool' : linkLine ? 'no link tool' : fableLine ? 'no request_fable tool' : 'no propose_subtasks tool'); }`
- Replace `  if (want || wait || linkLine || fableLine) {` with `  if (want || wait || linkLine || fableLine || subLine) {`
- Replace `      const name = want ? 'delegate' : wait ? 'wait_for' : linkLine ? 'link' : 'request_fable';` with `      const name = want ? 'delegate' : wait ? 'wait_for' : linkLine ? 'link' : fableLine ? 'request_fable' : 'propose_subtasks';`
- Replace `: linkLine ? { kind: lKind, ref: lRef, label: lLabel, state: lState } : { reason: fableLine[1] };` with `: linkLine ? { kind: lKind, ref: lRef, label: lLabel, state: lState } : fableLine ? { reason: fableLine[1] } : { items: JSON.parse(subLine[1]) };`
- After the line starting `      if (fableLine) return done(` add:

```js
      if (subLine) return done(`${isError ? 'Could not propose' : 'PROPOSED'}. ${reply}\n\nUPDATE:\nWaiting for Chris to approve the split.\nNEXT STEPS:\nnone`, 0.01);
```

Two existing tests list the tools, so they change:

- `test/fable-mcp.test.js`: replace `assert.deepEqual(tools.map((t) => t.name), ['wait_for', 'link', 'request_fable']);` with `assert.deepEqual(tools.map((t) => t.name), ['wait_for', 'link', 'request_fable', 'propose_subtasks']);`.
- `test/runner.test.js`: replace the import line `import { DELEGATE_TOOL, WAIT_TOOL, LINK_TOOL, FABLE_TOOL } from '../src/runner/mcp-config.js';` with `import { DELEGATE_TOOL, WAIT_TOOL, LINK_TOOL, FABLE_TOOL, SUBTASKS_TOOL } from '../src/runner/mcp-config.js';`; replace `.slice(-4), [DELEGATE_TOOL, WAIT_TOOL, LINK_TOOL, FABLE_TOOL]); // a root run may also ask for Fable` with `.slice(-5), [DELEGATE_TOOL, WAIT_TOOL, LINK_TOOL, FABLE_TOOL, SUBTASKS_TOOL]); // a root run may also ask for Fable and propose subtasks`; replace `), [WAIT_TOOL, LINK_TOOL, FABLE_TOOL]);` with `), [WAIT_TOOL, LINK_TOOL, FABLE_TOOL, SUBTASKS_TOOL]);`.

- [ ] **Step 6: Run to confirm they pass, plus the files these edits touch**

Run: `node --no-warnings --test test/subtask-propose.test.js test/subtask-mcp.test.js test/subtask-e2e.test.js test/fable-mcp.test.js test/fable-e2e.test.js test/mcp-server.test.js test/args.test.js test/runner.test.js test/delegate.test.js`
Expected: PASS (5 + 3 + 3 new tests). If an e2e test hangs, run it alone and read `${FAKE_CLAUDE_RECORD}.mcp`.

- [ ] **Step 7: Commit**

```bash
git add src/subtasks.js src/runner/mcp-config.js src/runner/args.js src/runner/runner.js src/runner/mcp-server.js src/api.js test/fixtures/fake-claude test/runner.test.js test/fable-mcp.test.js test/subtask-helpers.js test/subtask-propose.test.js test/subtask-mcp.test.js test/subtask-e2e.test.js
git commit -S -m "feat(subtasks): propose_subtasks tool for root runs, parks the ticket and notifies" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Creating subtasks: Create, hand-added, Dismiss, Retry Jira

**Files:**
- Modify: `src/subtasks.js`, `src/api.js`
- Test: `test/subtask-create.test.js`

Order inside Create: everything that can be refused is checked first; then the board tickets are made and the proposal is marked `created` in one transaction with no `await` in it, so two clicks cannot both get through (the second finds `created` and gets a 409); then each ticked item goes to Jira one at a time through `withCreateLock`. A Jira failure marks only that item. Retry Jira goes through the same code and skips any item that already has a key, in the item, on the ticket and again inside the lock.

- [ ] **Step 1: Write the failing tests**

```js
// test/subtask-create.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, get, all } from '../src/db.js';
import { createSubtaskTicket, SubtaskRefused } from '../src/subtasks.js';
import { standardRoutes, deferred } from './jira-fake.js';
import { testApp } from './helpers.js';
import { jiraApp, mkParent, item, propose, create, engineer } from './subtask-helpers.js';

const row = (db, id) => get(db, 'SELECT * FROM tickets WHERE id = ?', id);
const subs = (db, parentId) => all(db, 'SELECT * FROM tickets WHERE parent_id = ? ORDER BY id', parentId);
const status = (e, s, re) => (x) => x.status === s && re.test(x.message);
const events = (db, id) => all(db, 'SELECT kind, detail FROM ticket_events WHERE ticket_id = ? ORDER BY id', id).map((e) => `${e.kind}: ${e.detail}`);
const posts = (log) => log.filter((l) => l.method === 'POST');

test('Create makes Backlog board tickets under the parent with the chosen agent, the parent area and repo and the item body; the parent goes back to In progress', async () => {
  const { api, db } = testApp();
  const eng = engineer(db);
  const parent = await mkParent(api, db, { repo: 'data-domain-policy', status: 'in_review' });
  const pid = propose(db, parent.id, [item('Write the loader'), item('Add the mart', { agent_id: eng }), item('Not chosen')]);
  const out = await create(api, pid, [{ index: 0, title: 'Write the loader (v2)', agent_id: eng, jira: false }, { index: 1, title: 'Add the mart', agent_id: eng, jira: false }]);
  const made = subs(db, parent.id);
  assert.deepEqual(made.map((s) => [s.title, s.status, s.agent_id, s.area, s.repo, s.source, s.body]), [
    ['Write the loader (v2)', 'backlog', eng, 'work', 'data-domain-policy', 'manual', 'Do Write the loader.'],
    ['Add the mart', 'backlog', eng, 'work', 'data-domain-policy', 'manual', 'Do Add the mart.']]);
  assert.equal(row(db, parent.id).status, 'in_progress');
  assert.deepEqual([out.status, out.items.map((i) => i.ticket_id)], ['created', [made[0].id, made[1].id, undefined]]);
  assert.equal(get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', pid).status, 'created');
  assert.match(get(db, 'SELECT decided_at FROM subtask_proposals WHERE id = ?', pid).decided_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  const ev = events(db, parent.id);
  assert.ok(ev.includes(`subtasks: subtask proposal #${pid}: created 2 (#${made[0].id}, #${made[1].id})`) && ev.includes('status: in_review -> in_progress (subtasks created)'));
  assert.deepEqual(events(db, made[0].id), [`created: created as a subtask of #${parent.id}`]);
  assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0, 'creating starts nothing');
});

test('Create takes edits: a new title, another agent or none, and an item typed by hand (no index) added to the proposal', async () => {
  const { api, db } = testApp();
  const eng = engineer(db);
  const parent = await mkParent(api, db, {});
  const pid = propose(db, parent.id, [item('First', { agent_id: eng }), item('Second', { agent_id: eng }), item('Third')]);
  const out = await create(api, pid, [{ index: 1, title: '  Renamed   second ', agent_id: '' }, { title: 'Extra by hand', body: 'Hand body', agent_id: eng }]);
  assert.deepEqual(subs(db, parent.id).map((s) => [s.title, s.agent_id, s.body]), [['Renamed second', null, 'Do Second.'], ['Extra by hand', eng, 'Hand body']]);
  assert.equal(out.items.length, 4);
  assert.deepEqual([out.items[1].title, out.items[1].agent_id, out.items[1].jira], ['Renamed second', null, false]);
  assert.deepEqual([out.items[3].title, out.items[3].body, out.items[3].reason, typeof out.items[3].ticket_id], ['Extra by hand', 'Hand body', '', 'number']);
  assert.equal(out.items[0].ticket_id, undefined, 'an item left out stays as it was');
});

test('Create refuses bad entries and makes nothing; an unknown proposal is 404 and a created one is 409', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, {});
  const pid = propose(db, parent.id, [item('First'), item('Second')]);
  const bad = async (items, re) => { await assert.rejects(create(api, pid, items), status(null, 400, re)); assert.equal(subs(db, parent.id).length, 0); assert.equal(get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', pid).status, 'pending'); };
  await bad([], /choose at least one/);
  await bad(undefined, /choose at least one/);
  await bad([{ index: 7 }], /there is no item 7/);
  await bad([{ index: 0 }, { index: 0 }], /item 0 is listed twice/);
  await bad([{ index: 0, title: 'ab' }], /title must be 3 to 140/);
  await bad([{ index: 0, agent_id: 99999 }], /agent not found/);
  await bad([{ title: '' }], /title must be 3 to 140/);
  await bad(Array.from({ length: 13 }, () => ({ title: 'abc' })), /at most 12/);
  await bad(['x'], /entry 1 must be an object/);
  await assert.rejects(create(api, 999, [{ index: 0 }]), (e) => e.status === 404);
  await create(api, pid, [{ index: 0, jira: false }]);
  await assert.rejects(create(api, pid, [{ index: 1 }]), status(null, 409, /already created/));
  assert.equal(subs(db, parent.id).length, 1);
});

test('a subtask cannot have subtasks: hand-add and Create refuse, and nothing is made', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, {});
  const child = createSubtaskTicket(db, row(db, parent.id), { title: 'Child' });
  await assert.rejects(api('POST', `/api/tickets/${child}/subtasks`, {}, { title: 'Grandchild', jira: false }), status(null, 400, /a subtask cannot have subtasks/));
  assert.throws(() => createSubtaskTicket(db, row(db, child), { title: 'Grandchild' }), (e) => e instanceof SubtaskRefused && e.status === 400);
  const pid = propose(db, child, [item('Grandchild job')]); // a pending proposal on a ticket that is a subtask
  await assert.rejects(create(api, pid, [{ index: 0 }]), status(null, 400, /a subtask cannot have subtasks/));
  assert.equal(get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', pid).status, 'pending');
  assert.equal(subs(db, child).length, 0);
});

test('Jira tick on, parent is a Story: each item becomes a Jira sub-task assigned to me; keys land on the tickets and the items', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  log.length = 0;
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const pid = propose(db, parent.id, [item('Write the loader', { body: 'Load it.\n\nCheck counts.' }), item('Add the mart')]);
  const out = await create(api, pid, [{ index: 0, jira: true }, { index: 1, jira: true }]);
  assert.deepEqual(posts(log).map((p) => [p.body.fields.summary, p.body.fields.issuetype.id, p.body.fields.parent.key, p.body.fields.assignee.accountId]), [['Write the loader', '10003', 'AC-10', 'me'], ['Add the mart', '10003', 'AC-10', 'me']]);
  assert.equal(posts(log)[0].body.fields.description.content.length, 2);
  assert.deepEqual(out.items.map((i) => [i.jira_key, i.jira_error]), [['AC-900', ''], ['AC-901', '']]);
  const made = subs(db, parent.id);
  assert.deepEqual(made.map((s) => s.jira_key), ['AC-900', 'AC-901']);
  assert.ok(events(db, made[0].id).includes('sync: created in Jira as AC-900'));
  assert.deepEqual([out.parent_jira_key, out.jira], ['AC-10', { ok: true, reason: '' }]);
});

test('an Epic parent gets standard tasks, not sub-tasks', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-20' });
  await create(api, propose(db, parent.id, [item('One job')]), [{ index: 0, jira: true }]);
  assert.deepEqual(posts(log).map((p) => [p.body.fields.issuetype.id, p.body.fields.parent.key]), [['10001', 'AC-20']]);
});

test('a parent that is a Jira sub-task: the board subtasks are made, each item says why Jira was not, and nothing is written to Jira', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-30' });
  const out = await create(api, propose(db, parent.id, [item('One job')]), [{ index: 0, jira: true }]);
  assert.equal(subs(db, parent.id).length, 1);
  assert.match(out.items[0].jira_error, /a Jira sub-task cannot have sub-tasks/);
  assert.equal(posts(log).length, 0);
});

test('one Jira failure marks only its item: the board ticket stays and the other items are made', async () => {
  const next = { n: 900 };
  let calls = 0;
  const routes = { ...standardRoutes(next), 'POST /rest/api/3/issue': () => { calls++; return calls === 2 ? { __status: 400, __body: { errors: { summary: 'bad summary' } } } : { id: String(next.n), key: `AC-${next.n++}` }; } };
  const { api, db, jira } = jiraApp({ routes });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const out = await create(api, propose(db, parent.id, [item('One'), item('Two'), item('Three')]), [{ index: 0, jira: true }, { index: 1, jira: true }, { index: 2, jira: true }]);
  assert.equal(subs(db, parent.id).length, 3);
  assert.deepEqual(out.items.map((i) => i.jira_key), ['AC-900', '', 'AC-901']);
  assert.match(out.items[1].jira_error, /^jira http 400: bad summary$/);
  assert.deepEqual(subs(db, parent.id).map((s) => s.jira_key), ['AC-900', '', 'AC-901']);
});

test('Retry Jira creates only the failed item and never twice, even after a second retry', async () => {
  const next = { n: 900 };
  const routes = { ...standardRoutes(next), 'POST /rest/api/3/issue': { __status: 400, __body: { errorMessages: ['down'] } } };
  const { api, db, jira, log } = jiraApp({ routes });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const pid = propose(db, parent.id, [item('One'), item('Two')]);
  const first = await create(api, pid, [{ index: 0, jira: true }, { index: 1, jira: true }]);
  assert.deepEqual(first.items.map((i) => i.jira_key), ['', '']);
  routes['POST /rest/api/3/issue'] = () => ({ id: String(next.n), key: `AC-${next.n++}` });
  log.length = 0;
  const again = await api('POST', `/api/subtask-proposals/${pid}/retry-jira`, {}, {});
  assert.deepEqual(again.items.map((i) => [i.jira_key, i.jira_error]), [['AC-900', ''], ['AC-901', '']]);
  assert.equal(posts(log).length, 2);
  log.length = 0;
  await api('POST', `/api/subtask-proposals/${pid}/retry-jira`, {}, {});
  assert.equal(posts(log).length, 0, 'an item that has a key is never created twice');
  await assert.rejects(api('POST', '/api/subtask-proposals/999/retry-jira', {}, {}), (e) => e.status === 404);
  await assert.rejects(api('POST', `/api/subtask-proposals/${propose(db, parent.id, [item('Pending')])}/retry-jira`, {}, {}), status(null, 409, /nothing to retry/));
});

test('two Retry Jira clicks at once make one issue: the second is refused', async () => {
  const gate = deferred();
  const next = { n: 900 };
  const routes = { ...standardRoutes(next), 'POST /rest/api/3/issue': { __status: 400, __body: { errorMessages: ['down'] } } };
  const { api, db, jira, log } = jiraApp({ routes });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const pid = propose(db, parent.id, [item('One')]);
  await create(api, pid, [{ index: 0, jira: true }]);
  routes['POST /rest/api/3/issue'] = async () => { await gate.promise; return { id: String(next.n), key: `AC-${next.n++}` }; };
  log.length = 0;
  const a = api('POST', `/api/subtask-proposals/${pid}/retry-jira`, {}, {});
  const b = api('POST', `/api/subtask-proposals/${pid}/retry-jira`, {}, {});
  gate.resolve();
  const [ra, rb] = await Promise.allSettled([a, b]);
  assert.deepEqual([ra.status, rb.status], ['fulfilled', 'rejected']);
  assert.equal(rb.reason.status, 409);
  assert.equal(posts(log).length, 1);
  assert.equal(subs(db, parent.id)[0].jira_key, 'AC-900');
});

test('Jira that is not set up is a per-item note, the board subtasks are still made, and a later Retry Jira works once it is', async () => {
  const bare = testApp(); // no Jira on this server at all
  const p1 = await mkParent(bare.api, bare.db, { jira_key: 'AC-10' });
  const out = await create(bare.api, propose(bare.db, p1.id, [item('One')]), [{ index: 0, jira: true }]);
  assert.equal(subs(bare.db, p1.id).length, 1);
  assert.equal(out.items[0].jira_error, 'Jira is not available on this server.');
  assert.deepEqual(out.jira, { ok: false, reason: 'Jira is not available on this server.' });
  const { api, db, jira } = jiraApp({ routes: standardRoutes() }); // configured, but no poll yet, so the token is not seen
  const p2 = await mkParent(api, db, { jira_key: 'AC-10' });
  const pid = propose(db, p2.id, [item('One')]);
  const first = await create(api, pid, [{ index: 0, jira: true }]);
  assert.equal(first.items[0].jira_error, 'Add a Jira API token in Settings.');
  await jira.poll();
  const retried = await api('POST', `/api/subtask-proposals/${pid}/retry-jira`, {}, {});
  assert.deepEqual([retried.items[0].jira_key, retried.items[0].jira_error], ['AC-900', '']);
});

test('a parent with no Jira key never gets a Jira call or an error, whatever the tick says', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  log.length = 0;
  const parent = await mkParent(api, db, {});
  const out = await create(api, propose(db, parent.id, [item('One')]), [{ index: 0, jira: true }]);
  assert.deepEqual([out.items[0].jira, out.items[0].jira_error, posts(log).length, out.parent_jira_key], [false, '', 0, '']);
});

test('POST /api/tickets/:id/subtasks adds one subtask by hand with its own record, leaves the parent status alone, and can make the Jira sub-task', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-10', status: 'backlog' });
  const eng = engineer(db);
  const out = await api('POST', `/api/tickets/${parent.id}/subtasks`, {}, { title: 'By hand', body: 'Hand body', agent_id: eng, jira: true });
  assert.deepEqual([out.ticket.parent_id, out.ticket.title, out.ticket.status, out.ticket.agent_id, out.jira_key, out.jira_error], [parent.id, 'By hand', 'backlog', eng, 'AC-900', '']);
  assert.equal(row(db, parent.id).status, 'backlog');
  const rec = get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', out.proposal_id);
  assert.deepEqual([rec.status, rec.run_id, rec.ticket_id], ['created', null, parent.id]);
  assert.equal(posts(log).length, 1);
  const quiet = await api('POST', `/api/tickets/${parent.id}/subtasks`, {}, { title: 'No Jira', jira: false });
  assert.deepEqual([quiet.jira_key, quiet.jira_error], ['', '']);
  assert.equal(posts(log).length, 1);
  await assert.rejects(api('POST', `/api/tickets/${parent.id}/subtasks`, {}, { title: '' }), status(null, 400, /title must be 3 to 140/));
  await assert.rejects(api('POST', '/api/tickets/9999/subtasks', {}, { title: 'Nobody home' }), (e) => e.status === 404);
});

test('Dismiss ends a pending proposal and leaves the status; the list shows history newest first, or just the pending ones', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, { status: 'in_review' });
  const old = propose(db, parent.id, [item('Old')]);
  const d = await api('POST', `/api/subtask-proposals/${old}/dismiss`, {}, {});
  assert.equal(d.status, 'dismissed');
  assert.equal(row(db, parent.id).status, 'in_review');
  assert.ok(events(db, parent.id).includes(`subtasks: subtask proposal #${old} dismissed`));
  assert.ok(all(db, "SELECT body FROM comments WHERE author = 'system'").some((c) => c.body === 'Subtask proposal dismissed.'));
  await assert.rejects(api('POST', `/api/subtask-proposals/${old}/dismiss`, {}, {}), status(null, 409, /already dismissed/));
  await assert.rejects(api('POST', '/api/subtask-proposals/999/dismiss', {}, {}), (e) => e.status === 404);
  const eng = engineer(db);
  const now = propose(db, parent.id, [item('New', { agent_id: eng })]);
  const hist = await api('GET', '/api/subtask-proposals', { ticket_id: String(parent.id) }, {});
  assert.deepEqual(hist.map((p) => p.id), [now, old]);
  assert.deepEqual([hist[0].items[0].agent_name, hist[0].ticket_title, hist[0].parent_jira_key], ['Analytics Engineer', 'Parent', '']);
  assert.deepEqual((await api('GET', '/api/subtask-proposals', {}, {})).map((p) => p.id), [now]);
  await assert.rejects(api('GET', '/api/subtask-proposals', { ticket_id: 'abc' }, {}), (e) => e.status === 400);
});

test('a ticket that reached Done behind the board cancels the proposal when Chris presses Create, and nothing is made', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, {});
  const pid = propose(db, parent.id, [item('One')]);
  run(db, "UPDATE tickets SET status = 'done' WHERE id = ?", parent.id);
  await assert.rejects(create(api, pid, [{ index: 0 }]), status(null, 409, /ticket is Done, so the proposal was cancelled/));
  assert.equal(get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', pid).status, 'cancelled');
  assert.equal(subs(db, parent.id).length, 0);
  assert.ok(events(db, parent.id).includes(`subtasks: subtask proposal #${pid} cancelled: the ticket is Done`));
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/subtask-create.test.js`
Expected: FAIL, `The requested module '../src/subtasks.js' does not provide an export named 'createSubtaskTicket'`.

- [ ] **Step 3: Implement in `src/subtasks.js`**

Replace the line `import { all, get, run, addEvent } from './db.js';` with `import { all, get, run, addEvent, sqlNow } from './db.js';` and append:

```js
const retrying = new Set(); // proposal ids whose Jira calls are in flight, so a second click cannot start another round

function agentOrNull(db, v) {
  if (v === '' || v == null) return null;
  const id = typeof v === 'boolean' ? NaN : Number(v);
  if (!Number.isInteger(id) || id <= 0 || !get(db, 'SELECT 1 FROM agents WHERE id = ? AND active = 1', id)) throw new SubtaskRefused('agent not found');
  return id;
}

// What Chris sent from the card. { index, title, agent_id, jira } picks an item of the proposal and may edit it; { title, body, agent_id, jira }
// with no index is an item he typed by hand. Everything is checked before anything is made.
function checkEntries(db, items, entries) {
  if (!Array.isArray(entries) || !entries.length) throw new SubtaskRefused('choose at least one subtask to create');
  if (entries.length > LIMITS.create) throw new SubtaskRefused(`create at most ${LIMITS.create} subtasks at a time`);
  const seen = new Set();
  return entries.map((e, n) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw new SubtaskRefused(`entry ${n + 1} must be an object`);
    const picked = e.index !== undefined && e.index !== null;
    let base = { title: '', body: '', agent_id: null, reason: '', jira: true };
    if (picked) {
      if (!Number.isInteger(e.index) || e.index < 0 || e.index >= items.length) throw new SubtaskRefused(`there is no item ${e.index}`);
      if (seen.has(e.index)) throw new SubtaskRefused(`item ${e.index} is listed twice`);
      seen.add(e.index);
      base = items[e.index];
    }
    const title = oneLine(e.title ?? base.title);
    if (title.length < LIMITS.title.min || title.length > LIMITS.title.max) throw new SubtaskRefused(`title must be ${LIMITS.title.min} to ${LIMITS.title.max} characters (it is ${title.length})`);
    const body = picked ? base.body : String(e.body ?? '').trim();
    if (body.length > LIMITS.body) throw new SubtaskRefused(`body is longer than ${LIMITS.body} characters`);
    return { index: picked ? e.index : null, title, body, agent_id: agentOrNull(db, 'agent_id' in e ? e.agent_id : base.agent_id), reason: base.reason, jira: 'jira' in e ? e.jira === true : base.jira !== false };
  });
}

// A board ticket for one subtask: Backlog, under the parent, the parent's area and repo, the chosen agent (or none). Depth is one:
// a ticket that is itself a subtask cannot have subtasks.
export function createSubtaskTicket(db, parent, { title, body = '', agent_id = null }) {
  if (parent.parent_id != null) throw new SubtaskRefused('a subtask cannot have subtasks', 400);
  const r = run(db, "INSERT INTO tickets (title, body, area, status, repo, agent_id, parent_id, source) VALUES (?, ?, ?, 'backlog', ?, ?, ?, 'manual')", title, body, parent.area, parent.repo, agent_id, parent.id);
  const id = Number(r.lastInsertRowid);
  addEvent(db, id, 'created', `created as a subtask of #${parent.id}`);
  return id;
}

function patchItem(db, proposalId, index, patch) {
  const row = get(db, 'SELECT items FROM subtask_proposals WHERE id = ?', proposalId);
  if (!row) return;
  const items = parseItems(row);
  if (!items[index]) return;
  items[index] = { ...items[index], ...patch };
  run(db, 'UPDATE subtask_proposals SET items = ? WHERE id = ?', JSON.stringify(items), proposalId);
}

// Why a Jira create cannot be tried now, or ''.
function writeBlock(parent, jira) {
  if (!parent?.jira_key) return 'the parent ticket has no Jira key.';
  if (!jira) return 'Jira is not available on this server.';
  const s = jira.writeStatus();
  return s.ok ? '' : s.reason;
}

// Makes the Jira sub-task for each listed item that wants one and has no key yet, one at a time. A failure marks that item with its
// error and goes on. The key goes on the board ticket inside the create lock, so the sync cannot import the issue as a duplicate.
// Safe to call again: an item that has a key (on the item, or on its ticket, checked again inside the lock) is skipped.
async function pushToJira({ db, jira, proposalId, indexes }) {
  for (const index of indexes) {
    const row = get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', proposalId);
    if (!row) return; // the parent went away
    const item = parseItems(row)[index];
    const parent = get(db, 'SELECT id, jira_key FROM tickets WHERE id = ?', row.ticket_id);
    const sub = item?.ticket_id ? get(db, 'SELECT id, jira_key FROM tickets WHERE id = ?', item.ticket_id) : null;
    if (!item || !item.jira || !sub || item.jira_key) continue;
    if (sub.jira_key) { patchItem(db, proposalId, index, { jira_key: sub.jira_key, jira_error: '' }); continue; }
    const why = writeBlock(parent, jira);
    if (why) { patchItem(db, proposalId, index, { jira_error: why }); continue; }
    try {
      await jira.withCreateLock(async () => {
        if (get(db, 'SELECT jira_key FROM tickets WHERE id = ?', sub.id)?.jira_key) return; // made while this call waited for its turn
        const made = await jira.createIssue({ parentKey: parent.jira_key, summary: item.title, description: item.body });
        run(db, 'UPDATE tickets SET jira_key = ? WHERE id = ?', made.key, sub.id);
        patchItem(db, proposalId, index, { jira_key: made.key, jira_error: '' });
        addEvent(db, sub.id, 'sync', `created in Jira as ${made.key}`);
      });
    } catch (e) { patchItem(db, proposalId, index, { jira_error: String(e.message || e).slice(0, 300) }); }
  }
}

// A proposal as the card shows it: who proposed, each item's agent name, the parent's Jira key, and whether Jira can be written now.
export function describeProposal(db, jira, row) {
  const ticket = get(db, 'SELECT title, jira_key FROM tickets WHERE id = ?', row.ticket_id);
  const agent = row.agent_id ? get(db, 'SELECT name, emoji FROM agents WHERE id = ?', row.agent_id) : null;
  const names = new Map(all(db, 'SELECT id, name FROM agents').map((a) => [a.id, a.name]));
  const write = !ticket?.jira_key ? { ok: false, reason: '' } : jira ? jira.writeStatus() : { ok: false, reason: 'Jira is not available on this server.' };
  return { ...row, items: parseItems(row).map((i) => ({ ...i, agent_name: names.get(i.agent_id) || '' })), ticket_title: ticket?.title || '',
    agent_name: agent?.name || '', agent_emoji: agent?.emoji || '', parent_jira_key: ticket?.jira_key || '', jira: write };
}

// One ticket's history, newest first; with no ticket, the pending proposals across the board.
export function listProposals(db, jira, { ticketId = null } = {}) {
  const rows = ticketId == null ? all(db, "SELECT * FROM subtask_proposals WHERE status = 'pending' ORDER BY id") : proposalsFor(db, ticketId);
  return rows.map((r) => describeProposal(db, jira, r));
}

// Cancels the ticket's pending proposal, if any, and says so on the ticket. Returns how many it cancelled.
export function cancelPendingProposal(db, ticketId, why) {
  const rows = all(db, "SELECT id, agent_id FROM subtask_proposals WHERE ticket_id = ? AND status = 'pending'", ticketId);
  for (const r of rows) {
    run(db, "UPDATE subtask_proposals SET status = 'cancelled', decided_at = ? WHERE id = ?", sqlNow(), r.id);
    run(db, "INSERT INTO comments (ticket_id, author, agent_id, body) VALUES (?, 'system', ?, ?)", ticketId, r.agent_id, `Subtask proposal cancelled: ${why}.`);
    addEvent(db, ticketId, 'subtasks', `subtask proposal #${r.id} cancelled: ${why}`);
  }
  return rows.length;
}

// Returns the described proposal, or null for an unknown id.
export function dismissProposal(db, jira, id) {
  const row = get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id);
  if (!row) return null;
  if (row.status !== 'pending') throw new SubtaskRefused(`this proposal is already ${row.status}`, 409);
  run(db, "UPDATE subtask_proposals SET status = 'dismissed', decided_at = ? WHERE id = ?", sqlNow(), id);
  run(db, "INSERT INTO comments (ticket_id, author, agent_id, body) VALUES (?, 'system', ?, 'Subtask proposal dismissed.')", row.ticket_id, row.agent_id);
  addEvent(db, row.ticket_id, 'subtasks', `subtask proposal #${id} dismissed`);
  return describeProposal(db, jira, get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id));
}

// Chris's Create. The board tickets are made and the proposal marked created in one transaction with no await in it, so a second click
// finds it created and is refused. Then each ticked item goes to Jira. Returns the described proposal, or null for an unknown id.
export async function createFromProposal({ db, jira, id, entries }) {
  const row = get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id);
  if (!row) return null;
  if (row.status !== 'pending') throw new SubtaskRefused(`this proposal is already ${row.status}`, 409);
  const parent = get(db, 'SELECT * FROM tickets WHERE id = ?', row.ticket_id);
  if (parent.status === 'done') { // Done by some other road (the Jira sync moves status directly): there is nothing left to split
    cancelPendingProposal(db, row.ticket_id, 'the ticket is Done');
    throw new SubtaskRefused('the ticket is Done, so the proposal was cancelled', 409);
  }
  const items = parseItems(row);
  const chosen = checkEntries(db, items, entries);
  const next = items.map((i) => ({ ...i }));
  const made = [];
  db.exec('BEGIN');
  try {
    for (const c of chosen) {
      const ticketId = createSubtaskTicket(db, parent, c);
      const kept = { title: c.title, body: c.body, agent_id: c.agent_id, reason: c.reason, jira: c.jira && !!parent.jira_key, ticket_id: ticketId, jira_key: '', jira_error: '' };
      if (c.index === null) next.push(kept); else next[c.index] = kept;
      made.push({ ticketId, index: c.index === null ? next.length - 1 : c.index, jira: kept.jira });
    }
    run(db, "UPDATE subtask_proposals SET status = 'created', items = ?, decided_at = ? WHERE id = ? AND status = 'pending'", JSON.stringify(next), sqlNow(), id);
    addEvent(db, parent.id, 'subtasks', `subtask proposal #${id}: created ${made.length} (${made.map((m) => `#${m.ticketId}`).join(', ')})`);
    if (parent.status === 'in_review') { // it was parked for this decision; it is the agent's and Chris's again
      run(db, "UPDATE tickets SET status = 'in_progress', archived_at = '' WHERE id = ?", parent.id);
      addEvent(db, parent.id, 'status', 'in_review -> in_progress (subtasks created)');
    }
    run(db, "UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", parent.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  retrying.add(id);
  try { await pushToJira({ db, jira, proposalId: id, indexes: made.filter((m) => m.jira).map((m) => m.index) }); }
  finally { retrying.delete(id); }
  return describeProposal(db, jira, get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id));
}

// Retry Jira: every created item that wants a Jira sub-task and has no key. Returns the described proposal, or null for an unknown id.
export async function retryJira({ db, jira, id }) {
  const row = get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id);
  if (!row) return null;
  if (row.status !== 'created') throw new SubtaskRefused(`nothing to retry: this proposal is ${row.status}`, 409);
  if (retrying.has(id)) throw new SubtaskRefused('Jira is already being tried for this proposal', 409);
  retrying.add(id);
  try {
    const todo = parseItems(row).map((it, i) => (it.jira && it.ticket_id && !it.jira_key ? i : -1)).filter((i) => i >= 0);
    await pushToJira({ db, jira, proposalId: id, indexes: todo });
  } finally { retrying.delete(id); }
  return describeProposal(db, jira, get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id));
}

// One subtask typed in by hand. It is recorded as a one-item proposal that is already created, so Retry Jira treats it like the others.
// Returns { ticket_id, proposal_id, jira_key, jira_error }, or null for an unknown parent.
export async function addSubtask({ db, jira, ticketId, fields }) {
  const parent = get(db, 'SELECT * FROM tickets WHERE id = ?', ticketId);
  if (!parent) return null;
  if (parent.parent_id != null) throw new SubtaskRefused('a subtask cannot have subtasks', 400);
  const f = fields && typeof fields === 'object' ? fields : {};
  const [c] = checkEntries(db, [], [{ title: f.title, body: f.body, agent_id: f.agent_id, jira: f.jira !== false }]);
  const tick = c.jira && !!parent.jira_key;
  let sub; let proposalId;
  db.exec('BEGIN');
  try {
    sub = createSubtaskTicket(db, parent, c);
    const one = [{ title: c.title, body: c.body, agent_id: c.agent_id, reason: '', jira: tick, ticket_id: sub, jira_key: '', jira_error: '' }];
    proposalId = Number(run(db, "INSERT INTO subtask_proposals (ticket_id, status, items, decided_at) VALUES (?, 'created', ?, ?)", parent.id, JSON.stringify(one), sqlNow()).lastInsertRowid);
    addEvent(db, parent.id, 'subtasks', `subtask #${sub} added by hand`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  if (tick) {
    retrying.add(proposalId);
    try { await pushToJira({ db, jira, proposalId, indexes: [0] }); } finally { retrying.delete(proposalId); }
  }
  const made = parseItems(get(db, 'SELECT items FROM subtask_proposals WHERE id = ?', proposalId))[0];
  return { ticket_id: sub, proposal_id: proposalId, jira_key: made.jira_key, jira_error: made.jira_error };
}
```

- [ ] **Step 4: The routes**

`src/api.js`: replace the import added in Task 4 (`import { createProposal, SubtaskRefused } from './subtasks.js';`) with:

```js
import { createProposal, createFromProposal, dismissProposal, retryJira, addSubtask, listProposals, SubtaskRefused } from './subtasks.js';
```

and add this block directly above the line `  // Called by a run's MCP server with that run's token (ctx.callerRunId is set by http.js). Never by the UI.`:

```js
  // Subtask proposals. Create, Retry Jira and hand-add are Chris's: http.js refuses a run token on them and, in the app, asks for the decide
  // secret (ctx.callerRunId is only ever set on /api/delegate/*, so the checks here are a second line). Dismiss and the list are plain.
  const subtaskCall = async (fn) => { try { return await fn(); } catch (e) { if (e instanceof SubtaskRefused) throw new HttpError(e.status, e.message); throw e; } };
  const orNotFound = (v, what) => { if (!v) throw new HttpError(404, `${what} not found`); return v; };
  on('GET', '/api/subtask-proposals', ({ query }) => {
    if (query.ticket_id !== undefined && !/^\d+$/.test(String(query.ticket_id))) throw new HttpError(400, 'ticket_id must be a whole number');
    return listProposals(db, jira, { ticketId: query.ticket_id === undefined ? null : Number(query.ticket_id) });
  });
  on('POST', '/api/subtask-proposals/:id/create', ({ ctx, params, body }) => {
    if (ctx.callerRunId != null) throw new HttpError(403, 'a run cannot create subtasks');
    return subtaskCall(async () => orNotFound(await createFromProposal({ db, jira, id: Number(params.id), entries: body.items }), 'proposal'));
  });
  on('POST', '/api/subtask-proposals/:id/retry-jira', ({ ctx, params }) => {
    if (ctx.callerRunId != null) throw new HttpError(403, 'a run cannot create Jira issues');
    return subtaskCall(async () => orNotFound(await retryJira({ db, jira, id: Number(params.id) }), 'proposal'));
  });
  on('POST', '/api/subtask-proposals/:id/dismiss', ({ params }) => subtaskCall(async () => orNotFound(dismissProposal(db, jira, Number(params.id)), 'proposal')));
  on('POST', '/api/tickets/:id/subtasks', ({ ctx, params, body }) => {
    if (ctx.callerRunId != null) throw new HttpError(403, 'a run cannot add subtasks');
    return subtaskCall(async () => {
      const r = orNotFound(await addSubtask({ db, jira, ticketId: Number(params.id), fields: body }), 'ticket');
      return { ticket: ticketWithAgent(db, r.ticket_id), proposal_id: r.proposal_id, jira_key: r.jira_key, jira_error: r.jira_error };
    });
  });
```

- [ ] **Step 5: Run to confirm it passes**

Run: `node --no-warnings --test test/subtask-create.test.js test/subtask-propose.test.js test/api.test.js`
Expected: PASS (15 new tests).

- [ ] **Step 6: Commit**

```bash
git add src/subtasks.js src/api.js test/subtask-create.test.js
git commit -S -m "feat(subtasks): Create, hand-added, Dismiss and Retry Jira, with per-item Jira failures" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 6: The decide gate

**Files:**
- Modify: `src/http.js`
- Test: `test/subtask-decide-secret.test.js`

Create, Retry Jira and hand-add are Chris's, like a Fable decision: a live run token is refused by name (even with no board token set), and in the app they need the decide secret. Dismiss and the list are not gated: they make nothing.

- [ ] **Step 1: Write the failing tests**

```js
// test/subtask-decide-secret.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHandler } from '../src/http.js';
import { testApp, ended } from './helpers.js';
import { serve, mkParent } from './subtask-helpers.js';

// The gated routes with a recording api: what matters is whether the request reaches it.
async function recorder(opts) {
  const reached = [];
  const api = async (method, path) => { reached.push(`${method} ${path}`); return { ok: true }; };
  const server = http.createServer(createHandler({ api, ...opts }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, reached, close: () => new Promise((r) => server.close(r)) };
}
const GATED = ['/api/subtask-proposals/3/create', '/api/subtask-proposals/3/retry-jira', '/api/tickets/5/subtasks'];
const OPEN = ['/api/subtask-proposals/3/dismiss', '/api/subtask-proposals', '/api/tickets/5/run-all', '/api/tickets/5/links'];
const post = (s, headers = {}, path = GATED[0]) => fetch(`${s.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer board', ...headers }, body: '{}' });

test('with a decide secret required: no header, a wrong header and a run token are refused on every gated route; the right header gets through', async () => {
  const decide = { required: true, secret: 'the-secret' };
  const s = await recorder({ token: 'board', decide, delegateAuth: (t) => (t === 'run-tok' ? 7 : null) });
  try {
    for (const p of GATED) {
      assert.equal((await post(s, {}, p)).status, 403);
      assert.equal((await post(s, { 'x-claude-board-decide': 'wrong' }, p)).status, 403);
      assert.equal((await post(s, { 'x-claude-board-decide': 'the-secret', authorization: 'Bearer run-tok' }, p)).status, 403, 'a run token never decides, even with the header');
    }
    assert.deepEqual(s.reached, []);
    for (const p of GATED) assert.equal((await post(s, { 'x-claude-board-decide': 'the-secret' }, p)).status, 200);
    assert.deepEqual(s.reached, GATED.map((p) => `POST ${p}`));
    s.reached.length = 0;
    for (const p of OPEN) assert.equal((await post(s, {}, p)).status, 200, `${p} needs only the board token`);
  } finally { await s.close(); }
});

test('until the secret has arrived from the app, the gated routes refuse everything; the fable decide route is still gated too', async () => {
  const decide = { required: true, secret: '' };
  const s = await recorder({ token: 'board', decide });
  try {
    for (const p of [...GATED, '/api/model-requests/3/decide']) assert.equal((await post(s, {}, p)).status, 503);
    assert.deepEqual(s.reached, []);
    decide.secret = 'arrived';
    assert.equal((await post(s, { 'x-claude-board-decide': 'arrived' })).status, 200);
  } finally { await s.close(); }
});

test('when no secret is required (standalone, tests) the board token or nothing is enough, and run tokens are still refused', async () => {
  const s = await recorder({ token: 'board', decide: { required: false, secret: '' }, delegateAuth: (t) => (t === 'run-tok' ? 7 : null) });
  const open = await recorder({ delegateAuth: (t) => (t === 'run-tok' ? 7 : null) });
  try {
    for (const p of GATED) {
      assert.equal((await post(s, {}, p)).status, 200);
      assert.equal((await post(s, { authorization: 'Bearer run-tok' }, p)).status, 403);
      assert.equal((await post(s, { authorization: 'Bearer nope' }, p)).status, 401);
      assert.equal((await post(open, { authorization: '' }, p)).status, 200);
      assert.equal((await post(open, { authorization: 'Bearer run-tok' }, p)).status, 403);
    }
  } finally { await s.close(); await open.close(); }
});

test('through the real api: a live run token is refused on every gated route with or without a board token; the board token passes the guard; dismiss is not gated', async () => {
  const { api, db, runner } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  let open; let guarded;
  try {
    open = await serve({ api, runner, db, token: '' }); // served first so the held run gets a token
    const held = await mkParent(api, db, {});
    const r = await api('POST', `/api/tickets/${held.id}/runs`, {}, { text: 'hold' });
    const runToken = [...runner.tokens].find(([, rid]) => rid === r.id)[0];
    const paths = ['/api/subtask-proposals/1/create', '/api/subtask-proposals/1/retry-jira', `/api/tickets/${held.id}/subtasks`];
    const call = (base, auth, p) => fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, body: '{}' });
    for (const p of paths) assert.equal((await call(open.base, `Bearer ${runToken}`, p)).status, 403);
    await open.close(); open = null;
    guarded = await serve({ api, runner, db, token: 'boardtok' });
    for (const p of paths) {
      assert.equal((await call(guarded.base, `Bearer ${runToken}`, p)).status, 403);
      assert.equal((await call(guarded.base, '', p)).status, 401);
    }
    assert.equal((await call(guarded.base, 'Bearer boardtok', '/api/subtask-proposals/999/create')).status, 404, 'the board token passes the guard');
    assert.equal((await call(guarded.base, 'Bearer boardtok', '/api/subtask-proposals/999/dismiss')).status, 404);
    const stopped = ended(runner, r.id);
    await api('POST', `/api/runs/${r.id}/stop`, {}, {});
    await stopped;
  } finally { delete process.env.FAKE_CLAUDE_MODE; await open?.close(); await guarded?.close(); }
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/subtask-decide-secret.test.js`
Expected: FAIL, the gated routes answer 200 or 401 where 403 or 503 is expected.

- [ ] **Step 3: Implement in `src/http.js`**

Replace the line `const DECIDE_ROUTE = /^\/api\/model-requests\/[^/]+\/decide$/;` with:

```js
// The routes only Chris may use: a Fable decision, creating subtasks from a proposal, Retry Jira, and adding a subtask by hand
// (the last three can create Jira issues, so they are gated like a decision, not like a Run button).
const DECIDE_ROUTE = /^\/api\/(model-requests\/[^/]+\/decide|subtask-proposals\/[^/]+\/(create|retry-jira)|tickets\/[^/]+\/subtasks)$/;
```

In `createHandler`, replace the line `        if (isDecide && runBearer && delegateAuth && delegateAuth(runBearer[1]) != null) return send(403, { error: 'a run token cannot decide a model request' });` with:

```js
        if (isDecide && runBearer && delegateAuth && delegateAuth(runBearer[1]) != null) return send(403, { error: 'a run token cannot make this decision' });
```

and replace `          if (!decideSecretOk(req, decide)) return send(403, { error: 'deciding a model request needs the app window' });` with:

```js
          if (!decideSecretOk(req, decide)) return send(403, { error: 'this decision needs the app window' });
```

Also change the comment line that starts `// Only Chris decides a Fable request.` so it starts `// Only Chris decides a Fable request or creates subtasks.`

- [ ] **Step 4: Run to confirm it passes, with the older gate tests**

Run: `node --no-warnings --test test/subtask-decide-secret.test.js test/fable-decide-secret.test.js test/fable-e2e.test.js test/http.test.js`
Expected: PASS (4 new tests; the Fable gate tests check status codes, not the message text).

- [ ] **Step 5: Commit**

```bash
git add src/http.js test/subtask-decide-secret.test.js
git commit -S -m "feat(subtasks): creating subtasks, Retry Jira and hand-add need the decide gate" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Cancel rules and the all-done notice

**Files:**
- Modify: `src/subtasks.js`, `src/api.js`
- Test: `test/subtask-cancel.test.js`

Rules (the Fable rules): moving the ticket to Done cancels a pending proposal; deleting the ticket removes it (the foreign key cascades) and its subtasks stay as ordinary tickets (`ON DELETE SET NULL`); **Stop leaves it**. The notice: when a ticket moves to Done through the board and every subtask of its parent is now Done, the parent gets one notice and one event. The event text names the set of subtasks, so the same set never notifies twice, and a new subtask added later can.

- [ ] **Step 1: Write the failing tests**

```js
// test/subtask-cancel.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get } from '../src/db.js';
import { cancelPendingProposal, createSubtaskTicket } from '../src/subtasks.js';
import { testApp, ended } from './helpers.js';
import { mkParent, item, propose } from './subtask-helpers.js';

const state = (db, id) => get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', id).status;
const sub = (db, parentId, title) => createSubtaskTicket(db, get(db, 'SELECT * FROM tickets WHERE id = ?', parentId), { title });
const done = (api, id) => api('PATCH', `/api/tickets/${id}`, {}, { status: 'done' });

test('moving the ticket to Done cancels its pending proposal, with an event and a comment; other moves leave it pending', async () => {
  const { api, db } = testApp();
  const t = await mkParent(api, db, { status: 'in_review' });
  const pid = propose(db, t.id, [item('One job')]);
  await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'in_progress' });
  await api('PATCH', `/api/tickets/${t.id}`, {}, { title: 'Renamed' });
  assert.equal(state(db, pid), 'pending');
  await done(api, t.id);
  assert.equal(state(db, pid), 'cancelled');
  assert.match(get(db, 'SELECT decided_at FROM subtask_proposals WHERE id = ?', pid).decided_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.ok(all(db, "SELECT detail FROM ticket_events WHERE kind = 'subtasks'").some((e) => e.detail === `subtask proposal #${pid} cancelled: the ticket was moved to Done`));
  assert.ok(all(db, "SELECT body FROM comments WHERE author = 'system'").some((c) => c.body === 'Subtask proposal cancelled: the ticket was moved to Done.'));
  await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'done', title: 'Again' });
  assert.equal(all(db, "SELECT id FROM ticket_events WHERE kind = 'subtasks'").length, 1, 'done to done cancels nothing and writes nothing');
  assert.deepEqual(await api('GET', '/api/subtask-proposals', {}, {}), [], 'a cancelled proposal is not pending any more');
});

test('cancelPendingProposal returns how many it cancelled and ignores decided rows', async () => {
  const { api, db } = testApp();
  const t = await mkParent(api, db, {});
  assert.equal(cancelPendingProposal(db, t.id, 'no longer needed'), 0);
  const pid = propose(db, t.id, [item('One job')]);
  db.prepare("UPDATE subtask_proposals SET status = 'dismissed' WHERE id = ?").run(pid);
  assert.equal(cancelPendingProposal(db, t.id, 'no longer needed'), 0);
  const again = propose(db, t.id, [item('Another job')]);
  assert.equal(cancelPendingProposal(db, t.id, 'no longer needed'), 1);
  assert.equal(state(db, again), 'cancelled');
});

test('deleting the parent removes its proposals and keeps its subtasks as ordinary tickets', async () => {
  const { api, db } = testApp();
  const t = await mkParent(api, db, {});
  propose(db, t.id, [item('One job')]);
  const child = sub(db, t.id, 'Kept child');
  await api('DELETE', `/api/tickets/${t.id}`, {}, {});
  assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 0);
  assert.deepEqual({ ...get(db, 'SELECT title, parent_id FROM tickets WHERE id = ?', child) }, { title: 'Kept child', parent_id: null });
  assert.deepEqual(await api('GET', '/api/subtask-proposals', { ticket_id: String(t.id) }, {}), []);
});

test('Stop does not cancel a pending proposal: it stays pending after the run has ended', async () => {
  const { api, db, runner } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await mkParent(api, db, {});
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const pid = propose(db, t.id, [item('One job')]);
    const stopped = ended(runner, r.id);
    assert.equal((await api('POST', `/api/runs/${r.id}/stop`, {}, {})).stopped, true);
    await stopped;
    assert.equal(get(db, 'SELECT status FROM runs WHERE id = ?', r.id).status, 'stopped');
    assert.equal(state(db, pid), 'pending');
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('the last subtask reaching Done sends one notice; a partial finish, a repeat and a move that is not to Done send none; a new subtask makes a new notice possible', async () => {
  const { api, db, runner } = testApp();
  const notes = [];
  runner.notify = (n) => notes.push(n);
  const t = await mkParent(api, db, {});
  const a = sub(db, t.id, 'Sub A'); const b = sub(db, t.id, 'Sub B');
  await done(api, a);
  await api('PATCH', `/api/tickets/${b}`, {}, { status: 'in_progress' });
  assert.deepEqual(notes, []);
  await done(api, b);
  assert.deepEqual(notes, [{ title: 'Subtasks done', body: 'All 2 subtasks of Parent are done', ticket_id: t.id }]);
  assert.ok(all(db, "SELECT detail FROM ticket_events WHERE ticket_id = ? AND kind = 'subtasks'", t.id).some((e) => e.detail === `all 2 subtasks done: #${a}, #${b}`));
  assert.equal(get(db, 'SELECT status FROM tickets WHERE id = ?', t.id).status, 'in_progress', 'the parent status is never changed for it');
  await api('PATCH', `/api/tickets/${b}`, {}, { status: 'backlog' });
  await done(api, b);
  assert.equal(notes.length, 1, 'the same set does not notify twice');
  const c = sub(db, t.id, 'Sub C');
  await done(api, c);
  assert.equal(notes.length, 2);
  assert.equal(notes[1].body, 'All 3 subtasks of Parent are done');
  const solo = await mkParent(api, db, { title: 'Solo' });
  await done(api, sub(db, solo.id, 'Only one'));
  assert.equal(notes[2].body, 'The subtask of Solo is done');
  const plain = await mkParent(api, db, { title: 'No children' });
  await done(api, plain.id);
  assert.equal(notes.length, 3, 'a ticket with no parent notifies nobody');
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/subtask-cancel.test.js`
Expected: FAIL, `Done` does not cancel the proposal (`'pending' !== 'cancelled'`) and no notice is sent.

- [ ] **Step 3: Implement**

`src/subtasks.js`: append:

```js
// When every subtask of a parent is Done, the parent gets one notice and one event ("all 3 subtasks done: #4, #5, #6"). The event text
// names the set, so the same set never notifies twice and a subtask added later can. The parent's own status is never changed.
export function checkSubtasksDone(db, runner, parentId) {
  const kids = all(db, 'SELECT id, status FROM tickets WHERE parent_id = ? ORDER BY id', parentId);
  if (!kids.length || kids.some((k) => k.status !== 'done')) return false;
  const parent = get(db, 'SELECT title FROM tickets WHERE id = ?', parentId);
  if (!parent) return false;
  const detail = `all ${kids.length} subtasks done: ${kids.map((k) => `#${k.id}`).join(', ')}`;
  if (get(db, "SELECT 1 FROM ticket_events WHERE ticket_id = ? AND kind = 'subtasks' AND detail = ?", parentId, detail)) return false;
  addEvent(db, parentId, 'subtasks', detail);
  const body = kids.length === 1 ? `The subtask of ${parent.title} is done` : `All ${kids.length} subtasks of ${parent.title} are done`;
  try { runner.notify?.({ title: 'Subtasks done', body, ticket_id: parentId }); } catch (e) { console.error('subtasks notify failed', e); }
  return true;
}
```

`src/api.js`: replace the import line from Task 5 with:

```js
import { createProposal, createFromProposal, dismissProposal, retryJira, addSubtask, listProposals, cancelPendingProposal, checkSubtasksDone, SubtaskRefused } from './subtasks.js';
```

and in the `PATCH /api/tickets/:id` route replace the line

```js
    if ('status' in f && f.status === 'done' && before.status !== 'done') cancelPendingFable(db, id, 'the ticket was moved to Done'); // Stop does not cancel; Done does
```

with:

```js
    if ('status' in f && f.status === 'done' && before.status !== 'done') { cancelPendingFable(db, id, 'the ticket was moved to Done'); cancelPendingProposal(db, id, 'the ticket was moved to Done'); } // Stop does not cancel; Done does
```

and directly under the line ``    if ('status' in f && f.status !== before.status) addEvent(db, id, 'status', `${before.status} -> ${f.status}`);`` add:

```js
    if ('status' in f && f.status === 'done' && before.status !== 'done' && before.parent_id != null) checkSubtasksDone(db, runner, before.parent_id); // the last subtask of a parent sends one notice
```

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test test/subtask-cancel.test.js test/fable-cancel.test.js test/subtask-create.test.js test/api.test.js`
Expected: PASS (5 new tests).

- [ ] **Step 5: Commit**

```bash
git add src/subtasks.js src/api.js test/subtask-cancel.test.js
git commit -S -m "feat(subtasks): Done cancels a pending proposal, Stop leaves it, one notice when all subtasks are Done" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Run all, Stop all and the queue

**Files:**
- Create: `src/runner/subtask-queue.js`
- Modify: `src/api.js`, `server.js`, `test/helpers.js`, `test/http.test.js`
- Test: `test/subtask-queue.test.js`

The queue is in memory, so after a restart queued subtasks are simply still in Backlog. It listens to the runner's `end` event, which `finish()` emits after the run leaves `active`, so a slot is free by the time the next one is started. Tests hold runs open with the fake CLI's `slow` mode, so no run finishes by itself and the counts are exact.

- [ ] **Step 1: Write the failing tests**

```js
// test/subtask-queue.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get, run } from '../src/db.js';
import { setSetting } from '../src/settings.js';
import { createSubtaskTicket } from '../src/subtasks.js';
import { testApp, ended } from './helpers.js';
import { mkParent, reviewer } from './subtask-helpers.js';
import { sleep } from './jira-fake.js';

// A parent with n Backlog subtasks, each with the Reviewer.
async function family(api, db, n) {
  const parent = await mkParent(api, db, {});
  const p = get(db, 'SELECT * FROM tickets WHERE id = ?', parent.id);
  const ids = Array.from({ length: n }, (_, i) => createSubtaskTicket(db, p, { title: `Sub ${i + 1}`, agent_id: reviewer(db) }));
  return { parent, ids };
}
const runAll = (api, id) => api('POST', `/api/tickets/${id}/run-all`, {}, {});
const stat = (db, id) => get(db, 'SELECT status FROM tickets WHERE id = ?', id).status;
const live = (runner, ids) => ids.map((id) => runner.activeRunId(id) != null);

test('Run all starts up to the limit, queues the rest in order, moves started ones to In progress, and starts the next when a run ends', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '2');
    const { parent, ids } = await family(api, db, 4);
    const out = await runAll(api, parent.id);
    assert.deepEqual([out.started, out.queued, out.failed], [[ids[0], ids[1]], [ids[2], ids[3]], []]);
    assert.deepEqual(live(runner, ids), [true, true, false, false]);
    assert.deepEqual(ids.map((id) => stat(db, id)), ['in_progress', 'in_progress', 'backlog', 'backlog']);
    assert.deepEqual(queue.ids(), [ids[2], ids[3]]);
    assert.ok(all(db, 'SELECT detail FROM ticket_events WHERE ticket_id = ?', ids[0]).some((e) => e.detail === 'backlog -> in_progress (Run all)'));
    const first = runner.activeRunId(ids[0]);
    const over = ended(runner, first);
    runner.stop(first);
    await over;
    assert.deepEqual(live(runner, ids), [false, true, true, false], 'the third started when the first ended');
    assert.deepEqual(queue.ids(), [ids[3]]);
    assert.equal(stat(db, ids[2]), 'in_progress');
    assert.ok(runner.activeRoots().length <= 2);
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('Run all starts only Backlog subtasks with an agent and no active run, and a second click starts and queues nothing new', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '1');
    const { parent, ids } = await family(api, db, 5);
    run(db, 'UPDATE tickets SET agent_id = NULL WHERE id = ?', ids[1]); // no agent
    run(db, "UPDATE tickets SET status = 'in_progress' WHERE id = ?", ids[2]); // not Backlog
    run(db, "UPDATE tickets SET status = 'done' WHERE id = ?", ids[3]);
    const other = await mkParent(api, db, { title: 'Other parent' });
    const stray = createSubtaskTicket(db, get(db, 'SELECT * FROM tickets WHERE id = ?', other.id), { title: 'Not ours', agent_id: reviewer(db) });
    const out = await runAll(api, parent.id);
    assert.deepEqual([out.started, out.queued], [[ids[0]], [ids[4]]]);
    assert.equal(runner.activeRunId(stray), null, "another parent's subtasks are left alone");
    const again = await runAll(api, parent.id);
    assert.deepEqual([again.started, again.queued, again.failed], [[], [], []]);
    assert.deepEqual(queue.ids(), [ids[4]]);
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('Stop all stops the running subtasks and empties the queue for that parent; running ones stay In progress, queued ones stay in Backlog', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '2');
    const { parent, ids } = await family(api, db, 4);
    await runAll(api, parent.id);
    const runs = [runner.activeRunId(ids[0]), runner.activeRunId(ids[1])];
    const over = runs.map((r) => ended(runner, r));
    const out = await api('POST', `/api/tickets/${parent.id}/stop-all`, {}, {});
    assert.deepEqual(out, { stopped: 2, dequeued: 2 });
    await Promise.all(over);
    await sleep(50);
    assert.deepEqual(live(runner, ids), [false, false, false, false], 'nothing started from the queue after the stops');
    assert.deepEqual(queue.ids(), []);
    assert.deepEqual(ids.map((id) => stat(db, id)), ['in_progress', 'in_progress', 'backlog', 'backlog']);
    assert.deepEqual(runs.map((r) => get(db, 'SELECT status FROM runs WHERE id = ?', r).status), ['stopped', 'stopped']);
    assert.deepEqual(await api('POST', `/api/tickets/${parent.id}/stop-all`, {}, {}), { stopped: 0, dequeued: 0 });
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('only runs on subtask tickets use a slot: an ordinary ticket running does not hold one back', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '1');
    const plain = await mkParent(api, db, { title: 'Ordinary' });
    await api('POST', `/api/tickets/${plain.id}/runs`, {}, { text: 'hold' });
    const { parent, ids } = await family(api, db, 2);
    const out = await runAll(api, parent.id);
    assert.deepEqual([out.started, out.queued], [[ids[0]], [ids[1]]]);
    assert.equal(runner.activeRoots().length, 2);
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('a start that fails is reported, noted on the ticket, leaves it in Backlog and does not block the rest', async () => {
  const { api, db, runner, queue } = testApp();
  runner.binOverride = '/nonexistent/claude';
  const { parent, ids } = await family(api, db, 2);
  const out = await runAll(api, parent.id);
  assert.deepEqual(out.started, []);
  assert.deepEqual(out.failed.map((f) => f.id), ids);
  assert.ok(out.failed.every((f) => /claude binary not set or missing/.test(f.error)));
  assert.deepEqual(ids.map((id) => stat(db, id)), ['backlog', 'backlog']);
  assert.deepEqual(queue.ids(), []);
  assert.ok(all(db, "SELECT body FROM comments WHERE ticket_id = ? AND author = 'system'", ids[0]).some((c) => /^Run all could not start this subtask: claude binary not set or missing/.test(c.body)));
  assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0);
});

test('a queued subtask that was deleted, moved on or detached from its parent is skipped when its turn comes', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '1');
    const { parent, ids } = await family(api, db, 4);
    await runAll(api, parent.id);
    assert.deepEqual(queue.ids(), [ids[1], ids[2], ids[3]]);
    await api('DELETE', `/api/tickets/${ids[1]}`, {}, {});
    run(db, "UPDATE tickets SET status = 'done' WHERE id = ?", ids[2]);
    const first = runner.activeRunId(ids[0]);
    const over = ended(runner, first);
    runner.stop(first);
    await over;
    assert.deepEqual(live(runner, ids), [false, false, false, true], 'the fourth started; the deleted and the Done ones were skipped');
    assert.deepEqual(queue.ids(), []);
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('run-all and stop-all: 404 for an unknown ticket, 400 when it has no subtasks', async () => {
  const { api, db } = testApp();
  const t = await mkParent(api, db, {});
  for (const verb of ['run-all', 'stop-all']) {
    await assert.rejects(api('POST', `/api/tickets/9999/${verb}`, {}, {}), (e) => e.status === 404);
  }
  await assert.rejects(runAll(api, t.id), (e) => e.status === 400 && /no subtasks/.test(e.message));
  await assert.rejects(api('POST', `/api/tickets/${t.id}/stop-all`, {}, {}), (e) => e.status === 400 && /no subtasks/.test(e.message));
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/subtask-queue.test.js`
Expected: FAIL, `Cannot read properties of undefined (reading 'ids')` (no `queue` from `testApp`) and no `run-all` route.

- [ ] **Step 3: Create `src/runner/subtask-queue.js`**

```js
// Run all for a parent's subtasks, with a limit on how many go at once. The queue is in memory: after a restart the queued subtasks are
// simply still in Backlog. It starts the next one when a root run ends (the runner emits 'end' after the run has left `active`).
import { all, get, run, addEvent } from '../db.js';
import { getSetting } from '../settings.js';
import { RunRefused } from './runner.js';

export class SubtaskQueue {
  constructor({ db, runner }) {
    this.db = db; this.runner = runner; this.queue = []; this.pumping = false; this.again = false; this.closed = false;
    runner.on('event', (ev) => { if (ev.kind === 'end') { try { this.pump(); } catch (e) { console.error('subtask queue failed', e); } } });
  }

  // On shutdown (and at the end of a test): empty the queue and start nothing more, so the runs that runner.stopAll ends do not make room for new ones.
  close() { this.closed = true; this.queue = []; }
  limit() { const n = Number.parseInt(getSetting(this.db, 'parallel_runs'), 10); return Math.min(Math.max(Number.isNaN(n) ? 3 : n, 1), 8); }
  ids() { return [...this.queue]; }
  isQueued(id) { return this.queue.includes(id); }
  // Root runs now going on subtask tickets, of any parent. Runs on ordinary tickets do not use a slot.
  running() { return this.runner.activeRoots().filter((r) => get(this.db, 'SELECT parent_id FROM tickets WHERE id = ?', r.ticket_id)?.parent_id != null).length; }
  free() { return this.limit() - this.running(); }

  // Backlog subtasks of the parent that have an agent, no active run and no place in the queue.
  eligible(parentId) {
    return all(this.db, "SELECT id FROM tickets WHERE parent_id = ? AND status = 'backlog' AND agent_id IS NOT NULL ORDER BY id", parentId)
      .map((r) => r.id).filter((id) => !this.runner.runsOnTicket(id).length && !this.isQueued(id));
  }

  // Starts what fits and queues the rest. Answers which started, which wait, and which could not start (with the reason).
  runAll(parentId) {
    const ids = this.eligible(parentId);
    this.queue.push(...ids);
    const out = this.pump();
    return { started: out.started.filter((id) => ids.includes(id)), queued: ids.filter((id) => this.isQueued(id)), failed: out.failed.filter((f) => ids.includes(f.id)) };
  }

  // Empties the queue for this parent, then stops every running subtask of it (however it was started).
  stopAll(parentId) {
    const kids = all(this.db, 'SELECT id FROM tickets WHERE parent_id = ?', parentId).map((r) => r.id);
    const dequeued = this.queue.filter((id) => kids.includes(id)).length;
    this.queue = this.queue.filter((id) => !kids.includes(id));
    let stopped = 0;
    for (const id of kids) { const rid = this.runner.activeRunId(id); if (rid != null && this.runner.stop(rid)) stopped++; }
    return { stopped, dequeued };
  }

  // Starts queued subtasks while there is a free slot. A start can end a run at once (it fails to spawn), which emits 'end' and calls
  // pump again from inside; that call only asks the loop below to go round once more.
  pump() {
    const out = { started: [], failed: [] };
    if (this.closed) return out;
    if (this.pumping) { this.again = true; return out; }
    this.pumping = true;
    try {
      do {
        this.again = false;
        while (this.queue.length && this.free() > 0) {
          const id = this.queue.shift();
          const r = this.#startOne(id);
          if (r === true) out.started.push(id); else if (r) out.failed.push({ id, error: r });
        }
      } while (this.again);
    } finally { this.pumping = false; }
    return out;
  }

  // true: started. A string: why it could not. null: skipped, because the ticket changed since it was queued.
  #startOne(id) {
    const db = this.db;
    const t = get(db, 'SELECT id, status, agent_id, parent_id FROM tickets WHERE id = ?', id);
    if (!t || t.parent_id == null || t.status !== 'backlog' || t.agent_id == null || this.runner.runsOnTicket(id).length) return null;
    try { this.runner.start({ ticketId: id }); }
    catch (e) {
      const why = e instanceof RunRefused ? e.message : `could not start claude: ${e.message}`;
      run(db, "INSERT INTO comments (ticket_id, author, body) VALUES (?, 'system', ?)", id, `Run all could not start this subtask: ${why}`);
      addEvent(db, id, 'subtasks', `could not start from Run all: ${why}`);
      return why;
    }
    run(db, "UPDATE tickets SET status = 'in_progress', updated_at = datetime('now') WHERE id = ?", id);
    addEvent(db, id, 'status', 'backlog -> in_progress (Run all)');
    return true;
  }
}
```

- [ ] **Step 4: Wire it in**

`src/api.js`: add `import { SubtaskQueue } from './runner/subtask-queue.js';` under the Task 7 import line; replace `export function makeApi({ db, cfg, runner, inbox = null, jira = null, usage = null, login = null, share = null, watch = null, links = null, revealPath = null, team = null }) {` with `export function makeApi({ db, cfg, runner, inbox = null, jira = null, usage = null, login = null, share = null, watch = null, links = null, revealPath = null, team = null, subtaskQueue = new SubtaskQueue({ db, runner }) }) {`; and add these routes directly under the line `  on('POST', '/api/runs/:id/stop', ({ params }) => ({ stopped: runner.stop(Number(params.id)) }));`:

```js
  // Run all and Stop all for a parent's subtasks (see runner/subtask-queue.js). Run all spends money, so it is a UI action with the
  // board token like the Run button; it never starts a ticket that has no agent.
  const needSubtasks = (id) => { const t = needTicket(id); if (!get(db, 'SELECT 1 FROM tickets WHERE parent_id = ?', t)) throw new HttpError(400, 'this ticket has no subtasks'); return t; };
  on('POST', '/api/tickets/:id/run-all', ({ params }) => subtaskQueue.runAll(needSubtasks(params.id)));
  on('POST', '/api/tickets/:id/stop-all', ({ params }) => subtaskQueue.stopAll(needSubtasks(params.id)));
```

`server.js`: add `import { SubtaskQueue } from './src/runner/subtask-queue.js';` under the `WatchMonitor` import, add `const subtaskQueue = new SubtaskQueue({ db, runner });` under the line `const watch = new WatchMonitor({ db, runner, notify });`, replace `const api = makeApi({ db, cfg: config, runner, inbox, jira, usage, login, share, watch, links: linkMonitor, revealPath });` with `const api = makeApi({ db, cfg: config, runner, inbox, jira, usage, login, share, watch, links: linkMonitor, revealPath, subtaskQueue });`, and in `shutdown()` replace `runner.stopAll();` with `subtaskQueue.close(); runner.stopAll();` (stopping the runs must not start queued ones).

`test/http.test.js`: the queue keeps one permanent listener on the runner's `event`, so the test that counts listeners must count against that. In the test `sse: replay then live end on stop, listener removed afterwards`: add the line `  const base = runner.listenerCount('event'); // the subtask queue keeps one listener of its own, so count against that` directly under the line `  const t = await api('POST', '/api/tickets', {}, { title: 'slow', area: 'work' });`; replace `assert.equal(runner.listenerCount('event') >= 1, true);` with `assert.equal(runner.listenerCount('event') > base, true);`; and replace `assert.equal(runner.listenerCount('event'), 0);` with `assert.equal(runner.listenerCount('event'), base);`.

`test/helpers.js`: add `import { SubtaskQueue } from '../src/runner/subtask-queue.js';` under the `WatchMonitor` import; add `const queue = new SubtaskQueue({ db, runner });` under the line `const watch = new WatchMonitor({ db, runner }); // not started: tests drive tick() and checkNow() themselves`; replace `const api = makeApi({ db, cfg, runner, jira: sync, usage, login, watch, links: linkMonitor, revealPath, team: { downloads: downloadsDir, reveal: () => {} } });` with `const api = makeApi({ db, cfg, runner, jira: sync, usage, login, watch, links: linkMonitor, revealPath, subtaskQueue: queue, team: { downloads: downloadsDir, reveal: () => {} } });`; and replace `return { db, cfg, api, runner, jira: sync, usage, login, watch, links: linkMonitor, downloads: downloadsDir };` with `return { db, cfg, api, runner, queue, jira: sync, usage, login, watch, links: linkMonitor, downloads: downloadsDir };`.

- [ ] **Step 5: Run to confirm it passes, and the older suites that call `makeApi` still do**

Run: `node --no-warnings --test test/subtask-queue.test.js test/http.test.js test/runner.test.js test/api.test.js test/share.test.js test/jira-track.test.js`
Expected: PASS (7 new tests).

- [ ] **Step 6: Commit**

```bash
git add src/runner/subtask-queue.js src/api.js server.js test/helpers.js test/http.test.js test/subtask-queue.test.js
git commit -S -m "feat(subtasks): Run all and Stop all with a parallel-runs limit and an in-memory queue" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 9: What the ticket and the board carry

**Files:**
- Modify: `src/subtasks.js`, `src/api.js`
- Test: `test/subtask-payloads.test.js`

`GET /api/tickets/:id` gains `subtask_proposal` (the pending one, described), `subtasks` (summary rows), `subtask_cost`, `own_cost` and `jira_write`. Board rows gain `subtask_counts` (`null` on a ticket with no subtasks). Home needs no change: a subtask in progress is an ordinary task there, and the runs strip already lists every active root run.

- [ ] **Step 1: Write the failing tests**

```js
// test/subtask-payloads.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get, run } from '../src/db.js';
import { setSetting } from '../src/settings.js';
import { createSubtaskTicket } from '../src/subtasks.js';
import { testApp } from './helpers.js';
import { mkParent, item, propose, reviewer } from './subtask-helpers.js';

const cost = (db, ticketId, usd) => run(db, "INSERT INTO runs (ticket_id, agent_id, session_id, model, status, prompt, cwd, cost_usd) VALUES (?, 1, 's', 'sonnet', 'done', 'p', '/tmp', ?)", ticketId, usd);
const kid = (db, parentId, title, over = {}) => { const id = createSubtaskTicket(db, get(db, 'SELECT * FROM tickets WHERE id = ?', parentId), { title, agent_id: reviewer(db) }); for (const [k, v] of Object.entries(over)) run(db, `UPDATE tickets SET ${k} = ? WHERE id = ?`, v, id); return id; };
const flat = async (api, area = 'all') => Object.values((await api('GET', '/api/board', { area }, {})).columns).flat();

test('the ticket carries its subtasks, both costs, the pending proposal and whether Jira can be written', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const a = kid(db, parent.id, 'Write the loader', { jira_key: 'AC-901', update_text: 'Loaded 3 files.', update_at: '2026-12-01 10:00:00' });
  const b = kid(db, parent.id, 'Add the mart model', { agent_id: null });
  cost(db, a, 0.4); cost(db, a, 0.02); cost(db, parent.id, 0.1);
  run(db, "INSERT INTO subtask_proposals (ticket_id, status, items) VALUES (?, 'created', ?)", parent.id, JSON.stringify([{ title: 'Add the mart model', jira: true, ticket_id: b, jira_key: '', jira_error: 'jira http 400: bad summary' }]));
  const pid = propose(db, parent.id, [item('Next job')]);
  const t = await api('GET', `/api/tickets/${parent.id}`, {}, {});
  assert.deepEqual(t.subtasks.map((s) => [s.id, s.title, s.status, s.agent_name, s.jira_key, s.cost_usd, s.update_text, s.running_run_id, s.queued]),
    [[a, 'Write the loader', 'backlog', 'PR Reviewer', 'AC-901', 0.42, 'Loaded 3 files.', null, false], [b, 'Add the mart model', 'backlog', '', '', 0, '', null, false]]);
  assert.deepEqual([t.subtasks[0].jira_error, t.subtasks[1].jira_error, t.subtasks[1].jira_proposal_id !== null], ['', 'jira http 400: bad summary', true]);
  assert.deepEqual([t.subtask_cost, t.own_cost], [0.42, 0.1]);
  assert.deepEqual([t.subtask_proposal.id, t.subtask_proposal.items[0].title, t.subtask_proposal.parent_jira_key], [pid, 'Next job', 'AC-10']);
  assert.deepEqual(t.jira_write, { ok: false, reason: 'Jira is not available on this server.' });
  const kidTicket = await api('GET', `/api/tickets/${a}`, {}, {});
  assert.deepEqual([kidTicket.parent_id, kidTicket.subtasks, kidTicket.subtask_cost, kidTicket.subtask_proposal], [parent.id, [], 0, null]);
  const longUpdate = kid(db, parent.id, 'Long update', { update_text: 'x'.repeat(900) });
  assert.equal((await api('GET', `/api/tickets/${parent.id}`, {}, {})).subtasks.find((s) => s.id === longUpdate).update_text.length, 300);
  run(db, "UPDATE subtask_proposals SET status = 'dismissed' WHERE id = ?", pid);
  assert.equal((await api('GET', `/api/tickets/${parent.id}`, {}, {})).subtask_proposal, null);
});

test('rows show Running and Queued; the board carries counts on the parent only', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '1');
    const parent = await mkParent(api, db, {});
    const a = kid(db, parent.id, 'One'); const b = kid(db, parent.id, 'Two'); kid(db, parent.id, 'Three', { status: 'done' });
    const plain = await mkParent(api, db, { title: 'Plain' });
    assert.deepEqual((await flat(api)).find((r) => r.id === parent.id).subtask_counts, { total: 3, done: 1, running: 0, queued: 0 });
    await api('POST', `/api/tickets/${parent.id}/run-all`, {}, {});
    const t = await api('GET', `/api/tickets/${parent.id}`, {}, {});
    assert.deepEqual(t.subtasks.map((s) => [typeof s.running_run_id, s.queued]), [['number', false], ['object', true], ['object', false]]);
    const rows = await flat(api);
    assert.deepEqual(rows.find((r) => r.id === parent.id).subtask_counts, { total: 3, done: 1, running: 1, queued: 1 });
    assert.equal(rows.find((r) => r.id === plain.id).subtask_counts, null);
    assert.equal(rows.find((r) => r.id === a).parent_id, parent.id);
    assert.deepEqual(rows.find((r) => r.id === b).subtask_counts, null);
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('Home lists a subtask in progress like any other task', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, {});
  const a = kid(db, parent.id, 'Doing it', { status: 'in_progress' });
  const home = await api('GET', '/api/home', {}, {});
  assert.ok(home.tasks.some((t) => t.id === a && t.title === 'Doing it'));
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/subtask-payloads.test.js`
Expected: FAIL, `Cannot read properties of undefined (reading 'map')` on `t.subtasks`.

- [ ] **Step 3: Implement**

`src/subtasks.js`: append:

```js
const round4 = (n) => Math.round((Number(n) || 0) * 10000) / 10000;

// What the drawer needs about a ticket's subtasks: one summary row each (with the Jira failure for its item, if any), the sum of their run
// costs, the ticket's own run cost, and whether Jira can be written now (for the Add subtask tick).
export function subtaskPayload(db, runner, queue, jira, ticketId) {
  const failed = new Map(); // subtask ticket id -> { proposal_id, error }
  for (const p of all(db, "SELECT * FROM subtask_proposals WHERE ticket_id = ? AND status = 'created'", ticketId)) {
    for (const it of parseItems(p)) if (it.jira && it.ticket_id && !it.jira_key) failed.set(it.ticket_id, { proposal_id: p.id, error: it.jira_error || 'not created in Jira yet' });
  }
  const subtasks = all(db, `SELECT t.id, t.title, t.status, t.agent_id, t.jira_key, t.update_text, t.update_at, a.name AS agent_name, a.emoji AS agent_emoji,
      (SELECT COALESCE(SUM(r.cost_usd), 0) FROM runs r WHERE r.ticket_id = t.id) AS cost_usd
    FROM tickets t LEFT JOIN agents a ON a.id = t.agent_id WHERE t.parent_id = ? ORDER BY t.id`, ticketId).map((s) => ({
    ...s, agent_name: s.agent_name || '', agent_emoji: s.agent_emoji || '', update_text: String(s.update_text || '').slice(0, 300), cost_usd: round4(s.cost_usd),
    running_run_id: runner.activeRunId(s.id), queued: queue.isQueued(s.id),
    jira_error: failed.get(s.id)?.error || '', jira_proposal_id: failed.get(s.id)?.proposal_id ?? null,
  }));
  return {
    subtasks,
    subtask_cost: round4(subtasks.reduce((n, s) => n + s.cost_usd, 0)),
    own_cost: round4(get(db, 'SELECT COALESCE(SUM(cost_usd), 0) c FROM runs WHERE ticket_id = ?', ticketId).c),
    jira_write: jira ? jira.writeStatus() : { ok: false, reason: 'Jira is not available on this server.' },
  };
}

// parent id -> { total, done, running, queued }, for the board rows. Parents only: a ticket with no subtasks has no entry.
export function subtaskCounts(db, runner, queue) {
  const out = new Map();
  for (const r of all(db, "SELECT parent_id p, COUNT(*) total, SUM(status = 'done') done FROM tickets WHERE parent_id IS NOT NULL GROUP BY parent_id")) out.set(r.p, { total: r.total, done: r.done, running: 0, queued: 0 });
  const parentOf = (id) => get(db, 'SELECT parent_id FROM tickets WHERE id = ?', id)?.parent_id;
  for (const { ticket_id } of runner.activeRoots()) { const c = out.get(parentOf(ticket_id)); if (c) c.running++; }
  for (const id of queue.ids()) { const c = out.get(parentOf(id)); if (c) c.queued++; }
  return out;
}
```

`src/api.js`: replace the Task 7 `./subtasks.js` import with:

```js
import { createProposal, createFromProposal, dismissProposal, retryJira, addSubtask, listProposals, cancelPendingProposal, checkSubtasksDone, pendingProposal, describeProposal, subtaskPayload, subtaskCounts, SubtaskRefused } from './subtasks.js';
```

Replace the `GET /api/tickets/:id` route:

```js
  on('GET', '/api/tickets/:id', ({ params }) => {
    const t = ticketWithAgent(db, Number(params.id));
    const pending = pendingRequest(db, t.id);
    return { ...t, fable_request: pending ? describeRequest(db, runner, pending) : null }; // the drawer's approval card reads this
  });
```

with:

```js
  on('GET', '/api/tickets/:id', ({ params }) => {
    const t = ticketWithAgent(db, Number(params.id));
    const pending = pendingRequest(db, t.id);
    const proposal = pendingProposal(db, t.id);
    // The drawer's cards read these: the Fable request, the subtask proposal, and the Subtasks section (rows, costs, Jira readiness).
    return { ...t, fable_request: pending ? describeRequest(db, runner, pending) : null, subtask_proposal: proposal ? describeProposal(db, jira, proposal) : null, ...subtaskPayload(db, runner, subtaskQueue, jira, t.id) };
  });
```

and in the board route replace the two lines

```js
    const fable = pendingCounts(db);
    const found = rawRows.map((r) => ({ ...r, watching: watching.get(r.id) || 0, fable_pending: fable.get(r.id) || 0, links: sums.get(r.id) || [] }));
```

with:

```js
    const fable = pendingCounts(db);
    const kids = subtaskCounts(db, runner, subtaskQueue);
    const found = rawRows.map((r) => ({ ...r, watching: watching.get(r.id) || 0, fable_pending: fable.get(r.id) || 0, subtask_counts: kids.get(r.id) || null, links: sums.get(r.id) || [] }));
```

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test test/subtask-payloads.test.js test/api.test.js test/home.test.js test/fable-payloads.test.js test/subtask-create.test.js`
Expected: PASS (3 new tests).

- [ ] **Step 5: Commit**

```bash
git add src/subtasks.js src/api.js test/subtask-payloads.test.js
git commit -S -m "feat(subtasks): subtasks, costs and the pending proposal on the ticket; counts on board rows" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 10: The prompt line

**Files:**
- Modify: `src/runner/prompt.js`, `src/runner/runner.js`
- Test: `test/subtask-prompt.test.js`

First messages only, like the Fable line: a resumed session already holds it and the tool's own description says the same. Not on a ticket that is itself a subtask (the tool would refuse), and not when Settings has it off.

- [ ] **Step 1: Write the failing tests**

```js
// test/subtask-prompt.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, buildChildPrompt, SUBTASK_LINE } from '../src/runner/prompt.js';
import { setSetting } from '../src/settings.js';
import { get, run } from '../src/db.js';
import { testApp, ended } from './helpers.js';

const ticket = { id: 5, title: 'Big', body: 'b', area: 'work', priority: 2, jira_key: '', update_text: '', next_steps: '', update_source: '' };
const agent = { name: 'Orchestrator', role: 'Lead', skills: [] };

test('the line is the spec text', () => {
  assert.equal(SUBTASK_LINE, 'If this ticket is too big for one agent, you may call propose_subtasks to split it into parts that run side by side. Chris approves the split; do not use it for small tickets.');
});

test('a first message carries it when asked to; a resumed message and a delegated message never do', () => {
  assert.ok(buildPrompt({ ticket, agent, subtasks: true }).split('\n').includes(SUBTASK_LINE));
  assert.equal(buildPrompt({ ticket, agent }).includes('propose_subtasks'), false);
  assert.equal(buildPrompt({ ticket, agent, subtasks: false }).includes('propose_subtasks'), false);
  assert.equal(buildPrompt({ ticket, agent, resume: true, subtasks: true }).includes('propose_subtasks'), false);
  assert.equal(buildChildPrompt({ ticket, agent, parentAgent: 'Boss', task: 'do it' }).includes('propose_subtasks'), false);
});

test('the runner adds it to the first run on an ordinary ticket when subtask proposals are on, not to the resume, not on a subtask, not when off', async () => {
  const { api, db, runner } = testApp();
  runner.baseUrl = 'http://127.0.0.1:1'; // listening: the tool exists (the fake CLI never calls it here)
  const agentId = get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
  const mk = (title) => api('POST', '/api/tickets', {}, { title, area: 'work', agent_id: agentId });
  const prompt = (id) => get(db, 'SELECT prompt FROM runs WHERE id = ?', id).prompt;
  const go = async (id, text) => { const r = await api('POST', `/api/tickets/${id}/runs`, {}, { text }); await ended(runner, r.id); return prompt(r.id); };
  const t = await mk('On');
  assert.ok((await go(t.id, 'start')).split('\n').includes(SUBTASK_LINE));
  assert.equal((await go(t.id, 'carry on')).includes('propose_subtasks'), false, 'the session already holds it');
  const child = await mk('A subtask');
  run(db, 'UPDATE tickets SET parent_id = ? WHERE id = ?', t.id, child.id);
  assert.equal((await go(child.id, 'start')).includes('propose_subtasks'), false);
  setSetting(db, 'subtask_proposals', '0');
  const off = await mk('Off');
  assert.equal((await go(off.id, 'start')).includes('propose_subtasks'), false);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/subtask-prompt.test.js`
Expected: FAIL, `The requested module '../src/runner/prompt.js' does not provide an export named 'SUBTASK_LINE'`.

- [ ] **Step 3: Implement**

`src/runner/prompt.js`: three edits.

- After the `FABLE_LINE` export add:

```js
// First messages only, like FABLE_LINE, and only when Settings allows proposals and the ticket is not itself a subtask (runner.subtasksOn).
export const SUBTASK_LINE = 'If this ticket is too big for one agent, you may call propose_subtasks to split it into parts that run side by side. Chris approves the split; do not use it for small tickets.';
```

- Replace `scratch = false, fable = false }) {` in the `buildPrompt` signature with `scratch = false, fable = false, subtasks = false }) {`.
- Replace the line `    fable ? FABLE_LINE : '',` with:

```js
    fable ? FABLE_LINE : '',
    subtasks ? SUBTASK_LINE : '',
```

`src/runner/runner.js`: after the `fableOn()` line add:

```js
  // Agents may be told about propose_subtasks: the board is listening (so the tool exists) and Settings allows it.
  subtasksOn() { return !!this.baseUrl && getSetting(this.db, 'subtask_proposals') === '1'; }
```

and in `start` replace `scratch: this.isScratch(cwd), fable: this.fableOn() })));` with `scratch: this.isScratch(cwd), fable: this.fableOn(), subtasks: this.subtasksOn() && !ticket.parent_id })));`.

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test test/subtask-prompt.test.js test/fable-prompt.test.js test/prompt.test.js test/runner.test.js`
Expected: PASS (3 new tests).

- [ ] **Step 5: Commit**

```bash
git add src/runner/prompt.js src/runner/runner.js test/subtask-prompt.test.js
git commit -S -m "feat(subtasks): tell agents about propose_subtasks in first messages" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 11: The web: proposal card, Subtasks section, counts, Settings

**Files:**
- Create: `web/src/pages/board/SubtasksCard.jsx`, `web/src/pages/board/SubtasksSection.jsx`
- Modify: `web/src/pages/board/TicketDrawer.jsx`, `web/src/pages/board/Card.jsx`, `web/src/pages/Settings.jsx`
- Test: `web/src/pages/board/SubtasksCard.test.jsx`, `SubtasksSection.test.jsx`, `Card.subtasks.test.jsx`, `TicketDrawer.subtasks.test.jsx`, `web/src/pages/Settings.subtasks.test.jsx`

Create, Retry Jira and the hand-add form use `decideApi` (it adds the decide secret in the app); Dismiss, Run all and Stop all use `api`. Titles, bodies and reasons are rendered as plain text, never as HTML.

- [ ] **Step 1: Write the failing tests**

```jsx
// web/src/pages/board/SubtasksCard.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SubtasksCard from './SubtasksCard.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const P = { id: 4, ticket_id: 7, status: 'pending', agent_name: 'Task Orchestrator', created_at: '2026-12-01 10:00:00', parent_jira_key: 'AC-10', jira: { ok: true, reason: '' },
  items: [
    { title: 'Write the loader', body: 'Load the file.', agent_id: 2, reason: 'It does not depend on the mart.', jira: true },
    { title: 'Add the mart model', body: 'Build it.', agent_id: null, reason: 'Can run alongside.', jira: true },
  ] };
const AGENTS = [{ id: 2, name: 'QA', emoji: '' }, { id: 3, name: 'Engineer', emoji: '' }];

function stub(reply = { items: [] }) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return ok(reply); }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());
const card = (props = {}, onChanged = () => {}) => render(<ToastProvider><SubtasksCard proposal={{ ...P, ...props }} agents={AGENTS} onChanged={onChanged} /></ToastProvider>);
const body = (calls, n = 0) => JSON.parse(calls[n][1].body);

test('shows who proposes, each item with its title, agent, reason and Jira tick', () => {
  stub();
  card();
  expect(screen.getByText('Task Orchestrator proposes splitting this ticket into 2 subtasks')).toBeTruthy();
  expect(screen.getByLabelText('Title of item 1').value).toBe('Write the loader');
  expect(screen.getByLabelText('Agent for item 1').value).toBe('2');
  expect(screen.getByLabelText('Agent for item 2').value).toBe('');
  expect(screen.getByText('It does not depend on the mart.')).toBeTruthy();
  expect(screen.getByLabelText('Also create item 1 in Jira').checked).toBe(true);
  expect(screen.getByRole('button', { name: /Create selected \(2\)/ }).disabled).toBe(false);
});

test('the Jira tick is hidden without a parent Jira key, and disabled with the reason when Jira cannot be written', () => {
  stub();
  const { unmount } = card({ parent_jira_key: '' });
  expect(screen.queryByLabelText(/in Jira/)).toBeNull();
  unmount();
  card({ jira: { ok: false, reason: 'Add a Jira API token in Settings.' } });
  const tick = screen.getByLabelText('Also create item 1 in Jira');
  expect([tick.disabled, tick.checked]).toEqual([true, false]);
  expect(screen.getAllByText('Add a Jira API token in Settings.').length).toBeGreaterThan(0);
});

test('Create sends only the ticked items, with the edited title, agent and Jira tick, then reloads', async () => {
  const calls = stub({ items: [{ title: 'Load the file (v2)', ticket_id: 11, jira: false, jira_key: '', jira_error: '' }] });
  const onChanged = vi.fn();
  card({}, onChanged);
  fireEvent.change(screen.getByLabelText('Title of item 1'), { target: { value: 'Load the file (v2)' } });
  fireEvent.change(screen.getByLabelText('Agent for item 1'), { target: { value: '3' } });
  fireEvent.click(screen.getByLabelText('Also create item 1 in Jira'));
  fireEvent.click(screen.getByLabelText('Include item 2'));
  fireEvent.click(screen.getByRole('button', { name: /Create selected \(1\)/ }));
  await waitFor(() => expect(calls.length).toBe(1));
  expect(calls[0][0]).toBe('/api/subtask-proposals/4/create');
  expect(body(calls)).toEqual({ items: [{ index: 0, title: 'Load the file (v2)', agent_id: 3, jira: false }] });
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
});

test('an item added by hand goes without an index and with its body; a Jira failure in the answer is said plainly', async () => {
  const calls = stub({ items: [{ ticket_id: 11, jira: true, jira_key: '', jira_error: 'jira http 400: x' }, { ticket_id: 12, jira: true, jira_key: 'AC-5', jira_error: '' }] });
  card();
  fireEvent.click(screen.getByRole('button', { name: 'Add an item' }));
  fireEvent.change(screen.getByLabelText('Title of item 3'), { target: { value: 'Extra by hand' } });
  fireEvent.change(screen.getByLabelText('Body of item 3'), { target: { value: 'Hand body' } });
  fireEvent.click(screen.getByLabelText('Include item 1'));
  fireEvent.click(screen.getByLabelText('Include item 2'));
  fireEvent.click(screen.getByRole('button', { name: /Create selected \(1\)/ }));
  await waitFor(() => expect(calls.length).toBe(1));
  expect(body(calls)).toEqual({ items: [{ body: 'Hand body', title: 'Extra by hand', agent_id: null, jira: true }] });
  expect(await screen.findByText(/1 could not be created in Jira/)).toBeTruthy();
});

test('Create is off when nothing is ticked; Dismiss posts and reloads, and a refusal is shown and still reloads', async () => {
  const calls = stub();
  const onChanged = vi.fn();
  card({}, onChanged);
  fireEvent.click(screen.getByLabelText('Include item 1'));
  fireEvent.click(screen.getByLabelText('Include item 2'));
  expect(screen.getByRole('button', { name: /Create selected \(0\)/ }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/subtask-proposals/4/dismiss' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 409, statusText: 'Conflict', json: () => Promise.resolve({ error: 'this proposal is already created' }) })));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(await screen.findByText(/already created/)).toBeTruthy();
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
});

test('a proposal that is not pending shows nothing', () => {
  stub();
  const { container } = card({ status: 'created' });
  expect(container.textContent).toBe('');
});
```

```jsx
// web/src/pages/board/SubtasksSection.test.jsx
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import SubtasksSection from './SubtasksSection.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const S = (over) => ({ id: 11, title: 'Write the loader', status: 'in_progress', agent_id: 2, agent_name: 'QA', agent_emoji: '', running_run_id: null, queued: false, cost_usd: 0, update_text: '', jira_key: '', jira_error: '', jira_proposal_id: null, ...over });
const T = (over = {}) => ({ id: 7, jira_key: 'AC-10', subtask_cost: 0.42, own_cost: 0.1, jira_write: { ok: true, reason: '' },
  subtasks: [S({ running_run_id: 31, cost_usd: 0.3, update_text: 'Loaded 3 files.', jira_key: 'AC-901' }), S({ id: 12, title: 'Add the mart model', status: 'backlog', agent_name: 'Engineer', queued: true, cost_usd: 0.12, jira_error: 'jira http 400: bad summary', jira_proposal_id: 4 }), S({ id: 13, title: 'Write the docs', status: 'done' })], ...over });
const AGENTS = [{ id: 2, name: 'QA', emoji: '' }, { id: 3, name: 'Engineer', emoji: '' }];

function stub(reply = {}) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return ok(reply); }));
  return calls;
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const section = (t = T(), onChanged = () => {}) => render(<ToastProvider><SubtasksSection ticket={t} agents={AGENTS} onChanged={onChanged} /></ToastProvider>);

test('each row shows its status, agent, a Running or Queued pill, cost so far, the latest update and a Jira link; the header sums the costs', () => {
  stub();
  section();
  expect(screen.getByRole('region', { name: 'Subtasks' })).toBeTruthy();
  expect(screen.getByText('1 of 3 done')).toBeTruthy();
  expect(screen.getByText('Subtask runs $0.42 · this ticket $0.10')).toBeTruthy();
  expect(screen.getByText('Running')).toBeTruthy();
  expect(screen.getByText('Queued')).toBeTruthy();
  expect(screen.getByText('$0.30')).toBeTruthy();
  expect(screen.getByText('Loaded 3 files.')).toBeTruthy();
  expect(screen.getByText(/AC-901/).closest('a').getAttribute('href')).toBe('https://accelins.atlassian.net/browse/AC-901');
  expect(screen.getByText('Done')).toBeTruthy();
});

test('clicking a row opens that subtask', () => {
  stub();
  section();
  fireEvent.click(screen.getByText('Write the loader'));
  expect(window.location.hash).toBe('#board/11');
});

test('Run all posts and says what it did; it is off when nothing can start. Stop all posts and is off when nothing is live', async () => {
  const calls = stub({ started: [14], queued: [15, 16], failed: [] });
  const runnable = T({ subtasks: [S({ id: 14, status: 'backlog' })] });
  section(runnable);
  expect(screen.getByRole('button', { name: 'Stop all' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Run all' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/run-all' && i.method === 'POST')).toBe(true));
  expect(await screen.findByText('Started 1, 2 waiting for a free slot')).toBeTruthy();
});

test('Run all is off when nothing is runnable, Stop all is on while something is live and posts', async () => {
  const calls = stub({ stopped: 1, dequeued: 1 });
  section();
  expect(screen.getByRole('button', { name: 'Run all' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Stop all' }));
  await waitFor(() => expect(calls.some(([u]) => u === '/api/tickets/7/stop-all')).toBe(true));
  expect(await screen.findByText('Stopped 1, 1 taken off the queue')).toBeTruthy();
});

test('a subtask that could not be made in Jira shows the error and one Retry Jira for its proposal', async () => {
  const calls = stub({});
  const onChanged = vi.fn();
  section(T(), onChanged);
  expect(screen.getByText(/#12: jira http 400: bad summary/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry Jira' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/subtask-proposals/4/retry-jira' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
});

test('Add subtask posts the form to the hand-add route; the Jira tick is only offered when the ticket has a key', async () => {
  const calls = stub({ ticket: { id: 20 }, proposal_id: 9, jira_key: 'AC-905', jira_error: '' });
  const { unmount } = section();
  fireEvent.click(screen.getByRole('button', { name: 'Add subtask' }));
  fireEvent.change(screen.getByLabelText('New subtask title'), { target: { value: 'By hand' } });
  fireEvent.change(screen.getByLabelText('New subtask body'), { target: { value: 'Details' } });
  fireEvent.change(screen.getByLabelText('New subtask agent'), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(calls.length).toBe(1));
  expect(calls[0][0]).toBe('/api/tickets/7/subtasks');
  expect(JSON.parse(calls[0][1].body)).toEqual({ title: 'By hand', body: 'Details', agent_id: 3, jira: true });
  unmount();
  section(T({ jira_key: '' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add subtask' }));
  expect(screen.queryByLabelText(/Also create in Jira/)).toBeNull();
});

test('it reloads every few seconds while a subtask is running or queued, and not otherwise', () => {
  stub();
  vi.useFakeTimers();
  const onChanged = vi.fn();
  const { unmount } = section(T(), onChanged);
  act(() => { vi.advanceTimersByTime(4100); });
  expect(onChanged).toHaveBeenCalled();
  unmount();
  const quiet = vi.fn();
  section(T({ subtasks: [S({ status: 'done' })] }), quiet);
  act(() => { vi.advanceTimersByTime(9000); });
  expect(quiet).not.toHaveBeenCalled();
});
```

```jsx
// web/src/pages/board/Card.subtasks.test.jsx
import { render, screen } from '@testing-library/react';
import Card from './Card.jsx';

const t = { id: 5, title: 'Fix it', area: 'work', priority: 2, status: 'in_progress' };

test('a parent shows its progress under the title; a subtask says whose it is; a plain ticket shows neither', () => {
  const { unmount } = render(<Card ticket={{ ...t, subtask_counts: { total: 5, done: 2, running: 3, queued: 1 } }} onOpen={() => {}} />);
  expect(screen.getByText('2/5 done, 3 running, 1 waiting')).toBeTruthy();
  unmount();
  const second = render(<Card ticket={{ ...t, subtask_counts: { total: 2, done: 2, running: 0, queued: 0 } }} onOpen={() => {}} />);
  expect(screen.getByText('2/2 done')).toBeTruthy();
  second.unmount();
  const third = render(<Card ticket={{ ...t, parent_id: 9 }} onOpen={() => {}} />);
  expect(screen.getByText('Subtask of #9')).toBeTruthy();
  third.unmount();
  const plain = render(<Card ticket={{ ...t, subtask_counts: null, parent_id: null }} onOpen={() => {}} />);
  expect(screen.queryByText(/done/)).toBeNull();
  expect(screen.queryByText(/Subtask of/)).toBeNull();
  expect(plain.container.textContent).not.toMatch(/null|^0|0$/);
});
```

```jsx
// web/src/pages/board/TicketDrawer.subtasks.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TicketDrawer from './TicketDrawer.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const PROPOSAL = { id: 4, ticket_id: 7, status: 'pending', agent_name: 'Task Orchestrator', created_at: '2026-12-01 10:00:00', parent_jira_key: '', jira: { ok: false, reason: '' },
  items: [{ title: 'Write the loader', body: 'b', agent_id: null, reason: 'r1', jira: true }, { title: 'Add the mart', body: 'b', agent_id: null, reason: 'r2', jira: true }] };
const TICKET = { id: 7, title: 'Big job', body: '', area: 'work', status: 'in_review', priority: 2, agent_id: null, model_override: '', resolved_model: 'sonnet', agent_model: 'sonnet', repo: '', jira_key: '', tags: [], due_date: '', update_text: '', next_steps: '', update_source: '', update_at: '', status_locked: false, budget_usd: null, source: 'manual', events: [], parent_id: null,
  subtasks: [], subtask_cost: 0, own_cost: 0, jira_write: { ok: false, reason: '' } };

afterEach(() => vi.unstubAllGlobals());
const open = () => render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);

test('a pending proposal shows its card above the tabs, and dismissing it reloads the ticket', async () => {
  const calls = [];
  let pending = PROPOSAL;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (init.method === 'POST') { pending = null; return ok({}); }
    return ok({ ...TICKET, subtask_proposal: pending });
  }));
  open();
  expect(await screen.findByText('Task Orchestrator proposes splitting this ticket into 2 subtasks')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Subtasks' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/subtask-proposals/4/dismiss' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(screen.queryByText(/proposes splitting this ticket/)).toBeNull());
  expect(calls.filter(([u, i]) => u === '/api/tickets/7' && i.method === 'GET').length).toBe(2);
});

test('a subtask shows "Subtask of #N" that opens the parent, and has no Subtasks section of its own', async () => {
  vi.stubGlobal('fetch', vi.fn(() => ok({ ...TICKET, parent_id: 5, subtask_proposal: null })));
  open();
  const link = await screen.findByRole('button', { name: 'Subtask of #5' });
  expect(screen.queryByRole('region', { name: 'Subtasks' })).toBeNull();
  fireEvent.click(link);
  expect(window.location.hash).toBe('#board/5');
});

test('a ticket from an older server without subtask fields shows no card and no section', async () => {
  const { subtasks: _s, subtask_cost: _c, own_cost: _o, jira_write: _j, ...old } = TICKET;
  vi.stubGlobal('fetch', vi.fn(() => ok(old)));
  open();
  await screen.findByLabelText('Title');
  expect(screen.queryByRole('region', { name: 'Subtasks' })).toBeNull();
  expect(screen.queryByText(/proposes splitting/)).toBeNull();
});
```

```jsx
// web/src/pages/Settings.subtasks.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Settings from './Settings.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const S = { claude_bin: '', default_model: 'sonnet', git_root: '', watcher_sync: '0', run_budget_usd: '2', run_publish: '1', fable_requests: '1', subtask_proposals: '1', parallel_runs: '3', slack_source: 'auto', slack_claude_poll_min: '90', run_idle_min: '20', run_timeout_min: '240', delegate_max_depth: '3', delegate_max_children: '5', delegate_chain_budget_usd: '10', slack_poll_min: '2', slack_mention_days: '7', jira_base_url: 'https://accelins.atlassian.net', jira_email: '', jira_poll_min: '5' };
afterEach(() => vi.unstubAllGlobals());

test('the subtask checkbox and the runs-at-once number follow the settings and save', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (init.method === 'PATCH') return ok({ ...S, ...JSON.parse(init.body) });
    return ok(S);
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  const box = await screen.findByLabelText(/Let agents propose splitting a ticket into subtasks/);
  expect(box.checked).toBe(true);
  expect(screen.getByText(/Nothing is created until you click Create/)).toBeTruthy();
  const n = screen.getByLabelText(/Subtask runs at once/);
  expect(n.value).toBe('3');
  fireEvent.click(box);
  fireEvent.change(n, { target: { value: '5' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/settings' && i.method === 'PATCH' && JSON.parse(i.body).subtask_proposals === '0' && JSON.parse(i.body).parallel_runs === '5')).toBe(true));
});
```

- [ ] **Step 2: Run to confirm they fail**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/board/SubtasksCard.test.jsx web/src/pages/board/SubtasksSection.test.jsx web/src/pages/board/Card.subtasks.test.jsx web/src/pages/board/TicketDrawer.subtasks.test.jsx web/src/pages/Settings.subtasks.test.jsx`
Expected: FAIL, `Failed to resolve import "./SubtasksCard.jsx"` and the other three on missing text.

- [ ] **Step 3: Create the proposal card**

```jsx
// web/src/pages/board/SubtasksCard.jsx
import { useRef, useState } from 'react';
import { api, decideApi } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import { ago } from '../../lib/format.js';

const fromItem = (i, n) => ({ key: `item-${n}`, index: n, on: true, title: i.title, body: i.body || '', agent_id: i.agent_id == null ? '' : String(i.agent_id), reason: i.reason || '', jira: i.jira !== false });
let handCount = 0;

// One pending subtask proposal: each item with a tick, an editable title, an agent picker, its reason and, when the parent has a Jira key,
// "Also create in Jira". Chris decides here: Create selected or Dismiss. Titles, bodies and reasons are shown as plain text.
// Key the card by proposal id so its edits reset when a different proposal arrives.
export default function SubtasksCard({ proposal: p, agents = [], onChanged }) {
  const toast = useToast();
  const [rows, setRows] = useState(() => (p ? p.items.map(fromItem) : []));
  const [busy, setBusy] = useState(false);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  if (!p || p.status !== 'pending') return null;
  const hasKey = !!p.parent_jira_key;
  const canJira = hasKey && !!p.jira?.ok;
  const patch = (key, fields) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...fields } : r)));
  const chosen = rows.filter((r) => r.on && r.title.trim());
  // The ticket is the source of truth: ask for it again. A failed reload is not worth a message, the next one will do.
  const reload = async () => { try { await changed.current?.(); } catch { /* keep what is shown */ } };
  const create = async () => {
    if (busy || !chosen.length) return;
    setBusy(true);
    try {
      const items = chosen.map((r) => ({ ...(r.index === null ? { body: r.body } : { index: r.index }), title: r.title.trim(), agent_id: r.agent_id === '' ? null : Number(r.agent_id), jira: canJira && r.jira }));
      const out = await decideApi('POST', `/api/subtask-proposals/${p.id}/create`, { items });
      const made = (out.items || []).filter((i) => i.ticket_id);
      const failed = made.filter((i) => i.jira && !i.jira_key).length;
      toast(failed ? `Created ${made.length}. ${failed} could not be created in Jira: use Retry Jira in the Subtasks section.` : `Created ${made.length} subtask${made.length === 1 ? '' : 's'}`);
    } catch (e) { toast(e.message); }
    await reload();
    setBusy(false);
  };
  const dismiss = async () => {
    if (busy) return;
    setBusy(true);
    try { await api('POST', `/api/subtask-proposals/${p.id}/dismiss`, {}); } catch (e) { toast(e.message); }
    await reload();
    setBusy(false);
  };
  const add = () => setRows((rs) => [...rs, { key: `hand-${++handCount}`, index: null, on: true, title: '', body: '', agent_id: '', reason: '', jira: true }]);
  return (
    <section aria-label="Subtask proposal" className="mb-3 rounded-xl border border-accent/40 bg-accent/5 p-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{`${p.agent_name || 'An agent'} proposes splitting this ticket into ${p.items.length} subtask${p.items.length === 1 ? '' : 's'}`}</span>
        <span className="text-xs text-muted">{ago(p.created_at)}</span>
      </div>
      <ul className="mt-2 divide-y divide-line">
        {rows.map((r, n) => (
          <li key={r.key} className="py-2">
            <div className="flex items-center gap-2">
              <input type="checkbox" aria-label={`Include item ${n + 1}`} checked={r.on} onChange={(e) => patch(r.key, { on: e.target.checked })} />
              <input aria-label={`Title of item ${n + 1}`} className="input" value={r.title} maxLength={140} placeholder="Title" onChange={(e) => patch(r.key, { title: e.target.value })} />
              <select aria-label={`Agent for item ${n + 1}`} className="input w-auto" value={r.agent_id} onChange={(e) => patch(r.key, { agent_id: e.target.value })}>
                <option value="">no agent yet</option>
                {agents.map((a) => <option key={a.id} value={String(a.id)}>{`${a.emoji || ''} ${a.name}`.trim()}</option>)}
              </select>
            </div>
            {r.reason && <p className="ml-6 mt-1 text-xs text-muted">{r.reason}</p>}
            {r.index === null
              ? <textarea aria-label={`Body of item ${n + 1}`} className="input ml-6 mt-1 w-[calc(100%-1.5rem)]" rows={2} maxLength={4000} placeholder="What to do and what done looks like" value={r.body} onChange={(e) => patch(r.key, { body: e.target.value })} />
              : r.body && <details className="ml-6 mt-1 text-xs"><summary className="cursor-pointer text-muted">Body</summary><p className="mt-1 whitespace-pre-wrap">{r.body}</p></details>}
            {hasKey && (
              <label className="ml-6 mt-1 flex items-center gap-2 text-xs">
                <input type="checkbox" aria-label={`Also create item ${n + 1} in Jira`} disabled={!canJira} checked={canJira && r.jira} onChange={(e) => patch(r.key, { jira: e.target.checked })} />
                Also create in Jira
                {!canJira && p.jira?.reason && <span className="text-muted">{p.jira.reason}</span>}
              </label>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={busy || !chosen.length} onClick={create}>{busy ? 'Creating...' : `Create selected (${chosen.length})`}</button>
        <button type="button" className="btn" disabled={busy} onClick={dismiss}>Dismiss</button>
        <button type="button" className="btn" disabled={busy || rows.length >= 12} onClick={add}>Add an item</button>
      </div>
    </section>
  );
}
```

- [ ] **Step 4: Create the Subtasks section**

```jsx
// web/src/pages/board/SubtasksSection.jsx
import { useEffect, useRef, useState } from 'react';
import { api, decideApi } from '../../api.js';
import { navigate } from '../../lib/router.js';
import { useToast } from '../../lib/toast.jsx';
import { fmtUsd } from '../../lib/format.js';
import { STATUS_LABEL } from '../../lib/status.js';
import { plain } from '../../lib/markdown.js';
import { Pill } from '../../components/Pill.jsx';
import JiraLink from '../../components/JiraLink.jsx';

const isLive = (s) => !!s.running_run_id || !!s.queued;
const runnable = (s) => s.status === 'backlog' && !!s.agent_id && !s.running_run_id && !s.queued;

// The parent's Subtasks: one row per subtask (status, agent, Running or Queued, cost so far, latest update, Jira key), Run all, Stop all and
// Add subtask. While any subtask is running or queued it asks for the ticket again every few seconds. Create, Retry Jira and Add use
// decideApi, which carries the decide secret in the app; Run all and Stop all are plain board calls like the Run button.
export default function SubtasksSection({ ticket: t, agents = [], onChanged }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ title: '', body: '', agent_id: '', jira: true });
  const rows = t.subtasks || [];
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const reload = async () => { try { await changed.current?.(); } catch { /* keep what is shown */ } };
  const live = rows.some(isLive);
  useEffect(() => {
    if (!live) return undefined;
    const timer = setInterval(reload, 4000);
    return () => clearInterval(timer);
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  const hasKey = !!t.jira_key;
  const canJira = hasKey && !!t.jira_write?.ok;
  const act = async (fn, msg) => {
    if (busy) return;
    setBusy(true);
    try { const out = await fn(); const m = typeof msg === 'function' ? msg(out) : msg; if (m) toast(m); } catch (e) { toast(e.message); }
    await reload();
    setBusy(false);
  };
  const runAll = () => act(() => api('POST', `/api/tickets/${t.id}/run-all`, {}), (o) => (o.failed?.length ? `Could not start: ${o.failed[0].error}` : `Started ${o.started.length}${o.queued.length ? `, ${o.queued.length} waiting for a free slot` : ''}`));
  const stopAll = () => act(() => api('POST', `/api/tickets/${t.id}/stop-all`, {}), (o) => `Stopped ${o.stopped}, ${o.dequeued} taken off the queue`);
  const retry = (id) => act(() => decideApi('POST', `/api/subtask-proposals/${id}/retry-jira`, {}), 'Tried Jira again');
  const add = () => act(async () => {
    const out = await decideApi('POST', `/api/tickets/${t.id}/subtasks`, { title: form.title.trim(), body: form.body.trim(), agent_id: form.agent_id === '' ? null : Number(form.agent_id), jira: canJira && form.jira });
    setAdding(false); setForm({ title: '', body: '', agent_id: '', jira: true });
    return out;
  }, (o) => (o.jira_error ? `Subtask #${o.ticket.id} added. Jira: ${o.jira_error}` : `Subtask #${o.ticket.id} added`));
  const failed = rows.filter((s) => s.jira_error);
  const proposals = [...new Set(failed.map((s) => s.jira_proposal_id).filter((x) => x != null))];
  return (
    <section aria-label="Subtasks" className="mt-2 rounded-xl border border-line p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span className="font-semibold uppercase tracking-wide">Subtasks</span>
        {rows.length > 0 && <span>{`${rows.filter((s) => s.status === 'done').length} of ${rows.length} done`}</span>}
        {rows.length > 0 && <span>{`Subtask runs ${fmtUsd(t.subtask_cost || 0)} · this ticket ${fmtUsd(t.own_cost || 0)}`}</span>}
        <span className="flex-1" />
        <button type="button" className="btn" disabled={busy || !rows.some(runnable)} onClick={runAll} title="Start the Backlog subtasks that have an agent. At most the number in Settings run at once; the rest wait.">Run all</button>
        <button type="button" className="btn" disabled={busy || !live} onClick={stopAll} title="Stop the running subtasks and empty the queue">Stop all</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setAdding((v) => !v)}>Add subtask</button>
      </div>
      {rows.length === 0 && !adding && <p className="mt-2 text-xs text-muted">No subtasks yet. An agent can propose a split, or add one yourself.</p>}
      <ul className="mt-2 divide-y divide-line">
        {rows.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5">
            <button type="button" className="min-w-0 flex-1 text-left font-medium hover:text-accent" title="Open this subtask" onClick={() => navigate(`#board/${s.id}`)}>{s.title}</button>
            <Pill>{STATUS_LABEL[s.status] || s.status}</Pill>
            <span className="text-xs text-muted">{s.agent_name ? `${s.agent_emoji || ''} ${s.agent_name}`.trim() : 'no agent'}</span>
            {s.running_run_id && <Pill tone="work"><span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />Running</Pill>}
            {s.queued && <Pill tone="lock">Queued</Pill>}
            {s.cost_usd > 0 && <span className="text-xs text-muted">{fmtUsd(s.cost_usd)}</span>}
            {s.jira_key && <JiraLink jiraKey={s.jira_key} />}
            {s.update_text && <p className="w-full text-xs text-muted">{plain(s.update_text).slice(0, 160)}</p>}
          </li>
        ))}
      </ul>
      {failed.length > 0 && (
        <div className="mt-2 rounded-lg bg-warn/10 p-2 text-xs">
          <div className="font-medium">Not created in Jira</div>
          <ul className="mt-1">{failed.map((s) => <li key={s.id}>{`#${s.id}: ${s.jira_error}`}</li>)}</ul>
          <div className="mt-1 flex gap-2">{proposals.map((id) => <button key={id} type="button" className="btn" disabled={busy} onClick={() => retry(id)}>Retry Jira</button>)}</div>
        </div>
      )}
      {adding && (
        <div className="mt-2 rounded-lg border border-line p-2">
          <input aria-label="New subtask title" className="input" placeholder="Title" maxLength={140} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
          <textarea aria-label="New subtask body" className="input mt-1" rows={2} maxLength={4000} placeholder="What to do and what done looks like" value={form.body} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))} />
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <select aria-label="New subtask agent" className="input w-auto" value={form.agent_id} onChange={(e) => setForm((f) => ({ ...f, agent_id: e.target.value }))}>
              <option value="">no agent yet</option>
              {agents.map((a) => <option key={a.id} value={String(a.id)}>{`${a.emoji || ''} ${a.name}`.trim()}</option>)}
            </select>
            {hasKey && (
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" aria-label="Also create in Jira" disabled={!canJira} checked={canJira && form.jira} onChange={(e) => setForm((f) => ({ ...f, jira: e.target.checked }))} />
                Also create in Jira{!canJira && t.jira_write?.reason ? <span className="text-muted">{t.jira_write.reason}</span> : null}
              </label>
            )}
            <button type="button" className="btn-primary" disabled={busy || form.title.trim().length < 3} onClick={add}>Add</button>
          </div>
        </div>
      )}
    </section>
  );
}
```

- [ ] **Step 5: Wire it into the drawer, the card and Settings**

`web/src/pages/board/TicketDrawer.jsx`:

- After `import FableCard from './FableCard.jsx';` add `import SubtasksCard from './SubtasksCard.jsx';` and `import SubtasksSection from './SubtasksSection.jsx';`.
- Replace the comment line `  // The Fable card's reload: take the request, the status the decision moved and the history from the server, and leave the form alone so` with `  // The live cards' reload (Fable, subtask proposal, Subtasks): take the request, the proposal, the subtask rows, the status a decision moved and the history from the server, and leave the form alone so`.
- Replace `  const reloadFable = useCallback(async () => {` with `  const reloadLive = useCallback(async () => {`.
- Replace the line `    setT((prev) => (prev ? { ...prev, fable_request: data.fable_request, status: data.status, events: data.events, archived: data.archived, archived_at: data.archived_at } : prev));` with:

```jsx
    setT((prev) => (prev ? { ...prev, fable_request: data.fable_request, subtask_proposal: data.subtask_proposal, subtasks: data.subtasks, subtask_cost: data.subtask_cost, own_cost: data.own_cost, jira_write: data.jira_write, status: data.status, events: data.events, archived: data.archived, archived_at: data.archived_at } : prev));
```

- Replace the line `      {id && <FableCard request={t.fable_request} onChanged={reloadFable} />}` with:

```jsx
      {id && <FableCard request={t.fable_request} onChanged={reloadLive} />}
      {id && <SubtasksCard key={t.subtask_proposal?.id ?? 'none'} proposal={t.subtask_proposal} agents={agents} onChanged={reloadLive} />}
```

- Directly under the line `        {t.id && t.jira_key && <JiraLink jiraKey={t.jira_key} />}` add:

```jsx
        {t.parent_id && <button type="button" className="rounded-full bg-line/60 px-2 py-0.5 text-[11px] leading-4 hover:text-accent" title="Open the parent ticket" onClick={() => navigate(`#board/${t.parent_id}`)}>{`Subtask of #${t.parent_id}`}</button>}
```

- Directly under the line `      {t.id && (t.source === 'jira' || t.jira_key) && <JiraSection t={t} />}` add:

```jsx
      {t.id && !t.parent_id && Array.isArray(t.subtasks) && <SubtasksSection ticket={t} agents={agents} onChanged={reloadLive} />}
```

`web/src/pages/board/Card.jsx`:

- Directly under the line `      <div className="text-[13px] font-medium leading-snug">{t.title}</div>` add:

```jsx
      {t.subtask_counts && <div className="mt-0.5 text-[11px] text-muted">{`${t.subtask_counts.done}/${t.subtask_counts.total} done${t.subtask_counts.running ? `, ${t.subtask_counts.running} running` : ''}${t.subtask_counts.queued ? `, ${t.subtask_counts.queued} waiting` : ''}`}</div>}
```

- Directly under the line `        {t.jira_key && <JiraLink jiraKey={t.jira_key} />}` add:

```jsx
        {t.parent_id && <Pill title="a subtask: open it to see its parent">{`Subtask of #${t.parent_id}`}</Pill>}
```

`web/src/pages/Settings.jsx`: directly under the paragraph line that starts `      <p className="mt-1 text-xs text-muted">An agent running a ticket may ask for one run on Fable` add:

```jsx
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.subtask_proposals === '1'} onChange={set('subtask_proposals')} /> Let agents propose splitting a ticket into subtasks</label>
      <p className="mt-1 text-xs text-muted">An agent running a ticket may propose a split into subtasks. Nothing is created until you click Create on the ticket, and Run all is a separate click. Off: the tool refuses.</p>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <Field id="s-parallel" label="Subtask runs at once (1–8)"><input id="s-parallel" type="number" min="1" max="8" step="1" className="input" value={form.parallel_runs ?? ''} onChange={set('parallel_runs')} /></Field>
      </div>
```

- [ ] **Step 6: Run to confirm they pass, then the whole web suite**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/board web/src/pages/Settings.subtasks.test.jsx web/src/pages/Settings.test.jsx web/src/pages/Settings.fable.test.jsx`
Expected: PASS (6 + 7 + 1 + 3 + 1 new tests). Then: `rtk proxy npx vitest run --config web/vite.config.js`. Expected: all pass (one known flaky `ThreadPanel` test may need a rerun).

- [ ] **Step 7: Commit**

```bash
git add web/src/pages/board/SubtasksCard.jsx web/src/pages/board/SubtasksSection.jsx web/src/pages/board/SubtasksCard.test.jsx web/src/pages/board/SubtasksSection.test.jsx web/src/pages/board/Card.subtasks.test.jsx web/src/pages/board/TicketDrawer.subtasks.test.jsx web/src/pages/board/TicketDrawer.jsx web/src/pages/board/Card.jsx web/src/pages/Settings.jsx web/src/pages/Settings.subtasks.test.jsx
git commit -S -m "feat(web): subtask proposal card, Subtasks section, board counts and Settings" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 12: README, full suites, browser check, review

**Files:**
- Modify: `README.md`

- [ ] **Step 1: README.** Make five edits.

1. In the **Jira** paragraph, replace the words `Jira is read-only: nothing is written back.` with `Jira is read-only except for one thing: creating a sub-task when you approve a subtask proposal with its Jira tick on (see Subtasks).`
2. In "How a run is kept safe", add this bullet after the bullet that starts `- Every run gets the board's MCP server`:

```markdown
- Subtasks are made only by a click of Chris's: `POST /api/subtask-proposals/:id/create`, `.../retry-jira` and `POST /api/tickets/:id/subtasks` refuse a run token, and in the app need the decide secret. An agent can only propose. The one Jira write (create a sub-task) is a separate function with a fixed path, never a general POST.
```

3. In the Layout block, replace `client, map (status and priority)` with `client (reads, plus the one create-issue call), map (status and priority)`, replace `watch-monitor, fable (requests and decisions)` with `watch-monitor, fable (requests and decisions), subtask-queue (Run all)`, and add this line after the `src/home.js` line:

```
src/subtasks.js        subtask proposals, creating subtasks and their Jira sub-tasks
```

4. Insert this section immediately before `## Known limits`:

```markdown
## Subtasks

One ticket can be split into subtasks. Each is its own board ticket with its own agent and its own run, so several agents work side by side and you watch them from the parent.

- **Propose.** The agent running a ticket (the root run) has a `propose_subtasks` tool: 1 to 8 items, each with a title (3 to 140 characters), a body (up to 4,000), an agent name (or none) and a reason (up to 400). It is refused for a delegated run, for a ticket that is already a subtask, while one proposal is pending, and when Settings > "Let agents propose splitting a ticket into subtasks" (default on) is off. The board moves the ticket to In Review, writes a system comment and sends a notification.
- **Decide.** The drawer shows a card: each item with a tick, an editable title, an agent picker, its reason and "Also create in Jira" (only when the parent has a Jira key; disabled with the reason when no Jira token is set). **Create selected** or **Dismiss**; "Add an item" adds one by hand. Creating makes the board tickets first (Backlog, the chosen agent, the parent's area and repo, a link to the parent) and moves the parent back to In progress. Nothing starts: **Run all** is a separate click.
- **Jira.** A ticked item becomes a real Jira sub-task (a Story or Task parent) or a standard task under an Epic parent, assigned to you so the sync keeps it; a Jira sub-task parent is refused. The type is found by Jira's sub-task flag, not by name. The description is the item body as plain paragraphs, with nothing added. A Jira failure marks only that item and leaves the board subtask; **Retry Jira** in the Subtasks section retries the failed ones and never makes one twice. While a Jira create is running the sync holds back its apply step, so it cannot import the new issue as a duplicate.
- **Run.** **Run all** on the parent starts its Backlog subtasks that have an agent (each moves to In progress). At most `parallel_runs` (Settings, default 3) subtask runs go at once; the rest wait in an in-memory queue and start as runs end, so after a restart they are simply still in Backlog. **Stop all** stops the running subtasks and empties the queue. Each subtask is a normal root run with its own session, budget chain and Stop.
- **Watch.** The parent drawer lists each subtask with its status, agent, Running or Queued, cost so far, latest update and Jira key, and sums their costs next to its own. The parent's card shows "2/5 done, 3 running"; a subtask's card shows "Subtask of #N". When the last subtask is moved to Done you get one notification; the parent's status is never changed for you.
- **Cancelled.** Moving the parent to Done cancels a pending proposal; deleting it removes the proposal and leaves its subtasks as ordinary tickets. Stop does not cancel a proposal. Depth is one: a subtask cannot have subtasks.

Not in this slice: nested subtasks, subtasks made without your approval, changing the parent's status from its children, resuming the parent with its children's results, updating or transitioning Jira issues, and a queue that survives a restart.

Routes: `POST /api/delegate/subtasks` (run token only) · `GET /api/subtask-proposals?ticket_id=` · `POST /api/subtask-proposals/:id/create` (`{ items: [{ index, title, agent_id, jira }] }`, or `{ title, body, agent_id, jira }` for an item typed by hand; gated) · `POST /api/subtask-proposals/:id/dismiss` · `POST /api/subtask-proposals/:id/retry-jira` (gated) · `POST /api/tickets/:id/subtasks` (gated) · `POST /api/tickets/:id/run-all` · `POST /api/tickets/:id/stop-all`. `GET /api/tickets/:id` carries `subtasks`, `subtask_cost`, `own_cost`, `subtask_proposal` and `jira_write`; board rows carry `subtask_counts`. Spec: `docs/superpowers/specs/2026-12-01-ticket-subtasks-design.md`.
```

- [ ] **Step 2: Full suites.** From the worktree: `node --no-warnings --test "test/*.test.js"` and `rtk proxy npx vitest run --config web/vite.config.js`. Expected: all pass. Fix a failure by finding which task's change caused it, not by loosening a test.

- [ ] **Step 3: Browser check without a model or Jira call.** Build the front end (`npm run web:build`), then start a scratch server on a fresh database in the scratchpad folder with free ports and its own folders: `PORT=3299 CLAUDE_BOARD_DB=<scratch>/board.db CLAUDE_BOARD_MCP=<scratch>/mcp CLAUDE_BOARD_WORKSPACES=<scratch>/ws node --no-warnings server.js`. With `sqlite3`, insert one parent ticket (with `jira_key` `AC-10`) and one pending row in `subtask_proposals` whose `items` holds two items, then open the ticket in the preview pane. Confirm: the proposal card (items, ticks, titles editable, agent pickers, the Jira tick present but disabled with "Add a Jira API token in Settings."); Create selected makes the subtasks (untick the Jira ticks first, because no Jira is set up); the Subtasks section lists them with Backlog pills; the parent card on the board shows "0/2 done"; a subtask card shows "Subtask of #N"; Add subtask makes one more; Settings shows the checkbox and the number. Do not press Run all against a real `claude` binary: that starts real runs. (Run all, the queue and Stop all are covered against the fake CLI in `test/subtask-queue.test.js`.) Stop the scratch server when done.

- [ ] **Step 4: One real Jira create (optional, needs Chris's yes first).** Do not do this step without his explicit yes in chat: it writes one sub-task to the real Jira site. If he agrees, with the token saved in Settings, make a throwaway subtask on a ticket whose key he names, tick Jira, and check in Jira that the sub-task exists, is assigned to him, has the plain-paragraph description and no extra text, and that the next sync does not put a duplicate in the From Jira lane. Then he deletes it in Jira.

- [ ] **Step 5: Independent review.** The controller (not the implementer) dispatches one reviewer subagent (opus) on `git diff main...feat/ticket-subtasks` with this brief: check that depth one cannot be bypassed (hand-add, Create on a pending proposal whose ticket became a subtask, a PATCH or POST setting `parent_id`); that no route an agent can reach (a run token, or the board token read from an agent's shell in the app) can create a subtask or a Jira issue; that the only Jira POST is to `/rest/api/3/issue` and the token is redacted from every error; that a second Create click, two Retry Jira clicks and a retry after a failure cannot make a Jira issue twice; that the sync cannot import a duplicate while a create is in flight, and that the lock cannot deadlock a poll (including when a create throws); that the queue never runs more than `parallel_runs` subtask runs, cannot start a ticket without an agent or one that is no longer Backlog, and does not leak after Stop all or a failed start; that cancel on Done, delete and Stop follow the rules; and that titles and bodies are only ever rendered as text. Give it the code and the spec, not this plan's conclusions.

- [ ] **Step 6: Merge and install.** Fast-forward merge to main. The migration adds a column, an index and a table; `openDb` writes a `.pre-v13.bak` copy of the database on first open, so no manual backup is needed. Build and install as for any release (`npm run dist`), then open one real ticket and check that Settings shows the new checkbox and number and that the drawer shows the Subtasks section.

- [ ] **Step 7: Commit the README**

```bash
git add README.md
git commit -S -m "docs: ticket subtasks" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

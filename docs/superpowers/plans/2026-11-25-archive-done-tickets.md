# Archive Done tickets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let Chris clear the Done column without losing anything: an Archive button on each Done card and in the drawer, Archive all on the column (with a count to confirm), a Show archived toggle, and Unarchive.

**Architecture:** Archiving is one new column, `tickets.archived_at` (schema v11, additive). A small module `src/archive.js` holds the rules (archive, unarchive, archive many with a skipped count). Three routes in `src/api.js` expose it, the board query and Home counts skip archived tickets, and every code path that moves a ticket out of Done clears the flag. The UI adds buttons to `Card`, a header button to `Column`, a toggle and three handlers to `Board`, and a footer button to `TicketDrawer`.

**Tech Stack:** Node 22 (`node:test`, `node:sqlite`), React 19 + vitest, the existing `makeApi` route style.

Spec: `docs/superpowers/specs/2026-11-25-archive-done-tickets-design.md`. This is schema v11; the Fable work takes v12 later.

Conventions for every task: work in a worktree (`git worktree add ../claude-board-wt-archive -b feat/archive-done`, see Task 1 Step 1), write the failing test first, run it, then the code. Server tests: `node --no-warnings --test "test/<file>.test.js"`. Web tests: `rtk proxy npx vitest run --config web/vite.config.js <path>` (use `rtk proxy grep` for grep; the rtk hook hides counts). There is no `timeout` command on macOS. Never run a bare `git stash`. Commits are signed (`-S`) and end with the Co-Authored-By line, written as a second `-m` so it lands as a trailer. Plain English in messages and comments.

## File map

| File | Action | Responsibility |
|---|---|---|
| `src/db.js` | modify | `SCHEMA_VERSION` 11, `archived_at` in the schema text and in the migration, `archived` flag in `parseRow` |
| `src/archive.js` | create | `archiveTicket`, `unarchiveTicket`, `archiveMany`, `archiveBlock`, `clearArchive`, `ArchiveRefused`, `MAX_BULK` |
| `src/api.js` | modify | three archive routes, `?archived=1` on the board, PATCH clears the flag when the status leaves Done |
| `src/home.js` | modify | `done_7d` skips archived; `homeMoved` includes the archive and unarchive events |
| `src/jira/sync.js` | modify | clear the flag when a sync moves a ticket away from Done |
| `src/sources/watcher.js` | modify | same, for the Slack watcher sync |
| `web/src/pages/board/Card.jsx` | modify | Archive and Unarchive buttons, archived badge, dimmed style, no drag while pressing a button |
| `web/src/pages/board/Column.jsx` | modify | Archive all in the Done header, two-click confirm with the count |
| `web/src/pages/Board.jsx` | modify | Show archived toggle (remembered), `archive`, `unarchive`, `archiveAll` handlers |
| `web/src/pages/board/TicketDrawer.jsx` | modify | Archive or Unarchive footer button, archived badge |
| `README.md` | modify | one paragraph and the API line |
| tests | create / modify | `test/archive.test.js`, `test/archive-api.test.js`, `web/src/pages/board/Column.test.jsx` (new); `test/db.test.js`, `test/home.test.js`, `test/jira-sync.test.js`, `test/watcher.test.js`, `test/markdown.test.js`, `web/src/pages/board/Card.test.jsx`, `web/src/pages/Board.test.jsx`, `web/src/pages/board/TicketDrawer.test.jsx` (additions) |

Two things in the spec do not match the code, and the plan follows the code:

- **Jira sync never moves a Done ticket** (`src/jira/sync.js:16`, `:39`, `:90`): `canMove` is false for Done, and `jiraKeysOnBoard` skips Done tickets, so a sync cannot reopen one today. Task 6 still clears the flag where a sync moves a status, as a guard, and tests it by calling `settleMissing` and `applyIssues` directly. A test also pins the real behaviour: a Done archived ticket stays Done and archived through a sync.
- **The Slack watcher can reopen a Done ticket** (`src/sources/watcher.js:89`), which the spec does not mention. Task 6 clears the flag there too, so "an open ticket is never hidden" holds on every path.

Decisions the spec left open, taken here: archiving does not touch `updated_at` (the 7-day Done count and the 14-day rule keep their meaning); unarchiving sets `updated_at` to now (otherwise an old ticket would come back and vanish at once under the 14-day rule); archiving an already archived ticket, or unarchiving one that is not, answers the ticket without a second event; in Archive all, `skipped` counts every id that was not newly archived. The Archive all confirmation lives in `Column` (it owns the button) and is the same two-click pattern as Reject in the Jira lane and Delete in the drawer.

---

### Task 1: Schema v11 and the `archived_at` column

**Files:**
- Modify: `src/db.js`
- Test: `test/db.test.js`

- [ ] **Step 1: Create the worktree.** From `~/Developer/claude-board`:

```bash
git worktree add ../claude-board-wt-archive -b feat/archive-done
cd ../claude-board-wt-archive
ln -s /Users/chrisredgrave/Developer/claude-board/node_modules node_modules
ln -s /Users/chrisredgrave/Developer/claude-board/web/node_modules web/node_modules
```
(The `claude-board-watch` worktree does the same; `node_modules` is ignored by git.) Every later command runs from `~/Developer/claude-board-wt-archive`.

- [ ] **Step 2: Write the failing test.** In `test/db.test.js`, the v10 test ends with `assert.equal(SCHEMA_VERSION, 10);`. That line stops being true, so loosen it:

```js
  assert.ok(SCHEMA_VERSION >= 10);
```
Then append at the end of the file:

```js
test('schema v11: an old v10 database gains tickets.archived_at, empty on every row, and keeps all rows', () => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'backlog');
    INSERT INTO tickets (title, status) VALUES ('open one', 'in_progress'), ('finished one', 'done'), ('another finished one', 'done');
    PRAGMA user_version = 10;`);
  initDb(db);
  assert.ok(columns(db, 'tickets').includes('archived_at'));
  assert.deepEqual(db.prepare('SELECT title, status, archived_at FROM tickets ORDER BY id').all().map((r) => ({ ...r })), [
    { title: 'open one', status: 'in_progress', archived_at: '' },
    { title: 'finished one', status: 'done', archived_at: '' },
    { title: 'another finished one', status: 'done', archived_at: '' },
  ]);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.equal(SCHEMA_VERSION, 11);
  initDb(db); // a second open adds nothing and loses nothing
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tickets').get().n, 3);
  const fresh = new DatabaseSync(':memory:');
  initDb(fresh);
  assert.ok(columns(fresh, 'tickets').includes('archived_at')); // a brand-new database has it from the schema text
});
```

- [ ] **Step 3: Run to confirm it fails**

Run: `node --no-warnings --test "test/db.test.js"`
Expected: FAIL, the new test, on `assert.ok(columns(db, 'tickets').includes('archived_at'))`. The other tests pass.

- [ ] **Step 4: Implement.** Four edits in `src/db.js`.

1. The version constant:
```js
export const SCHEMA_VERSION = 11;
```
2. In the `tickets` table text of `SCHEMA`, after the `jira_sprint` line:
```sql
  archived_at TEXT NOT NULL DEFAULT '',       -- v11: UTC 'YYYY-MM-DD HH:MM:SS' it was archived from Done; '' = not archived. Cleared when the status leaves Done
```
3. In `migrate`, in the block that uses the `add(name, ddl)` helper, add one line before the `for (const n of ['jira_status', ...` loop:
```js
      add('archived_at', "TEXT NOT NULL DEFAULT ''");   // v11: archived from Done; the board and Home skip it
```
4. In `parseRow`, after the loop that turns integer columns into booleans:
```js
  if ('archived_at' in out) out.archived = !!out.archived_at; // the flag the board and the drawer read; archived_at keeps the time
```
The migration is additive and idempotent like v9 and v10: `add` only runs when the column is missing, and `openDb` already writes `board.db.pre-v11.bak` before the first migration of a real database.

- [ ] **Step 5: Run to confirm it passes**

Run: `node --no-warnings --test "test/db.test.js"`
Expected: PASS, 9 tests.

- [ ] **Step 6: Commit**

```bash
git add src/db.js test/db.test.js
git commit -S -m "feat(archive): schema v11, tickets.archived_at" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Archive, unarchive and archive many

**Files:**
- Create: `src/archive.js`
- Test: `test/archive.test.js`

- [ ] **Step 1: Write the failing tests**

```js
// test/archive.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, all } from '../src/db.js';
import { archiveTicket, unarchiveTicket, archiveMany, ArchiveRefused, MAX_BULK } from '../src/archive.js';

const fresh = () => { const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db); return db; };
const ticket = (db, title, status = 'done', updated = '2026-11-20 10:00:00') => Number(run(db, 'INSERT INTO tickets (title, status, updated_at) VALUES (?, ?, ?)', title, status, updated).lastInsertRowid);
const idle = { runsOnTicket: () => [] };
const busy = (...ids) => ({ runsOnTicket: (id) => (ids.includes(id) ? [99] : []) });
const refuses = (fn, status, re) => assert.throws(fn, (e) => e instanceof ArchiveRefused && e.status === status && re.test(e.message));
const events = (db, id) => all(db, 'SELECT kind, detail FROM ticket_events WHERE ticket_id = ? ORDER BY id', id).map((e) => `${e.kind}: ${e.detail}`);
const waitingWatch = (db, id) => run(db, "INSERT INTO watches (ticket_id, description, command, deadline_at) VALUES (?, 'CI', 'true', '2030-01-01 00:00:00')", id);

test('archive stamps a Done ticket, writes an event and leaves updated_at alone; a second call changes nothing', () => {
  const db = fresh();
  const id = ticket(db, 'finished', 'done', '2026-11-01 09:00:00');
  assert.equal(archiveTicket(db, idle, id), true);
  const t = get(db, 'SELECT archived_at, updated_at, status FROM tickets WHERE id = ?', id);
  assert.match(t.archived_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.deepEqual([t.updated_at, t.status], ['2026-11-01 09:00:00', 'done']);
  assert.deepEqual(events(db, id), ['archived: archived from Done']);
  assert.equal(archiveTicket(db, idle, id), false);
  assert.equal(events(db, id).length, 1);
});

test('unarchive clears the flag, writes an event and brings updated_at to now so the 14-day rule keeps it on the board', () => {
  const db = fresh();
  const id = ticket(db, 'old finished', 'done', '2026-01-01 00:00:00');
  archiveTicket(db, idle, id);
  assert.equal(unarchiveTicket(db, id), true);
  const t = get(db, "SELECT archived_at, updated_at >= datetime('now', '-1 minute') AS fresh FROM tickets WHERE id = ?", id);
  assert.deepEqual([t.archived_at, t.fresh], ['', 1]);
  assert.deepEqual(events(db, id), ['archived: archived from Done', 'unarchived: brought back to Done']);
  assert.equal(unarchiveTicket(db, id), false); // not archived any more: nothing to do
  assert.equal(events(db, id).length, 2);
});

test('archive is refused, with a plain message, when the ticket is not Done, has an active run, has a waiting watch, or is missing', () => {
  const db = fresh();
  const open = ticket(db, 'open', 'in_review');
  refuses(() => archiveTicket(db, idle, open), 400, /only tickets in Done can be archived/);
  const running = ticket(db, 'running');
  refuses(() => archiveTicket(db, busy(running), running), 409, /a run is still active/);
  const parked = ticket(db, 'parked');
  waitingWatch(db, parked);
  refuses(() => archiveTicket(db, idle, parked), 409, /a watch is waiting/);
  run(db, "UPDATE watches SET state = 'passed' WHERE ticket_id = ?", parked);
  assert.equal(archiveTicket(db, idle, parked), true); // a watch that has ended does not block
  refuses(() => archiveTicket(db, idle, 999), 404, /ticket not found/);
  refuses(() => unarchiveTicket(db, 999), 404, /ticket not found/);
  assert.equal(get(db, "SELECT COUNT(*) n FROM tickets WHERE archived_at <> ''").n, 1); // only the parked one
});

test('archiveMany archives what it can and counts the rest as skipped', () => {
  const db = fresh();
  const a = ticket(db, 'a'), b = ticket(db, 'b'), running = ticket(db, 'running'), parked = ticket(db, 'parked'), open = ticket(db, 'open', 'backlog'), already = ticket(db, 'already');
  waitingWatch(db, parked);
  archiveTicket(db, idle, already);
  const r = archiveMany(db, busy(running), [a, b, running, parked, open, already, 999]);
  assert.deepEqual(r, { archived: 2, skipped: 5 });
  assert.deepEqual(all(db, "SELECT id FROM tickets WHERE archived_at <> '' ORDER BY id").map((x) => x.id), [a, b, already]);
  assert.deepEqual(archiveMany(db, idle, []), { archived: 0, skipped: 0 });
  assert.equal(MAX_BULK, 500);
});

test('an archived ticket keeps its runs, comments, links and events', () => {
  const db = fresh();
  const id = ticket(db, 'kept');
  run(db, "INSERT INTO runs (ticket_id, status, cost_usd, depth) VALUES (?, 'done', 0.5, 0)", id);
  run(db, "INSERT INTO comments (ticket_id, author, body) VALUES (?, 'claude', 'done')", id);
  run(db, "INSERT INTO links (ticket_id, kind, ref) VALUES (?, 'url', 'https://example.com/a')", id);
  archiveTicket(db, idle, id);
  for (const t of ['runs', 'comments', 'links']) assert.equal(get(db, `SELECT COUNT(*) n FROM ${t} WHERE ticket_id = ?`, id).n, 1, t);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test "test/archive.test.js"`
Expected: FAIL, `Cannot find module '.../src/archive.js'`.

- [ ] **Step 3: Implement**

```js
// src/archive.js
import { get, run, addEvent, sqlNow } from './db.js';

// Archiving is a flag on a Done ticket (tickets.archived_at). The ticket keeps its runs, comments, links and events;
// the board and Home just stop showing it. A refusal carries the HTTP status the route should answer with.
export const MAX_BULK = 500;

export class ArchiveRefused extends Error { constructor(message, status) { super(message); this.status = status; } }

// Why this ticket cannot be archived right now, or null when it can. `runner` is anything with runsOnTicket(id).
export function archiveBlock(db, runner, t) {
  if (t.status !== 'done') return { status: 400, message: 'only tickets in Done can be archived' };
  if (runner.runsOnTicket(t.id).length) return { status: 409, message: 'a run is still active' };
  if (get(db, "SELECT 1 FROM watches WHERE ticket_id = ? AND state = 'waiting'", t.id)) return { status: 409, message: 'a watch is waiting' };
  return null;
}

// Returns true when the ticket was archived now, false when it already was. updated_at is left alone, so the 7-day
// Done count and the 14-day rule keep meaning what they did.
export function archiveTicket(db, runner, id) {
  const t = get(db, 'SELECT id, status, archived_at FROM tickets WHERE id = ?', id);
  if (!t) throw new ArchiveRefused('ticket not found', 404);
  if (t.archived_at) return false;
  const block = archiveBlock(db, runner, t);
  if (block) throw new ArchiveRefused(block.message, block.status);
  run(db, 'UPDATE tickets SET archived_at = ? WHERE id = ?', sqlNow(), id);
  addEvent(db, id, 'archived', 'archived from Done');
  return true;
}

// Returns true when the ticket was brought back now, false when it was not archived. updated_at moves to now: an old
// ticket would otherwise fall straight under the 14-day rule and vanish from the board the moment it came back.
export function unarchiveTicket(db, id) {
  const t = get(db, 'SELECT id, archived_at FROM tickets WHERE id = ?', id);
  if (!t) throw new ArchiveRefused('ticket not found', 404);
  if (!t.archived_at) return false;
  run(db, "UPDATE tickets SET archived_at = '', updated_at = datetime('now') WHERE id = ?", id);
  addEvent(db, id, 'unarchived', 'brought back to Done');
  return true;
}

// Archives what it can and counts the rest as skipped (a run is active, a watch is waiting, not Done, gone, or already
// archived). One transaction, so a crash never leaves a half-archived batch.
export function archiveMany(db, runner, ids) {
  let archived = 0, skipped = 0;
  db.exec('BEGIN');
  try {
    for (const id of ids) {
      try { if (archiveTicket(db, runner, id)) archived++; else skipped++; }
      catch (e) { if (!(e instanceof ArchiveRefused)) throw e; skipped++; }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { archived, skipped };
}

// For the code that moves a ticket's status away from Done (a sync). It writes no event of its own: the status event says what happened.
export function clearArchive(db, id) {
  run(db, "UPDATE tickets SET archived_at = '' WHERE id = ?", id);
}
```

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test "test/archive.test.js"`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add src/archive.js test/archive.test.js
git commit -S -m "feat(archive): archive, unarchive and archive many" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Routes

**Files:**
- Modify: `src/api.js`
- Test: `test/archive-api.test.js`

- [ ] **Step 1: Write the failing tests.** `runner.runsOnTicket(id)` reads `runner.active` (a Map of run id to state with `ticketId`), so a test makes a run look live by setting an entry and removing it afterwards.

```js
// test/archive-api.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';
import { run, get } from '../src/db.js';

const refusal = (p, status, re) => assert.rejects(p, (e) => e.status === status && re.test(e.message));
const finished = (api, title = 'Finished', extra = {}) => api('POST', '/api/tickets', {}, { title, status: 'done', ...extra });

test('archive and unarchive answer the ticket and leave events behind', async () => {
  const { api } = testApp();
  const t = await finished(api);
  const a = await api('POST', `/api/tickets/${t.id}/archive`, {}, {});
  assert.equal(a.id, t.id); assert.equal(a.archived, true); assert.match(a.archived_at, /^\d{4}-\d\d-\d\d /);
  assert.ok(a.events.some((e) => e.kind === 'archived'));
  const u = await api('POST', `/api/tickets/${t.id}/unarchive`, {}, {});
  assert.equal(u.archived, false); assert.equal(u.archived_at, '');
  assert.deepEqual(u.events.map((e) => e.kind).filter((k) => k.endsWith('archived')).reverse(), ['archived', 'unarchived']);
  assert.equal((await api('POST', `/api/tickets/${t.id}/unarchive`, {}, {})).archived, false); // already back: still answers the ticket
});

test('archive refuses a ticket that is not Done, has an active run or has a waiting watch, with a plain message', async () => {
  const t = testApp();
  const open = await t.api('POST', '/api/tickets', {}, { title: 'Open' });
  await refusal(t.api('POST', `/api/tickets/${open.id}/archive`, {}, {}), 400, /only tickets in Done can be archived/);
  const running = await finished(t.api, 'Running');
  t.runner.active.set(1, { ticketId: running.id, parentId: null, agentId: null }); // what a live run looks like to runsOnTicket
  await refusal(t.api('POST', `/api/tickets/${running.id}/archive`, {}, {}), 409, /a run is still active/);
  t.runner.active.delete(1);
  const parked = await finished(t.api, 'Parked');
  run(t.db, "INSERT INTO watches (ticket_id, description, command, deadline_at) VALUES (?, 'CI', 'true', '2030-01-01 00:00:00')", parked.id);
  await refusal(t.api('POST', `/api/tickets/${parked.id}/archive`, {}, {}), 409, /a watch is waiting/);
  await refusal(t.api('POST', '/api/tickets/999/archive', {}, {}), 404, /ticket not found/);
  await refusal(t.api('POST', '/api/tickets/999/unarchive', {}, {}), 404, /ticket not found/);
  assert.equal(get(t.db, "SELECT COUNT(*) n FROM tickets WHERE archived_at <> ''").n, 0);
});

test('bulk archive answers archived and skipped, counts each id once, and checks its input', async () => {
  const t = testApp();
  const a = await finished(t.api, 'A'), b = await finished(t.api, 'B'), running = await finished(t.api, 'Running'), open = await t.api('POST', '/api/tickets', {}, { title: 'Open' });
  t.runner.active.set(1, { ticketId: running.id, parentId: null, agentId: null });
  const r = await t.api('POST', '/api/tickets/archive', {}, { ids: [a.id, b.id, a.id, running.id, open.id] });
  assert.deepEqual(r, { archived: 2, skipped: 2 });
  t.runner.active.delete(1);
  await refusal(t.api('POST', '/api/tickets/archive', {}, {}), 400, /ids must be a list/);
  await refusal(t.api('POST', '/api/tickets/archive', {}, { ids: [] }), 400, /ids must be a list/);
  await refusal(t.api('POST', '/api/tickets/archive', {}, { ids: ['1'] }), 400, /ids must be a list/);
  await refusal(t.api('POST', '/api/tickets/archive', {}, { ids: Array.from({ length: 501 }, (_, i) => i + 1) }), 400, /limited to 500/);
});

test('GET /api/tickets still lists archived tickets, with the flag', async () => {
  const { api } = testApp();
  const t = await finished(api);
  await api('POST', `/api/tickets/${t.id}/archive`, {}, {});
  const row = (await api('GET', '/api/tickets', {}, {})).find((x) => x.id === t.id);
  assert.equal(row.archived, true);
  assert.match(row.archived_at, /^\d{4}/);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test "test/archive-api.test.js"`
Expected: FAIL, all four tests, with `no route POST /api/tickets/<id>/archive` (or `no route POST /api/tickets/archive` for the bulk one).

- [ ] **Step 3: Add the routes.** In `src/api.js`, add the import next to the `home.js` import:

```js
import { archiveTicket, unarchiveTicket, archiveMany, ArchiveRefused, MAX_BULK } from './archive.js';
```
and add the routes directly after the `on('GET', '/api/tickets/:id', ...)` line:

```js
  // Archive: a flag on a Done ticket (src/archive.js). The bulk route answers { archived, skipped }; the single routes answer the ticket.
  const archiveCall = (fn) => { try { return fn(); } catch (e) { if (e instanceof ArchiveRefused) throw new HttpError(e.status, e.message); throw e; } };
  on('POST', '/api/tickets/archive', ({ body }) => {
    const ids = body?.ids;
    if (!Array.isArray(ids) || !ids.length || !ids.every((i) => Number.isInteger(i) && i > 0)) throw new HttpError(400, 'ids must be a list of ticket ids');
    if (ids.length > MAX_BULK) throw new HttpError(400, `ids is limited to ${MAX_BULK} tickets`);
    return archiveCall(() => archiveMany(db, runner, [...new Set(ids)]));
  });
  on('POST', '/api/tickets/:id/archive', ({ params }) => { const id = Number(params.id); archiveCall(() => archiveTicket(db, runner, id)); return ticketWithAgent(db, id); });
  on('POST', '/api/tickets/:id/unarchive', ({ params }) => { const id = Number(params.id); archiveCall(() => unarchiveTicket(db, id)); return ticketWithAgent(db, id); });
```
Routes match in registration order on exact patterns, so `/api/tickets/archive` (no id segment) and `/api/tickets/:id/archive` cannot collide.

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test "test/archive-api.test.js"`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add src/api.js test/archive-api.test.js
git commit -S -m "feat(archive): archive, unarchive and bulk archive routes" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 4: The board hides archived tickets; Home counts ignore them

**Files:**
- Modify: `src/api.js` (board route), `src/home.js`
- Test: append to `test/archive-api.test.js`, append to `test/home.test.js`

- [ ] **Step 1: Write the failing tests.** Append to `test/archive-api.test.js`:

```js
const DONE_COLUMN = (b) => b.columns.done.map((r) => r.title).sort();

test('the board hides archived tickets; ?archived=1 puts them back in Done, flagged, whatever their age', async () => {
  const { api, db } = testApp();
  await finished(api, 'Kept on the board');
  const cleared = await finished(api, 'Cleared away');
  const old = await finished(api, 'Cleared long ago');
  await api('POST', `/api/tickets/${cleared.id}/archive`, {}, {});
  await api('POST', `/api/tickets/${old.id}/archive`, {}, {});
  run(db, "UPDATE tickets SET updated_at = '2026-01-01 00:00:00' WHERE id = ?", old.id);
  const stale = await finished(api, 'Done and old, never archived');
  run(db, "UPDATE tickets SET updated_at = '2026-01-01 00:00:00' WHERE id = ?", stale.id);
  assert.deepEqual(DONE_COLUMN(await api('GET', '/api/board', {}, {})), ['Kept on the board']);
  const all = await api('GET', '/api/board', { archived: '1' }, {});
  assert.deepEqual(DONE_COLUMN(all), ['Cleared away', 'Cleared long ago', 'Kept on the board']); // the 14-day rule still hides the old ticket that was never archived
  assert.deepEqual(all.columns.done.map((r) => [r.title, r.archived]).sort(), [['Cleared away', true], ['Cleared long ago', true], ['Kept on the board', false]]);
  assert.deepEqual(DONE_COLUMN(await api('GET', '/api/board', { show_done_older: '1' }, {})), ['Done and old, never archived', 'Kept on the board']); // archived stays hidden without archived=1
});

test('the board filters still apply with archived=1, and an open ticket is never hidden by a stale flag', async () => {
  const { api, db } = testApp();
  const work = await finished(api, 'Work one', { area: 'work' });
  const home = await finished(api, 'Home one', { area: 'home' });
  await api('POST', '/api/tickets/archive', {}, { ids: [work.id, home.id] });
  assert.deepEqual(DONE_COLUMN(await api('GET', '/api/board', { archived: '1', area: 'home' }, {})), ['Home one']);
  assert.deepEqual(DONE_COLUMN(await api('GET', '/api/board', { archived: '1', q: 'Work' }, {})), ['Work one']);
  const open = await api('POST', '/api/tickets', {}, { title: 'Open with a stale flag' });
  run(db, "UPDATE tickets SET archived_at = '2026-11-01 00:00:00' WHERE id = ?", open.id); // cannot happen through the app; the board must still show it
  assert.deepEqual((await api('GET', '/api/board', {}, {})).columns.backlog.map((r) => r.title), ['Open with a stale flag']);
});
```
In `test/home.test.js`, add this import under the `home.js` import:

```js
import { archiveTicket, unarchiveTicket } from '../src/archive.js';
```
and append:

```js
test('archived tickets leave the Done count and the tasks; archive and unarchive show in what moved', () => {
  const db = fresh();
  const cleared = ins(db, { title: 'cleared away', status: 'done', due_date: '2026-11-01' });
  ins(db, { title: 'still shown', status: 'done' });
  const idle = { runsOnTicket: () => [] };
  assert.equal(homeCounts(db).done_7d, 2);
  archiveTicket(db, idle, cleared);
  assert.equal(homeCounts(db).done_7d, 1);
  assert.deepEqual(homeTasks(db, noRunner, '2026-11-11'), []); // done tickets are never tasks, archived or not
  assert.ok(homeMoved(db).some((m) => m.kind === 'archived' && m.title === 'cleared away' && m.detail === 'archived from Done'));
  unarchiveTicket(db, cleared);
  assert.equal(homeCounts(db).done_7d, 2);
  assert.equal(homeMoved(db)[0].kind, 'unarchived');
});
```

- [ ] **Step 2: Run to confirm they fail**

Run: `node --no-warnings --test "test/archive-api.test.js" "test/home.test.js"`
Expected: FAIL. The board test shows the done column holding all three titles where `['Kept on the board']` was expected; the Home test fails on `done_7d` (2 where 1 was expected).

- [ ] **Step 3: Implement.** In the `GET /api/board` route in `src/api.js`, replace the one line

```js
    if (!query.show_done_older) { where.push("(t.status <> 'done' OR t.updated_at >= datetime('now', '-14 days'))"); }
```
with

```js
    // Archived tickets (Done tickets Chris cleared away) stay off the board unless ?archived=1 asks for them; then the 14-day rule
    // does not apply to them. The flag only counts on a Done ticket, so an open ticket is never hidden.
    const withArchived = query.archived === '1';
    if (!query.show_done_older) where.push(withArchived ? "(t.status <> 'done' OR t.updated_at >= datetime('now', '-14 days') OR t.archived_at <> '')" : "(t.status <> 'done' OR t.updated_at >= datetime('now', '-14 days'))");
    if (!withArchived) where.push("(t.status <> 'done' OR t.archived_at = '')");
```
The rows already carry `archived` (Task 1, `parseRow`), so the Done column is flagged without more code.

In `src/home.js`, change the `done_7d` query to skip archived tickets:

```js
    done_7d: n("SELECT COUNT(*) n FROM tickets WHERE status = 'done' AND archived_at = '' AND updated_at >= datetime('now', '-7 days')"),
```
and let `homeMoved` list the two new events: change `e.kind IN ('status', 'created')` to

```js
      AND (e.kind IN ('status', 'created', 'archived', 'unarchived') OR (e.kind = 'run' AND e.detail NOT LIKE '% started %' AND e.detail NOT LIKE 'run #%:%'
```
(keep the rest of that line and the following lines as they are), and change the comment above `homeMoved` to start `// Status changes, archive and unarchive, top-level run endings and new tickets in the last 24 hours, newest first.` The Home list shows `detail` for kinds it does not know (`MovedList.jsx`), so it reads "archived from Done" and "brought back to Done" with no web change. `homeTasks` and the agents' `open_tickets` count already leave Done tickets out (`src/home.js:18`, `src/agents.js:6`), so they need no change.

- [ ] **Step 4: Run to confirm they pass**

Run: `node --no-warnings --test "test/archive-api.test.js" "test/home.test.js"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/api.js src/home.js test/archive-api.test.js test/home.test.js
git commit -S -m "feat(archive): board and Home skip archived tickets" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 5: PATCH clears the flag when the status leaves Done

**Files:**
- Modify: `src/api.js` (PATCH route)
- Test: append to `test/archive-api.test.js`

- [ ] **Step 1: Write the failing test**

```js
test('PATCH: moving an archived ticket out of Done clears the flag; edits that keep it Done do not; a body cannot set the flag', async () => {
  const { api } = testApp();
  const t = await finished(api);
  await api('POST', `/api/tickets/${t.id}/archive`, {}, {});
  assert.equal((await api('PATCH', `/api/tickets/${t.id}`, {}, { title: 'Renamed' })).archived, true);
  assert.equal((await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'done' })).archived, true); // not a move
  const plain = await finished(api, 'Never archived');
  assert.equal((await api('PATCH', `/api/tickets/${plain.id}`, {}, { archived_at: '2026-11-01 00:00:00', archived: true })).archived, false);
  const moved = await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'in_progress' });
  assert.deepEqual([moved.archived, moved.archived_at, moved.status], [false, '', 'in_progress']);
  assert.ok(moved.events.some((e) => e.kind === 'status' && e.detail === 'done -> in_progress'));
  assert.deepEqual((await api('GET', '/api/board', {}, {})).columns.in_progress.map((r) => r.id), [t.id]);
  await refusal(api('POST', `/api/tickets/${t.id}/archive`, {}, {}), 400, /only tickets in Done/);
  await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'done' });
  assert.equal((await api('GET', `/api/tickets/${t.id}`, {}, {})).archived, false); // back in Done, and still not archived
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test "test/archive-api.test.js"`
Expected: FAIL on `[moved.archived, moved.archived_at, moved.status]`: actual `[true, '<a time>', 'in_progress']`.

- [ ] **Step 3: Implement.** In the `PATCH /api/tickets/:id` route in `src/api.js`, directly after `checkAgentExists(db, f.agent_id);` add:

```js
    // Leaving Done un-archives, so an open ticket is never hidden. archived_at is not a TICKET_FIELD: a body cannot set it.
    if ('status' in f && f.status !== 'done' && before.archived_at) f.archived_at = '';
```
`update(db, 'tickets', id, f)` writes every key in `f`, so the flag clears in the same statement as the status. The existing `status` event ("done -> in_progress") is the history; no extra event is written.

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test "test/archive-api.test.js"`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add src/api.js test/archive-api.test.js
git commit -S -m "feat(archive): leaving Done through PATCH clears the archive flag" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Jira sync and the Slack watcher clear the flag; the importers still find archived tickets

**Files:**
- Modify: `src/jira/sync.js`, `src/sources/watcher.js`
- Test: append to `test/jira-sync.test.js`, `test/watcher.test.js`, `test/markdown.test.js`

- [ ] **Step 1: Write the tests.** Append to `test/jira-sync.test.js` (it already imports `applyIssues`, `settleMissing`, `jiraKeysOnBoard`, `run`, `get`):

```js
test('a Done ticket that is archived stays Done and archived through a sync, and the sync still finds it by key (no duplicate)', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET status = 'done', jira_inbox = 0, archived_at = '2026-11-20 10:00:00' WHERE source_ref = 'AC-1'");
  const r = applyIssues(db, [issue('AC-1', { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } })], { meId: 'me', now: NOW });
  assert.deepEqual([r.created, r.moved], [0, 0]);
  assert.deepEqual({ ...get(db, "SELECT status, archived_at, jira_status FROM tickets WHERE source_ref = 'AC-1'") }, { status: 'done', archived_at: '2026-11-20 10:00:00', jira_status: 'In Progress' });
  assert.equal(get(db, 'SELECT COUNT(*) n FROM tickets').n, 1);
  assert.deepEqual(jiraKeysOnBoard(db), []); // a Done ticket is not looked up again
});

test('when a sync moves a ticket away from Done, the archive flag is cleared', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1'), issue('AC-2')], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET jira_inbox = 0 WHERE source_ref IN ('AC-1', 'AC-2')");
  // settleMissing: Jira says Review Complete (done in Jira, In Review here), so a Done ticket is open again
  run(db, "UPDATE tickets SET status = 'done', archived_at = '2026-11-20 10:00:00' WHERE source_ref = 'AC-1'");
  const r = settleMissing(db, ['AC-1'], { 'AC-1': { status: { name: 'Review Complete', statusCategory: { key: 'done' } }, assignee: { accountId: 'me' } } }, { meId: 'me', now: NOW });
  assert.equal(r.closed, 1);
  assert.deepEqual({ ...get(db, "SELECT status, archived_at FROM tickets WHERE source_ref = 'AC-1'") }, { status: 'in_review', archived_at: '' });
  // applyIssues: a stale flag on a ticket that is not Done goes when its status moves
  run(db, "UPDATE tickets SET archived_at = '2026-11-20 10:00:00' WHERE source_ref = 'AC-2'");
  const r2 = applyIssues(db, [issue('AC-2', { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } })], { meId: 'me', now: NOW });
  assert.equal(r2.moved, 1);
  assert.deepEqual({ ...get(db, "SELECT status, archived_at FROM tickets WHERE source_ref = 'AC-2'") }, { status: 'in_progress', archived_at: '' });
});
```
In `test/watcher.test.js`, change the db import to `import { get, all, run } from '../src/db.js';` and append:

```js
test('a watcher sync that moves an archived Done ticket back to open clears the archive flag', () => {
  const { db, cfg } = testApp();
  syncWatcher(db, cfg.watcherState);
  const t = get(db, "SELECT id FROM tickets WHERE source_ref = '1794090500.616229'"); // watcher status running -> In Progress
  run(db, "UPDATE tickets SET status = 'done', archived_at = '2026-11-20 10:00:00' WHERE id = ?", t.id);
  syncWatcher(db, cfg.watcherState);
  assert.deepEqual({ ...get(db, 'SELECT status, archived_at FROM tickets WHERE id = ?', t.id) }, { status: 'in_progress', archived_at: '' });
});

test('an archived ticket is still found by its thread: no duplicate, and a locked one stays Done and archived', () => {
  const { db, cfg } = testApp();
  syncWatcher(db, cfg.watcherState);
  const t = get(db, "SELECT id FROM tickets WHERE source_ref = '1794090500.616229'");
  run(db, "UPDATE tickets SET status = 'done', status_locked = 1, archived_at = '2026-11-20 10:00:00' WHERE id = ?", t.id);
  const r = syncWatcher(db, cfg.watcherState);
  assert.equal(r.created, 0);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM tickets').n, 2);
  assert.deepEqual({ ...get(db, 'SELECT status, archived_at FROM tickets WHERE id = ?', t.id) }, { status: 'done', archived_at: '2026-11-20 10:00:00' });
});
```
In `test/markdown.test.js`, add `import { archiveTicket } from '../src/archive.js';` under the `db.js` import and append:

```js
test('an archived Done ticket is found again by its source reference: no duplicate, and it stays archived', () => {
  const { db } = testApp();
  importMarkdown(db, NOTE, { sourceName: 'daily.md' });
  const done = get(db, "SELECT id FROM tickets WHERE title = 'Water plants'");
  archiveTicket(db, { runsOnTicket: () => [] }, done.id);
  const r = importMarkdown(db, NOTE, { sourceName: 'daily.md' });
  assert.deepEqual([r.created, r.updated], [0, 4]);
  assert.equal(all(db, 'SELECT id FROM tickets').length, 4);
  assert.notEqual(get(db, 'SELECT archived_at FROM tickets WHERE id = ?', done.id).archived_at, '');
});
```

- [ ] **Step 2: Run to confirm the clearing tests fail**

Run: `node --no-warnings --test "test/jira-sync.test.js" "test/watcher.test.js" "test/markdown.test.js"`
Expected: FAIL in the two "clears the archive flag" tests (the flag is still `'2026-11-20 10:00:00'`). The three "stays archived / no duplicate" tests already PASS: they pin behaviour the code has today (rule 4 of the spec), so they are guards, not new behaviour.

- [ ] **Step 3: Implement.** In `src/jira/sync.js`, add under the existing imports:

```js
import { clearArchive } from '../archive.js';
```
In `applyIssues`, directly after the line `if (statusMoves) { addEvent(db, existing.id, 'status', ...); moved++; }` add:

```js
    if (statusMoves && t.status !== 'done') clearArchive(db, existing.id); // an open ticket is never hidden (a Done ticket cannot move here, so this guards a stale flag)
```
In `settleMissing`, directly after the line that ends `closed++; } // a locked ticket is not counted, or it would count on every poll` add:

```js
      if (moves && target !== 'done') clearArchive(db, existing.id); // a Jira status such as Review Complete is done in Jira but In Review here: the ticket is open again
```
In `src/sources/watcher.js`, add under the existing imports `import { clearArchive } from '../archive.js';` and directly after the line `if (statusMoves) addEvent(db, existing.id, 'status', ...);` add:

```js
    if (statusMoves && t.status !== 'done') clearArchive(db, existing.id); // reopened by the watcher: an open ticket is never hidden
```

- [ ] **Step 4: Run to confirm they pass**

Run: `node --no-warnings --test "test/jira-sync.test.js" "test/watcher.test.js" "test/markdown.test.js"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/jira/sync.js src/sources/watcher.js test/jira-sync.test.js test/watcher.test.js test/markdown.test.js
git commit -S -m "feat(archive): syncs clear the archive flag when a ticket leaves Done" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Card buttons

**Files:**
- Modify: `web/src/pages/board/Card.jsx`
- Test: `web/src/pages/board/Card.test.jsx`

- [ ] **Step 1: Write the failing tests.** Append to `web/src/pages/board/Card.test.jsx` (it already imports `render`, `screen`, `fireEvent` and defines `t`):

```jsx
const doneT = { ...t, status: 'done' };

test('a Done card has an Archive button that sends its id and does not open the drawer', () => {
  const onOpen = vi.fn(), onArchive = vi.fn();
  render(<Card ticket={doneT} onOpen={onOpen} onArchive={onArchive} onUnarchive={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive Fix it' }));
  expect(onArchive).toHaveBeenCalledWith(5);
  expect(onOpen).not.toHaveBeenCalled();
});

test('Archive shows only on a Done card that is not archived, and only when the board passes a handler', () => {
  const { unmount } = render(<Card ticket={t} onOpen={() => {}} onArchive={() => {}} onUnarchive={() => {}} />); // backlog
  expect(screen.queryByRole('button', { name: 'Archive Fix it' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Unarchive Fix it' })).toBeNull();
  unmount();
  render(<Card ticket={doneT} onOpen={() => {}} />); // no handlers: a lane card, say
  expect(screen.queryByRole('button', { name: 'Archive Fix it' })).toBeNull();
});

test('pressing on the Archive button does not pick the card up', () => {
  render(<Card ticket={doneT} onOpen={() => {}} onArchive={() => {}} />);
  const card = screen.getByText('Fix it').closest('[draggable]');
  const button = screen.getByRole('button', { name: 'Archive Fix it' });
  expect(card.getAttribute('draggable')).toBe('true');
  fireEvent.mouseDown(button);
  expect(card.getAttribute('draggable')).toBe('false');
  fireEvent.mouseUp(button);
  expect(card.getAttribute('draggable')).toBe('true');
});

test('an archived card is dimmed, says so, cannot be dragged, and offers Unarchive instead of Archive', () => {
  const onOpen = vi.fn(), onUnarchive = vi.fn();
  render(<Card ticket={{ ...doneT, archived: true, archived_at: '2026-11-20 10:00:00' }} onOpen={onOpen} onArchive={() => {}} onUnarchive={onUnarchive} />);
  const card = screen.getByText('Fix it').closest('[draggable]');
  expect(card.className).toMatch(/opacity-60/);
  expect(card.getAttribute('draggable')).toBe('false');
  expect(screen.getByText('archived').getAttribute('title')).toBe('archived 2026-11-20 10:00:00 UTC');
  expect(screen.queryByRole('button', { name: 'Archive Fix it' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Unarchive Fix it' }));
  expect(onUnarchive).toHaveBeenCalledWith(5);
  expect(onOpen).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/board/Card.test.jsx`
Expected: FAIL, `Unable to find an accessible element with the role "button" and name "Archive Fix it"` (three tests); the existing tests pass.

- [ ] **Step 3: Implement.** Replace `web/src/pages/board/Card.jsx` with:

```jsx
import { useMemo, useState } from 'react';
import { STATUS_LABEL } from '../../lib/status.js';
import { Pill } from '../../components/Pill.jsx';
import JiraLink from '../../components/JiraLink.jsx';
import LinkChips from '../../components/LinkChips.jsx';
import { plain } from '../../lib/markdown.js';

export default function Card({ ticket: t, onOpen, onRun, onArchive, onUnarchive, running, showStatus, inLane }) {
  const comment = useMemo(() => plain(t.jira_comment).slice(0, 200), [t.jira_comment]); // parsed once per comment, not per render
  const who = t.agent_name ? `${t.agent_emoji || ''} ${t.agent_name}`.trim() : 'no agent';
  const [pressing, setPressing] = useState(false); // true while the pointer is down on an Archive button: a press and move there must not pick the card up
  const press = { onMouseDown: () => setPressing(true), onMouseUp: () => setPressing(false), onMouseLeave: () => setPressing(false) };
  const canArchive = !!onArchive && t.status === 'done' && !t.archived;
  const canUnarchive = !!onUnarchive && !!t.archived;
  return (
    <div draggable={!t.archived && !pressing} role="button" tabIndex={0} onDragStart={(e) => e.dataTransfer.setData('application/x-claude-board-ticket', String(t.id))} onClick={() => onOpen(t.id)}
      onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(t.id); } }}
      className={`cursor-pointer rounded-xl border border-line bg-panel p-3 shadow-sm transition hover:-translate-y-px hover:shadow-md ${t.archived ? 'opacity-60' : ''}`}>
      <div className="text-[13px] font-medium leading-snug">{t.title}</div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
        <span className={t.agent_name ? '' : 'italic'}>{who}</span>
        <Pill tone={t.area}>{t.area}</Pill>
        {t.priority === 1 && <Pill tone="p1">P1</Pill>}
        {t.priority === 3 && <Pill>P3</Pill>}
        {t.jira_key && <JiraLink jiraKey={t.jira_key} />}
        <LinkChips links={t.links} />
        {t.jira_status && <Pill tone="src" title={t.jira_comment ? `${t.jira_comment_by || 'comment'}: ${comment}` : 'Jira status'}>{t.jira_status}</Pill>}
        {t.jira_sprint && <Pill tone="src" title={`Jira sprint: ${t.jira_sprint}`}>{t.jira_sprint.match(/Sprint\s*\d+\s*$/i)?.[0] || t.jira_sprint}</Pill>}
        {t.jira_assignee && <Pill tone="lock" title="assigned to someone else in Jira">{t.jira_assignee === 'unassigned' ? 'unassigned in Jira' : `assigned to ${t.jira_assignee}`}</Pill>}
        {!!t.jira_inbox && !inLane && <span title="new from Jira, not placed yet" className="inline-flex items-center rounded-full border border-accent px-2 py-0.5 text-[11px] leading-4 text-accent">new</span>}
        {t.source === 'slack-watcher' && <Pill tone="src" title={`watcher status ${t.watcher_status}`}>slack:{t.watcher_status}</Pill>}
        {t.source === 'markdown' && <Pill tone="src">md</Pill>}
        {t.status_locked && <Pill tone="lock" title="sync will not move this ticket">locked</Pill>}
        {t.repo && <Pill>{t.repo}</Pill>}
        {showStatus && <Pill>{STATUS_LABEL[t.status] || t.status}</Pill>}
        {t.archived && <Pill title={`archived ${t.archived_at} UTC`}>archived</Pill>}
        {t.watching > 0 && <Pill tone="lock" title="parked: the board is checking for something to finish">watching</Pill>}
        {running && <Pill tone="work" title="a run is in progress"><span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />running</Pill>}
        {onRun && !running && (
          <button type="button" aria-label={`Run ${t.title}`} title="Run this ticket with its agent" onClick={(e) => { e.stopPropagation(); onRun(t.id); }}
            className="ml-auto rounded-md border border-line px-1.5 py-0.5 text-[11px] text-muted hover:border-accent hover:text-accent">▶ Run</button>
        )}
      </div>
      {(canArchive || canUnarchive) && (
        <div className="mt-2 flex justify-end">
          {canArchive && (
            <button type="button" aria-label={`Archive ${t.title}`} title="Clear this ticket off the board. Nothing is deleted." {...press} onClick={(e) => { e.stopPropagation(); onArchive(t.id); }}
              className="rounded-md border border-line px-1.5 py-0.5 text-[11px] text-muted hover:border-accent hover:text-accent">Archive</button>
          )}
          {canUnarchive && (
            <button type="button" aria-label={`Unarchive ${t.title}`} title="Bring this ticket back onto the board" {...press} onClick={(e) => { e.stopPropagation(); onUnarchive(t.id); }}
              className="rounded-md border border-line px-1.5 py-0.5 text-[11px] text-muted hover:border-accent hover:text-accent">Unarchive</button>
          )}
        </div>
      )}
    </div>
  );
}
```
The mouse handlers keep the card from becoming draggable while the pointer is down on a button (the card's `draggable` attribute turns off at mouse-down, before any move can start a drag). Archived cards are never draggable, so they cannot be dragged to another column and silently un-archived.

- [ ] **Step 4: Run to confirm it passes**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/board/Card.test.jsx`
Expected: PASS, 12 tests.

- [ ] **Step 5: Commit**

```bash
git add web/src/pages/board/Card.jsx web/src/pages/board/Card.test.jsx
git commit -S -m "feat(archive): Archive and Unarchive buttons on cards" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Column: Archive all with a count

**Files:**
- Modify: `web/src/pages/board/Column.jsx`
- Test: `web/src/pages/board/Column.test.jsx` (new)

- [ ] **Step 1: Write the failing tests**

```jsx
// web/src/pages/board/Column.test.jsx
import { render, screen, fireEvent, act } from '@testing-library/react';
import Column from './Column.jsx';

const T = (id, title, extra = {}) => ({ id, title, area: 'work', priority: 2, status: 'done', tags: [], links: [], ...extra });
const noop = () => {};

test('the Done header offers Archive all; the first click shows the count, the second sends exactly those ids', () => {
  const onArchiveAll = vi.fn();
  render(<Column status="done" tickets={[T(1, 'One'), T(2, 'Two'), T(3, 'Three', { archived: true })]} onDrop={noop} onOpen={noop} onArchiveAll={onArchiveAll} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive all' }));
  expect(onArchiveAll).not.toHaveBeenCalled(); // first click only asks
  fireEvent.click(screen.getByRole('button', { name: 'Confirm archive 2' })); // the archived card is not counted
  expect(onArchiveAll).toHaveBeenCalledWith([1, 2]);
  expect(screen.getByRole('button', { name: 'Archive all' })).toBeTruthy(); // back to the first state
});

test('the ids confirmed are the ones that were counted, even if the board reloads in between', () => {
  const onArchiveAll = vi.fn();
  const props = { status: 'done', onDrop: noop, onOpen: noop, onArchiveAll };
  const { rerender } = render(<Column {...props} tickets={[T(1, 'One')]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive all' }));
  rerender(<Column {...props} tickets={[T(1, 'One'), T(2, 'Two')]} />); // a new card arrived
  fireEvent.click(screen.getByRole('button', { name: 'Confirm archive 1' }));
  expect(onArchiveAll).toHaveBeenCalledWith([1]);
});

test('the confirmation lapses after four seconds without sending anything', () => {
  vi.useFakeTimers();
  const onArchiveAll = vi.fn();
  render(<Column status="done" tickets={[T(1, 'One')]} onDrop={noop} onOpen={noop} onArchiveAll={onArchiveAll} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive all' }));
  act(() => { vi.advanceTimersByTime(4100); });
  expect(screen.getByRole('button', { name: 'Archive all' })).toBeTruthy();
  expect(onArchiveAll).not.toHaveBeenCalled();
  vi.useRealTimers();
});

test('there is no Archive all on other columns, with nothing to archive, or without a handler', () => {
  const { unmount } = render(<Column status="in_review" tickets={[T(1, 'One', { status: 'in_review' })]} onDrop={noop} onOpen={noop} onArchiveAll={noop} />);
  expect(screen.queryByRole('button', { name: 'Archive all' })).toBeNull();
  unmount();
  const second = render(<Column status="done" tickets={[T(1, 'One', { archived: true })]} onDrop={noop} onOpen={noop} onArchiveAll={noop} />);
  expect(screen.queryByRole('button', { name: 'Archive all' })).toBeNull(); // only archived cards left
  second.unmount();
  render(<Column status="done" tickets={[T(1, 'One')]} onDrop={noop} onOpen={noop} />);
  expect(screen.queryByRole('button', { name: 'Archive all' })).toBeNull();
});

test('each Done card gets its own Archive button from the column', () => {
  const onArchive = vi.fn();
  render(<Column status="done" tickets={[T(1, 'One'), T(2, 'Two')]} onDrop={noop} onOpen={noop} onArchive={onArchive} onArchiveAll={noop} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive Two' }));
  expect(onArchive).toHaveBeenCalledWith(2);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/board/Column.test.jsx`
Expected: FAIL, `Unable to find an accessible element with the role "button" and name "Archive all"`.

- [ ] **Step 3: Implement.** Replace `web/src/pages/board/Column.jsx` with:

```jsx
import { useEffect, useRef, useState } from 'react';
import Card from './Card.jsx';
import { STATUS_LABEL } from '../../lib/status.js';


export default function Column({ status, tickets, onDrop, onOpen, onRun, onArchive, onUnarchive, onArchiveAll, running = [] }) {
  const [over, setOver] = useState(false);
  // Archive all: the first click fixes the list of ids and shows its count, the second sends exactly that list. It lapses after 4 seconds.
  const [asking, setAsking] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const archivable = status === 'done' && onArchiveAll ? tickets.filter((t) => !t.archived).map((t) => t.id) : [];
  const archiveAll = () => {
    if (!asking) { setAsking(archivable); clearTimeout(timer.current); timer.current = setTimeout(() => setAsking(null), 4000); return; }
    clearTimeout(timer.current); setAsking(null);
    onArchiveAll(asking);
  };
  return (
    <section
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const id = Number(e.dataTransfer.getData('application/x-claude-board-ticket')); if (id) onDrop(id, status); }}
      className={`flex min-h-[60vh] flex-col gap-2 rounded-2xl border p-2 transition ${over ? 'border-accent bg-accent/5' : 'border-transparent bg-line/30'}`}>
      <header className="flex items-center justify-between px-2 py-1 text-xs font-semibold uppercase tracking-wide text-muted">
        <span>{STATUS_LABEL[status]}</span>
        <span className="flex items-center gap-2">
          {(archivable.length > 0 || asking) && (
            <button type="button" title="Clear every Done card shown here off the board. Nothing is deleted." onClick={archiveAll}
              className={`rounded-md border px-2 py-0.5 text-[11px] normal-case tracking-normal ${asking ? 'border-p1 text-p1' : 'border-line hover:border-accent hover:text-accent'}`}>{asking ? `Confirm archive ${asking.length}` : 'Archive all'}</button>
          )}
          <span>{tickets.length}</span>
        </span>
      </header>
      {tickets.map((t) => <Card key={t.id} ticket={t} onOpen={onOpen} onRun={onRun} onArchive={onArchive} onUnarchive={onUnarchive} running={running.includes(t.id)} />)}
    </section>
  );
}
```
"Archive all" archives exactly the cards the column is showing, which are already the ones that pass the board's current filters (area, search, agent, sprint, link), because the server filtered the column.

- [ ] **Step 4: Run to confirm it passes**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/board/Column.test.jsx web/src/pages/board/Card.test.jsx`
Expected: PASS, 17 tests.

- [ ] **Step 5: Commit**

```bash
git add web/src/pages/board/Column.jsx web/src/pages/board/Column.test.jsx
git commit -S -m "feat(archive): Archive all on the Done column, with a count to confirm" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Board page: Show archived and the handlers

**Files:**
- Modify: `web/src/pages/Board.jsx`
- Test: `web/src/pages/Board.test.jsx`

- [ ] **Step 1: Write the failing tests.** In `web/src/pages/Board.test.jsx`, replace the `afterEach` line with one that also forgets the stored choice:

```jsx
afterEach(() => { vi.unstubAllGlobals(); window.location.hash = ''; localStorage.removeItem('showArchived'); });
```
and append at the end of the file:

```jsx
const DONE = (id, title, extra = {}) => ({ id, title, area: 'work', priority: 2, status: 'done', tags: [], source: 'manual', links: [], ...extra });
const withDone = (done) => ({ ...BOARD, columns: { ...BOARD.columns, done } });

test('Archive on a Done card POSTs its archive route, reloads and says so; the drawer stays shut', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.method || 'GET']);
    if (String(url).startsWith('/api/agents')) return ok([]);
    if (init.method === 'POST') return ok(DONE(7, 'Shipped', { archived: true }));
    return ok(withDone([DONE(7, 'Shipped')]));
  }));
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Shipped');
  fireEvent.click(screen.getByRole('button', { name: 'Archive Shipped' }));
  await waitFor(() => expect(calls).toContainEqual(['/api/tickets/7/archive', 'POST']));
  expect(await screen.findByText('#7 archived')).toBeTruthy();
  expect(window.location.hash).toBe('');
  await waitFor(() => expect(calls.filter(([u]) => u.startsWith('/api/board')).length).toBeGreaterThan(1)); // reloaded
});

test('Archive all asks with the count, then POSTs the Done ids and reports what was skipped', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.method || 'GET', init.body]);
    if (String(url).startsWith('/api/agents')) return ok([]);
    if (init.method === 'POST' && String(url) === '/api/tickets/archive') return ok({ archived: 1, skipped: 1 });
    return ok(withDone([DONE(1, 'First'), DONE(2, 'Second')]));
  }));
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('First');
  fireEvent.click(screen.getByRole('button', { name: 'Archive all' }));
  expect(calls.some(([u]) => u === '/api/tickets/archive')).toBe(false); // first click only asks
  fireEvent.click(screen.getByRole('button', { name: 'Confirm archive 2' }));
  await waitFor(() => expect(calls.some(([u, m, b]) => u === '/api/tickets/archive' && m === 'POST' && JSON.stringify(JSON.parse(b)) === JSON.stringify({ ids: [1, 2] }))).toBe(true));
  expect(await screen.findByText(/Archived 1\. Skipped 1/)).toBeTruthy();
});

test('Show archived is remembered, asks the board for archived=1 and shows dimmed cards with Unarchive', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.method || 'GET']);
    if (String(url).startsWith('/api/agents')) return ok([]);
    if (init.method === 'POST') return ok(DONE(1, 'Cleared'));
    return ok(String(url).includes('archived=1') ? withDone([DONE(1, 'Cleared', { archived: true, archived_at: '2026-11-20 10:00:00' })]) : BOARD);
  }));
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Book dentist');
  expect(calls.some(([u]) => u.includes('archived=1'))).toBe(false);
  fireEvent.click(screen.getByLabelText('Show archived'));
  expect(await screen.findByText('Cleared')).toBeTruthy();
  expect(localStorage.getItem('showArchived')).toBe('1');
  expect(screen.getByText('Cleared').closest('[draggable]').className).toMatch(/opacity-60/);
  fireEvent.click(screen.getByRole('button', { name: 'Unarchive Cleared' }));
  await waitFor(() => expect(calls).toContainEqual(['/api/tickets/1/unarchive', 'POST']));
  expect(await screen.findByText('#1 brought back to Done')).toBeTruthy();
});

test('a remembered Show archived choice is used for the first board request', async () => {
  localStorage.setItem('showArchived', '1');
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url) => { calls.push(String(url)); return String(url).startsWith('/api/agents') ? ok([]) : ok(BOARD); }));
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Book dentist');
  expect(screen.getByLabelText('Show archived').checked).toBe(true);
  expect(calls.find((u) => u.startsWith('/api/board')).includes('archived=1')).toBe(true);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/Board.test.jsx`
Expected: FAIL, `Unable to find an accessible element with the role "button" and name "Archive Shipped"` and `Unable to find a label with the text of: Show archived`; the earlier tests pass.

- [ ] **Step 3: Implement.** Six edits in `web/src/pages/Board.jsx`.

1. After `const [link, setLink] = useState('');` add:
```jsx
  const [showArchived, setShowArchived] = useState(() => { try { return localStorage.getItem('showArchived') === '1'; } catch { return false; } });
```
2. In `load`, after `if (link) qs.set('link', link);` add:
```jsx
      if (showArchived) qs.set('archived', '1');
```
and change the dependency list `}, [area, q, agent, sprint, link]);` to:
```jsx
  }, [area, q, agent, sprint, link, showArchived]);
```
3. Before `const runTicket = async (id) => {` add the handlers:
```jsx
  const archive = async (id) => {
    try { await api('POST', `/api/tickets/${id}/archive`, {}); toast(`#${id} archived`); load(); }
    catch (e) { toast(e.message); }
  };
  const unarchive = async (id) => {
    try { await api('POST', `/api/tickets/${id}/unarchive`, {}); toast(`#${id} brought back to Done`); load(); }
    catch (e) { toast(e.message); }
  };
  const archiveAll = async (ids) => {
    try {
      const r = await api('POST', '/api/tickets/archive', { ids });
      toast(r.skipped ? `Archived ${r.archived}. Skipped ${r.skipped} (a run is active, a watch is waiting, or it is not in Done).` : `Archived ${r.archived}`);
      load();
    } catch (e) { toast(e.message); }
  };
  const toggleArchived = (on) => { setShowArchived(on); try { localStorage.setItem('showArchived', on ? '1' : '0'); } catch { /* the choice just is not remembered */ } };
```
4. In the filter bar, directly before `<span className="flex-1" />` add the toggle:
```jsx
        <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={showArchived} onChange={(e) => toggleArchived(e.target.checked)} /> Show archived</label>
```
5. Pass the handlers to each column: replace the `<Column ... />` element with
```jsx
<Column key={s} status={s} tickets={board.columns[s]} onDrop={move} onOpen={open} onRun={runTicket} onArchive={archive} onUnarchive={unarchive} onArchiveAll={archiveAll} running={board.running || []} />
```
6. Extend the footer text: replace `Drag a card between columns to change its status. Done tickets older than 14 days are hidden.` with
```jsx
Drag a card between columns to change its status. Done tickets older than 14 days are hidden. Archive clears a Done ticket off the board without deleting it; Show archived brings it back into view.
```

- [ ] **Step 4: Run to confirm it passes**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/Board.test.jsx`
Expected: PASS, 22 tests.

- [ ] **Step 5: Commit**

```bash
git add web/src/pages/Board.jsx web/src/pages/Board.test.jsx
git commit -S -m "feat(archive): Show archived toggle and the archive handlers on the board" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Ticket drawer

**Files:**
- Modify: `web/src/pages/board/TicketDrawer.jsx`
- Test: `web/src/pages/board/TicketDrawer.test.jsx`

- [ ] **Step 1: Write the failing tests.** Append to `web/src/pages/board/TicketDrawer.test.jsx` (it defines `TICKET`, `ok`, `stub` and cleans up with `vi.unstubAllGlobals`):

```jsx
test('a Done ticket has an Archive button; after it the drawer shows archived and offers Unarchive, and the edits in the form survive', async () => {
  const calls = [];
  let current = { ...TICKET, status: 'done' };
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.method || 'GET']);
    if (init.method === 'POST' && String(url) === '/api/tickets/7/archive') { current = { ...current, archived: true, archived_at: '2026-11-25 10:00:00' }; return ok(current); }
    if (init.method === 'POST' && String(url) === '/api/tickets/7/unarchive') { current = { ...current, archived: false, archived_at: '' }; return ok(current); }
    return ok(current);
  }));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  const title = await screen.findByLabelText('Title');
  fireEvent.change(title, { target: { value: 'Half-edited title' } });
  expect(screen.queryByRole('button', { name: 'Unarchive' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Unarchive' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy());
  expect(calls).toContainEqual(['/api/tickets/7/archive', 'POST']);
  expect(calls).toContainEqual(['/api/tickets/7/unarchive', 'POST']);
  expect(screen.getByLabelText('Title').value).toBe('Half-edited title');
});

test('an archived ticket shows an archived badge in the drawer; a ticket that is not Done, and a new ticket, have no Archive button', async () => {
  stub({ ...TICKET, status: 'done', archived: true, archived_at: '2026-11-25 10:00:00' });
  const first = render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.getByText('archived').getAttribute('title')).toBe('archived 2026-11-25 10:00:00 UTC');
  expect(screen.getByRole('button', { name: 'Unarchive' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  first.unmount();
  stub(); // backlog
  const second = render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  second.unmount();
  render(<ToastProvider><TicketDrawer id={null} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/board/TicketDrawer.test.jsx`
Expected: FAIL, `Unable to find an accessible element with the role "button" and name "Archive"`.

- [ ] **Step 3: Implement.** Three edits in `web/src/pages/board/TicketDrawer.jsx`.

1. Directly before the line `if (!t || !form) return <Drawer ...` add:
```jsx
  // Archive and Unarchive answer the ticket, so the drawer takes it as it is and keeps any edits in the form.
  const archiveAs = async (verb) => {
    if (busy) return;
    setBusy(true);
    try { const next = await api('POST', `/api/tickets/${id}/${verb}`, {}); setT(next); toast(verb === 'archive' ? `Archived #${id}` : `#${id} brought back to Done`); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };

```
2. In `footer`, directly after the Save button line add:
```jsx
      {id && t.status === 'done' && !t.archived && <button type="button" className="btn" disabled={busy} onClick={() => archiveAs('archive')} title="Clear this ticket off the board. Nothing is deleted.">Archive</button>}
      {id && t.archived && <button type="button" className="btn" disabled={busy} onClick={() => archiveAs('unarchive')} title="Bring this ticket back onto the board">Unarchive</button>}
```
3. In the meta row at the top of the details tab, directly after `<Pill tone="src">{t.source}</Pill>` add:
```jsx
        {t.archived && <Pill title={`archived ${t.archived_at} UTC`}>archived</Pill>}
```
The footer shows only on the Details tab (existing behaviour), and the buttons follow the saved ticket (`t`), not unsaved edits in the form.

- [ ] **Step 4: Run to confirm it passes**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/board/TicketDrawer.test.jsx`
Expected: PASS, 24 tests.

- [ ] **Step 5: Commit**

```bash
git add web/src/pages/board/TicketDrawer.jsx web/src/pages/board/TicketDrawer.test.jsx
git commit -S -m "feat(archive): Archive and Unarchive in the ticket drawer" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 11: README, full suites, real check, review, install

- [ ] **Step 1: README.** Two edits in `README.md`.

After the line `History of every status move, assignment, recap and sync is kept per ticket.` add a blank line and:

```markdown
**Archive.** A Done ticket has an Archive button on its card and in the drawer, and the Done column has Archive all, which archives the cards shown under the current filters after a count to confirm. Archiving only sets `archived_at` (schema v11): the ticket keeps its runs, comments, links, events and cost, and leaves the board and the Home Done count. A ticket with a live run or a waiting watch is refused (Archive all skips it and says how many). Show archived (remembered) puts archived tickets back into Done, dimmed, with Unarchive; the drawer has the same button, and the Home "moved" list shows both events. Moving a ticket out of Done by drag, edit, or a watcher or Jira move clears the flag, so an open ticket is never hidden. Syncs and the markdown importer still find archived tickets by key or source reference, so none come back as duplicates. Design: [docs/superpowers/specs/2026-11-25-archive-done-tickets-design.md](docs/superpowers/specs/2026-11-25-archive-done-tickets-design.md).
```
In the API section, change the start of the first line from ``` `GET /api/home` · `GET /api/board?area=all|work|home&q=&agent_id=` · ``` to:

```markdown
`GET /api/home` · `GET /api/board?area=all|work|home&q=&agent_id=&archived=1` · `POST /api/tickets/:id/archive` · `POST /api/tickets/:id/unarchive` · `POST /api/tickets/archive` (`{ids}`, up to 500, answers `{archived, skipped}`) ·
```
(leave the rest of that line, from `` `GET|POST /api/tickets` `` on, as it is).

- [ ] **Step 2: Full suites.** `node --no-warnings --test "test/*.test.js"` and `rtk proxy npx vitest run --config web/vite.config.js`. Expect all pass; the one known flaky web test (`ThreadPanel`) may need a second run, and a second failure is a real failure.

- [ ] **Step 3: Real check on a copy of the live database.** `sqlite3 "$HOME/Library/Application Support/Claude Board/board.db" ".backup /private/tmp/claude-501/archive-check.db"`. From the worktree, build the web app (`npm run web:build`) and start a server on the copy: `CLAUDE_BOARD_DB=/private/tmp/claude-501/archive-check.db PORT=3299 npm start`. Check, with `curl http://127.0.0.1:3299/...`:
  - `PRAGMA user_version` on the copy is 11, the ticket count is unchanged, and `archived_at` is `''` on every row; `archive-check.db.pre-v11.bak` exists next to it.
  - `GET /api/board` Done count before; archive one Done ticket with `POST /api/tickets/<id>/archive`; `GET /api/board` is one lower and `?archived=1` has it back with `archived: true`; `GET /api/home` `counts.done_7d` fell by one if the ticket was Done within 7 days.
  - Move it back with `PATCH {"status":"in_progress"}`: it shows in In Progress with no `archived` param, and `GET /api/tickets/<id>` has `archived: false`.
  Report the numbers.

- [ ] **Step 4: Browser check in the preview pane** (same scratch server): open `#board`; press Archive on a Done card and confirm it leaves the column and the toast reads "#N archived"; tick Show archived and confirm the card returns dimmed with Unarchive; press Unarchive; press Archive all, confirm the button first reads "Confirm archive N" with the right N, and press it; reload the page and confirm Show archived is still ticked. Open an archived ticket's drawer and confirm the Unarchive button and the archived badge. Take a screenshot.

- [ ] **Step 5: Independent review.** Dispatch one reviewer subagent (opus) on `git diff main...feat/archive-done` with this brief: check that nothing a client can send sets `archived_at` directly, that an open ticket can never be hidden on any path that changes a status (PATCH, Jira sync, watcher sync, markdown importer, delegation), that Archive all cannot archive a ticket with a live run or waiting watch, that the migration is additive and safe to run twice, and that the bulk route cannot be used to archive more than 500 tickets or non-integers. Fix findings test-first.

- [ ] **Step 6: Merge and install.** Fast-forward merge to main. The migration adds a column and `openDb` writes `board.db.pre-v11.bak` by itself on the first start, but take a manual `.backup` too if the app is running. `npm run dist`, confirm `release/mac-arm64/Claude Board.app` was built, quit the app only when no runs or watches are running, install, relaunch, confirm the board still loads and a `board.db.pre-v11.bak` sits next to the live database.

- [ ] **Step 7: Memory.** Update `project-claude-board-desktop.md` with one line: archive Done tickets shipped, date, schema v11 (`tickets.archived_at`), `src/archive.js`; Fable takes v12.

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

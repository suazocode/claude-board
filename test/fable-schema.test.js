// test/fable-schema.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openDb, initDb, run, get, SCHEMA_VERSION } from '../src/db.js';
import { pendingRequest, pendingCounts, requestsFor } from '../src/runner/fable.js';

const ticket = (d, title = 't') => Number(run(d, 'INSERT INTO tickets (title) VALUES (?)', title).lastInsertRowid);
const ask = (d, ticketId, status = 'pending') => Number(run(d, 'INSERT INTO model_requests (ticket_id, reason, status) VALUES (?, ?, ?)', ticketId, 'a reason that is long enough', status).lastInsertRowid);
const columns = (d) => d.prepare('PRAGMA table_info(model_requests)').all();

test('the table has the spec columns and its defaults', () => {
  const d = openDb(':memory:');
  assert.deepEqual(columns(d).map((c) => c.name), ['id', 'ticket_id', 'run_id', 'agent_id', 'model', 'reason', 'status', 'note', 'from_model', 'created_at', 'decided_at', 'resumed_run_id']);
  const id = ask(d, ticket(d));
  const row = get(d, 'SELECT * FROM model_requests WHERE id = ?', id);
  assert.deepEqual([row.model, row.status, row.note, row.from_model, row.decided_at, row.resumed_run_id], ['fable', 'pending', '', '', '', null]);
  assert.match(row.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
});

test('only fable and only the four statuses are accepted', () => {
  const d = openDb(':memory:');
  const t = ticket(d);
  assert.throws(() => run(d, "INSERT INTO model_requests (ticket_id, reason, model) VALUES (?, 'x', 'opus')", t), /CHECK/);
  assert.throws(() => run(d, "INSERT INTO model_requests (ticket_id, reason, status) VALUES (?, 'x', 'maybe')", t), /CHECK/);
  for (const s of ['pending', 'approved', 'denied', 'cancelled']) assert.doesNotThrow(() => { run(d, 'DELETE FROM model_requests'); ask(d, t, s); });
});

test('one pending request per ticket; a decided one no longer blocks; other tickets are independent', () => {
  const d = openDb(':memory:');
  const a = ticket(d, 'a'); const b = ticket(d, 'b');
  const first = ask(d, a);
  assert.throws(() => ask(d, a), /UNIQUE/);
  ask(d, b); // another ticket has its own
  run(d, "UPDATE model_requests SET status = 'denied' WHERE id = ?", first);
  ask(d, a); // the old one is decided, so a new one may be pending
  ask(d, a, 'cancelled'); ask(d, a, 'denied'); // decided rows can pile up
  assert.equal(get(d, "SELECT count(*) n FROM model_requests WHERE ticket_id = ? AND status = 'pending'", a).n, 1);
});

test('requests go with their ticket, and survive their agent', () => {
  const d = openDb(':memory:');
  run(d, "INSERT INTO agents (name) VALUES ('Boss')");
  const t = ticket(d);
  const id = ask(d, t);
  run(d, 'UPDATE model_requests SET agent_id = 1 WHERE id = ?', id);
  run(d, 'DELETE FROM agents WHERE id = 1');
  assert.equal(get(d, 'SELECT agent_id FROM model_requests WHERE id = ?', id).agent_id, null);
  run(d, 'DELETE FROM tickets WHERE id = ?', t);
  assert.equal(get(d, 'SELECT count(*) n FROM model_requests').n, 0);
});

test('a database from before this version gains the table in place and keeps its rows', () => {
  const d = new DatabaseSync(':memory:');
  d.exec('PRAGMA foreign_keys = ON;');
  initDb(d);
  d.exec('DROP TABLE model_requests; PRAGMA user_version = 10');
  const t = ticket(d, 'kept');
  initDb(d);
  assert.deepEqual(columns(d).map((c) => c.name).slice(0, 3), ['id', 'ticket_id', 'run_id']);
  assert.equal(get(d, 'SELECT title FROM tickets WHERE id = ?', t).title, 'kept');
  assert.equal(d.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  const idx = d.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
  assert.ok(idx.includes('model_requests_one_pending') && idx.includes('model_requests_ticket'));
  ask(d, t); // the unique index came back too
  assert.throws(() => ask(d, t), /UNIQUE/);
});

test('store helpers: the pending row, counts per ticket, and newest-first history', () => {
  const d = openDb(':memory:');
  const a = ticket(d, 'a'); const b = ticket(d, 'b');
  assert.equal(pendingRequest(d, a), null);
  const old = ask(d, a, 'denied');
  const now = ask(d, a);
  ask(d, b);
  assert.equal(pendingRequest(d, a).id, now);
  assert.deepEqual([...pendingCounts(d)].sort(), [[a, 1], [b, 1]]);
  assert.deepEqual(requestsFor(d, a).map((r) => r.id), [now, old]);
  assert.deepEqual(requestsFor(d, 999), []);
});

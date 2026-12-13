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

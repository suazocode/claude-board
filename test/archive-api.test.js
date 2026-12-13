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

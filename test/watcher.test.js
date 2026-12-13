import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';
import { syncWatcher, threadToTicket, guessArea, readWatcherState } from '../src/sources/watcher.js';
import { get, all, run } from '../src/db.js';

test('state.json threads become tickets with watcher fields', () => {
  const { db, cfg } = testApp();
  const r = syncWatcher(db, cfg.watcherState);
  assert.equal(r.created, 2);
  const t = get(db, "SELECT * FROM tickets WHERE source_ref = '1794090500.616229'");
  assert.equal(t.status, 'in_progress');
  assert.equal(t.repo, 'data-domain-policy');
  assert.equal(t.worker_session_id, 'a6bd6b083419334ca');
  assert.equal(t.jira_key, 'AC-88760');
  assert.equal(t.slack_link, 'https://example.slack.com/archives/C0TEST/p1794090500616229');
  const p = get(db, "SELECT * FROM tickets WHERE source_ref = '1794172414.779099'");
  assert.equal(p.status, 'in_review');
  assert.equal(p.area, 'home');
});

test('second sync is a no-op and a hand-moved ticket keeps its status', async () => {
  const { db, cfg, api } = testApp();
  syncWatcher(db, cfg.watcherState);
  assert.deepEqual([syncWatcher(db, cfg.watcherState).created, syncWatcher(db, cfg.watcherState).updated], [0, 0]);
  const t = get(db, "SELECT id FROM tickets WHERE source_ref = '1794090500.616229'");
  const moved = await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'in_review' });
  assert.equal(moved.status_locked, true);
  syncWatcher(db, cfg.watcherState);
  assert.equal(get(db, 'SELECT status FROM tickets WHERE id = ?', t.id).status, 'in_review');
});

test('area guess', () => {
  assert.equal(guessArea('*Personal*: trading tool'), 'home');
  assert.equal(guessArea('AC-1 fix the model'), 'work');
  assert.equal(guessArea('Shelfline roadmap'), 'home');
});

test('threadToTicket title prefers the session name', () => {
  const state = readWatcherState(testApp().cfg.watcherState);
  const t = threadToTicket(state, '1794090500.616229', state.threads['1794090500.616229']);
  assert.equal(t.title, 'AC-88760 Sunday regression (retry)');
  assert.equal(t.worktree, 1);
});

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

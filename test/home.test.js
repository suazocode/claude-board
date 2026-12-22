import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run } from '../src/db.js';
import { homeTasks, homeCounts, homeMoved, homeRuns, localDate } from '../src/home.js';
import { archiveTicket, unarchiveTicket } from '../src/archive.js';

const fresh = () => { const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db); return db; };
const noRunner = { activeRunId: () => null, activeRoots: () => [] };
const ins = (db, f) => { const k = Object.keys(f); return run(db, `INSERT INTO tickets (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, ...k.map((x) => f[x])).lastInsertRowid; };

test('today = overdue, due today, waiting, in progress, in that order; others excluded', () => {
  const db = fresh();
  const today = '2026-11-11';
  const a = ins(db, { title: 'in progress', status: 'in_progress', updated_at: '2026-11-01 00:00:00' });
  const d = ins(db, { title: 'overdue backlog', status: 'backlog', due_date: '2026-11-01', updated_at: '2026-11-01 00:00:00' });
  const b = ins(db, { title: 'waiting', status: 'in_review', updated_at: '2026-11-01 00:00:00' });
  const c = ins(db, { title: 'due today backlog', status: 'backlog', due_date: today, updated_at: '2026-11-01 00:00:00' });
  const e = ins(db, { title: 'overdue waiting', status: 'in_review', due_date: '2026-11-02', updated_at: '2026-11-05 00:00:00' });
  const f = ins(db, { title: 'in progress future due', status: 'in_progress', due_date: '2026-12-01', updated_at: '2026-11-05 00:00:00' });
  ins(db, { title: 'done but overdue', status: 'done', due_date: '2026-11-01' });
  ins(db, { title: 'backlog no date', status: 'backlog' });
  ins(db, { title: 'future', status: 'backlog', due_date: '2026-12-01' });
  ins(db, { title: 'epic', status: 'in_progress', tags: '["epic"]' });
  const tasks = homeTasks(db, noRunner, today);
  assert.deepEqual(tasks.map((t) => t.id), [e, d, c, b, f, a]);
  assert.deepEqual(tasks.map((t) => t.due_state), ['overdue', 'overdue', 'today', 'none', 'none', 'none']);
  assert.equal(tasks[0].running_run_id, null);
});

test('within a rank, P1 first, then most recently updated', () => {
  const db = fresh();
  const old = ins(db, { title: 'old p2', status: 'in_progress', priority: 2, updated_at: '2026-11-01 00:00:00' });
  const p1 = ins(db, { title: 'p1', status: 'in_progress', priority: 1, updated_at: '2026-11-01 00:00:00' });
  const recent = ins(db, { title: 'recent p2', status: 'in_progress', priority: 2, updated_at: '2026-11-10 00:00:00' });
  assert.deepEqual(homeTasks(db, noRunner, '2026-11-11').map((t) => t.id), [p1, recent, old]);
});

test('tasks carry the last finished root run and the live run id', () => {
  const db = fresh();
  const id = ins(db, { title: 't', status: 'in_progress' });
  run(db, "INSERT INTO runs (ticket_id, status, cost_usd, ended_at, depth) VALUES (?, 'done', 0.41, '2026-11-11 09:00:00', 0)", id);
  run(db, "INSERT INTO runs (ticket_id, status, cost_usd, ended_at, depth) VALUES (?, 'done', 9, '2026-11-11 09:30:00', 1)", id); // a child: ignored
  run(db, "INSERT INTO runs (ticket_id, status, cost_usd, depth) VALUES (?, 'running', 5, 0)", id); // still running: ignored
  const [t] = homeTasks(db, { activeRunId: (tid) => (tid === id ? 77 : null), activeRoots: () => [] }, '2026-11-11');
  assert.deepEqual([t.last_run_at, t.last_run_cost, t.running_run_id], ['2026-11-11 09:00:00', 0.41, 77]);
});

test('counts and what moved in the last 24 hours', () => {
  const db = fresh();
  ins(db, { title: 'b', status: 'backlog' });
  ins(db, { title: 'w', status: 'in_review' });
  const d1 = ins(db, { title: 'done now', status: 'done' });
  ins(db, { title: 'done long ago', status: 'done', updated_at: '2026-01-01 00:00:00' });
  assert.deepEqual(homeCounts(db), { backlog: 1, in_progress: 0, in_review: 1, done_7d: 1, jira_inbox: 0, monday_inbox: 0 });
  run(db, "INSERT INTO ticket_events (ticket_id, kind, detail) VALUES (?, 'status', 'in_progress -> done')", d1);
  for (let i = 0; i < 12; i++) run(db, "INSERT INTO ticket_events (ticket_id, kind, detail) VALUES (?, 'run', ?)", d1, `run #${i} done ($0.07)`);
  run(db, "INSERT INTO ticket_events (ticket_id, kind, detail, created_at) VALUES (?, 'status', 'old', '2026-01-01 00:00:00')", d1);
  run(db, "INSERT INTO ticket_events (ticket_id, kind, detail) VALUES (?, 'note', 'notes do not count')", d1);
  const moved = homeMoved(db);
  assert.equal(moved.length, 10);
  assert.ok(moved.every((m) => m.detail !== 'old'));
  assert.equal(moved[0].detail, 'run #11 done ($0.07)');
  assert.equal(moved[0].title, 'done now');
  assert.ok(moved.every((m) => m.kind !== 'note'));
});

test('runs in progress come from the runner, with the ticket title, agent and elapsed seconds', () => {
  const db = fresh();
  run(db, "INSERT INTO agents (name, emoji) VALUES ('Engineer', '🛠')");
  const id = ins(db, { title: 'live', status: 'in_progress', agent_id: 1 });
  run(db, "INSERT INTO runs (ticket_id, agent_id, status, started_at) VALUES (?, 1, 'running', datetime('now', '-90 seconds'))", id);
  const runs = homeRuns(db, { activeRoots: () => [{ run_id: 1, ticket_id: id, agent_id: 1 }] });
  assert.equal(runs.length, 1);
  assert.deepEqual([runs[0].title, runs[0].agent_name, runs[0].agent_emoji], ['live', 'Engineer', '🛠']);
  assert.ok(runs[0].elapsed_s >= 89 && runs[0].elapsed_s < 120, String(runs[0].elapsed_s));
  assert.deepEqual(homeRuns(db, { activeRoots: () => [{ run_id: 999, ticket_id: id, agent_id: 1 }] }), []);
});

test('localDate is the local calendar day', () => {
  assert.equal(localDate(new Date(2026, 10, 3, 23, 59)), '2026-11-03');
});

test('what moved leaves out run starts and delegated runs, so one chain cannot fill the list', () => {
  const db = fresh();
  const id = ins(db, { title: 't', status: 'in_progress' });
  const root = run(db, "INSERT INTO runs (ticket_id, status, depth) VALUES (?, 'done', 0)", id).lastInsertRowid;
  const child = run(db, "INSERT INTO runs (ticket_id, status, depth, parent_run_id) VALUES (?, 'done', 1, ?)", id, root).lastInsertRowid;
  const ev = (kind, detail) => run(db, 'INSERT INTO ticket_events (ticket_id, kind, detail) VALUES (?, ?, ?)', id, kind, detail);
  ev('run', `run #${root} started with CEO (sonnet), resuming the session`);
  ev('run', `run #${child}: CEO delegated to Engineer (sonnet)`);
  ev('run', `run #${child} done ($0.02)`);
  ev('run', `run #${root} done ($0.07)`);
  ev('run', `run #${root} failed`);
  ev('status', 'backlog -> in_progress');
  ev('created', 'created');
  assert.deepEqual(homeMoved(db).map((m) => m.detail), ['created', 'backlog -> in_progress', `run #${root} failed`, `run #${root} done ($0.07)`]);
});

test('lane tickets stay off today\'s tasks and are counted on their own', () => {
  const db = fresh();
  const placed = ins(db, { title: 'placed', status: 'in_progress' });
  ins(db, { title: 'new from jira', status: 'in_progress', source: 'jira', source_ref: 'AC-1', jira_inbox: 1 });
  assert.deepEqual(homeTasks(db, noRunner, '2026-11-11').map((t) => t.id), [placed]);
  const c = homeCounts(db);
  assert.deepEqual([c.jira_inbox, c.in_progress], [1, 1]); // the lane ticket counts under jira_inbox only; in_progress is the placed one
});

test('a task carries how many watches are waiting on it', () => {
  const db = fresh();
  const a = ins(db, { title: 'parked', status: 'in_progress' });
  const b = ins(db, { title: 'plain', status: 'in_progress' });
  for (const state of ['waiting', 'waiting', 'passed']) run(db, "INSERT INTO watches (ticket_id, description, command, state, deadline_at) VALUES (?, ?, 'test -f x', ?, '2026-11-14 00:00:00')", a, `w-${state}-${Math.random()}`, state);
  const tasks = homeTasks(db, noRunner, '2026-11-13');
  assert.deepEqual(tasks.map((t) => [t.id, t.watching]).sort(), [[a, 2], [b, 0]].sort());
});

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

test('Archive all cannot fill the moved list: at most two archive rows show, real moves stay visible', () => {
  const db = fresh();
  const idle = { runsOnTicket: () => [] };
  const ids = [1, 2, 3, 4, 5].map((n) => ins(db, { title: `done ${n}`, status: 'done' }));
  run(db, "INSERT INTO ticket_events (ticket_id, kind, detail) VALUES (?, 'status', 'in_review -> done')", ids[0]);
  for (const id of ids) archiveTicket(db, idle, id);
  for (let i = 0; i < 12; i++) run(db, "INSERT INTO ticket_events (ticket_id, kind, detail) VALUES (?, 'archived', 'archived from Done')", ids[0]);
  const moved = homeMoved(db);
  assert.equal(moved.filter((m) => m.kind === 'archived').length, 2);
  assert.ok(moved.some((m) => m.kind === 'status' && m.detail === 'in_review -> done')); // a real move is not pushed out
});

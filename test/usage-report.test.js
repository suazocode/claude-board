// test/usage-report.test.js
import { test } from 'node:test';

process.env.TZ = 'Europe/London'; // the window test needs a zone east of UTC in July
import assert from 'node:assert/strict';
import { openDb, run } from '../src/db.js';
import { seedAgents } from '../src/seed.js';
import { usageReport } from '../src/usage/report.js';

const ins = (db, o) => run(db, 'INSERT INTO claude_calls (key, file, ts, day, model, project, session_id, input, cache_write_5m, cache_write_1h, cache_read, output, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  o.key, 'f', `${o.day}T10:00:00Z`, o.day, o.model, o.project || '/p', 's', o.input ?? 1, 0, o.cw ?? 0, o.cr ?? 0, o.output ?? 1, o.cost ?? null);

test('usageReport sums calls and runs inside the window, sorts by cost, lists unpriced models', () => {
  const db = openDb(':memory:'); seedAgents(db);
  const today = '2026-11-11';
  ins(db, { key: 'a', day: '2026-11-11', model: 'claude-opus-5-5', cost: 2, cw: 5, cr: 7 });
  ins(db, { key: 'b', day: '2026-11-10', model: 'claude-sonnet-5-5', cost: 1, project: '/q' });
  ins(db, { key: 'c', day: '2026-10-01', model: 'claude-opus-5-5', cost: 50 }); // outside 30d
  ins(db, { key: 'd', day: '2026-11-09', model: 'claude-mystery', cost: null, input: 11, output: 3 });
  run(db, "INSERT INTO tickets (title, jira_key) VALUES ('T1', 'AC-1')");
  const agent = db.prepare('SELECT id FROM agents LIMIT 1').get().id;
  run(db, "INSERT INTO runs (ticket_id, agent_id, model, status, cost_usd, started_at) VALUES (1, ?, 'sonnet', 'done', 0.5, '2026-11-11 09:00:00'), (1, ?, 'sonnet', 'failed', 0.1, '2026-11-10 09:00:00'), (1, ?, 'sonnet', 'done', 9, '2026-09-01 09:00:00')", agent, agent, agent);
  const r = usageReport(db, { days: 30, today });
  assert.equal(r.claude.totals.calls, 3);
  assert.equal(r.claude.totals.cost, 3);
  assert.equal(r.claude.totals.cache_write, 5); assert.equal(r.claude.totals.cache_read, 7);
  assert.equal(r.claude.totals.unpriced_tokens, 14);
  assert.deepEqual(r.claude.totals.unpriced_models, ['claude-mystery']);
  assert.deepEqual(r.claude.days.map((d) => d.day), ['2026-11-09', '2026-11-10', '2026-11-11']);
  assert.deepEqual(r.claude.models.map((m) => m.model), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-mystery']);
  assert.deepEqual(r.claude.projects.map((p) => p.project), ['/p', '/q']);
  assert.equal(r.runs.totals.runs, 2); assert.equal(r.runs.totals.cost, 0.6); assert.equal(r.runs.totals.failed, 1);
  assert.equal(r.runs.agents.length, 1); assert.equal(r.runs.agents[0].runs, 2);
  assert.deepEqual(r.runs.tickets.map((t) => t.title), ['T1']);
  assert.equal(r.runs.tickets[0].jira_key, 'AC-1');
  const everything = usageReport(db, { days: 'all', today });
  assert.equal(everything.claude.totals.calls, 4); assert.equal(everything.runs.totals.runs, 3);
});

test('the window is counted in local days: 7 days back from 2026-07-10 (BST) starts on 2026-07-04', () => {
  const db = openDb(':memory:');
  ins(db, { key: 'in', day: '2026-07-04', model: 'claude-opus-5-5', cost: 1 });
  ins(db, { key: 'out', day: '2026-07-03', model: 'claude-opus-5-5', cost: 1 });
  const r = usageReport(db, { days: 7, today: '2026-07-10' });
  assert.deepEqual(r.claude.days.map((d) => d.day), ['2026-07-04']);
});

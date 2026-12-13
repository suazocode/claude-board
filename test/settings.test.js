import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, SCHEMA_VERSION } from '../src/db.js';
import { getSetting, getSettings, setSetting, SETTING_DEFAULTS } from '../src/settings.js';
import { resolveModel } from '../src/agents.js';
import { testApp } from './helpers.js';

function fresh() { const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db); return db; }

test('settings fall back to defaults and persist', () => {
  const db = fresh();
  assert.equal(getSetting(db, 'default_model'), 'sonnet');
  assert.equal(getSetting(db, 'watcher_sync'), '0');
  assert.equal(getSetting(db, 'slack_poll_min'), '2');
  assert.equal(getSetting(db, 'jira_base_url'), 'https://accelins.atlassian.net');
  assert.equal(getSetting(db, 'slack_mention_days'), '7');
  assert.equal(getSetting(db, 'jira_email'), ''); assert.equal(getSetting(db, 'jira_poll_min'), '5');
  setSetting(db, 'default_model', 'opus');
  setSetting(db, 'claude_bin', '/tmp/claude');
  assert.equal(getSetting(db, 'default_model'), 'opus');
  const all = getSettings(db);
  assert.equal(all.claude_bin, '/tmp/claude');
  assert.deepEqual(Object.keys(all).sort(), Object.keys(SETTING_DEFAULTS).sort());
  assert.throws(() => setSetting(db, 'nope', '1'), /unknown setting/);
  run(db, "INSERT INTO settings (key, value) VALUES ('org_chart_seeded', '1')");
  assert.equal('org_chart_seeded' in getSettings(db), false); // only known keys come back
});

test('resolveModel falls back to the default_model setting', () => {
  const db = fresh();
  run(db, "INSERT INTO agents (name) VALUES ('Loner')");
  assert.equal(resolveModel(db, 1), 'sonnet');
  setSetting(db, 'default_model', 'haiku');
  assert.equal(resolveModel(db, 1), 'haiku');
});

test('schema has comments, runs, permission_mode and budget_usd', () => {
  const db = fresh();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
  assert.ok(idx.includes('runs_parent') && idx.includes('runs_root'));
  assert.ok(cols('comments').includes('run_id'));
  assert.ok(cols('runs').includes('parent_run_id'));
  assert.ok(cols('agents').includes('permission_mode'));
  assert.ok(cols('tickets').includes('budget_usd'));
  // a v2 database gains the new columns in place
  const v2 = new DatabaseSync(':memory:'); v2.exec('PRAGMA foreign_keys = ON;'); initDb(v2);
  v2.exec("ALTER TABLE agents DROP COLUMN permission_mode; ALTER TABLE tickets DROP COLUMN budget_usd; DROP TABLE comments; DROP TABLE runs; PRAGMA user_version = 2");
  initDb(v2);
  assert.equal(v2.prepare("SELECT name FROM sqlite_master WHERE name IN ('runs','comments')").all().length, 2);
  assert.ok(v2.prepare('PRAGMA table_info(agents)').all().some((c) => c.name === 'permission_mode'));
  assert.ok(v2.prepare('PRAGMA table_info(tickets)').all().some((c) => c.name === 'budget_usd'));
  assert.equal(v2.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  // a database written by newer code keeps its higher version
  v2.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  initDb(v2);
  assert.equal(v2.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION + 1);
  // comments cascade with the ticket; runs keep their row when the agent goes
  run(db, "INSERT INTO tickets (title) VALUES ('t')");
  run(db, "INSERT INTO agents (name) VALUES ('A')");
  run(db, "INSERT INTO runs (ticket_id, agent_id, session_id) VALUES (1, 1, 's')");
  run(db, "INSERT INTO comments (ticket_id, author, run_id, body) VALUES (1, 'claude', 1, 'hi')");
  run(db, 'DELETE FROM agents WHERE id = 1');
  assert.equal(get(db, 'SELECT agent_id FROM runs WHERE id = 1').agent_id, null);
  run(db, 'DELETE FROM tickets WHERE id = 1');
  assert.equal(get(db, 'SELECT count(*) n FROM comments').n, 0);
  assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0);
});

test('delegation settings have defaults', () => {
  const db = fresh();
  assert.deepEqual([getSetting(db, 'delegate_max_depth'), getSetting(db, 'delegate_max_children'), getSetting(db, 'delegate_chain_budget_usd')], ['3', '5', '']); // no chain cap unless Chris sets one
  assert.ok('delegate_max_depth' in SETTING_DEFAULTS);
});

test('slack_owner_id defaults to blank and the settings API ignores it in a PATCH', async () => {
  const db = fresh();
  assert.equal(getSetting(db, 'slack_owner_id'), '');
  const { api, db: appDb } = testApp();
  const s = await api('GET', '/api/settings', {}, {});
  assert.equal(s.slack_owner_id, '');
  // Written by the Slack inbox only: a changed value in the body is dropped, not refused, so an old client saving a
  // stale form cannot break.
  let saved = await api('PATCH', '/api/settings', {}, { slack_owner_id: 'U_SOMEONE' });
  assert.equal(saved.slack_owner_id, '');
  setSetting(appDb, 'slack_owner_id', 'U_ME');
  saved = await api('PATCH', '/api/settings', {}, { ...(await api('GET', '/api/settings', {}, {})), slack_poll_min: '5' });
  assert.deepEqual([saved.slack_owner_id, saved.slack_poll_min], ['U_ME', '5']);
  saved = await api('PATCH', '/api/settings', {}, { slack_owner_id: '', slack_poll_min: '6' });
  assert.deepEqual([saved.slack_owner_id, saved.slack_poll_min], ['U_ME', '6']);
  assert.equal(getSetting(appDb, 'slack_owner_id'), 'U_ME');
});

test('a stored slack_source of off is read as auto (Slack is always on); the other values are untouched', () => {
  const db = fresh();
  run(db, "INSERT INTO settings (key, value) VALUES ('slack_source', 'off')");
  assert.equal(getSetting(db, 'slack_source'), 'auto');
  assert.equal(getSettings(db).slack_source, 'auto');
  for (const v of ['auto', 'claude', 'token']) {
    setSetting(db, 'slack_source', v);
    assert.equal(getSetting(db, 'slack_source'), v);
    assert.equal(getSettings(db).slack_source, v);
  }
});

test('a stray settings row named __proto__ or toString does not break reading settings', () => {
  const db = fresh();
  for (const key of ['__proto__', 'toString', 'constructor']) run(db, 'INSERT INTO settings (key, value) VALUES (?, ?)', key, 'x');
  assert.doesNotThrow(() => getSettings(db));
  assert.equal(getSettings(db).slack_source, 'auto');
  assert.doesNotThrow(() => getSetting(db, '__proto__'));
  assert.equal(Object.getPrototypeOf(getSettings(db)), Object.prototype);
});

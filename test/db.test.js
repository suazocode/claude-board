import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, initDb, run, get, SCHEMA_VERSION } from '../src/db.js';

const columns = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);

test('schema v4: runs carry root_run_id, depth and task; existing root runs get root_run_id = id', () => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;');
  // a v3 shape: runs without the new columns
  db.exec(`CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT '');
    CREATE TABLE runs (id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL, parent_run_id INTEGER, status TEXT NOT NULL DEFAULT 'running');
    INSERT INTO tickets (title) VALUES ('t'); INSERT INTO runs (ticket_id) VALUES (1); INSERT INTO runs (ticket_id, parent_run_id) VALUES (1, 1);
    PRAGMA user_version = 3;`);
  initDb(db);
  for (const c of ['root_run_id', 'depth', 'task', 'budget_usd']) assert.ok(columns(db, 'runs').includes(c), c);
  assert.equal(get(db, 'SELECT root_run_id FROM runs WHERE id = 1').root_run_id, 1);
  assert.equal(get(db, 'SELECT root_run_id FROM runs WHERE id = 2').root_run_id, null); // children of old runs are left alone
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});

test('openDb backs up an older database once as board.db.pre-v<N>.bak before migrating', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-db-'));
  const file = path.join(tmp, 'board.db');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT ''); INSERT INTO tickets (title) VALUES ('keep me'); PRAGMA user_version = 3;");
  old.close();
  const db = openDb(file);
  const bak = `${file}.pre-v${SCHEMA_VERSION}.bak`;
  assert.ok(fs.existsSync(bak), 'backup written');
  assert.equal(get(new DatabaseSync(bak, { readOnly: true }), 'SELECT title FROM tickets').title, 'keep me');
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  db.close();
  const stat = fs.statSync(bak).mtimeMs;
  openDb(file).close(); // already current: no second backup, the file is untouched
  assert.equal(fs.statSync(bak).mtimeMs, stat);
  // a brand-new database file gets no backup
  const fresh = path.join(tmp, 'new.db');
  openDb(fresh).close();
  assert.equal(fs.existsSync(`${fresh}.pre-v${SCHEMA_VERSION}.bak`), false);
});

test('schema v5: tickets carry update fields, recap is copied once, slack_inbox exists', () => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT '', recap TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '2026-11-01 10:00:00');
    INSERT INTO tickets (title, recap) VALUES ('with recap', 'where it stands'); INSERT INTO tickets (title) VALUES ('without');
    PRAGMA user_version = 4;`);
  initDb(db);
  for (const c of ['update_text', 'next_steps', 'update_source', 'update_at', 'recap_structured']) assert.ok(columns(db, 'tickets').includes(c), c);
  assert.deepEqual({ ...get(db, 'SELECT update_text, update_source, update_at, recap_structured FROM tickets WHERE id = 1') }, { update_text: 'where it stands', update_source: 'you', update_at: '2026-11-01 10:00:00', recap_structured: 1 });
  assert.deepEqual({ ...get(db, 'SELECT update_text, update_source, update_at FROM tickets WHERE id = 2') }, { update_text: '', update_source: '', update_at: '' });
  assert.ok(columns(db, 'slack_inbox').includes('dismissed_at'));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  // a second open does not copy again
  run(db, "UPDATE tickets SET update_text = '' WHERE id = 1");
  initDb(db);
  assert.equal(get(db, 'SELECT update_text FROM tickets WHERE id = 1').update_text, '');
});

test('schema v6: tickets carry the jira sync columns', () => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT '');
    INSERT INTO tickets (title) VALUES ('t'); PRAGMA user_version = 5;`);
  initDb(db);
  for (const c of ['jira_inbox', 'jira_status', 'jira_status_category', 'jira_assignee', 'jira_type', 'jira_updated', 'jira_comment', 'jira_comment_by', 'jira_comment_at', 'jira_synced_at']) assert.ok(columns(db, 'tickets').includes(c), c);
  assert.deepEqual({ ...get(db, 'SELECT jira_inbox, jira_status FROM tickets WHERE id = 1') }, { jira_inbox: 0, jira_status: '' });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});

test('schema v6: jira_dismissed holds tombstoned keys', () => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;');
  db.exec("CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT ''); PRAGMA user_version = 5;");
  initDb(db);
  assert.deepEqual(columns(db, 'jira_dismissed'), ['key', 'dismissed_at']);
  run(db, "INSERT OR REPLACE INTO jira_dismissed (key, dismissed_at) VALUES ('AC-1', 'a')");
  run(db, "INSERT OR REPLACE INTO jira_dismissed (key, dismissed_at) VALUES ('AC-1', 'b')");
  assert.deepEqual({ ...get(db, 'SELECT * FROM jira_dismissed') }, { key: 'AC-1', dismissed_at: 'b' });
});

test('schema v7 adds usage_files and claude_calls', () => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;');
  initDb(db);
  for (const c of ['path', 'size', 'mtime_ms', 'offset', 'scanned_at']) assert.ok(columns(db, 'usage_files').includes(c), c);
  for (const c of ['key', 'file', 'ts', 'day', 'model', 'project', 'session_id', 'input', 'cache_write_5m', 'cache_write_1h', 'cache_read', 'output', 'cost']) assert.ok(columns(db, 'claude_calls').includes(c), c);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});

test('schema v8: waiting_on_chris tickets become in_review and agents get directs_only', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agents (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
    CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'backlog');
    INSERT INTO tickets (title, status) VALUES ('a', 'waiting_on_chris'), ('b', 'in_progress'), ('c', 'done');
    INSERT INTO agents (name) VALUES ('CEO'); PRAGMA user_version = 7;`);
  initDb(db);
  assert.deepEqual(db.prepare('SELECT status FROM tickets ORDER BY id').all().map((r) => r.status), ['in_review', 'in_progress', 'done']);
  assert.equal(db.prepare('SELECT directs_only FROM agents').get().directs_only, 0);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});

test('schema v10: an old v9 database gains links and link_dismissed', () => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT '');
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO tickets (title) VALUES ('keep me'); PRAGMA user_version = 9;`);
  initDb(db);
  for (const c of ['id', 'ticket_id', 'kind', 'ref', 'label', 'state', 'detail', 'source', 'checked_at', 'created_at']) assert.ok(columns(db, 'links').includes(c), c);
  for (const c of ['ticket_id', 'kind', 'ref']) assert.ok(columns(db, 'link_dismissed').includes(c), c);
  run(db, "INSERT INTO links (ticket_id, kind, ref) VALUES (1, 'pr', 'https://github.com/a/b/pull/1')");
  assert.throws(() => run(db, "INSERT INTO links (ticket_id, kind, ref) VALUES (1, 'pr', 'https://github.com/a/b/pull/1')"), /UNIQUE/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.ok(SCHEMA_VERSION >= 10);
});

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
  assert.ok(SCHEMA_VERSION >= 11);
  initDb(db); // a second open adds nothing and loses nothing
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tickets').get().n, 3);
  const fresh = new DatabaseSync(':memory:');
  initDb(fresh);
  assert.ok(columns(fresh, 'tickets').includes('archived_at')); // a brand-new database has it from the schema text
});

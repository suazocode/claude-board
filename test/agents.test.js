import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, openDb, run, get, all, SCHEMA_VERSION } from '../src/db.js';
import { agentTree, resolveModel, isDescendant, listAgents } from '../src/agents.js';
import { DEFAULT_MODEL } from '../src/models.js';

// The slice 1 schema, enough of it to prove the rename and column additions work on a real old database.
const V1_SCHEMA = `
CREATE TABLE personas (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, role TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT 'work',
  system_prompt TEXT NOT NULL DEFAULT '', skills TEXT NOT NULL DEFAULT '[]', default_repo TEXT NOT NULL DEFAULT '', emoji TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'backlog',
  source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT '',
  persona_id INTEGER REFERENCES personas(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
`;

function fresh() { const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db); return db; }
function agent(db, name, extra = {}) {
  const keys = ['name', ...Object.keys(extra)];
  const vals = [name, ...Object.values(extra)];
  return run(db, `INSERT INTO agents (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...vals).lastInsertRowid;
}

test('a v1 database is migrated in place: personas become agents, tickets keep their assignment', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(V1_SCHEMA);
  db.exec("INSERT INTO personas (name, emoji) VALUES ('Home Admin', '🏠')");
  db.exec("INSERT INTO tickets (title, persona_id) VALUES ('Book dentist', 1)");
  initDb(db);
  assert.equal(get(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'personas'"), undefined);
  const a = get(db, 'SELECT * FROM agents WHERE id = 1');
  assert.equal(a.name, 'Home Admin');
  assert.deepEqual([a.default_model, a.reports_to, a.allowed_tools, a.max_budget_usd], ['', null, '[]', null]);
  const t = get(db, 'SELECT * FROM tickets WHERE id = 1');
  assert.equal(t.agent_id, 1);
  assert.equal(t.model_override, '');
  // Running the migration again is a no-op.
  initDb(db);
  assert.equal(get(db, 'SELECT agent_id FROM tickets WHERE id = 1').agent_id, 1);
  // The renamed FK still cascades.
  run(db, 'DELETE FROM agents WHERE id = 1');
  assert.equal(get(db, 'SELECT agent_id FROM tickets WHERE id = 1').agent_id, null);
});

test('resolveModel walks up reports_to until a model is set, else the app default', () => {
  const db = fresh();
  const ceo = agent(db, 'CEO', { default_model: 'opus' });
  const eng = agent(db, 'Engineer', { reports_to: ceo });
  const intern = agent(db, 'Intern', { reports_to: eng, default_model: 'haiku' });
  const loner = agent(db, 'Loner');
  assert.equal(resolveModel(db, ceo), 'opus');
  assert.equal(resolveModel(db, eng), 'opus');
  assert.equal(resolveModel(db, intern), 'haiku');
  assert.equal(resolveModel(db, loner), DEFAULT_MODEL);
  assert.equal(resolveModel(db, null), DEFAULT_MODEL);
  assert.equal(resolveModel(db, String(eng)), 'opus');
  assert.equal(resolveModel(db, 999), DEFAULT_MODEL);
});

test('isDescendant guards against cycles', () => {
  const db = fresh();
  const ceo = agent(db, 'CEO');
  const eng = agent(db, 'Engineer', { reports_to: ceo });
  const intern = agent(db, 'Intern', { reports_to: eng });
  assert.equal(isDescendant(db, ceo, intern), true);   // intern is below ceo
  assert.equal(isDescendant(db, ceo, ceo), true);      // an agent counts as its own descendant for the guard
  assert.equal(isDescendant(db, intern, ceo), false);  // ceo is not below intern
  assert.equal(isDescendant(db, eng, 999), false);
  assert.equal(isDescendant(db, String(ceo), String(intern)), true);
});

test('agentTree nests by reports_to, sorts active first then by name, and carries resolved_model', () => {
  const db = fresh();
  const ceo = agent(db, 'CEO', { default_model: 'opus' });
  agent(db, 'Tester', { reports_to: ceo });
  agent(db, 'Architect', { reports_to: ceo, default_model: 'opus' });
  agent(db, 'Zed', { active: 0 });
  agent(db, 'Alone');
  run(db, "INSERT INTO tickets (title, agent_id) VALUES ('x', ?)", ceo);
  const tree = agentTree(db);
  assert.deepEqual(tree.map((n) => n.name), ['Alone', 'CEO', 'Zed']);
  const c = tree[1];
  assert.deepEqual(c.children.map((n) => n.name), ['Architect', 'Tester']);
  assert.equal(c.children[1].resolved_model, 'opus');
  assert.equal(c.children[1].default_model, '');
  assert.equal(c.open_tickets, 1);
  assert.equal(tree[2].active, false);
  assert.equal(listAgents(db).length, 4); // inactive hidden by default
  assert.equal(listAgents(db, { all: true }).length, 5);
  // Agents caught in a corrupt reports_to cycle must still show up.
  const a = agent(db, 'CycleA');
  const b = agent(db, 'CycleB');
  run(db, 'UPDATE agents SET reports_to = ? WHERE id = ?', b, a);
  run(db, 'UPDATE agents SET reports_to = ? WHERE id = ?', a, b);
  const names = [];
  const walk = (list) => list.forEach((n) => { names.push(n.name); walk(n.children); });
  walk(agentTree(db));
  assert.ok(names.includes('CycleA') && names.includes('CycleB'));
});

test('openDb backs up a v1 file database once and records the current user_version', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-bak-'));
  const file = path.join(dir, 'x.db');
  const old = new DatabaseSync(file);
  old.exec(V1_SCHEMA);
  old.exec("INSERT INTO personas (name) VALUES ('Home Admin')");
  old.close();
  const db = openDb(file);
  const bak = `${file}.pre-v${SCHEMA_VERSION}.bak`;
  assert.ok(fs.existsSync(bak));
  const b = new DatabaseSync(bak, { readOnly: true });
  assert.ok(b.prepare("SELECT name FROM sqlite_master WHERE name = 'personas'").get());
  b.close();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  const mtime = fs.statSync(bak).mtimeMs;
  db.close();
  openDb(file).close();
  assert.equal(fs.statSync(bak).mtimeMs, mtime);
  openDb(path.join(dir, 'fresh.db')).close();
  assert.equal(fs.existsSync(path.join(dir, `fresh.db.pre-v${SCHEMA_VERSION}.bak`)), false);
});

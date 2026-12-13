# Slice 2: Agent Templates and Org Chart Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace personas with agent templates that carry a default model and a reporting line, and add an org-chart page where agents can be arranged by drag and drop. No Claude runs or delegation yet (slices 3 and 4).

**Architecture:** The `personas` table is renamed to `agents` in place (SQLite `ALTER TABLE … RENAME`), `tickets.persona_id` becomes `tickets.agent_id`, and new columns are added by a small idempotent migration that runs before the schema on every open. A pure `src/agents.js` module owns the tree, model inheritance and cycle check; `src/api.js` exposes `/api/agents` (list, tree, CRUD with `reports_to` validation) and `/api/models`. The React Agents page renders the tree with CSS connectors and native drag-and-drop; the ticket drawer gains an "Agent" select and a per-ticket model override.

**Tech Stack:** unchanged from slice 1 — Node 26 `node:sqlite` (SQLite 3.54), `node:test`, React 19, Vite 8, Tailwind 4, Vitest 5, Electron 45.

**Spec:** `docs/superpowers/specs/2026-11-10-claude-board-desktop-design.md` (sections "Org chart" and "Data model changes"). This plan covers build-order item 2 only.

---

## File structure

Created:

| Path | Responsibility |
|---|---|
| `src/models.js` | The model aliases the `claude` CLI accepts, the app default, display labels. |
| `src/agents.js` | Pure agent logic: list with open-ticket counts, `resolveModel` (inherit up the chain), `isDescendant` (cycle guard), `agentTree`. |
| `test/agents.test.js` | Migration from a v1 database, tree shape, model resolution, cycle guard. |
| `web/src/lib/models.js` | Same aliases and labels for the UI (server validates; this is display only). |
| `web/src/pages/Agents.jsx` | Org-chart page: toolbar, roots, top-level drop zone, opens the drawer by hash. |
| `web/src/pages/agents/TreeNode.jsx` | Recursive node: card, connectors, children. |
| `web/src/pages/agents/AgentCard.jsx` | One agent card: drag source and drop target. |
| `web/src/pages/agents/AgentDrawer.jsx` | Create/edit an agent (replaces `PersonaDrawer.jsx`). |
| `web/src/pages/Agents.test.jsx` | Tree renders, drop re-parents, drawer saves the model. |

Modified: `src/db.js` (schema, migration, `parseRow`), `src/api.js`, `src/seed.js` (rename + org seed), `src/dispatch.js`, `src/importers/markdown.js`, `server.js`, `test/helpers.js`, `test/api.test.js`, `test/markdown.test.js`, `web/src/App.jsx`, `web/src/pages/Board.jsx`, `web/src/pages/Board.test.jsx`, `web/src/pages/board/Card.jsx`, `web/src/pages/board/TicketDrawer.jsx`, `web/src/pages/board/TicketDrawer.test.jsx`, `web/src/components/CommandPalette.jsx`, `web/src/components/CommandPalette.test.jsx`, `README.md`.

Deleted: `web/src/pages/Personas.jsx`, `web/src/pages/Personas.test.jsx`, `web/src/pages/personas/PersonaDrawer.jsx`.

Conventions: plain JS/JSX, compact style, commit after every task, same `Co-Authored-By` trailer as slice 1. Work on a branch `feat/slice2-agents-org-chart` off `main`.

Naming: the database column for the persona text stays `system_prompt`; the UI labels it "Persona". Everything else says "agent".

---

### Task 1: Schema, migration and the pure agents module

**Files:**
- Create: `src/models.js`, `src/agents.js`, `test/agents.test.js`
- Modify: `src/db.js`

- [ ] **Step 1: Write the failing tests `test/agents.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, all } from '../src/db.js';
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
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --no-warnings --test test/agents.test.js`
Expected: FAIL with `Cannot find module '.../src/agents.js'` (or `initDb` is not exported).

- [ ] **Step 3: Create `src/models.js`**

```js
// Model aliases the `claude` CLI accepts for --model. On an agent, '' means "inherit from the agent it reports to";
// an agent with no reporting line and no model falls back to DEFAULT_MODEL.
export const MODELS = ['opus', 'sonnet', 'haiku'];
export const DEFAULT_MODEL = 'sonnet';
export const MODEL_LABEL = { opus: 'Opus (most capable)', sonnet: 'Sonnet (balanced)', haiku: 'Haiku (fast, cheap)' };
```

- [ ] **Step 4: Update `src/db.js`**

Replace the `personas` table in `SCHEMA` with `agents`, change the two ticket columns, and add `migrate` + `initDb`. The file becomes:

```js
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const STATUSES = ['backlog', 'in_progress', 'waiting_on_chris', 'done'];
export const AREAS = ['work', 'home'];

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT 'work',          -- work | home | both
  system_prompt TEXT NOT NULL DEFAULT '',     -- the agent's persona
  skills TEXT NOT NULL DEFAULT '[]',          -- JSON array of skill names
  default_repo TEXT NOT NULL DEFAULT '',
  emoji TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',      -- manual | seed | paperclip
  source_ref TEXT NOT NULL DEFAULT '',        -- e.g. paperclip agent id
  active INTEGER NOT NULL DEFAULT 1,
  default_model TEXT NOT NULL DEFAULT '',     -- '' = inherit from reports_to; else an alias from src/models.js
  reports_to INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  allowed_tools TEXT NOT NULL DEFAULT '[]',   -- JSON array of claude tool patterns, e.g. "Bash(git *)"; [] = the CLI default
  max_budget_usd REAL,                        -- NULL = no cap
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT 'work',          -- work | home
  status TEXT NOT NULL DEFAULT 'backlog',     -- backlog | in_progress | waiting_on_chris | done
  priority INTEGER NOT NULL DEFAULT 2,        -- 1 high, 2 normal, 3 low
  source TEXT NOT NULL DEFAULT 'manual',      -- manual | slack-watcher | markdown
  source_ref TEXT NOT NULL DEFAULT '',        -- watcher: thread ts; markdown: file#line
  slack_thread_ts TEXT NOT NULL DEFAULT '',
  slack_link TEXT NOT NULL DEFAULT '',
  repo TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL DEFAULT '',
  worktree INTEGER NOT NULL DEFAULT 0,
  worker_session_id TEXT NOT NULL DEFAULT '',
  worker_session_name TEXT NOT NULL DEFAULT '',
  watcher_status TEXT NOT NULL DEFAULT '',    -- raw status from state.json
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  model_override TEXT NOT NULL DEFAULT '',    -- '' = use the agent's resolved model
  jira_key TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',            -- JSON array
  recap TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL DEFAULT '',
  status_locked INTEGER NOT NULL DEFAULT 0,   -- 1 = a sync may not move this ticket's status
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS tickets_source_ref ON tickets(source, source_ref) WHERE source_ref <> '';

CREATE TABLE IF NOT EXISTS ticket_events (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                         -- created | status | assigned | recap | dispatch | sync | note
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ticket_events_ticket ON ticket_events(ticket_id);

CREATE TABLE IF NOT EXISTS skills (
  name TEXT PRIMARY KEY,
  description TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'scan'         -- scan | manual
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const hasTable = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
const columns = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);

// Brings a slice 1 database up to this schema. Every step is guarded, so it is safe to run on every open.
// SQLite rewrites the foreign key in tickets when personas is renamed (legacy_alter_table is off by default).
export function migrate(db) {
  if (hasTable(db, 'personas') && !hasTable(db, 'agents')) db.exec('ALTER TABLE personas RENAME TO agents');
  if (hasTable(db, 'tickets') && columns(db, 'tickets').includes('persona_id')) db.exec('ALTER TABLE tickets RENAME COLUMN persona_id TO agent_id');
  if (hasTable(db, 'agents')) {
    const c = columns(db, 'agents');
    if (!c.includes('default_model')) db.exec("ALTER TABLE agents ADD COLUMN default_model TEXT NOT NULL DEFAULT ''");
    if (!c.includes('reports_to')) db.exec('ALTER TABLE agents ADD COLUMN reports_to INTEGER REFERENCES agents(id) ON DELETE SET NULL');
    if (!c.includes('allowed_tools')) db.exec("ALTER TABLE agents ADD COLUMN allowed_tools TEXT NOT NULL DEFAULT '[]'");
    if (!c.includes('max_budget_usd')) db.exec('ALTER TABLE agents ADD COLUMN max_budget_usd REAL');
  }
  if (hasTable(db, 'tickets') && !columns(db, 'tickets').includes('model_override')) db.exec("ALTER TABLE tickets ADD COLUMN model_override TEXT NOT NULL DEFAULT ''");
}

export function initDb(db) {
  migrate(db);
  db.exec(SCHEMA);
}

export function openDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  initDb(db);
  return db;
}

// Small helpers so the rest of the code reads plainly.
export function all(db, sql, ...params) { return db.prepare(sql).all(...params); }
export function get(db, sql, ...params) { return db.prepare(sql).get(...params); }
export function run(db, sql, ...params) { return db.prepare(sql).run(...params); }

export function addEvent(db, ticketId, kind, detail = '') {
  run(db, 'INSERT INTO ticket_events (ticket_id, kind, detail) VALUES (?, ?, ?)', ticketId, kind, detail);
}

export function touch(db, table, id) {
  run(db, `UPDATE ${table} SET updated_at = datetime('now') WHERE id = ?`, id);
}

export function parseRow(row) {
  if (!row) return row;
  const out = { ...row };
  for (const k of ['skills', 'tags', 'allowed_tools']) if (typeof out[k] === 'string') { try { out[k] = JSON.parse(out[k]); } catch { out[k] = []; } }
  for (const k of ['worktree', 'status_locked', 'active']) if (k in out) out[k] = !!out[k];
  return out;
}
```

- [ ] **Step 5: Create `src/agents.js`**

```js
import { all, get, parseRow } from './db.js';
import { DEFAULT_MODEL } from './models.js';

export function listAgents(db, { all: includeInactive = false } = {}) {
  return all(db, `SELECT a.*, (SELECT COUNT(*) FROM tickets t WHERE t.agent_id = a.id AND t.status <> 'done') AS open_tickets
    FROM agents a ${includeInactive ? '' : 'WHERE a.active = 1'} ORDER BY a.active DESC, a.name`).map(parseRow);
}

// Walks up reports_to until an agent names a model. The visited set makes a corrupt cycle finite.
export function resolveModel(db, agentId) {
  const seen = new Set();
  let id = agentId;
  while (id != null && !seen.has(id)) {
    seen.add(id);
    const a = get(db, 'SELECT default_model, reports_to FROM agents WHERE id = ?', id);
    if (!a) break;
    if (a.default_model) return a.default_model;
    id = a.reports_to;
  }
  return DEFAULT_MODEL;
}

// True when candidateId is ancestorId itself or sits anywhere below it. Used to refuse reports_to cycles.
export function isDescendant(db, ancestorId, candidateId) {
  const seen = new Set();
  let id = candidateId;
  while (id != null && !seen.has(id)) {
    if (id === ancestorId) return true;
    seen.add(id);
    id = get(db, 'SELECT reports_to FROM agents WHERE id = ?', id)?.reports_to ?? null;
  }
  return false;
}

export function agentTree(db) {
  const nodes = new Map(listAgents(db, { all: true }).map((a) => [a.id, { ...a, resolved_model: resolveModel(db, a.id), children: [] }]));
  const roots = [];
  for (const n of nodes.values()) {
    const parent = n.reports_to != null ? nodes.get(n.reports_to) : null;
    if (parent) parent.children.push(n); else roots.push(n);
  }
  const sortTree = (list) => { list.sort((x, y) => Number(y.active) - Number(x.active) || x.name.localeCompare(y.name)); list.forEach((n) => sortTree(n.children)); };
  sortTree(roots);
  return roots;
}
```

- [ ] **Step 6: Run the new tests to verify they pass**

Run: `node --no-warnings --test test/agents.test.js`
Expected: 4 tests PASS. (The rest of the suite still fails until Task 2 renames the API; do not run `npm test` yet.)

- [ ] **Step 7: Commit**

```bash
git add src/models.js src/agents.js src/db.js test/agents.test.js
git commit -m "feat(db): agents table with default model and reporting line, migrated from personas

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 2: Rename personas to agents across the server and expose the agents API

**Files:**
- Modify: `src/api.js`, `src/seed.js`, `src/dispatch.js`, `src/importers/markdown.js`, `server.js`, `test/helpers.js`, `test/api.test.js`, `test/markdown.test.js`

- [ ] **Step 1: Update the tests first**

`test/helpers.js`: change the import and call:

```js
import { seedAgents } from '../src/seed.js';
// …
  seedAgents(db);
```

`test/markdown.test.js`: in the second test change the join to agents:

```js
  const t = get(db, "SELECT t.*, a.name AS agent FROM tickets t LEFT JOIN agents a ON a.id = t.agent_id WHERE t.source_ref = 'daily.md#9'");
  assert.equal(t.agent, 'Shelfline Builder');
```

`test/api.test.js` becomes:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { testApp } from './helpers.js';

test('ticket lifecycle through the API', async () => {
  const { api } = testApp();
  const agents = await api('GET', '/api/agents', {}, {});
  const home = agents.find((p) => p.name === 'Home Admin');
  const t = await api('POST', '/api/tickets', {}, { title: 'Try it', area: 'home', agent_id: home.id, tags: 'a, b' });
  assert.deepEqual(t.tags, ['a', 'b']);
  assert.equal(t.agent.name, 'Home Admin');
  assert.equal(t.resolved_model, 'sonnet');
  const board = await api('GET', '/api/board', { area: 'home' }, {});
  assert.equal(board.columns.backlog.length, 1);
  assert.equal(board.columns.backlog[0].agent_name, 'Home Admin');
  assert.equal((await api('GET', '/api/board', { area: 'work' }, {})).columns.backlog.length, 0);
  assert.equal((await api('GET', '/api/board', { agent_id: home.id }, {})).columns.backlog.length, 1);
  const moved = await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'in_progress', recap: 'started', model_override: 'opus' });
  assert.equal(moved.resolved_model, 'opus');
  assert.equal(moved.events.map((e) => e.kind).sort().join(','), 'created,recap,status');
  await assert.rejects(api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'nope' }), /status must be/);
  await assert.rejects(api('PATCH', `/api/tickets/${t.id}`, {}, { model_override: 'gpt' }), /model must be/);
  await assert.rejects(api('GET', '/api/tickets/999', {}, {}), /not found/);
});

test('dispatch is a stub that writes a brief and says so', async () => {
  const { api, cfg } = testApp();
  const agents = await api('GET', '/api/agents', {}, {});
  const ae = agents.find((p) => p.name === 'Analytics Engineer');
  const t = await api('POST', '/api/tickets', {}, { title: 'Fix the mart', area: 'work', agent_id: ae.id, jira_key: 'AC-1' });
  const r = await api('POST', `/api/tickets/${t.id}/dispatch`, {}, {});
  assert.equal(r.dispatched, false);
  assert.ok(fs.existsSync(r.brief_file));
  assert.match(r.brief, /You are Analytics Engineer/);
  assert.match(r.brief, /data-domain-policy/);
  assert.match(r.brief, /Never post to Slack/);
  const after = await api('GET', `/api/tickets/${t.id}`, {}, {});
  assert.equal(after.status, 'in_progress');
  assert.equal(after.events[0].kind, 'status');
  assert.match(after.events[1].detail, /STUB/);
});

test('agent CRUD and skills list', async () => {
  const { api } = testApp();
  const p = await api('POST', '/api/agents', {}, { name: 'Gardener', role: 'plants', area: 'home', skills: ['x'], default_model: 'haiku', allowed_tools: 'Read, Bash(git *)', max_budget_usd: '2.5' });
  assert.deepEqual([p.skills, p.default_model, p.allowed_tools, p.max_budget_usd], [['x'], 'haiku', ['Read', 'Bash(git *)'], 2.5]);
  await assert.rejects(api('POST', '/api/agents', {}, { name: 'Gardener' }), /exists/);
  await assert.rejects(api('POST', '/api/agents', {}, { name: 'Bad', default_model: 'gpt' }), /model must be/);
  const u = await api('PATCH', `/api/agents/${p.id}`, {}, { skills: 'a,b', active: false, max_budget_usd: '' });
  assert.deepEqual([u.skills, u.active, u.max_budget_usd], [['a', 'b'], false, null]);
  assert.equal((await api('GET', '/api/agents', {}, {})).find((x) => x.id === p.id), undefined);
  assert.equal((await api('GET', '/api/agents', { all: '1' }, {})).find((x) => x.id === p.id).name, 'Gardener');
  const models = await api('GET', '/api/models', {}, {});
  assert.deepEqual(models.models, ['opus', 'sonnet', 'haiku']);
});

test('agent tree, reports_to validation and model inheritance', async () => {
  const { api } = testApp();
  const ceo = await api('POST', '/api/agents', {}, { name: 'CEO', default_model: 'opus' });
  const eng = await api('POST', '/api/agents', {}, { name: 'Engineer', reports_to: ceo.id });
  const intern = await api('POST', '/api/agents', {}, { name: 'Intern', reports_to: eng.id });
  await assert.rejects(api('PATCH', `/api/agents/${ceo.id}`, {}, { reports_to: intern.id }), /cannot report to itself or to one of its own reports/);
  await assert.rejects(api('PATCH', `/api/agents/${ceo.id}`, {}, { reports_to: ceo.id }), /cannot report to itself/);
  await assert.rejects(api('PATCH', `/api/agents/${ceo.id}`, {}, { reports_to: 999 }), /reports_to agent not found/);
  const tree = await api('GET', '/api/agents/tree', {}, {});
  const c = tree.find((n) => n.name === 'CEO');
  assert.equal(c.children[0].name, 'Engineer');
  assert.equal(c.children[0].children[0].name, 'Intern');
  assert.equal(c.children[0].children[0].resolved_model, 'opus');
  const t = await api('POST', '/api/tickets', {}, { title: 'x', agent_id: intern.id });
  assert.equal(t.resolved_model, 'opus');
  const moved = await api('PATCH', `/api/agents/${intern.id}`, {}, { reports_to: null });
  assert.equal(moved.reports_to, null);
  assert.equal((await api('GET', `/api/tickets/${t.id}`, {}, {})).resolved_model, 'sonnet');
  await api('DELETE', `/api/agents/${ceo.id}`, {}, {});
  assert.equal((await api('GET', `/api/agents/${eng.id}`, {}, {})).reports_to, null);
});
```

- [ ] **Step 2: Run the suite to verify it fails**

Run: `npm test`
Expected: FAIL (`seedAgents` not exported, routes missing).

- [ ] **Step 3: Rename in `src/seed.js`**

Rename `SEED_PERSONAS` → `SEED_AGENTS`, `seedPersonas` → `seedAgents`, `importPaperclipPersonas` → `importPaperclipAgents`, and every `personas` table reference to `agents`; in `SEED_HOME_TICKETS` rename the key `persona` → `agent` and the insert column `persona_id` → `agent_id`. The three functions become:

```js
export function seedAgents(db) {
  let n = 0;
  for (const p of SEED_AGENTS) {
    if (get(db, 'SELECT id FROM agents WHERE name = ?', p.name)) continue;
    run(db, 'INSERT INTO agents (name, role, area, system_prompt, skills, default_repo, emoji, source) VALUES (?,?,?,?,?,?,?,?)',
      p.name, p.role, p.area, p.system_prompt, JSON.stringify(p.skills), p.default_repo, p.emoji, 'seed');
    n++;
  }
  return n;
}

export function importPaperclipAgents(db, paperclipRoot) {
  let n = 0;
  for (const a of listPaperclipAgents(paperclipRoot)) {
    if (get(db, 'SELECT id FROM agents WHERE source_ref = ?', a.agentId)) continue;
    let name = `${a.name} (Paperclip)`;
    if (get(db, 'SELECT id FROM agents WHERE name = ?', name)) name = `${a.name} (Paperclip ${a.agentId.slice(0, 8)})`;
    run(db, 'INSERT INTO agents (name, role, area, system_prompt, skills, default_repo, emoji, source, source_ref, active) VALUES (?,?,?,?,?,?,?,?,?,?)',
      name, a.role, 'work', a.system_prompt, '[]', '', '📎', 'paperclip', a.agentId, 0);
    n++;
  }
  return n;
}

export function seedHomeTickets(db) {
  let n = 0;
  for (const t of SEED_HOME_TICKETS) {
    if (get(db, "SELECT id FROM tickets WHERE source = 'seed' AND title = ?", t.title)) continue;
    const agent = t.agent ? get(db, 'SELECT id FROM agents WHERE name = ?', t.agent) : null;
    const r = run(db, 'INSERT INTO tickets (title, body, area, status, priority, source, tags, agent_id) VALUES (?,?,?,?,?,?,?,?)',
      t.title, t.body, t.area, t.status || 'backlog', t.priority, 'seed', JSON.stringify(t.tags), agent?.id ?? null);
    addEvent(db, r.lastInsertRowid, 'created', 'seed example');
    n++;
  }
  return n;
}

export function seedAll(db, cfg) {
  return {
    agents: seedAgents(db),
    paperclip_agents: importPaperclipAgents(db, cfg.paperclipRoot),
    skills: refreshSkills(db, cfg.claudeHome),
    watcher: syncWatcher(db, cfg.watcherState),
    home_tickets: seedHomeTickets(db),
  };
}
```

- [ ] **Step 4: Rename in `src/dispatch.js`**

`buildBrief(db, ticket, agent, cfg)`: rename the `persona` parameter and its uses to `agent`. In `StubDispatcher.dispatch`:

```js
    const agent = ticket.agent_id ? get(db, 'SELECT * FROM agents WHERE id = ?', ticket.agent_id) : null;
    if (agent) agent.skills = JSON.parse(agent.skills || '[]');
    const brief = buildBrief(db, ticket, agent, this.cfg);
```

- [ ] **Step 5: Rename in `src/importers/markdown.js`**

In `importMarkdown`, the lookup and insert become:

```js
    let agentId = null;
    if (it.persona) {
      const a = get(db, "SELECT id FROM agents WHERE lower(replace(name, ' ', '-')) = lower(?) OR lower(name) = lower(?)", it.persona, it.persona);
      agentId = a?.id ?? null;
    }
    // …
    const r = run(db, `INSERT INTO tickets (title, body, area, status, priority, source, source_ref, jira_key, tags, due_date, agent_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      it.title, it.body, it.area, it.status, it.priority, it.source, it.source_ref, it.jira_key, JSON.stringify(it.tags), it.due_date, agentId);
```

(The `@name` marker and the parsed field stay called `persona`; that is the note syntax.)

- [ ] **Step 6: `server.js` first-run check**

```js
const firstRun = !db.prepare('SELECT 1 FROM agents LIMIT 1').get();
```

- [ ] **Step 7: Rewrite the agent parts of `src/api.js`**

Change the imports and constants at the top:

```js
import { all, get, run, addEvent, parseRow, STATUSES, AREAS } from './db.js';
import { syncWatcher, watcherSummary } from './sources/watcher.js';
import { refreshSkills } from './sources/skills.js';
import { importMarkdown, importMarkdownFile, parseMarkdown } from './importers/markdown.js';
import { importPaperclipAgents } from './seed.js';
import { buildBrief } from './dispatch.js';
import { listAgents, agentTree, resolveModel, isDescendant } from './agents.js';
import { MODELS, DEFAULT_MODEL } from './models.js';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

const TICKET_FIELDS = ['title', 'body', 'area', 'status', 'priority', 'repo', 'cwd', 'jira_key', 'tags', 'recap', 'due_date', 'agent_id', 'model_override', 'status_locked', 'worker_session_id', 'worker_session_name', 'slack_thread_ts', 'slack_link'];
const AGENT_FIELDS = ['name', 'role', 'area', 'system_prompt', 'skills', 'default_repo', 'emoji', 'active', 'default_model', 'reports_to', 'allowed_tools', 'max_budget_usd'];
const MODEL_CHOICES = ['', ...MODELS];

function ticketWithAgent(db, id) {
  const t = parseRow(get(db, 'SELECT * FROM tickets WHERE id = ?', id));
  if (!t) throw new HttpError(404, 'ticket not found');
  t.agent = t.agent_id ? parseRow(get(db, 'SELECT id, name, emoji, role FROM agents WHERE id = ?', t.agent_id)) : null;
  t.resolved_model = t.model_override || resolveModel(db, t.agent_id);
  t.events = all(db, 'SELECT * FROM ticket_events WHERE ticket_id = ? ORDER BY id DESC', id);
  return t;
}

const toList = (v) => (Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim()).filter(Boolean));

function validateTicket(body, partial = false) {
  const out = {};
  for (const f of TICKET_FIELDS) if (f in body) out[f] = body[f];
  if (!partial && !(out.title || '').trim()) throw new HttpError(400, 'title is required');
  if ('status' in out && !STATUSES.includes(out.status)) throw new HttpError(400, `status must be one of ${STATUSES.join(', ')}`);
  if ('area' in out && !AREAS.includes(out.area)) throw new HttpError(400, `area must be one of ${AREAS.join(', ')}`);
  if ('priority' in out) { out.priority = Number(out.priority); if (![1, 2, 3].includes(out.priority)) throw new HttpError(400, 'priority must be 1, 2 or 3'); }
  if ('tags' in out) out.tags = JSON.stringify(toList(out.tags));
  if ('agent_id' in out) out.agent_id = out.agent_id ? Number(out.agent_id) : null;
  if ('model_override' in out) { out.model_override = out.model_override || ''; if (!MODEL_CHOICES.includes(out.model_override)) throw new HttpError(400, `model must be blank or one of ${MODELS.join(', ')}`); }
  if ('status_locked' in out) out.status_locked = out.status_locked ? 1 : 0;
  return out;
}

function validateAgent(body, partial = false) {
  const out = {};
  for (const f of AGENT_FIELDS) if (f in body) out[f] = body[f];
  if (!partial && !(out.name || '').trim()) throw new HttpError(400, 'name is required');
  if ('area' in out && !['work', 'home', 'both'].includes(out.area)) throw new HttpError(400, 'area must be work, home or both');
  if ('skills' in out) out.skills = JSON.stringify(toList(out.skills));
  if ('allowed_tools' in out) out.allowed_tools = JSON.stringify(toList(out.allowed_tools));
  if ('active' in out) out.active = out.active ? 1 : 0;
  if ('default_model' in out) { out.default_model = out.default_model || ''; if (!MODEL_CHOICES.includes(out.default_model)) throw new HttpError(400, `model must be blank or one of ${MODELS.join(', ')}`); }
  if ('reports_to' in out) out.reports_to = out.reports_to === '' || out.reports_to == null ? null : Number(out.reports_to);
  if ('max_budget_usd' in out) {
    out.max_budget_usd = out.max_budget_usd === '' || out.max_budget_usd == null ? null : Number(out.max_budget_usd);
    if (out.max_budget_usd !== null && !(out.max_budget_usd >= 0)) throw new HttpError(400, 'max_budget_usd must be a number of dollars or blank');
  }
  return out;
}

// Refuses a reporting line that would loop. id is null when creating.
function checkReportsTo(db, id, reportsTo) {
  if (reportsTo == null) return;
  if (!get(db, 'SELECT id FROM agents WHERE id = ?', reportsTo)) throw new HttpError(400, 'reports_to agent not found');
  if (id != null && isDescendant(db, id, reportsTo)) throw new HttpError(400, 'an agent cannot report to itself or to one of its own reports');
}

function update(db, table, id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  run(db, `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...keys.map((k) => fields[k]), id);
}
```

Inside `makeApi`, replace the board query's join and filter, the ticket routes' use of `ticketWithPersona`/`persona_id`, and the whole personas block:

```js
  on('GET', '/api/board', ({ query }) => {
    const where = [], params = [];
    if (query.area && query.area !== 'all') { where.push('t.area = ?'); params.push(query.area); }
    if (query.agent_id) { where.push('t.agent_id = ?'); params.push(Number(query.agent_id)); }
    if (query.q) { where.push('(t.title LIKE ? OR t.body LIKE ? OR t.jira_key LIKE ?)'); params.push(`%${query.q}%`, `%${query.q}%`, `%${query.q}%`); }
    if (!query.show_done_older) { where.push("(t.status <> 'done' OR t.updated_at >= datetime('now', '-14 days'))"); }
    const sql = `SELECT t.*, a.name AS agent_name, a.emoji AS agent_emoji FROM tickets t LEFT JOIN agents a ON a.id = t.agent_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.priority ASC, t.updated_at DESC`;
    const rows = all(db, sql, ...params).map(parseRow);
    const columns = Object.fromEntries(STATUSES.map((s) => [s, []]));
    for (const r of rows) columns[r.status].push(r);
    return { columns, statuses: STATUSES, watcher: watcherSummary(db) };
  });
```

In the ticket routes: every `ticketWithPersona(db, …)` → `ticketWithAgent(db, …)`; in PATCH replace the persona-assignment event with:

```js
    if ('agent_id' in f && f.agent_id !== before.agent_id) {
      const a = f.agent_id ? get(db, 'SELECT name FROM agents WHERE id = ?', f.agent_id) : null;
      addEvent(db, id, 'assigned', a ? `assigned to ${a.name}` : 'unassigned');
    }
```

In the brief route:

```js
  on('GET', '/api/tickets/:id/brief', ({ params }) => {
    const t = ticketWithAgent(db, Number(params.id));
    const agent = t.agent_id ? parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', t.agent_id)) : null;
    return { brief: buildBrief(db, t, agent, cfg) };
  });
```

Replace the five `/api/personas` routes with (order matters: `tree` before `:id`):

```js
  on('GET', '/api/models', () => ({ models: MODELS, default: DEFAULT_MODEL }));
  on('GET', '/api/agents', ({ query }) => listAgents(db, { all: !!query.all }));
  on('GET', '/api/agents/tree', () => agentTree(db));
  on('GET', '/api/agents/:id', ({ params }) => { const a = parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', Number(params.id))); if (!a) throw new HttpError(404, 'agent not found'); return a; });
  on('POST', '/api/agents', ({ body }) => {
    const f = validateAgent(body);
    if (get(db, 'SELECT id FROM agents WHERE name = ?', f.name)) throw new HttpError(409, 'an agent with that name exists');
    checkReportsTo(db, null, f.reports_to);
    const keys = Object.keys(f);
    const r = run(db, `INSERT INTO agents (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => f[k]));
    return parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', r.lastInsertRowid));
  });
  on('PATCH', '/api/agents/:id', ({ params, body }) => {
    const id = Number(params.id);
    if (!get(db, 'SELECT id FROM agents WHERE id = ?', id)) throw new HttpError(404, 'agent not found');
    const f = validateAgent(body, true);
    if ('reports_to' in f) checkReportsTo(db, id, f.reports_to);
    update(db, 'agents', id, f);
    return parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', id));
  });
  on('DELETE', '/api/agents/:id', ({ params }) => { run(db, 'DELETE FROM agents WHERE id = ?', Number(params.id)); return { ok: true }; });
```

And the paperclip sync: `on('POST', '/api/sync/paperclip', () => ({ imported: importPaperclipAgents(db, cfg.paperclipRoot) }));`

Also `GET /api/health` is unchanged. Check nothing else in the file still says `persona` (`grep -n persona src/api.js` should print nothing).

- [ ] **Step 8: Run the suite to verify it passes**

Run: `npm test`
Expected: node 21/21 (17 before + 4 agents tests; the api test count is unchanged at 4), web 19/19 (the web tests still stub `/api/personas` and pass because they never hit the server; Task 4 updates them).

- [ ] **Step 9: Commit**

```bash
git add src server.js test
git commit -m "feat(api): agents endpoints with tree, reports_to validation and model inheritance

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 3: Seed the starter org chart

**Files:**
- Modify: `src/seed.js`, `server.js`, `test/api.test.js`

- [ ] **Step 1: Write the failing test** (append to `test/api.test.js`)

```js
import { seedOrgChart } from '../src/seed.js';

test('seedOrgChart creates the CEO tree once', async () => {
  const { api, db } = testApp();
  assert.equal(seedOrgChart(db), 5);
  assert.equal(seedOrgChart(db), 0);
  const tree = await api('GET', '/api/agents/tree', {}, {});
  const ceo = tree.find((n) => n.name === 'CEO');
  assert.deepEqual(ceo.children.map((n) => n.name), ['Architect', 'Engineer', 'Reviewer', 'Tester']);
  assert.deepEqual(ceo.children.map((n) => n.resolved_model), ['opus', 'sonnet', 'opus', 'sonnet']);
  assert.equal(ceo.default_model, 'opus');
});
```

(Put the import with the other imports at the top of the file.)

- [ ] **Step 2: Run it to verify it fails** — `node --no-warnings --test test/api.test.js` → FAIL: `seedOrgChart` is not exported.

- [ ] **Step 3: Add the seed to `src/seed.js`**

Add after `SEED_HOME_TICKETS`:

```js
// The starter org chart. Chris edits these in the app; names are the identity, so re-seeding never duplicates.
const SEED_ORG = [
  { name: 'CEO', emoji: '🎩', default_model: 'opus', reports_to: null,
    role: 'Takes a ticket, decides the approach, delegates to the team and reports back',
    system_prompt: 'You are the CEO of a small software team. Read the ticket, decide what needs doing, and delegate: design to the Architect, implementation to the Engineer, verification to the Tester, review to the Reviewer. Keep your own work to coordination and the final summary. End with UPDATE: and NEXT STEPS: sections.' },
  { name: 'Architect', emoji: '📐', default_model: 'opus', reports_to: 'CEO',
    role: 'Designs the change: files, interfaces, data model, risks',
    skills: ['superpowers:brainstorming', 'superpowers:writing-plans'],
    system_prompt: 'You are the Architect. Turn the ticket into a short design: which files change, interfaces, data model, risks and the test approach. Do not implement. Hand a plan back that the Engineer can follow without asking questions.' },
  { name: 'Engineer', emoji: '🛠️', default_model: 'sonnet', reports_to: 'CEO',
    role: 'Implements the agreed design with tests',
    skills: ['superpowers:test-driven-development', 'superpowers:using-git-worktrees'],
    system_prompt: 'You are the Engineer. Implement the agreed design test-first in a git worktree, keep commits small with the Jira key, and report evidence (test output, row counts) not claims.' },
  { name: 'Tester', emoji: '🧪', default_model: 'sonnet', reports_to: 'CEO',
    role: 'Runs and writes tests, checks evidence, reports failures plainly',
    skills: ['superpowers:verification-before-completion'],
    system_prompt: 'You are the Tester. Run the test suite and any manual checks the ticket needs, add missing tests, and report what passed and what failed with the exact output. Never say done without proof.' },
  { name: 'Reviewer', emoji: '🔍', default_model: 'opus', reports_to: 'CEO',
    role: 'Reviews the diff for correctness, scope and style before it is handed back',
    skills: ['superpowers:requesting-code-review', 'engineering:code-review'],
    system_prompt: 'You are the Reviewer. Read the diff against the ticket and the design. Flag correctness bugs, scope creep and missing tests with file:line references. Give a clear verdict: ready, ready with fixes, or not ready.' },
];

export function seedOrgChart(db) {
  let n = 0;
  for (const a of SEED_ORG) {
    if (get(db, 'SELECT id FROM agents WHERE name = ?', a.name)) continue;
    const parent = a.reports_to ? get(db, 'SELECT id FROM agents WHERE name = ?', a.reports_to) : null;
    run(db, 'INSERT INTO agents (name, role, area, system_prompt, skills, default_repo, emoji, source, default_model, reports_to) VALUES (?,?,?,?,?,?,?,?,?,?)',
      a.name, a.role, 'both', a.system_prompt, JSON.stringify(a.skills || []), '', a.emoji, 'seed', a.default_model, parent?.id ?? null);
    n++;
  }
  return n;
}
```

And add `org_chart: seedOrgChart(db),` to `seedAll` after `agents:`.

- [ ] **Step 4: Run the org seed on every start in `server.js`**

Existing databases must get the tree too, so after the first-run/sync block add:

```js
const org = seedOrgChart(db);
if (org) console.log(`org chart: seeded ${org} agent(s)`);
```

and import it: `import { seedAll, seedOrgChart } from './src/seed.js';`

- [ ] **Step 5: Run the tests** — `npm test` → node 22/22, web 19/19.

- [ ] **Step 6: Commit**

```bash
git add src/seed.js server.js test/api.test.js
git commit -m "feat(seed): starter org chart (CEO, Architect, Engineer, Tester, Reviewer)

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 4: Web: board and ticket drawer use agents and the model override

**Files:**
- Create: `web/src/lib/models.js`
- Modify: `web/src/pages/Board.jsx`, `web/src/pages/Board.test.jsx`, `web/src/pages/board/Card.jsx`, `web/src/pages/board/TicketDrawer.jsx`, `web/src/pages/board/TicketDrawer.test.jsx`

- [ ] **Step 1: Update the tests first**

`web/src/pages/Board.test.jsx`: in `BOARD`, change `persona_name: 'Home Admin', persona_emoji: '🏠'` to `agent_name: 'Home Admin', agent_emoji: '🏠'`; in `stub`, change `'/api/personas'` to `'/api/agents'`; change the comment to "The agent filter <select> also contains…".

`web/src/pages/board/TicketDrawer.test.jsx`: in `TICKET`, change `persona_id: null` to `agent_id: null, model_override: '', resolved_model: 'sonnet'`; change every `personas={[]}` to `agents={[]}`; add this test:

```jsx
test('choosing a model sends model_override and the inherit option names the resolved model', async () => {
  const calls = stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  const model = await screen.findByLabelText('Model');
  expect(screen.getByText('Agent default (sonnet)')).toBeTruthy();
  fireEvent.change(model, { target: { value: 'opus' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7' && i.method === 'PATCH' && JSON.stringify(JSON.parse(i.body)) === JSON.stringify({ model_override: 'opus' }))).toBe(true));
});
```

- [ ] **Step 2: Run the web tests to verify they fail** — `npm run web:test` → the Board render test fails (no card text "🏠 Home Admin"), the new drawer test fails (no label "Model").

- [ ] **Step 3: Create `web/src/lib/models.js`**

```js
// Mirrors src/models.js for display. The server validates; keep the two lists the same.
export const MODELS = ['opus', 'sonnet', 'haiku'];
export const MODEL_LABEL = { opus: 'Opus (most capable)', sonnet: 'Sonnet (balanced)', haiku: 'Haiku (fast, cheap)' };
```

- [ ] **Step 4: `web/src/pages/board/Card.jsx`**

Change the `who` line and its span:

```jsx
  const who = t.agent_name ? `${t.agent_emoji || ''} ${t.agent_name}`.trim() : 'unassigned';
  // …
        <span className={t.agent_name ? '' : 'italic'}>{who}</span>
```

- [ ] **Step 5: `web/src/pages/Board.jsx`**

Rename state and wiring: `persona`→`agent`, `setPersona`→`setAgent`, `personas`→`agents`, `setPersonas`→`setAgents`; the query param `persona_id`→`agent_id`; the fetch `/api/personas`→`/api/agents`; the select's first option text `Any agent`; the drawer prop `personas={personas}`→`agents={agents}`; the `load` deps `[area, q, agent]`. (Every occurrence; `grep -n persona web/src/pages/Board.jsx` must print nothing afterwards.)

- [ ] **Step 6: `web/src/pages/board/TicketDrawer.jsx`**

- Import the models: `import { MODELS, MODEL_LABEL } from '../../lib/models.js';`
- Props: `TicketDrawer({ id, defaultArea, agents, onClose })`.
- `EMPTY`: replace `persona_id: null` with `agent_id: null, model_override: '', resolved_model: 'sonnet'`.
- `toForm`: replace the `persona_id` entry with `agent_id: t.agent_id == null ? '' : String(t.agent_id), model_override: t.model_override || ''`.
- `coerce`: replace the `persona_id` clause with `...('agent_id' in f ? { agent_id: f.agent_id || null } : {})`.
- Replace the Persona field with an Agent field and a Model field side by side:

```jsx
      <div className="grid grid-cols-2 gap-3">
        <Field id="f-agent" label="Agent">
          <select id="f-agent" className="input" value={form.agent_id} onChange={set('agent_id')}>
            <option value="">unassigned</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{`${a.emoji || ''} ${a.name}`.trim()} ({a.area})</option>)}
          </select>
        </Field>
        <Field id="f-model" label="Model">
          <select id="f-model" className="input" value={form.model_override} onChange={set('model_override')}>
            <option value="">Agent default ({t.resolved_model})</option>
            {MODELS.map((m) => <option key={m} value={m}>{MODEL_LABEL[m]}</option>)}
          </select>
        </Field>
      </div>
```

- [ ] **Step 7: Run the tests** — `npm run web:test` → 20/20. `npm test` all green. `npm run web:build` clean.

- [ ] **Step 8: Commit**

```bash
git add web/src
git commit -m "feat(web): tickets are assigned to agents and can override the model

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 5: Web: Agents page with the org chart, drag to re-parent, and the agent drawer

**Files:**
- Create: `web/src/pages/Agents.jsx`, `web/src/pages/agents/TreeNode.jsx`, `web/src/pages/agents/AgentCard.jsx`, `web/src/pages/agents/AgentDrawer.jsx`, `web/src/pages/Agents.test.jsx`
- Delete: `web/src/pages/Personas.jsx`, `web/src/pages/Personas.test.jsx`, `web/src/pages/personas/PersonaDrawer.jsx`
- Modify: `web/src/App.jsx`, `web/src/components/CommandPalette.jsx`, `web/src/components/CommandPalette.test.jsx`

- [ ] **Step 1: Write the failing test `web/src/pages/Agents.test.jsx`**

```jsx
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import Agents from './Agents.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const base = { role: '', area: 'both', emoji: '', default_repo: '', skills: [], system_prompt: '', active: true, source: 'seed', allowed_tools: [], max_budget_usd: null, open_tickets: 0 };
const ENG = { ...base, id: 2, name: 'Engineer', role: 'Builds it', default_model: '', reports_to: 1, resolved_model: 'opus', skills: ['a', 'b'], children: [] };
const ARCH = { ...base, id: 3, name: 'Architect', default_model: 'opus', reports_to: 1, resolved_model: 'opus', children: [] };
const CEO = { ...base, id: 1, name: 'CEO', emoji: '🎩', default_model: 'opus', reports_to: null, resolved_model: 'opus', open_tickets: 2, children: [ARCH, ENG] };
const LONER = { ...base, id: 4, name: 'Loner', default_model: '', reports_to: null, resolved_model: 'sonnet', active: false, children: [] };
const FLAT = [CEO, ENG, ARCH, LONER].map(({ children, ...a }) => a);

afterEach(() => { vi.unstubAllGlobals(); window.location.hash = ''; });

function stub() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    const u = String(url);
    if (u === '/api/agents/tree') return ok([CEO, LONER]);
    if (u === '/api/agents?all=1') return ok(FLAT);
    if (u === '/api/agents/2') return ok(FLAT[1]);
    if (u === '/api/skills') return ok([{ name: 'a', description: '' }, { name: 'b', description: '' }, { name: 'c', description: '' }]);
    if (init.method === 'PATCH') return ok({ ...FLAT[1], ...JSON.parse(init.body) });
    return ok({});
  }));
  return calls;
}

test('renders the tree with models, skill counts and inherited markers', async () => {
  stub();
  render(<ToastProvider><Agents arg="" /></ToastProvider>);
  const ceo = (await screen.findByText('CEO')).closest('[data-agent]');
  expect(within(ceo).getByText('opus')).toBeTruthy();
  expect(screen.getByText(/2 open/)).toBeTruthy(); // rendered as "· 2 open"
  const eng = screen.getByText('Engineer').closest('[data-agent]');
  expect(within(eng).getByText('opus (inherited)')).toBeTruthy();
  expect(within(eng).getByText('2 skills')).toBeTruthy();
  expect(screen.getByText('Loner').closest('[data-agent]').className).toMatch(/opacity-50/);
});

test('dropping an agent card onto another PATCHes reports_to; dropping on Top level clears it', async () => {
  const calls = stub();
  render(<ToastProvider><Agents arg="" /></ToastProvider>);
  await screen.findByText('CEO');
  const arch = screen.getByText('Architect').closest('[data-agent]');
  const dt = { getData: () => '2', setData: () => {} };
  fireEvent.dragOver(arch, { dataTransfer: dt });
  fireEvent.drop(arch, { dataTransfer: dt });
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/agents/2' && i.method === 'PATCH' && JSON.parse(i.body).reports_to === 3)).toBe(true));
  const top = screen.getByText(/Top level/).closest('[data-dropzone]');
  fireEvent.dragOver(top, { dataTransfer: dt });
  fireEvent.drop(top, { dataTransfer: dt });
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/agents/2' && i.method === 'PATCH' && JSON.parse(i.body).reports_to === null)).toBe(true));
});

test('dropping an agent onto its own report is refused client-side', async () => {
  const calls = stub();
  render(<ToastProvider><Agents arg="" /></ToastProvider>);
  await screen.findByText('CEO');
  const eng = screen.getByText('Engineer').closest('[data-agent]');
  const dt = { getData: () => '1', setData: () => {} }; // CEO onto Engineer
  fireEvent.dragOver(eng, { dataTransfer: dt });
  fireEvent.drop(eng, { dataTransfer: dt });
  expect(await screen.findByRole('status')).toBeTruthy();
  expect(calls.some(([, i]) => i.method === 'PATCH')).toBe(false);
});

test('the drawer edits the default model and reporting line', async () => {
  const calls = stub();
  render(<ToastProvider><Agents arg="2" /></ToastProvider>);
  const model = await screen.findByLabelText('Default model');
  expect(model.value).toBe('');
  fireEvent.change(model, { target: { value: 'haiku' } });
  const reports = screen.getByLabelText('Reports to');
  expect(within(reports).queryByText(/Engineer/)).toBeNull(); // not itself
  fireEvent.change(reports, { target: { value: '3' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/agents/2' && i.method === 'PATCH' && JSON.parse(i.body).default_model === 'haiku' && JSON.parse(i.body).reports_to === '3')).toBe(true));
});
```

- [ ] **Step 2: Run it to verify it fails** — `npm run web:test` → FAIL with `Failed to resolve import "./Agents.jsx"`.

- [ ] **Step 3: Create `web/src/pages/agents/AgentCard.jsx`**

```jsx
import { useState } from 'react';
import { Pill } from '../board/Card.jsx';

export const AGENT_MIME = 'application/x-claude-board-agent';

// One box on the org chart. Drag it onto another card to change who it reports to.
export default function AgentCard({ agent: a, onOpen, onDrop }) {
  const [over, setOver] = useState(false);
  const inherited = !a.default_model;
  return (
    <div data-agent={a.id} draggable role="button" tabIndex={0}
      onDragStart={(e) => e.dataTransfer.setData(AGENT_MIME, String(a.id))}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const id = Number(e.dataTransfer.getData(AGENT_MIME)); if (id) onDrop(id, a.id); }}
      onClick={() => onOpen(a.id)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(a.id); } }}
      className={`w-56 cursor-pointer rounded-xl border bg-panel p-3 text-left shadow-sm transition hover:-translate-y-px hover:shadow-md ${over ? 'border-accent ring-2 ring-accent/20' : 'border-line'} ${a.active ? '' : 'opacity-50'}`}>
      <div className="flex items-center gap-2 text-sm font-semibold"><span>{a.emoji}</span><span className="truncate">{a.name}</span></div>
      <div className="mt-0.5 truncate text-xs text-muted" title={a.role}>{a.role || <i>no role</i>}</div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
        <Pill tone={inherited ? 'default' : 'work'} title={inherited ? 'Inherited from the agent it reports to' : 'Set on this agent'}>{inherited ? `${a.resolved_model} (inherited)` : a.resolved_model}</Pill>
        <span>{a.skills.length} skill{a.skills.length === 1 ? '' : 's'}</span>
        {a.open_tickets > 0 && <span>· {a.open_tickets} open</span>}
        {a.source === 'paperclip' && <Pill tone="src">paperclip</Pill>}
      </div>
    </div>
  );
}
```

- [ ] **Step 4: Create `web/src/pages/agents/TreeNode.jsx`**

```jsx
import AgentCard from './AgentCard.jsx';

// A node and, below it, its reports joined by thin connector lines (pure CSS, no library).
export default function TreeNode({ node, onOpen, onDrop }) {
  return (
    <div className="flex flex-col items-center">
      <AgentCard agent={node} onOpen={onOpen} onDrop={onDrop} />
      {node.children.length > 0 && (
        <>
          <div className="h-6 w-px bg-line" />
          <div className="flex items-start gap-4 border-t border-line pt-6">
            {node.children.map((c) => (
              <div key={c.id} className="relative before:absolute before:-top-6 before:left-1/2 before:h-6 before:w-px before:bg-line">
                <TreeNode node={c} onOpen={onOpen} onDrop={onDrop} />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
```

- [ ] **Step 5: Create `web/src/pages/agents/AgentDrawer.jsx`**

```jsx
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import { MODELS, MODEL_LABEL } from '../../lib/models.js';
import Drawer from '../../components/Drawer.jsx';
import Field from '../../components/Field.jsx';
import { Pill } from '../board/Card.jsx';

const EMPTY = { id: null, name: '', role: '', area: 'both', emoji: '', default_repo: '', skills: [], system_prompt: '', active: true, source: 'manual', default_model: '', reports_to: null, allowed_tools: [], max_budget_usd: null };

// ids of `id` and everything below it, from the flat agents list; these cannot be chosen as "reports to".
function selfAndReports(agents, id) {
  const out = new Set(id == null ? [] : [id]);
  let grew = true;
  while (grew) { grew = false; for (const a of agents) if (a.reports_to != null && out.has(a.reports_to) && !out.has(a.id)) { out.add(a.id); grew = true; } }
  return out;
}

export default function AgentDrawer({ id, agents, skills, onClose, onSaved }) {
  const toast = useToast();
  const [a, setA] = useState(null);
  const [form, setForm] = useState(null);
  const [ticked, setTicked] = useState(new Set());
  const [extra, setExtra] = useState('');
  const [filter, setFilter] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const timerRef = useRef(null);
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const load = useCallback(async () => {
    const data = id ? await api('GET', `/api/agents/${id}`) : EMPTY;
    const known = new Set(skills.map((s) => s.name));
    setA(data);
    setForm({ name: data.name, role: data.role, area: data.area, emoji: data.emoji, default_repo: data.default_repo, system_prompt: data.system_prompt, active: !!data.active,
      default_model: data.default_model || '', reports_to: data.reports_to == null ? '' : String(data.reports_to), allowed_tools: (data.allowed_tools || []).join(', '), max_budget_usd: data.max_budget_usd == null ? '' : String(data.max_budget_usd) });
    setTicked(new Set(data.skills.filter((s) => known.has(s))));
    setExtra(data.skills.filter((s) => !known.has(s)).join(', '));
  }, [id, skills]);
  useEffect(() => { load().catch((e) => toast(e.message)); }, [load, toast]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const toggle = (name) => setTicked((s) => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });

  const save = async () => {
    if (busy) return;
    setBusy(true);
    const body = { ...form, skills: [...new Set([...ticked, ...extra.split(',').map((s) => s.trim()).filter(Boolean)])] };
    try {
      const saved = id ? await api('PATCH', `/api/agents/${id}`, body) : await api('POST', '/api/agents', body);
      toast(`Saved ${saved.name}`); onSaved();
    } catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const del = async () => {
    if (busy) return;
    if (!confirmDelete) { setConfirmDelete(true); clearTimeout(timerRef.current); timerRef.current = setTimeout(() => setConfirmDelete(false), 4000); return; }
    setBusy(true);
    try { await api('DELETE', `/api/agents/${id}`); toast(`Deleted ${a.name}; its tickets are unassigned and its reports move to the top level`); onSaved(); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };

  const title = id ? (a ? a.name : `Agent #${id}`) : 'New agent';
  if (!a || !form) return <Drawer title={title} onClose={onClose}><p className="text-sm text-muted">Loading…</p></Drawer>;
  const excluded = selfAndReports(agents, id);
  const bosses = agents.filter((x) => !excluded.has(x.id));
  const visible = skills.filter((s) => s.name.toLowerCase().includes(filter.toLowerCase()));
  const footer = (
    <>
      <button type="button" className="btn-primary" onClick={save} disabled={busy}>Save</button>
      {id && <button type="button" className="btn-danger" onClick={del} disabled={busy}>{confirmDelete ? 'Confirm delete' : 'Delete'}</button>}
    </>
  );
  return (
    <Drawer title={title} onClose={onClose} footer={footer}>
      <Pill tone="src">{a.source}</Pill>
      <div className="grid grid-cols-[1fr_80px] gap-3">
        <Field id="a-name" label="Name"><input id="a-name" className="input" value={form.name} onChange={set('name')} /></Field>
        <Field id="a-emoji" label="Emoji"><input id="a-emoji" className="input" value={form.emoji} onChange={set('emoji')} /></Field>
      </div>
      <Field id="a-role" label="Role (one line)"><input id="a-role" className="input" value={form.role} onChange={set('role')} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field id="a-reports" label="Reports to">
          <select id="a-reports" className="input" value={form.reports_to} onChange={set('reports_to')}>
            <option value="">Nobody (top level)</option>
            {bosses.map((b) => <option key={b.id} value={b.id}>{`${b.emoji || ''} ${b.name}`.trim()}</option>)}
          </select>
        </Field>
        <Field id="a-model" label="Default model">
          <select id="a-model" className="input" value={form.default_model} onChange={set('default_model')}>
            <option value="">Inherit from the agent it reports to</option>
            {MODELS.map((m) => <option key={m} value={m}>{MODEL_LABEL[m]}</option>)}
          </select>
        </Field>
        <Field id="a-area" label="Area">
          <select id="a-area" className="input" value={form.area} onChange={set('area')}>{['work', 'home', 'both'].map((x) => <option key={x} value={x}>{x}</option>)}</select>
        </Field>
        <Field id="a-repo" label="Default repo"><input id="a-repo" className="input" value={form.default_repo} onChange={set('default_repo')} /></Field>
        <Field id="a-tools" label="Allowed tools (comma separated, blank = CLI default)"><input id="a-tools" className="input font-mono text-xs" value={form.allowed_tools} onChange={set('allowed_tools')} placeholder="Read, Edit, Bash(git *)" /></Field>
        <Field id="a-budget" label="Budget per run (USD, blank = no cap)"><input id="a-budget" type="number" min="0" step="0.5" className="input" value={form.max_budget_usd} onChange={set('max_budget_usd')} /></Field>
      </div>
      <div className="label">Allowed skills <span className="text-muted/70">(scanned from ~/.claude; type extra ones below)</span></div>
      <input className="input mb-2" placeholder="Filter skills" aria-label="Filter skills" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="max-h-56 overflow-auto rounded-lg border border-line p-2">
        {visible.map((s) => (
          <label key={s.name} className="flex items-center gap-2 py-0.5 text-sm" title={s.description}>
            <input type="checkbox" checked={ticked.has(s.name)} onChange={() => toggle(s.name)} aria-label={s.name} />
            <span className="font-mono text-xs">{s.name}</span>
          </label>
        ))}
        {!visible.length && <div className="text-sm text-muted">no skills match</div>}
      </div>
      <input className="input mt-2" placeholder="Extra skills, comma separated" aria-label="Extra skills" value={extra} onChange={(e) => setExtra(e.target.value)} />
      <Field id="a-prompt" label="Persona (system prompt)"><textarea id="a-prompt" className="input min-h-44 font-mono text-xs" value={form.system_prompt} onChange={set('system_prompt')} /></Field>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.active} onChange={set('active')} /> Active</label>
    </Drawer>
  );
}
```

- [ ] **Step 6: Create `web/src/pages/Agents.jsx`**

```jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { navigate } from '../lib/router.js';
import { useToast } from '../lib/toast.jsx';
import TreeNode from './agents/TreeNode.jsx';
import AgentDrawer from './agents/AgentDrawer.jsx';
import { AGENT_MIME } from './agents/AgentCard.jsx';

// Walks the nested tree to find a node and the set of ids at or below it.
function subtreeIds(roots, id) {
  const out = new Set();
  const visit = (n, inside) => { const hit = inside || n.id === id; if (hit) out.add(n.id); n.children.forEach((c) => visit(c, hit)); };
  roots.forEach((r) => visit(r, false));
  return out;
}

export default function Agents({ arg }) {
  const toast = useToast();
  const [tree, setTree] = useState([]);
  const [agents, setAgents] = useState([]);
  const [skills, setSkills] = useState([]);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [overTop, setOverTop] = useState(false);

  const load = useCallback(async () => {
    try {
      const [t, a, s] = await Promise.all([api('GET', '/api/agents/tree'), api('GET', '/api/agents?all=1'), api('GET', '/api/skills')]);
      setTree(t); setAgents(a); setSkills(s); setLoaded(true); setError('');
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const reparent = async (id, reportsTo) => {
    if (reportsTo != null && subtreeIds(tree, id).has(reportsTo)) { toast('An agent cannot report to itself or to one of its own reports'); return; }
    const current = agents.find((a) => a.id === id);
    if (current && (current.reports_to ?? null) === reportsTo) return;
    try { await api('PATCH', `/api/agents/${id}`, { reports_to: reportsTo }); toast(reportsTo == null ? 'Moved to the top level' : 'Reporting line updated'); load(); }
    catch (e) { toast(e.message); }
  };
  const rescan = async () => { try { const r = await api('POST', '/api/skills/refresh'); toast(`${r.count} skills found`); load(); } catch (e) { toast(e.message); } };
  const open = (id) => navigate(`#agents/${id}`);
  const close = useCallback(() => navigate('#agents'), []);
  const saved = useCallback(() => { navigate('#agents'); load(); }, [load]);
  const active = agents.filter((a) => a.active).length;
  const drawerId = arg === 'new' ? null : Number(arg);

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">{active} active, {agents.length - active} inactive. Drag a card onto another to change who it reports to.</span>
        <span className="flex-1" />
        <button type="button" className="btn" onClick={rescan}>Rescan skills ({skills.length})</button>
        <button type="button" className="btn-primary" onClick={() => navigate('#agents/new')}>New agent</button>
      </div>
      {error && <p className="text-p1">{error}</p>}
      <div data-dropzone="top"
        onDragOver={(e) => { e.preventDefault(); setOverTop(true); }} onDragLeave={() => setOverTop(false)}
        onDrop={(e) => { e.preventDefault(); setOverTop(false); const id = Number(e.dataTransfer.getData(AGENT_MIME)); if (id) reparent(id, null); }}
        className={`rounded-lg border border-dashed px-3 py-2 text-center text-xs transition ${overTop ? 'border-accent bg-accent/5 text-accent' : 'border-line text-muted'}`}>
        Top level — drop a card here to remove its reporting line
      </div>
      <div className="flex-1 overflow-auto pb-6">
        <div className="flex items-start gap-8">
          {tree.map((root) => <TreeNode key={root.id} node={root} onOpen={open} onDrop={reparent} />)}
          {loaded && !tree.length && <p className="text-sm text-muted">No agents yet.</p>}
        </div>
      </div>
      {loaded && (arg === 'new' || (Number.isInteger(drawerId) && drawerId > 0)) && <AgentDrawer key={arg} id={drawerId} agents={agents} skills={skills} onClose={close} onSaved={saved} />}
    </div>
  );
}
```

- [ ] **Step 7: Wire the page and remove the old one**

`web/src/App.jsx`: replace the Personas import with `import Agents from './pages/Agents.jsx';`, the `PAGES` entry with `agents: Agents,`, and `NAV` with `[['board', 'Board'], ['agents', 'Agents'], ['import', 'Import']]`.

`web/src/components/CommandPalette.jsx`: change the action to `{ id: 'agents', label: 'Go to Agents', hint: 'action', run: () => navigate('#agents') }`. In `CommandPalette.test.jsx` change `'Go to Personas'` to `'Go to Agents'` and `window.location.hash = '#personas'` to `'#agents'`.

Delete the old files:

```bash
git rm web/src/pages/Personas.jsx web/src/pages/Personas.test.jsx web/src/pages/personas/PersonaDrawer.jsx
```

- [ ] **Step 8: Run the tests** — `npm run web:test` → 7 files, 22 tests (19 − 2 Personas + 1 drawer model test from Task 4 + 4 Agents). `npm test` all green. `npm run web:build` clean. `grep -rn -i persona web/src` prints nothing.

- [ ] **Step 9: Commit**

```bash
git add -A web/src
git commit -m "feat(web): agents page with org chart, drag to re-parent, agent drawer

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 6: Browser and Electron check, README

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Browser check** (controller, with the `claude-board-3211` preview; the implementer only builds)

`npm run web:build`, then on the preview: `#agents` shows the CEO tree with four reports under it and the eight legacy agents as separate roots; model pills read `opus` on the CEO and `opus (inherited)` on Engineer; drag Engineer onto Architect → toast "Reporting line updated" and the tree re-renders with Engineer under Architect; drag it back to the Top level zone → "Moved to the top level"; drag CEO onto Engineer → the refusal toast and no change; open Engineer → the drawer shows "Reports to" without Engineer in the list, "Default model" on inherit; set Haiku, Save → the pill reads `haiku`. On `#board` open a ticket → the "Agent" and "Model" selects; pick Opus → Save → reopen shows Opus. Cmd+K "Go to Agents" works.

- [ ] **Step 2: Electron check** — `npm run electron` against the real database: the console prints `org chart: seeded 5 agent(s)` on the first launch after the merge and nothing on the second; the Agents page shows the tree. Quit.

- [ ] **Step 3: README**

In "What it does", replace the Personas paragraph with:

```markdown
**Agents** (`#agents`): an org chart. Each agent is a template: name, role, area, emoji, default
repo, persona (system prompt), allowed skills, allowed tools, a per-run budget, a default model
(Opus / Sonnet / Haiku, or inherit from the agent it reports to) and a reporting line. Drag a card
onto another to change who it reports to; drop it on "Top level" to clear the line. Reporting
lines cannot loop. A starter tree (CEO → Architect, Engineer, Tester, Reviewer) is seeded on
first start; the eight slice-1 personas are top-level agents you can re-parent or retire. Paperclip
agents found on disk are imported as inactive agents at first seed; `POST /api/sync/paperclip`
re-imports them (no button in the UI). "Rescan skills" refreshes the catalogue. Reporting lines
drive delegation from slice 4; today they only set the inherited model.
```

In the Board paragraph, change "persona" to "agent" and add ", model (override the agent's default)" after "repo". In "Ticket fields and how they map to the watcher", change the `area` row's note from "persona" to "agent". In "Decisions taken", replace the whole "Personas are plain rows, not Paperclip agents. …" bullet with:

```
- Agents are plain rows with a reporting line, not Paperclip agents. Paperclip's model (companies,
  heartbeats, budgets, approvals) is more than this needs today; its agent instructions are imported
  as text so nothing is lost if Chris wants to go the other way later. The reporting line drives
  model inheritance now and delegation from slice 4.
``` Add to "Layout": `src/agents.js           tree, model inheritance, cycle guard` and `src/models.js           model aliases`. In "API", replace the personas routes with: `GET /api/agents?all=1` · `GET /api/agents/tree` · `GET|POST /api/agents` · `GET|PATCH|DELETE /api/agents/:id` · `GET /api/models`. Replace `persona_id=` in the board route with `agent_id=`. Finally `grep -n -i persona README.md` should only match the markdown `@persona-name` marker line in the Import paragraph (that is the note syntax and stays).

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs: agents and org chart

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

## Done when

- `npm test` passes: node 22/22, vitest 22/22.
- Opening the app on the slice-1 database migrates it in place (no reseed), prints `org chart: seeded 5 agent(s)` once, and every existing ticket keeps its assignment.
- `#agents` shows the tree; drag-and-drop re-parents with cycle refusal; the drawer edits model, reporting line, tools and budget.
- Tickets have an Agent select and a Model select; `GET /api/tickets/:id` returns `resolved_model`.
- README updated; `grep -ri persona src web/src` matches only `src/importers/markdown.js` (the `@persona` note marker and its parsed field) and nothing under `web/src`.

## Deferred from the slice 2 reviews (pick up in slice 3+)

- `allowed_tools` entries are free text today. Before slice 3 passes them to `claude --allowedTools`:
  spawn with an argv array (no shell), refuse entries starting with `-`, and require a tool-pattern
  shape such as `/^(mcp__)?[A-Za-z][\w-]*(\([^()]*\))?$/`. Have the UI send arrays, since comma
  splitting breaks patterns like `Bash(git commit -m "a,b")`.
- Deleting a manager moves its reports to the top level and changes the model they inherit; the
  UI should confirm with "N reports will move to top level" rather than the server refusing.
- `model_override` changes on a ticket log no event; add one when runs exist (slice 3).
- `migrate` sets `PRAGMA user_version = 2` but still gates on column checks; later migrations can
  switch on the version.
- `/api/agents` is no longer grouped by area (sorted active, then name).
- Before slice 3 spawns `claude`: pass the persona as `--append-system-prompt=<value>` (or a file)
  so text starting with `-` cannot become a flag, and cap its size; resolve `repo`/`default_repo`
  under `gitRoot` and refuse paths that escape it (`src/dispatch.js` joins them unchecked);
  re-check `model_override` against `MODELS` at spawn time.
- `migrate` takes `BEGIN IMMEDIATE` on every open; once gated on `user_version`, skip it when current.
- No test sends a request through `createHandler` to `/api/agents*`; add a token-refusal smoke test.
- The ticket drawer's "Agent default (X)" label is stale after changing the Agent select until save.
- Drawers stay on "Loading…" after a 404 (`#agents/999`); show the error or close.
- A second v1 database at the same path gets no new backup because the `.bak` already exists.

## Not in this slice

Claude runs (3), delegation and the running badge on cards (4), Home page (5). The `allowed_tools`, `max_budget_usd` and model fields are stored now and consumed by the runner in slice 3.

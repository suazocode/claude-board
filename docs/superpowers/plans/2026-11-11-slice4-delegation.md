# Slice 4: Delegation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent with direct reports can hand them tasks from inside a run: a `delegate(agent, task)` tool starts a child Claude session for the report, the child's reply comes back as the tool result, children can delegate to their own reports, every run in the chain is shown nested in the ticket's thread, limits (depth, children per run, chain budget) are enforced by the board, and Stop ends the whole chain.

**Architecture:** Each run that has reports gets a per-run MCP config (`--mcp-config <file> --strict-mcp-config`) pointing at a tiny stdio MCP server shipped with the board (`src/runner/mcp-server.js`, zero dependencies). That server talks back to the board over loopback with a per-run delegation token (never the board token) on three routes under `/api/delegate/*`. The `Runner` validates the request (the named agent must be a direct report, limits must allow it), starts a child run on the same ticket and folder with `parent_run_id`, `root_run_id` and `depth` set, and emits `child` events on the root run's stream so the thread can show the chain live. Children never resume sessions and never notify; the root run's end does. Tests drive the real `Runner`, HTTP handler and MCP server against the fake `claude`, which gains a `DELEGATE <agent>: <task>` behaviour that speaks real JSON-RPC to the MCP server.

**Tech Stack:** unchanged (Node 26 standalone / Node 24 inside Electron 45, `node:sqlite`, `node:test`; React 19 + Vite 8 + Tailwind 4 + Vitest 5). CLI flags confirmed on `claude` 2.1.321: `--mcp-config <configs...>` (JSON files or strings), `--strict-mcp-config`, MCP tool names are `mcp__<server>__<tool>`, tools named in `--allowedTools` run without a prompt in `-p` mode. The MCP stdio transport is JSON-RPC 2.0, one JSON object per line.

**Spec:** `docs/superpowers/specs/2026-11-10-claude-board-desktop-design.md` sections "Delegation", "Org chart" (running badge), "Security and privacy", "Testing". Build-order item 4.

**Decisions taken in this plan** (the spec's "open items"):
- Limits are settings, not per-ticket columns (YAGNI): `delegate_max_depth` 3, `delegate_max_children` 5 per run, `delegate_chain_budget_usd` 10. `delegate_max_children = 0` switches delegation off. Per-ticket overrides are deferred.
- A ticket's `model_override` and `budget_usd` apply to the root run only; child runs use the report's own resolved model and cap. Reporting lines exist so each role runs on its own model.
- Children get `min(own cap, chain budget − chain spend so far)` as `--max-budget-usd`; chain spend counts ended runs' `cost_usd` plus the caps reserved by runs still active in the chain.
- `--strict-mcp-config` is passed exactly as the spec says, so a delegating run sees only the board's server. Leaf runs (no reports, or delegation off) get no MCP flags and behave exactly as in slice 3. Consequence recorded in the README: an agent with reports loses user-level MCP servers (Atlassian, Slack) during its runs.
- The delegation token is written into the per-run MCP config file under `<workspaceRoot>/.mcp/<session-id>.json` (mode 0600, deleted when the run ends). A run that reads that file learns a token that only lets it do what its tool already can.
- Deferred from slice 3 and still deferred: one run per checkout / automatic worktrees (children share the parent's folder on purpose; two *tickets* on one repo is the open case), resuming after a stopped run.

**Deferred item this slice closes:** the one-off `.pre-slice2.bak` database backup becomes a generic `board.db.pre-v<N>.bak` taken whenever a migration raises `user_version`.

---

## File structure

Created:

| Path | Responsibility |
|---|---|
| `src/runner/limits.js` | Pure: depth / children / chain-budget checks and the child budget formula. |
| `src/runner/mcp-config.js` | Writes and removes the per-run MCP config file; the delegate tool name. |
| `src/runner/mcp-server.js` | The stdio MCP server claude spawns: `initialize`, `tools/list`, `tools/call delegate` → board HTTP. |
| `test/limits.test.js`, `test/mcp-config.test.js`, `test/mcp-server.test.js`, `test/db.test.js`, `test/delegate.test.js` | Unit tests per module; `delegate.test.js` is the end-to-end chain through HTTP + MCP + fake claude. |
| `web/src/pages/board/DelegationTree.jsx` (+ test) | Nested, collapsible child runs under a run's result in the thread. |

Modified: `src/db.js` (runs `root_run_id`, `depth`, `task`; `user_version 4`; generic backup), `src/settings.js` (three delegation settings), `src/api.js` (settings validation, delegate routes with `ctx`, thread fields, `running` on agents, delete stops every run on the ticket), `src/http.js` (`delegateAuth` for `/api/delegate/*`), `src/runner/policy.js` (`checkMcpConfig`), `src/runner/args.js` (`mcpConfig`), `src/runner/prompt.js` (reports line, `buildChildPrompt`), `src/runner/runner.js` (child runs, tokens, chain stop, child events), `server.js` (`delegateAuth`, `baseUrl`), `test/fixtures/fake-claude` (delegate behaviour), `test/helpers.js` (`delegatePollMs`), `test/api.test.js`, `test/args.test.js`, `test/prompt.test.js`, `test/runner.test.js`, `web/src/lib/useRunStream.js` (+ test), `web/src/pages/board/ThreadPanel.jsx` (+ test), `web/src/pages/Settings.jsx` (+ test), `web/src/pages/agents/AgentCard.jsx`, `web/src/pages/agents/AgentDrawer.jsx`, `README.md`.

Conventions as before: plain JS/JSX, compact style, branch `feat/slice4-delegation` off `main`, one commit per task with the trailer `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`. Run tests with `rtk proxy npm test` (the rtk hook otherwise swallows the `node:test` summary) or `node --no-warnings --test test/<file>.test.js` for one file; web tests with `cd web && npx vitest run`.

---

### Task 1: Schema v4, generic backup, delegation settings

**Files:**
- Modify: `src/db.js`, `src/settings.js`, `src/api.js` (settings PATCH validation)
- Create: `test/db.test.js`
- Modify: `test/settings.test.js`, `test/api.test.js`

- [ ] **Step 1: Write the failing tests**

Create `test/db.test.js`:

```js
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
  db.exec(`CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL);
    CREATE TABLE runs (id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL, parent_run_id INTEGER, status TEXT NOT NULL DEFAULT 'running');
    INSERT INTO tickets (title) VALUES ('t'); INSERT INTO runs (ticket_id) VALUES (1); INSERT INTO runs (ticket_id, parent_run_id) VALUES (1, 1);
    PRAGMA user_version = 3;`);
  initDb(db);
  for (const c of ['root_run_id', 'depth', 'task']) assert.ok(columns(db, 'runs').includes(c), c);
  assert.equal(get(db, 'SELECT root_run_id FROM runs WHERE id = 1').root_run_id, 1);
  assert.equal(get(db, 'SELECT root_run_id FROM runs WHERE id = 2').root_run_id, null); // children of old runs are left alone
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});

test('openDb backs up an older database once as board.db.pre-v<N>.bak before migrating', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-db-'));
  const file = path.join(tmp, 'board.db');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL); INSERT INTO tickets (title) VALUES ('keep me'); PRAGMA user_version = 3;");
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
```

Append to `test/settings.test.js`:

```js
test('delegation settings have defaults', () => {
  const db = fresh();
  assert.deepEqual([getSetting(db, 'delegate_max_depth'), getSetting(db, 'delegate_max_children'), getSetting(db, 'delegate_chain_budget_usd')], ['3', '5', '10']);
  assert.ok('delegate_max_depth' in SETTING_DEFAULTS);
});
```

In `test/api.test.js`, inside `test('settings: validate everything before writing anything; stricter paths', ...)` add at the end of the test body:

```js
  assert.equal((await api('PATCH', '/api/settings', {}, { delegate_max_depth: '2', delegate_max_children: '0', delegate_chain_budget_usd: ' 4.50 ' })).delegate_chain_budget_usd, '4.5');
  await assert.rejects(api('PATCH', '/api/settings', {}, { delegate_max_depth: '0' }), /delegate_max_depth/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { delegate_max_depth: '6' }), /delegate_max_depth/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { delegate_max_children: '21' }), /delegate_max_children/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { delegate_chain_budget_usd: 'lots' }), /delegate_chain_budget_usd/);
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `node --no-warnings --test test/db.test.js test/settings.test.js test/api.test.js`
Expected: FAIL — `SCHEMA_VERSION` is not exported; `delegate_max_depth` unknown setting.

- [ ] **Step 3: Schema and backup in `src/db.js`**

In `SCHEMA`, inside `CREATE TABLE IF NOT EXISTS runs`, after the `parent_run_id` line add:

```sql
  root_run_id INTEGER,                        -- top run of a delegation chain (a root run points at itself)
  depth INTEGER NOT NULL DEFAULT 0,           -- 0 = started by Chris; +1 per delegation
  task TEXT NOT NULL DEFAULT '',              -- the task text the parent handed over (child runs only)
```

Add after `export const AREAS`:

```js
export const SCHEMA_VERSION = 4;
```

In `migrate`, replace the line `db.exec('PRAGMA user_version = 3');` with:

```js
    if (hasTable(db, 'runs')) {
      const c = columns(db, 'runs');
      if (!c.includes('root_run_id')) db.exec('ALTER TABLE runs ADD COLUMN root_run_id INTEGER');
      if (!c.includes('depth')) db.exec('ALTER TABLE runs ADD COLUMN depth INTEGER NOT NULL DEFAULT 0');
      if (!c.includes('task')) db.exec("ALTER TABLE runs ADD COLUMN task TEXT NOT NULL DEFAULT ''");
      db.exec('UPDATE runs SET root_run_id = id WHERE root_run_id IS NULL AND parent_run_id IS NULL');
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
```

Replace the backup block in `openDb` (the two lines from `// One-way migration` to the `VACUUM INTO`) with:

```js
  // Before any migration raises user_version, keep a copy the previous code can still open. VACUUM INTO is WAL-safe.
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (dbPath !== ':memory:' && version < SCHEMA_VERSION && hasTable(db, 'tickets')) {
    const bak = `${dbPath}.pre-v${SCHEMA_VERSION}.bak`;
    if (!fs.existsSync(bak)) db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`);
  }
```

- [ ] **Step 4: Settings defaults in `src/settings.js`**

Add to `SETTING_DEFAULTS` after `run_timeout_min`:

```js
  delegate_max_depth: '3',          // levels in a delegation chain, root included (1 = no delegation possible)
  delegate_max_children: '5',       // child runs one run may start; '0' switches delegation off
  delegate_chain_budget_usd: '10',  // cap on the whole chain's spend; '' or 0 = none
```

- [ ] **Step 5: Validation in `src/api.js`**

In the `PATCH /api/settings` loop, after the `watcher_sync` check add:

```js
      if (k === 'delegate_max_depth' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 5)) throw new HttpError(400, 'delegate_max_depth must be 1 to 5');
      if (k === 'delegate_max_children' && !(/^\d+$/.test(s) && Number(s) <= 20)) throw new HttpError(400, 'delegate_max_children must be 0 (delegation off) to 20');
      if (k === 'delegate_chain_budget_usd' && s) {
        if (!(Number.isFinite(Number(s)) && Number(s) >= 0)) throw new HttpError(400, 'delegate_chain_budget_usd must be a number of dollars or blank');
        s = String(Number(s));
      }
```

- [ ] **Step 6: Run the tests**

Run: `rtk proxy npm test`
Expected: node suite passes (73 + 4 new); vitest 39 unchanged. The web `Settings.test.jsx` stub `S` lacks the new keys but the page does not read them yet.

- [ ] **Step 7: Commit**

```bash
git add src/db.js src/settings.js src/api.js test/db.test.js test/settings.test.js test/api.test.js
git commit -m "feat(slice4): schema v4 (runs root/depth/task), generic pre-migration backup, delegation settings"
```

---

### Task 2: Pure limits module

**Files:**
- Create: `src/runner/limits.js`, `test/limits.test.js`

- [ ] **Step 1: Write the failing tests `test/limits.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDelegation, childBudget } from '../src/runner/limits.js';

const base = { depth: 0, maxDepth: 3, children: 0, maxChildren: 5, chainCost: 0, chainBudget: 10 };

test('depth: maxDepth counts levels including the root', () => {
  assert.equal(checkDelegation(base), '');
  assert.equal(checkDelegation({ ...base, depth: 1 }), '');            // grandchild would sit at depth 2 of 3 levels
  assert.match(checkDelegation({ ...base, depth: 2 }), /depth limit/);  // a 4th level
  assert.match(checkDelegation({ ...base, depth: 0, maxDepth: 1 }), /depth limit/);
});

test('children per run and delegation switched off', () => {
  assert.equal(checkDelegation({ ...base, children: 4 }), '');
  assert.match(checkDelegation({ ...base, children: 5 }), /already started 5/);
  assert.match(checkDelegation({ ...base, maxChildren: 0 }), /switched off/);
});

test('chain budget: refused once spend reaches the cap; 0 means no cap', () => {
  assert.equal(checkDelegation({ ...base, chainCost: 9.99 }), '');
  assert.match(checkDelegation({ ...base, chainCost: 10 }), /chain budget/);
  assert.equal(checkDelegation({ ...base, chainCost: 500, chainBudget: 0 }), '');
});

test('childBudget is the smaller of the child\'s own cap and what is left in the chain', () => {
  assert.equal(childBudget({ own: 2, chainBudget: 10, chainCost: 1 }), 2);
  assert.equal(childBudget({ own: 2, chainBudget: 10, chainCost: 9 }), 1);
  assert.equal(childBudget({ own: null, chainBudget: 10, chainCost: 9.5 }), 0.5);
  assert.equal(childBudget({ own: 0, chainBudget: 10, chainCost: 2 }), 8);     // own 0 = "no cap of its own"; the chain still caps it
  assert.equal(childBudget({ own: 3, chainBudget: 0, chainCost: 99 }), 3);     // no chain cap
  assert.equal(childBudget({ own: null, chainBudget: 0, chainCost: 0 }), null);
  assert.equal(childBudget({ own: 2, chainBudget: 10, chainCost: 9.995 }), 0.01); // never a zero or negative cap
});
```

- [ ] **Step 2: Run to see it fail**

Run: `node --no-warnings --test test/limits.test.js`
Expected: FAIL — cannot find module `limits.js`.

- [ ] **Step 3: Implement `src/runner/limits.js`**

```js
// Pure delegation limits. `depth` is the caller's depth (root = 0); a child would sit at depth + 1.
// maxDepth counts levels including the root, so maxDepth 3 allows depths 0, 1 and 2.
export function checkDelegation({ depth, maxDepth, children, maxChildren, chainCost, chainBudget }) {
  if (!(maxChildren > 0)) return 'delegation is switched off (delegate_max_children is 0)';
  if (depth + 1 >= maxDepth) return `delegation depth limit reached (${maxDepth} level${maxDepth === 1 ? '' : 's'} including yours)`;
  if (children >= maxChildren) return `this run has already started ${maxChildren} delegated run${maxChildren === 1 ? '' : 's'}`;
  if (chainBudget > 0 && chainCost >= chainBudget) return `the chain budget of $${chainBudget} is used up ($${chainCost.toFixed(2)} so far)`;
  return '';
}

// The --max-budget-usd a child gets: its own cap (null/0 = none of its own) bounded by what the chain has left.
export function childBudget({ own, chainBudget, chainCost }) {
  const ownCap = own != null && own > 0 ? own : null;
  if (!(chainBudget > 0)) return ownCap;
  const left = Math.max(0.01, Math.round((chainBudget - chainCost) * 100) / 100);
  return ownCap == null ? left : Math.min(ownCap, left);
}
```

- [ ] **Step 4: Run the tests**

Run: `node --no-warnings --test test/limits.test.js`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/runner/limits.js test/limits.test.js
git commit -m "feat(slice4): pure delegation limits (depth, children, chain budget, child cap)"
```

---

### Task 3: MCP config file, argv and prompts

**Files:**
- Create: `src/runner/mcp-config.js`, `test/mcp-config.test.js`
- Modify: `src/runner/policy.js`, `src/runner/args.js`, `src/runner/prompt.js`, `test/args.test.js`, `test/prompt.test.js`

- [ ] **Step 1: Write the failing tests**

Create `test/mcp-config.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeMcpConfig, removeMcpConfig, DELEGATE_TOOL, MCP_SERVER_NAME } from '../src/runner/mcp-config.js';

test('writes a 0600 config naming the board server with the run token in its env, and removes it', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cb-mcp-')), '.mcp');
  const file = writeMcpConfig({ dir, name: 'abc-123', serverScript: '/app/src/runner/mcp-server.js', execPath: '/usr/local/bin/node', baseUrl: 'http://127.0.0.1:4000', token: 'tok', pollMs: 50 });
  assert.equal(file, path.join(dir, 'abc-123.json'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const s = cfg.mcpServers[MCP_SERVER_NAME];
  assert.deepEqual([s.command, s.args], ['/usr/local/bin/node', ['/app/src/runner/mcp-server.js']]);
  assert.deepEqual(s.env, { ELECTRON_RUN_AS_NODE: '1', DELEGATE_URL: 'http://127.0.0.1:4000', DELEGATE_TOKEN: 'tok', DELEGATE_POLL_MS: '50' });
  assert.equal(DELEGATE_TOOL, `mcp__${MCP_SERVER_NAME}__delegate`);
  removeMcpConfig(file);
  assert.equal(fs.existsSync(file), false);
  removeMcpConfig(file); // idempotent
});

test('refuses a name that could leave the folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-mcp-'));
  assert.throws(() => writeMcpConfig({ dir, name: '../x', serverScript: '/s.js', execPath: '/n', baseUrl: 'http://127.0.0.1:1', token: 't' }), /name/);
});
```

Append to `test/args.test.js`:

```js
test('a delegating run gets --mcp-config, --strict-mcp-config and the delegate tool allowed, with --allowedTools still last', () => {
  const sid = '0b2a1f6e-7c1d-4a3b-9e8f-1234567890ab';
  const a = buildArgs({ model: 'sonnet', systemPrompt: '', tools: ['Read'], budgetUsd: null, permissionMode: '', sessionId: sid, resume: false, mcpConfig: '/tmp/x/abc.json' });
  const i = a.indexOf('--mcp-config');
  assert.deepEqual(a.slice(i, i + 3), ['--mcp-config', '/tmp/x/abc.json', '--strict-mcp-config']);
  assert.deepEqual(a.slice(a.indexOf('--allowedTools') + 1), ['Read', 'mcp__board__delegate']);
  const none = buildArgs({ model: 'sonnet', systemPrompt: '', tools: [], budgetUsd: null, permissionMode: '', sessionId: sid, resume: false, mcpConfig: '/tmp/x/abc.json' });
  assert.deepEqual(none.slice(none.indexOf('--allowedTools') + 1), ['mcp__board__delegate']);
  assert.equal(buildArgs({ model: 'sonnet', systemPrompt: '', tools: [], budgetUsd: null, permissionMode: '', sessionId: sid, resume: false }).includes('--mcp-config'), false);
  assert.throws(() => buildArgs({ model: 'sonnet', systemPrompt: '', tools: [], budgetUsd: null, permissionMode: '', sessionId: sid, resume: false, mcpConfig: 'relative.json' }), /mcp config/);
  assert.throws(() => buildArgs({ model: 'sonnet', systemPrompt: '', tools: [], budgetUsd: null, permissionMode: '', sessionId: sid, resume: false, mcpConfig: '/tmp/x/abc.txt' }), /mcp config/);
});
```

(Check the existing import line of `test/args.test.js` imports `buildArgs` from `../src/runner/args.js`; it does.)

Append to `test/prompt.test.js`:

```js
test('a run with reports is told it can delegate and to whom', () => {
  const p = buildPrompt({ ticket, agent, text: '', resume: false, comments: [], cwd: '/git/x', reports: [{ name: 'Engineer', role: 'Builds it' }, { name: 'Tester', role: '' }] });
  assert.match(p, /You can delegate with the delegate tool to: Engineer \(Builds it\), Tester\./);
  assert.match(p, /one clear task per call/);
  assert.equal(buildPrompt({ ticket, agent, text: '', resume: false, comments: [], reports: [] }).includes('delegate tool'), false);
  // the reports line is repeated on resume, since the tool is attached per run
  assert.match(buildPrompt({ ticket, agent, text: 'go on', resume: true, comments: [], reports: [{ name: 'Engineer', role: '' }] }), /delegate tool to: Engineer\./);
});

test('a child prompt carries the task, who delegated it, the ticket header and the working directory, and no recap sections', () => {
  const p = buildChildPrompt({ ticket, agent: { name: 'Engineer', role: 'Builds it', skills: ['tdd'] }, parentAgent: 'CEO', task: 'Write the failing test first.', cwd: '/git/x', reports: [] });
  assert.match(p, /^# Task from CEO on ticket #7: Fix the mart\nWrite the failing test first\./);
  assert.match(p, /Working directory: \/git\/x\./);
  assert.match(p, /You are Engineer \(Builds it\)\. Skills you may use: tdd\./);
  assert.match(p, /Reply with what you did, what you found and anything CEO must decide/);
  assert.equal(p.includes('UPDATE:'), false);
  assert.equal(p.includes('Never post to Slack'), true);
});
```

Add `buildChildPrompt` to the import line of `test/prompt.test.js`.

- [ ] **Step 2: Run to see them fail**

Run: `node --no-warnings --test test/mcp-config.test.js test/args.test.js test/prompt.test.js`
Expected: FAIL — missing module / `buildChildPrompt` not exported / no `--mcp-config` in argv.

- [ ] **Step 3: Create `src/runner/mcp-config.js`**

```js
import fs from 'node:fs';
import path from 'node:path';

export const MCP_SERVER_NAME = 'board';
export const DELEGATE_TOOL = `mcp__${MCP_SERVER_NAME}__delegate`;

// One JSON file per delegating run, read by claude through --mcp-config. The token inside only lets the run
// delegate as itself, which its tool can do anyway; the file is 0600 and removed when the run ends.
export function writeMcpConfig({ dir, name, serverScript, execPath, baseUrl, token, pollMs = 1500 }) {
  if (!/^[\w-]+$/.test(String(name))) throw new Error('mcp config name must be a plain token');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.json`);
  const config = { mcpServers: { [MCP_SERVER_NAME]: {
    command: execPath, args: [serverScript],
    // ELECTRON_RUN_AS_NODE makes Electron's binary behave as plain node when the board runs inside the app; node ignores it.
    env: { ELECTRON_RUN_AS_NODE: '1', DELEGATE_URL: baseUrl, DELEGATE_TOKEN: token, DELEGATE_POLL_MS: String(pollMs) },
  } } };
  fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  return file;
}

export function removeMcpConfig(file) {
  if (!file) return;
  try { fs.unlinkSync(file); } catch { /* already gone */ }
}
```

- [ ] **Step 4: Policy and argv**

In `src/runner/policy.js` add:

```js
export function checkMcpConfig(file) {
  if (file == null || file === '') return '';
  if (typeof file !== 'string' || !path.isAbsolute(file) || !file.endsWith('.json')) throw new Error('mcp config must be an absolute .json path');
  return file;
}
```

Replace `src/runner/args.js` with:

```js
import { checkTools, checkModel, checkPermissionMode, checkSessionId, clampSystemPrompt, checkMcpConfig } from './policy.js';
import { DELEGATE_TOOL } from './mcp-config.js';

// Builds the claude argv for one run. The prompt itself is written to stdin, never put on the command line,
// so argv has no free-text positional and --allowedTools (variadic) can safely go last.
// mcpConfig (a per-run file) attaches the board's delegate tool; --strict-mcp-config keeps every other MCP server out.
export function buildArgs({ model, systemPrompt, tools, budgetUsd, permissionMode, sessionId, resume, mcpConfig = '' }) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', checkModel(model)];
  checkSessionId(sessionId);
  args.push(resume ? '--resume' : '--session-id', sessionId);
  const persona = clampSystemPrompt(systemPrompt);
  if (persona) args.push(`--append-system-prompt=${persona}`); // "=" form: a value starting with "-" cannot be read as a flag
  if (Number.isFinite(+budgetUsd) && +budgetUsd > 0) args.push('--max-budget-usd', String(+budgetUsd));
  const pm = checkPermissionMode(permissionMode);
  if (pm) args.push('--permission-mode', pm);
  const mcp = checkMcpConfig(mcpConfig);
  if (mcp) args.push('--mcp-config', mcp, '--strict-mcp-config');
  const t = [...checkTools(tools), ...(mcp ? [DELEGATE_TOOL] : [])];
  if (t.length) args.push('--allowedTools', ...t);
  return args;
}
```

- [ ] **Step 5: Prompts**

Replace `src/runner/prompt.js` with:

```js
export const RECAP_INSTRUCTIONS = 'When you finish, end your reply with two sections, exactly these headings on their own lines:\nUPDATE:\n<two or three sentences on what you did and where it stands>\nNEXT STEPS:\n<a short list of what should happen next, or "none">';

const thread = (comments, resume) => (comments.length ? `${resume ? 'Added to the thread since your last run' : 'Recent thread'}:\n${comments.map((c) => `- ${c.author}: ${String(c.body).slice(0, 500)}`).join('\n')}\n` : '');
const reportsLine = (reports) => (reports?.length
  ? `You can delegate with the delegate tool to: ${reports.map((r) => (r.role ? `${r.name} (${r.role})` : r.name)).join(', ')}. Give one clear task per call with everything the report needs; its reply comes back as the tool result. Keep coordination and the final answer to yourself.`
  : '');
const cwdLine = (cwd) => (cwd ? `Working directory: ${cwd}. If it is a git checkout, work in a git worktree on a branch, never in the main checkout; other tickets may be using it.` : '');
const NO_PUBLISH = 'Never post to Slack, push, open a PR or publish anything from this task; prepare up to that step and report.';

// The first message of a session carries the whole ticket; later messages carry only what Chris typed (plus
// anything added to the thread in between), because the session already holds the context.
export function buildPrompt({ ticket, agent, text = '', resume = false, comments = [], cwd = '', reports = [] }) {
  const say = String(text ?? '').trim();
  const since = thread(comments, resume);
  if (resume) return [since, say || 'Carry on with the ticket.', reportsLine(reports), '', RECAP_INSTRUCTIONS].filter((l, i) => l !== '' || i === 3).join('\n');
  const skills = agent.skills?.length ? agent.skills.join(', ') : 'none listed';
  return [
    `# Ticket #${ticket.id}: ${ticket.title}`,
    ticket.body || '',
    '',
    ticket.recap ? `Last recap:\n${ticket.recap}\n` : '',
    since,
    say ? `Chris says:\n${say}\n` : 'Implement this ticket.',
    '---',
    `Area: ${ticket.area}. Priority: ${ticket.priority}.${ticket.jira_key ? ` Jira: ${ticket.jira_key}.` : ''}`,
    `You are ${agent.name}${agent.role ? ` (${agent.role})` : ''}. Skills you may use: ${skills}.`,
    cwdLine(cwd),
    reportsLine(reports),
    NO_PUBLISH,
    RECAP_INSTRUCTIONS,
  ].filter((l) => l !== '').join('\n');
}

// A delegated run: one task from the parent agent, no recap sections (the reply goes back to the parent, not the ticket).
export function buildChildPrompt({ ticket, agent, parentAgent, task, cwd = '', reports = [] }) {
  const skills = agent.skills?.length ? agent.skills.join(', ') : 'none listed';
  return [
    `# Task from ${parentAgent} on ticket #${ticket.id}: ${ticket.title}`,
    String(task).trim(),
    '---',
    `${ticket.jira_key ? `Jira: ${ticket.jira_key}. ` : ''}You are ${agent.name}${agent.role ? ` (${agent.role})` : ''}. Skills you may use: ${skills}.`,
    cwdLine(cwd),
    reportsLine(reports),
    NO_PUBLISH,
    `Reply with what you did, what you found and anything ${parentAgent} must decide. Be concrete: file paths, commands run, test output.`,
  ].filter((l) => l !== '').join('\n');
}
```

Note on the resume branch: `since` already ends with a newline, so joining it with `\n` gives the one blank line the slice 3 test expects (`Added…\n- you: note\n\nNow add the test.\n\n<RECAP>`); the `filter((l, i) => l !== '' || i === 3)` keeps the blank separator at index 3 and drops empty `since`/`reports` entries, so with nothing in between the result is exactly `Now add the test.\n\n<RECAP>`. Run the existing prompt tests to confirm both old expectations still hold.

- [ ] **Step 6: Run the tests**

Run: `node --no-warnings --test test/mcp-config.test.js test/args.test.js test/prompt.test.js test/runner.test.js`
Expected: PASS. (`runner.test.js` still passes because `buildArgs` without `mcpConfig` is unchanged.)

- [ ] **Step 7: Commit**

```bash
git add src/runner/mcp-config.js src/runner/policy.js src/runner/args.js src/runner/prompt.js test/mcp-config.test.js test/args.test.js test/prompt.test.js
git commit -m "feat(slice4): per-run MCP config, --mcp-config/--strict-mcp-config argv, delegation lines in prompts"
```

---

### Task 4: The stdio MCP server

**Files:**
- Create: `src/runner/mcp-server.js`, `test/mcp-server.test.js`

- [ ] **Step 1: Write the failing test `test/mcp-server.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'runner', 'mcp-server.js');

// A stand-in board: records every request and answers like /api/delegate/* would.
async function fakeBoard({ polls = 1 } = {}) {
  const calls = [];
  let seen = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      const send = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.headers.authorization !== 'Bearer tok') return send(401, { error: 'unauthorized' });
      if (req.url === '/api/delegate/reports') return send(200, { caller: { run_id: 1, agent: 'CEO' }, reports: [{ name: 'Engineer', role: 'Builds it' }, { name: 'Tester', role: '' }] });
      if (req.url === '/api/delegate/runs' && req.method === 'POST') {
        if (body.includes('Nobody')) return send(400, { error: 'Nobody is not one of your direct reports' });
        return send(200, { id: 42, agent: 'Engineer', model: 'sonnet' });
      }
      if (req.url === '/api/delegate/runs/42') { seen++; return send(200, seen <= polls ? { id: 42, status: 'running', ended: false } : { id: 42, status: 'done', ended: true, result: 'child says hi', error: '', cost_usd: 0.01 }); }
      send(404, { error: 'no route' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise((r) => server.close(r)) };
}

function startMcp(url, token = 'tok') {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, DELEGATE_URL: url, DELEGATE_TOKEN: token, DELEGATE_POLL_MS: '20' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); waiting.delete(m.id); });
  const call = (id, method, params) => new Promise((res) => { waiting.set(id, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  const exited = new Promise((res) => child.on('exit', res));
  return { child, call, notify, exited };
}

test('initialize, tools/list (reports as the enum) and a delegate call that polls until the child ends', async () => {
  const board = await fakeBoard({ polls: 2 });
  const mcp = startMcp(board.url);
  try {
    const init = await mcp.call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.deepEqual(init.result.capabilities, { tools: {} });
    mcp.notify('notifications/initialized');
    const list = await mcp.call(2, 'tools/list', {});
    const tool = list.result.tools[0];
    assert.equal(tool.name, 'delegate');
    assert.deepEqual(tool.inputSchema.properties.agent.enum, ['Engineer', 'Tester']);
    assert.match(tool.description, /Engineer \(Builds it\); Tester \(no role\)/);
    assert.deepEqual(tool.inputSchema.required, ['agent', 'task']);
    const r = await mcp.call(3, 'tools/call', { name: 'delegate', arguments: { agent: 'Engineer', task: 'do it' } });
    assert.deepEqual(r.result, { content: [{ type: 'text', text: 'child says hi' }], isError: false });
    assert.deepEqual(board.calls.filter((c) => c.method === 'POST').map((c) => c.body), [{ agent: 'Engineer', task: 'do it' }]);
    assert.equal(board.calls.filter((c) => c.url === '/api/delegate/runs/42').length, 3);
    assert.ok(board.calls.every((c) => c.auth === 'Bearer tok'));
    assert.equal((await mcp.call(4, 'ping', {})).result && true, true);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('refusals and bad arguments come back as isError text, never as a crash; unknown methods are JSON-RPC errors', async () => {
  const board = await fakeBoard();
  const mcp = startMcp(board.url);
  try {
    const refused = await mcp.call(1, 'tools/call', { name: 'delegate', arguments: { agent: 'Nobody', task: 'x' } });
    assert.equal(refused.result.isError, true);
    assert.match(refused.result.content[0].text, /delegation refused: Nobody is not one of your direct reports/);
    const blank = await mcp.call(2, 'tools/call', { name: 'delegate', arguments: { agent: 'Engineer', task: '  ' } });
    assert.equal(blank.result.isError, true);
    const other = await mcp.call(3, 'tools/call', { name: 'other', arguments: {} });
    assert.equal(other.error.code, -32602);
    const unknown = await mcp.call(4, 'nope/method', {});
    assert.equal(unknown.error.code, -32601);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('a wrong token surfaces as an error result and the server exits when stdin closes', async () => {
  const board = await fakeBoard();
  const mcp = startMcp(board.url, 'wrong');
  try {
    const list = await mcp.call(1, 'tools/list', {});
    assert.match(list.error.message, /unauthorized/);
  } finally { mcp.child.stdin.end(); }
  assert.equal(await mcp.exited, 0);
  await board.close();
});
```

- [ ] **Step 2: Run to see it fail**

Run: `node --no-warnings --test test/mcp-server.test.js`
Expected: FAIL — the spawned script does not exist (responses never arrive; the test times out or errors on spawn).

- [ ] **Step 3: Create `src/runner/mcp-server.js`**

```js
#!/usr/bin/env node
// The stdio MCP server that gives one claude run a `delegate` tool. claude spawns it from the run's --mcp-config
// (see mcp-config.js); it talks to the board over loopback with the run's own token, never the board token.
// Transport: JSON-RPC 2.0, one JSON object per line. Zero dependencies. Exits when claude closes stdin.
import readline from 'node:readline';

const BASE = process.env.DELEGATE_URL || '';
const TOKEN = process.env.DELEGATE_TOKEN || '';
const POLL_MS = Math.max(20, Number(process.env.DELEGATE_POLL_MS) || 1500);

async function board(method, route, body) {
  const res = await fetch(BASE + route, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `board answered ${res.status}`);
  return data;
}

let cached = null;
async function reports() { if (!cached) cached = await board('GET', '/api/delegate/reports'); return cached; }

function toolDef({ reports: list }) {
  return {
    name: 'delegate',
    description: `Hand one task to one of your direct reports and wait for the reply. Reports: ${list.map((r) => `${r.name} (${r.role || 'no role'})`).join('; ') || 'none'}. The report cannot see this conversation, so put everything it needs in the task. The reply is returned as the tool result.`,
    inputSchema: {
      type: 'object',
      properties: { agent: { type: 'string', enum: list.map((r) => r.name), description: 'The report to hand the task to' }, task: { type: 'string', description: 'What to do, with the context the report needs' } },
      required: ['agent', 'task'],
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function delegate({ agent, task }) {
  const started = await board('POST', '/api/delegate/runs', { agent, task });
  for (;;) {
    await sleep(POLL_MS);
    const r = await board('GET', `/api/delegate/runs/${started.id}`);
    if (r.ended) return r;
  }
}

const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });
const rpcError = (code, message) => Object.assign(new Error(message), { code });

async function handle({ method, params = {} }) {
  if (method === 'initialize') return { protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'claude-board', version: '1.0.0' } };
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: [toolDef(await reports())] };
  if (method === 'tools/call') {
    if (params.name !== 'delegate') throw rpcError(-32602, `unknown tool ${params.name}`);
    const { agent, task } = params.arguments || {};
    if (typeof agent !== 'string' || typeof task !== 'string' || !task.trim()) return text('delegate needs an agent name and a non-empty task', true);
    try {
      const r = await delegate({ agent, task });
      if (r.status === 'done') return text(r.result || '(no reply)');
      return text(`${agent} did not finish (${r.status}${r.error ? `: ${r.error}` : ''})${r.result ? `\n\nPartial output:\n${r.result}` : ''}`, true);
    } catch (e) { return text(`delegation refused: ${e.message}`, true); }
  }
  throw rpcError(-32601, `method not found: ${method}`);
}

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); return; }
  if (msg.id === undefined) return; // a notification (e.g. notifications/initialized): nothing to answer
  try { out({ jsonrpc: '2.0', id: msg.id, result: await handle(msg) }); }
  catch (e) { out({ jsonrpc: '2.0', id: msg.id, error: { code: e.code || -32603, message: e.message } }); }
});
rl.on('close', () => process.exit(0));
```

- [ ] **Step 4: Run the tests**

Run: `node --no-warnings --test test/mcp-server.test.js`
Expected: PASS (3 tests, under 2 s).

- [ ] **Step 5: Commit**

```bash
git add src/runner/mcp-server.js test/mcp-server.test.js
git commit -m "feat(slice4): stdio MCP server exposing delegate() backed by the board's delegate routes"
```

---

### Task 5: Runner — child runs, tokens, limits, chain stop, child events; fake claude delegates

**Files:**
- Modify: `src/runner/runner.js`, `test/fixtures/fake-claude`, `test/runner.test.js`, `test/helpers.js`

- [ ] **Step 1: Teach the fake claude to delegate**

In `test/fixtures/fake-claude`, replace the header comment's mode list and add the behaviour. Full new file:

```js
#!/usr/bin/env node
// Stands in for the claude CLI in tests: emits the stream-json shapes the runner parses, records what it was
// given, and never calls any API. FAKE_CLAUDE_MODE = ok (default) | fail | slow (hangs until killed)
// | nonl (no trailing newline) | tree (starts a 'sleep' grandchild, reports its pid as text, then hangs).
// Delegation: when argv has --mcp-config and the prompt has a line `DELEGATE <agent>: <task>`, it spawns the
// MCP server from that config, speaks JSON-RPC to it (initialize, tools/list, tools/call delegate) and reports
// the reply. With the line but no --mcp-config it answers "no delegate tool". The tools/list answer and the reply
// are written to `${FAKE_CLAUDE_RECORD}.mcp`.
import fs from 'node:fs';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', () => {
  if (process.env.FAKE_CLAUDE_RECORD) fs.writeFileSync(process.env.FAKE_CLAUDE_RECORD, JSON.stringify({ argv, prompt, cwd: process.cwd(), env: process.env }));
  const mode = process.env.FAKE_CLAUDE_MODE || 'ok';
  const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : ''; };
  const sid = at('--session-id') || at('--resume') || 'sess';
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const textDelta = (t) => out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } });
  const done = (result, cost = 0.0123) => { out({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: cost, session_id: sid }); process.exit(0); };
  out({ type: 'system', subtype: 'init', session_id: sid, model: 'fake-model' });
  if (mode === 'slow') { setTimeout(() => {}, 120000); return; } // keep the process alive until it is killed
  if (mode === 'tree') {
    const kid = spawn('sleep', ['120'], { stdio: 'ignore' });
    textDelta(`grandchild ${kid.pid}`);
    setTimeout(() => {}, 120000); return;
  }
  const want = /^DELEGATE (.+?): (.+)$/m.exec(prompt);
  if (want && !at('--mcp-config')) { textDelta('no delegate tool'); return done('no delegate tool'); }
  if (want) {
    const [, agent, task] = want;
    const cfg = JSON.parse(fs.readFileSync(at('--mcp-config'), 'utf8')).mcpServers.board;
    const mcp = spawn(cfg.command, cfg.args, { env: { ...process.env, ...cfg.env }, stdio: ['pipe', 'pipe', 'inherit'] });
    const waiting = new Map();
    readline.createInterface({ input: mcp.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
    const call = (id, method, params) => new Promise((res) => { waiting.set(id, res); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
    (async () => {
      await call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } });
      mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      const tools = (await call(2, 'tools/list', {})).result.tools;
      out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__board__delegate' } } });
      const r = await call(3, 'tools/call', { name: 'delegate', arguments: { agent, task } });
      const reply = r.result?.content?.[0]?.text ?? r.error?.message ?? '';
      const isError = !!(r.result?.isError || r.error);
      if (process.env.FAKE_CLAUDE_RECORD) fs.writeFileSync(`${process.env.FAKE_CLAUDE_RECORD}.mcp`, JSON.stringify({ tools, reply, isError }));
      textDelta(`delegated to ${agent}: ${reply}`);
      mcp.stdin.end();
      done(`Delegated to ${agent}. Reply: ${reply}`, 0.01);
    })();
    return;
  }
  out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Read' } } });
  textDelta('Hello ');
  textDelta('world');
  if (mode === 'fail') { out({ type: 'result', subtype: 'error_max_budget', is_error: true, result: 'budget exceeded', session_id: sid }); process.exit(1); }
  const last = { type: 'result', subtype: 'success', is_error: false, result: 'Hello world\n\nUPDATE:\nDid the thing.\nNEXT STEPS:\nnone', total_cost_usd: 0.0123, session_id: sid };
  if (mode === 'nonl') process.stdout.write(JSON.stringify(last)); // no trailing newline: the runner must flush it
  else out(last);
  process.exit(0);
});
```

Run `node --no-warnings --test test/runner.test.js` now: every existing test still passes (no prompt contains `DELEGATE`).

- [ ] **Step 2: Write the failing runner tests**

In `test/runner.test.js`, extend `setup()`: after the two agent inserts add a report of the Engineer, and give `cfg` a short poll:

```js
  run(db, "INSERT INTO agents (name, role, default_model, reports_to, max_budget_usd) VALUES ('Tester', 'Runs tests', 'haiku', 1, 0.5)");
```

and change the `cfg` line to:

```js
  const cfg = { gitRoot, workspaceRoot: path.join(tmp, 'workspaces'), delegatePollMs: 30 };
```

(Agent ids: Engineer = 1, CEO = 2, Tester = 3; Tester reports to Engineer.) Then append these tests:

```js
import { checkDelegation } from '../src/runner/limits.js';
import { DELEGATE_TOOL } from '../src/runner/mcp-config.js';

// A loopback board for the MCP server to call: the runner's delegate routes in miniature.
function delegateBoard(runner) {
  const h = (req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      const caller = runner.callerFor((req.headers.authorization || '').replace(/^Bearer /, ''));
      if (caller == null) return send(401, { error: 'unauthorized' });
      if (req.url === '/api/delegate/reports') return send(200, { caller: { run_id: caller }, reports: runner.reportsFor(caller).map(({ name, role }) => ({ name, role })) });
      if (req.url === '/api/delegate/runs' && req.method === 'POST') {
        try { const b = JSON.parse(body); const r = runner.startChild({ parentRunId: caller, agent: b.agent, task: b.task }); return send(200, { id: r.id }); }
        catch (e) { return send(e instanceof RunRefused ? 400 : 502, { error: e.message }); }
      }
      const m = req.url.match(/^\/api\/delegate\/runs\/(\d+)$/);
      if (m) { const r = get(runner.db, 'SELECT id, status, result, error, cost_usd, parent_run_id FROM runs WHERE id = ?', Number(m[1])); if (!r || r.parent_run_id !== caller) return send(404, { error: 'run not found' }); return send(200, { ...r, ended: r.status !== 'running' }); }
      send(404, { error: 'no route' });
    });
  };
  return new Promise((res) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => { runner.baseUrl = `http://127.0.0.1:${s.address().port}`; res(() => new Promise((r) => s.close(r))); }); });
}

test('a run whose agent has reports gets the delegate tool; the prompt names the reports; a leaf run gets no MCP flags', async () => {
  const { runner, record } = setup();
  const close = await delegateBoard(runner);
  try {
    const r = runner.start({ ticketId: 1, text: 'plain' }); // Engineer has one report (Tester)
    await ended(runner, r.id);
    const rec = JSON.parse(fs.readFileSync(record, 'utf8'));
    const i = rec.argv.indexOf('--mcp-config');
    assert.ok(i > 0 && rec.argv[i + 2] === '--strict-mcp-config');
    assert.ok(fs.existsSync(path.dirname(rec.argv[i + 1])) && !fs.existsSync(rec.argv[i + 1]), 'config file removed when the run ended');
    assert.ok(rec.argv.slice(rec.argv.indexOf('--allowedTools') + 1).includes(DELEGATE_TOOL));
    assert.match(rec.prompt, /delegate tool to: Tester \(Runs tests\)/);
    assert.equal(Object.keys(rec.env).some((k) => k.startsWith('DELEGATE_')), false, 'the token never reaches claude itself');
    const leaf = runner.start({ ticketId: 2 }); // CEO has no reports
    await ended(runner, leaf.id);
    const rec2 = JSON.parse(fs.readFileSync(record, 'utf8'));
    assert.equal(rec2.argv.includes('--mcp-config'), false);
    assert.equal(rec2.prompt.includes('delegate tool'), false);
  } finally { await close(); }
});

test('delegation end to end: parent asks, child runs on the same ticket and folder, reply returns, chain fields and events are recorded', async () => {
  const { db, runner, record, notes } = setup();
  const seen = events(runner);
  const close = await delegateBoard(runner);
  try {
    const r = runner.start({ ticketId: 1, text: 'DELEGATE Tester: run the suite' });
    const end = await ended(runner, r.id);
    assert.equal(end.status, 'done');
    const root = get(db, 'SELECT * FROM runs WHERE id = ?', r.id);
    assert.match(root.result, /^Delegated to Tester\. Reply: Hello world/);
    assert.deepEqual([root.root_run_id, root.depth, root.parent_run_id], [r.id, 0, null]);
    const child = get(db, 'SELECT * FROM runs WHERE parent_run_id = ?', r.id);
    assert.ok(child, 'child run row');
    assert.deepEqual([child.ticket_id, child.agent_id, child.root_run_id, child.depth, child.task, child.status, child.cwd, child.model], [1, 3, r.id, 1, 'run the suite', 'done', root.cwd, 'haiku']);
    assert.notEqual(child.session_id, root.session_id);
    const rec = JSON.parse(fs.readFileSync(record, 'utf8')); // the child wrote last
    assert.match(rec.prompt, /^# Task from Engineer on ticket #1: Fix the mart\nrun the suite/);
    assert.equal(rec.argv.includes('--resume'), false);
    assert.equal(rec.argv[rec.argv.indexOf('--max-budget-usd') + 1], '0.5'); // the child's own cap, under the chain cap
    const mcp = JSON.parse(fs.readFileSync(`${record}.mcp`, 'utf8'));
    assert.deepEqual(mcp.tools[0].inputSchema.properties.agent.enum, ['Tester']);
    assert.equal(mcp.isError, false);
    // comments: Chris's message, the child's reply (run_id child), the parent's result (run_id root)
    const comments = all(db, 'SELECT author, run_id, body FROM comments WHERE ticket_id = 1 ORDER BY id');
    assert.deepEqual(comments.map((c) => [c.author, c.run_id]), [['you', r.id], ['claude', child.id], ['claude', r.id]]);
    // child events on the root stream: started, then done
    const kids = seen.filter((e) => e.kind === 'child');
    assert.deepEqual(kids.map((e) => [e.run_id, e.child.id, e.child.status, e.child.agent_name]), [[r.id, child.id, 'running', 'Tester'], [r.id, child.id, 'done', 'Tester']]);
    assert.equal(kids[1].child.cost_usd, 0.0123);
    assert.deepEqual(notes.map((n) => n.title), ['Run finished']); // one notification, for the root only
    assert.match(all(db, "SELECT detail FROM ticket_events WHERE ticket_id = 1 AND kind = 'run'").map((e) => e.detail).join('\n'), /Engineer delegated to Tester \(haiku\)/);
    assert.equal(runner.tokens.size, 0, 'tokens dropped when runs end');
  } finally { await close(); }
});

test('refusals: not a report, limits, delegation off; each comes back to the parent as a tool error, not a crash', async () => {
  const { db, runner, record } = setup();
  const close = await delegateBoard(runner);
  try {
    const r = runner.start({ ticketId: 1, text: 'DELEGATE CEO: do it' }); // CEO is not Engineer's report
    await ended(runner, r.id);
    let mcp = JSON.parse(fs.readFileSync(`${record}.mcp`, 'utf8'));
    assert.equal(mcp.isError, true);
    assert.match(mcp.reply, /CEO is not one of your direct reports/);
    assert.equal(get(db, 'SELECT count(*) n FROM runs WHERE parent_run_id = ?', r.id).n, 0);
    // chain budget already used up by the root's own reserved cap (1.5) + nothing: set the cap below it
    run(db, "INSERT INTO settings (key, value) VALUES ('delegate_chain_budget_usd', '1')");
    const r2 = runner.start({ ticketId: 1, text: 'DELEGATE Tester: x' });
    await ended(runner, r2.id);
    mcp = JSON.parse(fs.readFileSync(`${record}.mcp`, 'utf8'));
    assert.match(mcp.reply, /chain budget of \$1 is used up/);
    run(db, "UPDATE settings SET value = '0' WHERE key = 'delegate_chain_budget_usd'");
    // depth: with max depth 1 the root cannot delegate at all, so no tool is attached and the prompt says so
    run(db, "INSERT INTO settings (key, value) VALUES ('delegate_max_depth', '1')");
    const r3 = runner.start({ ticketId: 1, text: 'DELEGATE Tester: x' });
    await ended(runner, r3.id);
    assert.match(get(db, 'SELECT result FROM runs WHERE id = ?', r3.id).result, /no delegate tool/);
    run(db, "UPDATE settings SET value = '3' WHERE key = 'delegate_max_depth'");
    // delegation off
    run(db, "INSERT INTO settings (key, value) VALUES ('delegate_max_children', '0')");
    const r4 = runner.start({ ticketId: 1, text: 'DELEGATE Tester: x' });
    await ended(runner, r4.id);
    assert.match(get(db, 'SELECT result FROM runs WHERE id = ?', r4.id).result, /no delegate tool/);
  } finally { await close(); }
});

test('startChild directly: limits are checked with the parent\'s depth and children; the child budget is capped by the chain', () => {
  const { db, runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    runner.baseUrl = 'http://127.0.0.1:1'; // never called: the fake in slow mode does not delegate
    const root = runner.start({ ticketId: 1, text: 'hold' });
    assert.throws(() => runner.startChild({ parentRunId: root.id, agent: 'tester', task: '' }), /task is empty/);
    assert.throws(() => runner.startChild({ parentRunId: 999, agent: 'Tester', task: 'x' }), /no longer active/);
    run(db, "INSERT INTO settings (key, value) VALUES ('delegate_chain_budget_usd', '2')");
    const c1 = runner.startChild({ parentRunId: root.id, agent: 'tester', task: 'first' }); // case-insensitive name
    assert.deepEqual([c1.agent_name, c1.depth, c1.parent_run_id], ['Tester', 1, root.id]);
    // root reserves 1.5 of the chain's 2, so the child gets min(own 0.5, left 0.5) = 0.5; the next child finds the chain spent
    assert.equal(runner.active.get(c1.id).budget, 0.5);
    assert.throws(() => runner.startChild({ parentRunId: root.id, agent: 'Tester', task: 'second' }), /chain budget/);
    run(db, "UPDATE settings SET value = '0' WHERE key = 'delegate_chain_budget_usd'");
    run(db, "INSERT INTO settings (key, value) VALUES ('delegate_max_children', '2')");
    runner.startChild({ parentRunId: root.id, agent: 'Tester', task: 'second' });
    assert.throws(() => runner.startChild({ parentRunId: root.id, agent: 'Tester', task: 'third' }), /already started 2/);
    assert.deepEqual(runner.runningTicketIds(), [1]);
    assert.equal(runner.activeRunId(1), root.id); // the root, not a child
    assert.deepEqual(runner.runningAgentIds().sort(), [1, 3]);
    runner.stopAll();
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('Stop on the root stops every run in the chain; a parent ending stops its children', async () => {
  const { db, runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    runner.baseUrl = 'http://127.0.0.1:1';
    const root = runner.start({ ticketId: 1, text: 'hold' });
    const c1 = runner.startChild({ parentRunId: root.id, agent: 'Tester', task: 'a' });
    assert.deepEqual(runner.descendants(root.id), [c1.id]);
    runner.stop(root.id);
    const [e1, e2] = await Promise.all([ended(runner, root.id), ended(runner, c1.id)]);
    assert.deepEqual([e1.status, e2.status], ['stopped', 'stopped']);
    assert.equal(get(db, 'SELECT error FROM runs WHERE id = ?', c1.id).error, 'stopped by Chris');
    // parent killed from outside (timeout, crash): the child follows
    const root2 = runner.start({ ticketId: 1, text: 'hold' });
    const c2 = runner.startChild({ parentRunId: root2.id, agent: 'Tester', task: 'b' });
    runner.active.get(root2.id).child.kill('SIGKILL');
    const [f1, f2] = await Promise.all([ended(runner, root2.id), ended(runner, c2.id)]);
    assert.equal(f1.status, 'failed');
    assert.deepEqual([f2.status, get(db, 'SELECT error FROM runs WHERE id = ?', c2.id).error], ['stopped', 'parent run ended']);
    assert.deepEqual(runner.runningTicketIds(), []);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});
```

Add `import http from 'node:http';` to the top of `test/runner.test.js`.

Also in `test/helpers.js` `testCfg()` add `delegatePollMs: 30,` to the returned object.

- [ ] **Step 3: Run to see them fail**

Run: `node --no-warnings --test test/runner.test.js`
Expected: FAIL — `runner.callerFor` / `startChild` / `reportsFor` are not functions.

- [ ] **Step 4: Rewrite `src/runner/runner.js`**

Replace the whole file:

```js
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { get, run as dbRun, all, parseRow, addEvent } from '../db.js';
import { resolveModel } from '../agents.js';
import { getSetting } from '../settings.js';
import { buildArgs } from './args.js';
import { resolveCwd, checkPrompt, UUID } from './policy.js';
import { childEnv } from './claude-bin.js';
import { parseLine, makeLineSplitter } from './stream.js';
import { buildPrompt, buildChildPrompt } from './prompt.js';
import { checkDelegation, childBudget } from './limits.js';
import { writeMcpConfig, removeMcpConfig } from './mcp-config.js';

export const MCP_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mcp-server.js');

// Signal the child's whole process group (it is spawned detached, so it leads one); fall back to the child alone.
export function killTree(child, signal) {
  if (!child) return;
  if (child.pid) { try { process.kill(-child.pid, signal); return; } catch { /* no group (fake spawn) or already gone */ } }
  try { child.kill(signal); } catch { /* already gone */ }
}

export class RunRefused extends Error {}
const refuse = (fn) => { try { return fn(); } catch (e) { throw e instanceof RunRefused ? e : new RunRefused(e.message); } };
const STALE = 'the board stopped while this run was in progress';
const CHILD_SUMMARY = 'SELECT r.id, r.parent_run_id, r.depth, r.model, r.status, r.cost_usd, r.task, r.error, a.name AS agent_name, a.emoji AS agent_emoji FROM runs r LEFT JOIN agents a ON a.id = r.agent_id WHERE r.id = ?';

// Owns every claude child process. One root run per ticket at a time; a root run may start child runs
// (delegation) on the same ticket. Emits 'event' with { run_id, ticket_id, kind: init | tool | text | result |
// end | child, ... } for the SSE stream; child events are emitted under the root run's id.
export class Runner extends EventEmitter {
  constructor({ db, cfg, bin = '', spawnImpl = spawn, notify = () => {}, baseUrl = '' }) {
    super();
    this.setMaxListeners(200);
    this.db = db; this.cfg = cfg; this.binOverride = bin; this.spawnImpl = spawnImpl; this.notify = notify;
    this.baseUrl = baseUrl;   // set by server.js once it is listening; delegation is off until then
    this.active = new Map();  // run id -> state (see #launch)
    this.tokens = new Map();  // delegation token -> run id
    // Runs left 'running' by a crash or a hard quit have no process any more; close them.
    for (const s of all(db, "SELECT id, ticket_id, agent_id FROM runs WHERE status = 'running'")) {
      dbRun(db, "UPDATE runs SET status = 'failed', error = ?, ended_at = datetime('now') WHERE id = ?", STALE, s.id);
      dbRun(db, 'INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, ?, ?, ?, ?)', s.ticket_id, 'system', s.agent_id, s.id, `Run failed: ${STALE}`);
    }
  }

  bin() { return this.binOverride || getSetting(this.db, 'claude_bin'); }
  activeRunId(ticketId) { for (const [id, s] of this.active) if (s.ticketId === ticketId && s.parentId == null) return id; return null; }
  runningTicketIds() { return [...new Set([...this.active.values()].map((s) => s.ticketId))]; }
  runningAgentIds() { return [...new Set([...this.active.values()].map((s) => s.agentId).filter((x) => x != null))]; }
  runsOnTicket(ticketId) { return [...this.active].filter(([, s]) => s.ticketId === ticketId).map(([id]) => id); }
  callerFor(token) { return token ? this.tokens.get(token) ?? null : null; }
  reportsOf(agentId) { return all(this.db, 'SELECT id, name, role, emoji FROM agents WHERE reports_to = ? AND active = 1 ORDER BY name', agentId); }
  reportsFor(runId) { const s = this.active.get(runId); return s ? this.reportsOf(s.agentId) : []; }
  limits() {
    const n = (k) => Number(getSetting(this.db, k)) || 0;
    return { maxDepth: n('delegate_max_depth') || 1, maxChildren: n('delegate_max_children'), chainBudget: n('delegate_chain_budget_usd') };
  }
  canDelegate(depth) { const { maxDepth, maxChildren } = this.limits(); return !!this.baseUrl && maxChildren > 0 && depth + 1 < maxDepth; }
  // Active runs anywhere below runId (children, grandchildren...), from the rows so an ended middle link still connects.
  descendants(runId) {
    const ids = all(this.db, 'WITH RECURSIVE d(id) AS (SELECT id FROM runs WHERE parent_run_id = ? UNION ALL SELECT r.id FROM runs r JOIN d ON r.parent_run_id = d.id) SELECT id FROM d', runId).map((r) => r.id);
    return ids.filter((id) => this.active.has(id));
  }
  // What the chain has spent or reserved: ended runs' cost plus the caps of runs still active.
  chainCost(rootId) {
    const ended = get(this.db, "SELECT COALESCE(SUM(cost_usd), 0) c FROM runs WHERE root_run_id = ? AND status <> 'running'", rootId).c;
    const reserved = [...this.active.values()].filter((s) => s.rootId === rootId).reduce((n, s) => n + (s.budget || 0), 0);
    return Math.round((ended + reserved) * 100) / 100;
  }
  childSummary(runId) { return get(this.db, CHILD_SUMMARY, runId); }
  // NULL inherits (ticket, then agent, then the setting); 0 means explicitly no cap (args.js drops <= 0).
  ownBudget(ticket, agent) {
    const pick = (v) => (v == null ? undefined : v);
    const setting = Number(getSetting(this.db, 'run_budget_usd'));
    return pick(ticket.budget_usd) ?? pick(agent.max_budget_usd) ?? (Number.isFinite(setting) && setting > 0 ? setting : null);
  }

  // A root run, started by Chris from the thread or the card.
  start({ ticketId, agentId = null, text = '' }) {
    const db = this.db;
    const ticket = parseRow(get(db, 'SELECT * FROM tickets WHERE id = ?', ticketId));
    if (!ticket) throw new RunRefused('ticket not found');
    if (this.runsOnTicket(ticketId).length) throw new RunRefused('a run is already in progress for this ticket');
    const aid = agentId ?? ticket.agent_id ?? get(db, "SELECT id FROM agents WHERE name = 'CEO'")?.id ?? null;
    const agent = aid ? parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', aid)) : null;
    if (!agent) throw new RunRefused('pick an agent first');
    const model = ticket.model_override || resolveModel(db, agent.id);
    const gitRoot = getSetting(db, 'git_root') || this.cfg.gitRoot;
    const cwd = refuse(() => resolveCwd({ cwd: ticket.cwd, repo: ticket.repo || agent.default_repo, gitRoot, workspaceRoot: this.cfg.workspaceRoot, ticketId }));
    let previous = get(db, "SELECT id, session_id FROM runs WHERE ticket_id = ? AND agent_id = ? AND session_id <> '' AND status = 'done' AND cwd = ? AND parent_run_id IS NULL ORDER BY id DESC LIMIT 1", ticketId, agent.id, cwd);
    if (previous && !UUID.test(previous.session_id)) previous = null;
    const resume = !!previous;
    const sessionId = resume ? previous.session_id : crypto.randomUUID();
    // First message: the last few comments for context. Resume: only comments added by hand since the previous run.
    const comments = resume
      ? all(db, 'SELECT author, body FROM comments WHERE ticket_id = ? AND run_id IS NULL AND id > (SELECT COALESCE(MAX(id), 0) FROM comments WHERE run_id = ?) ORDER BY id', ticketId, previous.id)
      : all(db, 'SELECT author, body FROM comments WHERE ticket_id = ? ORDER BY id DESC LIMIT 6', ticketId).reverse();
    const reports = this.canDelegate(0) ? this.reportsOf(agent.id) : [];
    const prompt = refuse(() => checkPrompt(buildPrompt({ ticket, agent, text, resume, comments, cwd, reports })));
    return this.#launch({ ticket, agent, model, cwd, prompt, budget: this.ownBudget(ticket, agent), sessionId, resume, parentId: null, rootId: null, depth: 0, task: '', text, reports, delegatedBy: '' });
  }

  // A child run, asked for by a running parent through the delegate tool. Same ticket, same folder, fresh session.
  startChild({ parentRunId, agent: agentName, task }) {
    const db = this.db;
    const parent = this.active.get(parentRunId);
    if (!parent || parent.ended) throw new RunRefused('the delegating run is no longer active');
    const name = String(agentName ?? '').trim();
    const t = String(task ?? '').trim();
    if (!t) throw new RunRefused('task is empty');
    const hit = this.reportsOf(parent.agentId).find((a) => a.name.toLowerCase() === name.toLowerCase());
    if (!hit) throw new RunRefused(`${name || '(blank)'} is not one of your direct reports`);
    const agent = parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', hit.id));
    const { maxDepth, maxChildren, chainBudget } = this.limits();
    const children = get(db, 'SELECT count(*) n FROM runs WHERE parent_run_id = ?', parentRunId).n;
    const chainCost = this.chainCost(parent.rootId);
    const why = checkDelegation({ depth: parent.depth, maxDepth, children, maxChildren, chainCost, chainBudget });
    if (why) throw new RunRefused(why);
    const ticket = parseRow(get(db, 'SELECT * FROM tickets WHERE id = ?', parent.ticketId));
    if (!ticket) throw new RunRefused('ticket not found');
    const parentAgent = get(db, 'SELECT name FROM agents WHERE id = ?', parent.agentId)?.name || 'your manager';
    const depth = parent.depth + 1;
    const reports = this.canDelegate(depth) ? this.reportsOf(agent.id) : [];
    const prompt = refuse(() => checkPrompt(buildChildPrompt({ ticket, agent, parentAgent, task: t, cwd: parent.cwd, reports })));
    // The report's own model and cap: the ticket's overrides are for the root run.
    const budget = childBudget({ own: agent.max_budget_usd ?? (Number(getSetting(db, 'run_budget_usd')) || null), chainBudget, chainCost });
    return this.#launch({ ticket, agent, model: resolveModel(db, agent.id), cwd: parent.cwd, prompt, budget, sessionId: crypto.randomUUID(), resume: false, parentId: parentRunId, rootId: parent.rootId, depth, task: t, text: '', reports, delegatedBy: parentAgent });
  }

  #launch({ ticket, agent, model, cwd, prompt, budget, sessionId, resume, parentId, rootId, depth, task, text, reports, delegatedBy }) {
    const db = this.db;
    const bin = this.bin();
    if (!bin || !fs.existsSync(bin)) throw new RunRefused('claude binary not set or missing: open Settings');
    const token = reports.length ? crypto.randomBytes(24).toString('hex') : '';
    const mcpConfig = token
      ? writeMcpConfig({ dir: path.join(path.resolve(this.cfg.workspaceRoot), '.mcp'), name: sessionId, serverScript: MCP_SERVER, execPath: process.execPath, baseUrl: this.baseUrl, token, pollMs: this.cfg.delegatePollMs || 1500 })
      : '';
    let args;
    try { args = refuse(() => buildArgs({ model, systemPrompt: agent.system_prompt, tools: agent.allowed_tools, budgetUsd: budget, permissionMode: agent.permission_mode, sessionId, resume, mcpConfig })); }
    catch (e) { removeMcpConfig(mcpConfig); throw e; }
    // Only the board's own workspace folders are created; a repo folder must already exist.
    if (cwd.startsWith(path.resolve(this.cfg.workspaceRoot) + path.sep)) fs.mkdirSync(cwd, { recursive: true });
    else if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) { removeMcpConfig(mcpConfig); throw new RunRefused(`repo folder not found: ${cwd}`); }

    const r = dbRun(db, 'INSERT INTO runs (ticket_id, agent_id, parent_run_id, root_run_id, depth, task, session_id, model, status, prompt, cwd) VALUES (?,?,?,?,?,?,?,?,?,?,?)', ticket.id, agent.id, parentId, rootId, depth, task, sessionId, model, 'running', prompt, cwd);
    const runId = Number(r.lastInsertRowid);
    const root = rootId ?? runId;
    if (rootId == null) dbRun(db, 'UPDATE runs SET root_run_id = ? WHERE id = ?', runId, runId);
    if (text.trim()) dbRun(db, 'INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, ?, ?, ?, ?)', ticket.id, 'you', agent.id, runId, text.trim());
    addEvent(db, ticket.id, 'run', parentId != null ? `run #${runId}: ${delegatedBy} delegated to ${agent.name} (${model})` : `run #${runId} started with ${agent.name} (${model})${resume ? ', resuming the session' : ''}`);

    const env = childEnv(process.env);
    let child;
    // detached: the child leads its own process group, so Stop and shutdown can take its tool children (builds, dbt) with it.
    try { child = this.spawnImpl(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true }); }
    catch (e) {
      this.active.set(runId, { ticketId: ticket.id, agentId: agent.id, parentId, rootId: root, depth, budget, token, mcpConfig, ended: false, text: '', stderr: '', result: null });
      if (token) this.tokens.set(token, runId);
      this.finish(runId, { status: 'failed', error: e.message });
      throw e;
    }
    const state = { child, ticketId: ticket.id, agentId: agent.id, parentId, rootId: root, depth, budget, token, mcpConfig, text: '', stderr: '', result: null, ended: false, stopped: false, stopReason: '', timedOut: false };
    this.active.set(runId, state);
    if (token) this.tokens.set(token, runId);
    const emit = (ev) => this.emit('event', { run_id: runId, ticket_id: ticket.id, ...ev });
    if (parentId != null) this.emit('event', { run_id: root, ticket_id: ticket.id, kind: 'child', child: this.childSummary(runId) });
    let timer = null;
    try {
      const onLine = makeLineSplitter((line) => {
        const ev = parseLine(line);
        if (!ev) return;
        if (ev.kind === 'text') state.text += ev.text;
        if (ev.kind === 'result') state.result = ev;
        emit(ev);
      });
      // A spawn that fails late (EMFILE/ENFILE) hands back a child with no stdio and never emits close; the catch below closes the run.
      child.stdout.setEncoding('utf8'); child.stdout.on('data', onLine);
      child.stderr.setEncoding('utf8'); child.stderr.on('data', (c) => { state.stderr = (state.stderr + c).slice(-20000); });
      const minutes = Number(getSetting(db, 'run_timeout_min'));
      timer = minutes > 0 ? setTimeout(() => { state.timedOut = true; killTree(child, 'SIGTERM'); }, minutes * 60000) : null;
      child.on('error', (e) => { if (timer) clearTimeout(timer); this.finish(runId, { status: 'failed', error: e.message }); });
      child.on('close', (code) => {
        onLine.flush();
        if (timer) clearTimeout(timer);
        const res = state.result;
        if (state.stopped) this.finish(runId, { status: 'stopped', error: state.stopReason || 'stopped by Chris', result: state.text, exit_code: code });
        else if (state.timedOut) this.finish(runId, { status: 'failed', error: `timed out after ${minutes} min`, result: state.text, exit_code: code });
        else if (res && res.ok) this.finish(runId, { status: 'done', result: res.text || state.text, cost_usd: res.cost_usd, session_id: UUID.test(String(res.session_id)) ? res.session_id : sessionId, exit_code: code });
        else this.finish(runId, { status: 'failed', error: res?.error || state.stderr.trim().split('\n').slice(-5).join('\n') || `claude exited with code ${code}`, result: state.text, cost_usd: res?.cost_usd ?? null, exit_code: code });
      });
      child.stdin.on('error', () => {}); // the child may exit before reading stdin (e.g. bad binary); the close handler reports it
      child.stdin.end(prompt);
    } catch (e) {
      if (timer) clearTimeout(timer);
      killTree(child, 'SIGKILL');
      this.finish(runId, { status: 'failed', error: `could not start claude: ${e.message}` });
      throw e;
    }
    return { id: runId, ticket_id: ticket.id, agent_id: agent.id, agent_name: agent.name, model, session_id: sessionId, cwd, resume, depth, parent_run_id: parentId };
  }

  finish(runId, { status, result = '', error = '', cost_usd = null, session_id = null, exit_code = null, notify = true }) {
    const state = this.active.get(runId);
    if (!state || state.ended) return;
    state.ended = true;
    this.active.delete(runId);
    if (state.token) this.tokens.delete(state.token);
    removeMcpConfig(state.mcpConfig);
    // Children never outlive their parent: whatever ended this run ends theirs.
    for (const id of this.descendants(runId)) this.stop(id, 'parent run ended');
    const db = this.db;
    let ticketId = state.ticketId;
    try {
      dbRun(db, "UPDATE runs SET status = ?, result = ?, error = ?, cost_usd = ?, exit_code = ?, session_id = COALESCE(?, session_id), ended_at = datetime('now') WHERE id = ?", status, result, error, cost_usd, exit_code, session_id, runId);
      const row = get(db, 'SELECT * FROM runs WHERE id = ?', runId);
      if (!row) { this.emit('event', { run_id: runId, ticket_id: ticketId, kind: 'end', status, error: 'ticket deleted' }); return; }
      ticketId = row.ticket_id;
      const body = status === 'done' ? (result || '(no text)') : `Run ${status}: ${error}${result ? `\n\n${result}` : ''}`;
      dbRun(db, 'INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, ?, ?, ?, ?)', ticketId, status === 'done' ? 'claude' : 'system', row.agent_id, runId, body);
      addEvent(db, ticketId, 'run', `run #${runId} ${status}${cost_usd != null ? ` ($${Number(cost_usd).toFixed(2)})` : ''}`);
      dbRun(db, "UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", ticketId);
    } catch (e) {
      console.error('run finish failed', e);
    }
    this.emit('event', { run_id: runId, ticket_id: ticketId, kind: 'end', status, error, cost_usd });
    if (state.parentId != null) { this.emit('event', { run_id: state.rootId, ticket_id: ticketId, kind: 'child', child: this.childSummary(runId) }); return; } // children do not notify
    if (notify) {
      try {
        const t = get(db, 'SELECT title FROM tickets WHERE id = ?', ticketId);
        this.notify({ title: status === 'done' ? 'Run finished' : `Run ${status}`, body: t?.title || '', ticket_id: ticketId });
      } catch (e) { console.error('run notify failed', e); }
    }
  }

  // Stops a run and everything below it. The reason lands in runs.error.
  stop(runId, reason = 'stopped by Chris') {
    const s = this.active.get(runId);
    if (!s) return false;
    for (const id of this.descendants(runId)) this.stop(id, reason);
    s.stopped = true; s.stopReason = reason;
    killTree(s.child, 'SIGTERM');
    const t = setTimeout(() => { if (!s.ended) killTree(s.child, 'SIGKILL'); }, 5000);
    t.unref?.();
    return true;
  }

  // On quit: kill every child and close its row now, because the process may exit before 'close' fires.
  stopAll({ reason = 'board shut down' } = {}) {
    for (const [id, s] of [...this.active]) {
      s.stopped = true; s.stopReason = reason;
      killTree(s.child, 'SIGTERM');
      killTree(s.child, 'SIGKILL'); // the process exits right after this; nothing waits for a graceful stop
      this.finish(id, { status: 'stopped', error: reason, result: s.text, notify: false });
    }
  }
}
```

Notes for the implementer:
- `childSummary(runId)` is read after the `UPDATE` in `finish`, so the child event carries the final status and cost.
- `finish` for a child emits the `end` event under the child's own id (so a direct stream of a child run still ends) and then a `child` event under the root.
- `start`'s resume query now has `AND parent_run_id IS NULL` so a child session is never resumed by a root run.
- `runsOnTicket` is used by the busy check so a stray child cannot be overlapped by a new root run.

- [ ] **Step 5: Run the runner tests**

Run: `node --no-warnings --test test/runner.test.js`
Expected: PASS. The existing "a run that overruns run_timeout_min" and "stopAll" tests still pass because `stopReason` defaults keep the old error texts. If the "second run resumes" test fails on `--resume`, check the resume query's `parent_run_id IS NULL` clause was added as a condition, not a replacement.

- [ ] **Step 6: Run everything**

Run: `rtk proxy npm test`
Expected: node suite passes (the previous 77 plus 5 new runner tests); vitest 39.

- [ ] **Step 7: Commit**

```bash
git add src/runner/runner.js test/fixtures/fake-claude test/runner.test.js test/helpers.js
git commit -m "feat(slice4): runner starts delegated child runs with tokens, limits, chain stop and child events"
```

---

### Task 6: HTTP delegate routes, thread fields, running agents, delete stops the chain

**Files:**
- Modify: `src/http.js`, `src/api.js`, `test/api.test.js`
- Create: `test/delegate.test.js`

- [ ] **Step 1: Write the failing tests**

Create `test/delegate.test.js` (the end-to-end chain through the real HTTP handler, the real MCP server and the fake claude, two levels deep):

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHandler } from '../src/http.js';
import { streamRun } from '../src/runner/sse.js';
import { all, get, run } from '../src/db.js';
import { testApp, ended } from './helpers.js';

async function serve({ api, runner, db, token = '' }) {
  const server = http.createServer(createHandler({ api, token, onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }), delegateAuth: (t) => runner.callerFor(t) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  runner.baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { base: runner.baseUrl, close: () => new Promise((r) => server.close(r)) };
}

test('two-level delegation over HTTP: CEO -> Engineer -> Tester; thread and stream show the chain; delegate routes need a run token', async () => {
  const { api, db, runner } = testApp();
  // Org: CEO -> Engineer -> Tester (seedAgents has no reporting lines; build a small one)
  const ceo = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id; // any seed agent as the top
  run(db, "INSERT INTO agents (name, role, reports_to, default_model) VALUES ('Engineer', 'Builds it', ?, 'sonnet')", ceo);
  const eng = get(db, 'SELECT id FROM agents WHERE name = ?', 'Engineer').id;
  run(db, "INSERT INTO agents (name, role, reports_to, default_model) VALUES ('Tester', 'Runs tests', ?, 'haiku')", eng);
  const s = await serve({ api, runner, db, token: 'boardtok' });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Chain', area: 'work', agent_id: ceo });
    // the delegate routes refuse the board token and no token
    for (const auth of ['', 'Bearer boardtok']) {
      const res = await fetch(`${s.base}/api/delegate/reports`, { headers: auth ? { authorization: auth } : {} });
      assert.equal(res.status, 401);
    }
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'DELEGATE Engineer: DELEGATE Tester: run it' });
    const finished = ended(runner, r.id); // register before the stream drains, or the end event is missed
    // the root stream carries child events while it runs
    const sse = await fetch(`${s.base}/api/runs/${r.id}/stream?token=boardtok`).then((x) => x.text());
    const childEvents = sse.split('\n\n').filter((b) => b.startsWith('event: child')).map((b) => JSON.parse(b.split('\n')[1].slice(6)).child);
    await finished;
    const runs = all(db, 'SELECT id, agent_id, parent_run_id, root_run_id, depth, task, status FROM runs ORDER BY id');
    assert.equal(runs.length, 3);
    const [root, child, grand] = runs;
    assert.deepEqual([root.depth, child.depth, grand.depth], [0, 1, 2]);
    assert.deepEqual([child.parent_run_id, grand.parent_run_id], [root.id, child.id]);
    assert.ok(runs.every((x) => x.root_run_id === root.id && x.status === 'done'));
    assert.deepEqual([child.task, grand.task], ['DELEGATE Tester: run it', 'run it']);
    assert.ok(childEvents.length >= 2 && childEvents.some((c) => c.id === child.id && c.status === 'done'), JSON.stringify(childEvents));
    assert.ok(childEvents.some((c) => c.id === grand.id), 'grandchild events reach the root stream too');
    // the thread exposes the chain fields
    const thread = await api('GET', `/api/tickets/${t.id}/thread`, {}, {});
    const byId = Object.fromEntries(thread.runs.map((x) => [x.id, x]));
    assert.deepEqual([byId[grand.id].parent_run_id, byId[grand.id].depth, byId[grand.id].agent_name, byId[grand.id].task], [child.id, 2, 'Tester', 'run it']);
    assert.deepEqual(thread.comments.filter((c) => c.author === 'claude').map((c) => c.run_id), [grand.id, child.id, root.id]);
    assert.match(thread.comments.find((c) => c.run_id === root.id).body, /Delegated to Engineer\. Reply: Delegated to Tester\. Reply: Hello world/);
    // a child's status route is only readable by its own parent (the token for a finished run is gone anyway)
    assert.equal(runner.tokens.size, 0);
  } finally { await s.close(); }
});

test('delete ticket stops the whole chain; agents report running; stop route stops children', async () => {
  const { api, db, runner } = testApp();
  const top = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  run(db, "INSERT INTO agents (name, reports_to) VALUES ('Engineer', ?)", top);
  const s = await serve({ api, runner, db });
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Chain', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const c = runner.startChild({ parentRunId: r.id, agent: 'Engineer', task: 'hold too' });
    const agents = await api('GET', '/api/agents', {}, {});
    assert.deepEqual(agents.filter((a) => a.running).map((a) => a.name).sort(), ['Engineer', 'PR Reviewer']);
    const tree = await api('GET', '/api/agents/tree', {}, {});
    const find = (nodes, name) => { for (const n of nodes) { if (n.name === name) return n; const hit = find(n.children, name); if (hit) return hit; } return null; };
    assert.equal(find(tree, 'Engineer').running, true);
    assert.equal((await api('POST', `/api/runs/${r.id}/stop`, {}, {})).stopped, true);
    await Promise.all([ended(runner, r.id), ended(runner, c.id)]);
    assert.deepEqual(all(db, 'SELECT status FROM runs ORDER BY id').map((x) => x.status), ['stopped', 'stopped']);
    const r2 = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const c2 = runner.startChild({ parentRunId: r2.id, agent: 'Engineer', task: 'hold too' });
    await api('DELETE', `/api/tickets/${t.id}`, {}, {});
    const ends = await Promise.all([ended(runner, r2.id), ended(runner, c2.id)]);
    assert.ok(ends.every((e) => e.error === 'ticket deleted'));
    assert.deepEqual(runner.runningTicketIds(), []);
    assert.equal((await api('GET', '/api/agents', {}, {})).some((a) => a.running), false);
  } finally { delete process.env.FAKE_CLAUDE_MODE; await s.close(); }
});
```

In `test/api.test.js`, append:

```js
test('delegate routes: reports, start a child, poll it; refusals are 400', async () => {
  const { api, db, runner } = testApp();
  const top = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  run(db, "INSERT INTO agents (name, role, reports_to) VALUES ('Engineer', 'Builds it', ?)", top);
  runner.baseUrl = 'http://127.0.0.1:1';
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'x', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const token = [...runner.tokens.keys()][0];
    const ctx = { callerRunId: runner.callerFor(token) };
    const reports = await api('GET', '/api/delegate/reports', {}, {}, ctx);
    assert.deepEqual(reports.reports, [{ name: 'Engineer', role: 'Builds it', emoji: '' }]);
    assert.deepEqual([reports.caller.run_id, reports.caller.depth, reports.limits.maxDepth], [r.id, 0, 3]);
    await assert.rejects(api('POST', '/api/delegate/runs', {}, { agent: 'Nobody', task: 'x' }, ctx), /not one of your direct reports/);
    const child = await api('POST', '/api/delegate/runs', {}, { agent: 'Engineer', task: 'go' }, ctx);
    assert.deepEqual([child.agent, child.model], ['Engineer', 'sonnet']);
    const poll = await api('GET', `/api/delegate/runs/${child.id}`, {}, {}, ctx);
    assert.deepEqual([poll.status, poll.ended], ['running', false]);
    await assert.rejects(api('GET', `/api/delegate/runs/${r.id}`, {}, {}, ctx), /not found/); // only its own children
    runner.stopAll();
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});
```

Add `import { run } from '../src/db.js';` next to the existing `get` import in `test/api.test.js` (merge into one import line: `import { get, run } from '../src/db.js';`).

- [ ] **Step 2: Run to see them fail**

Run: `node --no-warnings --test test/delegate.test.js test/api.test.js`
Expected: FAIL — delegate routes 404 / `running` undefined.

- [ ] **Step 3: `src/http.js` — run-token routes**

Change the `createHandler` signature and add the branch before the generic `/api/` block:

```js
export function createHandler({ api, token = '', staticDir = null, onStream = null, delegateAuth = null }) {
```

Inside the `try`, before `if (url.pathname.startsWith('/api/')) {`:

```js
      // Delegation routes: called by the per-run MCP server with that run's token. The board token does not open them.
      if (url.pathname.startsWith('/api/delegate/')) {
        if (!hostAllowed(req)) return send(403, { error: 'forbidden host' });
        if (!originAllowed(req)) return send(403, { error: 'forbidden origin' });
        const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
        const caller = delegateAuth && bearer ? delegateAuth(bearer) : null;
        if (caller == null) return send(401, { error: 'unauthorized' });
        const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
        return send(200, await api(req.method, url.pathname, Object.fromEntries(url.searchParams), body, { callerRunId: caller }));
      }
```

- [ ] **Step 4: `src/api.js` — routes, thread fields, running, delete**

Change the dispatcher at the bottom:

```js
  return async function handle(method, pathname, query, body, ctx = {}) {
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = pathname.match(r.re);
      if (!m) continue;
      return r.handler({ params: m.groups || {}, query, body: body || {}, ctx });
    }
    throw new HttpError(404, `no route ${method} ${pathname}`);
  };
```

Add the delegate routes after `POST /api/runs/:id/stop`:

```js
  // Called by a run's MCP server with that run's token (ctx.callerRunId is set by http.js). Never by the UI.
  on('GET', '/api/delegate/reports', ({ ctx }) => {
    const s = runner.active.get(ctx.callerRunId);
    if (!s) throw new HttpError(410, 'the delegating run has ended');
    const a = get(db, 'SELECT name FROM agents WHERE id = ?', s.agentId);
    return { caller: { run_id: ctx.callerRunId, agent: a?.name || '', depth: s.depth }, reports: runner.reportsOf(s.agentId).map(({ name, role, emoji }) => ({ name, role, emoji })), limits: runner.limits() };
  });
  on('POST', '/api/delegate/runs', ({ ctx, body }) => {
    try { const r = runner.startChild({ parentRunId: ctx.callerRunId, agent: body.agent, task: body.task }); return { id: r.id, agent: r.agent_name, model: r.model, depth: r.depth }; }
    catch (e) {
      if (e instanceof RunRefused) throw new HttpError(400, e.message);
      throw new HttpError(502, `could not start claude: ${e.message}`);
    }
  });
  on('GET', '/api/delegate/runs/:id', ({ ctx, params }) => {
    const r = get(db, 'SELECT id, status, result, error, cost_usd, parent_run_id FROM runs WHERE id = ?', Number(params.id));
    if (!r || r.parent_run_id !== ctx.callerRunId) throw new HttpError(404, 'run not found');
    return { id: r.id, status: r.status, ended: r.status !== 'running', result: r.result, error: r.error, cost_usd: r.cost_usd };
  });
```

Thread route: change the `runs:` query to

```js
      runs: all(db, 'SELECT r.id, r.agent_id, r.parent_run_id, r.root_run_id, r.depth, r.task, r.session_id, r.model, r.status, r.error, r.cost_usd, r.cwd, r.started_at, r.ended_at, a.name AS agent_name, a.emoji AS agent_emoji FROM runs r LEFT JOIN agents a ON a.id = r.agent_id WHERE r.ticket_id = ? ORDER BY r.id DESC', id),
```

Agents: replace the two list/tree routes with

```js
  const withRunning = (rows) => { const running = new Set(runner.runningAgentIds()); return rows.map((a) => ({ ...a, running: running.has(a.id) })); };
  const treeRunning = (nodes) => { const running = new Set(runner.runningAgentIds()); const mark = (n) => ({ ...n, running: running.has(n.id), children: n.children.map(mark) }); return nodes.map(mark); };
  on('GET', '/api/agents', ({ query }) => withRunning(listAgents(db, { all: query.all === '1' || query.all === 'true' })));
  on('GET', '/api/agents/tree', () => treeRunning(agentTree(db)));
```

Delete ticket: replace the two `active` lines with

```js
    for (const rid of runner.runsOnTicket(id)) runner.stop(rid);
```

- [ ] **Step 5: Run the tests**

Run: `rtk proxy npm test`
Expected: node suite passes (previous + 3); vitest 39.

- [ ] **Step 6: Commit**

```bash
git add src/http.js src/api.js test/api.test.js test/delegate.test.js
git commit -m "feat(slice4): run-token delegate routes, chain fields on the thread, running flag on agents"
```

---

### Task 7: Wire the server; README notes for the mechanism

**Files:**
- Modify: `server.js`, `README.md`

- [ ] **Step 1: `server.js`**

Change the `createHandler` call to pass `delegateAuth`, and set `runner.baseUrl` once listening:

```js
const server = http.createServer(createHandler({ api, token: config.token, staticDir, onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }), delegateAuth: (t) => runner.callerFor(t) }));
server.listen(config.port, config.host, () => {
  const { port } = server.address();
  const info = { type: 'listening', host: config.host, port, url: `http://${config.host}:${port}` };
  runner.baseUrl = info.url; // delegation is possible from here on: child MCP servers call back to this address
  console.log(`claude-board on ${info.url}${config.token ? ' (token required)' : ''}`);
  if (process.parentPort) process.parentPort.postMessage(info);
  else console.log('CLAUDE_BOARD_LISTENING ' + JSON.stringify(info));
});
```

- [ ] **Step 2: Smoke it by hand**

Run: `PORT=3299 CLAUDE_BOARD_DB=/tmp/cb-s4.db node --no-warnings server.js & sleep 1; curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3299/api/delegate/reports; kill %1`
Expected: `401` (no run token), server starts clean. Delete `/tmp/cb-s4.db*` afterwards.

- [ ] **Step 3: README**

In `README.md`, after the paragraph starting "Each ticket has a Thread tab", add:

```markdown
**Delegation.** An agent whose org-chart reports are active gets one extra tool in its run, `delegate(agent, task)`, served by a small MCP server the board ships (`src/runner/mcp-server.js`) and attached per run with `--mcp-config` and `--strict-mcp-config`. Calling it starts a child run for that report on the same ticket and folder, with the report's own persona, model, tools and budget; the child's reply comes back as the tool result, and a child can delegate to its own reports. The thread shows the chain nested under the run that asked. Settings cap the depth (`delegate_max_depth`, default 3 levels including the root), children per run (`delegate_max_children`, default 5; 0 turns delegation off) and the chain's total spend (`delegate_chain_budget_usd`, default $10; each child's cap is the smaller of its own and what the chain has left). Stop on the root run stops every run below it; a parent that ends takes its children with it. Because of `--strict-mcp-config`, a delegating run does not see your user-level MCP servers (Atlassian, Slack); leaf runs are unchanged from before. Ticket model and budget overrides apply to the root run only.
```

In "How a run is kept safe" add two bullets:

```markdown
- The delegate tool talks to the board with a per-run token that only allows delegating as that run; the board's own token never reaches a run. Delegate requests are checked against the org chart (direct reports only) and the limits before a child starts.
- The per-run MCP config lives in `workspaces/.mcp/<session>.json` (0600) and is deleted when the run ends.
```

Add to the API line: `GET /api/delegate/reports` · `POST /api/delegate/runs` · `GET /api/delegate/runs/:id` (run token only).

In "Layout" change the `src/runner/` line to: `src/runner/           policy, args, stream parser, prompt, claude-bin, limits, mcp-config, mcp-server, runner, sse`.

Replace the "Opening a slice-1 database migrates it in place…" sentence with: `Opening an older database migrates it in place and first leaves a copy next to it as board.db.pre-v<N>.bak (N = the schema version being applied).`

- [ ] **Step 4: Commit**

```bash
git add server.js README.md
git commit -m "feat(slice4): server passes run-token auth and its address to the runner; README"
```

---

### Task 8: Web — nested delegations in the thread, live children, settings, running badge

**Files:**
- Modify: `web/src/lib/useRunStream.js`, `web/src/lib/useRunStream.test.jsx`, `web/src/pages/board/ThreadPanel.jsx`, `web/src/pages/board/ThreadPanel.test.jsx`, `web/src/pages/Settings.jsx`, `web/src/pages/Settings.test.jsx`, `web/src/pages/agents/AgentCard.jsx`, `web/src/pages/agents/AgentDrawer.jsx`
- Create: `web/src/pages/board/DelegationTree.jsx`, `web/src/pages/board/DelegationTree.test.jsx`

- [ ] **Step 1: Write the failing tests**

Append to `web/src/lib/useRunStream.test.jsx`:

```jsx
test('child events are kept per child id, latest status wins', () => {
  const { result } = renderHook(() => useRunStream(7));
  const es = FakeEventSource.last;
  act(() => es.emit('child', { kind: 'child', child: { id: 11, agent_name: 'Engineer', status: 'running' } }));
  act(() => es.emit('child', { kind: 'child', child: { id: 12, agent_name: 'Tester', status: 'running' } }));
  act(() => es.emit('child', { kind: 'child', child: { id: 11, agent_name: 'Engineer', status: 'done', cost_usd: 0.02 } }));
  expect(result.current.children).toEqual([{ id: 11, agent_name: 'Engineer', status: 'done', cost_usd: 0.02 }, { id: 12, agent_name: 'Tester', status: 'running' }]);
});
```

Create `web/src/pages/board/DelegationTree.test.jsx`:

```jsx
import { render, screen } from '@testing-library/react';
import DelegationTree from './DelegationTree.jsx';

const RUNS = [
  { id: 1, parent_run_id: null, depth: 0, agent_name: 'CEO', model: 'opus', status: 'done' },
  { id: 2, parent_run_id: 1, depth: 1, agent_name: 'Engineer', agent_emoji: '🛠️', model: 'sonnet', status: 'done', cost_usd: 0.03, task: 'Build it' },
  { id: 3, parent_run_id: 2, depth: 2, agent_name: 'Tester', model: 'haiku', status: 'failed', error: 'budget exceeded', task: 'Test it' },
  { id: 4, parent_run_id: 1, depth: 1, agent_name: 'Reviewer', model: 'opus', status: 'running', task: 'Review it' },
];
const COMMENTS = [
  { id: 10, author: 'claude', run_id: 2, body: 'Built, tests green' },
  { id: 11, author: 'system', run_id: 3, body: 'Run failed: budget exceeded' },
];

test('renders children nested under their parent with agent, model, status, cost, task and reply; done ones collapsed, others open', () => {
  render(<DelegationTree parentId={1} runs={RUNS} comments={COMMENTS} />);
  expect(screen.getByText(/🛠️ Engineer/)).toBeTruthy();
  expect(screen.getByText(/sonnet · done · \$0\.03/)).toBeTruthy();
  expect(screen.getByText(/haiku · failed/)).toBeTruthy();
  expect(screen.getByText(/opus · running/)).toBeTruthy();
  // a done child is collapsed: its task and reply sit inside a closed <details> (still in the DOM, so queryable)
  const eng = screen.getByText(/🛠️ Engineer/).closest('details');
  expect(eng.open).toBe(false);
  expect(screen.getByText('Build it')).toBeTruthy();
  expect(screen.getByText('Built, tests green')).toBeTruthy();
  // the failed grandchild sits inside Engineer's block and is open
  const tester = screen.getByText(/haiku · failed/).closest('details');
  expect(eng.contains(tester)).toBe(true);
  expect(tester.open).toBe(true);
  expect(screen.getByText('Run failed: budget exceeded')).toBeTruthy();
});

test('renders nothing when the run has no children', () => {
  const { container } = render(<DelegationTree parentId={3} runs={RUNS} comments={COMMENTS} />);
  expect(container.innerHTML).toBe('');
});
```

In `web/src/pages/board/ThreadPanel.test.jsx` append:

```jsx
test('a finished chain shows the delegations under the root reply; a live child event reloads the thread and lists the child', async () => {
  const chain = {
    comments: [
      { id: 1, author: 'you', body: 'go', agent_name: 'CEO', run_id: 5 },
      { id: 2, author: 'claude', body: 'Engineer did it', agent_name: 'Engineer', agent_emoji: '🛠️', run_id: 6 },
      { id: 3, author: 'claude', body: 'All done.', agent_name: 'CEO', agent_emoji: '🎩', run_id: 5 },
    ],
    runs: [
      { id: 6, parent_run_id: 5, depth: 1, agent_name: 'Engineer', agent_emoji: '🛠️', model: 'sonnet', status: 'done', cost_usd: 0.01, task: 'do it' },
      { id: 5, parent_run_id: null, depth: 0, agent_name: 'CEO', model: 'opus', status: 'done', cost_usd: 0.05 },
    ],
    active_run_id: null,
  };
  const calls = stub(chain);
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  expect(await screen.findByText('All done.')).toBeTruthy();
  // the child's reply is not a top-level comment; it is inside the delegation block of the root reply
  expect(screen.getByText(/1 delegation/)).toBeTruthy();
  // "🛠️ Engineer" also appears as a "Run as" option, so pick the one inside a <details>
  const eng = screen.getAllByText(/🛠️ Engineer/).map((el) => el.closest('details')).find(Boolean);
  expect(eng.open).toBe(false);
  expect(screen.queryByText('Engineer did it')).toBeTruthy(); // present in the DOM, inside the collapsed details
  expect(calls.some(([u]) => u === '/api/tickets/7/thread')).toBe(true);
  // now a live run with a child event
  const live = { ...chain, active_run_id: 9 };
  vi.stubGlobal('fetch', vi.fn(() => ok(live)));
  render(<ToastProvider><ThreadPanel ticketId={8} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findAllByText(/Running/);
  const es = FakeEventSource.last;
  es.emit('child', { kind: 'child', child: { id: 12, agent_name: 'Tester', agent_emoji: '🧪', model: 'haiku', status: 'running', task: 'test it' } });
  expect(await screen.findByText(/🧪 Tester · haiku · running/)).toBeTruthy();
  es.emit('child', { kind: 'child', child: { id: 12, agent_name: 'Tester', agent_emoji: '🧪', model: 'haiku', status: 'done', cost_usd: 0.002, task: 'test it' } });
  await waitFor(() => expect(fetch.mock.calls.filter(([u]) => String(u) === '/api/tickets/8/thread').length).toBeGreaterThanOrEqual(2)); // reloaded when the child ended
});
```

In `web/src/pages/Settings.test.jsx` change `S` to include the three new keys and add assertions to the existing test:

```jsx
const S = { claude_bin: '', default_model: 'sonnet', git_root: '', watcher_sync: '0', run_budget_usd: '2', run_timeout_min: '30', delegate_max_depth: '3', delegate_max_children: '5', delegate_chain_budget_usd: '10' };
```

and before `fireEvent.click(screen.getByText('Save'));`:

```jsx
  expect(screen.getByLabelText(/Delegation depth/).value).toBe('3');
  fireEvent.change(screen.getByLabelText(/Children per run/), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText(/Chain budget/), { target: { value: '4' } });
```

and extend the final `waitFor` predicate with `&& JSON.parse(i.body).delegate_max_children === '2' && JSON.parse(i.body).delegate_chain_budget_usd === '4'`.

- [ ] **Step 2: Run to see them fail**

Run: `cd web && npx vitest run`
Expected: FAIL — `children` undefined on the hook; `DelegationTree.jsx` missing; delegation labels absent.

- [ ] **Step 3: `web/src/lib/useRunStream.js`**

Replace the file:

```js
import { useEffect, useState } from 'react';
import { streamUrl } from '../api.js';

const IDLE = { text: '', tools: [], children: [], status: null, error: '', cost_usd: null };
const upsert = (list, child) => (list.some((c) => c.id === child.id) ? list.map((c) => (c.id === child.id ? { ...c, ...child } : c)) : [...list, child]);

// Follows one run over server-sent events: text so far, tool calls seen, delegated child runs, and how it ended.
export function useRunStream(runId) {
  const [state, setState] = useState(IDLE);
  useEffect(() => {
    if (!runId) { setState(IDLE); return undefined; }
    setState({ ...IDLE, status: 'running' });
    const es = new EventSource(streamUrl(`/api/runs/${runId}/stream`));
    const on = (kind, fn) => es.addEventListener(kind, (e) => fn(JSON.parse(e.data)));
    // A replay (first event after connect or reconnect) restates the text so far; tool calls that follow are re-sent too.
    on('text', (ev) => setState((s) => (ev.replay ? { ...s, text: ev.text, tools: [] } : { ...s, text: s.text + ev.text })));
    on('tool', (ev) => setState((s) => ({ ...s, tools: [...s.tools, ev.name] })));
    on('child', (ev) => setState((s) => ({ ...s, children: upsert(s.children, ev.child) })));
    on('end', (ev) => { setState((s) => ({ ...s, status: ev.status, error: ev.error || '', cost_usd: ev.cost_usd ?? null })); es.close(); });
    es.onerror = () => { if (es.readyState === EventSource.CLOSED) setState((s) => ({ ...s, status: 'failed', error: 'stream lost' })); };
    return () => es.close();
  }, [runId]);
  return state;
}
```

- [ ] **Step 4: `web/src/pages/board/DelegationTree.jsx`**

```jsx
import { Pill } from './Card.jsx';

const label = (r) => `${r.agent_emoji || ''} ${r.agent_name || 'agent'}`.trim();
const status = (r) => `${r.model} · ${r.status}${r.cost_usd != null ? ` · $${Number(r.cost_usd).toFixed(2)}` : ''}`;

// The child runs a run started, nested as collapsible blocks: agent, model, status, cost, the task it was given,
// its reply (the comment its run wrote) and, inside, anything it delegated in turn. Done children start collapsed.
export default function DelegationTree({ parentId, runs, comments, depth = 0 }) {
  const kids = runs.filter((r) => r.parent_run_id === parentId).sort((a, b) => a.id - b.id);
  if (!kids.length) return null;
  const replyOf = (id) => comments.find((c) => c.run_id === id && c.author !== 'you');
  return (
    <ul className={`flex flex-col gap-1 ${depth ? 'ml-3 border-l border-line pl-3' : ''}`}>
      {kids.map((r) => {
        const reply = replyOf(r.id);
        return (
          <li key={r.id}>
            <details open={r.status !== 'done'} className="rounded-lg border border-line bg-panel/60 text-sm">
              <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-2 py-1 text-xs">
                <span className="font-medium text-ink">↳ {label(r)}</span>
                <Pill tone={r.status === 'failed' || r.status === 'stopped' ? 'p1' : r.status === 'running' ? 'work' : 'src'}>{status(r)}</Pill>
              </summary>
              <div className="flex flex-col gap-2 px-3 pb-2">
                {r.task && <div className="text-xs text-muted"><span className="font-medium">Task:</span> <span className="whitespace-pre-wrap">{r.task}</span></div>}
                {reply && <pre className="whitespace-pre-wrap font-sans text-sm">{reply.body}</pre>}
                {!reply && r.status === 'running' && <div className="text-xs text-muted">working…</div>}
                {r.error && !reply && <div className="text-xs text-p1">{r.error}</div>}
                <DelegationTree parentId={r.id} runs={runs} comments={comments} depth={depth + 1} />
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}
```

- [ ] **Step 5: `web/src/pages/board/ThreadPanel.jsx`**

Changes:
1. Import: `import DelegationTree from './DelegationTree.jsx';`
2. Reload the thread when a live child ends. After the existing "When the live run ends" effect add:

```jsx
  // A delegated child finishing writes its reply as a comment; pull it in so the chain fills out while the root still runs.
  const endedChildren = live.children.filter((c) => c.status !== 'running').length;
  useEffect(() => { if (runId && endedChildren) load(); }, [endedChildren, runId, load]);
```

3. Top-level comments only. Replace `const runsById = ...` with:

```jsx
  const runsById = Object.fromEntries(thread.runs.map((r) => [r.id, r]));
  const isChildRun = (id) => id && runsById[id] && runsById[id].parent_run_id != null;
  const topLevel = thread.comments.filter((c) => !isChildRun(c.run_id));
  const childCount = (id) => thread.runs.filter((r) => r.parent_run_id === id).length;
```

and change `{thread.comments.map((c) => {` to `{topLevel.map((c) => {`. Inside the comment `<li>`, after the `<div className="mb-1 ...">…</div>` header and before the `<pre>`, add:

```jsx
              {r && c.author !== 'you' && childCount(r.id) > 0 && (
                <div className="mb-2">
                  <div className="mb-1 text-xs text-muted">{childCount(r.id)} delegation{childCount(r.id) === 1 ? '' : 's'}</div>
                  <DelegationTree parentId={r.id} runs={thread.runs} comments={thread.comments} />
                </div>
              )}
```

Change the empty-state condition `!thread.comments.length` to `!topLevel.length`.

4. Live children in the running box. Inside `{runId && (<div …>` after the `<pre …>{live.text || '…'}</pre>` line add:

```jsx
          {live.children.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1 border-t border-line/60 pt-2 text-xs">
              {live.children.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">↳ {`${c.agent_emoji || ''} ${c.agent_name || 'agent'} · ${c.model || ''} · ${c.status}`.trim()}{c.cost_usd != null ? ` · $${Number(c.cost_usd).toFixed(2)}` : ''}</span>
                  {c.task && <span className="truncate text-muted" title={c.task}>{c.task}</span>}
                </li>
              ))}
            </ul>
          )}
```

- [ ] **Step 6: Settings, AgentCard, AgentDrawer**

`web/src/pages/Settings.jsx`: inside the `grid grid-cols-2` div, after the timeout field add:

```jsx
        <Field id="s-depth" label="Delegation depth (levels incl. the top run, 1–5)"><input id="s-depth" type="number" min="1" max="5" step="1" className="input" value={form.delegate_max_depth} onChange={set('delegate_max_depth')} /></Field>
        <Field id="s-children" label="Children per run (0 = delegation off)"><input id="s-children" type="number" min="0" max="20" step="1" className="input" value={form.delegate_max_children} onChange={set('delegate_max_children')} /></Field>
        <Field id="s-chain" label="Chain budget, USD (blank = no cap)"><input id="s-chain" type="number" min="0" step="0.5" className="input" value={form.delegate_chain_budget_usd} onChange={set('delegate_chain_budget_usd')} /></Field>
```

`web/src/pages/agents/AgentCard.jsx`: in the pills row, after the skills count, add:

```jsx
        {a.running && <Pill tone="work" title="a run is in progress"><span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />running</Pill>}
```

`web/src/pages/agents/AgentDrawer.jsx`: after the `grid grid-cols-2` block (before the "Allowed skills" label) add a read-only line:

```jsx
      {id && (() => { const reps = agents.filter((x) => x.reports_to === id && x.active); return (
        <p className="mb-2 text-xs text-muted">Delegates to: {reps.length ? reps.map((x) => `${x.emoji || ''} ${x.name}`.trim()).join(', ') : 'nobody (no active reports, so no delegate tool in its runs)'}</p>
      ); })()}
```

- [ ] **Step 7: Run the web tests and build**

Run: `cd web && npx vitest run && cd .. && npm run web:build`
Expected: vitest passes (39 + 4 new); build clean.

- [ ] **Step 8: Commit**

```bash
git add web/src
git commit -m "feat(slice4): nested delegations in the thread, live child list, delegation settings, running badge on agents"
```

---

### Task 9: Plan deferrals and whole-slice tidy

**Files:**
- Modify: `docs/superpowers/plans/2026-11-11-slice4-delegation.md` (this file, "Deferred" section at the end), `README.md` if anything in Task 7's text turned out wrong

- [ ] **Step 1: Run the full suite one more time**

Run: `rtk proxy npm test`
Expected: all green; note the real counts for the summary.

- [ ] **Step 2: Fill the "Deferred" section at the end of this plan** with anything the task reviews raised and did not fix, plus the items already listed there.

- [ ] **Step 3: Commit**

```bash
git add docs/superpowers/plans/2026-11-11-slice4-delegation.md README.md
git commit -m "docs(slice4): record deferred items"
```

---

### Task 10: Manual check with the real `claude` (controller)

Not a subagent task. On the 3211 preview server (dev DB, `claude_bin` already set), with every budget small:

1. Settings: `delegate_chain_budget_usd` 0.5, `run_budget_usd` 0.25. Agents: make sure `Engineer` reports to `CEO` and both are active; set Engineer's model to Haiku and CEO's to Haiku for the check.
2. Create a scratch ticket "scratch: delegation (delete me)", agent CEO, no repo.
3. Thread message: "Delegate one task to Engineer: ask them to reply with the word PONG and nothing else. Then report their reply verbatim." Press Run.
4. Expect: the live box shows "1 tool call (mcp__board__delegate)" and a `↳ 🛠️ Engineer · haiku · running` line, then `done`; the root reply quotes PONG; after the end the thread shows "1 delegation" under the CEO's reply with the Engineer's block collapsed; the Agents page shows the running badge on both while live.
5. Stop test: same message but "ask them to run `sleep 60` first"; press Stop while the child is running; expect both rows `stopped` and no `claude` or `sleep` processes left (`pgrep -fl "claude -p|sleep 60"`).
6. Check `data/workspaces/.mcp/` is empty afterwards and `runner.tokens` is empty (restart the server and look at the folder).
7. Delete the scratch ticket and its workspace folder; put the budgets back.

Record cost and outcome in the wrap-up. Then the whole-slice review (opus), merge, relaunch the app (back up the live DB by hand first: the generic backup now does this, but check `board.db.pre-v4.bak` appears), update memory.

---

## Done when

- `rtk proxy npm test` passes (node ≈ 90, vitest ≈ 43; report real counts).
- The fake-claude tests prove: MCP flags only for runs with reports, the delegate tool enum equals the reports, a two-level chain over HTTP with chain fields, every refusal as a tool error, child cap bounded by the chain, Stop and parent-end cascades, delete-ticket stops the chain, tokens dropped and config files removed.
- The manual check (Task 10) succeeded with the real binary: a child run, its reply in the parent's result, nested thread, Stop of a chain.
- README documents delegation and the strict-MCP consequence.

## Deferred (recorded for slice 5+)

- Per-ticket delegation limits (depth / children / chain budget columns on tickets) once the global settings prove too coarse.
- One run per checkout or automatic worktrees: children share the parent's folder on purpose; two tickets on one repo remain the open case from slice 3.
- A `delegate_strict_mcp` switch if an agent with reports needs user-level MCP servers (Atlassian, Slack) in its runs.
- Live streaming of a child's text into the thread (today: status/cost live, reply on completion).
- The MCP server polls every 1.5 s; a long-poll or SSE from the board would be quicker and quieter.
- Resuming after a `stopped` root run (still deferred from slice 3).

## Deferred from the task reviews (2026-11-11)

Fixed during the slice: atomic pre-migration backup (temp file + rename); MCP config always a fresh
0600 file in a 0700 folder; MCP server retries poll errors, bounds the wait (`DELEGATE_MAX_MS`,
default 3 h), returns no tool when there are no reports, adds `NO_PROXY` and polls on fresh
connections (a kept-alive loopback socket stalled ~470 ms per request); runner stores `cwd` on the
run state, keeps the first stop reason, counts a stopped run's cap in the chain spend
(`runs.budget_usd`), never leaks the config file; run-token boundary locked by HTTP tests; the
stream replays child runs on connect; the thread tree keeps what the user opened; a bounded
post-end poll picks up children that finish after the root. Still open:

- `chainCost` counts a run whose spawn failed at its full cap (cost NULL, nothing spent): over-cautious.
- A `running` row left by a board crash is closed as failed at the next start, but until then its
  cap counts toward its chain's budget; nothing resumes or cleans the orphaned detached processes.
- `MCP_TOOL_TIMEOUT` is 185 min when `run_timeout_min` is 0; a longer uncapped child is cut off.
- The delegate call's 502 text can include local paths (binary, `.mcp` folder); harmless locally.
- The `/api/delegate/reports` route reads `runner.active` directly; a `runner.state(runId)` accessor would be cleaner.
- `#launch` takes 15 named parameters; grouping them (`session`, `chain`) would read better.
- Two thread reloads can fire in the same tick when a child and the root end together (harmless).
- A slow thread response for the previous ticket can overwrite the new one after switching tickets
  (pre-existing; the poll widens the window).
- Tool-call counts and tool names are not replayed on SSE connect (slice 3 behaviour), so a page
  opened mid-run shows "Running" without the "N tool calls" badge until the next tool event.
- `checkMcpConfig` does not reject NUL/newline characters in the path (the path is built by the code).
- Standalone `npm start` keeps the token files under `<repo>/data/mcp`; a `git_root` that contains the
  board repo itself (e.g. `~/Developer`) would put them inside a run's reach. Electron (`userData/mcp`)
  and the default `~/Developer/git` are unaffected. Refuse such a `git_root`, or note it in the README.
- Packaged Electron: confirm `process.execPath` inside the server `utilityProcess` runs the MCP server
  with `ELECTRON_RUN_AS_NODE` and without a Dock icon (checked on relaunch after the merge).

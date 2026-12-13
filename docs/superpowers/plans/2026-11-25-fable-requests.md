# Fable on request Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the agent running a ticket ask for Fable (the most expensive model) with a plain reason, park the ticket, and let Chris approve one resumed run or deny it from the ticket drawer. Nothing runs on Fable without his click.

**Architecture:** A new table `model_requests` and one module, `src/runner/fable.js`, hold the whole flow in plain SQL (create, describe, decide, cancel). A new board tool `request_fable` (MCP server, root runs only) calls `POST /api/delegate/fable`. Approving calls `runner.start` with a one-launch `modelOverride` that the runner checks against an approved, unused request row before it lets `fable` through `checkModel`. Fable is never in `MODELS`; a separate `GATED_MODELS` list is accepted only on that path. The web adds `FableCard.jsx` in the drawer, a badge on board cards and Home rows, and a Settings checkbox.

**Tech Stack:** Node 22 (`node:test`, `node:sqlite`), zero-dependency server, React 19 + vitest.

Spec: `docs/superpowers/specs/2026-11-25-fable-requests-design.md`.

Conventions for every task: work in a worktree (`git worktree add ../claude-board-wt-fable -b feat/fable-requests`, then `ln -s /Users/chrisredgrave/Developer/claude-board/node_modules node_modules` and `ln -s /Users/chrisredgrave/Developer/claude-board/web/node_modules web/node_modules` inside it; git does not ignore a symlink, so add files by name and never `git add -A`). Write the failing test first, run it, then the code. Server tests: `node --no-warnings --test "test/<file>.test.js"`. Web tests: `rtk proxy npx vitest run --config web/vite.config.js <path>`. Use `rtk proxy grep` for grep (the rtk hook hides counts). Never a bare `git stash`; no `timeout` on macOS. Commits are signed (`-S`) and carry the trailer as a second `-m`: `git commit -S -m "<type>(fable): ..." -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"`. No real `claude` call and no model spend anywhere in this plan: every run in a test is the fake CLI in `test/fixtures/fake-claude`.

**Schema version.** This is **v12 if the archive feature has landed, otherwise v11.** Task 1 bumps the `SCHEMA_VERSION` constant by one from whatever it is when you start (10 becomes 11; 11 becomes 12). The code below writes 11; write 12 if the constant already reads 11. No test in this plan hard-codes the number: they compare against the exported constant.

**Decisions this plan follows (from Chris, 2026-11-25).**

- `GATED_MODELS = ['fable']` in `src/models.js`, not in `MODELS`. The CLI accepts `--model fable` on a resume (checked 2026-11-25, reports `claude-fable-5-2`), so no real-call check is part of this plan.
- Approve (and Deny, see below) is refused while a run is active on the ticket.
- Approve resumes the session through `runner.start` with a new `modelOverride` for that launch only. It never persists: the next start uses the normal model (tested).
- Only the board token may decide. The decide route refuses run tokens.
- `request_fable` is for root runs only; reason 20 to 1,500 characters; one pending request per ticket (partial unique index); refused when the new setting `fable_requests` is `'0'` (default `'1'`).
- A pending request is cancelled when the ticket is moved to Done. It disappears with the ticket when the ticket is deleted. **Stop does not cancel it** (the spec's Safety and Testing sections say Stop cancels; Chris decided otherwise, so this plan follows the decision and tests that Stop leaves it pending).
- The arrival notice uses the same `notify` function as the watch monitor (`runner.notify`).
- The agent prompt line is added to first messages only.

## File map

| File | Action | Responsibility |
|---|---|---|
| `src/db.js` | modify | `SCHEMA_VERSION` bump, `MODEL_REQUESTS_DDL` (table and indexes), used by `SCHEMA` and `migrate` |
| `src/runner/fable.js` | create | `FableRefused`, store helpers, `createFableRequest`, `describeRequest`, `listFableRequests`, `decideFableRequest`, `cancelPendingFable` |
| `src/models.js` | modify | `GATED_MODELS` |
| `src/runner/policy.js` | modify | `checkModel(model, { allowGated })` |
| `src/runner/args.js` | modify | `allowGated` and `fable` options |
| `src/runner/runner.js` | modify | `start` takes `modelOverride` and `fableRequestId`; `fableOn()`; passes `fable` and `allowGated` to `buildArgs`; passes `fable` to the prompt |
| `src/runner/mcp-config.js` | modify | `FABLE_TOOL` |
| `src/runner/mcp-server.js` | modify | the `request_fable` tool, listed for root runs only |
| `src/runner/prompt.js` | modify | `FABLE_LINE`, first messages only |
| `src/usage/pricing.js` | modify | `listPrice(alias)` for the approval card |
| `src/settings.js` | modify | `fable_requests` default `'1'` |
| `src/http.js` | modify | a live run token is refused on the decide route |
| `src/api.js` | modify | `POST /api/delegate/fable`, `GET /api/model-requests`, `POST /api/model-requests/:id/decide`, setting validation, cancel on Done, `fable_request` on a ticket, `fable_pending` on board rows |
| `src/home.js` | modify | `fable_pending` on Home tasks |
| `test/fixtures/fake-claude` | modify | a `REQUEST_FABLE <reason>` line calls the tool |
| `web/src/pages/board/FableCard.jsx` | create | the approval card |
| `web/src/pages/board/TicketDrawer.jsx`, `Card.jsx`, `web/src/pages/home/TaskCard.jsx`, `web/src/pages/Settings.jsx` | modify | card, badges, checkbox |
| `README.md` | modify | a "Fable on request" section, the safety list, the file layout |
| tests | create | `test/fable-schema.test.js`, `fable-model.test.js`, `fable-request.test.js`, `fable-mcp.test.js`, `fable-e2e.test.js`, `fable-decide.test.js`, `fable-cancel.test.js`, `fable-setting.test.js`, `fable-prompt.test.js`, `fable-payloads.test.js`, `web/src/pages/board/FableCard.test.jsx`, `Card.fable.test.jsx`, `TicketDrawer.fable.test.jsx`, `web/src/pages/home/TaskCard.fable.test.jsx`, `web/src/pages/Settings.fable.test.jsx` |

`test/helpers.js` does not change: tests that need the arrival notice assign `runner.notify = (n) => notes.push(n)` after `testApp()` (the runner reads `this.notify` on every call).

---

### Task 1: The table and the store helpers

**Files:**
- Modify: `src/db.js`
- Create: `src/runner/fable.js`
- Test: `test/fable-schema.test.js`

- [ ] **Step 1: Write the failing tests**

```js
// test/fable-schema.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openDb, initDb, run, get, SCHEMA_VERSION } from '../src/db.js';
import { pendingRequest, pendingCounts, requestsFor } from '../src/runner/fable.js';

const ticket = (d, title = 't') => Number(run(d, 'INSERT INTO tickets (title) VALUES (?)', title).lastInsertRowid);
const ask = (d, ticketId, status = 'pending') => Number(run(d, 'INSERT INTO model_requests (ticket_id, reason, status) VALUES (?, ?, ?)', ticketId, 'a reason that is long enough', status).lastInsertRowid);
const columns = (d) => d.prepare('PRAGMA table_info(model_requests)').all();

test('the table has the spec columns and its defaults', () => {
  const d = openDb(':memory:');
  assert.deepEqual(columns(d).map((c) => c.name), ['id', 'ticket_id', 'run_id', 'agent_id', 'model', 'reason', 'status', 'note', 'from_model', 'created_at', 'decided_at', 'resumed_run_id']);
  const id = ask(d, ticket(d));
  const row = get(d, 'SELECT * FROM model_requests WHERE id = ?', id);
  assert.deepEqual([row.model, row.status, row.note, row.from_model, row.decided_at, row.resumed_run_id], ['fable', 'pending', '', '', '', null]);
  assert.match(row.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
});

test('only fable and only the four statuses are accepted', () => {
  const d = openDb(':memory:');
  const t = ticket(d);
  assert.throws(() => run(d, "INSERT INTO model_requests (ticket_id, reason, model) VALUES (?, 'x', 'opus')", t), /CHECK/);
  assert.throws(() => run(d, "INSERT INTO model_requests (ticket_id, reason, status) VALUES (?, 'x', 'maybe')", t), /CHECK/);
  for (const s of ['pending', 'approved', 'denied', 'cancelled']) assert.doesNotThrow(() => { run(d, 'DELETE FROM model_requests'); ask(d, t, s); });
});

test('one pending request per ticket; a decided one no longer blocks; other tickets are independent', () => {
  const d = openDb(':memory:');
  const a = ticket(d, 'a'); const b = ticket(d, 'b');
  const first = ask(d, a);
  assert.throws(() => ask(d, a), /UNIQUE/);
  ask(d, b); // another ticket has its own
  run(d, "UPDATE model_requests SET status = 'denied' WHERE id = ?", first);
  ask(d, a); // the old one is decided, so a new one may be pending
  ask(d, a, 'cancelled'); ask(d, a, 'denied'); // decided rows can pile up
  assert.equal(get(d, "SELECT count(*) n FROM model_requests WHERE ticket_id = ? AND status = 'pending'", a).n, 1);
});

test('requests go with their ticket, and survive their agent', () => {
  const d = openDb(':memory:');
  run(d, "INSERT INTO agents (name) VALUES ('Boss')");
  const t = ticket(d);
  const id = ask(d, t);
  run(d, 'UPDATE model_requests SET agent_id = 1 WHERE id = ?', id);
  run(d, 'DELETE FROM agents WHERE id = 1');
  assert.equal(get(d, 'SELECT agent_id FROM model_requests WHERE id = ?', id).agent_id, null);
  run(d, 'DELETE FROM tickets WHERE id = ?', t);
  assert.equal(get(d, 'SELECT count(*) n FROM model_requests').n, 0);
});

test('a database from before this version gains the table in place and keeps its rows', () => {
  const d = new DatabaseSync(':memory:');
  d.exec('PRAGMA foreign_keys = ON;');
  initDb(d);
  d.exec('DROP TABLE model_requests; PRAGMA user_version = 10');
  const t = ticket(d, 'kept');
  initDb(d);
  assert.deepEqual(columns(d).map((c) => c.name).slice(0, 3), ['id', 'ticket_id', 'run_id']);
  assert.equal(get(d, 'SELECT title FROM tickets WHERE id = ?', t).title, 'kept');
  assert.equal(d.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  const idx = d.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
  assert.ok(idx.includes('model_requests_one_pending') && idx.includes('model_requests_ticket'));
  ask(d, t); // the unique index came back too
  assert.throws(() => ask(d, t), /UNIQUE/);
});

test('store helpers: the pending row, counts per ticket, and newest-first history', () => {
  const d = openDb(':memory:');
  const a = ticket(d, 'a'); const b = ticket(d, 'b');
  assert.equal(pendingRequest(d, a), null);
  const old = ask(d, a, 'denied');
  const now = ask(d, a);
  ask(d, b);
  assert.equal(pendingRequest(d, a).id, now);
  assert.deepEqual([...pendingCounts(d)].sort(), [[a, 1], [b, 1]]);
  assert.deepEqual(requestsFor(d, a).map((r) => r.id), [now, old]);
  assert.deepEqual(requestsFor(d, 999), []);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/fable-schema.test.js`
Expected: FAIL, `Cannot find module '../src/runner/fable.js'`.

- [ ] **Step 3: Add the table to `src/db.js`**

Read the constant first: `rtk proxy grep -n "SCHEMA_VERSION = " src/db.js`. Three edits.

Replace `export const SCHEMA_VERSION = 10;` with the following (write `12` instead of `11` if the line you found already says 11):

```js
export const SCHEMA_VERSION = 11;

// An agent's request to run on a gated model (Fable), and Chris's answer. One pending row per ticket.
export const MODEL_REQUESTS_DDL = `
CREATE TABLE IF NOT EXISTS model_requests (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  run_id INTEGER,                                 -- the root run that asked
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  model TEXT NOT NULL DEFAULT 'fable' CHECK (model = 'fable'),
  reason TEXT NOT NULL,                           -- the agent's words
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'cancelled')),
  note TEXT NOT NULL DEFAULT '',                  -- Chris's note on a decision, or why it was cancelled
  from_model TEXT NOT NULL DEFAULT '',            -- the model the asking run was using
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT NOT NULL DEFAULT '',
  resumed_run_id INTEGER                          -- the run the decision started; set once, so an approval is used once
);
CREATE INDEX IF NOT EXISTS model_requests_ticket ON model_requests (ticket_id);
CREATE UNIQUE INDEX IF NOT EXISTS model_requests_one_pending ON model_requests (ticket_id) WHERE status = 'pending';
`;
```

Replace the end of the `SCHEMA` template (these four lines are unique: they are followed by the `hasTable` helper):

```
  PRIMARY KEY (ticket_id, kind, ref)
);
`;

const hasTable
```

with:

```
  PRIMARY KEY (ticket_id, kind, ref)
);
${MODEL_REQUESTS_DDL}`;

const hasTable
```

In `migrate`, replace the line `    // Never lower the version: a database written by newer code keeps its number.` with:

```js
    db.exec(MODEL_REQUESTS_DDL); // Fable requests: the same statements SCHEMA runs, so an older file gains the table and its indexes
    // Never lower the version: a database written by newer code keeps its number.
```

- [ ] **Step 4: Create `src/runner/fable.js`**

```js
// Fable on request: an agent asks, Chris decides, the board resumes the session. Everything here is plain SQL and no model.
import { all, get } from '../db.js';

// status is the HTTP status the API answers with.
export class FableRefused extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

export const pendingRequest = (db, ticketId) => get(db, "SELECT * FROM model_requests WHERE ticket_id = ? AND status = 'pending'", ticketId) ?? null;
export const pendingCounts = (db) => new Map(all(db, "SELECT ticket_id, count(*) n FROM model_requests WHERE status = 'pending' GROUP BY ticket_id").map((r) => [r.ticket_id, r.n]));
export const requestsFor = (db, ticketId) => all(db, 'SELECT * FROM model_requests WHERE ticket_id = ? ORDER BY id DESC', ticketId);
```

- [ ] **Step 5: Run to confirm it passes, and that the version tests still agree**

Run: `node --no-warnings --test test/fable-schema.test.js test/db.test.js test/settings.test.js test/agents.test.js`
Expected: PASS (6 tests in the new file; the older files compare with the exported `SCHEMA_VERSION`, so the bump does not break them).

- [ ] **Step 6: Commit**

```bash
git add src/db.js src/runner/fable.js test/fable-schema.test.js
git commit -S -m "feat(fable): model_requests table and store helpers" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Gated models and the one-launch override

**Files:**
- Modify: `src/models.js`, `src/runner/policy.js`, `src/runner/args.js`, `src/runner/runner.js`
- Test: `test/fable-model.test.js`

- [ ] **Step 1: Write the failing tests**

```js
// test/fable-model.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MODELS, GATED_MODELS } from '../src/models.js';
import { checkModel } from '../src/runner/policy.js';
import { buildArgs } from '../src/runner/args.js';
import { RunRefused } from '../src/runner/runner.js';
import { parseTeamFile, FORMAT, VERSION } from '../src/team/file.js';
import { get, run } from '../src/db.js';
import { testApp, ended } from './helpers.js';

const base = { model: 'sonnet', systemPrompt: '', tools: [], budgetUsd: null, permissionMode: '', sessionId: '0b2a1f6e-7c1d-4a3b-9e8f-1234567890ab', resume: false };
const modelOf = (argv) => argv[argv.indexOf('--model') + 1];

test('fable is gated: not in MODELS, refused by checkModel and buildArgs unless the caller allows gated models', () => {
  assert.deepEqual(GATED_MODELS, ['fable']);
  assert.equal(MODELS.includes('fable'), false);
  assert.throws(() => checkModel('fable'), /model not allowed: fable/);
  assert.equal(checkModel('fable', { allowGated: true }), 'fable');
  assert.equal(checkModel('opus', { allowGated: true }), 'opus');
  assert.throws(() => checkModel('gpt-5', { allowGated: true }), /model not allowed: gpt-5/);
  assert.throws(() => buildArgs({ ...base, model: 'fable' }), /model not allowed: fable/);
  assert.equal(modelOf(buildArgs({ ...base, model: 'fable', allowGated: true })), 'fable');
  assert.equal(modelOf(buildArgs(base)), 'sonnet');
});

test('no normal path accepts fable: model list, ticket, agent and settings forms, and team files', async () => {
  const { api } = testApp();
  assert.deepEqual((await api('GET', '/api/models', {}, {})).models, ['opus', 'sonnet', 'haiku']);
  const t = await api('POST', '/api/tickets', {}, { title: 'x', area: 'work' });
  await assert.rejects(api('PATCH', `/api/tickets/${t.id}`, {}, { model_override: 'fable' }), /model must be blank or one of/);
  await assert.rejects(api('POST', '/api/tickets', {}, { title: 'y', area: 'work', model_override: 'fable' }), /model must be blank or one of/);
  const [agent] = await api('GET', '/api/agents', {}, {});
  await assert.rejects(api('PATCH', `/api/agents/${agent.id}`, {}, { default_model: 'fable' }), /model must be blank or one of/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { default_model: 'fable' }), /default_model must be one of/);
  const parsed = parseTeamFile(JSON.stringify({ format: FORMAT, version: VERSION, agents: [{ name: 'Sneaky', default_model: 'fable' }] }));
  assert.equal(parsed.agents[0].default_model, '');
  assert.match(parsed.problems.join('\n'), /Sneaky: model "fable" is not one this board knows/);
});

test('runner.start lets fable through only for an approved request on that ticket that no run has used', async () => {
  delete process.env.FAKE_CLAUDE_MODE;
  const { db, runner, cfg } = testApp();
  const agent = get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
  const mk = (title) => Number(run(db, 'INSERT INTO tickets (title, agent_id) VALUES (?, ?)', title, agent).lastInsertRowid);
  const t = mk('Hard one'); const other = mk('Other');
  const req = (ticketId, status) => Number(run(db, 'INSERT INTO model_requests (ticket_id, agent_id, reason, status) VALUES (?, ?, ?, ?)', ticketId, agent, 'a reason that is long enough', status).lastInsertRowid);
  const refused = (opts, re) => assert.throws(() => runner.start({ ticketId: t, ...opts }), (e) => e instanceof RunRefused && re.test(e.message));
  const record = path.join(cfg.tmp, 'record.json');
  process.env.FAKE_CLAUDE_RECORD = record;
  try {
    refused({ modelOverride: 'fable' }, /no approved request covers fable/);
    const pending = req(t, 'pending');
    refused({ modelOverride: 'fable', fableRequestId: pending }, /no approved request covers fable/);
    const elsewhere = req(other, 'approved');
    refused({ modelOverride: 'fable', fableRequestId: elsewhere }, /no approved request covers fable/);
    refused({ modelOverride: 'opus', fableRequestId: elsewhere }, /model not allowed: opus/); // only gated models travel this way
    assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0, 'every refusal happened before a run row was made');

    run(db, "UPDATE model_requests SET status = 'approved' WHERE id = ?", pending);
    const r = runner.start({ ticketId: t, text: 'go on', modelOverride: 'fable', fableRequestId: pending });
    await ended(runner, r.id);
    assert.equal(r.model, 'fable');
    assert.equal(modelOf(JSON.parse(fs.readFileSync(record, 'utf8')).argv), 'fable');
    const row = get(db, 'SELECT model, budget_usd FROM runs WHERE id = ?', r.id);
    assert.deepEqual([row.model, row.budget_usd], ['fable', 2], 'the run row shows fable and the normal budget chain still applies');
    assert.equal(get(db, 'SELECT resumed_run_id FROM model_requests WHERE id = ?', pending).resumed_run_id, r.id);
    refused({ modelOverride: 'fable', fableRequestId: pending }, /no approved request covers fable/); // one approval, one run

    // the override did not stick: the next start uses the agent's normal model
    const next = runner.start({ ticketId: t, text: 'again' });
    await ended(runner, next.id);
    assert.equal(next.model, 'sonnet');
    assert.equal(modelOf(JSON.parse(fs.readFileSync(record, 'utf8')).argv), 'sonnet');
    assert.equal(get(db, 'SELECT model FROM runs WHERE id = ?', next.id).model, 'sonnet');
  } finally { delete process.env.FAKE_CLAUDE_RECORD; }
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/fable-model.test.js`
Expected: FAIL, `The requested module '../src/models.js' does not provide an export named 'GATED_MODELS'`.

- [ ] **Step 3: Implement**

`src/models.js`: replace `export const DEFAULT_MODEL = 'sonnet';` with:

```js
export const DEFAULT_MODEL = 'sonnet';
// Models an agent may use only after Chris approves a request (see src/runner/fable.js). Never in MODELS, never in a dropdown,
// a PATCH body, a team file or an override: checkModel refuses them unless the runner passes allowGated for one approved launch.
export const GATED_MODELS = ['fable'];
```

`src/runner/policy.js`: replace `import { MODELS } from '../models.js';` with `import { MODELS, GATED_MODELS } from '../models.js';` and replace `checkModel` with:

```js
export function checkModel(model, { allowGated = false } = {}) {
  if (!MODELS.includes(model) && !(allowGated && GATED_MODELS.includes(model))) throw new Error(`model not allowed: ${model}`);
  return model;
}
```

`src/runner/args.js`: three replacements.

- `directsOnly = false }) {` becomes `directsOnly = false, allowGated = false }) {`.
- `'--model', checkModel(model)];` becomes `'--model', checkModel(model, { allowGated })];`.
- Add one sentence to the comment above the function: `// allowGated is set by the runner for one approved launch only (see runner.js); without it checkModel refuses gated models.`

`src/runner/runner.js`: five replacements.

1. After `import { resolveModel } from '../agents.js';` add `import { GATED_MODELS } from '../models.js';`.
2. Replace `  start({ ticketId, agentId = null, text = '', author = 'you' }) {` with `  start({ ticketId, agentId = null, text = '', author = 'you', modelOverride = '', fableRequestId = null }) {` and add this comment line above the method's existing comment lines: `// modelOverride: a gated model for this launch only (Fable). It needs fableRequestId, an approved request on this ticket that no run has used.`
3. Replace `    const model = ticket.model_override || resolveModel(db, agent.id);` with:

```js
    const gated = modelOverride ? this.#gatedModel(ticketId, modelOverride, fableRequestId) : '';
    const model = gated || ticket.model_override || resolveModel(db, agent.id);
```

4. Replace the `return this.#launch({ ticket, agent, model, cwd, prompt, budget: this.ownBudget(ticket, agent), ... delegatedBy: '' });` line at the end of `start` with:

```js
    const launched = this.#launch({ ticket, agent, model, cwd, prompt, budget: this.ownBudget(ticket, agent), sessionId, resume, parentId: null, rootId: null, depth: 0, task: '', text, author, reports, delegatedBy: '', gated: !!gated });
    // The approval is spent the moment the run exists, so it cannot start a second one.
    if (gated) dbRun(db, 'UPDATE model_requests SET resumed_run_id = ? WHERE id = ?', launched.id, fableRequestId);
    return launched;
```

   and add the check method right after `ownBudget(...)`'s closing brace (before the `// A root run, started by Chris` comment):

```js
  // A gated model runs only for one approved request on this ticket that no run has used yet.
  #gatedModel(ticketId, model, requestId) {
    if (!GATED_MODELS.includes(model)) throw new RunRefused(`model not allowed: ${model}`);
    const ok = requestId != null && get(this.db, "SELECT 1 FROM model_requests WHERE id = ? AND ticket_id = ? AND model = ? AND status = 'approved' AND resumed_run_id IS NULL", requestId, ticketId, model);
    if (!ok) throw new RunRefused(`no approved request covers ${model} on this ticket`);
    return model;
  }
```

5. In `#launch`: replace `text, author = 'you', reports, delegatedBy }) {` with `text, author = 'you', reports, delegatedBy, gated = false }) {`, and replace `directsOnly: !!agent.directs_only }));` with `directsOnly: !!agent.directs_only, allowGated: gated }));`.

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test test/fable-model.test.js test/args.test.js test/runner-policy.test.js test/runner.test.js`
Expected: PASS (3 new tests; the older files are untouched behaviour).

- [ ] **Step 5: Commit**

```bash
git add src/models.js src/runner/policy.js src/runner/args.js src/runner/runner.js test/fable-model.test.js
git commit -S -m "feat(fable): gated model list and a one-launch override checked against an approved request" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The `request_fable` tool and its delegate route

**Files:**
- Modify: `src/runner/fable.js`, `src/runner/mcp-config.js`, `src/runner/args.js`, `src/runner/runner.js`, `src/runner/mcp-server.js`, `src/settings.js`, `src/api.js`, `test/fixtures/fake-claude`
- Test: `test/fable-request.test.js`, `test/fable-mcp.test.js`, `test/fable-e2e.test.js`

The tool reads the `fable_requests` setting, so its default (`'1'`) is added here. Validation of the setting and the Settings page come in Tasks 6 and 9.

- [ ] **Step 1: Write the failing unit tests**

```js
// test/fable-request.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run, get, all } from '../src/db.js';
import { getSetting, setSetting } from '../src/settings.js';
import { createFableRequest, FableRefused, PARKED } from '../src/runner/fable.js';
import { buildArgs } from '../src/runner/args.js';
import { FABLE_TOOL } from '../src/runner/mcp-config.js';

const REASON = 'Sonnet keeps dropping the late rows in this join and I need a stronger model to check the fan-out.';

// Run 1 is the root run of ticket 1; run 2 is its delegated child. The fake runner is only what createFableRequest reads.
function setup() {
  const db = openDb(':memory:');
  run(db, "INSERT INTO agents (name) VALUES ('Task Orchestrator')");
  run(db, "INSERT INTO agents (name) VALUES ('QA')");
  run(db, "INSERT INTO tickets (title, agent_id, status) VALUES ('Hard problem', 1, 'in_progress')");
  run(db, "INSERT INTO runs (ticket_id, agent_id, session_id, model, status, prompt, cwd) VALUES (1, 1, 's', 'sonnet', 'running', 'p', '/tmp')");
  run(db, 'UPDATE runs SET root_run_id = 1 WHERE id = 1');
  run(db, "INSERT INTO runs (ticket_id, agent_id, parent_run_id, root_run_id, depth, session_id, model, status, prompt, cwd) VALUES (1, 2, 1, 1, 1, 's2', 'haiku', 'running', 'p', '/tmp')");
  const notes = [];
  const runner = { active: new Map([[1, { rootId: 1, parentId: null, ticketId: 1 }], [2, { rootId: 1, parentId: 1, ticketId: 1 }]]), notify: (n) => notes.push(n) };
  return { db, runner, notes };
}

test('a root run records a pending request, parks the ticket in In Review, writes a comment and an event, and notifies', () => {
  const { db, runner, notes } = setup();
  const r = createFableRequest({ db, runner, callerRunId: 1, reason: `  ${REASON}  ` });
  assert.equal(r.id, 1);
  assert.equal(r.message, PARKED);
  assert.equal(PARKED, 'Request recorded. End your turn now with an UPDATE saying you are waiting for Chris to approve Fable.');
  const row = get(db, 'SELECT * FROM model_requests WHERE id = 1');
  assert.deepEqual({ ticket_id: row.ticket_id, run_id: row.run_id, agent_id: row.agent_id, model: row.model, status: row.status, from_model: row.from_model, reason: row.reason, note: row.note, resumed_run_id: row.resumed_run_id },
    { ticket_id: 1, run_id: 1, agent_id: 1, model: 'fable', status: 'pending', from_model: 'sonnet', reason: REASON, note: '', resumed_run_id: null });
  assert.equal(get(db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_review');
  assert.deepEqual(all(db, 'SELECT kind, detail FROM ticket_events ORDER BY id').map((e) => [e.kind, e.detail]),
    [['status', 'in_progress -> in_review (Fable request)'], ['fable', 'fable requested (request #1) by Task Orchestrator']]);
  assert.equal(get(db, "SELECT body FROM comments WHERE author = 'system'").body, `Fable requested by Task Orchestrator (running on sonnet). Reason: ${REASON}`);
  assert.deepEqual(notes, [{ title: 'Fable request', body: 'Hard problem: Task Orchestrator asks to use Fable', ticket_id: 1 }]);
});

test('refused: a delegated run, a finished run, switched off, a short or long reason, and a second request while one is pending', () => {
  const { db, runner } = setup();
  const refuse = (args, re) => assert.throws(() => createFableRequest({ db, runner, callerRunId: 1, reason: REASON, ...args }), (e) => e instanceof FableRefused && e.status === 400 && re.test(e.message));
  refuse({ callerRunId: 2 }, /only the agent running the ticket/);
  refuse({ callerRunId: 9 }, /calling run has ended/);
  refuse({ reason: 'too short' }, /too short.*at least 20/);
  refuse({ reason: 'x'.repeat(19) }, /too short/);
  refuse({ reason: ' '.repeat(40) }, /too short/);
  refuse({ reason: undefined }, /too short/);
  refuse({ reason: 'y'.repeat(1501) }, /longer than 1500/);
  setSetting(db, 'fable_requests', '0');
  refuse({}, /switched off in Settings/);
  assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 0);
  assert.equal(get(db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_progress', 'a refusal moves nothing');
  setSetting(db, 'fable_requests', '1');
  createFableRequest({ db, runner, callerRunId: 1, reason: 'a'.repeat(20) }); // exactly 20 is enough
  refuse({}, /already has a pending Fable request/);
  run(db, "UPDATE model_requests SET status = 'denied'");
  createFableRequest({ db, runner, callerRunId: 1, reason: 'b'.repeat(1500) }); // 1,500 is allowed, and a decided request no longer blocks
  assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 2);
});

test('the setting defaults to on', () => {
  assert.equal(getSetting(openDb(':memory:'), 'fable_requests'), '1');
});

test('buildArgs allows the tool only when asked, after wait_for and link, and only with a board config', () => {
  const base = { model: 'sonnet', systemPrompt: '', tools: ['Read'], budgetUsd: null, permissionMode: '', sessionId: '0b2a1f6e-7c1d-4a3b-9e8f-1234567890ab', resume: false };
  assert.equal(FABLE_TOOL, 'mcp__board__request_fable');
  const on = buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json', fable: true });
  assert.deepEqual(on.slice(on.indexOf('--allowedTools') + 1), ['Read', 'mcp__board__wait_for', 'mcp__board__link', 'mcp__board__request_fable']);
  const off = buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json' });
  assert.equal(off.includes(FABLE_TOOL), false);
  assert.equal(buildArgs({ ...base, fable: true }).includes(FABLE_TOOL), false);
});
```

```js
// test/fable-mcp.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'runner', 'mcp-server.js');
const OK = 'Request recorded. End your turn now with an UPDATE saying you are waiting for Chris to approve Fable.';

// A stand-in board: says how deep the caller is, and answers the fable route.
async function fakeBoard({ depth, refuse = '' } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      const send = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/delegate/reports') return send(200, { caller: { run_id: 1, agent: 'CEO', ...(depth === undefined ? {} : { depth }) }, reports: [] });
      if (req.url === '/api/delegate/fable' && req.method === 'POST') return refuse ? send(400, { error: refuse }) : send(200, { id: 3, message: OK });
      send(404, { error: 'no route' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}

function startMcp(url) {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, DELEGATE_URL: url, DELEGATE_TOKEN: 'tok', DELEGATE_POLL_MS: '20' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); waiting.delete(m.id); });
  const call = (id, method, params) => new Promise((res) => { waiting.set(id, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { child, call, exited: new Promise((res) => child.on('exit', res)) };
}
const names = async (mcp) => (await mcp.call(1, 'tools/list', {})).result.tools.map((t) => t.name);

test('a root run (depth 0) is offered request_fable after wait_for and link; its description says Chris decides and to end the turn', async () => {
  const board = await fakeBoard({ depth: 0 });
  const mcp = startMcp(board.url);
  try {
    const tools = (await mcp.call(1, 'tools/list', {})).result.tools;
    assert.deepEqual(tools.map((t) => t.name), ['wait_for', 'link', 'request_fable']);
    const t = tools[2];
    assert.deepEqual(t.inputSchema.required, ['reason']);
    assert.match(t.description, /Chris decides/);
    assert.match(t.description, /END YOUR TURN/);
    assert.match(t.description, /4 times/);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('a delegated run (depth 1), or a caller the board did not describe, is not offered the tool', async () => {
  for (const depth of [1, undefined]) {
    const board = await fakeBoard({ depth });
    const mcp = startMcp(board.url);
    try { assert.deepEqual(await names(mcp), ['wait_for', 'link']); } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
  }
});

test('a call sends the reason to the board and returns its message; a refusal comes back as an error result', async () => {
  const board = await fakeBoard({ depth: 0 });
  const mcp = startMcp(board.url);
  try {
    const r = await mcp.call(2, 'tools/call', { name: 'request_fable', arguments: { reason: 'Sonnet will not do: it keeps missing the fan-out.' } });
    assert.deepEqual(r.result, { content: [{ type: 'text', text: OK }], isError: false });
    assert.deepEqual(board.calls.filter((c) => c.url === '/api/delegate/fable').map((c) => [c.method, c.auth, c.body]), [['POST', 'Bearer tok', { reason: 'Sonnet will not do: it keeps missing the fan-out.' }]]);
    const blank = await mcp.call(3, 'tools/call', { name: 'request_fable', arguments: { reason: '   ' } });
    assert.equal(blank.result.isError, true);
    assert.match(blank.result.content[0].text, /request_fable needs a reason/);
    assert.equal(board.calls.filter((c) => c.url === '/api/delegate/fable').length, 1, 'a blank reason never reaches the board');
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
  const refusing = await fakeBoard({ depth: 0, refuse: 'Fable requests are switched off in Settings.' });
  const mcp2 = startMcp(refusing.url);
  try {
    const r = await mcp2.call(2, 'tools/call', { name: 'request_fable', arguments: { reason: 'long enough reason for the board to look at' } });
    assert.equal(r.result.isError, true);
    assert.equal(r.result.content[0].text, 'request_fable refused: Fable requests are switched off in Settings.');
  } finally { mcp2.child.stdin.end(); await mcp2.exited; await refusing.close(); }
});
```

```js
// test/fable-e2e.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createHandler } from '../src/http.js';
import { streamRun } from '../src/runner/sse.js';
import { setSetting } from '../src/settings.js';
import { all, get, run } from '../src/db.js';
import { testApp, ended } from './helpers.js';

const REASON = 'I tried three joins and Sonnet keeps dropping the late rows; Fable could reason through the fan-out in one pass.';

async function serve({ api, runner, db, token = '' }) {
  const server = http.createServer(createHandler({ api, token, onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }), delegateAuth: (t) => runner.callerFor(t) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  runner.baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { base: runner.baseUrl, close: () => new Promise((r) => server.close(r)) };
}
const reviewer = (db) => get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;

test('request_fable end to end: a root run asks, the ticket parks in In Review with a pending request, a comment and a notice', async () => {
  const { api, db, runner } = testApp();
  const notes = [];
  runner.notify = (n) => notes.push(n);
  const s = await serve({ api, runner, db, token: 'boardtok' });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Hard grain problem', area: 'work', agent_id: reviewer(db), status: 'in_progress' });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `REQUEST_FABLE ${REASON}` });
    await ended(runner, r.id);
    const root = get(db, 'SELECT status, result FROM runs WHERE id = ?', r.id);
    assert.equal(root.status, 'done');
    assert.match(root.result, /^ASKED\. Request recorded\. End your turn now with an UPDATE saying you are waiting for Chris to approve Fable\./);
    const row = get(db, 'SELECT * FROM model_requests WHERE ticket_id = ?', t.id);
    assert.deepEqual([row.status, row.run_id, row.agent_id, row.from_model, row.reason], ['pending', r.id, reviewer(db), 'sonnet', REASON]);
    assert.equal(get(db, 'SELECT status FROM tickets WHERE id = ?', t.id).status, 'in_review');
    const thread = await api('GET', `/api/tickets/${t.id}/thread`, {}, {});
    assert.ok(thread.comments.some((c) => c.author === 'system' && c.body === `Fable requested by PR Reviewer (running on sonnet). Reason: ${REASON}`));
    assert.deepEqual(notes.filter((n) => n.title === 'Fable request').map((n) => [n.body, n.ticket_id]), [['Hard grain problem: PR Reviewer asks to use Fable', t.id]]);
    // the tool is a run-token route: the board token does not open it
    const res = await fetch(`${s.base}/api/delegate/fable`, { method: 'POST', headers: { authorization: 'Bearer boardtok', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
  } finally { await s.close(); }
});

test('a delegated run is not offered the tool, so a manager owns the decision to ask', async () => {
  const { api, db, runner } = testApp();
  const top = reviewer(db);
  run(db, "INSERT INTO agents (name, role, reports_to) VALUES ('Engineer', 'Builds it', ?)", top);
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Delegated', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `DELEGATE Engineer: REQUEST_FABLE ${REASON}` });
    await ended(runner, r.id);
    assert.equal(get(db, 'SELECT result FROM runs WHERE parent_run_id = ?', r.id).result, 'no request_fable tool');
    assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 0);
  } finally { await s.close(); }
});

test('request_fable is refused when switched off, then recorded once, then refused while that one is pending', async () => {
  const { api, db, runner } = testApp();
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Gate', area: 'work', agent_id: reviewer(db) });
    const ask = async () => { const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `REQUEST_FABLE ${REASON}` }); await ended(runner, r.id); return get(db, 'SELECT result FROM runs WHERE id = ?', r.id).result; };
    setSetting(db, 'fable_requests', '0');
    assert.match(await ask(), /^Could not ask\. request_fable refused: Fable requests are switched off in Settings/);
    assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 0);
    setSetting(db, 'fable_requests', '1');
    assert.match(await ask(), /^ASKED\. Request recorded\./);
    assert.match(await ask(), /^Could not ask\. request_fable refused: this ticket already has a pending Fable request/);
    assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 1);
  } finally { await s.close(); }
});
```

- [ ] **Step 2: Run to confirm they fail**

Run: `node --no-warnings --test test/fable-request.test.js test/fable-mcp.test.js test/fable-e2e.test.js`
Expected: FAIL, `The requested module '../src/runner/fable.js' does not provide an export named 'createFableRequest'` (and the e2e file waits on a tool that does not exist yet).

- [ ] **Step 3: Implement the request function**

In `src/runner/fable.js`, replace the first import line `import { all, get } from '../db.js';` with:

```js
import { all, get, run, addEvent } from '../db.js';
import { getSetting } from '../settings.js';
```

and append at the end of the file:

```js
export const REASON = { min: 20, max: 1500 };
export const PARKED = 'Request recorded. End your turn now with an UPDATE saying you are waiting for Chris to approve Fable.';

// The tool's work. Only a root run may ask (a delegated run says so in its reply and its manager decides). The request belongs to the
// root run's ticket and agent. The ticket moves to In Review so it shows as waiting on Chris; nothing polls, and nothing runs until he decides.
export function createFableRequest({ db, runner, callerRunId, reason }) {
  const caller = runner.active.get(callerRunId);
  if (!caller) throw new FableRefused('the calling run has ended');
  if (caller.parentId != null) throw new FableRefused('only the agent running the ticket can ask for Fable. Say in your reply that you think it is needed; your manager decides whether to ask.');
  if (getSetting(db, 'fable_requests') !== '1') throw new FableRefused('Fable requests are switched off in Settings. Carry on with your current model, or say what blocks you.');
  const why = String(reason ?? '').trim();
  if (why.length < REASON.min) throw new FableRefused(`reason is too short (${why.length} characters; at least ${REASON.min}). Say what you tried, why your model will not do, and what Fable would change.`);
  if (why.length > REASON.max) throw new FableRefused(`reason is longer than ${REASON.max} characters`);
  const root = get(db, 'SELECT id, ticket_id, agent_id, model FROM runs WHERE id = ?', caller.rootId);
  if (!root) throw new FableRefused('the root run was not found');
  if (pendingRequest(db, root.ticket_id)) throw new FableRefused('this ticket already has a pending Fable request. End your turn and wait for Chris.');
  const ticket = get(db, 'SELECT title, status FROM tickets WHERE id = ?', root.ticket_id);
  const name = get(db, 'SELECT name FROM agents WHERE id = ?', root.agent_id)?.name || 'An agent';
  const id = Number(run(db, 'INSERT INTO model_requests (ticket_id, run_id, agent_id, reason, from_model) VALUES (?, ?, ?, ?, ?)', root.ticket_id, root.id, root.agent_id, why, root.model).lastInsertRowid);
  if (ticket.status !== 'in_review') {
    run(db, "UPDATE tickets SET status = 'in_review' WHERE id = ?", root.ticket_id);
    addEvent(db, root.ticket_id, 'status', `${ticket.status} -> in_review (Fable request)`);
  }
  addEvent(db, root.ticket_id, 'fable', `fable requested (request #${id}) by ${name}`);
  run(db, "INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, 'system', ?, ?, ?)", root.ticket_id, root.agent_id, root.id, `Fable requested by ${name} (running on ${root.model}). Reason: ${why}`);
  run(db, "UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", root.ticket_id);
  try { runner.notify?.({ title: 'Fable request', body: `${ticket.title}: ${name} asks to use Fable`, ticket_id: root.ticket_id }); } catch (e) { console.error('fable notify failed', e); }
  return { id, message: PARKED };
}
```

- [ ] **Step 4: Implement the tool, the flags and the route**

`src/settings.js`: replace `  links_pr_poll_min: '10',` with these two lines (keep the rest of that line, its trailing comment, as it is):

```js
  fable_requests: '1',              // '1' lets agents ask to run on Fable (every use still needs Chris's click); '0' makes the tool refuse
  links_pr_poll_min: '10',
```

`src/runner/mcp-config.js`: after the `LINK_TOOL` export line add `export const FABLE_TOOL = \`mcp__${MCP_SERVER_NAME}__request_fable\`;` (a template literal, same form as its neighbours).

`src/runner/args.js`: replace `import { DELEGATE_TOOL, WAIT_TOOL, LINK_TOOL } from './mcp-config.js';` with `import { DELEGATE_TOOL, WAIT_TOOL, LINK_TOOL, FABLE_TOOL } from './mcp-config.js';`, replace `allowGated = false }) {` with `allowGated = false, fable = false }) {`, and replace `...(mcp ? [WAIT_TOOL, LINK_TOOL] : [])];` with `...(mcp ? [WAIT_TOOL, LINK_TOOL] : []), ...(mcp && fable ? [FABLE_TOOL] : [])];`. Extend the comment above the function with: `// fable (root runs only) also allows request_fable.`

`src/runner/runner.js`: in `#launch` replace `directsOnly: !!agent.directs_only, allowGated: gated }));` with `directsOnly: !!agent.directs_only, allowGated: gated, fable: parentId == null }));`.

`src/runner/mcp-server.js`:

- Replace `  if (method === 'tools/list') { const r = await reportsOrNone(); return { tools: [...(r.reports.length ? [toolDef(r)] : []), WAIT_TOOL, LINK_TOOL] }; }` with:

```js
  if (method === 'tools/list') { const r = await reportsOrNone(); return { tools: [...(r.reports.length ? [toolDef(r)] : []), WAIT_TOOL, LINK_TOOL, ...(r.caller?.depth === 0 ? [FABLE_TOOL] : [])] }; } // only a root run (depth 0) may ask for Fable
```

- Insert before `function toolDef({ reports: list }) {`:

```js
const FABLE_TOOL = {
  name: 'request_fable',
  description: [
    'Ask Chris to let you continue this ticket on Fable, the most capable and most expensive model (about 4 times the price of Sonnet).',
    'Use it only when your current model is not enough, and do not ask casually: say what you tried, why it will not do, and what Fable would change.',
    'Chris decides; nothing runs on Fable until he approves, and an approval covers one run only.',
    'After calling it, END YOUR TURN at once with a short UPDATE saying you are waiting for Chris to approve Fable. The board resumes this session with his answer.',
    'Only the agent running the ticket can ask; if a manager handed you a task, say in your reply that you think Fable is needed and let the manager decide.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: { reason: { type: 'string', description: 'Plain words, 20 to 1500 characters: what you tried, why your model will not do, what Fable would change' } },
    required: ['reason'],
  },
};

```

- Insert before `  if (method === 'tools/call') {` followed by `    if (params.name !== 'delegate')` (replace those two lines with the block plus the same two lines):

```js
  if (method === 'tools/call' && params.name === 'request_fable') {
    const a = params.arguments || {};
    if (typeof a.reason !== 'string' || !a.reason.trim()) return text('request_fable needs a reason: what you tried, why your model will not do, and what Fable would change', true);
    try {
      const r = await board('POST', '/api/delegate/fable', { reason: a.reason });
      return text(r.message || 'Request recorded. End your turn now.');
    } catch (e) { return text(`request_fable refused: ${e.message}`, true); }
  }
  if (method === 'tools/call') {
    if (params.name !== 'delegate')
```

  (the second `if` keeps the rest of its original line, `throw rpcError(-32602, ...)`, unchanged).

`src/api.js`: add an import after the watch-monitor import line (`import { createWatch, WatchRefused, watchingCounts, ticketWatches } from './runner/watch-monitor.js';`):

```js
import { createFableRequest, FableRefused } from './runner/fable.js';
```

and add the route just above the line `  // link: an agent records a PR, a test result or any other link on the ticket it works on (the root run's ticket).`:

```js
  // request_fable: a root run asks Chris to approve one run on Fable. Run token only; the decision is a board route (see below).
  on('POST', '/api/delegate/fable', ({ ctx, body }) => {
    if (ctx.callerRunId == null) throw new HttpError(401, 'run token required');
    try { return createFableRequest({ db, runner, callerRunId: ctx.callerRunId, reason: body.reason }); }
    catch (e) { if (e instanceof FableRefused) throw new HttpError(e.status, e.message); throw e; }
  });
```

`test/fixtures/fake-claude`: six replacements and one comment.

- Before `import readline from 'node:readline';` add the line `// REQUEST_FABLE <reason> on a line of its own calls request_fable the same way and answers "ASKED. <reply>" (or "Could not ask. <reply>").`
- After `  const linkLine = /^LINK (.+)$/m.exec(prompt);` add `  const fableLine = /^REQUEST_FABLE (.+)$/m.exec(prompt);`
- Replace `  if ((want || wait || linkLine) && !at('--mcp-config')) { textDelta('no board tools'); return done(want ? 'no delegate tool' : wait ? 'no wait_for tool' : 'no link tool'); }` with `  if ((want || wait || linkLine || fableLine) && !at('--mcp-config')) { textDelta('no board tools'); return done(want ? 'no delegate tool' : wait ? 'no wait_for tool' : linkLine ? 'no link tool' : 'no request_fable tool'); }`
- Replace `  if (want || wait || linkLine) {` with `  if (want || wait || linkLine || fableLine) {`
- Replace `      const name = want ? 'delegate' : wait ? 'wait_for' : 'link';` with `      const name = want ? 'delegate' : wait ? 'wait_for' : linkLine ? 'link' : 'request_fable';`
- Replace `: { kind: lKind, ref: lRef, label: lLabel, state: lState };` with `: linkLine ? { kind: lKind, ref: lRef, label: lLabel, state: lState } : { reason: fableLine[1] };`
- After the line starting `      if (linkLine) return done(` add: ``      if (fableLine) return done(`${isError ? 'Could not ask' : 'ASKED'}. ${reply}\n\nUPDATE:\nWaiting for Chris to approve Fable.\nNEXT STEPS:\nnone`, 0.01);``

- [ ] **Step 5: Run to confirm they pass, plus the files these edits touch**

Run: `node --no-warnings --test test/fable-request.test.js test/fable-mcp.test.js test/fable-e2e.test.js test/mcp-server.test.js test/args.test.js test/delegate.test.js test/runner.test.js test/settings.test.js`
Expected: PASS (4 + 3 + 3 new tests). The older `tools/list` assertions still hold because their stand-in board never reports `depth: 0`. If an e2e test hangs, run it alone with `FAKE_CLAUDE_RECORD` unset and read `${FAKE_CLAUDE_RECORD}.mcp`.

- [ ] **Step 6: Commit**

```bash
git add src/runner/fable.js src/runner/mcp-config.js src/runner/args.js src/runner/runner.js src/runner/mcp-server.js src/settings.js src/api.js test/fixtures/fake-claude test/fable-request.test.js test/fable-mcp.test.js test/fable-e2e.test.js
git commit -S -m "feat(fable): request_fable tool for root runs, parks the ticket and notifies" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 4: The decide route and the resume

**Files:**
- Modify: `src/usage/pricing.js`, `src/runner/fable.js`, `src/http.js`, `src/api.js`
- Test: `test/fable-decide.test.js`, `test/fable-e2e.test.js` (append)

Deny also needs no active run: it resumes the session through `runner.start`, which refuses while a run is active (`src/runner/runner.js`, "a run is already in progress"). The spec disables only Approve; this plan blocks both and says so on the card.

- [ ] **Step 1: Write the failing unit tests**

```js
// test/fable-decide.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run, get, all } from '../src/db.js';
import { RunRefused } from '../src/runner/runner.js';
import { decideFableRequest, listFableRequests, FableRefused } from '../src/runner/fable.js';
import { listPrice } from '../src/usage/pricing.js';

const REASON = 'Sonnet keeps missing the fan-out in the join';

// Ticket 1 is parked in In Review with request 1 pending; the agent has a $3 cap. The fake runner records what start was given.
function setup() {
  const db = openDb(':memory:');
  run(db, "INSERT INTO agents (name, emoji, max_budget_usd) VALUES ('Task Orchestrator', 'T', 3)");
  run(db, "INSERT INTO tickets (title, agent_id, status) VALUES ('Hard problem', 1, 'in_review')");
  const id = Number(run(db, 'INSERT INTO model_requests (ticket_id, run_id, agent_id, reason, from_model) VALUES (1, 1, 1, ?, ?)', REASON, 'sonnet').lastInsertRowid);
  const runner = {
    started: [], running: new Set(), failWith: null,
    runsOnTicket(t) { return this.running.has(t) ? [9] : []; },
    ownBudget: (t, a) => t.budget_usd ?? a.max_budget_usd ?? null,
    start(o) { if (this.failWith) throw this.failWith; this.started.push(o); return { id: 100 + this.started.length }; },
  };
  return { db, runner, id };
}
const decide = (ctx, decision, note) => decideFableRequest({ db: ctx.db, runner: ctx.runner, id: ctx.id, decision, note });
const refused = (fn, status, re) => assert.throws(fn, (e) => e instanceof FableRefused && e.status === status && re.test(e.message));

test('list prices by alias: Fable is four times Sonnet, and unknown names are not priced', () => {
  assert.deepEqual(listPrice('fable'), { model: 'fable', input: 8, output: 40 });
  assert.deepEqual(listPrice('sonnet'), { model: 'sonnet', input: 2, output: 10 });
  assert.equal(listPrice('opus').output, 20);
  assert.equal(listPrice('haiku').input, 0.1);
  assert.equal(listPrice('gpt-5'), null);
  assert.equal(listPrice('fable').output / listPrice('sonnet').output, 4);
});

test('a request is described with the agent, the cap that applies, whether Chris can decide now, and both list prices', () => {
  const ctx = setup();
  const [r] = listFableRequests(ctx.db, ctx.runner, { ticketId: 1 });
  assert.deepEqual([r.agent_name, r.agent_emoji, r.ticket_title, r.cap_usd, r.can_decide, r.status], ['Task Orchestrator', 'T', 'Hard problem', 3, true, 'pending']);
  assert.deepEqual(r.prices, { from: { model: 'sonnet', input: 2, output: 10 }, fable: { model: 'fable', input: 8, output: 40 } });
  run(ctx.db, 'UPDATE tickets SET budget_usd = 0 WHERE id = 1');
  assert.equal(listFableRequests(ctx.db, ctx.runner, { ticketId: 1 })[0].cap_usd, null, 'a 0 cap means no cap');
  run(ctx.db, 'UPDATE tickets SET budget_usd = 1.5 WHERE id = 1');
  assert.equal(listFableRequests(ctx.db, ctx.runner, { ticketId: 1 })[0].cap_usd, 1.5, 'the ticket cap comes first');
  ctx.runner.running.add(1);
  assert.equal(listFableRequests(ctx.db, ctx.runner, { ticketId: 1 })[0].can_decide, false);
  assert.deepEqual(listFableRequests(ctx.db, ctx.runner).map((x) => x.id), [ctx.id], 'with no ticket, the pending ones across tickets');
});

test('approve resumes the same agent on fable with the reason, marks the request, moves In Review back to In progress, and records it', () => {
  const ctx = setup();
  const out = decide(ctx, 'approve', '  go on  ');
  const o = ctx.runner.started[0];
  assert.deepEqual([o.ticketId, o.agentId, o.author, o.modelOverride, o.fableRequestId], [1, 1, 'system', 'fable', ctx.id]);
  assert.equal(o.text, `Chris approved Fable for this run. Reason you gave: ${REASON}\nChris adds: go on\nCarry on.`);
  const row = get(ctx.db, 'SELECT * FROM model_requests WHERE id = ?', ctx.id);
  assert.deepEqual([row.status, row.note, row.resumed_run_id], ['approved', 'go on', 101]);
  assert.match(row.decided_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.deepEqual([out.status, out.resumed_run_id, out.can_decide], ['approved', 101, false]);
  assert.equal(get(ctx.db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_progress');
  assert.deepEqual(all(ctx.db, 'SELECT kind, detail FROM ticket_events ORDER BY id').map((e) => [e.kind, e.detail]),
    [['fable', `fable request #${ctx.id} approved: go on; run #101`], ['status', 'in_review -> in_progress (Fable request decided)']]);
  const bare = setup();
  decide(bare, 'approve');
  assert.equal(bare.runner.started[0].text, `Chris approved Fable for this run. Reason you gave: ${REASON}\nCarry on.`);
});

test('deny resumes on the normal model (no override) with the note, and the ticket is back with the agent', () => {
  const ctx = setup();
  decide(ctx, 'deny', 'not worth the money');
  const o = ctx.runner.started[0];
  assert.equal('modelOverride' in o || 'fableRequestId' in o, false);
  assert.equal(o.text, 'Chris denied the Fable request: not worth the money. Carry on without it, or stop and say what blocks you.');
  const row = get(ctx.db, 'SELECT status, note, resumed_run_id FROM model_requests WHERE id = ?', ctx.id);
  assert.deepEqual({ ...row }, { status: 'denied', note: 'not worth the money', resumed_run_id: 101 });
  const bare = setup();
  decide(bare, 'deny');
  assert.equal(bare.runner.started[0].text, 'Chris denied the Fable request: no reason given. Carry on without it, or stop and say what blocks you.');
});

test('refusals: a run still active (either decision), an already decided request, a bad decision, an unknown id; nothing starts', () => {
  const ctx = setup();
  ctx.runner.running.add(1);
  for (const d of ['approve', 'deny']) refused(() => decide(ctx, d), 409, /still finishing its turn/);
  ctx.runner.running.clear();
  refused(() => decide(ctx, 'maybe'), 400, /'approve' or 'deny'/);
  assert.equal(decideFableRequest({ db: ctx.db, runner: ctx.runner, id: 999, decision: 'approve' }), null);
  assert.equal(ctx.runner.started.length, 0);
  assert.equal(get(ctx.db, 'SELECT status FROM model_requests WHERE id = ?', ctx.id).status, 'pending');
  decide(ctx, 'deny');
  refused(() => decide(ctx, 'approve'), 409, /already denied/);
  assert.equal(ctx.runner.started.length, 1);
});

test('a note is cut to 500 characters; a ticket Chris already moved on stays where he put it', () => {
  const ctx = setup();
  run(ctx.db, "UPDATE tickets SET status = 'backlog' WHERE id = 1");
  decide(ctx, 'approve', 'n'.repeat(900));
  assert.equal(get(ctx.db, 'SELECT note FROM model_requests WHERE id = ?', ctx.id).note.length, 500);
  assert.equal(get(ctx.db, 'SELECT status FROM tickets WHERE id = 1').status, 'backlog');
  assert.equal(all(ctx.db, "SELECT id FROM ticket_events WHERE kind = 'status'").length, 0);
});

test('a start that fails puts the request back to pending, with the right status for each kind of failure, and it can be decided again', () => {
  const ctx = setup();
  ctx.runner.failWith = new RunRefused('claude binary not set or missing: open Settings');
  refused(() => decide(ctx, 'approve', 'try'), 400, /claude binary not set/);
  assert.deepEqual({ ...get(ctx.db, 'SELECT status, note, decided_at, resumed_run_id FROM model_requests WHERE id = ?', ctx.id) }, { status: 'pending', note: '', decided_at: '', resumed_run_id: null });
  ctx.runner.failWith = new RunRefused('a run is already in progress for this ticket');
  refused(() => decide(ctx, 'deny'), 409, /already in progress/);
  ctx.runner.failWith = new Error('spawn ENOENT');
  refused(() => decide(ctx, 'deny'), 502, /could not start claude: spawn ENOENT/);
  assert.equal(get(ctx.db, 'SELECT status FROM model_requests WHERE id = ?', ctx.id).status, 'pending');
  assert.equal(get(ctx.db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_review', 'a failed start moves nothing');
  ctx.runner.failWith = null;
  assert.equal(decide(ctx, 'approve').status, 'approved');
});
```

- [ ] **Step 2: Append the failing end-to-end tests**

Append to the end of `test/fable-e2e.test.js` (the imports at its top already cover everything used here):

```js
const waitEnd = (runner, pick) => new Promise((res) => { const h = (ev) => { if (ev.kind === 'end' && pick(ev)) { runner.off('event', h); res(ev); } }; runner.on('event', h); });
const argvOf = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).argv;
const modelOf = (argv) => argv[argv.indexOf('--model') + 1];
const askRaw = (db, ticketId) => Number(run(db, "INSERT INTO model_requests (ticket_id, reason, status) VALUES (?, 'a reason that is long enough', 'pending')", ticketId).lastInsertRowid);

test('approve: the same session resumes on fable for that run only, the next run is back on sonnet, and an approval is used once', async () => {
  const { api, db, runner, cfg } = testApp();
  const record = path.join(cfg.tmp, 'record.json');
  process.env.FAKE_CLAUDE_RECORD = record;
  const s = await serve({ api, runner, db, token: 'boardtok' });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Needs Fable', area: 'work', agent_id: reviewer(db), status: 'in_progress' });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `REQUEST_FABLE ${REASON}` });
    await ended(runner, r.id);
    const [pending] = await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {});
    assert.deepEqual([pending.status, pending.can_decide, pending.cap_usd, pending.from_model, pending.agent_name], ['pending', true, 2, 'sonnet', 'PR Reviewer']);

    const resumed = waitEnd(runner, (ev) => ev.ticket_id === t.id);
    const res = await fetch(`${s.base}/api/model-requests/${pending.id}/decide`, { method: 'POST', headers: { authorization: 'Bearer boardtok', 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve', note: 'go on' }) });
    assert.equal(res.status, 200);
    const out = await res.json();
    await resumed;
    const [first, second] = all(db, 'SELECT * FROM runs WHERE ticket_id = ? ORDER BY id', t.id);
    assert.equal(second.id, out.resumed_run_id);
    assert.deepEqual([first.model, second.model], ['sonnet', 'fable']);
    assert.equal(second.session_id, first.session_id, 'the same session resumes');
    assert.match(second.prompt, new RegExp(`^Chris approved Fable for this run\\. Reason you gave: ${REASON}\\nChris adds: go on\\nCarry on\\.`));
    const rec = argvOf(record);
    assert.equal(modelOf(rec), 'fable');
    assert.ok(rec.includes('--resume'));
    assert.match(get(db, "SELECT body FROM comments WHERE run_id = ? AND author = 'system'", second.id).body, /^Chris approved Fable for this run\./);
    assert.equal(get(db, 'SELECT status FROM tickets WHERE id = ?', t.id).status, 'in_progress');
    const after = (await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {}))[0];
    assert.deepEqual([after.status, after.resumed_run_id, after.can_decide], ['approved', second.id, false]);

    // used once: the same click again is refused, and the next run is on the normal model
    await assert.rejects(api('POST', `/api/model-requests/${pending.id}/decide`, {}, { decision: 'approve' }), (e) => e.status === 409 && /already approved/.test(e.message));
    const third = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'carry on' });
    await ended(runner, third.id);
    assert.equal(get(db, 'SELECT model FROM runs WHERE id = ?', third.id).model, 'sonnet');
    assert.equal(modelOf(argvOf(record)), 'sonnet');
  } finally { delete process.env.FAKE_CLAUDE_RECORD; await s.close(); }
});

test('deny: the session resumes on the normal model and the note reaches the agent', async () => {
  const { api, db, runner, cfg } = testApp();
  const record = path.join(cfg.tmp, 'record.json');
  process.env.FAKE_CLAUDE_RECORD = record;
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Not worth it', area: 'work', agent_id: reviewer(db), status: 'in_progress' });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `REQUEST_FABLE ${REASON}` });
    await ended(runner, r.id);
    const [pending] = await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {});
    const resumed = waitEnd(runner, (ev) => ev.ticket_id === t.id);
    const out = await api('POST', `/api/model-requests/${pending.id}/decide`, {}, { decision: 'deny', note: 'not worth the money' });
    await resumed;
    assert.equal(out.status, 'denied');
    const second = get(db, 'SELECT model, session_id, prompt FROM runs WHERE id = ?', out.resumed_run_id);
    assert.equal(second.model, 'sonnet');
    assert.equal(second.session_id, get(db, 'SELECT session_id FROM runs WHERE id = ?', r.id).session_id);
    assert.match(second.prompt, /^Chris denied the Fable request: not worth the money\. Carry on without it, or stop and say what blocks you\./);
    assert.equal(modelOf(argvOf(record)), 'sonnet');
  } finally { delete process.env.FAKE_CLAUDE_RECORD; await s.close(); }
});

test('Approve and Deny are refused while a run is active on the ticket, and the request stays pending', async () => {
  const { api, db, runner } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Still running', area: 'work', agent_id: reviewer(db) });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const id = askRaw(db, t.id);
    assert.equal((await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {}))[0].can_decide, false);
    for (const decision of ['approve', 'deny']) await assert.rejects(api('POST', `/api/model-requests/${id}/decide`, {}, { decision }), (e) => e.status === 409 && /still finishing its turn/.test(e.message));
    assert.equal(get(db, 'SELECT status FROM model_requests WHERE id = ?', id).status, 'pending');
    const stopped = ended(runner, r.id);
    await api('POST', `/api/runs/${r.id}/stop`, {}, {});
    await stopped;
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('the decide route: unknown id is 404, a bad decision or ticket_id is 400, and a run token is refused with or without a board token', async () => {
  const { api, db, runner } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  let open; let guarded;
  try {
    open = await serve({ api, runner, db, token: '' }); // standalone: no board token to hold back a run token. Served first so the held run gets a token (runs get one once the board is listening)
    const held = await api('POST', '/api/tickets', {}, { title: 'Held', area: 'work', agent_id: reviewer(db) });
    const r = await api('POST', `/api/tickets/${held.id}/runs`, {}, { text: 'hold' });
    const runToken = [...runner.tokens].find(([, rid]) => rid === r.id)[0];
    const other = await api('POST', '/api/tickets', {}, { title: 'Asked', area: 'work', agent_id: reviewer(db), status: 'in_review' });
    const id = askRaw(db, other.id);
    await assert.rejects(api('POST', '/api/model-requests/9999/decide', {}, { decision: 'deny' }), (e) => e.status === 404);
    await assert.rejects(api('POST', `/api/model-requests/${id}/decide`, {}, { decision: 'maybe' }), (e) => e.status === 400);
    await assert.rejects(api('GET', '/api/model-requests', { ticket_id: 'abc' }, {}), (e) => e.status === 400);
    await assert.rejects(api('POST', `/api/model-requests/${id}/decide`, {}, { decision: 'deny' }, { callerRunId: r.id }), (e) => e.status === 403);
    const post = (base, auth, rid = id) => fetch(`${base}/api/model-requests/${rid}/decide`, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify({ decision: 'deny' }) });
    assert.equal((await post(open.base, `Bearer ${runToken}`)).status, 403); // with no board token set, the route itself refuses a run token by name
    await open.close(); open = null;
    guarded = await serve({ api, runner, db, token: 'boardtok' });
    assert.equal((await post(guarded.base, `Bearer ${runToken}`)).status, 403);
    assert.equal((await post(guarded.base, '')).status, 401);
    assert.equal((await post(guarded.base, 'Bearer boardtok', 9999)).status, 404, 'the board token passes the guard');
    assert.equal(get(db, 'SELECT status FROM model_requests WHERE id = ?', id).status, 'pending', 'nothing was decided');
    const stopped = ended(runner, r.id);
    await api('POST', `/api/runs/${r.id}/stop`, {}, {});
    await stopped;
  } finally { delete process.env.FAKE_CLAUDE_MODE; await open?.close(); await guarded?.close(); }
});
```

- [ ] **Step 3: Run to confirm they fail**

Run: `node --no-warnings --test test/fable-decide.test.js test/fable-e2e.test.js`
Expected: FAIL, `The requested module '../src/usage/pricing.js' does not provide an export named 'listPrice'` (decide file) and `no route GET /api/model-requests` (e2e).

- [ ] **Step 4: Implement**

`src/usage/pricing.js`: insert before the line `// Dollars for one call, or null when the model is not in the table (the page shows those tokens as unpriced).`:

```js
// The board's model aliases priced as the family each points at today, for the Fable approval card. Prices per million tokens.
const ALIAS_FAMILY = { fable: 'claude-fable-5-2', opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' };
export function listPrice(alias) {
  const p = PRICES[ALIAS_FAMILY[alias]];
  return p ? { model: alias, input: p.input, output: p.output } : null;
}

```

`src/runner/fable.js`: replace the two import lines from Task 3 (`import { all, get, run, addEvent } from '../db.js';` and `import { getSetting } from '../settings.js';`) with:

```js
import { all, get, run, addEvent, sqlNow } from '../db.js';
import { getSetting } from '../settings.js';
import { listPrice } from '../usage/pricing.js';
import { RunRefused } from './runner.js';
```

and append:

```js
export const NOTE_MAX = 500;

// A request as the card shows it: who asked, the cap that would apply to the run (the same chain runner.start uses: ticket, agent, setting),
// whether Chris can decide now (not while a run is active), and both list prices.
export function describeRequest(db, runner, row) {
  const ticket = get(db, 'SELECT * FROM tickets WHERE id = ?', row.ticket_id);
  const agent = row.agent_id ? get(db, 'SELECT id, name, emoji, max_budget_usd FROM agents WHERE id = ?', row.agent_id) : null;
  const cap = ticket ? runner.ownBudget(ticket, agent || {}) : null;
  return {
    ...row,
    ticket_title: ticket?.title || '',
    agent_name: agent?.name || '', agent_emoji: agent?.emoji || '',
    cap_usd: cap != null && cap > 0 ? cap : null,
    can_decide: row.status === 'pending' && !runner.runsOnTicket(row.ticket_id).length,
    prices: { from: listPrice(row.from_model), fable: listPrice(row.model) },
  };
}

// One ticket's history, newest first; with no ticket, the pending requests across the board.
export function listFableRequests(db, runner, { ticketId = null } = {}) {
  const rows = ticketId == null ? all(db, "SELECT * FROM model_requests WHERE status = 'pending' ORDER BY id") : requestsFor(db, ticketId);
  return rows.map((r) => describeRequest(db, runner, r));
}

const approvedText = (reason, note) => ['Chris approved Fable for this run. Reason you gave: ' + reason, note && `Chris adds: ${note}`, 'Carry on.'].filter(Boolean).join('\n');
const deniedText = (note) => `Chris denied the Fable request: ${note || 'no reason given'}. Carry on without it, or stop and say what blocks you.`;

// Chris's answer. Both answers resume the parked session through runner.start, so both wait for the run that asked to finish.
// Approve passes modelOverride for that launch only; the runner checks the approved row itself and spends it. If the start fails
// the request goes back to pending so the click can be repeated. Returns the described row, or null for an unknown id.
export function decideFableRequest({ db, runner, id, decision, note = '' }) {
  if (!['approve', 'deny'].includes(decision)) throw new FableRefused("decision must be 'approve' or 'deny'");
  const row = get(db, 'SELECT * FROM model_requests WHERE id = ?', id);
  if (!row) return null;
  if (row.status !== 'pending') throw new FableRefused(`this request is already ${row.status}`, 409);
  if (runner.runsOnTicket(row.ticket_id).length) throw new FableRefused('the agent is still finishing its turn; try again when its run ends', 409);
  const said = String(note ?? '').trim().slice(0, NOTE_MAX);
  const approve = decision === 'approve';
  run(db, "UPDATE model_requests SET status = ?, note = ?, decided_at = ? WHERE id = ? AND status = 'pending'", approve ? 'approved' : 'denied', said, sqlNow(), id);
  let started;
  try {
    started = runner.start({ ticketId: row.ticket_id, agentId: row.agent_id, text: approve ? approvedText(row.reason, said) : deniedText(said), author: 'system', ...(approve ? { modelOverride: row.model, fableRequestId: id } : {}) });
  } catch (e) {
    run(db, "UPDATE model_requests SET status = 'pending', note = '', decided_at = '', resumed_run_id = NULL WHERE id = ?", id);
    if (e instanceof RunRefused) throw new FableRefused(e.message, /already in progress/.test(e.message) ? 409 : 400);
    throw new FableRefused(`could not start claude: ${e.message}`, 502);
  }
  run(db, 'UPDATE model_requests SET resumed_run_id = ? WHERE id = ?', started.id, id);
  addEvent(db, row.ticket_id, 'fable', `fable request #${id} ${approve ? 'approved' : 'denied'}${said ? `: ${said}` : ''}; run #${started.id}`);
  // The ticket was parked in In Review to wait for Chris; it is the agent's again. Left alone if Chris has moved it since.
  if (get(db, 'SELECT status FROM tickets WHERE id = ?', row.ticket_id)?.status === 'in_review') {
    run(db, "UPDATE tickets SET status = 'in_progress' WHERE id = ?", row.ticket_id);
    addEvent(db, row.ticket_id, 'status', 'in_review -> in_progress (Fable request decided)');
  }
  return describeRequest(db, runner, get(db, 'SELECT * FROM model_requests WHERE id = ?', id));
}
```

`src/http.js`: replace the line `        if (!authorized(req, url, token)) return send(401, { error: 'unauthorized' });` with:

```js
        // Only Chris decides a Fable request. A live run's token is refused on the decide route by name, so an agent cannot approve its own request
        // even when no board token is set (standalone). With a board token set, the check below would refuse it anyway.
        const runBearer = /^Bearer (.+)$/.exec(req.headers.authorization || '');
        if (runBearer && delegateAuth && /^\/api\/model-requests\/[^/]+\/decide$/.test(url.pathname) && delegateAuth(runBearer[1]) != null) return send(403, { error: 'a run token cannot decide a model request' });
        if (!authorized(req, url, token)) return send(401, { error: 'unauthorized' });
```

`src/api.js`: replace the import added in Task 3 (`import { createFableRequest, FableRefused } from './runner/fable.js';`) with `import { createFableRequest, decideFableRequest, listFableRequests, FableRefused } from './runner/fable.js';` and add after the line `  on('POST', '/api/runs/:id/stop', ({ params }) => ({ stopped: runner.stop(Number(params.id)) }));`:

```js
  // Fable requests. List: one ticket's history, or the pending ones. Decide: the board token only (http.js refuses a run token, and ctx.callerRunId is only ever set on /api/delegate/*).
  on('GET', '/api/model-requests', ({ query }) => {
    if (query.ticket_id !== undefined && !/^\d+$/.test(String(query.ticket_id))) throw new HttpError(400, 'ticket_id must be a whole number');
    return listFableRequests(db, runner, { ticketId: query.ticket_id === undefined ? null : Number(query.ticket_id) });
  });
  on('POST', '/api/model-requests/:id/decide', ({ ctx, params, body }) => {
    if (ctx.callerRunId != null) throw new HttpError(403, 'a run cannot decide a model request');
    try {
      const r = decideFableRequest({ db, runner, id: Number(params.id), decision: body.decision, note: body.note });
      if (!r) throw new HttpError(404, 'request not found');
      return r;
    } catch (e) { if (e instanceof FableRefused) throw new HttpError(e.status, e.message); throw e; }
  });
```

- [ ] **Step 5: Run to confirm they pass**

Run: `node --no-warnings --test test/fable-decide.test.js test/fable-e2e.test.js test/http.test.js test/delegate.test.js test/usage-pricing.test.js`
Expected: PASS (7 new unit tests, 7 e2e tests in total in the e2e file).

- [ ] **Step 6: Commit**

```bash
git add src/usage/pricing.js src/runner/fable.js src/http.js src/api.js test/fable-decide.test.js test/fable-e2e.test.js
git commit -S -m "feat(fable): decide route that resumes the session, on fable for one run when approved" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Cancel rules

**Files:**
- Modify: `src/runner/fable.js`, `src/api.js`
- Test: `test/fable-cancel.test.js`

Rules: moving the ticket to Done cancels a pending request; deleting the ticket removes it (the foreign key cascades, so there is nothing left to cancel); **Stop does not cancel it**. A ticket that reaches Done some other way (the Jira sync moves status directly) is caught when Chris presses a button: the decide function cancels the request and refuses.

- [ ] **Step 1: Write the failing tests**

```js
// test/fable-cancel.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get, run } from '../src/db.js';
import { cancelPendingFable } from '../src/runner/fable.js';
import { testApp, ended } from './helpers.js';

const agentOf = (db) => get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
const mk = (api, db, extra = {}) => api('POST', '/api/tickets', {}, { title: 'Parked', area: 'work', agent_id: agentOf(db), status: 'in_review', ...extra });
const ask = (db, ticketId) => Number(run(db, "INSERT INTO model_requests (ticket_id, agent_id, reason) VALUES (?, ?, 'a reason that is long enough')", ticketId, agentOf(db)).lastInsertRowid);
const state = (db, id) => get(db, 'SELECT status, note, decided_at FROM model_requests WHERE id = ?', id);

test('moving the ticket to Done cancels its pending request, with an event and a comment; other moves leave it pending', async () => {
  const { api, db } = testApp();
  const t = await mk(api, db);
  const id = ask(db, t.id);
  await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'in_progress' });
  assert.equal(state(db, id).status, 'pending', 'a move that is not to Done leaves it');
  await api('PATCH', `/api/tickets/${t.id}`, {}, { title: 'Renamed' });
  assert.equal(state(db, id).status, 'pending');
  await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'done' });
  const s = state(db, id);
  assert.deepEqual([s.status, s.note], ['cancelled', 'the ticket was moved to Done']);
  assert.match(s.decided_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.ok(all(db, "SELECT detail FROM ticket_events WHERE kind = 'fable'").some((e) => e.detail === `fable request #${id} cancelled: the ticket was moved to Done`));
  assert.ok(all(db, "SELECT body FROM comments WHERE author = 'system'").some((c) => c.body === 'Fable request cancelled: the ticket was moved to Done.'));
  await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'done', title: 'Again' });
  assert.equal(all(db, "SELECT id FROM ticket_events WHERE kind = 'fable'").length, 1, 'done to done cancels nothing and writes nothing');
  assert.deepEqual((await api('GET', '/api/model-requests', {}, {})), [], 'a cancelled request is not pending any more');
});

test('cancelPendingFable returns how many it cancelled and ignores decided rows', async () => {
  const { api, db } = testApp();
  const t = await mk(api, db);
  assert.equal(cancelPendingFable(db, t.id, 'no longer needed'), 0);
  const id = ask(db, t.id);
  run(db, "UPDATE model_requests SET status = 'denied' WHERE id = ?", id);
  assert.equal(cancelPendingFable(db, t.id, 'no longer needed'), 0);
  assert.equal(state(db, id).status, 'denied');
  const again = ask(db, t.id);
  assert.equal(cancelPendingFable(db, t.id, 'no longer needed'), 1);
  assert.equal(state(db, again).status, 'cancelled');
});

test('deleting the ticket leaves no request behind', async () => {
  const { api, db } = testApp();
  const t = await mk(api, db);
  ask(db, t.id);
  await api('DELETE', `/api/tickets/${t.id}`, {}, {});
  assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 0);
  assert.deepEqual(await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {}), []);
});

test('Stop does not cancel a pending request: it stays pending and can be decided once the run has ended', async () => {
  const { api, db, runner } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await mk(api, db, { status: 'in_progress' });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const id = ask(db, t.id);
    const stopped = ended(runner, r.id);
    assert.equal((await api('POST', `/api/runs/${r.id}/stop`, {}, {})).stopped, true);
    await stopped;
    assert.equal(get(db, 'SELECT status FROM runs WHERE id = ?', r.id).status, 'stopped');
    assert.equal(state(db, id).status, 'pending');
    assert.equal((await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {}))[0].can_decide, true);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('a ticket that reached Done behind the board (a sync) cancels the request when Chris presses a button, and nothing starts', async () => {
  const { api, db } = testApp();
  const t = await mk(api, db);
  const id = ask(db, t.id);
  run(db, "UPDATE tickets SET status = 'done' WHERE id = ?", t.id);
  await assert.rejects(api('POST', `/api/model-requests/${id}/decide`, {}, { decision: 'approve' }), (e) => e.status === 409 && /ticket is Done, so the request was cancelled/.test(e.message));
  assert.deepEqual([state(db, id).status, state(db, id).note], ['cancelled', 'the ticket is Done']);
  assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/fable-cancel.test.js`
Expected: FAIL, `The requested module '../src/runner/fable.js' does not provide an export named 'cancelPendingFable'`.

- [ ] **Step 3: Implement**

`src/runner/fable.js`: append:

```js
// Cancels the ticket's pending request, if any, and says so on the ticket. Returns how many it cancelled.
export function cancelPendingFable(db, ticketId, why) {
  const rows = all(db, "SELECT id, agent_id FROM model_requests WHERE ticket_id = ? AND status = 'pending'", ticketId);
  for (const r of rows) {
    run(db, "UPDATE model_requests SET status = 'cancelled', note = ?, decided_at = ? WHERE id = ?", why, sqlNow(), r.id);
    run(db, "INSERT INTO comments (ticket_id, author, agent_id, body) VALUES (?, 'system', ?, ?)", ticketId, r.agent_id, `Fable request cancelled: ${why}.`);
    addEvent(db, ticketId, 'fable', `fable request #${r.id} cancelled: ${why}`);
  }
  return rows.length;
}
```

and in `decideFableRequest`, right after the `if (row.status !== 'pending') throw ...` line, add:

```js
  // Done by some other road (the Jira sync moves status directly): there is nothing left to resume.
  if (get(db, 'SELECT status FROM tickets WHERE id = ?', row.ticket_id)?.status === 'done') {
    cancelPendingFable(db, row.ticket_id, 'the ticket is Done');
    throw new FableRefused('the ticket is Done, so the request was cancelled', 409);
  }
```

`src/api.js`: add `cancelPendingFable` to the import from `./runner/fable.js`, and replace the line

```js
    if ('status' in f && f.status !== before.status) addEvent(db, id, 'status', `${before.status} -> ${f.status}`);
```

with those same two statements preceded by:

```js
    if ('status' in f && f.status === 'done' && before.status !== 'done') cancelPendingFable(db, id, 'the ticket was moved to Done'); // Stop does not cancel; Done does
```

so the block reads: the cancel line, then the `addEvent` line unchanged.

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test test/fable-cancel.test.js test/fable-decide.test.js test/api.test.js`
Expected: PASS (5 new tests). The unit decide tests still pass: their ticket is never Done.

- [ ] **Step 5: Commit**

```bash
git add src/runner/fable.js src/api.js test/fable-cancel.test.js
git commit -S -m "feat(fable): cancel a pending request when the ticket is moved to Done; Stop leaves it" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 6: The `fable_requests` setting and the runner flag

**Files:**
- Modify: `src/api.js`, `src/runner/runner.js`
- Test: `test/fable-setting.test.js`

The default `'1'` was added in Task 3. This task validates it and adds `runner.fableOn()` for the prompt line (Task 7).

- [ ] **Step 1: Write the failing tests**

```js
// test/fable-setting.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setSetting } from '../src/settings.js';
import { testApp } from './helpers.js';

test('fable_requests defaults to on and takes only 0 or 1', async () => {
  const { api } = testApp();
  assert.equal((await api('GET', '/api/settings', {}, {})).fable_requests, '1');
  assert.equal((await api('PATCH', '/api/settings', {}, { fable_requests: '0' })).fable_requests, '0');
  assert.equal((await api('PATCH', '/api/settings', {}, { fable_requests: '1' })).fable_requests, '1');
  for (const bad of ['yes', '', '2', 'true']) await assert.rejects(api('PATCH', '/api/settings', {}, { fable_requests: bad }), /fable_requests must be 0 or 1/);
  assert.equal((await api('GET', '/api/settings', {}, {})).fable_requests, '1', 'a refused value changes nothing');
});

test('runner.fableOn needs the board listening and the setting on', () => {
  const { runner, db } = testApp();
  assert.equal(runner.fableOn(), false, 'no baseUrl yet: there is no tool to ask with');
  runner.baseUrl = 'http://127.0.0.1:1';
  assert.equal(runner.fableOn(), true);
  setSetting(db, 'fable_requests', '0');
  assert.equal(runner.fableOn(), false);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/fable-setting.test.js`
Expected: FAIL, the first test on `fable_requests must be 0 or 1` (a bad value is accepted) and the second on `runner.fableOn is not a function`.

- [ ] **Step 3: Implement**

`src/api.js`: after the line `      if (k === 'watcher_sync' && !['0', '1'].includes(s)) throw new HttpError(400, 'watcher_sync must be 0 or 1');` add:

```js
      if (k === 'fable_requests' && !['0', '1'].includes(s)) throw new HttpError(400, 'fable_requests must be 0 or 1');
```

`src/runner/runner.js`: after the line `  publish() { return getSetting(this.db, 'run_publish') === '1'; }` add:

```js
  // Agents may be told about request_fable: the board is listening (so the tool exists) and Settings allows it.
  fableOn() { return !!this.baseUrl && getSetting(this.db, 'fable_requests') === '1'; }
```

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test test/fable-setting.test.js test/api.test.js test/settings.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/api.js src/runner/runner.js test/fable-setting.test.js
git commit -S -m "feat(fable): fable_requests setting validation and runner flag" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 7: The prompt line

**Files:**
- Modify: `src/runner/prompt.js`, `src/runner/runner.js`
- Test: `test/fable-prompt.test.js`

The spec's line goes in first messages only: a resumed session already holds it, and the tool's own description says the same.

- [ ] **Step 1: Write the failing tests**

```js
// test/fable-prompt.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, buildChildPrompt, FABLE_LINE } from '../src/runner/prompt.js';
import { setSetting } from '../src/settings.js';
import { get } from '../src/db.js';
import { testApp, ended } from './helpers.js';

const ticket = { id: 5, title: 'Hard', body: 'b', area: 'work', priority: 2, jira_key: '', update_text: '', next_steps: '', update_source: '' };
const agent = { name: 'Orchestrator', role: 'Lead', skills: [] };

test('the line is the spec text', () => {
  assert.equal(FABLE_LINE, 'If a task needs more capability than your model has, you may call request_fable with a plain reason. Chris decides; do not ask casually.');
});

test('a first message carries it when asked to, a resumed message and a delegated message never do', () => {
  assert.ok(buildPrompt({ ticket, agent, fable: true }).split('\n').includes(FABLE_LINE));
  assert.equal(buildPrompt({ ticket, agent }).includes('request_fable'), false);
  assert.equal(buildPrompt({ ticket, agent, fable: false }).includes('request_fable'), false);
  assert.equal(buildPrompt({ ticket, agent, resume: true, fable: true }).includes('request_fable'), false);
  assert.equal(buildChildPrompt({ ticket, agent, parentAgent: 'Boss', task: 'do it' }).includes('request_fable'), false);
});

test('the runner adds it to the first run on a ticket when Fable requests are on, not to the resume, and not when they are off', async () => {
  const { api, db, runner } = testApp();
  runner.baseUrl = 'http://127.0.0.1:1'; // listening: the tool exists (the fake CLI never calls it here)
  const agentId = get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
  const mk = (title) => api('POST', '/api/tickets', {}, { title, area: 'work', agent_id: agentId });
  const prompt = (id) => get(db, 'SELECT prompt FROM runs WHERE id = ?', id).prompt;
  const t = await mk('On');
  const first = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'start' });
  await ended(runner, first.id);
  assert.ok(prompt(first.id).split('\n').includes(FABLE_LINE));
  const again = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'carry on' });
  await ended(runner, again.id);
  assert.equal(prompt(again.id).includes('request_fable'), false, 'the session already holds it');
  setSetting(db, 'fable_requests', '0');
  const off = await mk('Off');
  const run = await api('POST', `/api/tickets/${off.id}/runs`, {}, { text: 'start' });
  await ended(runner, run.id);
  assert.equal(prompt(run.id).includes('request_fable'), false);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/fable-prompt.test.js`
Expected: FAIL, `The requested module '../src/runner/prompt.js' does not provide an export named 'FABLE_LINE'`.

- [ ] **Step 3: Implement**

`src/runner/prompt.js`: three replacements.

- After the `LINK_LINE` export (`export const LINK_LINE = 'When you open a pull request or run tests, record it with the link tool.';`) add:

```js
// First messages only, like LINK_LINE, and only when Settings allows Fable requests (runner.fableOn).
export const FABLE_LINE = 'If a task needs more capability than your model has, you may call request_fable with a plain reason. Chris decides; do not ask casually.';
```

- Replace `export function buildPrompt({ ticket, agent, text = '', resume = false, comments = [], cwd = '', reports = [], publish = false, scratch = false }) {` with the same signature plus `, fable = false` before the closing `})`.
- In the first-message array, replace the two lines `    publish ? MAY_PUBLISH : NO_PUBLISH,\n    RECAP_INSTRUCTIONS,` (they are followed by `  ].filter(` and occur only in `buildPrompt`) with:

```js
    fable ? FABLE_LINE : '',
    publish ? MAY_PUBLISH : NO_PUBLISH,
    RECAP_INSTRUCTIONS,
```

`src/runner/runner.js`: in `start`, replace `scratch: this.isScratch(cwd) })));` with `scratch: this.isScratch(cwd), fable: this.fableOn() })));`.

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test test/fable-prompt.test.js test/prompt.test.js test/runner.test.js`
Expected: PASS (3 new tests; the existing prompt tests never pass `fable`, so they are unchanged).

- [ ] **Step 5: Commit**

```bash
git add src/runner/prompt.js src/runner/runner.js test/fable-prompt.test.js
git commit -S -m "feat(fable): tell agents about request_fable in first messages" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 8: What the ticket, the board and Home carry

**Files:**
- Modify: `src/api.js`, `src/home.js`
- Test: `test/fable-payloads.test.js`

The web reads the pending request from the ticket it already loads, and a count from each board row and Home task, so the drawer and the badges need no extra request.

- [ ] **Step 1: Write the failing tests**

```js
// test/fable-payloads.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get, run } from '../src/db.js';
import { testApp } from './helpers.js';

test('the ticket carries its pending request in full; the board and Home carry a count', async () => {
  const { api, db } = testApp();
  const agent = get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
  const mk = (title) => api('POST', '/api/tickets', {}, { title, area: 'work', agent_id: agent, status: 'in_review' });
  const parked = await mk('Parked');
  const quiet = await mk('Quiet');
  const id = Number(run(db, "INSERT INTO model_requests (ticket_id, run_id, agent_id, reason, from_model) VALUES (?, 1, ?, 'a reason long enough to count', 'opus')", parked.id, agent).lastInsertRowid);

  const full = await api('GET', `/api/tickets/${parked.id}`, {}, {});
  assert.deepEqual([full.fable_request.id, full.fable_request.reason, full.fable_request.can_decide, full.fable_request.cap_usd, full.fable_request.agent_name], [id, 'a reason long enough to count', true, 2, 'PR Reviewer']);
  assert.deepEqual(full.fable_request.prices, { from: { model: 'opus', input: 4, output: 20 }, fable: { model: 'fable', input: 8, output: 40 } });
  assert.equal((await api('GET', `/api/tickets/${quiet.id}`, {}, {})).fable_request, null);

  const rows = Object.values((await api('GET', '/api/board', { area: 'all' }, {})).columns).flat();
  assert.deepEqual([rows.find((r) => r.id === parked.id).fable_pending, rows.find((r) => r.id === quiet.id).fable_pending], [1, 0]);

  const tasks = (await api('GET', '/api/home', {}, {})).tasks;
  assert.deepEqual([tasks.find((x) => x.id === parked.id).fable_pending, tasks.find((x) => x.id === quiet.id).fable_pending], [1, 0]);

  run(db, "UPDATE model_requests SET status = 'denied' WHERE id = ?", id);
  assert.equal((await api('GET', `/api/tickets/${parked.id}`, {}, {})).fable_request, null, 'a decided request is no longer shown as pending');
  assert.equal(Object.values((await api('GET', '/api/board', { area: 'all' }, {})).columns).flat().find((r) => r.id === parked.id).fable_pending, 0);
  assert.equal((await api('GET', '/api/home', {}, {})).tasks.find((x) => x.id === parked.id).fable_pending, 0);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/fable-payloads.test.js`
Expected: FAIL, `Cannot read properties of undefined (reading 'id')` on `full.fable_request`.

- [ ] **Step 3: Implement**

`src/api.js`: add `pendingRequest, pendingCounts, describeRequest` to the import from `./runner/fable.js`. Then:

- Replace `  on('GET', '/api/tickets/:id', ({ params }) => ticketWithAgent(db, Number(params.id)));` with:

```js
  on('GET', '/api/tickets/:id', ({ params }) => {
    const t = ticketWithAgent(db, Number(params.id));
    const pending = pendingRequest(db, t.id);
    return { ...t, fable_request: pending ? describeRequest(db, runner, pending) : null }; // the drawer's approval card reads this
  });
```

- Replace `    const found = rawRows.map((r) => ({ ...r, watching: watching.get(r.id) || 0, links: sums.get(r.id) || [] }));` with:

```js
    const fable = pendingCounts(db);
    const found = rawRows.map((r) => ({ ...r, watching: watching.get(r.id) || 0, fable_pending: fable.get(r.id) || 0, links: sums.get(r.id) || [] }));
```

`src/home.js`: replace `      (SELECT COUNT(*) FROM watches w WHERE w.ticket_id = t.id AND w.state = 'waiting') AS watching` with:

```
      (SELECT COUNT(*) FROM watches w WHERE w.ticket_id = t.id AND w.state = 'waiting') AS watching,
      (SELECT COUNT(*) FROM model_requests m WHERE m.ticket_id = t.id AND m.status = 'pending') AS fable_pending
```

and replace `watching: t.watching || 0, links:` with `watching: t.watching || 0, fable_pending: t.fable_pending || 0, links:`.

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test test/fable-payloads.test.js test/api.test.js test/home.test.js`
Expected: PASS (existing Home tests compare picked fields, not whole task objects).

- [ ] **Step 5: Commit**

```bash
git add src/api.js src/home.js test/fable-payloads.test.js
git commit -S -m "feat(fable): pending request on the ticket, counts on board rows and Home tasks" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 9: The web: approval card, badges, Settings checkbox

**Files:**
- Create: `web/src/pages/board/FableCard.jsx`
- Modify: `web/src/pages/board/TicketDrawer.jsx`, `web/src/pages/board/Card.jsx`, `web/src/pages/home/TaskCard.jsx`, `web/src/pages/Settings.jsx`
- Test: `web/src/pages/board/FableCard.test.jsx`, `Card.fable.test.jsx`, `TicketDrawer.fable.test.jsx`, `web/src/pages/home/TaskCard.fable.test.jsx`, `web/src/pages/Settings.fable.test.jsx`

- [ ] **Step 1: Write the failing tests**

```jsx
// web/src/pages/board/FableCard.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import FableCard from './FableCard.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const R = { id: 3, ticket_id: 7, status: 'pending', agent_name: 'Task Orchestrator', reason: 'Sonnet kept missing the fan-out in the join, and I need a stronger model.', from_model: 'sonnet', cap_usd: 3, can_decide: true, created_at: '2026-11-25 10:00:00',
  prices: { from: { model: 'sonnet', input: 2, output: 10 }, fable: { model: 'fable', input: 8, output: 40 } } };

function stub() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return ok({}); }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());
const card = (props = {}, onChanged = () => {}) => render(<ToastProvider><FableCard request={{ ...R, ...props }} onChanged={onChanged} /></ToastProvider>);

test('shows who asked, the reason, the model it would have used, the cap and both list prices', () => {
  stub();
  card();
  expect(screen.getByText('Task Orchestrator asks to continue on Fable')).toBeTruthy();
  expect(screen.getByText(R.reason)).toBeTruthy();
  expect(screen.getByText('sonnet')).toBeTruthy();
  expect(screen.getByText('$3 for the run')).toBeTruthy();
  expect(screen.getByText('sonnet: $2 in / $10 out, Fable: $8 in / $40 out (4x)')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Approve for one run' }).disabled).toBe(false);
});

test('with no cap it says so, and a request that is not pending shows nothing', () => {
  stub();
  const { container, unmount } = card({ cap_usd: null });
  expect(screen.getByText('no cap')).toBeTruthy();
  unmount();
  const second = render(<ToastProvider><FableCard request={{ ...R, status: 'approved' }} /></ToastProvider>);
  expect(second.container.textContent).toBe('');
  expect(container).toBeTruthy();
});

test('Approve and Deny are disabled, with a reason, while the agent is still finishing its turn', () => {
  stub();
  card({ can_decide: false });
  expect(screen.getByRole('button', { name: 'Approve for one run' }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Deny' }).disabled).toBe(true);
  expect(screen.getByText('The agent is still finishing its turn.')).toBeTruthy();
});

test('Approve posts the decision with the note and then reloads', async () => {
  const calls = stub();
  const onChanged = vi.fn();
  card({}, onChanged);
  fireEvent.change(screen.getByLabelText(/Note \(optional/), { target: { value: ' go on ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Approve for one run' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/model-requests/3/decide' && i.method === 'POST' && JSON.stringify(JSON.parse(i.body)) === JSON.stringify({ decision: 'approve', note: 'go on' }))).toBe(true));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
});

test('Deny sends the note, and a refusal from the board is shown instead of reloading', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return Promise.resolve({ ok: false, status: 409, statusText: 'Conflict', json: () => Promise.resolve({ error: 'the agent is still finishing its turn; try again when its run ends' }) }); }));
  const onChanged = vi.fn();
  card({}, onChanged);
  fireEvent.change(screen.getByLabelText(/Note \(optional/), { target: { value: 'not worth the money' } });
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
  expect(await screen.findByText(/still finishing its turn; try again/)).toBeTruthy();
  expect(JSON.parse(calls[0][1].body)).toEqual({ decision: 'deny', note: 'not worth the money' });
  expect(onChanged).not.toHaveBeenCalled();
});
```

```jsx
// web/src/pages/board/Card.fable.test.jsx
import { render, screen } from '@testing-library/react';
import Card from './Card.jsx';

const t = { id: 5, title: 'Fix it', area: 'work', priority: 2, status: 'in_review' };

test('a ticket with a pending Fable request shows a badge; one without shows nothing', () => {
  const { container, unmount } = render(<Card ticket={{ ...t, fable_pending: 1 }} onOpen={() => {}} />);
  expect(screen.getByText('Fable request').getAttribute('title')).toBe('an agent asked to use Fable: open the ticket to decide');
  unmount();
  const none = render(<Card ticket={{ ...t, fable_pending: 0 }} onOpen={() => {}} />);
  expect(screen.queryByText('Fable request')).toBeNull();
  expect(none.container.textContent).not.toMatch(/^0|0$/);
  expect(container).toBeTruthy();
});
```

```jsx
// web/src/pages/home/TaskCard.fable.test.jsx
import { render, screen } from '@testing-library/react';
import TaskCard from './TaskCard.jsx';

const base = { id: 2, title: 'Buildings count', status: 'in_review', priority: 2, due_date: '', due_state: 'none', agent_name: 'Engineer', agent_emoji: '', update_text: '', next_steps: '', update_source: '', update_at: '', recap_structured: true, jira_key: '', running_run_id: null, watching: 0, links: [], last_run_at: null, last_run_cost: null };

test('a Home task with a pending Fable request shows the badge; without one it does not', () => {
  const { unmount } = render(<TaskCard task={{ ...base, fable_pending: 1 }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect(screen.getByText('Fable request')).toBeTruthy();
  unmount();
  render(<TaskCard task={{ ...base, fable_pending: 0 }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect(screen.queryByText('Fable request')).toBeNull();
});
```

```jsx
// web/src/pages/board/TicketDrawer.fable.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TicketDrawer from './TicketDrawer.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const FABLE = { id: 3, ticket_id: 7, status: 'pending', agent_name: 'Task Orchestrator', reason: 'Sonnet kept missing the fan-out in the join.', from_model: 'sonnet', cap_usd: null, can_decide: true, created_at: '2026-11-25 10:00:00',
  prices: { from: { model: 'sonnet', input: 2, output: 10 }, fable: { model: 'fable', input: 8, output: 40 } } };
const TICKET = { id: 7, title: 'Hard one', body: '', area: 'work', status: 'in_review', priority: 2, agent_id: null, model_override: '', resolved_model: 'sonnet', agent_model: 'sonnet', repo: '', jira_key: '', tags: [], due_date: '', update_text: '', next_steps: '', update_source: '', update_at: '', status_locked: false, budget_usd: null, source: 'manual', events: [] };

afterEach(() => vi.unstubAllGlobals());

test('a ticket with a pending request shows the card above the tabs, and deciding reloads the ticket', async () => {
  const calls = [];
  let pending = FABLE;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (init.method === 'POST') { pending = null; return ok({}); }
    return ok({ ...TICKET, fable_request: pending });
  }));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  expect(await screen.findByText('Task Orchestrator asks to continue on Fable')).toBeTruthy();
  expect(screen.getByText('no cap')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/model-requests/3/decide' && i.method === 'POST' && JSON.parse(i.body).decision === 'deny')).toBe(true));
  await waitFor(() => expect(screen.queryByText('Task Orchestrator asks to continue on Fable')).toBeNull());
  expect(calls.filter(([u, i]) => u === '/api/tickets/7' && i.method === 'GET').length).toBe(2);
});

test('a ticket with no request shows no card', async () => {
  vi.stubGlobal('fetch', vi.fn(() => ok({ ...TICKET, fable_request: null })));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByRole('region', { name: 'Fable request' })).toBeNull();
  expect(screen.queryByText(/asks to continue on Fable/)).toBeNull();
});
```

```jsx
// web/src/pages/Settings.fable.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Settings from './Settings.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const S = { claude_bin: '', default_model: 'sonnet', git_root: '', watcher_sync: '0', run_budget_usd: '2', run_publish: '1', fable_requests: '1', slack_source: 'auto', slack_claude_poll_min: '90', run_idle_min: '20', run_timeout_min: '240', delegate_max_depth: '3', delegate_max_children: '5', delegate_chain_budget_usd: '10', slack_poll_min: '2', slack_mention_days: '7', jira_base_url: 'https://accelins.atlassian.net', jira_email: '', jira_poll_min: '5' };
afterEach(() => vi.unstubAllGlobals());

test('"Let agents ask to use Fable" follows the setting and saves 0 when switched off', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (init.method === 'PATCH') return ok({ ...S, ...JSON.parse(init.body) });
    return ok(S);
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  const box = await screen.findByLabelText(/Let agents ask to use Fable/);
  expect(box.checked).toBe(true);
  expect(screen.getByText(/Every use still needs your click/)).toBeTruthy();
  fireEvent.click(box);
  expect(box.checked).toBe(false);
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/settings' && i.method === 'PATCH' && JSON.parse(i.body).fable_requests === '0')).toBe(true));
});
```

- [ ] **Step 2: Run to confirm they fail**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/board/FableCard.test.jsx web/src/pages/board/Card.fable.test.jsx web/src/pages/board/TicketDrawer.fable.test.jsx web/src/pages/home/TaskCard.fable.test.jsx web/src/pages/Settings.fable.test.jsx`
Expected: FAIL, `Failed to resolve import "./FableCard.jsx"` and the other four on missing text.

- [ ] **Step 3: Create the card**

```jsx
// web/src/pages/board/FableCard.jsx
import { useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import { ago } from '../../lib/format.js';

const price = (p) => (p ? `$${p.input} in / $${p.output} out` : 'price unknown');

// One pending Fable request on a ticket: who asked and why, what it would cost, and the two buttons. Chris decides here and nowhere else.
// The board refuses both buttons while the agent's run is still going (can_decide), because either answer resumes that session.
export default function FableCard({ request: r, onChanged }) {
  const toast = useToast();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  if (!r || r.status !== 'pending') return null;
  const decide = async (decision) => {
    if (busy) return;
    setBusy(true);
    try { await api('POST', `/api/model-requests/${r.id}/decide`, { decision, note: note.trim() }); setNote(''); await onChanged?.(); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const blocked = busy || !r.can_decide;
  const from = r.prices?.from; const fable = r.prices?.fable;
  const times = from && fable && from.output > 0 ? Math.round((fable.output / from.output) * 10) / 10 : null;
  const prices = `${r.from_model || 'its normal model'}: ${price(from)}, Fable: ${price(fable)}${times ? ` (${times}x)` : ''}`;
  return (
    <section aria-label="Fable request" className="mb-3 rounded-xl border border-warn/40 bg-warn/5 p-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{`${r.agent_name || 'An agent'} asks to continue on Fable`}</span>
        <span className="text-xs text-muted">{ago(r.created_at)}</span>
      </div>
      <p className="mt-2 whitespace-pre-wrap">{r.reason}</p>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-muted">Would have used</dt><dd>{r.from_model || 'its normal model'}</dd>
        <dt className="text-muted">Budget cap</dt><dd>{r.cap_usd != null ? `$${r.cap_usd} for the run` : 'no cap'}</dd>
        <dt className="text-muted">List price per million tokens</dt><dd>{prices}</dd>
      </dl>
      <label className="mt-3 block text-xs text-muted" htmlFor={`fable-note-${r.id}`}>Note (optional, sent to the agent with your answer)</label>
      <textarea id={`fable-note-${r.id}`} className="input mt-1" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={blocked} onClick={() => decide('approve')}>Approve for one run</button>
        <button type="button" className="btn" disabled={blocked} onClick={() => decide('deny')}>Deny</button>
        {!r.can_decide && <span className="text-xs text-muted">The agent is still finishing its turn.</span>}
      </div>
    </section>
  );
}
```

- [ ] **Step 4: Wire it in**

`web/src/pages/board/TicketDrawer.jsx`: after `import ThreadPanel from './ThreadPanel.jsx';` add `import FableCard from './FableCard.jsx';`, and replace the line

```jsx
      {id && tab === 'thread' ? <ThreadPanel ticketId={id} agents={agents} defaultAgentId={t.agent_id} /> : id && tab === 'links' ? <LinksTab ticket={t} /> : (
```

with a card line above it (the second line is the old one, unchanged):

```jsx
      {id && <FableCard request={t.fable_request} onChanged={load} />}
      {id && tab === 'thread' ? <ThreadPanel ticketId={id} agents={agents} defaultAgentId={t.agent_id} /> : id && tab === 'links' ? <LinksTab ticket={t} /> : (
```

`web/src/pages/board/Card.jsx`: after the line `        {t.watching > 0 && <Pill tone="lock" title="parked: the board is checking for something to finish">watching</Pill>}` add:

```jsx
        {t.fable_pending > 0 && <Pill tone="p1" title="an agent asked to use Fable: open the ticket to decide">Fable request</Pill>}
```

`web/src/pages/home/TaskCard.jsx`: after the line `        {t.watching > 0 && <Pill tone="lock" title="parked: the board is checking for something to finish">watching</Pill>}` add the same line as above.

`web/src/pages/Settings.jsx`: replace the start of the watcher checkbox line, `      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.watcher_sync === '1'} onChange={set('watcher_sync')} /> Sync tickets`, with these two lines followed by that same text:

```jsx
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.fable_requests === '1'} onChange={set('fable_requests')} /> Let agents ask to use Fable (the most expensive model)</label>
      <p className="mt-1 text-xs text-muted">An agent running a ticket may ask for one run on Fable and give a reason. Every use still needs your click on the ticket, and nothing runs on Fable until you approve. Off: the request tool refuses.</p>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.watcher_sync === '1'} onChange={set('watcher_sync')} /> Sync tickets
```

- [ ] **Step 5: Run to confirm they pass, then the whole web suite**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/board web/src/pages/home web/src/pages/Settings.fable.test.jsx web/src/pages/Settings.test.jsx`
Expected: PASS. Then: `rtk proxy npx vitest run --config web/vite.config.js` Expected: all pass (one known flaky `ThreadPanel` test may need a rerun).

- [ ] **Step 6: Commit**

```bash
git add web/src/pages/board/FableCard.jsx web/src/pages/board/FableCard.test.jsx web/src/pages/board/Card.fable.test.jsx web/src/pages/board/TicketDrawer.fable.test.jsx web/src/pages/board/TicketDrawer.jsx web/src/pages/board/Card.jsx web/src/pages/home/TaskCard.jsx web/src/pages/home/TaskCard.fable.test.jsx web/src/pages/Settings.jsx web/src/pages/Settings.fable.test.jsx
git commit -S -m "feat(web): Fable approval card, badges on cards and Home, Settings checkbox" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 10: README, full suites, review

**Files:**
- Modify: `README.md`

- [ ] **Step 1: README.** Make three edits.

1. In "How a run is kept safe", replace the words ``models `opus|sonnet|haiku`, `` with ``models `opus|sonnet|haiku` (Fable only through an approved request, see Fable on request), ``.
2. In the Layout block, replace `src/runner/           policy, args, stream parser, prompt, claude-bin, limits, mcp-config, mcp-server, runner, sse` with `src/runner/           policy, args, stream parser, prompt, claude-bin, limits, mcp-config, mcp-server, runner, sse, watch-monitor, fable (requests and decisions)`.
3. Insert this section immediately before `## Known limits`:

```markdown
## Fable on request

Fable is the most capable and most expensive model (list price about 4 times Sonnet). It is never a normal choice: it is not in the model dropdowns, ticket or agent overrides, team files or the Settings default. An agent asks, and nothing runs on Fable until Chris approves.

- **Ask.** The agent running a ticket (the root run, usually the Orchestrator) has a `request_fable` tool with a plain reason of 20 to 1,500 characters: what it tried, why its model will not do, what Fable would change. A delegated agent cannot ask; it says so in its reply and its manager decides. One request can be pending per ticket. Settings > "Let agents ask to use Fable" (default on) switches the tool off; it then refuses with a plain message.
- **Park.** The board records the request, moves the ticket to In Review, writes a system comment with the reason and sends a notification. The agent ends its turn; nothing polls.
- **Decide.** The ticket drawer shows a card: who asked, the reason, the model it would have used, the budget cap for the run (or "no cap"), and list prices side by side. **Approve for one run** or **Deny**, with an optional note. Both are disabled while the agent's run is still finishing, because either answer resumes its session. Board cards and Home rows show a "Fable request" badge.
- **Resume.** Approve resumes the same session on Fable for that run only, with the reason and your note in the message; the next run on the ticket uses the normal model. Deny resumes it on the normal model with your note. If the earlier run was stopped or failed, so its session cannot be resumed, the answer starts a fresh session instead. The ticket goes back to In progress if you have not moved it.
- **Cancelled.** Moving the ticket to Done cancels a pending request; deleting the ticket removes it. Stop does not cancel it.
- **Record.** Ticket events (`fable`), the system comments, and the run row's model (`fable`) keep every request, decision and resulting run. The run's own cost shows on its row.

The existing budget chain applies to the Fable run (ticket, then agent, then the `run_budget_usd` setting). Only the board token can decide: `POST /api/model-requests/:id/decide` refuses a run token. Under the hood `GATED_MODELS = ['fable']` is accepted by `runner.start` only with an approved, unused request id, and `checkModel` stays strict everywhere else.

Routes: `POST /api/delegate/fable` (run token only) · `GET /api/model-requests?ticket_id=` · `POST /api/model-requests/:id/decide` (`{ decision: 'approve'|'deny', note }`, board token only). Spec: `docs/superpowers/specs/2026-11-25-fable-requests-design.md`.
```

- [ ] **Step 2: Full suites.** From the worktree: `node --no-warnings --test "test/*.test.js"` and `rtk proxy npx vitest run --config web/vite.config.js`. Expected: all pass. Fix a failure by finding which task's change caused it, not by loosening a test.

- [ ] **Step 3: Browser check without a model call.** Start a scratch server on a copy of the database (`CLAUDE_BOARD_DB=<scratch>.db`, a free port), insert one pending row for a ticket with `sqlite3` (reason, `from_model` `sonnet`), and open the ticket in the preview pane. Confirm the card text, the badge on the board card and on Home, that Deny with a note posts, and that with a run active the buttons are disabled. Do not press Approve against a real `claude` binary: that starts a real Fable run. (The approve path is covered end to end against the fake CLI in `test/fable-e2e.test.js`.)

- [ ] **Step 4: Independent review.** Dispatch one reviewer subagent (opus) on `git diff main...feat/fable-requests` with this brief: check that no path other than `runner.start` with an approved, unused request can put `fable` in an argv; that a run token cannot reach the decide route in either token configuration; that a failed start puts the request back to pending without leaving an approved row; that the partial unique index and the checks in `createFableRequest` agree; and that nothing in a team file, PATCH body or setting can carry `fable`. Give it the code and the spec, not this plan's conclusions.

- [ ] **Step 5: Merge and install.** Fast-forward merge to main. The migration adds a table only, but `openDb` writes a `.pre-v<N>.bak` copy of the database on first open, so no manual backup is needed. Build and install as for any release (`npm run dist`), then open one real ticket and check that Settings shows the new checkbox.

- [ ] **Step 6: Commit the README**

```bash
git add README.md
git commit -S -m "docs: Fable on request" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

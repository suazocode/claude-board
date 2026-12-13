# Slice 3: Claude Runs From Tickets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A ticket can be run by its agent: a Run button on the card or a message in the ticket's thread starts a headless `claude -p` session in the right folder with the agent's persona, model, tools and budget; output streams into the thread; the result is saved as a comment; a later message resumes the same session. Plus a Settings page (claude binary, defaults, watcher toggle), an epic swimlane on the board, and macOS notifications when a run ends.

**Architecture:** A `Runner` class owns child processes: it validates everything that reaches the CLI through a pure policy module, builds argv through a pure args module, parses the CLI's `stream-json` lines through a pure parser, writes `runs`/`comments` rows, and emits events. `src/http.js` gains one raw route (`GET /api/runs/:id/stream`) that the SSE module serves from those events; everything else stays JSON. The React thread panel follows a run with `EventSource`. Tests drive the real `Runner` against a fake `claude` script in `test/fixtures`, so no task spends money; one manual run with the real binary closes the slice. The Slack watcher source is switched off by a setting (the board is Jira-populated now).

**Tech Stack:** unchanged — Node 26 `node:sqlite` + `node:child_process`, `node:test`; React 19 + Vite 8 + Tailwind 4 + Vitest 5; Electron 45 (`Notification`, `ipcRenderer` in the sandboxed preload). CLI: `claude` 2.1.x flags `-p --output-format stream-json --verbose --include-partial-messages --model --session-id/--resume --append-system-prompt --allowedTools --max-budget-usd --permission-mode` (all confirmed in `claude --help` on 2026-11-11).

**Spec:** `docs/superpowers/specs/2026-11-10-claude-board-desktop-design.md` sections "Claude runs", "Security and privacy", "Run button on ticket cards", "Board populated from Jira" (epics swimlane). Build-order item 3. Delegation, recap parsing and the Home page are later slices; the runner records `parent_run_id` and the prompt asks for `UPDATE:`/`NEXT STEPS:` so they can be added without touching this slice's data.

**Deferred items this slice must close** (from the slice 2 reviews): tool patterns validated before `--allowedTools`; working directory kept under the git root; persona passed as `--append-system-prompt=<value>` with a size cap; model re-checked at spawn time; explicit `claude` binary path (Finder launches have a minimal PATH); the `?token=` query form is now used by `EventSource`.

---

## File structure

Created:

| Path | Responsibility |
|---|---|
| `src/settings.js` | Typed settings with defaults (`claude_bin`, `default_model`, `git_root`, `watcher_sync`, `run_budget_usd`, `run_timeout_min`). |
| `src/runner/policy.js` | Pure checks: tool patterns, model, permission mode, prompt size, working-directory containment. |
| `src/runner/args.js` | Pure: agent + ticket settings → `claude` argv. |
| `src/runner/stream.js` | Pure: `stream-json` lines → small events; line splitter. |
| `src/runner/prompt.js` | Pure: ticket + agent + thread → the prompt text (replaces `buildBrief`). |
| `src/runner/claude-bin.js` | Finds candidate `claude` binaries on this Mac, probes a version. |
| `src/runner/runner.js` | `Runner`: start/stop/finish, child process lifecycle, DB rows, events, notifications. |
| `src/runner/sse.js` | Serves one run as server-sent events (replay + live + end). |
| `test/fixtures/fake-claude` | Executable Node script that behaves like the CLI (ok / fail / slow modes), records argv and prompt. |
| `test/policy.test.js`, `test/args.test.js`, `test/stream.test.js`, `test/prompt.test.js`, `test/claude-bin.test.js`, `test/runner.test.js`, `test/settings.test.js` | Unit tests per module. |
| `web/src/lib/useRunStream.js` (+ test) | React hook over `EventSource` for one run. |
| `web/src/pages/board/ThreadPanel.jsx` (+ test) | Comments, live run output, composer (Run / Add comment / Stop). |
| `web/src/pages/board/EpicLane.jsx` | Horizontal swimlane of epic tickets above the columns. |
| `web/src/pages/Settings.jsx` (+ test) | Settings page with claude-binary detection. |

Modified: `src/db.js` (tables `comments`, `runs`; `agents.permission_mode`; `tickets.budget_usd`; `user_version 3`), `src/config.js` (`workspaceRoot`, drop `outbox`), `src/agents.js` (`resolveModel` falls back to the `default_model` setting), `src/api.js` (thread/runs/settings routes; agent `permission_mode`; ticket `budget_usd`; board `running` + epics + watcher enabled; dispatch routes removed), `src/http.js` (`onStream`), `server.js` (runner, watcher toggle, stopAll on exit), `test/helpers.js`, `test/api.test.js`, `test/http.test.js`, `electron/main.cjs` (notifications, env), `electron/preload.cjs` (`onOpenTicket`), `web/src/api.js` (`streamUrl`), `web/src/App.jsx`, `web/src/components/CommandPalette.jsx` (+ test), `web/src/pages/Board.jsx` (+ test), `web/src/pages/board/Card.jsx`, `web/src/pages/board/Column.jsx`, `web/src/pages/board/TicketDrawer.jsx` (+ test), `web/src/pages/agents/AgentDrawer.jsx`, `README.md`, `.gitignore`.

Deleted: `src/dispatch.js`, `bin/` outbox references (none), the dispatch test.

Conventions as before: plain JS/JSX, compact style, branch `feat/slice3-claude-runs` off `main`, commit per task with the same trailer. Tests run with `npm test` (node + vitest).

---

### Task 1: Schema (comments, runs, permission_mode, budget), settings module, workspace root

**Files:**
- Modify: `src/db.js`, `src/config.js`, `src/agents.js`, `.gitignore`
- Create: `src/settings.js`, `test/settings.test.js`

- [ ] **Step 1: Write the failing tests `test/settings.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get } from '../src/db.js';
import { getSetting, getSettings, setSetting, SETTING_DEFAULTS } from '../src/settings.js';
import { resolveModel } from '../src/agents.js';

function fresh() { const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db); return db; }

test('settings fall back to defaults and persist', () => {
  const db = fresh();
  assert.equal(getSetting(db, 'default_model'), 'sonnet');
  assert.equal(getSetting(db, 'watcher_sync'), '0');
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

test('schema v3 has comments, runs, permission_mode and budget_usd', () => {
  const db = fresh();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  assert.ok(cols('comments').includes('run_id'));
  assert.ok(cols('runs').includes('parent_run_id'));
  assert.ok(cols('agents').includes('permission_mode'));
  assert.ok(cols('tickets').includes('budget_usd'));
  // a v2 database gains the new columns in place
  const v2 = new DatabaseSync(':memory:'); v2.exec('PRAGMA foreign_keys = ON;'); initDb(v2);
  v2.exec("ALTER TABLE agents DROP COLUMN permission_mode; ALTER TABLE tickets DROP COLUMN budget_usd; PRAGMA user_version = 2");
  initDb(v2);
  assert.ok(v2.prepare('PRAGMA table_info(agents)').all().some((c) => c.name === 'permission_mode'));
  assert.ok(v2.prepare('PRAGMA table_info(tickets)').all().some((c) => c.name === 'budget_usd'));
  assert.equal(v2.prepare('PRAGMA user_version').get().user_version, 3);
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
```

- [ ] **Step 2: Run to verify it fails** — `node --no-warnings --test test/settings.test.js` → FAIL (`src/settings.js` missing).

- [ ] **Step 3: `src/db.js`** — add the two tables to `SCHEMA` (after `ticket_events`), the two columns, and the v3 migration steps.

Add to `SCHEMA`:

```sql
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author TEXT NOT NULL,                       -- you | claude | system
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS comments_ticket ON comments(ticket_id);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  parent_run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,   -- slice 4 delegation
  session_id TEXT NOT NULL DEFAULT '',        -- claude session, resumed by later runs for the same ticket + agent
  model TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',     -- running | done | failed | stopped
  prompt TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL DEFAULT '',
  cost_usd REAL,
  exit_code INTEGER,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS runs_ticket ON runs(ticket_id);
```

(`runs` must be created before `comments` in the SQL because `comments` references it — put the `runs` block first.)

In the `agents` table add `permission_mode TEXT NOT NULL DEFAULT '',   -- '' = CLI default | acceptEdits | plan` after `max_budget_usd`; in `tickets` add `budget_usd REAL,                           -- per-ticket cap for one run; NULL = agent's cap or the setting` after `model_override`.

In `migrate`, inside the transaction after the existing steps and before `PRAGMA user_version`:

```js
    if (hasTable(db, 'agents') && !columns(db, 'agents').includes('permission_mode')) db.exec("ALTER TABLE agents ADD COLUMN permission_mode TEXT NOT NULL DEFAULT ''");
    if (hasTable(db, 'tickets') && !columns(db, 'tickets').includes('budget_usd')) db.exec('ALTER TABLE tickets ADD COLUMN budget_usd REAL');
    db.exec('PRAGMA user_version = 3');
```

(replace the existing `PRAGMA user_version = 2` line).

- [ ] **Step 4: Create `src/settings.js`**

```js
import { all, get, run } from './db.js';

// Every key the app knows, with its default. Unknown keys are refused so a typo cannot create a silent setting.
export const SETTING_DEFAULTS = {
  claude_bin: '',          // absolute path to the claude CLI; '' until set (Settings page detects candidates)
  default_model: 'sonnet', // used when an agent and its reporting line name no model
  git_root: '',            // '' = config.gitRoot (~/Developer/git)
  watcher_sync: '0',       // '1' re-enables the Slack watcher ticket source
  run_budget_usd: '2',     // per-run cap when neither the ticket nor the agent sets one; '' = none
  run_timeout_min: '30',   // a run is killed after this many minutes; '0' = no limit
};

export function getSetting(db, key) {
  const r = get(db, 'SELECT value FROM settings WHERE key = ?', key);
  return r ? r.value : (SETTING_DEFAULTS[key] ?? '');
}

export function getSettings(db) {
  const out = { ...SETTING_DEFAULTS };
  for (const r of all(db, 'SELECT key, value FROM settings')) if (r.key in SETTING_DEFAULTS) out[r.key] = r.value;
  return out;
}

export function setSetting(db, key, value) {
  if (!(key in SETTING_DEFAULTS)) throw new Error(`unknown setting ${key}`);
  run(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value ?? ''));
}
```

- [ ] **Step 5: `src/agents.js`** — `resolveModel` falls back to the setting:

```js
import { getSetting } from './settings.js';
// … in resolveModel, replace the final `return DEFAULT_MODEL;` with:
  return getSetting(db, 'default_model') || DEFAULT_MODEL;
```

- [ ] **Step 6: `src/config.js`** — replace the `outbox` entry with:

```js
  // Runs for tickets with no repo get a folder of their own here (Electron points this at userData/workspaces).
  workspaceRoot: process.env.CLAUDE_BOARD_WORKSPACES || path.join(ROOT, 'data', 'workspaces'),
```

and in `.gitignore` add `data/workspaces/`.

- [ ] **Step 7: Run** — `node --no-warnings --test test/settings.test.js test/agents.test.js` → all PASS (the rest of the suite still references `dispatch` until Task 6).

- [ ] **Step 8: Commit**

```bash
git add src/db.js src/settings.js src/agents.js src/config.js .gitignore test/settings.test.js
git commit -m "feat(db): comments and runs tables, settings module, permission mode and ticket budget

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 2: Pure runner modules: policy, args, stream parser, prompt

**Files:**
- Create: `src/runner/policy.js`, `src/runner/args.js`, `src/runner/stream.js`, `src/runner/prompt.js`, `test/policy.test.js`, `test/args.test.js`, `test/stream.test.js`, `test/prompt.test.js`

- [ ] **Step 1: Write the failing tests**

`test/policy.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { checkTools, checkModel, checkPermissionMode, checkPrompt, clampSystemPrompt, resolveCwd, MAX_PROMPT_CHARS, MAX_SYSTEM_PROMPT_CHARS } from '../src/runner/policy.js';

test('tool patterns: names with optional (args), mcp__ prefix, never flags', () => {
  assert.deepEqual(checkTools(['Read', 'Edit', 'Bash(git *)', 'mcp__slack__send', 'Bash(git commit -m "a,b")']), ['Read', 'Edit', 'Bash(git *)', 'mcp__slack__send', 'Bash(git commit -m "a,b")']);
  assert.deepEqual(checkTools([]), []);
  assert.deepEqual(checkTools(undefined), []);
  for (const bad of ['--dangerously-skip-permissions', '-x', 'Bash(rm) ; ls', 'Bash((nested))', '', 'tool with space', 42]) assert.throws(() => checkTools([bad]), /not accepted/, String(bad));
});

test('model and permission mode are allowlisted', () => {
  assert.equal(checkModel('opus'), 'opus');
  assert.throws(() => checkModel('gpt-5'), /model not allowed/);
  assert.throws(() => checkModel('Opus'), /model not allowed/);
  assert.equal(checkPermissionMode(''), '');
  assert.equal(checkPermissionMode(undefined), '');
  assert.equal(checkPermissionMode('acceptEdits'), 'acceptEdits');
  assert.throws(() => checkPermissionMode('bypassPermissions'), /permission mode not allowed/);
});

test('prompt and system prompt sizes', () => {
  assert.equal(checkPrompt('hi'), 'hi');
  assert.throws(() => checkPrompt('   '), /empty/);
  assert.throws(() => checkPrompt('x'.repeat(MAX_PROMPT_CHARS + 1)), /longer than/);
  assert.equal(clampSystemPrompt('y'.repeat(MAX_SYSTEM_PROMPT_CHARS + 50)).length, MAX_SYSTEM_PROMPT_CHARS);
  assert.equal(clampSystemPrompt(null), '');
});

test('resolveCwd keeps runs under the git root or the workspace root', () => {
  const gitRoot = '/Users/x/Developer/git', workspaceRoot = '/Users/x/Library/App/workspaces';
  assert.equal(resolveCwd({ repo: 'data-domain-policy', gitRoot, workspaceRoot, ticketId: 7 }), path.join(gitRoot, 'data-domain-policy'));
  assert.equal(resolveCwd({ cwd: '/Users/x/Developer/git/wt-policy-ac1', gitRoot, workspaceRoot, ticketId: 7 }), '/Users/x/Developer/git/wt-policy-ac1');
  assert.equal(resolveCwd({ gitRoot, workspaceRoot, ticketId: 7 }), path.join(workspaceRoot, 'ticket-7'));
  assert.equal(resolveCwd({ cwd: '/Users/x/Library/App/workspaces/ticket-7', gitRoot, workspaceRoot, ticketId: 7 }), '/Users/x/Library/App/workspaces/ticket-7');
  assert.throws(() => resolveCwd({ cwd: '/Users/x/Developer/git/../../.ssh', gitRoot, workspaceRoot, ticketId: 7 }), /must be under/);
  assert.throws(() => resolveCwd({ cwd: '/etc', gitRoot, workspaceRoot, ticketId: 7 }), /must be under/);
  assert.throws(() => resolveCwd({ cwd: '/Users/x/Developer/git-other', gitRoot, workspaceRoot, ticketId: 7 }), /must be under/);
  assert.throws(() => resolveCwd({ repo: '../secrets', gitRoot, workspaceRoot, ticketId: 7 }), /folder name/);
  assert.throws(() => resolveCwd({ repo: 'a/b', gitRoot, workspaceRoot, ticketId: 7 }), /folder name/);
});
```

`test/args.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildArgs } from '../src/runner/args.js';

const base = { model: 'sonnet', systemPrompt: 'You are X.', tools: ['Read', 'Bash(git *)'], budgetUsd: 2, permissionMode: 'acceptEdits', sessionId: '11111111-1111-4111-8111-111111111111', resume: false };

test('a first run gets a fresh session id and every agent setting', () => {
  const a = buildArgs(base);
  assert.deepEqual(a.slice(0, 5), ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']);
  assert.ok(a.includes('--model') && a[a.indexOf('--model') + 1] === 'sonnet');
  assert.ok(a.includes('--session-id') && a[a.indexOf('--session-id') + 1] === base.sessionId);
  assert.equal(a.includes('--resume'), false);
  assert.ok(a.includes('--append-system-prompt=You are X.'));
  const i = a.indexOf('--allowedTools');
  assert.deepEqual(a.slice(i + 1, i + 3), ['Read', 'Bash(git *)']);
  assert.ok(a.includes('--max-budget-usd') && a[a.indexOf('--max-budget-usd') + 1] === '2');
  assert.ok(a.includes('--permission-mode') && a[a.indexOf('--permission-mode') + 1] === 'acceptEdits');
  // --allowedTools is variadic, so it must be the last option (the prompt goes in on stdin, never argv)
  assert.equal(a.indexOf('--allowedTools') > a.indexOf('--permission-mode'), true);
});

test('a resumed run passes --resume and no session id; blanks are omitted', () => {
  const a = buildArgs({ ...base, resume: true, systemPrompt: '', tools: [], budgetUsd: null, permissionMode: '' });
  assert.ok(a.includes('--resume') && a[a.indexOf('--resume') + 1] === base.sessionId);
  assert.equal(a.includes('--session-id'), false);
  assert.equal(a.some((x) => x.startsWith('--append-system-prompt')), false);
  assert.equal(a.includes('--allowedTools'), false);
  assert.equal(a.includes('--max-budget-usd'), false);
  assert.equal(a.includes('--permission-mode'), false);
});

test('a persona that starts with a dash is still a value, not a flag', () => {
  const a = buildArgs({ ...base, systemPrompt: '--dangerously-skip-permissions' });
  assert.ok(a.includes('--append-system-prompt=--dangerously-skip-permissions'));
  assert.equal(a.includes('--dangerously-skip-permissions'), false);
});

test('bad inputs are refused before anything is spawned', () => {
  assert.throws(() => buildArgs({ ...base, model: 'gpt' }), /model not allowed/);
  assert.throws(() => buildArgs({ ...base, tools: ['-x'] }), /not accepted/);
  assert.throws(() => buildArgs({ ...base, permissionMode: 'bypassPermissions' }), /permission mode/);
  assert.throws(() => buildArgs({ ...base, sessionId: 'not-a-uuid' }), /session id/);
});
```

`test/stream.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLine, makeLineSplitter } from '../src/runner/stream.js';

test('parseLine maps the stream-json shapes we rely on and ignores the rest', () => {
  assert.deepEqual(parseLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1', model: 'claude-x' })), { kind: 'init', session_id: 's1', model: 'claude-x' });
  assert.deepEqual(parseLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } } })), { kind: 'text', text: 'Hi' });
  assert.deepEqual(parseLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Read' } } })), { kind: 'tool', name: 'Read' });
  assert.equal(parseLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{' } } })), null);
  assert.equal(parseLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'dup' }] } })), null);
  assert.equal(parseLine(JSON.stringify({ type: 'user', message: {} })), null);
  assert.deepEqual(parseLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done', total_cost_usd: 0.5, session_id: 's1' })), { kind: 'result', ok: true, text: 'done', cost_usd: 0.5, session_id: 's1', error: '' });
  assert.deepEqual(parseLine(JSON.stringify({ type: 'result', subtype: 'error_max_budget', is_error: true, result: 'over budget', session_id: 's1' })), { kind: 'result', ok: false, text: 'over budget', cost_usd: null, session_id: 's1', error: 'over budget' });
  assert.equal(parseLine('not json'), null);
  assert.equal(parseLine('42'), null);
});

test('makeLineSplitter reassembles lines across chunks', () => {
  const lines = [];
  const feed = makeLineSplitter((l) => lines.push(l));
  feed('{"a":1}\n{"b":'); feed('2}\n\n{"c":3}'); feed('\n');
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}', '{"c":3}']);
});
```

`test/prompt.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, RECAP_INSTRUCTIONS } from '../src/runner/prompt.js';

const ticket = { id: 7, title: 'Fix the mart', body: 'Rows double.', area: 'work', priority: 1, jira_key: 'AC-1', recap: '' };
const agent = { name: 'Engineer', role: 'Builds it', skills: ['superpowers:test-driven-development'] };

test('a first run gets the full brief and the recap instructions', () => {
  const p = buildPrompt({ ticket, agent, text: 'Start with the unit test.', resume: false, comments: [{ author: 'you', body: 'earlier note' }] });
  assert.match(p, /^# Ticket #7: Fix the mart\nRows double\./);
  assert.match(p, /Recent thread:\n- you: earlier note/);
  assert.match(p, /Chris says:\nStart with the unit test\./);
  assert.match(p, /Jira: AC-1\./);
  assert.match(p, /You are Engineer \(Builds it\)\. Skills you may use: superpowers:test-driven-development\./);
  assert.match(p, /Never post to Slack, push, open a PR/);
  assert.ok(p.endsWith(RECAP_INSTRUCTIONS));
});

test('the Run button (no text) asks the agent to implement the ticket', () => {
  const p = buildPrompt({ ticket, agent, text: '', resume: false, comments: [] });
  assert.match(p, /Implement this ticket\./);
  assert.equal(p.includes('Chris says'), false);
});

test('a resumed run sends only the new message plus the recap instructions', () => {
  const p = buildPrompt({ ticket, agent, text: 'Now add the test.', resume: true, comments: [] });
  assert.equal(p, `Now add the test.\n\n${RECAP_INSTRUCTIONS}`);
  assert.equal(buildPrompt({ ticket, agent, text: '', resume: true, comments: [] }), `Carry on with the ticket.\n\n${RECAP_INSTRUCTIONS}`);
});
```

- [ ] **Step 2: Run to verify they fail** — `node --no-warnings --test test/policy.test.js test/args.test.js test/stream.test.js test/prompt.test.js` → FAIL (modules missing).

- [ ] **Step 3: Create `src/runner/policy.js`**

```js
import path from 'node:path';
import { MODELS } from '../models.js';

// Everything that reaches the claude CLI from user-editable rows passes through here first.
export const TOOL_PATTERN = /^(mcp__)?[A-Za-z][\w-]*(\([^()]*\))?$/;
export const MAX_PROMPT_CHARS = 60000;
export const MAX_SYSTEM_PROMPT_CHARS = 20000;
export const PERMISSION_MODES = ['', 'acceptEdits', 'plan']; // bypassPermissions is deliberately not offered
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function checkTools(tools) {
  const list = tools || [];
  const bad = list.filter((t) => typeof t !== 'string' || t.startsWith('-') || !TOOL_PATTERN.test(t));
  if (bad.length) throw new Error(`allowed tool pattern not accepted: ${bad.map(String).join(', ')}`);
  return list;
}

export function checkModel(model) {
  if (!MODELS.includes(model)) throw new Error(`model not allowed: ${model}`);
  return model;
}

export function checkPermissionMode(mode) {
  const m = mode || '';
  if (!PERMISSION_MODES.includes(m)) throw new Error(`permission mode not allowed: ${mode}`);
  return m;
}

export function checkSessionId(id) {
  if (!UUID.test(String(id))) throw new Error('session id must be a v4 uuid');
  return id;
}

export function checkPrompt(prompt) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('prompt is empty');
  if (prompt.length > MAX_PROMPT_CHARS) throw new Error(`prompt is longer than ${MAX_PROMPT_CHARS} characters`);
  return prompt;
}

export function clampSystemPrompt(s) { return String(s || '').slice(0, MAX_SYSTEM_PROMPT_CHARS); }

// True when p is root itself or sits below it (no prefix tricks: "git" vs "git-other").
function inside(p, root) {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// The folder a run executes in: an explicit ticket cwd (must be under the git root or the workspace root),
// else <gitRoot>/<repo>, else a per-ticket workspace folder.
export function resolveCwd({ cwd, repo, gitRoot, workspaceRoot, ticketId }) {
  const git = path.resolve(gitRoot), ws = path.resolve(workspaceRoot);
  if (cwd) {
    const p = path.resolve(cwd);
    if (!inside(p, git) && !inside(p, ws)) throw new Error(`working directory must be under ${git} or ${ws}`);
    return p;
  }
  if (repo) {
    if (repo !== path.basename(repo) || repo.startsWith('.')) throw new Error('repo must be a folder name under the git root');
    return path.join(git, repo);
  }
  return path.join(ws, `ticket-${ticketId}`);
}
```

- [ ] **Step 4: Create `src/runner/args.js`**

```js
import { checkTools, checkModel, checkPermissionMode, checkSessionId, clampSystemPrompt } from './policy.js';

// Builds the claude argv for one run. The prompt itself is written to stdin, never put on the command line,
// so argv has no free-text positional and --allowedTools (variadic) can safely go last.
export function buildArgs({ model, systemPrompt, tools, budgetUsd, permissionMode, sessionId, resume }) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', checkModel(model)];
  checkSessionId(sessionId);
  args.push(resume ? '--resume' : '--session-id', sessionId);
  const persona = clampSystemPrompt(systemPrompt);
  if (persona) args.push(`--append-system-prompt=${persona}`); // "=" form: a value starting with "-" cannot be read as a flag
  if (budgetUsd != null && budgetUsd > 0) args.push('--max-budget-usd', String(budgetUsd));
  const pm = checkPermissionMode(permissionMode);
  if (pm) args.push('--permission-mode', pm);
  const t = checkTools(tools);
  if (t.length) args.push('--allowedTools', ...t);
  return args;
}
```

- [ ] **Step 5: Create `src/runner/stream.js`**

```js
// Turns claude's stream-json lines into small events the UI renders. Unknown shapes are ignored, so a CLI
// update cannot crash a run; the final `result` line is what the runner relies on. Text comes from partial
// deltas (--include-partial-messages); whole assistant messages are skipped so nothing is shown twice.
export function parseLine(line) {
  let m;
  try { m = JSON.parse(line); } catch { return null; }
  if (!m || typeof m !== 'object') return null;
  if (m.type === 'system' && m.subtype === 'init') return { kind: 'init', session_id: m.session_id || '', model: m.model || '' };
  if (m.type === 'stream_event') {
    const ev = m.event || {};
    if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') return { kind: 'text', text: ev.delta.text || '' };
    if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') return { kind: 'tool', name: ev.content_block.name || 'tool' };
    return null;
  }
  if (m.type === 'result') {
    const ok = !m.is_error && (m.subtype === 'success' || m.subtype == null);
    const text = typeof m.result === 'string' ? m.result : '';
    return { kind: 'result', ok, text, cost_usd: m.total_cost_usd ?? m.cost_usd ?? null, session_id: m.session_id || '', error: ok ? '' : (text || m.error || `run ended with ${m.subtype || 'an error'}`) };
  }
  return null;
}

// Feeds complete lines to onLine, however stdout chunks the bytes.
export function makeLineSplitter(onLine) {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  };
}
```

- [ ] **Step 6: Create `src/runner/prompt.js`**

```js
export const RECAP_INSTRUCTIONS = 'When you finish, end your reply with two sections, exactly these headings on their own lines:\nUPDATE:\n<two or three sentences on what you did and where it stands>\nNEXT STEPS:\n<a short list of what should happen next, or "none">';

// The first message of a session carries the whole ticket; later messages carry only what Chris typed,
// because the session already holds the context.
export function buildPrompt({ ticket, agent, text = '', resume = false, comments = [] }) {
  const say = text.trim();
  if (resume) return `${say || 'Carry on with the ticket.'}\n\n${RECAP_INSTRUCTIONS}`;
  const skills = agent.skills?.length ? agent.skills.join(', ') : 'none listed';
  return [
    `# Ticket #${ticket.id}: ${ticket.title}`,
    ticket.body || '',
    '',
    ticket.recap ? `Last recap:\n${ticket.recap}\n` : '',
    comments.length ? `Recent thread:\n${comments.map((c) => `- ${c.author}: ${String(c.body).slice(0, 500)}`).join('\n')}\n` : '',
    say ? `Chris says:\n${say}\n` : 'Implement this ticket.',
    '---',
    `Area: ${ticket.area}. Priority: ${ticket.priority}.${ticket.jira_key ? ` Jira: ${ticket.jira_key}.` : ''}`,
    `You are ${agent.name}${agent.role ? ` (${agent.role})` : ''}. Skills you may use: ${skills}.`,
    'Never post to Slack, push, open a PR or publish anything from this task; prepare up to that step and report.',
    RECAP_INSTRUCTIONS,
  ].filter((l) => l !== '').join('\n');
}
```

- [ ] **Step 7: Run** — the four test files PASS (4 + 4 + 2 + 3 tests).

- [ ] **Step 8: Commit**

```bash
git add src/runner/policy.js src/runner/args.js src/runner/stream.js src/runner/prompt.js test/policy.test.js test/args.test.js test/stream.test.js test/prompt.test.js
git commit -m "feat(runner): policy, argv, stream parser and prompt builder (pure, tested)

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 3: Binary detection and the fake claude fixture

**Files:**
- Create: `src/runner/claude-bin.js`, `test/claude-bin.test.js`, `test/fixtures/fake-claude` (executable)

- [ ] **Step 1: Write the failing test `test/claude-bin.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { candidateBinaries, compareVersions, probeVersion } from '../src/runner/claude-bin.js';

test('candidateBinaries lists desktop-bundled binaries newest first, then PATH-style locations', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-home-'));
  const mk = (v, hash) => { const bin = path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code', v, hash, 'claude.app', 'Contents', 'MacOS', 'claude'); fs.mkdirSync(path.dirname(bin), { recursive: true }); fs.writeFileSync(bin, '#!/bin/sh\necho 2.1.0 (Claude Code)\n', { mode: 0o755 }); return bin; };
  const old = mk('2.1.299', 'aaa'), newest = mk('2.1.321', 'bbb'), mid = mk('2.1.317', 'ccc');
  fs.mkdirSync(path.join(home, '.claude', 'local'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'local', 'claude'), '#!/bin/sh\n', { mode: 0o755 });
  const c = candidateBinaries(home);
  assert.deepEqual(c.map((x) => x.path).slice(0, 3), [newest, mid, old]);
  assert.equal(c[0].version, '2.1.321');
  assert.equal(c[3].source, 'path');
  assert.equal(candidateBinaries(path.join(home, 'nowhere')).length, 0);
});

test('compareVersions orders dotted versions numerically', () => {
  assert.ok(compareVersions('2.1.321', '2.1.299') > 0);
  assert.ok(compareVersions('2.10.0', '2.9.9') > 0);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
});

test('probeVersion returns the --version line or empty on failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-bin-'));
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, '#!/bin/sh\necho "2.1.321 (Claude Code)"\n', { mode: 0o755 });
  assert.equal(probeVersion(bin), '2.1.321 (Claude Code)');
  assert.equal(probeVersion(path.join(dir, 'missing')), '');
});
```

- [ ] **Step 2: Run to verify it fails** — `node --no-warnings --test test/claude-bin.test.js` → FAIL.

- [ ] **Step 3: Create `src/runner/claude-bin.js`**

```js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

// Where the claude CLI lives on this Mac. The desktop app bundles one copy per version under
// ~/Library/Application Support/Claude/claude-code/<version>/<hash>/claude.app/...; it is not on PATH.
export function candidateBinaries(home = os.homedir()) {
  const out = [];
  const root = path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code');
  if (fs.existsSync(root)) {
    const versions = fs.readdirSync(root).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort(compareVersions).reverse();
    for (const v of versions) {
      for (const hash of fs.readdirSync(path.join(root, v))) {
        const bin = path.join(root, v, hash, 'claude.app', 'Contents', 'MacOS', 'claude');
        if (fs.existsSync(bin)) out.push({ path: bin, version: v, source: 'desktop' });
      }
    }
  }
  for (const p of [path.join(home, '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']) {
    if (fs.existsSync(p)) out.push({ path: p, version: '', source: 'path' });
  }
  return out;
}

export function probeVersion(bin) {
  const env = { ...process.env };
  delete env.CLAUDECODE; // a nested-session marker makes the CLI refuse to start
  try { return execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 10000, env }).trim(); }
  catch { return ''; }
}
```

- [ ] **Step 4: Create the fake CLI `test/fixtures/fake-claude`** (ESM because the package is `"type": "module"`; make it executable with `chmod +x`)

```js
#!/usr/bin/env node
// Stands in for the claude CLI in tests: emits the stream-json shapes the runner parses, records what it was
// given, and never calls any API. FAKE_CLAUDE_MODE = ok (default) | fail | slow (hangs until killed).
import fs from 'node:fs';

const argv = process.argv.slice(2);
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', () => {
  if (process.env.FAKE_CLAUDE_RECORD) fs.writeFileSync(process.env.FAKE_CLAUDE_RECORD, JSON.stringify({ argv, prompt, cwd: process.cwd(), env: { CLAUDECODE: process.env.CLAUDECODE ?? null, PATH: process.env.PATH } }));
  const mode = process.env.FAKE_CLAUDE_MODE || 'ok';
  const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : ''; };
  const sid = at('--session-id') || at('--resume') || 'sess';
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  out({ type: 'system', subtype: 'init', session_id: sid, model: 'fake-model' });
  if (mode === 'slow') { setTimeout(() => {}, 120000); return; } // keep the process alive until it is killed
  out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Read' } } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'world' } } });
  if (mode === 'fail') { out({ type: 'result', subtype: 'error_max_budget', is_error: true, result: 'budget exceeded', session_id: sid }); process.exit(1); }
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Hello world\n\nUPDATE:\nDid the thing.\nNEXT STEPS:\nnone', total_cost_usd: 0.0123, session_id: sid });
  process.exit(0);
});
```

Then `chmod +x test/fixtures/fake-claude` and check `git diff --stat` later shows mode `100755`.

- [ ] **Step 5: Smoke the fixture by hand** — `echo "hi" | FAKE_CLAUDE_MODE=ok test/fixtures/fake-claude --session-id abc` prints five JSON lines ending in the `result`; `FAKE_CLAUDE_MODE=fail …` exits 1 after the error result.

- [ ] **Step 6: Run** — `node --no-warnings --test test/claude-bin.test.js` → 3 PASS.

- [ ] **Step 7: Commit**

```bash
git add src/runner/claude-bin.js test/claude-bin.test.js test/fixtures/fake-claude
git commit -m "feat(runner): claude binary detection and a fake CLI fixture for tests

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 4: The Runner

**Files:**
- Create: `src/runner/runner.js`, `test/runner.test.js`

- [ ] **Step 1: Write the failing tests `test/runner.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, all } from '../src/db.js';
import { Runner } from '../src/runner/runner.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-claude');

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-run-'));
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db);
  const gitRoot = path.join(tmp, 'git'); fs.mkdirSync(path.join(gitRoot, 'repo-a'), { recursive: true });
  const cfg = { gitRoot, workspaceRoot: path.join(tmp, 'workspaces') };
  run(db, "INSERT INTO agents (name, role, system_prompt, skills, allowed_tools, default_model, permission_mode, max_budget_usd) VALUES ('Engineer', 'Builds it', 'You are the Engineer.', '[\"tdd\"]', '[\"Read\",\"Bash(git *)\"]', 'opus', 'acceptEdits', 1.5)");
  run(db, "INSERT INTO agents (name) VALUES ('CEO')");
  run(db, "INSERT INTO tickets (title, body, repo, agent_id) VALUES ('Fix the mart', 'Rows double.', 'repo-a', 1)");
  run(db, "INSERT INTO tickets (title) VALUES ('No repo, no agent')");
  const notes = [];
  const runner = new Runner({ db, cfg, bin: FAKE, notify: (n) => notes.push(n) });
  const record = path.join(tmp, 'record.json');
  process.env.FAKE_CLAUDE_RECORD = record;
  return { db, cfg, runner, notes, record, tmp };
}
const ended = (runner, id) => new Promise((res) => runner.on('event', (ev) => { if (ev.run_id === id && ev.kind === 'end') res(ev); }));
const events = (runner) => { const list = []; runner.on('event', (ev) => list.push(ev)); return list; };

test('a first run spawns claude with the agent settings, streams, and saves the result', async () => {
  const { db, runner, notes, record } = setup();
  const seen = events(runner);
  delete process.env.FAKE_CLAUDE_MODE;
  const r = runner.start({ ticketId: 1, text: 'Start with the unit test.' });
  assert.equal(r.resume, false);
  assert.match(r.session_id, /^[0-9a-f-]{36}$/);
  assert.equal(r.model, 'opus');
  assert.ok(r.cwd.endsWith('/git/repo-a'));
  assert.deepEqual(runner.runningTicketIds(), [1]);
  const end = await ended(runner, r.id);
  assert.equal(end.status, 'done');
  const rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.ok(rec.argv.includes('--session-id') && rec.argv.includes(r.session_id));
  assert.ok(rec.argv.includes('--append-system-prompt=You are the Engineer.'));
  assert.ok(rec.argv.includes('--max-budget-usd') && rec.argv[rec.argv.indexOf('--max-budget-usd') + 1] === '1.5');
  assert.ok(rec.argv.includes('--permission-mode') && rec.argv[rec.argv.indexOf('--permission-mode') + 1] === 'acceptEdits');
  assert.deepEqual(rec.argv.slice(rec.argv.indexOf('--allowedTools') + 1), ['Read', 'Bash(git *)']);
  assert.match(rec.prompt, /^# Ticket #1: Fix the mart/);
  assert.match(rec.prompt, /Chris says:\nStart with the unit test\./);
  assert.equal(rec.cwd, r.cwd);
  assert.equal(rec.env.CLAUDECODE, null);
  assert.ok(rec.env.PATH.startsWith('/opt/homebrew/bin:'));
  const kinds = seen.filter((e) => e.run_id === r.id).map((e) => e.kind);
  assert.deepEqual(kinds, ['init', 'tool', 'text', 'text', 'result', 'end']);
  const row = get(db, 'SELECT * FROM runs WHERE id = ?', r.id);
  assert.deepEqual([row.status, row.cost_usd, row.exit_code, row.session_id === r.session_id], ['done', 0.0123, 0, true]);
  assert.match(row.result, /UPDATE:/);
  const comments = all(db, 'SELECT author, body, run_id FROM comments WHERE ticket_id = 1 ORDER BY id');
  assert.deepEqual(comments.map((c) => c.author), ['you', 'claude']);
  assert.equal(comments[0].body, 'Start with the unit test.');
  assert.match(comments[1].body, /^Hello world/);
  assert.equal(comments[1].run_id, r.id);
  assert.equal(all(db, "SELECT kind FROM ticket_events WHERE ticket_id = 1 AND kind = 'run'").length, 2);
  assert.deepEqual(notes.map((n) => n.title), ['Run finished']);
  assert.deepEqual(runner.runningTicketIds(), []);
});

test('a second run for the same ticket and agent resumes the session with a short prompt', async () => {
  const { runner, record } = setup();
  const first = runner.start({ ticketId: 1, text: 'one' });
  await ended(runner, first.id);
  const second = runner.start({ ticketId: 1, text: 'two' });
  assert.equal(second.resume, true);
  assert.equal(second.session_id, first.session_id);
  await ended(runner, second.id);
  const rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.ok(rec.argv.includes('--resume') && rec.argv[rec.argv.indexOf('--resume') + 1] === first.session_id);
  assert.equal(rec.argv.includes('--session-id'), false);
  assert.match(rec.prompt, /^two\n\n/);
  assert.equal(rec.prompt.includes('# Ticket'), false);
});

test('no agent on the ticket means the CEO runs it; no repo means a workspace folder is created', async () => {
  const { runner, cfg } = setup();
  const r = runner.start({ ticketId: 2 });
  assert.equal(r.agent_id, 2);
  assert.equal(r.cwd, path.join(cfg.workspaceRoot, 'ticket-2'));
  assert.ok(fs.existsSync(r.cwd));
  await ended(runner, r.id);
});

test('a failed run is recorded with the CLI error and a system comment', async () => {
  const { db, runner, notes } = setup();
  process.env.FAKE_CLAUDE_MODE = 'fail';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    const end = await ended(runner, r.id);
    assert.equal(end.status, 'failed');
    const row = get(db, 'SELECT * FROM runs WHERE id = ?', r.id);
    assert.deepEqual([row.status, row.error, row.exit_code], ['failed', 'budget exceeded', 1]);
    assert.equal(row.result, 'Hello world'); // streamed text kept for the record
    const last = get(db, 'SELECT author, body FROM comments WHERE ticket_id = 1 ORDER BY id DESC LIMIT 1');
    assert.equal(last.author, 'system');
    assert.match(last.body, /^Run failed: budget exceeded/);
    assert.equal(notes[0].title, 'Run failed');
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('stop kills the process and records stopped; a second run on a busy ticket is refused', async () => {
  const { db, runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    assert.throws(() => runner.start({ ticketId: 1, text: 'again' }), /already in progress/);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(runner.stop(r.id), true);
    const end = await ended(runner, r.id);
    assert.equal(end.status, 'stopped');
    assert.equal(get(db, 'SELECT status FROM runs WHERE id = ?', r.id).status, 'stopped');
    assert.equal(runner.stop(r.id), false);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('policy failures are refused before any row or process exists', () => {
  const { db, runner } = setup();
  run(db, "UPDATE tickets SET cwd = '/etc' WHERE id = 1");
  assert.throws(() => runner.start({ ticketId: 1 }), /must be under/);
  run(db, "UPDATE tickets SET cwd = '' WHERE id = 1");
  run(db, "UPDATE agents SET allowed_tools = '[\"--dangerously-skip-permissions\"]' WHERE id = 1");
  assert.throws(() => runner.start({ ticketId: 1 }), /not accepted/);
  assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0);
  assert.throws(() => runner.start({ ticketId: 999 }), /ticket not found/);
  const noBin = new Runner({ db, cfg: { gitRoot: '/tmp', workspaceRoot: '/tmp' }, bin: '/nope/claude' });
  assert.throws(() => noBin.start({ ticketId: 2 }), /claude binary/);
});

test('a run that overruns run_timeout_min is killed and marked failed', async () => {
  const { db, runner } = setup();
  run(db, "INSERT INTO settings (key, value) VALUES ('run_timeout_min', '0.005')"); // 0.3 s
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    const end = await ended(runner, r.id);
    assert.equal(end.status, 'failed');
    assert.match(get(db, 'SELECT error FROM runs WHERE id = ?', r.id).error, /timed out/);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});
```

- [ ] **Step 2: Run to verify it fails** — `node --no-warnings --test test/runner.test.js` → FAIL (`runner.js` missing).

- [ ] **Step 3: Create `src/runner/runner.js`**

```js
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { get, run as dbRun, all, parseRow, addEvent } from '../db.js';
import { resolveModel } from '../agents.js';
import { getSetting } from '../settings.js';
import { buildArgs } from './args.js';
import { resolveCwd, checkPrompt } from './policy.js';
import { parseLine, makeLineSplitter } from './stream.js';
import { buildPrompt } from './prompt.js';

// Owns every claude child process. One run per ticket at a time. Emits 'event' with
// { run_id, ticket_id, kind: init | tool | text | result | end, ... } for the SSE stream.
export class Runner extends EventEmitter {
  constructor({ db, cfg, bin = '', spawnImpl = spawn, notify = () => {} }) {
    super();
    this.db = db; this.cfg = cfg; this.binOverride = bin; this.spawnImpl = spawnImpl; this.notify = notify;
    this.active = new Map(); // run id -> { child, ticketId, text, stderr, result, ended, stopped, timedOut }
  }

  bin() { return this.binOverride || getSetting(this.db, 'claude_bin'); }
  runningTicketIds() { return [...this.active.values()].map((s) => s.ticketId); }
  activeRunId(ticketId) { for (const [id, s] of this.active) if (s.ticketId === ticketId) return id; return null; }

  // Starts a run. `text` is what Chris typed (empty for the Run button). Throws before any row or process
  // exists when something is not allowed.
  start({ ticketId, agentId = null, text = '', parentRunId = null }) {
    const db = this.db;
    const ticket = parseRow(get(db, 'SELECT * FROM tickets WHERE id = ?', ticketId));
    if (!ticket) throw new Error('ticket not found');
    if (this.activeRunId(ticketId) != null) throw new Error('a run is already in progress for this ticket');
    const aid = agentId ?? ticket.agent_id ?? get(db, "SELECT id FROM agents WHERE name = 'CEO'")?.id ?? null;
    const agent = aid ? parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', aid)) : null;
    if (!agent) throw new Error('pick an agent first');
    const bin = this.bin();
    if (!bin || !fs.existsSync(bin)) throw new Error('claude binary not set or missing: open Settings');
    const model = ticket.model_override || resolveModel(db, agent.id);
    const gitRoot = getSetting(db, 'git_root') || this.cfg.gitRoot;
    const cwd = resolveCwd({ cwd: ticket.cwd, repo: ticket.repo || agent.default_repo, gitRoot, workspaceRoot: this.cfg.workspaceRoot, ticketId });
    const previous = get(db, "SELECT session_id FROM runs WHERE ticket_id = ? AND agent_id = ? AND session_id <> '' AND status = 'done' ORDER BY id DESC LIMIT 1", ticketId, agent.id);
    const resume = !!previous;
    const sessionId = resume ? previous.session_id : crypto.randomUUID();
    const comments = all(db, 'SELECT author, body FROM comments WHERE ticket_id = ? ORDER BY id DESC LIMIT 6', ticketId).reverse();
    const prompt = checkPrompt(buildPrompt({ ticket, agent, text, resume, comments }));
    const settingBudget = Number(getSetting(db, 'run_budget_usd'));
    const budget = ticket.budget_usd ?? agent.max_budget_usd ?? (Number.isFinite(settingBudget) && settingBudget > 0 ? settingBudget : null);
    const args = buildArgs({ model, systemPrompt: agent.system_prompt, tools: agent.allowed_tools, budgetUsd: budget, permissionMode: agent.permission_mode, sessionId, resume });
    fs.mkdirSync(cwd, { recursive: true });

    const r = dbRun(db, 'INSERT INTO runs (ticket_id, agent_id, parent_run_id, session_id, model, status, prompt, cwd) VALUES (?,?,?,?,?,?,?,?)', ticketId, agent.id, parentRunId, sessionId, model, 'running', prompt, cwd);
    const runId = Number(r.lastInsertRowid);
    if (text.trim()) dbRun(db, 'INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, ?, ?, ?, ?)', ticketId, 'you', agent.id, runId, text.trim());
    addEvent(db, ticketId, 'run', `run #${runId} started with ${agent.name} (${model})${resume ? ', resuming the session' : ''}`);

    // A Finder-launched app has a minimal PATH; CLAUDECODE/CLAUDE_CODE_* mark a nested session and must not leak in.
    const env = { ...process.env, PATH: ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', process.env.PATH || ''].join(':') };
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k];
    const child = this.spawnImpl(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const state = { child, ticketId, text: '', stderr: '', result: null, ended: false, stopped: false, timedOut: false };
    this.active.set(runId, state);
    const emit = (ev) => this.emit('event', { run_id: runId, ticket_id: ticketId, ...ev });

    const onLine = makeLineSplitter((line) => {
      const ev = parseLine(line);
      if (!ev) return;
      if (ev.kind === 'text') state.text += ev.text;
      if (ev.kind === 'result') state.result = ev;
      emit(ev);
    });
    child.stdout.setEncoding('utf8'); child.stdout.on('data', onLine);
    child.stderr.setEncoding('utf8'); child.stderr.on('data', (c) => { state.stderr = (state.stderr + c).slice(-20000); });
    const minutes = Number(getSetting(db, 'run_timeout_min'));
    const timer = minutes > 0 ? setTimeout(() => { state.timedOut = true; child.kill('SIGTERM'); }, minutes * 60000) : null;
    child.on('error', (e) => this.finish(runId, { status: 'failed', error: e.message }));
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const res = state.result;
      if (state.stopped) this.finish(runId, { status: 'stopped', error: 'stopped by Chris', result: state.text, exit_code: code });
      else if (state.timedOut) this.finish(runId, { status: 'failed', error: `timed out after ${minutes} min`, result: state.text, exit_code: code });
      else if (res && res.ok) this.finish(runId, { status: 'done', result: res.text || state.text, cost_usd: res.cost_usd, session_id: res.session_id || sessionId, exit_code: code });
      else this.finish(runId, { status: 'failed', error: res?.error || state.stderr.trim().split('\n').slice(-5).join('\n') || `claude exited with code ${code}`, result: state.text, cost_usd: res?.cost_usd ?? null, exit_code: code });
    });
    child.stdin.on('error', () => {}); // the child may exit before reading stdin (e.g. bad binary); the close handler reports it
    child.stdin.end(prompt);
    return { id: runId, ticket_id: ticketId, agent_id: agent.id, model, session_id: sessionId, cwd, resume };
  }

  finish(runId, { status, result = '', error = '', cost_usd = null, session_id = null, exit_code = null }) {
    const state = this.active.get(runId);
    if (!state || state.ended) return;
    state.ended = true;
    this.active.delete(runId);
    const db = this.db;
    dbRun(db, "UPDATE runs SET status = ?, result = ?, error = ?, cost_usd = ?, exit_code = ?, session_id = COALESCE(?, session_id), ended_at = datetime('now') WHERE id = ?", status, result, error, cost_usd, exit_code, session_id, runId);
    const row = get(db, 'SELECT * FROM runs WHERE id = ?', runId);
    const body = status === 'done' ? (result || '(no text)') : `Run ${status}: ${error}${result ? `\n\n${result}` : ''}`;
    dbRun(db, 'INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, ?, ?, ?, ?)', row.ticket_id, status === 'done' ? 'claude' : 'system', row.agent_id, runId, body);
    addEvent(db, row.ticket_id, 'run', `run #${runId} ${status}${cost_usd != null ? ` ($${Number(cost_usd).toFixed(2)})` : ''}`);
    dbRun(db, "UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", row.ticket_id);
    this.emit('event', { run_id: runId, ticket_id: row.ticket_id, kind: 'end', status, error, cost_usd });
    const t = get(db, 'SELECT title FROM tickets WHERE id = ?', row.ticket_id);
    this.notify({ title: status === 'done' ? 'Run finished' : `Run ${status}`, body: t?.title || '', ticket_id: row.ticket_id });
  }

  stop(runId) {
    const s = this.active.get(runId);
    if (!s) return false;
    s.stopped = true;
    s.child.kill('SIGTERM');
    const t = setTimeout(() => { if (!s.ended) s.child.kill('SIGKILL'); }, 5000);
    t.unref?.();
    return true;
  }

  stopAll() { for (const id of [...this.active.keys()]) this.stop(id); }
}
```

- [ ] **Step 4: Run** — `node --no-warnings --test test/runner.test.js` → 7 PASS. If the `close` event's `code` is `null` on SIGTERM (it is on macOS), the stop test still passes because it checks `status`; if the timeout test is flaky at 0.3 s, raise `run_timeout_min` to `0.01` (0.6 s) in the test.

- [ ] **Step 5: Commit**

```bash
git add src/runner/runner.js test/runner.test.js
git commit -m "feat(runner): spawn, stream, record and stop claude runs

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 5: SSE stream route and the `onStream` hook in `src/http.js`

**Files:**
- Create: `src/runner/sse.js`
- Modify: `src/http.js`, `test/http.test.js`

- [ ] **Step 0: Rewrite `test/helpers.js`** so test apps have a runner, a real temp git root and a workspace root (the old `/Users/x/Developer/git` path cannot be created). `makeApi` still accepts the old `dispatcher` key until Task 6; passing `runner` as well is harmless. After this step `test/api.test.js`'s dispatch test fails until Task 6 removes it — expected; run only `test/http.test.js` in this task.

```js
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { makeApi } from '../src/api.js';
import { seedAgents } from '../src/seed.js';
import { Runner } from '../src/runner/runner.js';

export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
export const FAKE_CLAUDE = path.join(FIXTURES, 'fake-claude');

export function testCfg() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-board-'));
  fs.mkdirSync(path.join(tmp, 'git', 'data-domain-policy'), { recursive: true });
  return {
    dbPath: ':memory:', watcherState: path.join(FIXTURES, 'state.json'), paperclipRoot: path.join(tmp, 'nope'),
    claudeHome: path.join(tmp, 'nope'), gitRoot: path.join(tmp, 'git'), workspaceRoot: path.join(tmp, 'workspaces'), tmp,
  };
}

export function testApp() {
  const cfg = testCfg();
  const db = openDb(cfg.dbPath);
  seedAgents(db);
  const runner = new Runner({ db, cfg, bin: FAKE_CLAUDE });
  const api = makeApi({ db, cfg, runner });
  return { db, cfg, api, runner };
}

export const ended = (runner, id) => new Promise((res) => runner.on('event', (ev) => { if (ev.run_id === id && ev.kind === 'end') res(ev); }));
```

- [ ] **Step 1: Write the failing test** — append to `test/http.test.js` (add `import { Runner } from '../src/runner/runner.js';`, `import { streamRun } from '../src/runner/sse.js';`, `import { run } from '../src/db.js';`, and `import { testApp, FAKE_CLAUDE as FAKE } from './helpers.js';` replacing the old helpers import):

```js
async function readSse(url) {
  const res = await fetch(url);
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const text = await res.text();
  return text.split('\n\n').filter((b) => b.startsWith('event:')).map((b) => { const [e, d] = b.split('\n'); return { event: e.slice(7), data: JSON.parse(d.slice(6)) }; });
}

test('GET /api/runs/:id/stream replays and follows a run, then ends', async () => {
  const { api, db, cfg } = testApp();
  run(db, "INSERT INTO tickets (title, agent_id) VALUES ('t', 1)");
  const runner = new Runner({ db, cfg, bin: FAKE });
  const s = await serve({ api, token: 'secret', onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }) });
  try {
    assert.equal((await fetch(`${s.base}/api/runs/1/stream`)).status, 401);
    const r = runner.start({ ticketId: 1, text: 'go' });
    const events = await readSse(`${s.base}/api/runs/${r.id}/stream?token=secret`);
    const kinds = events.map((e) => e.event);
    assert.ok(kinds.includes('text') && kinds[kinds.length - 1] === 'end', kinds.join(','));
    assert.equal(events[events.length - 1].data.status, 'done');
    // a finished run replays its result and ends at once
    const again = await readSse(`${s.base}/api/runs/${r.id}/stream?token=secret`);
    assert.deepEqual(again.map((e) => e.event), ['text', 'end']);
    assert.match(again[0].data.text, /^Hello world/);
    const missing = await readSse(`${s.base}/api/runs/999/stream?token=secret`);
    assert.deepEqual(missing.map((e) => e.event), ['end']);
    assert.equal(missing[0].data.status, 'failed');
  } finally { await s.close(); }
});
```

(`seedAgents` runs in `testApp()`, so agent id 1 is Analytics Engineer, whose `default_repo` `data-domain-policy` exists under the temp git root.)

- [ ] **Step 2: Run to verify it fails** — `node --no-warnings --test test/http.test.js` → FAIL (`sse.js` missing / `onStream` ignored).

- [ ] **Step 3: Create `src/runner/sse.js`**

```js
import { get } from '../db.js';

// One run as server-sent events: the text so far (replay), then live events, then `end`. A finished run
// replays its stored result and ends immediately. EventSource cannot set headers, which is why the
// token is accepted as ?token= on this route.
export function streamRun({ runner, db, runId, res }) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
  const send = (ev) => res.write(`event: ${ev.kind}\ndata: ${JSON.stringify(ev)}\n\n`);
  const row = get(db, 'SELECT * FROM runs WHERE id = ?', runId);
  if (!row) { send({ kind: 'end', run_id: runId, status: 'failed', error: 'run not found' }); res.end(); return; }
  const state = runner.active.get(runId);
  if (!state) {
    send({ kind: 'text', run_id: runId, text: row.result || '', replay: true });
    send({ kind: 'end', run_id: runId, status: row.status, error: row.error, cost_usd: row.cost_usd });
    res.end();
    return;
  }
  if (state.text) send({ kind: 'text', run_id: runId, text: state.text, replay: true });
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
  const cleanup = () => { clearInterval(heartbeat); runner.off('event', onEvent); };
  const onEvent = (ev) => {
    if (ev.run_id !== runId) return;
    send(ev);
    if (ev.kind === 'end') { cleanup(); res.end(); }
  };
  runner.on('event', onEvent);
  res.on('close', cleanup);
}
```

- [ ] **Step 4: `src/http.js`** — accept `onStream` and route it after the auth checks:

```js
export function createHandler({ api, token = '', staticDir = null, onStream = null }) {
  // …
      if (url.pathname.startsWith('/api/')) {
        if (!hostAllowed(req)) return send(403, { error: 'forbidden host' });
        if (!originAllowed(req)) return send(403, { error: 'forbidden origin' });
        if (!authorized(req, url, token)) return send(401, { error: 'unauthorized' });
        const stream = onStream && req.method === 'GET' && url.pathname.match(/^\/api\/runs\/(\d+)\/stream$/);
        if (stream) return onStream(Number(stream[1]), req, res);
        // … existing JSON dispatch unchanged
```

- [ ] **Step 5: Run** — `node --no-warnings --test test/http.test.js` → all PASS (7). (`npm test` still fails on the dispatch test until Task 6.)

- [ ] **Step 6: Commit**

```bash
git add src/runner/sse.js src/http.js test/http.test.js test/helpers.js
git commit -m "feat(http): server-sent events for a run; test helpers get a runner and temp roots

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 6: API routes (thread, runs, settings, board extras), remove the dispatch stub, server wiring

**Files:**
- Modify: `src/api.js`, `server.js`, `test/api.test.js`
- Delete: `src/dispatch.js`

- [ ] **Step 1: Update the tests first** (`test/helpers.js` was rewritten in Task 5)

In `test/api.test.js`: delete the test `'dispatch is a stub that writes a brief and says so'` and the `fs` import; add `import { ended } from './helpers.js';` (merge with the existing helpers import) and these tests:

```js
test('thread: comments, runs, stop and the running flag on the board', async () => {
  const { api, db, runner } = testApp();
  const agents = await api('GET', '/api/agents', {}, {});
  const ae = agents.find((p) => p.name === 'Analytics Engineer');
  const t = await api('POST', '/api/tickets', {}, { title: 'Fix the mart', area: 'work', agent_id: ae.id, repo: 'data-domain-policy' });
  await api('POST', `/api/tickets/${t.id}/comments`, {}, { body: 'a plain note' });
  let thread = await api('GET', `/api/tickets/${t.id}/thread`, {}, {});
  assert.deepEqual(thread.comments.map((c) => [c.author, c.body]), [['you', 'a plain note']]);
  assert.equal(thread.active_run_id, null);
  await assert.rejects(api('POST', `/api/tickets/${t.id}/comments`, {}, { body: '  ' }), /body is required/);
  const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'go' });
  assert.equal(r.status, 'running');
  assert.equal((await api('GET', '/api/board', {}, {})).running.includes(t.id), true);
  await assert.rejects(api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'again' }), /already in progress/);
  await ended(runner, r.id);
  thread = await api('GET', `/api/tickets/${t.id}/thread`, {}, {});
  assert.deepEqual(thread.comments.map((c) => c.author), ['you', 'you', 'claude']);
  assert.equal(thread.comments[1].agent_name, 'Analytics Engineer');
  assert.equal(thread.runs[0].status, 'done');
  assert.equal(thread.runs[0].cost_usd, 0.0123);
  const one = await api('GET', `/api/runs/${r.id}`, {}, {});
  assert.equal(one.id, r.id);
  assert.equal((await api('POST', `/api/runs/${r.id}/stop`, {}, {})).stopped, false);
  await assert.rejects(api('GET', '/api/runs/999', {}, {}), /not found/);
  // picking a different agent for a run, and the ticket budget field
  const ceo = agents.find((p) => p.name === 'Home Admin');
  await api('PATCH', `/api/tickets/${t.id}`, {}, { budget_usd: '0.5' });
  const r2 = await api('POST', `/api/tickets/${t.id}/runs`, {}, { agent_id: ceo.id });
  assert.equal(r2.agent_id, ceo.id);
  await ended(runner, r2.id);
  assert.equal((await api('GET', `/api/tickets/${t.id}`, {}, {})).budget_usd, 0.5);
  await assert.rejects(api('PATCH', `/api/tickets/${t.id}`, {}, { budget_usd: '-1' }), /budget_usd/);
});

test('settings: read, validate, write; detect claude binaries', async () => {
  const { api, cfg } = testApp();
  const s = await api('GET', '/api/settings', {}, {});
  assert.equal(s.default_model, 'sonnet');
  assert.equal(s.watcher_sync, '0');
  const bin = path.join(cfg.tmp, 'claude'); fs.writeFileSync(bin, '#!/bin/sh\necho 9.9.9 (Claude Code)\n', { mode: 0o755 });
  const u = await api('PATCH', '/api/settings', {}, { claude_bin: bin, default_model: 'opus', run_budget_usd: '3', run_timeout_min: '45', watcher_sync: '1', git_root: cfg.gitRoot });
  assert.deepEqual([u.claude_bin, u.default_model, u.run_budget_usd, u.run_timeout_min, u.watcher_sync], [bin, 'opus', '3', '45', '1']);
  await assert.rejects(api('PATCH', '/api/settings', {}, { claude_bin: '/nope/claude' }), /not found/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { default_model: 'gpt' }), /model/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { run_budget_usd: 'lots' }), /run_budget_usd/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { run_timeout_min: '-5' }), /run_timeout_min/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { git_root: '/nope/dir' }), /git_root/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { bogus: '1' }), /unknown setting/);
  const d = await api('POST', '/api/settings/detect-claude', {}, {});
  assert.ok(Array.isArray(d.candidates));
  assert.equal(d.current.path, bin);
  assert.equal(d.current.version, '9.9.9 (Claude Code)');
  const board = await api('GET', '/api/board', {}, {});
  assert.equal(board.watcher.enabled, true);
});

test('agents accept a permission mode; board lists epics separately', async () => {
  const { api } = testApp();
  const a = await api('POST', '/api/agents', {}, { name: 'Planner', permission_mode: 'plan' });
  assert.equal(a.permission_mode, 'plan');
  await assert.rejects(api('POST', '/api/agents', {}, { name: 'Danger', permission_mode: 'bypassPermissions' }), /permission mode/);
  await api('POST', '/api/tickets', {}, { title: 'Big epic', tags: 'epic, AC-1', status: 'in_progress' });
  await api('POST', '/api/tickets', {}, { title: 'Small story', tags: 'story' });
  const board = await api('GET', '/api/board', {}, {});
  assert.deepEqual(board.epics.map((t) => t.title), ['Big epic']);
  assert.equal(board.columns.in_progress.some((t) => t.title === 'Big epic'), false);
  assert.equal(board.columns.backlog.some((t) => t.title === 'Small story'), true);
});
```

Add `import fs from 'node:fs'; import path from 'node:path';` for the settings test.

- [ ] **Step 2: Run to verify it fails** — `npm test` → FAIL (routes missing, dispatch import).

- [ ] **Step 3: `src/api.js`**

Imports: remove `import { buildBrief } from './dispatch.js';`; add

```js
import { getSettings, setSetting, SETTING_DEFAULTS } from './settings.js';
import { candidateBinaries, probeVersion } from './runner/claude-bin.js';
import { PERMISSION_MODES } from './runner/policy.js';
import fs from 'node:fs';
```

Fields: `TICKET_FIELDS` gains `'budget_usd'`; `AGENT_FIELDS` gains `'permission_mode'`.

`validateTicket`: add

```js
  if ('budget_usd' in out) {
    out.budget_usd = out.budget_usd === '' || out.budget_usd == null ? null : Number(out.budget_usd);
    if (out.budget_usd !== null && !(Number.isFinite(out.budget_usd) && out.budget_usd >= 0)) throw new HttpError(400, 'budget_usd must be a number of dollars or blank');
  }
```

`validateAgent`: add

```js
  if ('permission_mode' in out) { out.permission_mode = out.permission_mode || ''; if (!PERMISSION_MODES.includes(out.permission_mode)) throw new HttpError(400, `permission mode must be blank or one of ${PERMISSION_MODES.filter(Boolean).join(', ')}`); }
```

Signature: `export function makeApi({ db, cfg, runner })`. Health route: `dispatcher: dispatcher.name` → `claude_bin: getSettings(db).claude_bin`.

Board route: after building `columns`, split epics out and add the extras:

```js
    const rows = all(db, sql, ...params).map(parseRow);
    const epics = rows.filter((r) => r.tags.includes('epic'));
    const columns = Object.fromEntries(STATUSES.map((s) => [s, []]));
    for (const r of rows) if (!r.tags.includes('epic')) columns[r.status].push(r);
    return { columns, epics, statuses: STATUSES, running: runner.runningTicketIds(), watcher: { ...watcherSummary(db), enabled: getSettings(db).watcher_sync === '1' } };
```

Remove the `/api/tickets/:id/brief` and `/api/tickets/:id/dispatch` routes. Add, after the ticket events route:

```js
  on('GET', '/api/tickets/:id/thread', ({ params }) => {
    const id = Number(params.id);
    if (!get(db, 'SELECT id FROM tickets WHERE id = ?', id)) throw new HttpError(404, 'ticket not found');
    return {
      comments: all(db, 'SELECT c.*, a.name AS agent_name, a.emoji AS agent_emoji FROM comments c LEFT JOIN agents a ON a.id = c.agent_id WHERE c.ticket_id = ? ORDER BY c.id', id),
      runs: all(db, 'SELECT r.id, r.agent_id, r.session_id, r.model, r.status, r.error, r.cost_usd, r.cwd, r.started_at, r.ended_at, a.name AS agent_name FROM runs r LEFT JOIN agents a ON a.id = r.agent_id WHERE r.ticket_id = ? ORDER BY r.id DESC', id),
      active_run_id: runner.activeRunId(id),
    };
  });
  on('POST', '/api/tickets/:id/comments', ({ params, body }) => {
    const id = Number(params.id);
    if (!get(db, 'SELECT id FROM tickets WHERE id = ?', id)) throw new HttpError(404, 'ticket not found');
    const text = String(body.body || '').trim();
    if (!text) throw new HttpError(400, 'body is required');
    run(db, "INSERT INTO comments (ticket_id, author, body) VALUES (?, 'you', ?)", id, text);
    run(db, "UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", id);
    return { ok: true };
  });
  on('POST', '/api/tickets/:id/runs', ({ params, body }) => {
    const id = Number(params.id);
    if (!get(db, 'SELECT id FROM tickets WHERE id = ?', id)) throw new HttpError(404, 'ticket not found');
    const agentId = body.agent_id ? Number(body.agent_id) : null;
    if (agentId && !get(db, 'SELECT id FROM agents WHERE id = ?', agentId)) throw new HttpError(400, 'agent not found');
    try { const r = runner.start({ ticketId: id, agentId, text: String(body.text || '') }); return { ...r, status: 'running' }; }
    catch (e) { throw new HttpError(400, e.message); }
  });
  on('GET', '/api/runs/:id', ({ params }) => { const r = get(db, 'SELECT * FROM runs WHERE id = ?', Number(params.id)); if (!r) throw new HttpError(404, 'run not found'); return r; });
  on('POST', '/api/runs/:id/stop', ({ params }) => ({ stopped: runner.stop(Number(params.id)) }));

  on('GET', '/api/settings', () => getSettings(db));
  on('PATCH', '/api/settings', ({ body }) => {
    for (const [k, v] of Object.entries(body)) {
      if (!(k in SETTING_DEFAULTS)) throw new HttpError(400, `unknown setting ${k}`);
      const s = String(v ?? '');
      if (k === 'claude_bin' && s && !fs.existsSync(s)) throw new HttpError(400, 'claude_bin not found on disk');
      if (k === 'default_model' && !MODELS.includes(s)) throw new HttpError(400, `default_model must be one of ${MODELS.join(', ')}`);
      if (k === 'run_budget_usd' && s && !(Number.isFinite(Number(s)) && Number(s) >= 0)) throw new HttpError(400, 'run_budget_usd must be a number of dollars or blank');
      if (k === 'run_timeout_min' && !(Number.isInteger(Number(s)) && Number(s) >= 0)) throw new HttpError(400, 'run_timeout_min must be a whole number of minutes (0 = no limit)');
      if (k === 'watcher_sync' && !['0', '1'].includes(s)) throw new HttpError(400, 'watcher_sync must be 0 or 1');
      if (k === 'git_root' && s && !fs.existsSync(s)) throw new HttpError(400, 'git_root folder not found');
      setSetting(db, k, s);
    }
    return getSettings(db);
  });
  on('POST', '/api/settings/detect-claude', () => {
    const candidates = candidateBinaries();
    const current = getSettings(db).claude_bin;
    return { candidates, current: current ? { path: current, version: probeVersion(current) } : null, first_version: candidates[0] ? probeVersion(candidates[0].path) : '' };
  });
```

(`run_timeout_min` must accept the test's `'45'` and reject `'-5'`; the settings test in Task 1 used `0.005` by inserting straight into the table, which the API would refuse — that is intended.)

- [ ] **Step 4: Delete `src/dispatch.js`** (`git rm src/dispatch.js`) and remove `outbox` references: `grep -rn "outbox\|dispatch" src server.js test bin README.md` → fix README later in Task 10; code must be clean now.

- [ ] **Step 5: `server.js`**

```js
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './src/config.js';
import { openDb } from './src/db.js';
import { makeApi } from './src/api.js';
import { seedAll, seedOrgChart } from './src/seed.js';
import { syncWatcher } from './src/sources/watcher.js';
import { createHandler } from './src/http.js';
import { getSetting } from './src/settings.js';
import { Runner } from './src/runner/runner.js';
import { streamRun } from './src/runner/sse.js';

const db = openDb(config.dbPath);
const firstRun = !db.prepare('SELECT 1 FROM agents LIMIT 1').get();
const watcherOn = getSetting(db, 'watcher_sync') === '1';
if (firstRun) console.log('first run: seeding', JSON.stringify(seedAll(db, config)));
else if (watcherOn) console.log('watcher sync on start:', JSON.stringify(syncWatcher(db, config.watcherState)));
else console.log('watcher sync is off (Settings)');
const org = seedOrgChart(db);
if (org) console.log(`org chart: seeded ${org} agent(s)`);

// Runs tell Electron (when it is the parent) to show a notification; standalone they just log.
const notify = (n) => { if (process.parentPort) process.parentPort.postMessage({ type: 'notify', ...n }); else console.log('notify:', n.title, '-', n.body); };
const runner = new Runner({ db, cfg: config, notify });
const api = makeApi({ db, cfg: config, runner });

// Re-read state.json whenever the watcher writes it (debounced), only while the source is switched on.
let syncTimer = null;
if (watcherOn) {
  try {
    fs.watch(path.dirname(config.watcherState), (_, file) => {
      if (file !== path.basename(config.watcherState)) return;
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => { try { syncWatcher(db, config.watcherState); } catch (e) { console.error('sync failed', e.message); } }, 1500);
    });
  } catch { console.log('watcher state folder not found; sync by hand from the UI'); }
}

const staticDir = fs.existsSync(config.webDist) ? config.webDist : null;
if (!staticDir) console.log(`no built front end at ${config.webDist}; serving /api only (run npm run web:build)`);

const server = http.createServer(createHandler({ api, token: config.token, staticDir, onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }) }));
server.listen(config.port, config.host, () => {
  const { port } = server.address();
  const info = { type: 'listening', host: config.host, port, url: `http://${config.host}:${port}` };
  console.log(`claude-board on ${info.url}${config.token ? ' (token required)' : ''}`);
  if (process.parentPort) process.parentPort.postMessage(info);
  else console.log('CLAUDE_BOARD_LISTENING ' + JSON.stringify(info));
});

// Exit at once rather than draining: long-lived streams would otherwise keep close() from completing.
function shutdown() { runner.stopAll(); server.close(); try { db.close(); } catch {} process.exit(0); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
```

- [ ] **Step 6: Run** — `npm test` → node all PASS (expected 25 − 1 dispatch + 3 settings + 4 policy + 4 args + 2 stream + 3 prompt + 3 claude-bin + 7 runner + 1 sse + 3 api = 54; report the real count), web 25/25 (web tests do not call the removed routes).

- [ ] **Step 7: Commit**

```bash
git add -A src server.js test
git commit -m "feat(api): thread, runs, settings and board extras; retire the dispatch stub and the watcher-by-default

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 7: Electron notifications and workspace folder

**Files:**
- Modify: `electron/main.cjs`, `electron/preload.cjs`

- [ ] **Step 1: `electron/preload.cjs`** — expose a one-way channel for "open this ticket":

```js
const { contextBridge, ipcRenderer } = require('electron');
// …
contextBridge.exposeInMainWorld('claudeBoard', {
  baseUrl: '',
  token: arg('claude-board-token'),
  isElectron: true,
  platform: process.platform,
  // Main sends 'open-ticket' when a notification is clicked; the page navigates to it.
  onOpenTicket: (cb) => { ipcRenderer.on('open-ticket', (_e, id) => cb(id)); },
});
```

- [ ] **Step 2: `electron/main.cjs`**

- Add `Notification` to the electron require.
- In `serverEnv()` add `CLAUDE_BOARD_WORKSPACES: process.env.CLAUDE_BOARD_WORKSPACES || path.join(userData, 'workspaces'),`.
- In `startServer()`, extend the message handler:

```js
    server.on('message', (m) => {
      if (m && m.type === 'listening') { clearTimeout(timer); resolve({ url: m.url, token: env.CLAUDE_BOARD_TOKEN }); }
      else if (m && m.type === 'notify') showNotification(m);
    });
```

- Add above `createWindow`:

```js
// macOS notification for a finished run; clicking it brings the window up on that ticket.
function showNotification({ title, body, ticket_id }) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: `Claude Board: ${title}`, body: String(body || '').slice(0, 120), silent: false });
  n.on('click', () => { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); if (ticket_id) win.webContents.send('open-ticket', ticket_id); });
  n.show();
}
```

- [ ] **Step 3: Manual check (controller)** — later in Task 11 with the real run. No automated test for main.cjs (as in slice 1).

- [ ] **Step 4: Commit**

```bash
git add electron/main.cjs electron/preload.cjs
git commit -m "feat(electron): run notifications that open the ticket; workspace folder under userData

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 8: Web: stream hook, Settings page, nav, palette, notification click

**Files:**
- Modify: `web/src/api.js`, `web/src/App.jsx`, `web/src/components/CommandPalette.jsx`, `web/src/components/CommandPalette.test.jsx`
- Create: `web/src/lib/useRunStream.js`, `web/src/lib/useRunStream.test.jsx`, `web/src/pages/Settings.jsx`, `web/src/pages/Settings.test.jsx`

- [ ] **Step 1: Write the failing tests**

`web/src/lib/useRunStream.test.jsx`:

```jsx
import { renderHook, act } from '@testing-library/react';
import { useRunStream } from './useRunStream.js';

class FakeEventSource {
  static last = null;
  constructor(url) { this.url = url; this.listeners = {}; this.closed = false; FakeEventSource.last = this; }
  addEventListener(kind, fn) { (this.listeners[kind] ||= []).push(fn); }
  emit(kind, data) { (this.listeners[kind] || []).forEach((fn) => fn({ data: JSON.stringify(data) })); }
  close() { this.closed = true; }
}
beforeEach(() => { vi.stubGlobal('EventSource', FakeEventSource); FakeEventSource.last = null; window.claudeBoard = { baseUrl: '', token: 'tok' }; });
afterEach(() => { vi.unstubAllGlobals(); delete window.claudeBoard; });

test('accumulates text, tools and the end state; closes on end; token goes in the query', () => {
  const { result } = renderHook(() => useRunStream(7));
  const es = FakeEventSource.last;
  expect(es.url).toBe('/api/runs/7/stream?token=tok');
  act(() => es.emit('text', { kind: 'text', text: 'Hel', replay: true }));
  act(() => es.emit('text', { kind: 'text', text: 'lo' }));
  act(() => es.emit('tool', { kind: 'tool', name: 'Read' }));
  expect(result.current).toMatchObject({ text: 'Hello', tools: ['Read'], status: 'running' });
  act(() => es.emit('end', { kind: 'end', status: 'done', cost_usd: 0.01 }));
  expect(result.current).toMatchObject({ status: 'done', cost_usd: 0.01 });
  expect(es.closed).toBe(true);
});

test('no run id means no stream', () => {
  const { result } = renderHook(() => useRunStream(null));
  expect(result.current.status).toBe(null);
  expect(FakeEventSource.last).toBe(null);
});
```

`web/src/pages/Settings.test.jsx`:

```jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Settings from './Settings.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const S = { claude_bin: '', default_model: 'sonnet', git_root: '', watcher_sync: '0', run_budget_usd: '2', run_timeout_min: '30' };
afterEach(() => vi.unstubAllGlobals());

test('loads settings, detects binaries, saves a chosen one', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url) === '/api/settings/detect-claude') return ok({ candidates: [{ path: '/a/claude', version: '2.1.321', source: 'desktop' }], current: null, first_version: '2.1.321 (Claude Code)' });
    if (init.method === 'PATCH') return ok({ ...S, ...JSON.parse(init.body) });
    return ok(S);
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  expect((await screen.findByLabelText('Default model')).value).toBe('sonnet');
  fireEvent.click(screen.getByText('Detect'));
  fireEvent.click(await screen.findByText('Use'));
  expect(screen.getByLabelText('Claude binary').value).toBe('/a/claude');
  fireEvent.change(screen.getByLabelText('Default model'), { target: { value: 'opus' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/settings' && i.method === 'PATCH' && JSON.parse(i.body).claude_bin === '/a/claude' && JSON.parse(i.body).default_model === 'opus')).toBe(true));
});
```

- [ ] **Step 2: Run to verify they fail** — `npm run web:test` → FAIL (modules missing).

- [ ] **Step 3: `web/src/api.js`** — add:

```js
// URL for an EventSource: it cannot set headers, so the token travels as ?token= (the server accepts that form).
export function streamUrl(path) {
  const { baseUrl = '', token = '' } = boardConfig();
  return `${baseUrl}${path}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
}
```

- [ ] **Step 4: Create `web/src/lib/useRunStream.js`**

```js
import { useEffect, useState } from 'react';
import { streamUrl } from '../api.js';

const IDLE = { text: '', tools: [], status: null, error: '', cost_usd: null };

// Follows one run over server-sent events: text so far, tool calls seen, and how it ended.
export function useRunStream(runId) {
  const [state, setState] = useState(IDLE);
  useEffect(() => {
    if (!runId) { setState(IDLE); return undefined; }
    setState({ ...IDLE, status: 'running' });
    const es = new EventSource(streamUrl(`/api/runs/${runId}/stream`));
    const on = (kind, fn) => es.addEventListener(kind, (e) => fn(JSON.parse(e.data)));
    on('text', (ev) => setState((s) => ({ ...s, text: ev.replay ? ev.text : s.text + ev.text })));
    on('tool', (ev) => setState((s) => ({ ...s, tools: [...s.tools, ev.name] })));
    on('end', (ev) => { setState((s) => ({ ...s, status: ev.status, error: ev.error || '', cost_usd: ev.cost_usd ?? null })); es.close(); });
    return () => es.close();
  }, [runId]);
  return state;
}
```

- [ ] **Step 5: Create `web/src/pages/Settings.jsx`**

```jsx
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useToast } from '../lib/toast.jsx';
import { MODELS, MODEL_LABEL } from '../lib/models.js';
import Field from '../components/Field.jsx';

export default function Settings() {
  const toast = useToast();
  const [form, setForm] = useState(null);
  const [detected, setDetected] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { api('GET', '/api/settings').then(setForm).catch((e) => toast(e.message)); }, [toast]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? (e.target.checked ? '1' : '0') : e.target.value }));

  const detect = async () => { try { setDetected(await api('POST', '/api/settings/detect-claude')); } catch (e) { toast(e.message); } };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try { setForm(await api('PATCH', '/api/settings', form)); toast('Settings saved'); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };

  if (!form) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="max-w-2xl">
      <h2 className="text-lg font-semibold">Settings</h2>
      <Field id="s-bin" label="Claude binary">
        <div className="flex gap-2">
          <input id="s-bin" className="input font-mono text-xs" value={form.claude_bin} onChange={set('claude_bin')} placeholder="Click Detect, or paste the path to the claude CLI" />
          <button type="button" className="btn shrink-0" onClick={detect}>Detect</button>
        </div>
      </Field>
      {detected && (
        <div className="mt-2 rounded-lg border border-line p-2 text-xs">
          {detected.current && <div className="mb-1 text-muted">Current: {detected.current.path} — {detected.current.version || 'did not answer --version'}</div>}
          {detected.candidates.length === 0 && <div className="text-muted">No claude binary found in the usual places.</div>}
          {detected.candidates.map((c, i) => (
            <div key={c.path} className="flex items-center gap-2 py-0.5">
              <span className="font-mono">{c.path}</span>
              <span className="text-muted">{c.version || c.source}{i === 0 && detected.first_version ? ` · ${detected.first_version}` : ''}</span>
              <button type="button" className="btn ml-auto" onClick={() => setForm((f) => ({ ...f, claude_bin: c.path }))}>Use</button>
            </div>
          ))}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field id="s-model" label="Default model">
          <select id="s-model" className="input" value={form.default_model} onChange={set('default_model')}>{MODELS.map((m) => <option key={m} value={m}>{MODEL_LABEL[m]}</option>)}</select>
        </Field>
        <Field id="s-git" label="Git root (blank = ~/Developer/git)"><input id="s-git" className="input font-mono text-xs" value={form.git_root} onChange={set('git_root')} /></Field>
        <Field id="s-budget" label="Budget per run, USD (blank = no cap)"><input id="s-budget" type="number" min="0" step="0.5" className="input" value={form.run_budget_usd} onChange={set('run_budget_usd')} /></Field>
        <Field id="s-timeout" label="Run timeout, minutes (0 = none)"><input id="s-timeout" type="number" min="0" step="1" className="input" value={form.run_timeout_min} onChange={set('run_timeout_min')} /></Field>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.watcher_sync === '1'} onChange={set('watcher_sync')} /> Sync tickets from the Slack task watcher (off: the board is Jira-driven)</label>
      <p className="mt-1 text-xs text-muted">Changing the watcher setting takes effect at the next app start.</p>
      <div className="mt-4"><button type="button" className="btn-primary" onClick={save} disabled={busy}>Save</button></div>
    </div>
  );
}
```

- [ ] **Step 6: Wire it in**

`web/src/App.jsx`: `import Settings from './pages/Settings.jsx';` add `settings: Settings,` to `PAGES` and `['settings', 'Settings']` to `NAV` (last). Add the notification hook inside `App` after the Cmd+K effect:

```jsx
  useEffect(() => { window.claudeBoard?.onOpenTicket?.((id) => navigate(`#board/${id}`)); }, []);
```

(import `navigate` from `./lib/router.js`.)

`web/src/components/CommandPalette.jsx`: add `{ id: 'settings', label: 'Go to Settings', hint: 'action', run: () => navigate('#settings') },` to `ACTIONS`. In its test, the "actions are listed" test still passes (it checks 'New ticket' / 'Go to Agents').

- [ ] **Step 7: Run** — `npm run web:test` → 28/28 (25 + 2 hook + 1 settings). `npm run web:build` clean.

- [ ] **Step 8: Commit**

```bash
git add web/src
git commit -m "feat(web): run stream hook, settings page, notification click-through

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 9: Web: thread panel in the ticket drawer, Run button and running badge on cards, epic swimlane

**Files:**
- Create: `web/src/pages/board/ThreadPanel.jsx`, `web/src/pages/board/ThreadPanel.test.jsx`, `web/src/pages/board/EpicLane.jsx`
- Modify: `web/src/pages/board/TicketDrawer.jsx`, `web/src/pages/board/TicketDrawer.test.jsx`, `web/src/pages/board/Card.jsx`, `web/src/pages/board/Column.jsx`, `web/src/pages/Board.jsx`, `web/src/pages/Board.test.jsx`, `web/src/pages/agents/AgentDrawer.jsx`

- [ ] **Step 1: Write the failing tests**

`web/src/pages/board/ThreadPanel.test.jsx`:

```jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ThreadPanel from './ThreadPanel.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
class FakeEventSource { static last = null; constructor(url) { this.url = url; this.l = {}; FakeEventSource.last = this; } addEventListener(k, f) { (this.l[k] ||= []).push(f); } emit(k, d) { (this.l[k] || []).forEach((f) => f({ data: JSON.stringify(d) })); } close() {} }
const THREAD = { comments: [{ id: 1, author: 'you', body: 'please fix', agent_name: null }, { id: 2, author: 'claude', body: 'Done.\n\nUPDATE:\nfixed', agent_name: 'Engineer', agent_emoji: '🛠️', run_id: 5 }], runs: [{ id: 5, status: 'done', model: 'sonnet', cost_usd: 0.02, agent_name: 'Engineer' }], active_run_id: null };
const AGENTS = [{ id: 1, name: 'Engineer', emoji: '🛠️' }, { id: 2, name: 'CEO', emoji: '🎩' }];

beforeEach(() => { vi.stubGlobal('EventSource', FakeEventSource); FakeEventSource.last = null; });
afterEach(() => vi.unstubAllGlobals());

function stub(thread = THREAD) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).endsWith('/runs') && init.method === 'POST') return ok({ id: 9, status: 'running' });
    if (String(url).endsWith('/stop')) return ok({ stopped: true });
    if (init.method === 'POST') return ok({ ok: true });
    return ok(thread);
  }));
  return calls;
}

test('shows the thread with authors, and Run posts the message with the chosen agent', async () => {
  const calls = stub();
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  expect(await screen.findByText('please fix')).toBeTruthy();
  expect(screen.getByText(/🛠️ Engineer/)).toBeTruthy();
  expect(screen.getByText(/\$0\.02/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'now add tests' } });
  fireEvent.change(screen.getByLabelText('Run as'), { target: { value: '2' } });
  fireEvent.click(screen.getByText('Run'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/runs' && i.method === 'POST' && JSON.parse(i.body).text === 'now add tests' && JSON.parse(i.body).agent_id === '2')).toBe(true));
  // the live box opens on the new run
  expect(await screen.findByText(/Running/)).toBeTruthy();
  expect(FakeEventSource.last.url).toBe('/api/runs/9/stream');
});

test('Add comment posts a plain note without starting a run', async () => {
  const calls = stub();
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findByText('please fix');
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'a note' } });
  fireEvent.click(screen.getByText('Add comment'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/comments' && i.method === 'POST' && JSON.parse(i.body).body === 'a note')).toBe(true));
  expect(calls.some(([u]) => u.endsWith('/runs'))).toBe(false);
});

test('an active run streams into the live box and Stop posts to stop', async () => {
  const calls = stub({ ...THREAD, active_run_id: 5 });
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findByText('please fix');
  const es = FakeEventSource.last;
  expect(es.url).toBe('/api/runs/5/stream');
  es.emit('text', { kind: 'text', text: 'working…' });
  expect(await screen.findByText('working…')).toBeTruthy();
  fireEvent.click(screen.getByText('Stop'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/runs/5/stop' && i.method === 'POST')).toBe(true));
  es.emit('end', { kind: 'end', status: 'stopped', error: 'stopped by Chris' });
  await waitFor(() => expect(calls.filter(([u]) => u === '/api/tickets/7/thread').length).toBeGreaterThanOrEqual(2)); // reloaded after the end
});
```

`web/src/pages/Board.test.jsx` — update `BOARD` to include `epics: []` and `running: []`, and add two tests:

```jsx
test('the Run button on a card starts a run and opens the ticket', async () => {
  const calls = stub();
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Book dentist');
  fireEvent.click(screen.getByLabelText('Run Book dentist'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/runs' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(window.location.hash).toBe('#board/7'));
});

test('epics sit in their own lane above the columns, and running tickets show a badge', async () => {
  const epic = { id: 8, title: 'Big epic', area: 'work', priority: 2, status: 'in_progress', tags: ['epic'], source: 'jira', jira_key: 'AC-9' };
  stub({ ...BOARD, epics: [epic], running: [7] });
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Big epic');
  expect(screen.getByText('Big epic').closest('[data-lane]')).toBeTruthy();
  expect(screen.getByText('Done').closest('section').textContent.includes('Big epic')).toBe(false);
  expect(screen.getByText('Book dentist').closest('[draggable]').textContent).toMatch(/running/);
});
```

(`stub` in that file must accept an optional board object: `function stub(calls = [], board = BOARD)` — adjust the signature to `stub(board = BOARD, calls = [])` and update the existing callers; the stub's POST branch must return `ok({ id: 9, status: 'running' })` for `/runs`.) Also in `stub`, `/api/agents` keeps returning `[{ id: 1, name: 'Home Admin', emoji: '🏠' }]`; the existing `window.location.hash = ''` reset goes in `afterEach`.

`web/src/pages/board/TicketDrawer.test.jsx` — `TICKET` gains `budget_usd: null`; the stub's GET for `/thread` returns `{ comments: [], runs: [], active_run_id: null }` (add `if (String(url).endsWith('/thread')) return ok({ comments: [], runs: [], active_run_id: null });` first in the stub); add:

```jsx
test('the drawer has Details and Thread tabs and no dispatch stub', async () => {
  stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByText('Dispatch (stub)')).toBeNull();
  expect(screen.queryByText('Preview brief')).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Thread' }));
  expect(await screen.findByLabelText('Message')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
  expect(screen.getByLabelText('Title')).toBeTruthy();
});
```

- [ ] **Step 2: Run to verify they fail** — `npm run web:test` → FAIL.

- [ ] **Step 3: Create `web/src/pages/board/ThreadPanel.jsx`**

```jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import { fmtTs } from '../../lib/format.js';
import { useRunStream } from '../../lib/useRunStream.js';
import { Pill } from './Card.jsx';

const WHO = { you: 'You', claude: 'Claude', system: 'System' };

// The conversation on a ticket: past comments, the live run (if any) and the composer.
export default function ThreadPanel({ ticketId, agents, defaultAgentId }) {
  const toast = useToast();
  const [thread, setThread] = useState(null);
  const [text, setText] = useState('');
  const [agentId, setAgentId] = useState(defaultAgentId == null ? '' : String(defaultAgentId));
  const [runId, setRunId] = useState(null);
  const [busy, setBusy] = useState(false);
  const live = useRunStream(runId);

  const load = useCallback(async () => {
    try { const t = await api('GET', `/api/tickets/${ticketId}/thread`); setThread(t); setRunId(t.active_run_id || null); }
    catch (e) { toast(e.message); }
  }, [ticketId, toast]);
  useEffect(() => { load(); }, [load]);
  // When the live run ends, pull the saved comment and clear the live box.
  useEffect(() => { if (runId && live.status && live.status !== 'running') { setRunId(null); load(); } }, [live.status, runId, load]);

  const startRun = async () => {
    if (busy) return;
    setBusy(true);
    try { const r = await api('POST', `/api/tickets/${ticketId}/runs`, { text, agent_id: agentId || undefined }); setText(''); setRunId(r.id); setThread((t) => t && { ...t, active_run_id: r.id }); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const addComment = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    try { await api('POST', `/api/tickets/${ticketId}/comments`, { body: text }); setText(''); await load(); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const stop = async () => { try { await api('POST', `/api/runs/${runId}/stop`); } catch (e) { toast(e.message); } };

  if (!thread) return <p className="text-sm text-muted">Loading…</p>;
  const runsById = Object.fromEntries(thread.runs.map((r) => [r.id, r]));
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2">
        {thread.comments.map((c) => {
          const r = c.run_id ? runsById[c.run_id] : null;
          return (
            <li key={c.id} className={`rounded-xl border border-line p-3 text-sm ${c.author === 'you' ? 'bg-panel' : c.author === 'system' ? 'bg-warn/5' : 'bg-accent/5'}`}>
              <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                <span className="font-medium text-ink">{c.agent_name ? `${c.agent_emoji || ''} ${c.agent_name}`.trim() : WHO[c.author] || c.author}</span>
                {c.author === 'you' && c.agent_name && <span>to {`${c.agent_emoji || ''} ${c.agent_name}`.trim()}</span>}
                <time>{fmtTs(c.created_at)}</time>
                {r && <Pill tone="src">{r.model}{r.cost_usd != null ? ` · $${Number(r.cost_usd).toFixed(2)}` : ''}</Pill>}
              </div>
              <pre className="whitespace-pre-wrap font-sans">{c.body}</pre>
            </li>
          );
        })}
        {!thread.comments.length && !runId && <li className="text-sm text-muted">No messages yet. Write one below, or press Run to let the agent take the ticket as it stands.</li>}
      </ul>

      {runId && (
        <div className="rounded-xl border border-accent/40 bg-accent/5 p-3 text-sm">
          <div className="mb-1 flex items-center gap-2 text-xs text-muted">
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" />
            <span>Running{live.tools.length ? ` · ${live.tools.length} tool call${live.tools.length === 1 ? '' : 's'} (${[...new Set(live.tools)].join(', ')})` : ''}</span>
            <button type="button" className="btn ml-auto" onClick={stop}>Stop</button>
          </div>
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-sans">{live.text || '…'}</pre>
        </div>
      )}

      <div className="rounded-xl border border-line p-3">
        <textarea aria-label="Message" className="input min-h-20" placeholder="Tell the agent what to do, or leave blank and press Run to implement the ticket as written" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select aria-label="Run as" className="input w-auto" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">Ticket's agent (or the CEO)</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{`${a.emoji || ''} ${a.name}`.trim()}</option>)}
          </select>
          <span className="flex-1" />
          <button type="button" className="btn" disabled={busy || !text.trim()} onClick={addComment}>Add comment</button>
          <button type="button" className="btn-primary" disabled={busy || !!runId} onClick={startRun}>Run</button>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 4: `web/src/pages/board/TicketDrawer.jsx`** — tabs, thread, budget field, no dispatch. Changes:

- Remove `brief` state, `preview`, `dispatch`, and the two footer buttons; import `ThreadPanel`.
- Add `const [tab, setTab] = useState('details');` (the thread is one click away; keeping Details first keeps the form tests simple and the Run button on the card is the fast path).
- `EMPTY` gains `budget_usd: null`; `toForm` gains `budget_usd: t.budget_usd == null ? '' : String(t.budget_usd)`; `coerce` gains `...('budget_usd' in f ? { budget_usd: f.budget_usd === '' ? null : Number(f.budget_usd) } : {})`.
- Footer: shown only when `tab === 'details'` (`footer={tab === 'details' ? footer : null}`).
- Body: directly inside `<Drawer>`, render the tab bar then one pane:

```jsx
      {id && (
        <div role="tablist" className="mb-3 flex gap-1 border-b border-line">
          {[['thread', 'Thread'], ['details', 'Details']].map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`-mb-px border-b-2 px-3 py-1.5 text-sm ${tab === k ? 'border-accent font-medium text-accent' : 'border-transparent text-muted hover:text-ink'}`}>{label}</button>
          ))}
        </div>
      )}
      {id && tab === 'thread' ? <ThreadPanel ticketId={id} agents={agents} defaultAgentId={t.agent_id} /> : (
        <> … the existing source line, fields, lock checkbox and History block … </>
      )}
```

- In the Details pane add a budget field next to Model: change the Agent/Model grid to three columns and add `<Field id="f-budget" label="Budget for a run (USD, blank = agent's)"><input id="f-budget" type="number" min="0" step="0.5" className="input" value={form.budget_usd} onChange={set('budget_usd')} /></Field>`.
- Keep the History block in Details.

- [ ] **Step 5: Cards, columns, lane, board**

`web/src/pages/board/Card.jsx`: props `Card({ ticket: t, onOpen, onRun, running })`; rename the label `'unassigned'` → `'no agent'`; add a running badge and a Run button in the meta row:

```jsx
        {running && <Pill tone="work" title="a run is in progress"><span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />running</Pill>}
        {onRun && !running && (
          <button type="button" aria-label={`Run ${t.title}`} title="Run this ticket with its agent" onClick={(e) => { e.stopPropagation(); onRun(t.id); }}
            className="ml-auto rounded-md border border-line px-1.5 py-0.5 text-[11px] text-muted hover:border-accent hover:text-accent">▶ Run</button>
        )}
```

(`onKeyDown` on the card must ignore events from the button: add `if (e.target !== e.currentTarget) return;` at its top.)

`web/src/pages/board/Column.jsx`: accept and pass `onRun` and `running` (`running.includes(t.id)`):

```jsx
export default function Column({ status, tickets, onDrop, onOpen, onRun, running = [] }) {
  // …
      {tickets.map((t) => <Card key={t.id} ticket={t} onOpen={onOpen} onRun={onRun} running={running.includes(t.id)} />)}
```

Create `web/src/pages/board/EpicLane.jsx`:

```jsx
import Card from './Card.jsx';

// Epics are long-running containers, not work items: they sit in one horizontal lane above the columns.
export default function EpicLane({ epics, onOpen, onRun, running = [] }) {
  if (!epics.length) return null;
  return (
    <section data-lane="epics" className="rounded-2xl border border-transparent bg-line/30 p-2">
      <header className="flex items-center justify-between px-2 py-1 text-xs font-semibold uppercase tracking-wide text-muted"><span>Epics</span><span>{epics.length}</span></header>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {epics.map((t) => <div key={t.id} className="w-72 shrink-0"><Card ticket={t} onOpen={onOpen} onRun={onRun} running={running.includes(t.id)} /></div>)}
      </div>
    </section>
  );
}
```

`web/src/pages/Board.jsx`: import `EpicLane`; add

```jsx
  const runTicket = async (id) => {
    try { await api('POST', `/api/tickets/${id}/runs`, {}); toast(`Run started on #${id}`); navigate(`#board/${id}`); load(); }
    catch (e) { toast(e.message); }
  };
```

render `<EpicLane epics={board.epics || []} onOpen={open} onRun={runTicket} running={board.running || []} />` above the four-column grid; pass `onRun={runTicket} running={board.running || []}` to each `Column`; hide the watcher text and Sync button unless `board.watcher.enabled`; keep the 30 s poll (it now also refreshes the running badges).

`web/src/pages/agents/AgentDrawer.jsx`: `EMPTY` gains `permission_mode: ''`; the form gains `permission_mode: data.permission_mode || ''`; add after the Default model field:

```jsx
        <Field id="a-perm" label="Permissions for runs">
          <select id="a-perm" className="input" value={form.permission_mode} onChange={set('permission_mode')}>
            <option value="">Default (read-only tools; edits and commands need Allowed tools)</option>
            <option value="acceptEdits">Accept edits (writes files; commands still need Allowed tools)</option>
            <option value="plan">Plan only (no changes)</option>
          </select>
        </Field>
```

- [ ] **Step 6: Run** — `npm run web:test` → all PASS (28 + 3 thread + 2 board + 1 drawer = 34). `npm test` green. `npm run web:build` clean.

- [ ] **Step 7: Commit**

```bash
git add web/src
git commit -m "feat(web): ticket thread with live runs, Run button and running badge, epic swimlane

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 10: README and plan deferrals

**Files:**
- Modify: `README.md`, `docs/superpowers/plans/2026-11-11-slice3-claude-runs.md`

- [ ] **Step 1: README**

- "What it does": replace the sentence about "Preview brief"/"Dispatch (stub)" with: `Each ticket has a Thread tab: write a message and press Run, and the ticket's agent (or the CEO) runs it in a headless Claude session in the ticket's repo, with the agent's persona, model, allowed tools and budget; output streams into the thread and the result is saved as a comment. A later message resumes the same session. ▶ Run on a card does the same with no message. Stop ends a run. Epics sit in their own lane above the columns.`
- Add a `**Settings** (\`#settings\`)` paragraph: claude binary (Detect finds the desktop app's copy), default model, git root, per-run budget and timeout, and the Slack watcher switch (off by default now that the board is Jira-driven).
- Replace the "What is stubbed" Dispatch bullet with a "How a run is kept safe" list: argv built from allowlisted values only (tools matching `Name` or `Name(args)`, models `opus|sonnet|haiku`, permission modes `acceptEdits|plan`); the prompt goes in on stdin, the persona as `--append-system-prompt=` with a 20k cap; runs execute under the git root or `userData/workspaces/ticket-<id>` only; nested-session variables are stripped; one run per ticket; a timeout and a budget cap by default.
- "Open decisions": delete items 1 and 2 (dispatch route; recaps flow back) — both are answered.
- Layout: add `src/runner/           policy, args, stream parser, prompt, claude-bin, runner, sse` and `src/settings.js         typed settings`; drop `src/dispatch.js` and `outbox/`.
- API: add `GET /api/tickets/:id/thread` · `POST /api/tickets/:id/comments` · `POST /api/tickets/:id/runs` · `GET /api/runs/:id` · `GET /api/runs/:id/stream` (SSE, `?token=`) · `POST /api/runs/:id/stop` · `GET|PATCH /api/settings` · `POST /api/settings/detect-claude`; remove the brief/dispatch entries.
- Data location paragraph: add `workspaces/` to what lives under `~/Library/Application Support/Claude Board/`.

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: runs, thread, settings

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 11: Manual check with the real `claude` (controller)

Not a subagent task. Steps:

1. `npm run web:build`, launch the app, open Settings, Detect → Use the newest desktop binary → Save.
2. Create a scratch ticket "Slice 3 smoke test" with no repo and agent Home Admin; set its budget to 0.25.
3. Thread → message "Reply with one sentence saying hello, then list the files in the current folder." → Run. Expect: the live box streams text, a `Bash` or `LS` tool call shows, the run ends `done`, cost under $0.05, a `claude` comment appears ending with `UPDATE:` and `NEXT STEPS:`, a macOS notification arrives, clicking it brings the window up on the ticket.
4. Second message "Now say goodbye." → Run. Expect `--resume` (the thread shows the same session continuing; the server log line says "resuming the session").
5. Press ▶ Run on a card for a ticket with a repo set (e.g. the Analytics Engineer with `data-domain-policy`) and immediately Stop it. Expect status `stopped`, no changes left in the repo (`git status` clean there).
6. Delete the scratch ticket.
7. Record the real `stream-json` shapes seen in the server log against `src/runner/stream.js`; if any field differs, fix the parser and its fixture in a follow-up commit.

---

## Done when

- `npm test` passes (node ≈ 54, vitest 34; report real counts).
- The fake-claude tests prove: argv contents, stdin prompt, cwd containment, env stripping, resume, failure, stop, timeout, SSE replay/live/end.
- The manual check (Task 11) succeeded with the real binary: streaming, resume, stop, notification.
- README updated; `grep -rn dispatch src server.js web/src test` is empty.

## Deferred (recorded for slice 4+)

- Delegation (`parent_run_id` exists, unused): a local MCP server exposing `delegate`, child threads, chain budget, Stop-all.
- Recap parsing of `UPDATE:`/`NEXT STEPS:` into `tickets.update_text`/`next_steps` (slice 5); the prompt already asks for them.
- Agent "allowed skills" are listed in the prompt only; the CLI has no skill allowlist flag.
- `bypassPermissions` is not offered; revisit if an agent genuinely needs it (would require an explicit per-agent "dangerous" switch).
- Per-run logs (`stderr`) are kept only in memory (last 20 kB) and summarised into the error; write them to `logs/runs/<id>.log` if debugging needs more.
- The Slack watcher source is off by default; delete `src/sources/watcher.js` once no one misses it.

## Deferred from the final slice 3 review (2026-11-11)

Fixed before the merge: the prompt names the working directory and asks for a worktree; children are
spawned detached and Stop/shutdown/timeout signal the whole process group (`killTree`); a spawn that
fails after returning a child (EMFILE) closes the run; `run_timeout_min` is capped at 1440;
a resumed run carries comments added by hand since the previous run; non-refusal start errors are 502;
a stream replay resets the tool list; notification clicks open the thread; epics get the Run button.
Still open:

- Two tickets with the same `repo` can run in the same checkout at once. The prompt asks for a worktree;
  the app does not enforce one run per cwd or create worktrees itself (slice 4 should, as part of delegation).
- Resuming happens only after a `done` run; after `stopped` or `failed` a new session starts and the
  earlier conversation is lost. Consider resuming after `stopped` too.
- `?token=` is accepted on every route, not only the stream route; the token compare is not timing-safe.
- `resolveCwd` uses `path.resolve`, not `realpath`, so a symlink inside `git_root` can point outside it.
- The `git_root` error text says "below your home" but `/etc` or `/tmp` are accepted.
- The watcher toggle takes effect on the next start (the UI says so; the server reads it once at boot).
- The running badge on cards refreshes with the 30 s board poll and not while a drawer is open; it can
  show "running" after a run has ended, and Run can answer 409 until the next poll.
- `probeVersion` (sync) is only used by tests; `probeVersionAsync` is the one the server uses.
- Deleting a ticket leaves its `workspaces/ticket-<id>` folder behind.
- `ThreadPanel.test.jsx` "an active run streams into the live box" failed once in a full run and passed
  on every rerun (3/3); if it recurs, await the EventSource stub before emitting.


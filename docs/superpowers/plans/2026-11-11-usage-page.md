# Usage page — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `Usage` page that shows Claude Code token use and API-equivalent cost from the local transcripts under `~/.claude/projects`, plus the board's own run spend, over 7/30/90 days or all time.

**Architecture:** Server: a pricing table, an incremental transcript scanner that keeps one row per API call in SQLite (schema v7: `usage_files`, `claude_calls`), pure report queries, two routes. Web: a `Usage` page with tiles, an inline-SVG daily chart and three tables. No new dependencies.

**Tech Stack:** Node 26 `node:sqlite` / `node:fs` streams / `node:test`; React 19 + Vitest 5 (`rtk proxy npm run web:test`); Tailwind 4.

Spec: `docs/superpowers/specs/2026-11-11-usage-page-design.md`. Branch: `feat/usage-page` off `main` after the markdown branch merges.

Conventions: tests first, run red, implement, run green, one commit per task with the trailer `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`. Node tests: `rtk proxy node --no-warnings --test "test/*.test.js"` (one file: `… --test test/usage.test.js`). `node:sqlite` rows have a null prototype: spread before `deepEqual`. House style: 2-space, single quotes, semicolons, short why-comments.

Task order: 1 and 4 are independent (parallel); 2 needs 1; 3 needs 1 and 2.

---

### Task 1: pricing table and schema v7

**Files:**
- Create: `src/usage/pricing.js`
- Modify: `src/db.js` (`SCHEMA_VERSION = 7`, two tables in `SCHEMA`, the same `CREATE TABLE IF NOT EXISTS` in the v7 migration block)
- Test: `test/usage-pricing.test.js`, `test/db.test.js` (one new test)

- [ ] **Step 1: Tests**

```js
// test/usage-pricing.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceFor, costOf } from '../src/usage/pricing.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

test('priceFor matches a model family by prefix and ignores a date suffix', () => {
  assert.equal(priceFor('claude-opus-5-5').input, 4);
  assert.equal(priceFor('claude-opus-5-5-20260401').input, 4);
  assert.equal(priceFor('claude-fable-5-1').output, 50);
  assert.equal(priceFor('claude-haiku-5-5').cacheRead, 0.01);
  assert.equal(priceFor('claude-opus-5').input, 5); // not swallowed by claude-opus-5-5
  assert.equal(priceFor('gpt-9'), null);
  assert.equal(priceFor(''), null);
});

test('costOf prices the four token kinds; cache writes at 1.25x (5m) and 2x (1h) input', () => {
  // opus 5.5: $4 in, $20 out, $0.20 cache read
  close(costOf('claude-opus-5-5', { input: 1_000_000, output: 0, cache_write_5m: 0, cache_write_1h: 0, cache_read: 0 }), 4);
  close(costOf('claude-opus-5-5', { input: 0, output: 1_000_000, cache_write_5m: 0, cache_write_1h: 0, cache_read: 0 }), 20);
  close(costOf('claude-opus-5-5', { input: 0, output: 0, cache_write_5m: 1_000_000, cache_write_1h: 0, cache_read: 0 }), 5);
  close(costOf('claude-opus-5-5', { input: 0, output: 0, cache_write_5m: 0, cache_write_1h: 1_000_000, cache_read: 0 }), 8);
  close(costOf('claude-opus-5-5', { input: 0, output: 0, cache_write_5m: 0, cache_write_1h: 0, cache_read: 1_000_000 }), 0.2);
  close(costOf('claude-fable-5-1', { input: 2, output: 838, cache_write_5m: 0, cache_write_1h: 30983, cache_read: 57350 }), 2 * 10e-6 + 838 * 50e-6 + 30983 * 20e-6 + 57350 * 1e-6);
  assert.equal(costOf('claude-unknown-9', { input: 1, output: 1, cache_write_5m: 0, cache_write_1h: 0, cache_read: 0 }), null);
});
```

Add to `test/db.test.js`:

```js
test('schema v7 adds usage_files and claude_calls', () => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;');
  initDb(db);
  for (const c of ['path', 'size', 'mtime_ms', 'offset', 'scanned_at']) assert.ok(columns(db, 'usage_files').includes(c), c);
  for (const c of ['key', 'file', 'ts', 'day', 'model', 'project', 'session_id', 'input', 'cache_write_5m', 'cache_write_1h', 'cache_read', 'output', 'cost']) assert.ok(columns(db, 'claude_calls').includes(c), c);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});
```

- [ ] **Step 2: Run red** — `rtk proxy node --no-warnings --test test/usage-pricing.test.js test/db.test.js`

- [ ] **Step 3: Pricing**

```js
// src/usage/pricing.js
// List prices per million tokens (Anthropic first-party API, 2026-11). Chris's Claude Code traffic is on a
// subscription, so the page calls the result "API-equivalent": what the same calls would cost at list price.
// Keys are model families; a dated id such as claude-opus-5-5-20260401 matches by prefix, longest key first.
const PRICES = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-mythos-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-fable-5-1': { input: 10, output: 50, cacheRead: 1 },
  'claude-mythos-5-1': { input: 10, output: 50, cacheRead: 1 },
  'claude-fable-5': { input: 10, output: 50, cacheRead: 1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-7': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-6': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-1': { input: 15, output: 75, cacheRead: 1.5 },
  'claude-opus-4': { input: 15, output: 75, cacheRead: 1.5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
  'claude-sonnet-4-6': { input: 3, output: 15, cacheRead: 0.3 },
  'claude-sonnet-4-5': { input: 3, output: 15, cacheRead: 0.3 },
  'claude-sonnet-4': { input: 3, output: 15, cacheRead: 0.3 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
  'claude-haiku-4-5': { input: 1, output: 5, cacheRead: 0.1 },
};
const FAMILIES = Object.keys(PRICES).sort((a, b) => b.length - a.length);

// Prefix match on a family boundary ("claude-opus-5" must not match "claude-opus-5-5-…" — the longer key wins first).
export function priceFor(model) {
  const m = String(model ?? '');
  const key = FAMILIES.find((k) => m === k || m.startsWith(`${k}-`));
  return key ? PRICES[key] : null;
}

// Dollars for one call, or null when the model is not in the table (the page shows those tokens as unpriced).
export function costOf(model, u) {
  const p = priceFor(model);
  if (!p) return null;
  const per = (n, price) => (Number(n) || 0) * price / 1e6;
  return per(u.input, p.input) + per(u.output, p.output) + per(u.cache_write_5m, p.input * 1.25) + per(u.cache_write_1h, p.input * 2) + per(u.cache_read, p.cacheRead);
}
```

- [ ] **Step 4: Schema**

In `src/db.js`: `SCHEMA_VERSION = 7`. Append to `SCHEMA` (after `jira_dismissed`):

```sql
CREATE TABLE IF NOT EXISTS usage_files (          -- v7: one row per Claude Code transcript file we have read
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL DEFAULT 0,
  mtime_ms INTEGER NOT NULL DEFAULT 0,
  offset INTEGER NOT NULL DEFAULT 0,              -- bytes already parsed; transcripts are append-only
  scanned_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS claude_calls (         -- v7: one row per API call found in the transcripts
  key TEXT PRIMARY KEY,                           -- message.id + ':' + requestId (a call is written once per content block)
  file TEXT NOT NULL,
  ts TEXT NOT NULL,                               -- ISO timestamp from the transcript
  day TEXT NOT NULL,                              -- local date YYYY-MM-DD
  model TEXT NOT NULL,
  project TEXT NOT NULL DEFAULT '',               -- the session's cwd
  session_id TEXT NOT NULL DEFAULT '',
  input INTEGER NOT NULL DEFAULT 0,
  cache_write_5m INTEGER NOT NULL DEFAULT 0,
  cache_write_1h INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  cost REAL                                       -- NULL = model not priced
);
CREATE INDEX IF NOT EXISTS claude_calls_day ON claude_calls (day);
CREATE INDEX IF NOT EXISTS claude_calls_file ON claude_calls (file);
```

In the migration block, just after the `jira_dismissed` line, add the same two `CREATE TABLE IF NOT EXISTS` statements and the two indexes via `db.exec` (comment: `// v7`). Everything else in the migration is unchanged; `openDb` already backs up to `board.db.pre-v7.bak` by itself.

- [ ] **Step 5: Run green** — the two test files, then the whole node suite.

- [ ] **Step 6: Commit** — `feat(usage): pricing table and schema v7 (usage_files, claude_calls)`

---

### Task 2: the transcript scanner

**Files:**
- Create: `src/usage/scanner.js`
- Test: `test/usage-scanner.test.js`

Behaviour: `new UsageScanner({ db, root, now?, minuteMs?, log? })` where `root` is `config.claudeHome` (the scanner looks in `<root>/projects`). `await scan()` walks every `*.jsonl` under `projects/*/` (one level; ignore other files), compares with `usage_files`, reads appended bytes, inserts calls, updates the row. `start()`/`stop()` run `scan()` now and every 5 minutes like `JiraSync` (fixed interval, no setting). `scan()` while a scan is running returns the running promise (no second scan). `summary()` → `{ scanning, files, calls, last_scan_at, last_error, root }`. Never throws out of the loop; errors go to `last_error` and `log`.

- [ ] **Step 1: Tests**

```js
// test/usage-scanner.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, get, all } from '../src/db.js';
import { UsageScanner } from '../src/usage/scanner.js';

const line = (o) => `${JSON.stringify(o)}\n`;
const call = ({ id = 'msg_1', req = 'req_1', ts = '2026-11-03T14:32:35.683Z', model = 'claude-opus-5-5', cwd = '/Users/chris/Developer/app', session = 'sess-1', usage = {} } = {}) => line({
  type: 'assistant', timestamp: ts, requestId: req, sessionId: session, cwd,
  message: { id, model, usage: { input_tokens: 2, cache_creation_input_tokens: 30, cache_read_input_tokens: 57, output_tokens: 8, cache_creation: { ephemeral_1h_input_tokens: 30, ephemeral_5m_input_tokens: 0 }, ...usage } },
});
const noise = line({ type: 'user', message: { role: 'user', content: 'hi' } }) + line({ type: 'progress' }) + 'not json at all\n' + line({ type: 'assistant', message: { id: 'msg_nousage', model: 'claude-opus-5-5' } });

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-board-usage-'));
  const proj = path.join(tmp, 'projects', '-Users-chris-Developer-app');
  fs.mkdirSync(proj, { recursive: true });
  const db = openDb(':memory:');
  return { tmp, proj, db, scanner: new UsageScanner({ db, root: tmp, log: () => {} }) };
}

test('one row per call: duplicates of a message are ignored, non-assistant and malformed lines skipped, cost priced', async () => {
  const { proj, db, scanner } = setup();
  const f = path.join(proj, 'a.jsonl');
  fs.writeFileSync(f, noise + call() + call() + call({ id: 'msg_2', req: 'req_2', model: 'claude-sonnet-5-5' }) + call({ id: 'msg_3', req: 'req_3', model: 'claude-made-up' }));
  await scanner.scan();
  const rows = all(db, 'SELECT * FROM claude_calls ORDER BY key').map((r) => ({ ...r }));
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.key), ['msg_1:req_1', 'msg_2:req_2', 'msg_3:req_3']);
  assert.equal(rows[0].input, 2); assert.equal(rows[0].cache_write_1h, 30); assert.equal(rows[0].cache_write_5m, 0); assert.equal(rows[0].cache_read, 57); assert.equal(rows[0].output, 8);
  assert.equal(rows[0].project, '/Users/chris/Developer/app'); assert.equal(rows[0].session_id, 'sess-1'); assert.equal(rows[0].file, f);
  assert.ok(rows[0].cost > 0); assert.equal(rows[2].cost, null);
  const s = scanner.summary();
  assert.equal(s.files, 1); assert.equal(s.calls, 3); assert.equal(s.scanning, false); assert.equal(s.last_error, ''); assert.match(s.last_scan_at, /^\d{4}-/);
  const uf = { ...get(db, 'SELECT * FROM usage_files WHERE path = ?', f) };
  assert.equal(uf.offset, fs.statSync(f).size);
});

test('day is the local date of the timestamp', async () => {
  const { proj, db, scanner } = setup();
  fs.writeFileSync(path.join(proj, 'a.jsonl'), call({ ts: '2026-11-03T23:30:00.000Z' }));
  await scanner.scan();
  const d = new Date('2026-11-03T23:30:00.000Z');
  const expect = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  assert.equal(get(db, 'SELECT day FROM claude_calls').day, expect);
});

test('a second scan reads only appended bytes and leaves a partial trailing line for later', async () => {
  const { proj, db, scanner } = setup();
  const f = path.join(proj, 'a.jsonl');
  fs.writeFileSync(f, call());
  await scanner.scan();
  const after1 = get(db, 'SELECT offset FROM usage_files WHERE path = ?', f).offset;
  const partial = call({ id: 'msg_9', req: 'req_9' }).slice(0, 40); // no newline yet
  fs.appendFileSync(f, call({ id: 'msg_2', req: 'req_2' }) + partial);
  await scanner.scan();
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 2);
  assert.equal(get(db, 'SELECT offset FROM usage_files WHERE path = ?', f).offset, fs.statSync(f).size - partial.length);
  assert.ok(get(db, 'SELECT offset FROM usage_files WHERE path = ?', f).offset > after1);
  fs.appendFileSync(f, call({ id: 'msg_9', req: 'req_9' }).slice(40)); // the rest of the line
  await scanner.scan();
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 3);
});

test('a file that shrank is re-read from the start and its old rows dropped', async () => {
  const { proj, db, scanner } = setup();
  const f = path.join(proj, 'a.jsonl');
  fs.writeFileSync(f, call() + call({ id: 'msg_2', req: 'req_2' }));
  await scanner.scan();
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 2);
  fs.writeFileSync(f, call({ id: 'msg_7', req: 'req_7' }));
  await scanner.scan();
  assert.deepEqual(all(db, 'SELECT key FROM claude_calls').map((r) => r.key), ['msg_7:req_7']);
});

test('a deleted file loses its rows; files outside projects/*/ are ignored; a missing root is not an error', async () => {
  const { tmp, proj, db, scanner } = setup();
  const f = path.join(proj, 'a.jsonl');
  fs.writeFileSync(f, call());
  fs.writeFileSync(path.join(tmp, 'projects', 'stray.jsonl'), call({ id: 'msg_s', req: 'req_s' }));
  fs.writeFileSync(path.join(proj, 'notes.txt'), call({ id: 'msg_t', req: 'req_t' }));
  await scanner.scan();
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 1);
  fs.unlinkSync(f);
  await scanner.scan();
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 0);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM usage_files').n, 0);
  const empty = new UsageScanner({ db: openDb(':memory:'), root: path.join(tmp, 'nowhere'), log: () => {} });
  await empty.scan();
  assert.equal(empty.summary().last_error, '');
  assert.equal(empty.summary().files, 0);
});

test('scan() while scanning returns the same promise; start() polls and stop() ends it', async () => {
  const { proj, db } = setup();
  fs.writeFileSync(path.join(proj, 'a.jsonl'), call());
  let ticks = 0;
  const scanner = new UsageScanner({ db, root: path.dirname(proj.replace(/projects.*$/, 'projects')), minuteMs: 5, log: () => {} });
  const orig = scanner.scan.bind(scanner);
  scanner.scan = () => { ticks += 1; return orig(); };
  const a = scanner.scan(); const b = scanner.scan();
  assert.equal(a, b);
  await a;
  scanner.start();
  await new Promise((r) => setTimeout(r, 60));
  scanner.stop();
  const seen = ticks;
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(seen >= 2, `polled ${seen}`);
  assert.equal(ticks, seen);
});
```

(For the last test's `root`: `setup()` returns `tmp`; use `root: tmp` instead of the `path.dirname` expression. Simplify to `const { tmp, proj, db } = setup(); … new UsageScanner({ db, root: tmp, minuteMs: 5, log: () => {} })`.)

- [ ] **Step 2: Run red** — `rtk proxy node --no-warnings --test test/usage-scanner.test.js`

- [ ] **Step 3: Implement**

```js
// src/usage/scanner.js
import fs from 'node:fs';
import path from 'node:path';
import { all, get, run, sqlNow } from '../db.js';
import { costOf } from './pricing.js';

const POLL_MIN = 5;
const pad = (n) => String(n).padStart(2, '0');
const localDay = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// One API call from a transcript line, or null. Claude Code writes an assistant message once per content block, all
// with the same message.id + requestId, so the key makes the duplicates collapse under INSERT OR IGNORE.
function callOf(obj, file) {
  if (!obj || obj.type !== 'assistant') return null;
  const m = obj.message; const u = m?.usage;
  if (!u || !m.id) return null;
  const cc = u.cache_creation || {};
  const h1 = Number(cc.ephemeral_1h_input_tokens) || 0;
  const m5 = cc.ephemeral_5m_input_tokens != null ? Number(cc.ephemeral_5m_input_tokens) || 0 : Math.max(0, (Number(u.cache_creation_input_tokens) || 0) - h1);
  const row = {
    key: `${m.id}:${obj.requestId || ''}`, file, ts: String(obj.timestamp || ''), day: localDay(obj.timestamp), model: String(m.model || ''),
    project: String(obj.cwd || ''), session_id: String(obj.sessionId || ''),
    input: Number(u.input_tokens) || 0, cache_write_5m: m5, cache_write_1h: h1, cache_read: Number(u.cache_read_input_tokens) || 0, output: Number(u.output_tokens) || 0,
  };
  row.cost = costOf(row.model, row);
  return row;
}

const INSERT = `INSERT OR IGNORE INTO claude_calls (key, file, ts, day, model, project, session_id, input, cache_write_5m, cache_write_1h, cache_read, output, cost)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

// Reads ~/.claude/projects/*/*.jsonl incrementally into claude_calls. Transcripts are append-only, so each file keeps
// the byte offset already parsed; a file that shrank is read again from 0. One instance per server.
export class UsageScanner {
  constructor({ db, root, now = () => Date.now(), minuteMs = 60000, log = (...a) => console.error(...a) }) {
    this.db = db; this.root = root; this.now = now; this.minuteMs = minuteMs; this.log = log;
    this.scanning = null; this.lastScanAt = null; this.lastError = ''; this.timer = null; this.started = false; this.gen = 0;
  }

  summary() {
    return { scanning: !!this.scanning, files: get(this.db, 'SELECT COUNT(*) n FROM usage_files').n, calls: get(this.db, 'SELECT COUNT(*) n FROM claude_calls').n,
      last_scan_at: this.lastScanAt, last_error: this.lastError, root: path.join(this.root, 'projects') };
  }

  // Never rejects: errors land in last_error. A scan asked for while one runs gets the running one.
  scan() {
    if (this.scanning) return this.scanning;
    this.scanning = (async () => {
      try { await this.#scan(); this.lastError = ''; } catch (e) { this.lastError = String(e.message || e); this.log('usage scan failed', e); }
      finally { this.lastScanAt = sqlNow(this.now()); this.scanning = null; }
    })();
    return this.scanning;
  }

  start() {
    this.stop();
    this.started = true;
    const gen = ++this.gen;
    const tick = async () => {
      await this.scan();
      if (!this.started || gen !== this.gen) return;
      this.timer = setTimeout(tick, POLL_MIN * this.minuteMs);
      this.timer.unref?.();
    };
    tick();
  }
  stop() { this.started = false; if (this.timer) clearTimeout(this.timer); this.timer = null; this.gen += 1; }

  #files() {
    const dir = path.join(this.root, 'projects');
    let projects = [];
    try { projects = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return []; }
    const out = [];
    for (const p of projects) {
      let names = [];
      try { names = fs.readdirSync(path.join(dir, p.name)); } catch { continue; }
      for (const n of names) if (n.endsWith('.jsonl')) out.push(path.join(dir, p.name, n));
    }
    return out;
  }

  async #scan() {
    const files = this.#files();
    const known = new Map(all(this.db, 'SELECT path, size, mtime_ms, offset FROM usage_files').map((r) => [r.path, r]));
    for (const [p] of known) if (!files.includes(p)) this.#forget(p);
    for (const f of files) {
      let st;
      try { st = fs.statSync(f); } catch { continue; }
      const k = known.get(f);
      let offset = k ? k.offset : 0;
      if (k && st.size < k.offset) { this.#forget(f); offset = 0; } // rewritten or truncated: start again
      if (k && st.size === k.offset && Math.round(st.mtimeMs) === k.mtime_ms) continue; // nothing new
      offset = await this.#read(f, offset, st.size);
      run(this.db, 'INSERT INTO usage_files (path, size, mtime_ms, offset, scanned_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, offset = excluded.offset, scanned_at = excluded.scanned_at',
        f, st.size, Math.round(st.mtimeMs), offset, sqlNow(this.now()));
    }
  }

  #forget(f) { run(this.db, 'DELETE FROM claude_calls WHERE file = ?', f); run(this.db, 'DELETE FROM usage_files WHERE path = ?', f); }

  // Parses complete lines from `offset` to the end; returns the offset just past the last newline (a line still being
  // written waits for the next scan). Lines are only JSON-parsed when they can be an assistant message.
  async #read(f, offset, size) {
    if (size <= offset) return offset;
    const ins = this.db.prepare(INSERT);
    let consumed = offset;
    let rest = '';
    const stream = fs.createReadStream(f, { start: offset, encoding: 'utf8', highWaterMark: 1 << 20 });
    this.db.exec('BEGIN');
    try {
      for await (const chunk of stream) {
        rest += chunk;
        let nl;
        while ((nl = rest.indexOf('\n')) >= 0) {
          const line = rest.slice(0, nl);
          rest = rest.slice(nl + 1);
          consumed += Buffer.byteLength(line, 'utf8') + 1;
          if (!line.includes('"assistant"') || !line.includes('"usage"')) continue;
          let obj;
          try { obj = JSON.parse(line); } catch { continue; }
          const c = callOf(obj, f);
          if (c) ins.run(c.key, c.file, c.ts, c.day, c.model, c.project, c.session_id, c.input, c.cache_write_5m, c.cache_write_1h, c.cache_read, c.output, c.cost);
        }
      }
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return consumed;
  }
}
```

Note: `consumed` is counted in bytes from the decoded string, which is exact for complete lines because the chunk boundary of a UTF-8 stream with `encoding: 'utf8'` never splits a character (Node's string decoder buffers partial sequences). The trailing `rest` (no newline) is not counted, which is what the partial-line test asserts.

- [ ] **Step 4: Run green** — the scanner test, then the whole node suite.

- [ ] **Step 5: Commit** — `feat(usage): incremental transcript scanner into claude_calls`

---

### Task 3: report queries, routes, server wiring

**Files:**
- Create: `src/usage/report.js`
- Modify: `src/api.js` (two routes; `makeApi` takes `usage = null`), `server.js` (construct + start/stop the scanner), `test/helpers.js` (pass a `UsageScanner` with `root: cfg.claudeHome`)
- Test: `test/usage-report.test.js`, `test/api.test.js` (one new test)

Response shape of `GET /api/usage?days=30` (`days` is 7, 30, 90 or `all`; anything else → 400):

```json
{
  "days": 30,
  "scan": { "scanning": false, "files": 614, "calls": 38120, "last_scan_at": "2026-11-11 22:10:03", "last_error": "", "root": "/Users/chris/.claude/projects" },
  "claude": {
    "totals": { "calls": 1200, "input": 1, "cache_write": 2, "cache_read": 3, "output": 4, "cost": 12.34, "unpriced_tokens": 0, "unpriced_models": [] },
    "days": [{ "day": "2026-11-01", "calls": 10, "input": 1, "cache_write": 2, "cache_read": 3, "output": 4, "cost": 1.2 }],
    "models": [{ "model": "claude-fable-5-1", "calls": 1, "input": 1, "cache_write": 2, "cache_read": 3, "output": 4, "cost": 1.2 }],
    "projects": [{ "project": "/Users/chris/Developer/app", "calls": 1, "input": 1, "cache_write": 2, "cache_read": 3, "output": 4, "cost": 1.2 }]
  },
  "runs": {
    "totals": { "runs": 12, "cost": 3.21, "failed": 1, "stopped": 0 },
    "days": [{ "day": "2026-11-01", "runs": 2, "cost": 0.5 }],
    "agents": [{ "agent_id": 3, "agent_name": "Engineer", "agent_emoji": "🛠", "runs": 2, "cost": 0.5 }],
    "tickets": [{ "ticket_id": 7, "title": "…", "runs": 2, "cost": 0.5 }]
  }
}
```

`cache_write` = `cache_write_5m + cache_write_1h`. Lists are sorted by cost descending (days ascending). `tickets` is the top 10. The window is `day >= today - (days - 1)` in local dates (`localDate` from `src/home.js`); runs use `date(started_at, 'localtime')`.

- [ ] **Step 1: Tests**

```js
// test/usage-report.test.js
import { test } from 'node:test';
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
  run(db, "INSERT INTO tickets (title) VALUES ('T1')");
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
  const everything = usageReport(db, { days: 'all', today });
  assert.equal(everything.claude.totals.calls, 4); assert.equal(everything.runs.totals.runs, 3);
});
```

Add to `test/api.test.js`:

```js
test('GET /api/usage reports the window and the scan; POST /api/usage/scan starts one', async () => {
  const { api } = testApp();
  const r = await api('GET', '/api/usage', { days: '7' }, {});
  assert.equal(r.days, 7);
  assert.equal(r.scan.calls, 0); assert.equal(r.scan.scanning, false);
  assert.deepEqual(r.claude.totals.unpriced_models, []);
  await assert.rejects(api('GET', '/api/usage', { days: '12' }, {}), /days must be/);
  assert.deepEqual(await api('POST', '/api/usage/scan', {}, {}), { started: true });
});
```

(Check how `testApp`'s `api()` passes query strings: the signature in `test/helpers.js` is `api(method, path, query, body)`; `GET /api/board` with `{ area: 'home' }` is the model to copy.)

- [ ] **Step 2: Run red**

- [ ] **Step 3: Implement**

```js
// src/usage/report.js
import { all, get } from '../db.js';
import { localDate } from '../home.js';

export const WINDOWS = [7, 30, 90, 'all'];
const since = (days, today) => (days === 'all' ? '' : new Date(Date.parse(`${today}T00:00:00`) - (days - 1) * 86400000).toISOString().slice(0, 10));
const num = (v) => Number(v) || 0;
const SUMS = 'COUNT(*) AS calls, SUM(input) AS input, SUM(cache_write_5m + cache_write_1h) AS cache_write, SUM(cache_read) AS cache_read, SUM(output) AS output, SUM(cost) AS cost';
const shape = (r) => ({ ...r, calls: num(r.calls), input: num(r.input), cache_write: num(r.cache_write), cache_read: num(r.cache_read), output: num(r.output), cost: num(r.cost) });

// Everything the Usage page shows for one window. `today` is injectable for tests (local date).
export function usageReport(db, { days = 30, today = localDate() } = {}) {
  const from = since(days, today);
  const where = from ? 'WHERE day >= ?' : '';
  const args = from ? [from] : [];
  const by = (col, order = 'cost DESC, calls DESC', limit = '') => all(db, `SELECT ${col}, ${SUMS} FROM claude_calls ${where} GROUP BY ${col} ORDER BY ${order} ${limit}`, ...args).map(shape);
  const totals = shape(get(db, `SELECT ${SUMS} FROM claude_calls ${where}`, ...args));
  const unpriced = all(db, `SELECT model, SUM(input + cache_write_5m + cache_write_1h + cache_read + output) AS tokens FROM claude_calls ${where ? `${where} AND` : 'WHERE'} cost IS NULL GROUP BY model ORDER BY tokens DESC`, ...args);
  totals.unpriced_tokens = unpriced.reduce((s, r) => s + num(r.tokens), 0);
  totals.unpriced_models = unpriced.map((r) => r.model);
  const rfrom = from ? "WHERE date(started_at, 'localtime') >= ?" : '';
  const rargs = from ? [from] : [];
  const rt = get(db, `SELECT COUNT(*) AS runs, SUM(COALESCE(cost_usd, 0)) AS cost, SUM(status = 'failed') AS failed, SUM(status = 'stopped') AS stopped FROM runs ${rfrom}`, ...rargs);
  return {
    days,
    claude: { totals, days: by('day', 'day ASC'), models: by('model'), projects: by('project') },
    runs: {
      totals: { runs: num(rt.runs), cost: num(rt.cost), failed: num(rt.failed), stopped: num(rt.stopped) },
      days: all(db, `SELECT date(started_at, 'localtime') AS day, COUNT(*) AS runs, SUM(COALESCE(cost_usd, 0)) AS cost FROM runs ${rfrom} GROUP BY day ORDER BY day ASC`, ...rargs).map((r) => ({ day: r.day, runs: num(r.runs), cost: num(r.cost) })),
      agents: all(db, `SELECT r.agent_id, a.name AS agent_name, a.emoji AS agent_emoji, COUNT(*) AS runs, SUM(COALESCE(r.cost_usd, 0)) AS cost FROM runs r LEFT JOIN agents a ON a.id = r.agent_id ${rfrom.replace('started_at', 'r.started_at')} GROUP BY r.agent_id ORDER BY cost DESC, runs DESC`, ...rargs).map((r) => ({ ...r, agent_name: r.agent_name || 'no agent', agent_emoji: r.agent_emoji || '', runs: num(r.runs), cost: num(r.cost) })),
      tickets: all(db, `SELECT r.ticket_id, t.title, COUNT(*) AS runs, SUM(COALESCE(r.cost_usd, 0)) AS cost FROM runs r LEFT JOIN tickets t ON t.id = r.ticket_id ${rfrom.replace('started_at', 'r.started_at')} GROUP BY r.ticket_id ORDER BY cost DESC, runs DESC LIMIT 10`, ...rargs).map((r) => ({ ...r, title: r.title || `#${r.ticket_id}`, runs: num(r.runs), cost: num(r.cost) })),
    },
  };
}
```

Floating sums: the test compares `0.6` and `3` exactly; `0.5 + 0.1` is `0.6` in IEEE doubles, fine. If a sum comes out as `0.6000000000000001`, round in `num` to 6 decimals: `Math.round((Number(v) || 0) * 1e6) / 1e6`. Do that from the start.

`src/api.js`: signature `makeApi({ db, cfg, runner, inbox = null, jira = null, usage = null })`; import `usageReport, WINDOWS`; after the Jira routes:

```js
  const needUsage = () => { if (!usage) throw new HttpError(503, 'usage scanning is not available on this server'); return usage; };
  on('GET', '/api/usage', ({ query }) => {
    const raw = query.days ?? '30';
    const days = raw === 'all' ? 'all' : Number(raw);
    if (!WINDOWS.includes(days)) throw new HttpError(400, 'days must be 7, 30, 90 or all');
    return { ...usageReport(db, { days }), scan: usage ? usage.summary() : { scanning: false, files: 0, calls: 0, last_scan_at: null, last_error: 'usage scanning is not available on this server', root: '' } };
  });
  on('POST', '/api/usage/scan', () => { const u = needUsage(); const started = !u.scanning; u.scan(); return { started }; });
```

(Check how handlers receive the query string in `src/api.js` / `src/http.js`: the Board route reads `query.area`; copy that.)

`server.js`: `import { UsageScanner } from './src/usage/scanner.js';`, `const usage = new UsageScanner({ db, root: config.claudeHome });`, pass `usage` into `makeApi`, `usage.start(); // first scan reads every transcript once (a minute or so), then only what was appended`, and `usage.stop()` in `shutdown`.

`test/helpers.js`: `import { UsageScanner } from '../src/usage/scanner.js';` and `const api = makeApi({ db, cfg, runner, jira: sync, usage: new UsageScanner({ db, root: cfg.claudeHome, log: () => {} }) });` (its root does not exist, so scans are no-ops).

- [ ] **Step 4: Run green** — the whole node suite.

- [ ] **Step 5: Commit** — `feat(usage): report queries, /api/usage routes, scanner wired into the server`

---

### Task 4: the Usage page

**Files:**
- Create: `web/src/pages/Usage.jsx`, `web/src/pages/usage/UsageChart.jsx`, `web/src/pages/Usage.test.jsx`
- Modify: `web/src/App.jsx` (PAGES + NAV: `['usage', 'Usage']` after `agents`), `web/src/components/CommandPalette.jsx` (a `Go to Usage` action next to the others), `web/src/lib/format.js` (add `fmtUsd`, `fmtTokens`), `README.md` (one paragraph)

Formatting helpers (`web/src/lib/format.js`):

```js
export const fmtUsd = (n) => (Number.isFinite(n) ? `$${n >= 100 ? n.toFixed(0) : n.toFixed(2)}` : '');
export const fmtTokens = (n) => { n = Number(n) || 0; return n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}k` : String(n); };
export const shortPath = (p) => String(p || '').replace(/^\/Users\/[^/]+/, '~') || '(no project)';
```

- [ ] **Step 1: Tests**

```jsx
// web/src/pages/Usage.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Usage from './Usage.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const REPORT = {
  days: 30,
  scan: { scanning: false, files: 614, calls: 38120, last_scan_at: '2026-11-11 22:10:03', last_error: '', root: '/Users/chris/.claude/projects' },
  claude: {
    totals: { calls: 1200, input: 1_000, cache_write: 2_000_000, cache_read: 30_000_000, output: 450_000, cost: 123.456, unpriced_tokens: 500, unpriced_models: ['claude-mystery'] },
    days: [{ day: '2026-11-10', calls: 10, input: 1, cache_write: 2, cache_read: 3, output: 4, cost: 20 }, { day: '2026-11-11', calls: 10, input: 1, cache_write: 2, cache_read: 3, output: 4, cost: 103.456 }],
    models: [{ model: 'claude-fable-5-1', calls: 900, input: 1, cache_write: 2, cache_read: 3, output: 4, cost: 100 }, { model: 'claude-sonnet-5-5', calls: 300, input: 1, cache_write: 2, cache_read: 3, output: 4, cost: 23.456 }],
    projects: [{ project: '/Users/chris/Developer/claude-board', calls: 700, input: 1, cache_write: 2, cache_read: 3, output: 4, cost: 90 }],
  },
  runs: {
    totals: { runs: 12, cost: 3.21, failed: 1, stopped: 0 },
    days: [{ day: '2026-11-11', runs: 2, cost: 0.5 }],
    agents: [{ agent_id: 3, agent_name: 'Engineer', agent_emoji: '🛠', runs: 2, cost: 0.5 }],
    tickets: [{ ticket_id: 7, title: 'Buildings count', runs: 2, cost: 0.5 }],
  },
};

afterEach(() => vi.unstubAllGlobals());
function stub(report = REPORT) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); if (init.method === 'POST') return ok({ started: true }); return ok(report); }));
  return calls;
}

test('shows tiles, scan status, chart bars and the three tables', async () => {
  stub();
  const { container } = render(<ToastProvider><Usage /></ToastProvider>);
  expect(await screen.findByText('$123')).toBeTruthy(); // API-equivalent cost tile (≥ $100 shows no cents)
  expect(screen.getByText(/32\.0M/)).toBeTruthy(); // tokens in = input + cache write + cache read
  expect(screen.getByText('450k')).toBeTruthy(); // tokens out
  expect(screen.getByText('$3.21')).toBeTruthy(); // board run spend
  expect(screen.getByText(/614 files/)).toBeTruthy();
  expect(screen.getByText(/38,120 calls/)).toBeTruthy();
  expect(container.querySelectorAll('svg rect[data-day]').length).toBe(2);
  expect(screen.getByText('claude-fable-5-1')).toBeTruthy();
  expect(screen.getByText('~/Developer/claude-board')).toBeTruthy();
  expect(screen.getByText('🛠 Engineer')).toBeTruthy();
  expect(screen.getByText('Buildings count').closest('a').getAttribute('href')).toBe('#board/7');
  expect(screen.getByText(/unpriced/i).textContent).toMatch(/claude-mystery/);
});

test('the period control refetches with days=, and Rescan posts', async () => {
  const calls = stub();
  render(<ToastProvider><Usage /></ToastProvider>);
  await screen.findByText('$123');
  expect(calls[0][0]).toBe('/api/usage?days=30');
  fireEvent.click(screen.getByText('7d'));
  await waitFor(() => expect(calls.some(([u]) => u === '/api/usage?days=7')).toBe(true));
  fireEvent.click(screen.getByText('All'));
  await waitFor(() => expect(calls.some(([u]) => u === '/api/usage?days=all')).toBe(true));
  fireEvent.click(screen.getByText('Rescan'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/usage/scan' && i.method === 'POST')).toBe(true));
});

test('while scanning the status says so and the error shows when there is one', async () => {
  stub({ ...REPORT, scan: { ...REPORT.scan, scanning: true, last_error: 'EACCES: boom' } });
  render(<ToastProvider><Usage /></ToastProvider>);
  expect(await screen.findByText(/scanning…/)).toBeTruthy();
  expect(screen.getByText(/EACCES: boom/)).toBeTruthy();
});
```

- [ ] **Step 2: Run red** — `rtk proxy npm run web:test -- src/pages/Usage.test.jsx`

- [ ] **Step 3: Implement**

```jsx
// web/src/pages/usage/UsageChart.jsx
import { fmtUsd } from '../../lib/format.js';

// Daily API-equivalent cost (bars) with board run spend stacked on top. Inline SVG; no library.
export default function UsageChart({ days, runDays }) {
  const runBy = Object.fromEntries((runDays || []).map((d) => [d.day, d.cost]));
  const rows = (days || []).map((d) => ({ day: d.day, claude: d.cost, runs: runBy[d.day] || 0 }));
  if (!rows.length) return <p className="text-sm text-muted">No calls in this period</p>;
  const W = 800, H = 160, PAD = 24;
  const max = Math.max(...rows.map((r) => r.claude + r.runs), 0.01);
  const bw = (W - PAD) / rows.length;
  const y = (v) => H - PAD - (v / max) * (H - PAD * 2);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-40 w-full" role="img" aria-label="Cost per day">
      <text x={0} y={PAD - 8} className="fill-muted text-[10px]">{fmtUsd(max)}</text>
      <line x1={0} x2={W} y1={H - PAD} y2={H - PAD} className="stroke-line" />
      {rows.map((r, i) => {
        const x = PAD / 2 + i * bw;
        const top = y(r.claude + r.runs), mid = y(r.runs);
        return (
          <g key={r.day}>
            <title>{`${r.day}: ${fmtUsd(r.claude)} API-equivalent${r.runs ? `, ${fmtUsd(r.runs)} board runs` : ''}`}</title>
            <rect data-day={r.day} x={x + 1} width={Math.max(bw - 2, 1)} y={mid} height={Math.max(H - PAD - mid, 0)} className="fill-accent/30" />
            <rect x={x + 1} width={Math.max(bw - 2, 1)} y={top} height={Math.max(mid - top, 0)} className="fill-accent" />
            {(rows.length <= 14 || i % Math.ceil(rows.length / 10) === 0) && <text x={x + bw / 2} y={H - 6} textAnchor="middle" className="fill-muted text-[9px]">{r.day.slice(5)}</text>}
          </g>
        );
      })}
    </svg>
  );
}
```

(The first bar is board spend from the axis up to `mid`; the second is Claude Code cost stacked above it. Keep the `data-day` on exactly one rect per day — the test counts them.)

```jsx
// web/src/pages/Usage.jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useToast } from '../lib/toast.jsx';
import { ago, fmtUsd, fmtTokens, shortPath } from '../lib/format.js';
import Segmented from '../components/Segmented.jsx';
import UsageChart from './usage/UsageChart.jsx';

const PERIODS = [['7', '7d'], ['30', '30d'], ['90', '90d'], ['all', 'All']];
const REFRESH_MS = 60000;
const n = (v) => Number(v).toLocaleString('en-GB');

function Tile({ label, value, sub }) {
  return <div className="rounded-xl border border-line bg-panel px-4 py-3"><div className="text-2xl font-semibold">{value}</div><div className="text-xs text-muted">{label}{sub ? ` · ${sub}` : ''}</div></div>;
}
function Table({ title, head, rows }) {
  return (
    <section className="rounded-xl border border-line bg-panel p-3">
      <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">{title}</h2>
      {rows.length === 0 ? <p className="text-sm text-muted">Nothing yet</p> : (
        <table className="w-full text-sm"><thead><tr className="text-left text-xs text-muted">{head.map((h, i) => <th key={h} className={i ? 'text-right' : ''}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-line/60">{r.map((c, j) => <td key={j} className={`py-1 ${j ? 'text-right tabular-nums' : 'truncate'}`}>{c}</td>)}</tr>)}</tbody></table>
      )}
    </section>
  );
}

// Claude Code use from the local transcripts (API-equivalent cost at list price: Chris is on a subscription) plus the
// board's own run spend. The server scans ~/.claude/projects in the background; Rescan asks for one now.
export default function Usage() {
  const toast = useToast();
  const [period, setPeriod] = useState('30');
  const [r, setR] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async (p = period) => {
    try { setR(await api('GET', `/api/usage?days=${p}`)); setError(''); } catch (e) { setError(e.message); }
  }, [period]);
  useEffect(() => { load(period); }, [load, period]);
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, REFRESH_MS); return () => clearInterval(t); }, [load]);
  const rescan = async () => { try { const { started } = await api('POST', '/api/usage/scan'); toast(started ? 'Scanning transcripts' : 'A scan is already running'); setTimeout(() => load(), 1500); } catch (e) { toast(e.message); } };

  if (error && !r) return <p className="text-p1">{error}</p>;
  if (!r) return <p className="text-sm text-muted">Loading…</p>;
  const c = r.claude.totals, runs = r.runs.totals, s = r.scan;
  const tokensIn = c.input + c.cache_write + c.cache_read;
  const cacheShare = tokensIn ? Math.round((c.cache_read / tokensIn) * 100) : 0;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-base font-semibold">Usage</h1>
        <Segmented value={period} onChange={setPeriod} options={PERIODS} />
        <span className="ml-auto text-xs text-muted">
          {s.scanning ? 'scanning…' : `${n(s.files)} files · ${n(s.calls)} calls${s.last_scan_at ? ` · scanned ${ago(s.last_scan_at)}` : ''}`}
          {' '}<button type="button" className="text-accent hover:underline" onClick={rescan}>Rescan</button>
        </span>
      </div>
      {s.last_error && <p className="text-xs text-p1">{s.last_error}</p>}
      {error && <p className="text-xs text-p1">{error}</p>}
      <div className="grid grid-cols-4 gap-3">
        <Tile label="API-equivalent cost" value={fmtUsd(c.cost)} sub={`${n(c.calls)} calls`} />
        <Tile label="Tokens in" value={fmtTokens(tokensIn)} sub={`${cacheShare}% cache reads`} />
        <Tile label="Tokens out" value={fmtTokens(c.output)} />
        <Tile label="Board run spend" value={fmtUsd(runs.cost)} sub={`${n(runs.runs)} runs${runs.failed ? `, ${runs.failed} failed` : ''}`} />
      </div>
      {c.unpriced_tokens > 0 && <p className="text-xs text-muted">Unpriced: {fmtTokens(c.unpriced_tokens)} tokens on {c.unpriced_models.join(', ')} (not in the price table)</p>}
      <section className="rounded-xl border border-line bg-panel p-3">
        <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Cost per day · API-equivalent, board runs shaded</h2>
        <UsageChart days={r.claude.days} runDays={r.runs.days} />
      </section>
      <div className="grid grid-cols-3 gap-3">
        <Table title="By model" head={['Model', 'Calls', 'In', 'Out', 'Cost']} rows={r.claude.models.map((m) => [m.model, n(m.calls), fmtTokens(m.input + m.cache_write + m.cache_read), fmtTokens(m.output), m.cost ? fmtUsd(m.cost) : '—'])} />
        <Table title="By project" head={['Project', 'Calls', 'In', 'Out', 'Cost']} rows={r.claude.projects.map((p) => [<span key={p.project} title={p.project}>{shortPath(p.project)}</span>, n(p.calls), fmtTokens(p.input + p.cache_write + p.cache_read), fmtTokens(p.output), fmtUsd(p.cost)])} />
        <div className="flex flex-col gap-3">
          <Table title="Board runs by agent" head={['Agent', 'Runs', 'Cost']} rows={r.runs.agents.map((a) => [`${a.agent_emoji} ${a.agent_name}`.trim(), n(a.runs), fmtUsd(a.cost)])} />
          <Table title="Board runs by ticket" head={['Ticket', 'Runs', 'Cost']} rows={r.runs.tickets.map((t) => [<a key={t.ticket_id} className="text-accent hover:underline" href={`#board/${t.ticket_id}`}>{t.title}</a>, n(t.runs), fmtUsd(t.cost)])} />
        </div>
      </div>
    </div>
  );
}
```

In the test the "$123" tile: `fmtUsd(123.456)` → `$123` (≥ 100 drops cents). Tokens in: 1_000 + 2_000_000 + 30_000_000 = 32_001_000 → `32.0M`. `n(38120)` → `38,120`.

`App.jsx`: import `Usage`, add `usage: Usage` to PAGES and `['usage', 'Usage']` to NAV after agents. `CommandPalette.jsx`: add `{ id: 'usage', label: 'Go to Usage', hint: 'action', run: () => navigate('#usage') }` beside the other page actions (check `App.test.jsx` / `CommandPalette.test.jsx` for a count of actions and update it).

`README.md`: a short "Usage" paragraph: what the page shows, that the cost is API-equivalent at list price, where the data comes from (`~/.claude/projects` transcripts, read-only, scanned on start and every 5 minutes; nothing is sent anywhere), and that board run spend is the real `cost_usd` from `claude -p`.

- [ ] **Step 4: Run green** — `rtk proxy npm run web:test`, `rtk proxy npm run web:build`.

- [ ] **Step 5: Commit** — `feat(web): Usage page with daily chart, model/project/run tables`

---

### Final review

Whole-branch review against the spec; then a run of the real server (`claude-board-3211` launch config uses the dev DB; the scanner reads the real `~/.claude/projects`, so the first scan takes real time: watch `preview_logs` for `usage scan failed` and time the first scan), open `#usage`, check the numbers against a quick `grep -c '"type":"assistant"'` sanity count, and that Rescan while scanning answers `started: false`.

### Deferred

- Subscription usage limits (needs Claude Code's own OAuth credential; the app does not touch it).
- Per-session drill-down and a "today so far" live figure.
- A setting for the scan interval.
- Pricing table refresh: prices are hard-coded as of 2026-11; update `src/usage/pricing.js` when Anthropic changes them.

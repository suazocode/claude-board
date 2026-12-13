# Slice 5: Home Page, Recaps and Slack Inbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `#home` landing page showing runs in progress, today's tasks with the update and next steps parsed from each run, Slack DMs and mentions Chris has not replied to, status counts and what moved in the last 24 hours.

**Architecture:** Three server additions: `src/runner/recap.js` parses the `UPDATE:` / `NEXT STEPS:` block a finished root run leaves and writes it into new ticket columns; `src/slack/` (Keychain secrets, a slack.com-only client, a poll loop into a `slack_inbox` table); `src/home.js` assembles one `/api/home` payload. The React side adds `web/src/pages/home/` and small changes to the drawer and Settings. Spec: `docs/superpowers/specs/2026-11-11-home-page-design.md`.

**Tech Stack:** Node 26 (`node:sqlite`, `node:test`, global `fetch`), React 19 + Vite 8 + Tailwind 4, Vitest 5 + Testing Library, Electron 45. No new npm dependencies.

**Branch:** `slice5-home` from `main`. Commit after every task with the trailer `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`.

**Decisions taken while planning (deviations from the spec, all small):**

1. **DM search uses `is:dm`, not `to:`.** Checked on 2026-11-11 through the Slack connector: `is:dm after:<date>` returns direct messages (1:1 only) and a `<@USERID>` keyword returns mentions in channels and group DMs. The `to:` fallback in the spec is dropped.
2. **No new `openExternal` preload function.** `electron/main.cjs` already routes every `window.open` / `target="_blank"` through `externalHref`, which hands https links to the OS. Slack permalinks are plain `<a target="_blank" rel="noreferrer">`; the server only stores a permalink whose host is `slack.com` or ends in `.slack.com`, so the allow-list lives where the data enters.
3. **Rows older than the mention window are deleted whether or not they were replied to.** The window defines the list; an unreplied message from nine days ago should not sit there forever.
4. **`applyRecap` runs in `Runner.finish`'s existing try block**, not a new transaction (finish is not transactional today; adding one is out of scope).
5. **On resume, the "Last update / Next steps" block is sent only when `update_source` is `you`.** The session already knows its own last recap; what it needs is Chris's edit.
6. **The Keychain is written through `security -i` with the command on stdin**, so the token never appears in `ps`. `set` reads the item back and fails if it does not match, because interactive mode does not reliably set the exit code.
7. **Epics (a ticket tagged `epic`) never appear in today's tasks**, matching the board, which keeps them in their own lane.

---

## File structure

| Path | Responsibility |
|---|---|
| `src/db.js` | schema v5: five ticket columns, `slack_inbox` table, migration copying `recap` into `update_text` |
| `src/settings.js` | `slack_poll_min`, `slack_mention_days` |
| `src/runner/recap.js` | `parseRecap(text)` and `applyRecap(db, ticketId, text)` |
| `src/runner/runner.js` | call `applyRecap` for done root runs; `activeRoots()` |
| `src/runner/prompt.js` | "Last update / Next steps" block replaces "Last recap" |
| `src/home.js` | `homeTasks`, `homeCounts`, `homeMoved`, `homeRuns`, `localDate` |
| `src/slack/secrets.js` | `makeSecrets({ exec, platform })` → `{ available, get, set, del }` |
| `src/slack/client.js` | `makeSlackClient({ token, fetchImpl })` → `call(method, params)`, `SlackError` |
| `src/slack/inbox.js` | `SlackInbox` (poll, summary, dismiss, setToken, clearToken, start, stop) |
| `src/api.js` | `/api/home`, `/api/slack/*`, `/api/secrets*`, `TICKET_FIELDS` change, settings validation |
| `server.js` | build secrets + inbox, start the loop, stop on shutdown |
| `web/src/lib/router.js`, `web/src/App.jsx`, `web/src/components/CommandPalette.jsx` | `home` route, default and nav |
| `web/src/lib/format.js` | `ago(ts)` |
| `web/src/pages/Home.jsx` | page: fetch, layout, refetch |
| `web/src/pages/home/{RunsStrip,CountsRow,TaskCard,SlackList,MovedList}.jsx` | sections |
| `web/src/pages/board/TicketDrawer.jsx` | Update section replaces the Recap field |
| `web/src/pages/Settings.jsx` | Slack section |
| `README.md` | Home, Slack inbox, secrets, settings |

Timestamps: SQLite writes `datetime('now')` as UTC `YYYY-MM-DD HH:MM:SS`. Every new server-side time uses the same shape (`new Date().toISOString().slice(0, 19).replace('T', ' ')`) so comparisons in SQL stay correct. The web `ago()` helper parses that shape as UTC.

---

### Task 1: Schema v5 and the two settings keys

**Files:**
- Modify: `src/db.js`
- Modify: `src/settings.js`
- Modify: `src/api.js` (settings PATCH validation only)
- Test: `test/db.test.js`, `test/settings.test.js`

- [ ] **Step 1: Write the failing schema test**

Append to `test/db.test.js`:

```js
test('schema v5: tickets carry update fields, recap is copied once, slack_inbox exists', () => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT '', recap TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '2026-11-01 10:00:00');
    INSERT INTO tickets (title, recap) VALUES ('with recap', 'where it stands'); INSERT INTO tickets (title) VALUES ('without');
    PRAGMA user_version = 4;`);
  initDb(db);
  for (const c of ['update_text', 'next_steps', 'update_source', 'update_at', 'recap_structured']) assert.ok(columns(db, 'tickets').includes(c), c);
  assert.deepEqual(get(db, 'SELECT update_text, update_source, update_at, recap_structured FROM tickets WHERE id = 1'), { update_text: 'where it stands', update_source: 'you', update_at: '2026-11-01 10:00:00', recap_structured: 1 });
  assert.deepEqual(get(db, 'SELECT update_text, update_source, update_at FROM tickets WHERE id = 2'), { update_text: '', update_source: '', update_at: '' });
  assert.ok(columns(db, 'slack_inbox').includes('dismissed_at'));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  // a second open does not copy again
  run(db, "UPDATE tickets SET update_text = '' WHERE id = 1");
  initDb(db);
  assert.equal(get(db, 'SELECT update_text FROM tickets WHERE id = 1').update_text, '');
});
```

And in `test/settings.test.js`, inside `settings fall back to defaults and persist`, after the `watcher_sync` assertion add:

```js
  assert.equal(getSetting(db, 'slack_poll_min'), '2');
  assert.equal(getSetting(db, 'slack_mention_days'), '7');
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `rtk proxy node --no-warnings --test test/db.test.js test/settings.test.js`
Expected: the v5 test fails on the missing `update_text` column; the settings test fails on `''` vs `'2'`.

- [ ] **Step 3: Schema and migration**

In `src/db.js` set `export const SCHEMA_VERSION = 5;`. In `SCHEMA`, after `status_locked` inside `CREATE TABLE IF NOT EXISTS tickets` add:

```sql
  update_text TEXT NOT NULL DEFAULT '',       -- slice 5: what happened, where it stands (from the last run's UPDATE: block, or Chris)
  next_steps TEXT NOT NULL DEFAULT '',        -- from NEXT STEPS:, or Chris
  update_source TEXT NOT NULL DEFAULT '',     -- claude | you | '' (never set)
  update_at TEXT NOT NULL DEFAULT '',         -- UTC 'YYYY-MM-DD HH:MM:SS' the two fields last changed
  recap_structured INTEGER NOT NULL DEFAULT 1, -- 0 when the last Claude write used the final paragraph (no headings)
```

After the `settings` table add:

```sql
CREATE TABLE IF NOT EXISTS slack_inbox (
  channel TEXT NOT NULL,
  ts TEXT NOT NULL,
  thread_ts TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,                         -- dm | mention
  author_id TEXT NOT NULL DEFAULT '',
  author_name TEXT NOT NULL DEFAULT '',
  channel_name TEXT NOT NULL DEFAULT '',      -- '' for a DM
  text TEXT NOT NULL DEFAULT '',
  permalink TEXT NOT NULL DEFAULT '',
  posted_at TEXT NOT NULL,                    -- UTC 'YYYY-MM-DD HH:MM:SS' from ts
  fetched_at TEXT NOT NULL,
  replied_at TEXT,                            -- Chris answered in Slack
  dismissed_at TEXT,                          -- Chris pressed Done on the home page
  PRIMARY KEY (channel, ts)
);
```

In `migrate`, after the `runs` block and before the version bump, add:

```js
    if (hasTable(db, 'tickets')) {
      const c = columns(db, 'tickets');
      const fresh = !c.includes('update_text');
      if (fresh) db.exec("ALTER TABLE tickets ADD COLUMN update_text TEXT NOT NULL DEFAULT ''");
      if (!c.includes('next_steps')) db.exec("ALTER TABLE tickets ADD COLUMN next_steps TEXT NOT NULL DEFAULT ''");
      if (!c.includes('update_source')) db.exec("ALTER TABLE tickets ADD COLUMN update_source TEXT NOT NULL DEFAULT ''");
      if (!c.includes('update_at')) db.exec("ALTER TABLE tickets ADD COLUMN update_at TEXT NOT NULL DEFAULT ''");
      if (!c.includes('recap_structured')) db.exec('ALTER TABLE tickets ADD COLUMN recap_structured INTEGER NOT NULL DEFAULT 1');
      // One-off: the free-text recap becomes the update, marked as Chris's words. Only when the column was just added.
      if (fresh && c.includes('recap')) db.exec("UPDATE tickets SET update_text = recap, update_source = 'you', update_at = updated_at WHERE recap <> ''");
    }
```

- [ ] **Step 4: Settings keys and validation**

In `src/settings.js` add to `SETTING_DEFAULTS`:

```js
  slack_poll_min: '2',              // minutes between Slack inbox polls (1–30)
  slack_mention_days: '7',          // how far back DMs and mentions are searched (1–30)
```

In `src/api.js` `PATCH /api/settings`, after the `delegate_chain_budget_usd` check add:

```js
      if (k === 'slack_poll_min' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 30)) throw new HttpError(400, 'slack_poll_min must be 1 to 30');
      if (k === 'slack_mention_days' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 30)) throw new HttpError(400, 'slack_mention_days must be 1 to 30');
```

- [ ] **Step 5: Run the tests**

Run: `rtk proxy node --no-warnings --test test/db.test.js test/settings.test.js test/api.test.js`
Expected: all pass, after appending this to `test/api.test.js`:

```js
test('slack settings are range-checked', async () => {
  const { api } = testApp();
  await assert.rejects(api('PATCH', '/api/settings', {}, { slack_poll_min: '0' }), /slack_poll_min must be 1 to 30/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { slack_mention_days: '31' }), /slack_mention_days must be 1 to 30/);
  assert.equal((await api('PATCH', '/api/settings', {}, { slack_poll_min: '5', slack_mention_days: '3' })).slack_mention_days, '3');
});
```

- [ ] **Step 6: Commit**

```bash
git add src/db.js src/settings.js src/api.js test/db.test.js test/settings.test.js test/api.test.js
git commit -m "feat(db): schema v5 with ticket update fields and slack_inbox" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 2: Recap parser

**Files:**
- Create: `src/runner/recap.js`
- Test: `test/recap.test.js`

- [ ] **Step 1: Write the failing tests**

Create `test/recap.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, all } from '../src/db.js';
import { parseRecap, applyRecap } from '../src/runner/recap.js';

test('parses the UPDATE / NEXT STEPS block', () => {
  const r = parseRecap('I fixed the join.\n\nUPDATE:\nPR #939 opened; CI runs the tests.\nNEXT STEPS:\n- take it out of draft\n- open the EA PR\n');
  assert.deepEqual(r, { update: 'PR #939 opened; CI runs the tests.', nextSteps: '- take it out of draft\n- open the EA PR', structured: true });
});

test('headings may be lowercase, bold or markdown headers, with or without the colon', () => {
  const r = parseRecap('**Update:**\nDone.\n## Next steps\nnone');
  assert.deepEqual(r, { update: 'Done.', nextSteps: '', structured: true });
});

test('missing headings: the last paragraph becomes the update, next steps are left alone', () => {
  const r = parseRecap('First paragraph.\n\nSecond paragraph, where it stands.\n');
  assert.deepEqual(r, { update: 'Second paragraph, where it stands.', nextSteps: null, structured: false });
});

test('headings in the wrong order or only one of them count as unstructured', () => {
  assert.equal(parseRecap('NEXT STEPS:\nx\nUPDATE:\ny').structured, false);
  assert.equal(parseRecap('UPDATE:\nonly this').structured, false);
});

test('empty text changes nothing', () => {
  assert.deepEqual(parseRecap('   \n'), { update: '', nextSteps: null, structured: false });
  assert.deepEqual(parseRecap(null), { update: '', nextSteps: null, structured: false });
});

test('the last-paragraph fallback is capped at 600 characters', () => {
  assert.equal(parseRecap('x'.repeat(700)).update.length, 600);
});

test('applyRecap writes the ticket and an event; unstructured keeps next_steps', () => {
  const db = new DatabaseSync(':memory:'); initDb(db);
  run(db, "INSERT INTO tickets (title, next_steps, update_source) VALUES ('t', 'keep me', 'you')");
  assert.equal(applyRecap(db, 1, 'Plain reply.').structured, false);
  let t = get(db, 'SELECT update_text, next_steps, update_source, recap_structured FROM tickets WHERE id = 1');
  assert.deepEqual(t, { update_text: 'Plain reply.', next_steps: 'keep me', update_source: 'claude', recap_structured: 0 });
  applyRecap(db, 1, 'UPDATE:\nnow\nNEXT STEPS:\nthen');
  t = get(db, 'SELECT update_text, next_steps, update_source, recap_structured, update_at FROM tickets WHERE id = 1');
  assert.deepEqual([t.update_text, t.next_steps, t.update_source, t.recap_structured], ['now', 'then', 'claude', 1]);
  assert.match(t.update_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.deepEqual(all(db, "SELECT detail FROM ticket_events WHERE kind = 'recap' ORDER BY id").map((e) => e.detail), ['claude: Plain reply.', 'claude: now']);
  assert.equal(applyRecap(db, 1, ''), null);
});
```

- [ ] **Step 2: Run to see it fail**

Run: `rtk proxy node --no-warnings --test test/recap.test.js`
Expected: FAIL, cannot find module `recap.js`.

- [ ] **Step 3: Implement**

Create `src/runner/recap.js`:

```js
import { run, addEvent } from '../db.js';

// A heading on its own line: UPDATE: / NEXT STEPS:, any case, optionally bold (**...**) or a markdown header (## ...), colon optional.
const HEADING = /^\s*(?:#+\s*)?\**\s*(update|next steps)\s*:?\s*\**\s*$/i;
const FALLBACK_MAX = 600;

// { update, nextSteps, structured }. nextSteps is null when the text has no headings: the caller leaves the ticket's as is.
export function parseRecap(text) {
  const s = String(text ?? '').replace(/\r\n/g, '\n');
  if (!s.trim()) return { update: '', nextSteps: null, structured: false };
  const lines = s.split('\n');
  let u = -1, n = -1;
  lines.forEach((line, i) => {
    const m = HEADING.exec(line);
    if (!m) return;
    const k = m[1].toLowerCase();
    if (k === 'update' && u < 0) u = i;
    else if (k === 'next steps' && u >= 0 && n < 0) n = i;
  });
  if (u >= 0 && n > u) {
    const update = lines.slice(u + 1, n).join('\n').trim();
    let nextSteps = lines.slice(n + 1).join('\n').trim();
    if (/^none\.?$/i.test(nextSteps)) nextSteps = '';
    return { update, nextSteps, structured: true };
  }
  const paragraphs = s.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return { update: paragraphs[paragraphs.length - 1].slice(0, FALLBACK_MAX), nextSteps: null, structured: false };
}

export const nowSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// Writes a finished root run's recap into its ticket. Returns the parse, or null when the text was empty.
export function applyRecap(db, ticketId, text) {
  const r = parseRecap(text);
  if (!r.update && r.nextSteps == null) return null;
  if (r.nextSteps == null) run(db, "UPDATE tickets SET update_text = ?, update_source = 'claude', update_at = ?, recap_structured = 0 WHERE id = ?", r.update, nowSql(), ticketId);
  else run(db, "UPDATE tickets SET update_text = ?, next_steps = ?, update_source = 'claude', update_at = ?, recap_structured = 1 WHERE id = ?", r.update, r.nextSteps, nowSql(), ticketId);
  addEvent(db, ticketId, 'recap', `claude: ${r.update.slice(0, 500)}`);
  return r;
}
```

- [ ] **Step 4: Run the tests**

Run: `rtk proxy node --no-warnings --test test/recap.test.js`
Expected: 7 pass.

- [ ] **Step 5: Commit**

```bash
git add src/runner/recap.js test/recap.test.js
git commit -m "feat(runner): parse UPDATE / NEXT STEPS recaps" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 3: Runner writes the recap, the prompt carries it, the API accepts edits

**Files:**
- Modify: `src/runner/runner.js` (`finish`, new `activeRoots()`)
- Modify: `src/runner/prompt.js`
- Modify: `src/api.js` (`TICKET_FIELDS`, PATCH)
- Test: `test/runner.test.js`, `test/prompt.test.js`, `test/api.test.js`

- [ ] **Step 1: Failing runner tests**

Append to `test/runner.test.js` (uses that file's `setup` and `ended`; the fake CLI's `ok` result already ends with `UPDATE:\nDid the thing.\nNEXT STEPS:\nnone`, so a done run yields a structured recap with empty next steps):

```js
test('a done root run writes the recap into the ticket; failed runs and child runs do not', async () => {
  const { db, runner } = setup();
  delete process.env.FAKE_CLAUDE_MODE;
  run(db, "UPDATE tickets SET next_steps = 'from chris', update_source = 'you' WHERE id = 1");
  const r = runner.start({ ticketId: 1, text: 'go' });
  await ended(runner, r.id);
  const t = get(db, 'SELECT update_text, next_steps, update_source, recap_structured FROM tickets WHERE id = 1');
  assert.equal(t.update_source, 'claude');
  assert.ok(t.update_text.length > 0);
  assert.equal(t.recap_structured, 1);
  assert.notEqual(t.next_steps, 'from chris');
  // a failed run leaves the fields alone
  run(db, "UPDATE tickets SET update_text = 'keep', next_steps = 'keep', update_source = 'you' WHERE id = 2");
  process.env.FAKE_CLAUDE_MODE = 'fail';
  const f = runner.start({ ticketId: 2, agentId: 1, text: 'go' });
  await ended(runner, f.id);
  delete process.env.FAKE_CLAUDE_MODE;
  assert.deepEqual(get(db, 'SELECT update_text, update_source FROM tickets WHERE id = 2'), { update_text: 'keep', update_source: 'you' });
});

test('activeRoots lists only root runs', async () => {
  const { runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  const r = runner.start({ ticketId: 1, text: 'go' });
  assert.deepEqual(runner.activeRoots().map((x) => [x.run_id, x.ticket_id]), [[r.id, 1]]);
  runner.stop(r.id);
  await ended(runner, r.id);
  delete process.env.FAKE_CLAUDE_MODE;
  assert.deepEqual(runner.activeRoots(), []);
});
```

For the child-run half, extend the existing delegation test in `test/delegate.test.js` that runs a CEO → Engineer chain with the fake CLI: after the chain ends, assert `get(db, 'SELECT update_source FROM tickets WHERE id = ?', ticketId).update_source === 'claude'` and that `all(db, "SELECT detail FROM ticket_events WHERE kind = 'recap'")` has exactly one row (the root's), not two.

- [ ] **Step 2: Failing prompt tests**

Append to `test/prompt.test.js`:

```js
test('the first prompt carries the last update and next steps instead of the old recap', () => {
  const t = { ...ticket, update_text: 'PR open.', next_steps: 'merge it', update_source: 'you', update_at: '2026-11-11 10:00:00' };
  const p = buildPrompt({ ticket: t, agent, text: '', resume: false, comments: [] });
  assert.match(p, /Last update \(you, 2026-11-11 10:00\):\nPR open\.\nNext steps:\nmerge it\n/);
  assert.equal(buildPrompt({ ticket: { ...ticket, update_text: '', next_steps: '' }, agent, text: '', resume: false, comments: [] }).includes('Last update'), false);
});

test('a resumed run gets the block only when Chris edited it', () => {
  const edited = { ...ticket, update_text: 'x', next_steps: 'do y', update_source: 'you', update_at: '2026-11-11 10:00:00' };
  assert.match(buildPrompt({ ticket: edited, agent, text: 'go', resume: true, comments: [] }), /^Last update \(you, 2026-11-11 10:00\):\nx\nNext steps:\ndo y\n\ngo\n\n/);
  const own = { ...edited, update_source: 'claude' };
  assert.equal(buildPrompt({ ticket: own, agent, text: 'go', resume: true, comments: [] }), `go\n\n${RECAP_INSTRUCTIONS}`);
});
```

- [ ] **Step 3: Failing API test change**

In `test/api.test.js` `ticket lifecycle through the API`, change the PATCH to `{ status: 'in_progress', update_text: 'started', model_override: 'opus' }` and add after the events assertion:

```js
  assert.equal(moved.update_source, 'you');
  assert.match(moved.update_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  const same = await api('PATCH', `/api/tickets/${t.id}`, {}, { update_text: 'started' });
  assert.equal(same.events.filter((e) => e.kind === 'recap').length, 1); // unchanged text: no new event, source untouched
  assert.equal((await api('PATCH', `/api/tickets/${t.id}`, {}, { recap: 'ignored' })).update_text, 'started'); // recap is no longer a field
```

- [ ] **Step 4: Run all three to see them fail**

Run: `rtk proxy node --no-warnings --test test/runner.test.js test/prompt.test.js test/api.test.js test/delegate.test.js`
Expected: the new tests fail; nothing else changes.

- [ ] **Step 5: Runner**

In `src/runner/runner.js` import `applyRecap`:

```js
import { applyRecap } from './recap.js';
```

In `finish`, inside the `try`, after the `addEvent(db, ticketId, 'run', ...)` line and before the `UPDATE tickets SET updated_at` line, add:

```js
      if (status === 'done' && state.depth === 0) applyRecap(db, ticketId, result);
```

Next to `runsOnTicket` add:

```js
  activeRoots() { return [...this.active].filter(([, s]) => s.parentId == null).map(([id, s]) => ({ run_id: id, ticket_id: s.ticketId, agent_id: s.agentId })); }
```

- [ ] **Step 6: Prompt**

In `src/runner/prompt.js` add after `cwdLine`:

```js
// What the ticket says now. Shown in full on a first message; on a resume only when Chris changed it (the session knows its own recap).
const lastUpdate = (t) => {
  const parts = [];
  if (t.update_text) parts.push(`Last update (${t.update_source || 'claude'}${t.update_at ? `, ${String(t.update_at).slice(0, 16)}` : ''}):\n${t.update_text}`);
  if (t.next_steps) parts.push(`Next steps:\n${t.next_steps}`);
  return parts.length ? `${parts.join('\n')}\n` : '';
};
```

In `buildPrompt`, replace the resume return with:

```js
  if (resume) {
    const edited = ticket.update_source === 'you' ? lastUpdate(ticket) : '';
    return [edited, since, say || 'Carry on with the ticket.', reportsLine(reports), '', RECAP_INSTRUCTIONS].filter((l, i) => l !== '' || i === 4).join('\n');
  }
```

and replace the line `ticket.recap ? \`Last recap:\n${ticket.recap}\n\` : '',` with `lastUpdate(ticket),`.

- [ ] **Step 7: API**

In `src/api.js`:

```js
const TICKET_FIELDS = ['title', 'body', 'area', 'status', 'priority', 'repo', 'cwd', 'jira_key', 'tags', 'update_text', 'next_steps', 'due_date', 'agent_id', 'model_override', 'status_locked', 'worker_session_id', 'worker_session_name', 'slack_thread_ts', 'slack_link', 'budget_usd'];
```

Import `nowSql` from `./runner/recap.js`. In `validateTicket` add `for (const k of ['update_text', 'next_steps']) if (k in out) out[k] = String(out[k] ?? '').trim();`. In `PATCH /api/tickets/:id`, replace the `recap` event line with:

```js
    const edited = ['update_text', 'next_steps'].filter((k) => k in f && f[k] !== before[k]);
    if (edited.length) { f.update_source = 'you'; f.update_at = nowSql(); }
    else { delete f.update_text; delete f.next_steps; } // unchanged text must not touch source or time
    update(db, 'tickets', id, f);
    if (edited.length) addEvent(db, id, 'recap', `you: ${(f.update_text ?? before.update_text).slice(0, 500)}`);
```

(The existing `update(db, 'tickets', id, f)` call moves to this spot; keep the status and agent events as they are after it.)

- [ ] **Step 8: Run the suite**

Run: `rtk proxy node --no-warnings --test "test/*.test.js"`
Expected: all pass.

- [ ] **Step 9: Commit**

```bash
git add src/runner/runner.js src/runner/prompt.js src/api.js test/runner.test.js test/prompt.test.js test/api.test.js test/delegate.test.js
git commit -m "feat(runner): write run recaps into the ticket and carry them in the prompt" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 4: Home queries and `GET /api/home`

**Files:**
- Create: `src/home.js`
- Modify: `src/api.js`
- Test: `test/home.test.js`, `test/api.test.js`

- [ ] **Step 1: Failing tests**

Create `test/home.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run } from '../src/db.js';
import { homeTasks, homeCounts, homeMoved, homeRuns, localDate } from '../src/home.js';

const fresh = () => { const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db); return db; };
const noRunner = { activeRunId: () => null, activeRoots: () => [] };
const ins = (db, f) => { const k = Object.keys(f); return run(db, `INSERT INTO tickets (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, ...k.map((x) => f[x])).lastInsertRowid; };

test('today = overdue, due today, waiting, in progress, in that order; others excluded', () => {
  const db = fresh();
  const today = '2026-11-11';
  const a = ins(db, { title: 'in progress', status: 'in_progress' });
  const b = ins(db, { title: 'waiting', status: 'waiting_on_chris' });
  const c = ins(db, { title: 'due today backlog', status: 'backlog', due_date: today });
  const d = ins(db, { title: 'overdue backlog', status: 'backlog', due_date: '2026-11-01' });
  ins(db, { title: 'done but overdue', status: 'done', due_date: '2026-11-01' });
  ins(db, { title: 'backlog no date', status: 'backlog' });
  ins(db, { title: 'future', status: 'backlog', due_date: '2026-12-01' });
  ins(db, { title: 'epic', status: 'in_progress', tags: '["epic"]' });
  const tasks = homeTasks(db, noRunner, today);
  assert.deepEqual(tasks.map((t) => t.id), [d, c, b, a]);
  assert.deepEqual(tasks.map((t) => t.due_state), ['overdue', 'today', 'none', 'none']);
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
  const [t] = homeTasks(db, { activeRunId: (tid) => (tid === id ? 77 : null), activeRoots: () => [] }, '2026-11-11');
  assert.deepEqual([t.last_run_at, t.last_run_cost, t.running_run_id], ['2026-11-11 09:00:00', 0.41, 77]);
});

test('counts and what moved in the last 24 hours', () => {
  const db = fresh();
  ins(db, { title: 'b', status: 'backlog' });
  ins(db, { title: 'w', status: 'waiting_on_chris' });
  const d1 = ins(db, { title: 'done now', status: 'done' });
  ins(db, { title: 'done long ago', status: 'done', updated_at: '2026-01-01 00:00:00' });
  assert.deepEqual(homeCounts(db), { backlog: 1, in_progress: 0, waiting_on_chris: 1, done_7d: 1 });
  run(db, "INSERT INTO ticket_events (ticket_id, kind, detail) VALUES (?, 'status', 'in_progress -> done')", d1);
  run(db, "INSERT INTO ticket_events (ticket_id, kind, detail, created_at) VALUES (?, 'status', 'old', '2026-01-01 00:00:00')", d1);
  run(db, "INSERT INTO ticket_events (ticket_id, kind, detail) VALUES (?, 'note', 'notes do not count')", d1);
  for (let i = 0; i < 12; i++) run(db, "INSERT INTO ticket_events (ticket_id, kind, detail) VALUES (?, 'run', ?)", d1, `run ${i}`);
  const moved = homeMoved(db);
  assert.equal(moved.length, 10);
  assert.equal(moved[0].detail, 'run 11');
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
});

test('localDate is the local calendar day', () => {
  assert.equal(localDate(new Date(2026, 10, 3, 23, 59)), '2026-11-03');
});
```

Append to `test/api.test.js`:

```js
test('GET /api/home returns every section', async () => {
  const { api } = testApp();
  const t = await api('POST', '/api/tickets', {}, { title: 'now', status: 'in_progress' });
  const h = await api('GET', '/api/home', {}, {});
  assert.deepEqual(Object.keys(h).sort(), ['counts', 'moved', 'runs', 'slack', 'tasks']);
  assert.equal(h.tasks[0].id, t.id);
  assert.equal(h.counts.in_progress, 1);
  assert.equal(h.moved[0].kind, 'created');
  assert.deepEqual(h.runs, []);
  assert.deepEqual(h.slack, { configured: false, user: null, items: [], fetched_at: null, last_error: '' });
});
```

- [ ] **Step 2: Run to see them fail**

Run: `rtk proxy node --no-warnings --test test/home.test.js test/api.test.js`
Expected: FAIL (module missing / no route).

- [ ] **Step 3: Implement `src/home.js`**

```js
import { all, get, parseRow } from './db.js';

const pad = (n) => String(n).padStart(2, '0');
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isEpic = (tags) => (tags || []).some((t) => String(t).toLowerCase() === 'epic');
const RANK = { overdue: 0, today: 1, waiting_on_chris: 2, in_progress: 3 };

// Today's tasks: due today or overdue (any status but done), plus everything In progress or Waiting on Chris.
// Order: overdue, due today, waiting, in progress; then priority; then most recently updated. Epics stay on the board.
export function homeTasks(db, runner, today = localDate()) {
  const rows = all(db, `SELECT t.*, a.name AS agent_name, a.emoji AS agent_emoji,
      (SELECT r.ended_at FROM runs r WHERE r.ticket_id = t.id AND r.depth = 0 AND r.status <> 'running' ORDER BY r.id DESC LIMIT 1) AS last_run_at,
      (SELECT r.cost_usd FROM runs r WHERE r.ticket_id = t.id AND r.depth = 0 AND r.status <> 'running' ORDER BY r.id DESC LIMIT 1) AS last_run_cost
    FROM tickets t LEFT JOIN agents a ON a.id = t.agent_id
    WHERE t.status IN ('in_progress', 'waiting_on_chris') OR (t.due_date <> '' AND t.due_date <= ? AND t.status <> 'done')`, today).map(parseRow);
  const dueState = (t) => (t.due_date && t.due_date < today ? 'overdue' : t.due_date === today ? 'today' : 'none');
  const rank = (t) => { const d = dueState(t); return d === 'none' ? RANK[t.status] ?? 4 : RANK[d]; };
  return rows.filter((t) => !isEpic(t.tags)).map((t) => ({
    id: t.id, title: t.title, status: t.status, priority: t.priority, due_date: t.due_date, due_state: dueState(t),
    agent_name: t.agent_name || '', agent_emoji: t.agent_emoji || '',
    update_text: t.update_text, next_steps: t.next_steps, update_source: t.update_source, update_at: t.update_at, recap_structured: !!t.recap_structured,
    jira_key: t.jira_key, running_run_id: runner.activeRunId(t.id), last_run_at: t.last_run_at, last_run_cost: t.last_run_cost, updated_at: t.updated_at,
  })).sort((a, b) => rank(a) - rank(b) || a.priority - b.priority || (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
}

export function homeCounts(db) {
  const n = (sql) => get(db, sql).n;
  return {
    backlog: n("SELECT COUNT(*) n FROM tickets WHERE status = 'backlog'"),
    in_progress: n("SELECT COUNT(*) n FROM tickets WHERE status = 'in_progress'"),
    waiting_on_chris: n("SELECT COUNT(*) n FROM tickets WHERE status = 'waiting_on_chris'"),
    done_7d: n("SELECT COUNT(*) n FROM tickets WHERE status = 'done' AND updated_at >= datetime('now', '-7 days')"),
  };
}

// Status changes, run endings and new tickets in the last 24 hours, newest first.
export function homeMoved(db) {
  return all(db, `SELECT e.ticket_id, t.title, e.kind, e.detail, e.created_at FROM ticket_events e JOIN tickets t ON t.id = e.ticket_id
    WHERE e.kind IN ('status', 'run', 'created') AND e.created_at >= datetime('now', '-1 day') ORDER BY e.id DESC LIMIT 10`);
}

// Root runs in progress, from the runner (a row left 'running' by a crash is not live).
export function homeRuns(db, runner) {
  return runner.activeRoots().map((r) => {
    const row = get(db, 'SELECT r.started_at, t.title, a.name AS agent_name, a.emoji AS agent_emoji FROM runs r JOIN tickets t ON t.id = r.ticket_id LEFT JOIN agents a ON a.id = r.agent_id WHERE r.id = ?', r.run_id);
    if (!row) return null;
    return { run_id: r.run_id, ticket_id: r.ticket_id, title: row.title, agent_name: row.agent_name || '', agent_emoji: row.agent_emoji || '', started_at: row.started_at, elapsed_s: Math.max(0, Math.round((Date.now() - Date.parse(`${row.started_at.replace(' ', 'T')}Z`)) / 1000)) };
  }).filter(Boolean);
}
```

- [ ] **Step 4: Route**

In `src/api.js` import `{ homeTasks, homeCounts, homeMoved, homeRuns }` from `./home.js` and add (near `/api/board`):

```js
  const EMPTY_SLACK = { configured: false, user: null, items: [], fetched_at: null, last_error: '' };
  on('GET', '/api/home', () => ({ runs: homeRuns(db, runner), tasks: homeTasks(db, runner), slack: EMPTY_SLACK, counts: homeCounts(db), moved: homeMoved(db) }));
```

(Task 8 replaces `EMPTY_SLACK` with the inbox summary.)

- [ ] **Step 5: Run the tests**

Run: `rtk proxy node --no-warnings --test test/home.test.js test/api.test.js`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add src/home.js src/api.js test/home.test.js test/api.test.js
git commit -m "feat(api): /api/home with today's tasks, counts, moved and live runs" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 5: Keychain secrets

**Files:**
- Create: `src/slack/secrets.js`
- Test: `test/secrets.test.js`

- [ ] **Step 1: Failing tests**

Create `test/secrets.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSecrets } from '../src/slack/secrets.js';

// A fake `security` CLI: records every call, answers from a tiny store, fails with code 44 when an item is missing.
function fakeExec() {
  const store = new Map();
  const calls = [];
  const exec = (cmd, args, _opts, cb) => {
    const stdin = { data: '', end(s) { this.data = s; const lines = String(s).split('\n').filter(Boolean); for (const l of lines) { const m = /^add-generic-password -U -s "([^"]+)" -a "([^"]+)" -w "((?:[^"\\]|\\.)*)"$/.exec(l); if (m) store.set(`${m[1]}/${m[2]}`, m[3].replace(/\\(.)/g, '$1')); } } };
    calls.push({ cmd, args });
    queueMicrotask(() => {
      if (args[0] === 'find-generic-password') { const v = store.get(`${args[2]}/${args[4]}`); return v == null ? cb(Object.assign(new Error('not found'), { code: 44 }), '', 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.') : cb(null, `${v}\n`, ''); }
      if (args[0] === 'delete-generic-password') { const k = `${args[2]}/${args[4]}`; if (!store.has(k)) return cb(Object.assign(new Error('not found'), { code: 44 }), '', ''); store.delete(k); return cb(null, '', ''); }
      cb(null, '', '');
    });
    return { stdin };
  };
  return { exec, calls, store };
}

test('set stores through security -i on stdin, get reads it back, del removes it', async () => {
  const { exec, calls, store } = fakeExec();
  const s = makeSecrets({ exec, platform: 'darwin' });
  assert.equal(s.available, true);
  assert.equal(await s.get('slack_token'), '');
  await s.set('slack_token', 'xoxp-1 "quoted"');
  assert.equal(store.get('Claude Board/slack_token'), 'xoxp-1 "quoted"');
  assert.ok(calls.every((c) => c.cmd === 'security' && !c.args.join(' ').includes('xoxp')), 'the token never goes on the command line');
  assert.equal(await s.get('slack_token'), 'xoxp-1 "quoted"');
  await s.del('slack_token');
  assert.equal(await s.get('slack_token'), '');
  await s.del('slack_token'); // deleting a missing item is not an error
});

test('set fails loudly when the keychain did not keep the value', async () => {
  const exec = (cmd, args, _o, cb) => { queueMicrotask(() => cb(args[0] === 'find-generic-password' ? Object.assign(new Error('nf'), { code: 44 }) : null, '', '')); return { stdin: { end() {} } }; };
  await assert.rejects(makeSecrets({ exec, platform: 'darwin' }).set('slack_token', 'x'), /did not store/);
});

test('other errors from security surface with their message', async () => {
  const exec = (cmd, args, _o, cb) => { queueMicrotask(() => cb(Object.assign(new Error('boom'), { code: 1 }), '', 'security: keychain locked')); return { stdin: { end() {} } }; };
  await assert.rejects(makeSecrets({ exec, platform: 'darwin' }).get('slack_token'), /keychain locked/);
});

test('off macOS nothing is available', async () => {
  const s = makeSecrets({ exec: () => { throw new Error('must not be called'); }, platform: 'linux' });
  assert.equal(s.available, false);
  assert.equal(await s.get('slack_token'), '');
  await assert.rejects(s.set('slack_token', 'x'), /Keychain not available/);
  await s.del('slack_token');
});
```

- [ ] **Step 2: Run to see it fail**

Run: `rtk proxy node --no-warnings --test test/secrets.test.js`
Expected: FAIL, module missing.

- [ ] **Step 3: Implement `src/slack/secrets.js`**

```js
import { execFile } from 'node:child_process';

const SERVICE = 'Claude Board';
const NOT_FOUND = 44; // errSecItemNotFound
const quote = (s) => `"${String(s).replace(/["\\]/g, '\\$&')}"`;

// macOS Keychain through the `security` CLI. Values go in over stdin (`security -i`), never as an argument, so they
// do not show in `ps`. exec and platform are injectable for tests.
export function makeSecrets({ exec = execFile, platform = process.platform } = {}) {
  const available = platform === 'darwin';
  const security = (args, input) => new Promise((resolve, reject) => {
    const child = exec('security', args, { timeout: 10000 }, (err, stdout, stderr) => {
      if (err) { const e = new Error(String(stderr || err.message).trim()); e.code = err.code; return reject(e); }
      resolve(String(stdout));
    });
    if (input != null) child.stdin.end(input);
  });
  return {
    available,
    async get(account) {
      if (!available) return '';
      try { return (await security(['find-generic-password', '-s', SERVICE, '-a', account, '-w'])).trim(); }
      catch (e) { if (e.code === NOT_FOUND) return ''; throw e; }
    },
    async set(account, value) {
      if (!available) throw new Error('Keychain not available on this platform');
      await security(['-i'], `add-generic-password -U -s ${quote(SERVICE)} -a ${quote(account)} -w ${quote(value)}\n`);
      // Interactive mode does not report failures through the exit code; read it back.
      if ((await this.get(account)) !== String(value)) throw new Error('the Keychain did not store the value');
    },
    async del(account) {
      if (!available) return;
      try { await security(['delete-generic-password', '-s', SERVICE, '-a', account]); }
      catch (e) { if (e.code !== NOT_FOUND) throw e; }
    },
  };
}
```

- [ ] **Step 4: Run the tests**

Run: `rtk proxy node --no-warnings --test test/secrets.test.js`
Expected: 4 pass.

- [ ] **Step 5: Commit**

```bash
git add src/slack/secrets.js test/secrets.test.js
git commit -m "feat(slack): Keychain-backed secrets through the security CLI" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 6: Slack client

**Files:**
- Create: `src/slack/client.js`
- Test: `test/slack-client.test.js`

- [ ] **Step 1: Failing tests**

Create `test/slack-client.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSlackClient, SlackError } from '../src/slack/client.js';

const reply = (body, { status = 200, headers = {} } = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body });

test('posts form-encoded params to slack.com with the bearer token and returns the body', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push([String(url), init]); return reply({ ok: true, user_id: 'U1' }); };
  const call = makeSlackClient({ token: 'xoxp-t', fetchImpl });
  const r = await call('auth.test', { foo: 'a b', skip: '' });
  assert.equal(r.user_id, 'U1');
  const [url, init] = seen[0];
  assert.equal(url, 'https://slack.com/api/auth.test');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.authorization, 'Bearer xoxp-t');
  assert.equal(init.body, 'foo=a+b');
});

test('slack-level errors, http errors, non-JSON and network failures become SlackError without the token', async () => {
  const bad = async () => reply({ ok: false, error: 'invalid_auth' });
  await assert.rejects(makeSlackClient({ token: 'xoxp-secret', fetchImpl: bad })('auth.test'), (e) => e instanceof SlackError && e.code === 'invalid_auth' && !e.message.includes('xoxp-secret'));
  await assert.rejects(makeSlackClient({ token: 'x', fetchImpl: async () => reply({}, { status: 500 }) })('auth.test'), (e) => e.status === 500);
  await assert.rejects(makeSlackClient({ token: 'x', fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new Error('nope'); } }) })('auth.test'), /non-JSON/);
  await assert.rejects(makeSlackClient({ token: 'x', fetchImpl: async () => { throw new Error('ECONNRESET'); } })('auth.test'), /unreachable: ECONNRESET/);
});

test('429 carries retryAfter', async () => {
  const call = makeSlackClient({ token: 'x', fetchImpl: async () => reply({}, { status: 429, headers: { 'retry-after': '7' } }) });
  await assert.rejects(call('search.messages'), (e) => e.status === 429 && e.retryAfter === 7);
});

test('refuses a token that is missing and a method name that could leave slack.com', async () => {
  assert.throws(() => makeSlackClient({ token: '' }), /token/);
  const call = makeSlackClient({ token: 'x', fetchImpl: async () => reply({ ok: true }) });
  await assert.rejects(call('../evil'), /bad slack method/);
  await assert.rejects(call('https://evil.example/x'), /bad slack method/);
});
```

- [ ] **Step 2: Run to see it fail**

Run: `rtk proxy node --no-warnings --test test/slack-client.test.js`
Expected: FAIL, module missing.

- [ ] **Step 3: Implement `src/slack/client.js`**

```js
export class SlackError extends Error {
  constructor(message, { status = 0, retryAfter = 0, code = '' } = {}) { super(message); this.status = status; this.retryAfter = retryAfter; this.code = code; }
}

const BASE = 'https://slack.com/api/';
const METHOD = /^[a-z]+(\.[a-zA-Z]+)+$/; // auth.test, search.messages, conversations.replies ...

// One function: call(method, params) -> parsed body (ok: true). Everything goes to https://slack.com/api/<method> as a
// form POST with the bearer token. Error messages never contain the token.
export function makeSlackClient({ token, fetchImpl = fetch }) {
  if (typeof token !== 'string' || !token) throw new Error('slack token required');
  return async function call(method, params = {}) {
    if (!METHOD.test(method)) throw new SlackError(`bad slack method ${method}`);
    const url = new URL(method, BASE);
    if (url.origin !== 'https://slack.com') throw new SlackError('refusing a host other than slack.com');
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v != null && v !== '') body.set(k, String(v));
    let res;
    try { res = await fetchImpl(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() }); }
    catch (e) { throw new SlackError(`slack unreachable: ${e.message}`); }
    if (res.status === 429) throw new SlackError('slack rate limit', { status: 429, retryAfter: Number(res.headers.get('retry-after')) || 30 });
    if (!res.ok) throw new SlackError(`slack http ${res.status}`, { status: res.status });
    let data;
    try { data = await res.json(); } catch { throw new SlackError('slack sent non-JSON'); }
    if (!data || data.ok !== true) throw new SlackError(`slack: ${data?.error || 'unknown error'}`, { code: data?.error || '' });
    return data;
  };
}
```

- [ ] **Step 4: Run the tests**

Run: `rtk proxy node --no-warnings --test test/slack-client.test.js`
Expected: 4 pass.

- [ ] **Step 5: Commit**

```bash
git add src/slack/client.js test/slack-client.test.js
git commit -m "feat(slack): slack.com-only API client" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 7: Slack inbox poll loop

**Files:**
- Create: `src/slack/inbox.js`
- Test: `test/slack-inbox.test.js`

Slack API shapes used (from the Web API docs):
- `auth.test` → `{ ok, user_id, user, team }`.
- `search.messages` with `query`, `sort: 'timestamp'`, `sort_dir: 'desc'`, `count` → `{ messages: { matches: [{ ts, text, user, username, channel: { id, name, is_im?, is_mpim? }, permalink, thread_ts? }] } }`. `thread_ts` is not always on a match; the permalink carries `?thread_ts=` when the message is in a thread.
- `conversations.history` with `channel`, `oldest`, `limit` → `{ messages: [{ ts, user, text }] }` (newest first; messages with `ts > oldest`; `inclusive` off by default).
- `conversations.replies` with `channel`, `ts` (the thread), `oldest`, `limit` → `{ messages: [...] }` (the parent is included when `ts` itself is inside the window; filter by `ts > candidate.ts`).
- `users.info` with `user` → `{ user: { id, name, real_name, profile: { display_name } } }`.

- [ ] **Step 1: Failing tests**

Create `test/slack-inbox.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, all, get, run } from '../src/db.js';
import { SlackInbox } from '../src/slack/inbox.js';

const ME = 'U_ME';
const fresh = () => { const db = new DatabaseSync(':memory:'); initDb(db); return db; };
const fakeSecrets = (token) => ({ available: true, store: new Map(token ? [['slack_token', token]] : []), async get(k) { return this.store.get(k) || ''; }, async set(k, v) { this.store.set(k, v); }, async del(k) { this.store.delete(k); } });
const match = (o) => ({ ts: '1700000000.000100', text: 'hi', user: 'U_X', username: 'natalie', channel: { id: 'D1', name: 'D1' }, permalink: 'https://acme.slack.com/archives/D1/p1700000000000100', ...o });

// Routes each Slack method to a canned body; records the calls. `responses` maps method -> body or function(params).
function fakeFetch(responses, log = []) {
  return async (url, init) => {
    const method = new URL(url).pathname.replace('/api/', '');
    const params = Object.fromEntries(new URLSearchParams(init.body));
    log.push({ method, params, auth: init.headers.authorization });
    const r = responses[method];
    if (r === undefined) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: `unstubbed ${method}` }) };
    const body = typeof r === 'function' ? r(params) : r;
    if (body && body.__status) return { ok: false, status: body.__status, headers: { get: (k) => body.__headers?.[k] ?? null }, json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, ...body }) };
  };
}
const base = () => ({
  'auth.test': { user_id: ME, user: 'chris' },
  'search.messages': (p) => ({ messages: { matches: p.query.startsWith('is:dm') ? [] : [] } }),
  'conversations.history': { messages: [] },
  'conversations.replies': { messages: [] },
  'users.info': (p) => ({ user: { id: p.user, name: 'someone', real_name: 'Some One', profile: { display_name: '' } } }),
});

test('a DM without a reply is listed; one answered later by me is not; my own messages are ignored', async () => {
  const db = fresh();
  const responses = base();
  responses['search.messages'] = (p) => ({ messages: { matches: p.query.startsWith('is:dm') ? [
    match({ ts: '1700000300.000000', channel: { id: 'D_ANSWERED' }, text: 'ping?' }),
    match({ ts: '1700000200.000000', channel: { id: 'D_OPEN' }, text: 'still waiting' }),
    match({ ts: '1700000100.000000', channel: { id: 'D_MINE' }, user: ME, username: 'chris', text: 'my own' }),
  ] : [] } });
  responses['conversations.history'] = (p) => ({ messages: p.channel === 'D_ANSWERED' ? [{ ts: '1700000400.000000', user: ME, text: 'pong' }] : [] });
  const log = [];
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-t'), fetchImpl: fakeFetch(responses, log), now: () => 1700000500000 });
  const s = await inbox.poll();
  assert.equal(s.configured, true);
  assert.deepEqual(s.user, { id: ME, name: 'chris' });
  assert.deepEqual(s.items.map((i) => [i.channel, i.kind, i.author_name, i.channel_name]), [['D_OPEN', 'dm', 'natalie', '']]);
  assert.equal(get(db, "SELECT replied_at FROM slack_inbox WHERE channel = 'D_ANSWERED'").replied_at !== null, true);
  assert.equal(get(db, "SELECT COUNT(*) n FROM slack_inbox WHERE channel = 'D_MINE'").n, 0);
  assert.ok(log.every((l) => l.auth === 'Bearer xoxp-t'));
  assert.ok(log.some((l) => l.method === 'search.messages' && /^is:dm after:\d{4}-\d\d-\d\d$/.test(l.params.query)));
  assert.ok(log.some((l) => l.method === 'search.messages' && l.params.query.startsWith(`<@${ME}> after:`)));
  assert.equal(log.filter((l) => l.method === 'conversations.history').length, 2); // not for my own message
});

test('a mention replied to in its thread is not listed; permalink thread_ts is used; names fall back to users.info', async () => {
  const db = fresh();
  const responses = base();
  responses['search.messages'] = (p) => ({ messages: { matches: p.query.startsWith('is:dm') ? [] : [
    match({ ts: '1700000200.000000', channel: { id: 'C1', name: 'exposure-squad' }, username: undefined, user: 'U_BEN', text: `<@${ME}> ready?`, permalink: 'https://acme.slack.com/archives/C1/p1700000200000000?thread_ts=1700000100.000000&cid=C1' }),
    match({ ts: '1700000050.000000', channel: { id: 'C2', name: 'general' }, user: 'U_DSP', username: 'dsp', text: `<@${ME}> thoughts?` }),
  ] } });
  responses['conversations.replies'] = (p) => ({ messages: p.channel === 'C1' && p.ts === '1700000100.000000' ? [{ ts: '1700000250.000000', user: ME, text: 'yes' }] : [] });
  const log = [];
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('t'), fetchImpl: fakeFetch(responses, log), now: () => 1700000500000 });
  const s = await inbox.poll();
  assert.deepEqual(s.items.map((i) => [i.channel, i.kind, i.author_name, i.channel_name, i.thread_ts]), [['C2', 'mention', 'Some One', 'general', '1700000050.000000']]);
  assert.equal(get(db, "SELECT thread_ts FROM slack_inbox WHERE channel = 'C1'").thread_ts, '1700000100.000000');
  assert.equal(log.filter((l) => l.method === 'users.info').length, 1);
  await inbox.poll(); // the name is cached and the answered row is not re-checked
  assert.equal(log.filter((l) => l.method === 'users.info').length, 1);
  assert.equal(log.filter((l) => l.method === 'conversations.replies').length, 3); // C1 and C2 on the first poll, only the still-open C2 on the second
});

test('dismiss hides a message; replied or dismissed rows older than the window are deleted', async () => {
  const db = fresh();
  const responses = base();
  responses['search.messages'] = (p) => ({ messages: { matches: p.query.startsWith('is:dm') ? [match({ ts: '1700000200.000000', channel: { id: 'D1' } })] : [] } });
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('t'), fetchImpl: fakeFetch(responses), now: () => 1700000500000 });
  await inbox.poll();
  assert.equal(inbox.dismiss('D1', '1700000200.000000'), true);
  assert.equal(inbox.dismiss('D1', 'nope'), false);
  assert.deepEqual(inbox.summary().items, []);
  run(db, "INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES ('OLD', '1.0', 'dm', '2000-01-01 00:00:00', '2000-01-01 00:00:00')");
  await inbox.poll();
  assert.equal(get(db, "SELECT COUNT(*) n FROM slack_inbox WHERE channel = 'OLD'").n, 0);
});

test('a 429 ends the poll, keeps the rows and reports; a bad token sets last_error; no token means not configured', async () => {
  const db = fresh();
  run(db, "INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES ('D9', '1700000400.000000', 'dm', '2023-11-14 22:20:00', '2023-11-14 22:20:00')");
  const r429 = base(); r429['search.messages'] = { __status: 429, __headers: { 'retry-after': '12' } };
  let s = await new SlackInbox({ db, secrets: fakeSecrets('t'), fetchImpl: fakeFetch(r429), now: () => 1700000500000 }).poll();
  assert.match(s.last_error, /rate limit.*12/);
  assert.equal(s.items.length, 1);
  const bad = base(); bad['auth.test'] = { ok: false, error: 'invalid_auth' };
  s = await new SlackInbox({ db, secrets: fakeSecrets('t'), fetchImpl: fakeFetch(bad) }).poll();
  assert.match(s.last_error, /invalid_auth/);
  s = await new SlackInbox({ db, secrets: fakeSecrets(''), fetchImpl: fakeFetch(base()) }).poll();
  assert.deepEqual([s.configured, s.user, s.last_error], [false, null, '']);
});

test('setToken checks the token first and stores only a good one; clearToken wipes the cache', async () => {
  const db = fresh();
  const secrets = fakeSecrets('');
  const good = base();
  const inbox = new SlackInbox({ db, secrets, fetchImpl: fakeFetch(good) });
  const bad = base(); bad['auth.test'] = { ok: false, error: 'invalid_auth' };
  inbox.fetchImpl = fakeFetch(bad);
  await assert.rejects(inbox.setToken('xoxp-bad'), /invalid_auth/);
  assert.equal(secrets.store.has('slack_token'), false);
  inbox.fetchImpl = fakeFetch(good);
  assert.deepEqual(await inbox.setToken('xoxp-good'), { ok: true, user: { id: ME, name: 'chris' } });
  assert.equal(secrets.store.get('slack_token'), 'xoxp-good');
  assert.equal(inbox.secretsInfo().slack_token.set, true);
  run(db, "INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES ('D1', '1.0', 'dm', '2026-01-01 00:00:00', '2026-01-01 00:00:00')");
  await inbox.clearToken();
  assert.equal(get(db, 'SELECT COUNT(*) n FROM slack_inbox').n, 0);
  assert.deepEqual(inbox.secretsInfo(), { slack_token: { set: false, user: null, checked_at: null } });
  await assert.rejects(inbox.setToken(''), /token/);
});

test('rejects a permalink that is not on slack.com', async () => {
  const db = fresh();
  const responses = base();
  responses['search.messages'] = (p) => ({ messages: { matches: p.query.startsWith('is:dm') ? [match({ permalink: 'https://evil.example/x' })] : [] } });
  const s = await new SlackInbox({ db, secrets: fakeSecrets('t'), fetchImpl: fakeFetch(responses), now: () => 1700000500000 }).poll();
  assert.equal(s.items[0].permalink, '');
});

test('start polls on a timer read from settings and stop clears it', async () => {
  const db = fresh();
  run(db, "INSERT INTO settings (key, value) VALUES ('slack_poll_min', '1')");
  const log = [];
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('t'), fetchImpl: fakeFetch(base(), log), minuteMs: 5 });
  inbox.start();
  await new Promise((r) => setTimeout(r, 30));
  inbox.stop();
  const n = log.filter((l) => l.method === 'auth.test').length;
  assert.ok(n >= 1, 'polled at least once');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(log.filter((l) => l.method === 'auth.test').length, n, 'no polls after stop');
});
```

- [ ] **Step 2: Run to see it fail**

Run: `rtk proxy node --no-warnings --test test/slack-inbox.test.js`
Expected: FAIL, module missing.

- [ ] **Step 3: Implement `src/slack/inbox.js`**

```js
import { all, get, run } from '../db.js';
import { getSetting } from '../settings.js';
import { makeSlackClient, SlackError } from './client.js';

const ACCOUNT = 'slack_token';
const sqlTime = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const tsToSql = (ts) => sqlTime(Number(String(ts).split('.')[0]) * 1000);
const dayBefore = (ms, days) => new Date(ms - days * 86400000).toISOString().slice(0, 10);
const later = (a, b) => Number(a) > Number(b);
const slackLink = (u) => { try { const h = new URL(u); return h.protocol === 'https:' && (h.hostname === 'slack.com' || h.hostname.endsWith('.slack.com')) ? h.href : ''; } catch { return ''; } };
const threadOf = (m) => { if (m.thread_ts) return String(m.thread_ts); try { return new URL(m.permalink).searchParams.get('thread_ts') || ''; } catch { return ''; } };

// Polls Slack for DMs and mentions Chris has not answered and keeps them in slack_inbox. One instance per server.
export class SlackInbox {
  constructor({ db, secrets, fetchImpl = fetch, now = () => Date.now(), minuteMs = 60000, log = (...a) => console.error(...a) }) {
    this.db = db; this.secrets = secrets; this.fetchImpl = fetchImpl; this.now = now; this.minuteMs = minuteMs; this.log = log;
    this.hasToken = false; this.user = null; this.checkedAt = null; this.fetchedAt = null; this.lastError = '';
    this.names = new Map(); this.timer = null; this.polling = null;
  }

  summary() {
    return { configured: this.hasToken, user: this.user, fetched_at: this.fetchedAt, last_error: this.lastError,
      items: all(this.db, 'SELECT * FROM slack_inbox WHERE replied_at IS NULL AND dismissed_at IS NULL ORDER BY ts DESC') };
  }
  secretsInfo() { return { slack_token: { set: this.hasToken, user: this.user, checked_at: this.checkedAt } }; }

  dismiss(channel, ts) { return run(this.db, 'UPDATE slack_inbox SET dismissed_at = ? WHERE channel = ? AND ts = ? AND dismissed_at IS NULL', sqlTime(this.now()), channel, ts).changes > 0; }

  async setToken(token) {
    const t = String(token ?? '').trim();
    if (!t) throw new SlackError('token is required');
    const me = await this.#whoami(makeSlackClient({ token: t, fetchImpl: this.fetchImpl }));
    await this.secrets.set(ACCOUNT, t);
    this.hasToken = true; this.user = me; this.checkedAt = sqlTime(this.now()); this.lastError = '';
    return { ok: true, user: me };
  }
  async clearToken() {
    await this.secrets.del(ACCOUNT);
    run(this.db, 'DELETE FROM slack_inbox');
    this.hasToken = false; this.user = null; this.checkedAt = null; this.fetchedAt = null; this.lastError = '';
  }

  // Polls now, then every slack_poll_min minutes (re-read each time). A poll in flight when stop() is called must not re-arm.
  start() {
    this.stop();
    this.started = true;
    const tick = async () => {
      try { await this.poll(); } catch (e) { this.log('slack poll failed', e); }
      if (!this.started) return;
      this.timer = setTimeout(tick, (Number(getSetting(this.db, 'slack_poll_min')) || 2) * this.minuteMs);
      this.timer.unref?.();
    };
    tick();
  }
  stop() { this.started = false; if (this.timer) clearTimeout(this.timer); this.timer = null; }

  // One pass. Never throws: errors land in last_error and the cached rows stay.
  poll() { if (!this.polling) this.polling = this.#poll().finally(() => { this.polling = null; }); return this.polling; }

  async #whoami(call) { const r = await call('auth.test'); const me = { id: r.user_id, name: r.user }; this.user = me; this.checkedAt = sqlTime(this.now()); return me; }

  async #name(call, m) {
    if (m.username) return m.username;
    if (!m.user) return '';
    if (!this.names.has(m.user)) {
      try { const r = await call('users.info', { user: m.user }); const u = r.user || {}; this.names.set(m.user, u.profile?.display_name || u.real_name || u.name || m.user); }
      catch { return m.user; }
    }
    return this.names.get(m.user);
  }

  async #poll() {
    const token = await this.secrets.get(ACCOUNT).catch((e) => { this.lastError = e.message; return ''; });
    this.hasToken = !!token;
    if (!token) { this.user = null; return this.summary(); }
    const call = makeSlackClient({ token, fetchImpl: this.fetchImpl });
    try {
      const me = this.user || await this.#whoami(call);
      const days = Number(getSetting(this.db, 'slack_mention_days')) || 7;
      const since = dayBefore(this.now(), days);
      const search = async (query) => (await call('search.messages', { query, sort: 'timestamp', sort_dir: 'desc', count: 100 })).messages?.matches || [];
      const dms = await search(`is:dm after:${since}`);
      const mentions = await search(`<@${me.id}> after:${since}`);
      const fetched = sqlTime(this.now());
      // DMs: only the newest message per conversation matters; if it is Chris's, there is nothing to answer.
      const newestDm = new Map();
      for (const m of dms) { const id = m.channel?.id; if (!id) continue; const cur = newestDm.get(id); if (!cur || later(m.ts, cur.ts)) newestDm.set(id, m); }
      const candidates = [...[...newestDm.values()].map((m) => ({ m, kind: 'dm' })), ...mentions.map((m) => ({ m, kind: 'mention' }))];
      for (const { m, kind } of candidates) {
        const channel = m.channel?.id; if (!channel || !m.ts || m.user === me.id) continue;
        const known = get(this.db, 'SELECT replied_at, dismissed_at FROM slack_inbox WHERE channel = ? AND ts = ?', channel, m.ts);
        let repliedAt = known?.replied_at ?? null;
        if (!known || (!known.replied_at && !known.dismissed_at)) {
          const thread = kind === 'mention' ? (threadOf(m) || m.ts) : '';
          const r = kind === 'dm'
            ? await call('conversations.history', { channel, oldest: m.ts, limit: 50 })
            : await call('conversations.replies', { channel, ts: thread, oldest: m.ts, limit: 50 });
          const mine = (r.messages || []).find((x) => x.user === me.id && later(x.ts, m.ts));
          if (mine) repliedAt = tsToSql(mine.ts);
        }
        run(this.db, `INSERT INTO slack_inbox (channel, ts, thread_ts, kind, author_id, author_name, channel_name, text, permalink, posted_at, fetched_at, replied_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(channel, ts) DO UPDATE SET text = excluded.text, permalink = excluded.permalink, author_name = excluded.author_name, fetched_at = excluded.fetched_at, replied_at = COALESCE(excluded.replied_at, slack_inbox.replied_at)`,
          channel, m.ts, kind === 'mention' ? (threadOf(m) || m.ts) : '', kind, m.user || '', await this.#name(call, m), kind === 'dm' ? '' : (m.channel?.name || ''), String(m.text || ''), slackLink(m.permalink), tsToSql(m.ts), fetched, repliedAt);
      }
      run(this.db, 'DELETE FROM slack_inbox WHERE posted_at < ?', `${since} 00:00:00`);
      this.fetchedAt = fetched; this.lastError = '';
    } catch (e) {
      this.lastError = e instanceof SlackError && e.status === 429 ? `slack rate limit, retrying after ${e.retryAfter}s` : e.message;
      if (e instanceof SlackError && e.code === 'invalid_auth') this.user = null;
    }
    return this.summary();
  }
}
```

- [ ] **Step 4: Run the tests**

Run: `rtk proxy node --no-warnings --test test/slack-inbox.test.js`
Expected: 7 pass. If the timer test is flaky on a loaded machine, raise its waits (30 → 60 ms) rather than loosening the assertions.

- [ ] **Step 5: Commit**

```bash
git add src/slack/inbox.js test/slack-inbox.test.js
git commit -m "feat(slack): inbox poll loop for unanswered DMs and mentions" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 8: Slack and secrets routes, server wiring

**Files:**
- Modify: `src/api.js`, `server.js`, `test/helpers.js`
- Test: `test/api.test.js`

- [ ] **Step 1: Failing tests**

In `test/helpers.js`, let `testApp` take an optional inbox: change the signature to `export function testApp({ inbox = null } = {})` and pass `inbox` into `makeApi({ db, cfg, runner, inbox })`. Append to `test/api.test.js`:

```js
import { SlackInbox } from '../src/slack/inbox.js';

const fakeSecrets = (token) => ({ available: true, store: new Map(token ? [['slack_token', token]] : []), async get(k) { return this.store.get(k) || ''; }, async set(k, v) { this.store.set(k, v); }, async del(k) { this.store.delete(k); } });
const slackOk = (body) => async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, ...body }) });

test('slack routes: refresh, dismiss, secrets never return the token', async () => {
  const { db, cfg, runner } = testApp();
  const secrets = fakeSecrets('');
  const inbox = new SlackInbox({ db, secrets, fetchImpl: slackOk({ user_id: 'U1', user: 'chris', messages: { matches: [] } }) });
  const api = makeApi({ db, cfg, runner, inbox });
  assert.deepEqual(await api('GET', '/api/secrets', {}, {}), { slack_token: { set: false, user: null, checked_at: null } });
  await assert.rejects(api('PUT', '/api/secrets/slack_token', {}, { token: '' }), /token/);
  const put = await api('PUT', '/api/secrets/slack_token', {}, { token: 'xoxp-1' });
  assert.deepEqual(put, { ok: true, user: { id: 'U1', name: 'chris' } });
  const info = await api('GET', '/api/secrets', {}, {});
  assert.equal(info.slack_token.set, true);
  assert.equal(JSON.stringify(info).includes('xoxp'), false);
  const home = await api('GET', '/api/home', {}, {});
  assert.equal(home.slack.configured, true);
  const r = await api('POST', '/api/slack/refresh', {}, {});
  assert.equal(r.configured, true);
  run(db, "INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES ('D1', '1.5', 'dm', '2026-11-11 00:00:00', '2026-11-11 00:00:00')");
  assert.deepEqual(await api('POST', '/api/slack/D1/1.5/dismiss', {}, {}), { ok: true });
  await assert.rejects(api('POST', '/api/slack/D1/9.9/dismiss', {}, {}), /not found/);
  await api('DELETE', '/api/secrets/slack_token', {}, {});
  assert.equal((await api('GET', '/api/secrets', {}, {})).slack_token.set, false);
});

test('slack routes answer 503 when the server has no inbox', async () => {
  const { api } = testApp();
  await assert.rejects(api('POST', '/api/slack/refresh', {}, {}), (e) => e.status === 503);
  await assert.rejects(api('GET', '/api/secrets', {}, {}), (e) => e.status === 503);
});
```

Add `import { makeApi } from '../src/api.js';` and `import { SlackInbox }` at the top of `test/api.test.js` if not present.

- [ ] **Step 2: Run to see them fail**

Run: `rtk proxy node --no-warnings --test test/api.test.js`
Expected: the two new tests fail on missing routes.

- [ ] **Step 3: Routes**

In `src/api.js`: change the signature to `export function makeApi({ db, cfg, runner, inbox = null })`, import `SlackError` from `./slack/client.js`, delete `EMPTY_SLACK` and make the home route use `slack: inbox ? inbox.summary() : { configured: false, user: null, items: [], fetched_at: null, last_error: '' }`. Add:

```js
  const needInbox = () => { if (!inbox) throw new HttpError(503, 'Slack inbox is not available on this server'); return inbox; };
  const slackErr = (e) => { if (e instanceof SlackError) throw new HttpError(400, e.message); throw e; };
  on('POST', '/api/slack/refresh', () => needInbox().poll());
  on('POST', '/api/slack/:channel/:ts/dismiss', ({ params }) => { if (!needInbox().dismiss(params.channel, params.ts)) throw new HttpError(404, 'message not found'); return { ok: true }; });
  on('GET', '/api/secrets', () => needInbox().secretsInfo());
  on('PUT', '/api/secrets/slack_token', ({ body }) => needInbox().setToken(body.token).catch(slackErr));
  on('DELETE', '/api/secrets/slack_token', async () => { await needInbox().clearToken(); return { ok: true }; });
```

`setToken` rejects a blank token with a `SlackError`, which becomes a 400 whose message contains "token". A Keychain failure (not a `SlackError`) stays a 500 with its message.

- [ ] **Step 4: Server**

In `server.js` import `makeSecrets` and `SlackInbox`:

```js
import { makeSecrets } from './src/slack/secrets.js';
import { SlackInbox } from './src/slack/inbox.js';
```

After the runner is built:

```js
const inbox = new SlackInbox({ db, secrets: makeSecrets() });
const api = makeApi({ db, cfg: config, runner, inbox });
inbox.start(); // polls at once, then every slack_poll_min minutes; does nothing until a token is set
```

and in `shutdown()` add `inbox.stop();` before `runner.stopAll()`.

- [ ] **Step 5: Run the whole node suite**

Run: `rtk proxy node --no-warnings --test "test/*.test.js"`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add src/api.js server.js test/helpers.js test/api.test.js
git commit -m "feat(api): slack refresh, dismiss and secrets routes; inbox loop in server" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 9: Home route, page shell, runs strip, counts, moved list

**Files:**
- Modify: `web/src/lib/router.js`, `web/src/App.jsx`, `web/src/components/CommandPalette.jsx`, `web/src/lib/format.js`
- Create: `web/src/pages/Home.jsx`, `web/src/pages/home/RunsStrip.jsx`, `web/src/pages/home/CountsRow.jsx`, `web/src/pages/home/MovedList.jsx`
- Test: `web/src/lib/router.test.js`, `web/src/lib/format.test.js`, `web/src/pages/Home.test.jsx`

- [ ] **Step 1: Failing tests**

Append to `web/src/lib/router.test.js`:

```js
test('an empty hash is the home page', () => {
  expect(parseHash('')).toEqual({ page: 'home', arg: '' });
  expect(parseHash('#home')).toEqual({ page: 'home', arg: '' });
});
```

Create `web/src/lib/format.test.js`:

```js
import { ago } from './format.js';

test('ago renders a UTC sqlite timestamp relative to now', () => {
  const now = Date.parse('2026-11-11T12:00:00Z');
  expect(ago('2026-11-11 11:59:30', now)).toBe('just now');
  expect(ago('2026-11-11 11:20:00', now)).toBe('40m ago');
  expect(ago('2026-11-11 09:00:00', now)).toBe('3h ago');
  expect(ago('2026-11-09 09:00:00', now)).toBe('2d ago');
  expect(ago('', now)).toBe('');
});
```

Create `web/src/pages/Home.test.jsx`:

```jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Home from './Home.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
export const HOME = {
  runs: [{ run_id: 5, ticket_id: 1, title: 'Incremental load', agent_name: 'Engineer', agent_emoji: '🛠', started_at: '2026-11-11 10:00:00', elapsed_s: 250 }],
  tasks: [
    { id: 1, title: 'Incremental load', status: 'in_progress', priority: 2, due_date: '', due_state: 'none', agent_name: 'Engineer', agent_emoji: '🛠', update_text: 'PR open.', next_steps: 'pre-release dbt ls', update_source: 'claude', update_at: '2026-11-11 10:00:00', recap_structured: true, jira_key: 'AC-88760', running_run_id: 5, last_run_at: '2026-11-11 09:00:00', last_run_cost: 0.41 },
    { id: 2, title: 'Buildings count', status: 'backlog', priority: 1, due_date: '2026-11-09', due_state: 'overdue', agent_name: '', agent_emoji: '', update_text: 'last paragraph', next_steps: '', update_source: 'claude', update_at: '2026-11-10 10:00:00', recap_structured: false, jira_key: 'AC-89751', running_run_id: null, last_run_at: null, last_run_cost: null },
  ],
  slack: { configured: true, user: { id: 'U1', name: 'chris' }, fetched_at: '2026-11-11 11:58:00', last_error: '', items: [
    { channel: 'D1', ts: '1700000200.000000', thread_ts: '', kind: 'dm', author_id: 'U2', author_name: 'natalie', channel_name: '', text: 'Can you confirm the wording?', permalink: 'https://acme.slack.com/archives/D1/p1', posted_at: '2026-11-11 11:20:00', fetched_at: '2026-11-11 11:58:00', replied_at: null, dismissed_at: null },
    { channel: 'C1', ts: '1700000100.000000', thread_ts: '1700000100.000000', kind: 'mention', author_id: 'U3', author_name: 'ben', channel_name: 'exposure-squad', text: '<@U1> ready for a second look?', permalink: 'https://acme.slack.com/archives/C1/p2', posted_at: '2026-11-11 09:00:00', fetched_at: '2026-11-11 11:58:00', replied_at: null, dismissed_at: null },
  ] },
  counts: { backlog: 14, in_progress: 5, waiting_on_chris: 3, done_7d: 7 },
  moved: [{ ticket_id: 9, title: 'Pipeline guards', kind: 'status', detail: 'in_progress -> done', created_at: '2026-11-11 08:00:00' }],
};

// Only Date is faked (ages and the overdue count depend on it); timers stay real so waitFor and the refetch work.
const NOW = Date.parse('2026-11-11T12:00:00Z');
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); window.location.hash = ''; });
function stub(home = HOME, calls = []) {
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); if (String(url) === '/api/home') return ok(home); return ok({ ok: true }); }));
  return calls;
}

test('renders the strip, counts, tasks, slack and moved sections', async () => {
  stub();
  render(<ToastProvider><Home /></ToastProvider>);
  expect(await screen.findByText('Buildings count')).toBeTruthy();
  expect(screen.getByText('4m')).toBeTruthy();                       // runs strip elapsed
  expect(screen.getByText('14')).toBeTruthy();                       // backlog count
  expect(screen.getByText('Done this week')).toBeTruthy();
  expect(screen.getByText(/Overdue 2d/)).toBeTruthy();
  expect(screen.getByText('recap not structured')).toBeTruthy();
  expect(screen.getByText('Can you confirm the wording?')).toBeTruthy();
  expect(screen.getByText(/#exposure-squad/)).toBeTruthy();
  expect(screen.getByText(/Pipeline guards/)).toBeTruthy();
});

test('empty states', async () => {
  stub({ ...HOME, runs: [], tasks: [], slack: { configured: false, user: null, items: [], fetched_at: null, last_error: '' }, moved: [] });
  render(<ToastProvider><Home /></ToastProvider>);
  expect(await screen.findByText('No runs in progress')).toBeTruthy();
  expect(screen.getByText('Nothing due or active')).toBeTruthy();
  expect(screen.getByText(/Set a Slack token in Settings/)).toBeTruthy();
  expect(screen.getByText('Nothing moved in the last 24 hours')).toBeTruthy();
});

test('Done on a Slack item posts dismiss and refetches', async () => {
  const calls = stub();
  render(<ToastProvider><Home /></ToastProvider>);
  fireEvent.click((await screen.findAllByText('Done'))[0]);
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/slack/D1/1700000200.000000/dismiss' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(calls.filter(([u]) => u === '/api/home').length).toBe(2));
});

test('a count tile links to the board and a task opens its drawer', async () => {
  stub();
  render(<ToastProvider><Home /></ToastProvider>);
  await screen.findByText('Buildings count');
  expect(screen.getByText('Backlog').closest('a').getAttribute('href')).toBe('#board');
  fireEvent.click(screen.getAllByText('Open')[1]);
  expect(window.location.hash).toBe('#board/2');
});
```

(The task and Slack assertions pass once Task 10 lands; this task gets the page, strip, counts and moved list green and leaves the rest red. Run only the first half of the assertions until then, or mark the last two tests `test.skip` and un-skip them in Task 10.)

- [ ] **Step 2: Run to see them fail**

Run: `rtk proxy npm run web:test -- src/lib src/pages/Home.test.jsx`
Expected: FAIL, missing modules.

- [ ] **Step 3: Router, nav, palette, `ago`**

`web/src/lib/router.js`: change `return { page: page || 'board', arg: rest.join('/') };` to `return { page: page || 'home', arg: rest.join('/') };` and the comment to list `#home` first.

`web/src/App.jsx`: import `Home from './pages/Home.jsx'`, add `home: Home` first in `PAGES`, `['home', 'Home']` first in `NAV`, and change the fallback `PAGES[route.page] || PAGES.board` to `|| PAGES.home`.

`web/src/components/CommandPalette.jsx`: add `{ id: 'home', label: 'Go to Home', hint: 'action', run: () => navigate('#home') },` before the board entry.

`web/src/lib/format.js`:

```js
export function fmtTs(s) { return s ? String(s).replace('T', ' ').slice(0, 16) : ''; }

// "40m ago" from a sqlite UTC timestamp ('YYYY-MM-DD HH:MM:SS'); now is injectable for tests.
export function ago(s, now = Date.now()) {
  if (!s) return '';
  const t = Date.parse(`${String(s).replace(' ', 'T')}Z`);
  if (Number.isNaN(t)) return '';
  const m = Math.round((now - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export const elapsed = (s) => (s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);
```

- [ ] **Step 4: Page and sections**

`web/src/pages/Home.jsx`:

```jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { navigate } from '../lib/router.js';
import { useToast } from '../lib/toast.jsx';
import RunsStrip from './home/RunsStrip.jsx';
import CountsRow from './home/CountsRow.jsx';
import TaskCard from './home/TaskCard.jsx';
import SlackList from './home/SlackList.jsx';
import MovedList from './home/MovedList.jsx';

const REFRESH_MS = 30000;

export default function Home() {
  const toast = useToast();
  const [home, setHome] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setHome(await api('GET', '/api/home')); setError(''); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, REFRESH_MS);
    const onShow = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow); };
  }, [load]);

  const act = async (fn, msg) => { try { await fn(); if (msg) toast(msg); } catch (e) { toast(e.message); } finally { load(); } };
  const runTicket = (id) => act(() => api('POST', `/api/tickets/${id}/runs`, {}), `Run started on #${id}`);
  const stopRun = (runId) => act(() => api('POST', `/api/runs/${runId}/stop`), 'Stopping');
  const dismiss = (channel, ts) => act(() => api('POST', `/api/slack/${encodeURIComponent(channel)}/${encodeURIComponent(ts)}/dismiss`));
  const refreshSlack = () => act(() => api('POST', '/api/slack/refresh'));
  const open = (id) => navigate(`#board/${id}`);

  if (error && !home) return <p className="text-p1">{error}</p>;
  if (!home) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="flex flex-col gap-4">
      <RunsStrip runs={home.runs} onOpen={(id) => navigate(`#board/${id}/thread`)} onStop={stopRun} />
      <CountsRow counts={home.counts} />
      {error && <p className="text-xs text-p1">{error}</p>}
      <div className="grid grid-cols-[1.7fr_1fr] gap-4">
        <section>
          <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Today · {home.tasks.length}</h2>
          {home.tasks.length === 0 && <p className="text-sm text-muted">Nothing due or active</p>}
          <div className="flex flex-col gap-2">{home.tasks.map((t) => <TaskCard key={t.id} task={t} onOpen={open} onRun={runTicket} onStop={stopRun} />)}</div>
        </section>
        <div className="flex flex-col gap-4">
          <SlackList slack={home.slack} onDismiss={dismiss} onRefresh={refreshSlack} />
          <MovedList moved={home.moved} onOpen={open} />
        </div>
      </div>
    </div>
  );
}
```

`web/src/pages/home/RunsStrip.jsx`:

```jsx
import { elapsed } from '../../lib/format.js';

export default function RunsStrip({ runs, onOpen, onStop }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel px-3 py-2 text-sm">
      {runs.length === 0 && <span className="text-muted">No runs in progress</span>}
      {runs.map((r) => (
        <span key={r.run_id} className="inline-flex items-center gap-2 rounded-full border border-line px-2.5 py-0.5">
          <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
          <button type="button" className="hover:text-accent" onClick={() => onOpen(r.ticket_id)}>{`${r.agent_emoji || ''} ${r.agent_name || 'agent'}`.trim()} · {r.title}</button>
          <span className="text-xs text-muted">{elapsed(r.elapsed_s)}</span>
          <button type="button" aria-label={`Stop run ${r.run_id}`} className="text-xs text-muted hover:text-p1" onClick={() => onStop(r.run_id)}>Stop</button>
        </span>
      ))}
    </div>
  );
}
```

`web/src/pages/home/CountsRow.jsx`:

```jsx
const TILES = [['backlog', 'Backlog'], ['in_progress', 'In progress'], ['waiting_on_chris', 'Waiting on you'], ['done_7d', 'Done this week']];

export default function CountsRow({ counts }) {
  return (
    <div className="grid grid-cols-4 gap-3">
      {TILES.map(([k, label]) => (
        <a key={k} href="#board" className="rounded-xl border border-line bg-panel px-4 py-3 transition hover:border-accent">
          <div className="text-2xl font-semibold">{counts[k] ?? 0}</div>
          <div className="text-xs text-muted">{label}</div>
        </a>
      ))}
    </div>
  );
}
```

`web/src/pages/home/MovedList.jsx`:

```jsx
import { ago } from '../../lib/format.js';
import { STATUS_LABEL } from '../../lib/status.js';

const text = (m) => {
  if (m.kind === 'status') { const to = m.detail.split('->').pop().trim(); return `→ ${STATUS_LABEL[to] || to}`; }
  if (m.kind === 'created') return 'created';
  return m.detail; // run #N done ($0.41)
};

export default function MovedList({ moved, onOpen }) {
  return (
    <section>
      <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Moved in the last 24h</h2>
      {moved.length === 0 && <p className="text-sm text-muted">Nothing moved in the last 24 hours</p>}
      <ul className="divide-y divide-line text-sm">
        {moved.map((m, i) => (
          <li key={`${m.ticket_id}-${m.created_at}-${i}`} className="flex gap-2 py-1.5">
            <button type="button" className="truncate text-left hover:text-accent" onClick={() => onOpen(m.ticket_id)}>{m.title}</button>
            <span className="shrink-0 text-muted">{text(m)}</span>
            <span className="ml-auto shrink-0 text-xs text-muted">{ago(m.created_at)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
```

Until Task 10, create placeholder `TaskCard.jsx` and `SlackList.jsx` that render `null`, so the page builds.

- [ ] **Step 5: Run the tests**

Run: `rtk proxy npm run web:test`
Expected: router, format and the strip/counts/moved assertions pass; the Home tests that need the card and Slack list are skipped (un-skipped in Task 10).

- [ ] **Step 6: Commit**

```bash
git add web/src/lib/router.js web/src/lib/router.test.js web/src/lib/format.js web/src/lib/format.test.js web/src/App.jsx web/src/components/CommandPalette.jsx web/src/pages/Home.jsx web/src/pages/Home.test.jsx web/src/pages/home
git commit -m "feat(web): home page shell with runs strip, counts and moved list" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 10: Task card and Slack list

**Files:**
- Modify: `web/src/pages/home/TaskCard.jsx`, `web/src/pages/home/SlackList.jsx`
- Test: `web/src/pages/home/TaskCard.test.jsx`, `web/src/pages/home/SlackList.test.jsx`, un-skip in `web/src/pages/Home.test.jsx`

- [ ] **Step 1: Failing tests**

Create `web/src/pages/home/TaskCard.test.jsx`:

```jsx
import { render, screen, fireEvent } from '@testing-library/react';
import TaskCard from './TaskCard.jsx';

const base = { id: 2, title: 'Buildings count', status: 'backlog', priority: 1, due_date: '2026-11-09', due_state: 'overdue', agent_name: 'Engineer', agent_emoji: '🛠', update_text: 'Draft PR opened.', next_steps: 'Take it out of draft', update_source: 'you', update_at: '2026-11-11 10:00:00', recap_structured: true, jira_key: 'AC-89751', running_run_id: null, last_run_at: '2026-11-11 09:00:00', last_run_cost: 0.41 };
const NOW = Date.parse('2026-11-11T12:00:00Z');
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => vi.useRealTimers());

test('shows due flag, meta, next steps with source, collapsed update, chips and buttons', () => {
  const onRun = vi.fn(); const onOpen = vi.fn();
  render(<TaskCard task={base} onOpen={onOpen} onRun={onRun} onStop={() => {}} />);
  expect(screen.getByText('Overdue 2d')).toBeTruthy();
  expect(screen.getByText(/🛠 Engineer · Backlog · last run 3h ago · \$0\.41/)).toBeTruthy();
  expect(screen.getByText('Take it out of draft')).toBeTruthy();
  expect(screen.getByText('you · 2h ago')).toBeTruthy();
  expect(screen.getByText(/▸ Update from you, 2h ago: Draft PR opened\./)).toBeTruthy();
  expect(screen.getByText('AC-89751')).toBeTruthy();
  fireEvent.click(screen.getByText('▶ Run'));
  expect(onRun).toHaveBeenCalledWith(2);
  fireEvent.click(screen.getByText('Open'));
  expect(onOpen).toHaveBeenCalledWith(2);
});

test('the update line expands and collapses', () => {
  render(<TaskCard task={{ ...base, update_text: 'Long update text.' }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  fireEvent.click(screen.getByText(/▸ Update from/));
  expect(screen.getByText('Long update text.')).toBeTruthy();
  expect(screen.getByText(/▾ Update from you/)).toBeTruthy();
});

test('due today, no next steps, unstructured flag, running state with Stop', () => {
  const onStop = vi.fn();
  render(<TaskCard task={{ ...base, due_state: 'today', next_steps: '', recap_structured: false, running_run_id: 9, update_source: 'claude' }} onOpen={() => {}} onRun={() => {}} onStop={onStop} />);
  expect(screen.getByText('Due today')).toBeTruthy();
  expect(screen.getByText('No next steps yet')).toBeTruthy();
  expect(screen.getByText('recap not structured')).toBeTruthy();
  expect(screen.getByText('running')).toBeTruthy();
  expect(screen.queryByText('▶ Run')).toBeNull();
  fireEvent.click(screen.getByText('Stop'));
  expect(onStop).toHaveBeenCalledWith(9);
});

test('never ran, no update', () => {
  render(<TaskCard task={{ ...base, due_state: 'none', update_text: '', next_steps: '', update_source: '', update_at: '', last_run_at: null, last_run_cost: null, agent_name: '' }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect(screen.getByText(/no agent · Backlog · never ran/)).toBeTruthy();
  expect(screen.queryByText(/Update from/)).toBeNull();
  expect(screen.queryByText(/Overdue|Due today/)).toBeNull();
});
```

Create `web/src/pages/home/SlackList.test.jsx`:

```jsx
import { render, screen, fireEvent } from '@testing-library/react';
import SlackList from './SlackList.jsx';

const NOW = Date.parse('2026-11-11T12:00:00Z');
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => vi.useRealTimers());
const items = [
  { channel: 'D1', ts: '1.1', kind: 'dm', author_name: 'natalie', channel_name: '', text: 'Can you confirm?', permalink: 'https://acme.slack.com/archives/D1/p1', posted_at: '2026-11-11 11:20:00' },
  { channel: 'C1', ts: '2.2', kind: 'mention', author_name: 'ben', channel_name: 'exposure-squad', text: 'ready?', permalink: '', posted_at: '2026-11-11 09:00:00' },
];

test('lists messages with where and age, Open in Slack only when there is a permalink, Done dismisses', () => {
  const onDismiss = vi.fn();
  render(<SlackList slack={{ configured: true, user: { id: 'U1', name: 'chris' }, fetched_at: '2026-11-11 11:58:00', last_error: '', items }} onDismiss={onDismiss} onRefresh={() => {}} />);
  expect(screen.getByText('Slack · 2 to address')).toBeTruthy();
  expect(screen.getByText('natalie · DM · 40m ago')).toBeTruthy();
  expect(screen.getByText('ben · #exposure-squad · 3h ago')).toBeTruthy();
  const links = screen.getAllByText('Open in Slack');
  expect(links.length).toBe(1);
  expect(links[0].getAttribute('href')).toBe('https://acme.slack.com/archives/D1/p1');
  expect(links[0].getAttribute('target')).toBe('_blank');
  fireEvent.click(screen.getAllByText('Done')[1]);
  expect(onDismiss).toHaveBeenCalledWith('C1', '2.2');
  expect(screen.getByText('fetched 2m ago')).toBeTruthy();
});

test('not configured, error and empty states; Refresh calls back', () => {
  const onRefresh = vi.fn();
  const { rerender } = render(<SlackList slack={{ configured: false, user: null, fetched_at: null, last_error: '', items: [] }} onDismiss={() => {}} onRefresh={onRefresh} />);
  expect(screen.getByText(/Set a Slack token in Settings/)).toBeTruthy();
  rerender(<SlackList slack={{ configured: true, user: null, fetched_at: '2026-11-11 11:00:00', last_error: 'slack: invalid_auth', items: [] }} onDismiss={() => {}} onRefresh={onRefresh} />);
  expect(screen.getByText('slack: invalid_auth')).toBeTruthy();
  expect(screen.getByText('Nothing to address')).toBeTruthy();
  fireEvent.click(screen.getByText('Refresh'));
  expect(onRefresh).toHaveBeenCalled();
});
```

Un-skip the two remaining tests in `web/src/pages/Home.test.jsx`.

- [ ] **Step 2: Run to see them fail**

Run: `rtk proxy npm run web:test`
Expected: the new tests fail against the null placeholders.

- [ ] **Step 3: Implement `TaskCard.jsx`**

```jsx
import { useState } from 'react';
import { ago } from '../../lib/format.js';
import { STATUS_LABEL } from '../../lib/status.js';
import { Pill } from '../board/Card.jsx';

// Whole days since local midnight of the due date, at least 1 (floor, so mid-day never rounds up a day).
const daysOverdue = (due) => Math.max(1, Math.floor((Date.now() - Date.parse(`${due}T00:00:00`)) / 86400000));
const BTN = 'rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent';
const BTN_PRIMARY = 'rounded-md border border-accent bg-accent px-2 py-0.5 text-xs text-white hover:bg-accent/90';
const SOURCE = { claude: 'Claude', you: 'you' };

// Compact: leads with next steps; the update is one collapsed line. Editing lives in the ticket drawer (Open).
export default function TaskCard({ task: t, onOpen, onRun, onStop }) {
  const [showUpdate, setShowUpdate] = useState(false);
  const source = SOURCE[t.update_source] || '';
  const when = t.update_at ? ago(t.update_at) : '';
  const badge = source ? `${source} · ${when}` : '';
  const meta = [t.agent_name ? `${t.agent_emoji || ''} ${t.agent_name}`.trim() : 'no agent', STATUS_LABEL[t.status] || t.status, t.last_run_at ? `last run ${ago(t.last_run_at)}` : 'never ran', t.last_run_cost != null ? `$${Number(t.last_run_cost).toFixed(2)}` : ''].filter(Boolean).join(' · ');
  return (
    <div className="rounded-xl border border-line bg-panel px-4 py-3 shadow-sm">
      <div className="flex items-baseline gap-2">
        {t.due_state === 'overdue' && <span className="text-[11px] font-semibold uppercase text-p1">Overdue {daysOverdue(t.due_date)}d</span>}
        {t.due_state === 'today' && <span className="text-[11px] font-semibold uppercase text-warn">Due today</span>}
        <span className="font-medium">{t.title}</span>
        {t.running_run_id && <Pill tone="work"><span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />running</Pill>}
      </div>
      <div className="mt-0.5 text-[11px] text-muted">{meta}</div>
      <div className="mt-2 flex items-center justify-between text-[10px] uppercase tracking-wide text-muted">
        <span>Next steps</span>
        {badge && <span className={`rounded-full border px-1.5 normal-case ${t.update_source === 'you' ? 'border-done text-done' : 'border-accent text-accent'}`}>{badge}</span>}
      </div>
      <div className="whitespace-pre-wrap text-sm">{t.next_steps || <span className="italic text-muted">No next steps yet</span>}</div>
      {t.update_text && (
        <button type="button" onClick={() => setShowUpdate((s) => !s)} className="mt-1.5 block w-full text-left text-xs text-muted hover:text-ink">
          {showUpdate ? '▾' : '▸'} Update from {source || 'Claude'}, {when}{showUpdate ? '' : `: ${t.update_text.replace(/\s+/g, ' ').slice(0, 140)}${t.update_text.length > 140 ? '…' : ''}`}
        </button>
      )}
      {showUpdate && <div className="mt-1 whitespace-pre-wrap rounded-lg bg-bg px-2.5 py-1.5 text-sm">{t.update_text}</div>}
      {!t.recap_structured && <div className="mt-1 text-[11px] text-p1">recap not structured</div>}
      <div className="mt-2.5 flex items-center gap-1.5">
        {t.jira_key && <Pill tone="src">{t.jira_key}</Pill>}
        <span className="flex-1" />
        <button type="button" className={BTN} onClick={() => onOpen(t.id)}>Open</button>
        {t.running_run_id
          ? <button type="button" className={`${BTN} text-p1`} onClick={() => onStop(t.running_run_id)}>Stop</button>
          : <button type="button" className={BTN_PRIMARY} onClick={() => onRun(t.id)}>▶ Run</button>}
      </div>
    </div>
  );
}
```

- [ ] **Step 4: Implement `SlackList.jsx`**

```jsx
import { ago } from '../../lib/format.js';

// Slack mentions and DMs without a reply from Chris. Reply happens in Slack (Open in Slack); Done hides one here.
export default function SlackList({ slack, onDismiss, onRefresh }) {
  const items = slack.items || [];
  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Slack{slack.configured ? ` · ${items.length} to address` : ''}</h2>
        <span className="flex-1" />
        {slack.fetched_at && <span className="text-[11px] text-muted">fetched {ago(slack.fetched_at)}</span>}
        {slack.configured && <button type="button" className="rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent" onClick={onRefresh}>Refresh</button>}
      </div>
      {!slack.configured && <p className="text-sm text-muted">Set a Slack token in Settings to see DMs and mentions waiting for a reply.</p>}
      {slack.last_error && <p className="mb-2 text-xs text-p1">{slack.last_error}</p>}
      {slack.configured && items.length === 0 && <p className="text-sm text-muted">Nothing to address</p>}
      <ul className="flex flex-col gap-2">
        {items.map((m) => (
          <li key={`${m.channel}/${m.ts}`} className="border-l-2 border-line pl-3">
            <div className="text-xs font-medium">{m.author_name || m.author_id || 'someone'} · {m.channel_name ? `#${m.channel_name}` : 'DM'} · {ago(m.posted_at)}</div>
            <div className="line-clamp-3 whitespace-pre-wrap text-sm">{m.text}</div>
            <div className="mt-1 flex gap-3 text-xs">
              {m.permalink && <a className="text-accent hover:underline" href={m.permalink} target="_blank" rel="noreferrer">Open in Slack</a>}
              <button type="button" className="text-muted hover:text-ink" onClick={() => onDismiss(m.channel, m.ts)}>Done</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
```

- [ ] **Step 5: Run the web tests**

Run: `rtk proxy npm run web:test`
Expected: all pass, including every Home test.

- [ ] **Step 6: Commit**

```bash
git add web/src/pages/home web/src/pages/Home.test.jsx
git commit -m "feat(web): compact task cards and the Slack inbox list on the home page" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 11: Drawer Update section and Settings Slack section

**Files:**
- Modify: `web/src/pages/board/TicketDrawer.jsx`, `web/src/pages/Settings.jsx`
- Test: `web/src/pages/board/TicketDrawer.test.jsx`, `web/src/pages/Settings.test.jsx`

- [ ] **Step 1: Failing tests**

In `web/src/pages/board/TicketDrawer.test.jsx`, replace `recap: ''` in `TICKET` with `update_text: 'PR open.', next_steps: 'merge', update_source: 'claude', update_at: '2026-11-11 10:00:00'` and add:

```jsx
test('shows the Update section with source badges and PATCHes only changed fields', async () => {
  const calls = stub(); // the file's existing helper: stubs fetch, answers GET /api/tickets/7 with TICKET and echoes PATCHes, records [url, init]
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  expect((await screen.findByLabelText('Update')).value).toBe('PR open.');
  expect(screen.getByLabelText('Next steps').value).toBe('merge');
  expect(screen.getAllByText(/Claude ·/).length).toBe(2);
  expect(screen.queryByLabelText(/Recap/)).toBeNull();
  fireEvent.change(screen.getByLabelText('Next steps'), { target: { value: 'merge, then release' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7' && i.method === 'PATCH' && JSON.parse(i.body).next_steps === 'merge, then release' && !('update_text' in JSON.parse(i.body)))).toBe(true));
});
```

In `web/src/pages/Settings.test.jsx` add `slack_poll_min: '2', slack_mention_days: '7'` to `S` and append:

```jsx
test('Slack section: shows the token state, saves a token, clears it', async () => {
  const calls = [];
  let secret = { slack_token: { set: false, user: null, checked_at: null } };
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url) === '/api/secrets' && !init.method) return ok(secret);
    if (String(url) === '/api/secrets/slack_token' && init.method === 'PUT') { secret = { slack_token: { set: true, user: { id: 'U1', name: 'chris' }, checked_at: '2026-11-11 12:00:00' } }; return ok({ ok: true, user: secret.slack_token.user }); }
    if (String(url) === '/api/secrets/slack_token' && init.method === 'DELETE') { secret = { slack_token: { set: false, user: null, checked_at: null } }; return ok({ ok: true }); }
    if (init.method === 'PATCH') return ok({ ...S, ...JSON.parse(init.body) });
    return ok(S);
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  expect(await screen.findByText('Not set')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Slack user token'), { target: { value: 'xoxp-abc' } });
  fireEvent.click(screen.getByText('Save token'));
  expect(await screen.findByText(/signed in as @chris/)).toBeTruthy();
  expect(screen.getByLabelText('Slack user token').value).toBe('');
  expect(calls.some(([u, i]) => u === '/api/secrets/slack_token' && i.method === 'PUT' && JSON.parse(i.body).token === 'xoxp-abc')).toBe(true);
  fireEvent.click(screen.getByText('Clear'));
  expect(await screen.findByText('Not set')).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Poll every/), { target: { value: '5' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/settings' && i.method === 'PATCH' && JSON.parse(i.body).slack_poll_min === '5')).toBe(true));
});
```

- [ ] **Step 2: Run to see them fail**

Run: `rtk proxy npm run web:test`
Expected: the two new tests fail.

- [ ] **Step 3: Drawer**

In `web/src/pages/board/TicketDrawer.jsx`:
- `EMPTY`: replace `recap: ''` with `update_text: '', next_steps: '', update_source: '', update_at: ''`.
- `toForm`: replace `recap: t.recap` with `update_text: t.update_text || '', next_steps: t.next_steps || ''`.
- Import `ago` alongside `fmtTs`.
- Replace the Recap `<Field>` with:

```jsx
      <div className="mt-3 flex items-center justify-between">
        <span className="text-xs text-muted">Update</span>
        <SourceBadge t={t} />
      </div>
      <textarea id="f-update" aria-label="Update" className="input min-h-16" value={form.update_text} onChange={set('update_text')} placeholder="What happened, where it stands. Filled by the next run; edit to override." />
      <div className="mt-3 flex items-center justify-between">
        <span className="text-xs text-muted">Next steps</span>
        <SourceBadge t={t} />
      </div>
      <textarea id="f-next" aria-label="Next steps" className="input min-h-16" value={form.next_steps} onChange={set('next_steps')} placeholder="What should happen next. The Run button hands this to the agent." />
```

and add above the component:

```jsx
const SOURCE = { claude: 'Claude', you: 'you' };
function SourceBadge({ t }) {
  if (!t.update_source) return null;
  return <span className={`rounded-full border px-1.5 text-[10px] ${t.update_source === 'you' ? 'border-done text-done' : 'border-accent text-accent'}`}>{SOURCE[t.update_source]} · {ago(t.update_at)}</span>;
}
```

The existing `save` already sends only changed keys, so an untouched field is not PATCHed.

- [ ] **Step 4: Settings**

In `web/src/pages/Settings.jsx` add state and loaders:

```jsx
  const [secret, setSecret] = useState(null);     // { slack_token: { set, user, checked_at } }
  const [token, setToken] = useState('');
  const loadSecret = useCallback(() => api('GET', '/api/secrets').then(setSecret).catch((e) => setSecret({ slack_token: { set: false, user: null, checked_at: null, error: e.message } })), []);
  useEffect(() => { loadSecret(); }, [loadSecret]);
  const saveToken = async () => {
    if (busy || !token.trim()) return;
    setBusy(true);
    try { await api('PUT', '/api/secrets/slack_token', { token: token.trim() }); setToken(''); toast('Slack token saved'); await loadSecret(); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const clearToken = async () => {
    if (busy) return;
    setBusy(true);
    try { await api('DELETE', '/api/secrets/slack_token'); toast('Slack token removed'); await loadSecret(); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };
```

(import `useCallback`; import `ago` from `../lib/format.js`.) Before the Save button add:

```jsx
      <h3 className="mt-6 text-sm font-semibold">Slack</h3>
      <p className="mt-1 text-xs text-muted">A user token (xoxp-…) with search:read, im:history, channels:history, groups:history, mpim:history and users:read. It is stored in the macOS Keychain, never in the database, and only ever sent to slack.com.</p>
      <div className="mt-2 text-xs">
        {secret?.slack_token?.set
          ? <span>Set · signed in as @{secret.slack_token.user?.name || '?'} · checked {ago(secret.slack_token.checked_at)} <button type="button" className="ml-2 rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent" onClick={clearToken} disabled={busy}>Clear</button></span>
          : <span className="text-muted">{secret?.slack_token?.error ? secret.slack_token.error : 'Not set'}</span>}
      </div>
      <Field id="s-slack-token" label="Slack user token">
        <div className="flex gap-2">
          <input id="s-slack-token" type="password" autoComplete="off" className="input font-mono text-xs" value={token} onChange={(e) => setToken(e.target.value)} placeholder="xoxp-…" />
          <button type="button" className="btn shrink-0" onClick={saveToken} disabled={busy || !token.trim()}>Save token</button>
        </div>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field id="s-slack-poll" label="Poll every (minutes, 1–30)"><input id="s-slack-poll" type="number" min="1" max="30" step="1" className="input" value={form.slack_poll_min} onChange={set('slack_poll_min')} /></Field>
        <Field id="s-slack-days" label="Look back (days, 1–30)"><input id="s-slack-days" type="number" min="1" max="30" step="1" className="input" value={form.slack_mention_days} onChange={set('slack_mention_days')} /></Field>
      </div>
```

- [ ] **Step 5: Run the web tests**

Run: `rtk proxy npm run web:test`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add web/src/pages/board/TicketDrawer.jsx web/src/pages/board/TicketDrawer.test.jsx web/src/pages/Settings.jsx web/src/pages/Settings.test.jsx
git commit -m "feat(web): drawer update section and Slack settings" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 12: README, spec and plan updates

Became docs-only: README, the slice spec and this plan. The build and full-suite run happened in the review passes of the tasks above.

### Task 13: Jira links

Done in `1b47a0d` (Jira key chips link to the issue; `jira_base_url` setting, `JiraLink`, `web/src/lib/jira.js`) and `d56aecc` (`Pill` in its own module; drawer Jira link test).

### Task 14: Tidy

A tidy pass over the slice's code after the reviews, in `0dbcfba` (tidy from slice 5 reviews).

---

## Manual check before merge (controller, not a subagent)

1. Start the 3211 dev server (`claude-board-3211` in `~/Developer/.claude/launch.json`) and open `#home`: strip, counts, tasks and moved list render from the dev DB.
2. Settings → Slack: paste Chris's user token (he does this himself), confirm "signed in as @…", open Home: real DMs and mentions appear; reply to one in Slack, press Refresh, it disappears; press Done on another, it disappears; Open in Slack opens the message.
3. Run a ticket with the real binary; when it ends the card's next steps and update change and the badge says Claude; edit next steps in the drawer, badge says you; run again and confirm the prompt (runs.prompt) contains "Last update (you, …)".
4. Relaunch the Electron app on main after merge: `board.db.pre-v5.bak` appears beside the live DB; the Slack permalink opens in Slack from the app window.

## Deferred

- Next scheduled run in the strip (slice 9).
- Replying to Slack from the app, and the auto-reply drafts (slice 11).
- Group DMs are covered only through mentions (`is:dm` returns 1:1 DMs).
- A Chris reply posted as a plain channel message rather than in the mention's thread does not clear the mention; Done covers it.
- `conversations.replies` has no paging, so a reply that comes after 50 others is missed.
- Slack mention tokens like `<@U1>` are shown raw in the list.
- A Keychain read failure shows as "not configured".
- `GET /api/secrets` reports `set: false` until the first poll resolves after a server start.
- `homeMoved` orders by event id, not by time.
- `due_date` format is not validated on PATCH.
- The next scheduled run slot in the strip waits for slice 9; Slack replies from the app wait for slice 11.

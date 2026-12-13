# Slice 6: Jira Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The board stays in step with Chris's assigned Jira tickets on its own: new keys arrive in a "From Jira" lane, placed tickets follow Jira's status unless Chris pinned them, closed ones move to Done, and every Jira-sourced card and drawer shows the Jira status and latest comment.

**Architecture:** A new `src/jira/` module mirrors `src/slack/`: a client (Basic auth, site-only, redacting), an ADF-to-text walker, a pure mapping of a Jira issue to ticket fields, pure DB functions that upsert issues and settle missing keys, and a `JiraSync` loop class with the Keychain token, a poll timer and a summary. The API gains `/api/jira/*` and `/api/secrets/jira_token`, the board payload gains the lane, the web gains the lane, chips, a drawer section, a Settings section and a Home tile. Schema v6 adds ten `jira_*` columns to `tickets`.

**Tech Stack:** Node 26 (`node:sqlite`, `node:test`, global `fetch`), React 19 + Vite 8 + Tailwind 4, Vitest 5. No new npm dependencies. Jira Cloud REST API v3.

**Branch:** `slice6-jira` from `main`. Commit after every task with the trailer `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`.

**Decisions (brainstormed with Chris on 2026-11-11, plus planning calls):**

1. **A lane, not an Inbox page.** The spec's "Inbox + Promote" becomes a "From Jira" lane above the board columns. A new key lands there with its mapped status; dragging it into a column, or pressing Accept, places it. `tickets.jira_inbox` (0/1) is the flag. The 35 tickets Chris imported by hand already exist, so they never enter the lane.
2. **Status follows Jira unless locked.** The same rule the Slack watcher uses: a sync moves `source = 'jira'` tickets by the status mapping, except those with `status_locked = 1`. Placing a ticket from the lane does not lock it; a later hand move of a Jira ticket does (the existing watcher rule, extended to `source = 'jira'`). Priority follows Jira under the same lock.
3. **Closed → Done, reassigned → stays with a chip.** A Jira issue no longer returned by the query is looked up by key: statusCategory `done` moves the ticket to Done (unless locked, with a status event); assigned to someone else keeps the ticket where it is and sets `jira_assignee` to that person's name (card chip "not yours in Jira"); not found or no permission sets `jira_status = 'not found'`.
4. **Jira owns its own fields; Chris owns the rest.** On create: title = `KEY - summary` (the shape Chris used by hand), body = description as text, area work, tags = issue type + parent key + labels. On later syncs: title is never touched; body is filled only while empty; tags are merged (added, never removed); `jira_*` columns, status and priority (lock permitting) are refreshed.
5. **Matching.** `source = 'jira' AND source_ref = KEY` first. A ticket from another source whose `jira_key` equals KEY gets its `jira_*` columns refreshed but is never moved and never duplicated. A key that matches nothing is created with `source = 'jira'`.
6. **Jira API shape.** `GET /rest/api/3/myself` to confirm the token; `GET /rest/api/3/search/jql` (the current endpoint; `/search` is retired) with `jql`, `fields`, `maxResults=100` and `nextPageToken` paging; missing keys checked with `key in (…)` in chunks of 50; the latest comment with `GET /rest/api/3/issue/{key}/comment?orderBy=-created&maxResults=1`, only for issues whose `updated` changed since the last sync. Basic auth `email:token`. Every request goes to the origin of `jira_base_url` and nowhere else.
7. **Auth and settings.** `jira_base_url` (exists; blank turns the sync off as well as the links), new `jira_email`, new `jira_poll_min` (default 5, 1–60). The token lives in the Keychain under account `jira_token` via the existing `makeSecrets`. Read-only: no writes to Jira.
8. **Notification.** When a sync adds lane tickets, the server posts one macOS notification (title `New from Jira`, the count in the body, first summary as the example, `ticket_id` of the first) through the existing `notify` hook.
9. **Home.** Lane tickets are excluded from today's tasks; `counts.jira_inbox` adds a fifth tile "New from Jira".
10. **ADF.** Jira descriptions and comments come as Atlassian Document Format; a small walker turns them into plain text (paragraphs, headings, bullet and ordered lists, code blocks, mentions as `@Name`, links as their text, everything else as its text content). Not round-trippable; nothing writes back.

---

## File structure

| Path | Responsibility |
|---|---|
| `src/db.js` | schema v6: ten `jira_*` columns on `tickets` |
| `src/settings.js` | `jira_email`, `jira_poll_min` |
| `src/jira/adf.js` | `adfToText(doc)` |
| `src/jira/client.js` | `makeJiraClient({ baseUrl, email, token, fetchImpl })` → `get(path, query)`, `JiraError` |
| `src/jira/map.js` | `STATUS_MAP`, `statusOf`, `priorityOf`, `issueToTicket(issue)` |
| `src/jira/sync.js` | `applyIssues(db, issues, { now })`, `settleMissing(db, keys, lookups, { now })` (pure DB), `JiraSync` class |
| `src/api.js` | routes, `TICKET_FIELDS` + PATCH rules, board payload, home counts hook |
| `src/home.js` | exclude lane tickets from tasks, `counts.jira_inbox` |
| `server.js` | build `JiraSync`, start, stop |
| `web/src/pages/board/JiraLane.jsx` | the lane with Accept / Accept all |
| `web/src/pages/Board.jsx`, `board/Card.jsx`, `board/TicketDrawer.jsx` | lane wiring, chips, drawer Jira section |
| `web/src/pages/Settings.jsx`, `web/src/pages/home/CountsRow.jsx` | Jira section, fifth tile |
| `README.md`, spec, this plan | docs |

Timestamps: every `jira_*` time column stores Jira's ISO string as sqlite UTC `YYYY-MM-DD HH:MM:SS` via `sqlNow(Date.parse(iso))` from `src/db.js`.

Jira issue shape relied on (fields requested: `summary,description,status,priority,issuetype,parent,labels,assignee,updated`):

```json
{ "key": "AC-1", "fields": { "summary": "…", "description": { "type": "doc", "content": [] },
  "status": { "name": "In Review", "statusCategory": { "key": "indeterminate" } },
  "priority": { "name": "High" }, "issuetype": { "name": "Story" }, "parent": { "key": "AC-0" },
  "labels": ["x"], "assignee": { "accountId": "a1", "displayName": "Chris Redgrave" }, "updated": "2026-11-11T10:00:00.000+0000" } }
```

---

### Task 1: Schema v6 and settings keys

**Files:**
- Modify: `src/db.js`, `src/settings.js`, `src/api.js` (settings validation)
- Test: `test/db.test.js`, `test/settings.test.js`, `test/api.test.js`

- [ ] **Step 1: Failing tests**

Append to `test/db.test.js`:

```js
test('schema v6: tickets carry the jira sync columns', () => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`CREATE TABLE tickets (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT NOT NULL DEFAULT '');
    INSERT INTO tickets (title) VALUES ('t'); PRAGMA user_version = 5;`);
  initDb(db);
  for (const c of ['jira_inbox', 'jira_status', 'jira_status_category', 'jira_assignee', 'jira_type', 'jira_updated', 'jira_comment', 'jira_comment_by', 'jira_comment_at', 'jira_synced_at']) assert.ok(columns(db, 'tickets').includes(c), c);
  assert.deepEqual({ ...get(db, 'SELECT jira_inbox, jira_status FROM tickets WHERE id = 1') }, { jira_inbox: 0, jira_status: '' });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});
```

In `test/settings.test.js` (defaults test) add `assert.equal(getSetting(db, 'jira_email'), ''); assert.equal(getSetting(db, 'jira_poll_min'), '5');`. Append to `test/api.test.js`:

```js
test('jira settings are checked', async () => {
  const { api } = testApp();
  await assert.rejects(api('PATCH', '/api/settings', {}, { jira_poll_min: '0' }), /jira_poll_min must be 1 to 60/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { jira_email: 'not an email' }), /jira_email/);
  const s = await api('PATCH', '/api/settings', {}, { jira_email: ' Chris@Example.com ', jira_poll_min: '10' });
  assert.deepEqual([s.jira_email, s.jira_poll_min], ['chris@example.com', '10']);
  assert.equal((await api('PATCH', '/api/settings', {}, { jira_email: '' })).jira_email, '');
});
```

- [ ] **Step 2: Run to see them fail**

`rtk proxy node --no-warnings --test test/db.test.js test/settings.test.js test/api.test.js`

- [ ] **Step 3: Schema**

`src/db.js`: `SCHEMA_VERSION = 6`. In the `tickets` CREATE, after `recap_structured`:

```sql
  jira_inbox INTEGER NOT NULL DEFAULT 0,      -- slice 6: 1 = arrived from Jira, not yet placed in a column (the "From Jira" lane)
  jira_status TEXT NOT NULL DEFAULT '',       -- Jira status name as last synced; 'not found' when the key vanished
  jira_status_category TEXT NOT NULL DEFAULT '', -- new | indeterminate | done
  jira_assignee TEXT NOT NULL DEFAULT '',     -- '' = Chris (or never synced); otherwise the display name it moved to
  jira_type TEXT NOT NULL DEFAULT '',         -- issue type name
  jira_updated TEXT NOT NULL DEFAULT '',      -- Jira's updated time, sqlite UTC shape; drives the comment refresh
  jira_comment TEXT NOT NULL DEFAULT '',      -- latest comment as text
  jira_comment_by TEXT NOT NULL DEFAULT '',
  jira_comment_at TEXT NOT NULL DEFAULT '',
  jira_synced_at TEXT NOT NULL DEFAULT '',
```

In `migrate`, after the v5 block:

```js
    if (hasTable(db, 'tickets')) {
      const c = columns(db, 'tickets');
      const add = (name, ddl) => { if (!c.includes(name)) db.exec(`ALTER TABLE tickets ADD COLUMN ${name} ${ddl}`); };
      add('jira_inbox', 'INTEGER NOT NULL DEFAULT 0');
      for (const n of ['jira_status', 'jira_status_category', 'jira_assignee', 'jira_type', 'jira_updated', 'jira_comment', 'jira_comment_by', 'jira_comment_at', 'jira_synced_at']) add(n, "TEXT NOT NULL DEFAULT ''");
    }
```

`parseRow`: add `'jira_inbox'` to the boolean list.

- [ ] **Step 4: Settings**

`src/settings.js`:

```js
  jira_email: '',                   // Atlassian account email for Basic auth with the Keychain token
  jira_poll_min: '5',               // minutes between Jira syncs (1–60)
```

`src/api.js` settings PATCH, next to the slack checks:

```js
      if (k === 'jira_poll_min' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 60)) throw new HttpError(400, 'jira_poll_min must be 1 to 60');
      if (k === 'jira_email') { s = s.toLowerCase(); if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpError(400, 'jira_email must be an email address or blank'); }
```

- [ ] **Step 5: Run the tests, then commit**

`git commit -m "feat(db): schema v6 with jira sync columns; jira settings keys"`

---

### Task 2: ADF to text

**Files:**
- Create: `src/jira/adf.js`
- Test: `test/adf.test.js`

- [ ] **Step 1: Failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToText } from '../src/jira/adf.js';

const p = (...content) => ({ type: 'paragraph', content });
const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });

test('paragraphs, marks, mentions, links and hard breaks', () => {
  const doc = { type: 'doc', version: 1, content: [
    p(t('Hello '), t('bold', [{ type: 'strong' }]), t(' '), { type: 'mention', attrs: { id: 'a1', text: '@Natalie Atkins' } }, { type: 'hardBreak' }, t('see '), t('the PR', [{ type: 'link', attrs: { href: 'https://x' } }])),
    p(t('Second.')),
  ] };
  assert.equal(adfToText(doc), 'Hello bold @Natalie Atkins\nsee the PR\n\nSecond.');
});

test('headings, lists, code blocks, quotes, rules and tables', () => {
  const doc = { type: 'doc', content: [
    { type: 'heading', attrs: { level: 2 }, content: [t('Scope')] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('one'))] }, { type: 'listItem', content: [p(t('two')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('nested'))] }] }] }] },
    { type: 'orderedList', content: [{ type: 'listItem', content: [p(t('first'))] }, { type: 'listItem', content: [p(t('second'))] }] },
    { type: 'codeBlock', attrs: { language: 'sql' }, content: [t('select 1;\nselect 2;')] },
    { type: 'blockquote', content: [p(t('quoted'))] },
    { type: 'rule' },
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [p(t('a'))] }, { type: 'tableHeader', content: [p(t('b'))] }] }, { type: 'tableRow', content: [{ type: 'tableCell', content: [p(t('1'))] }, { type: 'tableCell', content: [p(t('2'))] }] }] },
  ] };
  assert.equal(adfToText(doc), '## Scope\n\n- one\n- two\n  - nested\n\n1. first\n2. second\n\n```sql\nselect 1;\nselect 2;\n```\n\n> quoted\n\n---\n\na | b\n1 | 2');
});

test('unknown nodes fall back to their text; non-docs become strings', () => {
  assert.equal(adfToText({ type: 'doc', content: [{ type: 'panel', attrs: { panelType: 'info' }, content: [p(t('inside'))] }, { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm' } }] }] }), 'inside');
  assert.equal(adfToText(null), '');
  assert.equal(adfToText('plain string'), 'plain string');
  assert.equal(adfToText({ type: 'doc', content: [] }), '');
});
```

- [ ] **Step 2: Run to see it fail**

- [ ] **Step 3: Implement `src/jira/adf.js`**

```js
// Atlassian Document Format -> plain text with light markdown. One way only; nothing here writes back to Jira.
const BLOCK = new Set(['paragraph', 'heading', 'bulletList', 'orderedList', 'codeBlock', 'blockquote', 'rule', 'table', 'panel', 'mediaSingle', 'mediaGroup', 'expand', 'nestedExpand']);

function inline(node) {
  if (!node) return '';
  switch (node.type) {
    case 'text': return node.text || '';
    case 'hardBreak': return '\n';
    case 'mention': return node.attrs?.text || '';
    case 'emoji': return node.attrs?.text || node.attrs?.shortName || '';
    case 'inlineCard': return node.attrs?.url || '';
    case 'date': return node.attrs?.timestamp ? new Date(Number(node.attrs.timestamp)).toISOString().slice(0, 10) : '';
    default: return (node.content || []).map(inline).join('');
  }
}

function block(node, depth = 0) {
  const kids = node.content || [];
  const pad = '  '.repeat(depth);
  switch (node.type) {
    case 'paragraph': return kids.map(inline).join('');
    case 'heading': return `${'#'.repeat(Math.min(6, Math.max(1, node.attrs?.level || 1)))} ${kids.map(inline).join('')}`;
    case 'codeBlock': return `\`\`\`${node.attrs?.language || ''}\n${kids.map(inline).join('')}\n\`\`\``;
    case 'blockquote': return blocks(kids, depth).split('\n').map((l) => `> ${l}`).join('\n');
    case 'rule': return '---';
    case 'bulletList':
    case 'orderedList':
      return kids.map((li, i) => {
        const marker = node.type === 'bulletList' ? '-' : `${i + 1}.`;
        const inner = (li.content || []).map((c) => (c.type === 'bulletList' || c.type === 'orderedList' ? block(c, depth + 1) : block(c, depth)));
        const [first = '', ...rest] = inner;
        return [`${pad}${marker} ${first}`, ...rest].filter((l) => l !== '').join('\n');
      }).join('\n');
    case 'table':
      return kids.map((row) => (row.content || []).map((cell) => blocks(cell.content || [], 0).replace(/\n+/g, ' ')).join(' | ')).join('\n');
    default: return blocks(kids, depth); // panel, expand, mediaSingle (no text), unknown blocks
  }
}

const blocks = (nodes, depth) => nodes.map((n) => (BLOCK.has(n.type) || n.content ? block(n, depth) : inline(n))).filter((s) => s !== '').join('\n\n');

export function adfToText(doc) {
  if (doc == null) return '';
  if (typeof doc === 'string') return doc;
  if (typeof doc !== 'object') return String(doc);
  return blocks(doc.content || [], 0).trim();
}
```

- [ ] **Step 4: Run; adjust only the implementation until the three tests pass as written. Commit**

`git commit -m "feat(jira): ADF to text"`

---

### Task 3: Jira client

**Files:**
- Create: `src/jira/client.js`
- Test: `test/jira-client.test.js`

- [ ] **Step 1: Failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeJiraClient, JiraError } from '../src/jira/client.js';

const reply = (body, { status = 200, headers = {} } = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) });
const TOKEN = 'ATATT3xFfGF0-example-token-value';

test('GETs under the site origin with Basic auth and query params', async () => {
  const seen = [];
  const get = makeJiraClient({ baseUrl: 'https://acme.atlassian.net/', email: 'c@x.com', token: TOKEN, fetchImpl: async (u, i) => { seen.push([String(u), i]); return reply({ accountId: 'a1' }); } });
  const r = await get('/rest/api/3/myself', { expand: 'groups', empty: '' });
  assert.equal(r.accountId, 'a1');
  const [url, init] = seen[0];
  assert.equal(url, 'https://acme.atlassian.net/rest/api/3/myself?expand=groups');
  assert.equal(init.method, 'GET');
  assert.equal(init.headers.authorization, `Basic ${Buffer.from(`c@x.com:${TOKEN}`).toString('base64')}`);
  assert.equal(init.headers.accept, 'application/json');
});

test('errors become JiraError without the token; 401/403 carry code auth; 429 carries retryAfter', async () => {
  const mk = (f) => makeJiraClient({ baseUrl: 'https://acme.atlassian.net', email: 'c@x.com', token: TOKEN, fetchImpl: f });
  await assert.rejects(mk(async () => reply({ errorMessages: ['Unauthorized'] }, { status: 401 }))('/rest/api/3/myself'), (e) => e instanceof JiraError && e.status === 401 && e.code === 'auth' && /Unauthorized/.test(e.message) && !e.message.includes(TOKEN));
  await assert.rejects(mk(async () => reply({}, { status: 429, headers: { 'retry-after': '9' } }))('/rest/api/3/myself'), (e) => e.status === 429 && e.retryAfter === 9);
  await assert.rejects(mk(async () => reply({ errorMessages: [`bad ${TOKEN}`] }, { status: 400 }))('/rest/api/3/myself'), (e) => e.status === 400 && e.message.includes('[redacted]'));
  await assert.rejects(mk(async () => { throw new Error(`ECONNRESET ${TOKEN}`); })('/rest/api/3/myself'), (e) => /unreachable/.test(e.message) && !e.message.includes(TOKEN));
  await assert.rejects(mk(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new Error('x'); } }))('/rest/api/3/myself'), /non-JSON/);
});

test('refuses to leave the site, bad inputs', async () => {
  const get = makeJiraClient({ baseUrl: 'https://acme.atlassian.net', email: 'c@x.com', token: TOKEN, fetchImpl: async () => reply({}) });
  await assert.rejects(get('https://evil.example/rest/api/3/myself'), /site/);
  await assert.rejects(get('//evil.example/x'), /site/);
  await assert.rejects(get('rest/api/3/myself'), /path/);
  assert.throws(() => makeJiraClient({ baseUrl: 'http://acme.atlassian.net', email: 'c@x.com', token: TOKEN }), /https/);
  assert.throws(() => makeJiraClient({ baseUrl: 'https://acme.atlassian.net', email: '', token: TOKEN }), /email/);
  assert.throws(() => makeJiraClient({ baseUrl: 'https://acme.atlassian.net', email: 'c@x.com', token: 'short' }), /token/);
  assert.throws(() => makeJiraClient({ baseUrl: 'https://acme.atlassian.net', email: 'c@x.com', token: 'has space in it value' }), /token/);
});
```

- [ ] **Step 2: Run to see it fail**

- [ ] **Step 3: Implement `src/jira/client.js`**

```js
export class JiraError extends Error {
  constructor(message, { status = 0, retryAfter = 0, code = '' } = {}) { super(message); this.status = status; this.retryAfter = retryAfter; this.code = code; }
}

// get(path, query) against one Jira Cloud site. Basic auth (email:token), GET only (Jira is read-only in this app),
// every request on the site's origin, token redacted from every error message.
export function makeJiraClient({ baseUrl, email, token, fetchImpl = fetch }) {
  let origin;
  try { const u = new URL(baseUrl); if (u.protocol !== 'https:') throw 0; origin = u.origin; } catch { throw new Error('jira site must be an https:// URL'); }
  if (typeof email !== 'string' || !email.includes('@')) throw new Error('jira email required');
  if (typeof token !== 'string' || token.length < 8 || !/^[\x21-\x7e]+$/.test(token)) throw new Error('jira token must be at least 8 printable characters without spaces');
  const auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
  const redact = (s) => String(s).split(token).join('[redacted]');
  return async function get(path, query = {}) {
    if (typeof path !== 'string' || !path.startsWith('/')) throw new JiraError('jira path must start with /');
    const url = new URL(path, origin); // '//evil.example/x' resolves to another origin and is refused below
    if (url.origin !== origin) throw new JiraError('refusing to leave the jira site');
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    let res;
    try { res = await fetchImpl(url, { method: 'GET', headers: { authorization: auth, accept: 'application/json' }, signal: AbortSignal.timeout(20000) }); }
    catch (e) { throw new JiraError(`jira unreachable: ${redact(e.cause?.code || e.message)}`); }
    if (res.status === 429) throw new JiraError('jira rate limit', { status: 429, retryAfter: Number(res.headers.get('retry-after')) || 60 });
    if (!res.ok) {
      let detail = '';
      try { const b = await res.json(); detail = [...(b.errorMessages || []), ...Object.values(b.errors || {})].join('; '); } catch { /* no body */ }
      throw new JiraError(`jira http ${res.status}${detail ? `: ${redact(detail)}` : ''}`, { status: res.status, code: res.status === 401 || res.status === 403 ? 'auth' : '' });
    }
    try { return await res.json(); } catch { throw new JiraError('jira sent non-JSON'); }
  };
}
```

- [ ] **Step 4: Run, commit**

`git commit -m "feat(jira): site-only Basic-auth client"`

---

### Task 4: Mapping an issue to ticket fields

**Files:**
- Create: `src/jira/map.js`
- Test: `test/jira-map.test.js`

- [ ] **Step 1: Failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusOf, priorityOf, issueToTicket, jiraTime } from '../src/jira/map.js';

const issue = (over = {}, f = {}) => ({ key: 'AC-10', ...over, fields: { summary: 'Fix the mart', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Rows double.' }] }] },
  status: { name: 'In Review', statusCategory: { key: 'indeterminate' } }, priority: { name: 'High' }, issuetype: { name: 'Story' }, parent: { key: 'AC-1' }, labels: ['exposure', 'gen2'],
  assignee: { accountId: 'me', displayName: 'Chris Redgrave' }, updated: '2026-11-11T10:00:00.000+0000', ...f } });

test('status mapping follows the hand-made rule, then the category', () => {
  assert.equal(statusOf('To Do', 'new'), 'backlog');
  assert.equal(statusOf('In Progress', 'indeterminate'), 'in_progress');
  assert.equal(statusOf('Up Next', 'indeterminate'), 'in_progress');
  assert.equal(statusOf('Discovery', 'indeterminate'), 'in_progress');
  assert.equal(statusOf('In Review', 'indeterminate'), 'waiting_on_chris');
  assert.equal(statusOf('Done', 'done'), 'done');
  assert.equal(statusOf('Blocked', 'indeterminate'), 'in_progress'); // unknown name: by category
  assert.equal(statusOf('Open', 'new'), 'backlog');
  assert.equal(statusOf('Weird', undefined), 'backlog');
});

test('priority mapping', () => {
  assert.deepEqual(['Highest', 'High', 'Medium', 'Low', 'Lowest', undefined, 'Odd'].map(priorityOf), [1, 1, 2, 3, 3, 2, 2]);
});

test('issueToTicket builds the shape Chris used by hand', () => {
  const t = issueToTicket(issue(), 'me');
  assert.equal(t.title, 'AC-10 - Fix the mart');
  assert.equal(t.body, 'Rows double.');
  assert.deepEqual([t.status, t.priority, t.source, t.source_ref, t.jira_key], ['waiting_on_chris', 1, 'jira', 'AC-10', 'AC-10']);
  assert.deepEqual(t.tags, ['Story', 'AC-1', 'exposure', 'gen2']);
  assert.deepEqual([t.jira_status, t.jira_status_category, t.jira_type, t.jira_assignee, t.jira_updated], ['In Review', 'indeterminate', 'Story', '', '2026-11-11 10:00:00']);
});

test('another assignee is recorded by name; missing bits default', () => {
  const t = issueToTicket(issue({}, { assignee: { accountId: 'other', displayName: 'Ben Smith' }, parent: undefined, labels: undefined, description: null, priority: undefined }), 'me');
  assert.deepEqual([t.jira_assignee, t.tags, t.body, t.priority], ['Ben Smith', ['Story'], '', 2]);
  assert.equal(issueToTicket(issue({}, { assignee: null }), 'me').jira_assignee, 'unassigned');
});

test('jiraTime converts ISO with offset to sqlite UTC', () => {
  assert.equal(jiraTime('2026-11-11T10:00:00.000+0100'), '2026-11-11 09:00:00');
  assert.equal(jiraTime(''), '');
  assert.equal(jiraTime('nope'), '');
});
```

- [ ] **Step 2: Run to see it fail**

- [ ] **Step 3: Implement `src/jira/map.js`**

```js
import { sqlNow } from '../db.js';
import { adfToText } from './adf.js';

// Jira status name -> board status (the mapping Chris used when he filled the board by hand on 2026-11-11).
export const STATUS_MAP = { 'to do': 'backlog', 'in progress': 'in_progress', 'up next': 'in_progress', discovery: 'in_progress', 'in review': 'waiting_on_chris', done: 'done' };
const CATEGORY_MAP = { new: 'backlog', indeterminate: 'in_progress', done: 'done' };
export const statusOf = (name, category) => STATUS_MAP[String(name || '').toLowerCase()] || CATEGORY_MAP[category] || 'backlog';
export const priorityOf = (name) => ({ highest: 1, high: 1, medium: 2, low: 3, lowest: 3 })[String(name || '').toLowerCase()] ?? 2;
export const jiraTime = (iso) => { const ms = Date.parse(iso || ''); return Number.isNaN(ms) ? '' : sqlNow(ms); };

// The ticket-shaped view of one issue. `meId` is the token owner's accountId: an assignee that is not me is recorded by name.
export function issueToTicket(issue, meId) {
  const f = issue.fields || {};
  const assignee = f.assignee;
  return {
    title: `${issue.key} - ${String(f.summary || '').trim()}`,
    body: adfToText(f.description),
    area: 'work',
    status: statusOf(f.status?.name, f.status?.statusCategory?.key),
    priority: priorityOf(f.priority?.name),
    source: 'jira',
    source_ref: issue.key,
    jira_key: issue.key,
    tags: [f.issuetype?.name, f.parent?.key, ...(f.labels || [])].filter(Boolean),
    jira_status: f.status?.name || '',
    jira_status_category: f.status?.statusCategory?.key || '',
    jira_type: f.issuetype?.name || '',
    jira_assignee: assignee ? (assignee.accountId === meId ? '' : assignee.displayName || assignee.accountId || 'someone') : 'unassigned',
    jira_updated: jiraTime(f.updated),
  };
}
```

- [ ] **Step 4: Run, commit**

`git commit -m "feat(jira): status, priority and issue mapping"`

---

### Task 5: Pure sync functions over the database

**Files:**
- Create: `src/jira/sync.js` (functions only; the class comes in Task 6)
- Test: `test/jira-sync.test.js`

- [ ] **Step 1: Failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, all, parseRow } from '../src/db.js';
import { applyIssues, settleMissing, setComment } from '../src/jira/sync.js';

const fresh = () => { const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db); return db; };
const NOW = '2026-11-11 12:00:00';
const issue = (key, over = {}) => ({ key, fields: { summary: `Summary ${key}`, description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `Body ${key}` }] }] },
  status: { name: 'To Do', statusCategory: { key: 'new' } }, priority: { name: 'Medium' }, issuetype: { name: 'Story' }, labels: [], assignee: { accountId: 'me', displayName: 'Chris' }, updated: '2026-11-11T10:00:00.000+0000', ...over } });
const events = (db, id) => all(db, 'SELECT kind, detail FROM ticket_events WHERE ticket_id = ? ORDER BY id', id).map((e) => `${e.kind}: ${e.detail}`);

test('a new key is created in the lane with the mapped status and a sync event', () => {
  const db = fresh();
  const r = applyIssues(db, [issue('AC-1', { status: { name: 'In Review', statusCategory: { key: 'indeterminate' } } })], { meId: 'me', now: NOW });
  assert.deepEqual([r.created, r.updated, r.moved, r.changedKeys], [1, 0, 0, ['AC-1']]);
  const t = parseRow(get(db, "SELECT * FROM tickets WHERE source = 'jira' AND source_ref = 'AC-1'"));
  assert.deepEqual([t.title, t.body, t.status, t.jira_inbox, t.jira_status, t.jira_synced_at, t.tags], ['AC-1 - Summary AC-1', 'Body AC-1', 'waiting_on_chris', true, 'In Review', NOW, ['Story']]);
  assert.deepEqual(events(db, t.id), ['sync: imported from Jira AC-1 (In Review)']);
});

test('an existing jira ticket is refreshed: status and priority follow Jira unless locked; title kept; body only when empty; tags merged', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET title = 'My title', body = '', tags = '[\"mine\"]', jira_inbox = 0 WHERE source_ref = 'AC-1'");
  const r = applyIssues(db, [issue('AC-1', { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, priority: { name: 'High' }, labels: ['l1'], updated: '2026-11-11T11:00:00.000+0000' })], { meId: 'me', now: NOW });
  assert.deepEqual([r.created, r.updated, r.moved, r.changedKeys], [0, 1, 1, ['AC-1']]);
  const t = parseRow(get(db, "SELECT * FROM tickets WHERE source_ref = 'AC-1'"));
  assert.deepEqual([t.title, t.body, t.status, t.priority, t.tags, t.jira_inbox], ['My title', 'Body AC-1', 'in_progress', 1, ['mine', 'Story', 'l1'], false]);
  assert.ok(events(db, t.id).includes('status: backlog -> in_progress (Jira: In Progress)'));
  // locked: nothing moves, but jira_* still refresh
  run(db, "UPDATE tickets SET status_locked = 1, status = 'waiting_on_chris', priority = 3 WHERE source_ref = 'AC-1'");
  const r2 = applyIssues(db, [issue('AC-1', { status: { name: 'Done', statusCategory: { key: 'done' } }, priority: { name: 'Highest' } })], { meId: 'me', now: NOW });
  const t2 = get(db, "SELECT status, priority, jira_status FROM tickets WHERE source_ref = 'AC-1'");
  assert.deepEqual([t2.status, t2.priority, t2.jira_status, r2.moved], ['waiting_on_chris', 3, 'Done', 0]);
});

test('unchanged issues are not rewritten and do not count as changed', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  const before = get(db, "SELECT updated_at, jira_synced_at FROM tickets WHERE source_ref = 'AC-1'");
  const r = applyIssues(db, [issue('AC-1')], { meId: 'me', now: '2026-11-11 12:05:00' });
  assert.deepEqual([r.created, r.updated, r.changedKeys], [0, 0, []]);
  assert.equal(get(db, "SELECT jira_synced_at FROM tickets WHERE source_ref = 'AC-1'").jira_synced_at, '2026-11-11 12:05:00'); // synced_at always moves
  assert.equal(get(db, "SELECT updated_at FROM tickets WHERE source_ref = 'AC-1'").updated_at, before.updated_at);
});

test('a ticket from another source with the same jira_key gets jira fields but is never moved or duplicated', () => {
  const db = fresh();
  run(db, "INSERT INTO tickets (title, status, jira_key, source) VALUES ('manual one', 'in_progress', 'AC-7', 'manual')");
  const r = applyIssues(db, [issue('AC-7', { status: { name: 'Done', statusCategory: { key: 'done' } } })], { meId: 'me', now: NOW });
  assert.deepEqual([r.created, r.updated, r.moved], [0, 1, 0]);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM tickets').n, 1);
  assert.deepEqual({ ...get(db, "SELECT status, jira_status, jira_inbox FROM tickets WHERE jira_key = 'AC-7'") }, { status: 'in_progress', jira_status: 'Done', jira_inbox: 0 });
});

test('reassigned issues keep their place and record the assignee', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  applyIssues(db, [issue('AC-1', { assignee: { accountId: 'ben', displayName: 'Ben Smith' } })], { meId: 'me', now: NOW });
  assert.equal(get(db, "SELECT jira_assignee FROM tickets WHERE source_ref = 'AC-1'").jira_assignee, 'Ben Smith');
});

test('settleMissing: closed -> done unless locked; reassigned -> chip; not found -> status not found; untouched keys stay', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1'), issue('AC-2'), issue('AC-3'), issue('AC-4')], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET jira_inbox = 0; UPDATE tickets SET status_locked = 1 WHERE source_ref = 'AC-2'");
  const r = settleMissing(db, ['AC-1', 'AC-2', 'AC-3', 'AC-4'], {
    'AC-1': { status: { name: 'Done', statusCategory: { key: 'done' } }, assignee: { accountId: 'me' } },
    'AC-2': { status: { name: 'Done', statusCategory: { key: 'done' } }, assignee: { accountId: 'me' } },
    'AC-3': { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, assignee: { accountId: 'ben', displayName: 'Ben Smith' } },
  }, { meId: 'me', now: NOW });
  assert.deepEqual(r, { closed: 1, reassigned: 1, missing: 1 });
  const rows = Object.fromEntries(all(db, 'SELECT source_ref k, status, jira_status, jira_assignee FROM tickets').map((x) => [x.k, [x.status, x.jira_status, x.jira_assignee]]));
  assert.deepEqual(rows, { 'AC-1': ['done', 'Done', ''], 'AC-2': ['backlog', 'Done', ''], 'AC-3': ['backlog', 'In Progress', 'Ben Smith'], 'AC-4': ['backlog', 'not found', ''] });
  assert.ok(events(db, get(db, "SELECT id FROM tickets WHERE source_ref = 'AC-1'").id).includes('status: backlog -> done (Jira: Done)'));
});

test('setComment stores the latest comment', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  setComment(db, 'AC-1', { body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'LGTM' }] }] }, author: { displayName: 'Ben Smith' }, created: '2026-11-11T11:30:00.000+0000' });
  assert.deepEqual({ ...get(db, "SELECT jira_comment, jira_comment_by, jira_comment_at FROM tickets WHERE source_ref = 'AC-1'") }, { jira_comment: 'LGTM', jira_comment_by: 'Ben Smith', jira_comment_at: '2026-11-11 11:30:00' });
  setComment(db, 'AC-1', null);
  assert.equal(get(db, "SELECT jira_comment FROM tickets WHERE source_ref = 'AC-1'").jira_comment, '');
});
```

- [ ] **Step 2: Run to see it fail**

- [ ] **Step 3: Implement the functions in `src/jira/sync.js`**

```js
import { all, get, run, addEvent, parseRow } from '../db.js';
import { issueToTicket, statusOf, jiraTime } from './map.js';
import { adfToText } from './adf.js';

const JIRA_COLS = ['jira_status', 'jira_status_category', 'jira_type', 'jira_assignee', 'jira_updated'];
const findTicket = (db, key) => parseRow(get(db, "SELECT * FROM tickets WHERE (source = 'jira' AND source_ref = ?) OR jira_key = ? ORDER BY CASE WHEN source = 'jira' THEN 0 ELSE 1 END LIMIT 1", key, key));
const mergeTags = (have, add) => { const out = [...have]; for (const t of add) if (!out.includes(t)) out.push(t); return out; };

// Upserts the issues the assigned-to-me query returned. Returns counts plus the keys whose Jira `updated` moved
// (the caller refreshes their latest comment). Only `source = 'jira'` tickets are moved; a ticket from another source
// that carries the key gets its jira_* columns only.
export function applyIssues(db, issues, { meId, now }) {
  let created = 0, updated = 0, moved = 0;
  const changedKeys = [];
  for (const issue of issues) {
    const t = issueToTicket(issue, meId);
    const existing = findTicket(db, issue.key);
    if (!existing) {
      const r = run(db, `INSERT INTO tickets (title, body, area, status, priority, source, source_ref, jira_key, tags, jira_inbox, jira_status, jira_status_category, jira_type, jira_assignee, jira_updated, jira_synced_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`, t.title, t.body, t.area, t.status, t.priority, t.source, t.source_ref, t.jira_key, JSON.stringify(t.tags), t.jira_status, t.jira_status_category, t.jira_type, t.jira_assignee, t.jira_updated, now);
      addEvent(db, r.lastInsertRowid, 'sync', `imported from Jira ${issue.key} (${t.jira_status})`);
      created++; changedKeys.push(issue.key);
      continue;
    }
    const own = existing.source === 'jira';
    const jiraChanged = JIRA_COLS.some((c) => (existing[c] ?? '') !== t[c]);
    const tags = mergeTags(existing.tags, t.tags);
    const tagsChanged = own && JSON.stringify(tags) !== JSON.stringify(existing.tags);
    const fillBody = own && !existing.body && t.body;
    const canMove = own && !existing.status_locked;
    const statusMoves = canMove && existing.status !== t.status;
    const prioMoves = canMove && existing.priority !== t.priority;
    const touched = jiraChanged || tagsChanged || fillBody || statusMoves || prioMoves;
    run(db, `UPDATE tickets SET jira_status = ?, jira_status_category = ?, jira_type = ?, jira_assignee = ?, jira_updated = ?, jira_synced_at = ?, jira_key = CASE WHEN jira_key = '' THEN ? ELSE jira_key END,
      tags = ?, body = CASE WHEN ? THEN ? ELSE body END, status = CASE WHEN ? THEN ? ELSE status END, priority = CASE WHEN ? THEN ? ELSE priority END
      ${touched ? ", updated_at = datetime('now')" : ''} WHERE id = ?`,
      t.jira_status, t.jira_status_category, t.jira_type, t.jira_assignee, t.jira_updated, now, issue.key, JSON.stringify(tags), fillBody ? 1 : 0, t.body, statusMoves ? 1 : 0, t.status, prioMoves ? 1 : 0, t.priority, existing.id);
    if (statusMoves) { addEvent(db, existing.id, 'status', `${existing.status} -> ${t.status} (Jira: ${t.jira_status})`); moved++; }
    if (jiraChanged && !statusMoves) addEvent(db, existing.id, 'sync', `Jira: ${t.jira_status}${t.jira_assignee ? `, assigned to ${t.jira_assignee}` : ''}`);
    if (touched) updated++;
    if ((existing.jira_updated ?? '') !== t.jira_updated) changedKeys.push(issue.key);
  }
  return { created, updated, moved, changedKeys };
}

// Keys that were on the board as source='jira' but did not come back from the assigned query. `lookups` maps key ->
// { status, assignee } (or absent when Jira did not return the key).
export function settleMissing(db, keys, lookups, { meId, now }) {
  let closed = 0, reassigned = 0, missing = 0;
  for (const key of keys) {
    const existing = parseRow(get(db, "SELECT * FROM tickets WHERE source = 'jira' AND source_ref = ?", key));
    if (!existing) continue;
    const f = lookups[key];
    if (!f) { run(db, "UPDATE tickets SET jira_status = 'not found', jira_synced_at = ? WHERE id = ?", now, existing.id); if (existing.jira_status !== 'not found') addEvent(db, existing.id, 'sync', 'Jira: key not found'); missing++; continue; }
    const name = f.status?.name || '', cat = f.status?.statusCategory?.key || '';
    const mine = f.assignee && f.assignee.accountId === meId;
    const assignee = f.assignee ? (mine ? '' : f.assignee.displayName || f.assignee.accountId || 'someone') : 'unassigned';
    if (cat === 'done') {
      const target = statusOf(name, cat);
      const moves = !existing.status_locked && existing.status !== target;
      run(db, `UPDATE tickets SET jira_status = ?, jira_status_category = ?, jira_assignee = ?, jira_synced_at = ?, status = CASE WHEN ? THEN ? ELSE status END${moves ? ", updated_at = datetime('now')" : ''} WHERE id = ?`, name, cat, assignee, now, moves ? 1 : 0, target, existing.id);
      if (moves) addEvent(db, existing.id, 'status', `${existing.status} -> ${target} (Jira: ${name})`);
      closed++;
    } else {
      run(db, 'UPDATE tickets SET jira_status = ?, jira_status_category = ?, jira_assignee = ?, jira_synced_at = ? WHERE id = ?', name, cat, assignee, now, existing.id);
      if (existing.jira_assignee !== assignee) addEvent(db, existing.id, 'sync', `Jira: assigned to ${assignee}`);
      reassigned++;
    }
  }
  return { closed, reassigned, missing };
}

// Latest comment for a key (null clears it).
export function setComment(db, key, comment) {
  run(db, "UPDATE tickets SET jira_comment = ?, jira_comment_by = ?, jira_comment_at = ? WHERE (source = 'jira' AND source_ref = ?) OR jira_key = ?",
    comment ? adfToText(comment.body).slice(0, 2000) : '', comment?.author?.displayName || '', comment ? jiraTime(comment.created) : '', key, key);
}

export const jiraKeysOnBoard = (db) => all(db, "SELECT source_ref k FROM tickets WHERE source = 'jira' AND jira_status <> 'not found' AND status <> 'done'").map((r) => r.k);
```

- [ ] **Step 4: Run, commit**

`git commit -m "feat(jira): upsert issues, settle missing keys, store the latest comment"`

---

### Task 6: `JiraSync` loop

**Files:**
- Modify: `src/jira/sync.js` (add the class)
- Test: `test/jira-loop.test.js`

Behaviour:
- `constructor({ db, secrets, fetchImpl, now, minuteMs, notify, log })`.
- `configured()` = `jira_base_url` non-empty and `jira_email` non-empty and a token is set (`hasToken`, learned on the first poll).
- `summary()` → `{ configured, site, email, user: { accountId, displayName } | null, last_sync, last_error, last_result: { created, updated, moved, closed, reassigned, missing } | null, lane: <count of jira_inbox = 1> }`; `last_sync` persisted in the settings table as raw key `jira_last_sync` (like `last_watcher_sync`) so it survives a restart.
- `secretsInfo()` → `{ jira_token: { set, user, checked_at } }`.
- `setToken(token)`: needs `jira_base_url` and `jira_email` (else `JiraError('set the Jira site and email first')`); builds a client, calls `/rest/api/3/myself`, stores the token, caches the user, returns `{ ok: true, user }`. `clearToken()`: deletes the token, clears the user; rows stay (they are Chris's board).
- `poll()`: never throws; shared promise; steps: read token (none → not configured, return); client; `me` (cached, re-fetched after an auth error); page through `GET /rest/api/3/search/jql` with `jql = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC'`, `fields`, `maxResults = 100`, `nextPageToken` until absent; `applyIssues`; `missing = jiraKeysOnBoard(db)` minus returned keys → look up in chunks of 50 with `jql = 'key in (…)'`, `fields = 'status,assignee'` → `settleMissing` (keys Jira did not return are "missing"); for each `changedKeys` entry call `GET /rest/api/3/issue/{key}/comment?orderBy=-created&maxResults=1` → `setComment` (errors per key are swallowed into `last_error` and do not stop the loop; a 429 ends the poll); set `jira_last_sync`; if `created > 0`, `notify({ title: 'New from Jira', body: created === 1 ? firstSummary : \`${created} tickets, e.g. ${firstSummary}\`, ticket_id })`.
- `start()` / `stop()` with the generation counter exactly as `SlackInbox` (copy the pattern).
- Auth errors (`code === 'auth'`) clear the cached user so the next poll re-checks.

- [ ] **Step 1: Failing tests**

Write `test/jira-loop.test.js` with a `fakeFetch(routes)` that maps a URL pathname (plus `nextPageToken`/`jql` from the query) to a body and records calls, and `fakeSecrets(token)` as in `test/slack-inbox.test.js`. Tests:

1. Not configured: no site/email/token → `poll()` returns `configured: false` and makes no calls; with site + email but no token → the same.
2. Full poll: `myself` → me; search page 1 with `nextPageToken: 'p2'` (2 issues) and page 2 (1 issue); one of the three already exists on the board as placed; a fourth key on the board (`AC-9`) is not returned → lookup call with `jql` containing `key in (AC-9)` answers done → ticket moved to Done; comments fetched only for the keys whose `updated` changed (assert the comment call count); `summary().last_result` counts; `jira_last_sync` set; `notify` called once with `New from Jira` and the first new summary.
3. Second poll with nothing changed: no comment calls, `updated: 0`, lane untouched.
4. Auth error (401 on `myself`): `last_error` mentions `Unauthorized`, user cleared, rows untouched; next poll re-calls `myself`.
5. 429 on search: ends the poll, `last_error` mentions the wait, no rows written.
6. A comment lookup failing with 404 does not stop the other keys and lands in `last_error`.
7. `setToken` with a bad `myself` (401) stores nothing; a good one stores and returns the user; `clearToken` keeps tickets.
8. `start`/`stop` with `minuteMs: 5` and `jira_poll_min` `1`: at least two polls, none after stop (count `search/jql` calls; `stop(); await loop.polling;` then wait 20 ms).

Use realistic tokens (`'ATATT-test-token-value'`); the client redacts them.

- [ ] **Step 2: Run to see them fail**

- [ ] **Step 3: Implement the class** in `src/jira/sync.js`, following `SlackInbox` for `start/stop/poll/switching`. Key pieces:

```js
const ACCOUNT = 'jira_token';
const FIELDS = 'summary,description,status,priority,issuetype,parent,labels,assignee,updated';
const JQL = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC';
const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };

export class JiraSync {
  constructor({ db, secrets, fetchImpl = fetch, now = () => Date.now(), minuteMs = 60000, notify = () => {}, log = (...a) => console.error(...a) }) { /* fields as SlackInbox + this.user, this.hasToken, this.lastResult */ }
  #site() { return { site: getSetting(this.db, 'jira_base_url'), email: getSetting(this.db, 'jira_email') }; }
  configured() { const { site, email } = this.#site(); return !!(site && email && this.hasToken); }
  summary() { const { site, email } = this.#site(); return { configured: this.configured(), site, email, user: this.user, last_sync: get(this.db, "SELECT value FROM settings WHERE key = 'jira_last_sync'")?.value || null, last_error: this.lastError, last_result: this.lastResult, lane: get(this.db, 'SELECT COUNT(*) n FROM tickets WHERE jira_inbox = 1').n }; }
  // ... setToken / clearToken / start / stop / poll / #poll as described
}
```

In `#poll`:

```js
    const issues = [];
    let token = null;
    do {
      const page = await client('/rest/api/3/search/jql', { jql: JQL, fields: FIELDS, maxResults: 100, nextPageToken: token });
      issues.push(...(page.issues || []));
      token = page.nextPageToken || null;
    } while (token);
    const now = sqlNow(this.now());
    const r = applyIssues(this.db, issues, { meId: me.accountId, now });
    const seen = new Set(issues.map((i) => i.key));
    const missing = jiraKeysOnBoard(this.db).filter((k) => !seen.has(k));
    const lookups = {};
    for (const keys of chunk(missing, 50)) {
      const page = await client('/rest/api/3/search/jql', { jql: `key in (${keys.join(',')})`, fields: 'status,assignee', maxResults: 100 });
      for (const i of page.issues || []) lookups[i.key] = i.fields;
    }
    const m = settleMissing(this.db, missing, lookups, { meId: me.accountId, now });
    let commentError = '';
    for (const key of r.changedKeys) {
      try { const c = await client(`/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { orderBy: '-created', maxResults: 1 }); setComment(this.db, key, (c.comments || [])[0] || null); }
      catch (e) { if (e instanceof JiraError && e.status === 429) throw e; commentError ||= `${key}: ${e.message}`; }
    }
```

Jira keys are `[A-Z]+-\d+`, so the `key in (…)` JQL needs no quoting; validate each key against `/^[A-Z][A-Z0-9]+-\d+$/` before use and skip (count as missing) anything else.

- [ ] **Step 4: Run three times (timer test), commit**

`git commit -m "feat(jira): sync loop with Keychain token, paging, missing-key settlement and comments"`

---

### Task 7: API routes, PATCH rules, board and home payloads, server wiring

**Files:**
- Modify: `src/api.js`, `src/home.js`, `server.js`, `test/helpers.js`
- Test: `test/api.test.js`, `test/home.test.js`

Routes:

| Route | Does |
|---|---|
| `GET /api/jira` | `jira.summary()` |
| `POST /api/jira/sync` | one poll now; returns the summary |
| `POST /api/jira/accept` `{ ids?: [] }` | clears `jira_inbox` on the given tickets, or on all lane tickets when `ids` is absent; returns `{ accepted: n }` |
| `PUT /api/secrets/jira_token` `{ token }` | `jira.setToken` (JiraError → 400) |
| `DELETE /api/secrets/jira_token` | `jira.clearToken()` |
| `GET /api/secrets` | now `{ slack_token: …, jira_token: … }` (merge both) |

PATCH `/api/tickets/:id` rules:
- `jira_inbox` joins `TICKET_FIELDS` (coerced 0/1).
- A status change on a ticket with `jira_inbox = 1` also sets `jira_inbox = 0` and does **not** lock.
- A status change by hand on a placed `source = 'jira'` ticket sets `status_locked = 1` unless the body carries `status_locked` (the existing watcher rule, extended: `['slack-watcher', 'jira'].includes(before.source) && !before.jira_inbox`).

`GET /api/board`: `columns` exclude `jira_inbox = 1`; add `jira_inbox: [...]` (those rows, newest first) and `jira: jira ? jira.summary() : null`.

`src/home.js`: `homeTasks` excludes `jira_inbox = 1` (add `AND t.jira_inbox = 0` to the WHERE); `homeCounts` adds `jira_inbox: COUNT(*) WHERE jira_inbox = 1`.

`server.js`: `const jira = new JiraSync({ db, secrets, notify }); makeApi({ …, jira }); jira.start();` and `jira.stop()` in `shutdown()` (build one `secrets` and share it with the Slack inbox).

`test/helpers.js`: `testApp({ jira = null } = {})`.

- [ ] **Step 1: Failing tests** (append to `test/api.test.js`; build a `JiraSync` with a fake fetch like the slack routes test)

- `GET /api/jira` and `POST /api/jira/sync` with a fake site returning one new issue → `lane: 1`; `GET /api/board` has it in `jira_inbox` and not in any column; `POST /api/jira/accept` with no ids → `{ accepted: 1 }`, board columns now contain it; a second new issue accepted by id.
- PATCH status on a lane ticket clears `jira_inbox` and leaves `status_locked` 0; PATCH status on a placed jira ticket sets `status_locked` 1; PATCH with explicit `status_locked: false` does not lock.
- Secrets: `GET /api/secrets` has both keys; PUT with a 401 `myself` → 400 and nothing stored; PUT good → `{ ok: true, user }`; DELETE → `set: false`; the token never appears in any response.
- 503 without a jira instance for `/api/jira/*` and `/api/secrets/jira_token`; `GET /api/secrets` still works with only the Slack inbox present (jira part `{ set: false, user: null, checked_at: null }`).
- `test/home.test.js`: a lane ticket in `in_progress` is not in `tasks`; `counts.jira_inbox` is 1.

- [ ] **Step 2: Run to see them fail; Step 3: implement; Step 4: run the whole node suite; commit**

`git commit -m "feat(api): jira sync, accept and secrets routes; lane in the board payload; home counts"`

---

### Task 8: Board lane, card chips, drawer section

**Files:**
- Create: `web/src/pages/board/JiraLane.jsx`, `web/src/pages/board/JiraLane.test.jsx`
- Modify: `web/src/pages/Board.jsx`, `web/src/pages/board/Card.jsx`, `web/src/pages/board/TicketDrawer.jsx`
- Test: `web/src/pages/Board.test.jsx`, `web/src/pages/board/Card.test.jsx`, `web/src/pages/board/TicketDrawer.test.jsx`

- `JiraLane.jsx`: like `EpicLane`, header "From Jira · N" with an **Accept all** button; each card shows its mapped status (`showStatus`) and an **Accept** button; cards are draggable into columns (the existing drag payload), and dropping on a column PATCHes status, which clears the flag server-side. Renders nothing when the lane is empty. Props `{ tickets, onOpen, onAccept(ids|null), running }`.
- `Board.jsx`: render `<JiraLane>` above `<EpicLane>` from `board.jira_inbox`; `accept = async (ids) => { await api('POST', '/api/jira/accept', ids ? { ids } : {}); toast(...); load(); }`; a "Sync Jira" button next to the watcher's, shown when `board.jira?.configured`, with the last sync age (`ago(board.jira.last_sync)`), calling `POST /api/jira/sync`; show `board.jira.last_error` as a small red line when present.
- `Card.jsx`: chips: `t.jira_status && <Pill tone="src" title={t.jira_comment ? \`${t.jira_comment_by}: ${t.jira_comment.slice(0, 200)}\` : 'Jira status'}>{t.jira_status}</Pill>`; `t.jira_assignee && <Pill tone="lock" title="assigned to someone else in Jira">not yours: {t.jira_assignee}</Pill>`; `t.jira_inbox && <Pill tone="work">new</Pill>`.
- `TicketDrawer.jsx`: a **Jira** section (details tab, under the source line, only when `t.source === 'jira' || t.jira_key`): status, assignee (or "you"), type, "updated in Jira <ago>", "synced <ago>", and the latest comment as `by · ago` plus the text (`whitespace-pre-wrap`), or "No comments synced".

Tests: lane renders N cards with Accept and Accept all calling `onAccept([id])` / `onAccept(null)`, hidden when empty; Board shows the lane from `jira_inbox` and POSTs accept; card chips for status, not-yours and new; drawer Jira section with and without a comment.

Commit: `feat(web): From Jira lane, Jira chips on cards, Jira section in the drawer`

---

### Task 9: Settings Jira section and Home tile

**Files:**
- Modify: `web/src/pages/Settings.jsx`, `web/src/pages/home/CountsRow.jsx`
- Test: `web/src/pages/Settings.test.jsx`, `web/src/pages/Home.test.jsx`

- Settings: a **Jira** section after Slack: the existing "Jira site" field moves here; `Email` field (`jira_email`); token state line (`Set · signed in as <displayName> · checked <ago>` + Clear, or `Not set`, or `Checking…`), `type="password"` token input + **Save token** (`PUT /api/secrets/jira_token`); `Poll every (minutes, 1–60)`; a **Sync now** button (`POST /api/jira/sync`) that toasts the result counts. `GET /api/secrets` now returns both keys; read `secret.jira_token`.
- `CountsRow.jsx`: five tiles; the fifth `['jira_inbox', 'New from Jira']` links to `#board`. Grid `grid-cols-5`.

Tests: Settings saves the Jira token and shows the signed-in line, Clear issues the DELETE, Sync now POSTs; Home shows the fifth tile with the count.

Commit: `feat(web): Jira settings section and New-from-Jira tile`

---

### Task 10: Docs

README (Jira paragraph: lane, accept, status rule, locked, closed/reassigned, read-only, token in Keychain, settings keys, routes, `board.db.pre-v6.bak`), spec (replace the "Jira" section with what was built; mark the "Board populated from Jira" section as automated by slice 6), this plan (Deferred: notifications per ticket, title refresh, priority lock as its own flag, Jira writes, comments beyond the latest, `description` refresh when Chris cleared it on purpose).

Commit: `docs: jira sync`

---

## Manual check before merge (controller)

1. Dev server 3211: Settings → Jira: site is prefilled, enter Chris's email (he types it), token (he pastes it; `Set · signed in as …` appears), Sync now → the 35 existing tickets gain Jira status chips; nothing lands in the lane unless a newly assigned ticket exists. Create a test issue assigned to Chris in Jira (or ask him to) → within a poll it appears in the lane; Accept moves it to its column; move it by hand → `locked` chip; change its status in Jira → unchanged (locked); unlock → next sync moves it.
2. Drawer Jira section shows the latest comment after a comment is added in Jira.
3. Electron relaunch on main: `board.db.pre-v6.bak` written; notification appears when a new assigned ticket arrives.

## Deferred

- Refreshing the title or body after Chris edited them (only empty bodies are filled).
- A separate lock for priority (today `status_locked` covers both; a later column would sit beside it).
- Writes to Jira (comments, transitions): out of scope for this version.
- Comment history beyond the latest comment.
- A per-ticket notification for every status change (only `New from Jira` notifies).
- Refreshing `description` after Chris cleared the body on purpose (an empty body is filled again).
- A `jira_comment_checked` column for comment retries, instead of blanking `jira_updated` so the key counts as changed next poll.
- Lane tickets in the board counts: they are excluded from Home's backlog, `In progress` and `Waiting on you` tiles until placed, and shown only under `New from Jira`.
- Issues moved to another project: the old key no longer resolves and settles as `not found`; the new key arrives as a new lane ticket.

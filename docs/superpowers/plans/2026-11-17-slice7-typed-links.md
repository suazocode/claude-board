# Slice 7: typed links — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tickets carry typed links (jira, pr, test, doc, file, url; `note` reserved). PR links show open/merged/draft/closed with review and check counts read through `gh`; test links carry a pass/fail/pending label; links are added by hand, found in run recaps, or recorded by agents; the board can search and filter on them.

**Architecture:** One `links` table (schema v10) with a pure kind-inference function shared by the UI, the API and the recap scanner. A `LinkMonitor` (same shape as `WatchMonitor`) refreshes open PRs through `gh` with board-built arguments, reusing the hardened `gh` runner from `src/runner/watch-check.js`. API routes under `/api/tickets/:id/links` and `/api/links/:id`, a run-token route for an agent `link` tool, link summaries folded into the board and home payloads. Web: a Links tab in the drawer, chips on cards, a board filter.

**Tech stack:** Node 26 `node:sqlite` and `node:test` (zero runtime dependencies); React 19, Vitest 5, Tailwind 4; Electron 45 for Reveal.

Spec: `docs/superpowers/specs/2026-11-17-typed-links-design.md`. Work on a branch `feat/typed-links` in a worktree (`git worktree add ../claude-board-links -b feat/typed-links`, symlink `node_modules` and `web/node_modules`), merge fast-forward after the final review.

Conventions: tests first, run them red, implement, run green, one commit per task, each ending with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Node: `node --no-warnings --test "test/*.test.js"`. Web: `cd web && npx vitest run`. Use `rtk proxy grep` (a hook rewrites plain `grep`). `node:sqlite` rows have a null prototype: spread before `assert.deepEqual`. Fresh databases are built from the base `SCHEMA` and skip migrations, so every schema change goes in both (see `src/db.js`, the v9 columns).

Task order: 1 first. 2, 3, 4 and 5 touch different files but share `src/api.js` and `server.js`: do them in order 2, 3, 4, 5 (or in separate worktrees and merge). 6 needs 2. 7 needs 2, 3 and 6. Baseline before starting: node 339 pass, web 159 pass.

---

### Task 1: schema v10 and the kind inference

**Files:**
- Modify: `src/db.js` (`SCHEMA_VERSION = 10`; `links` and `link_dismissed` in the base `SCHEMA`; the same `CREATE TABLE IF NOT EXISTS` in `migrate`)
- Modify: `src/settings.js` (`links_pr_poll_min: '10'`)
- Create: `src/links/infer.js`
- Create: `src/links/store.js`
- Test: `test/links-infer.test.js`, `test/links-store.test.js`, one test in `test/db.test.js`

- [ ] **Step 1: write `test/links-infer.test.js` (red).** One table-driven test per rule. Concrete cases:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferLink, PR_URL, LINK_KINDS } from '../src/links/infer.js';

const SITE = 'https://accelins.atlassian.net';
const ok = (input, expected) => assert.deepEqual(inferLink(input, { jiraSite: SITE }), { ok: true, ...expected }, input);
const no = (input, re) => { const r = inferLink(input, { jiraSite: SITE }); assert.equal(r.ok, false, input); assert.match(r.error, re, input); };

test('pull request URLs become pr links with the canonical URL', () => {
  ok('https://github.com/accelins/data-domain-policy/pull/934', { kind: 'pr', ref: 'https://github.com/accelins/data-domain-policy/pull/934' });
  ok('https://github.com/accelins/data-domain-policy/pull/934/files?x=1#diff', { kind: 'pr', ref: 'https://github.com/accelins/data-domain-policy/pull/934' });
  ok('github.com/accelins/data-domain-policy/pull/934', { kind: 'pr', ref: 'https://github.com/accelins/data-domain-policy/pull/934' }); // scheme optional
  ok('https://github.com/accelins/data-domain-policy/issues/9', { kind: 'url', ref: 'https://github.com/accelins/data-domain-policy/issues/9' });
});
test('jira keys and browse URLs on the configured site become jira links', () => {
  ok('AC-93186', { kind: 'jira', ref: 'AC-93186' });
  ok('ac-93186', { kind: 'jira', ref: 'AC-93186' });
  ok(`${SITE}/browse/AC-93186?focusedCommentId=1`, { kind: 'jira', ref: 'AC-93186' });
  ok('https://other.atlassian.net/browse/AC-1', { kind: 'url', ref: 'https://other.atlassian.net/browse/AC-1' }); // not our site
});
test('known document hosts become doc links', () => {
  for (const u of ['https://accelins.atlassian.net/wiki/spaces/PT1/pages/1', 'https://docs.google.com/document/d/x', 'https://drive.google.com/file/d/x', 'https://www.notion.so/x', 'https://acme.sharepoint.com/sites/x', 'https://miro.com/app/board/x']) assert.equal(inferLink(u, { jiraSite: SITE }).kind, 'doc', u);
});
test('paths become file links, with ~ expanded and file:// accepted', () => {
  ok('/Users/chris/Developer/notes.md', { kind: 'file', ref: '/Users/chris/Developer/notes.md' });
  assert.equal(inferLink('~/Developer/x.md', { home: '/Users/chris' }).ref, '/Users/chris/Developer/x.md');
  assert.equal(inferLink('file:///Users/chris/a%20b.txt', {}).ref, '/Users/chris/a b.txt');
  no('/Users/chris/../../etc/passwd', /path/);   // no .. segments
});
test('other http(s) URLs are urls; everything else is refused with a plain message', () => {
  ok('https://example.com/a?b=1', { kind: 'url', ref: 'https://example.com/a?b=1' });
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x/y', 'ssh://git@x/y', 'hello there', '', '   ', 'x'.repeat(501)]) no(bad, /./);
  no('javascript:alert(1)', /http/);
});
test('a kind can be forced, but test links and notes never infer', () => {
  assert.deepEqual(inferLink('dbt build, 12 unit tests', { kind: 'test' }), { ok: true, kind: 'test', ref: 'dbt build, 12 unit tests' });
  assert.equal(inferLink('https://example.com', { kind: 'doc' }).kind, 'doc');
  assert.equal(inferLink('x', { kind: 'bogus' }).ok, false);
  assert.ok(LINK_KINDS.includes('note'));
});
test('PR_URL finds every full pull request URL in free text', () => {
  const found = [...'See https://github.com/a/b/pull/1 and (https://github.com/c/d/pull/22/files). Not https://github.com/a/b/issues/3.'.matchAll(PR_URL)].map((m) => m[0]);
  assert.deepEqual(found, ['https://github.com/a/b/pull/1', 'https://github.com/c/d/pull/22']);
});
```

- [ ] **Step 2: run it, expect FAIL** (`Cannot find module '../src/links/infer.js'`): `node --no-warnings --test test/links-infer.test.js`.

- [ ] **Step 3: write `src/links/infer.js`.**

```js
import os from 'node:os';

export const LINK_KINDS = ['jira', 'pr', 'test', 'doc', 'file', 'url', 'note'];
export const MAX_REF = 500;
export const MAX_LABEL = 200;
// Global on purpose: callers use matchAll. Owner and repo are GitHub-legal characters only.
export const PR_URL = /https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+)\/pull\/([1-9][0-9]{0,8})(?![0-9])/g;
const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const DOC_HOSTS = [/(^|\.)docs\.google\.com$/, /(^|\.)drive\.google\.com$/, /(^|\.)notion\.so$/, /\.sharepoint\.com$/, /(^|\.)miro\.com$/];
const fail = (error) => ({ ok: false, error });

const canonicalPr = (m) => `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}`;

// Decides what a pasted thing is. Pure. { kind } forces a kind (test and note are never inferred). { jiraSite } is
// the configured Jira site origin; { home } expands ~. Returns { ok: true, kind, ref } or { ok: false, error }.
export function inferLink(input, { kind: forced = '', jiraSite = '', home = os.homedir() } = {}) {
  const raw = String(input ?? '').trim();
  if (!raw) return fail('paste a link, a Jira key or a file path');
  if (raw.length > MAX_REF) return fail(`that is longer than ${MAX_REF} characters`);
  if (forced) {
    if (!LINK_KINDS.includes(forced)) return fail(`kind must be one of ${LINK_KINDS.join(', ')}`);
    if (forced === 'test' || forced === 'note') return { ok: true, kind: forced, ref: raw };
    const inferred = inferLink(raw, { jiraSite, home });
    return inferred.ok ? { ok: true, kind: forced, ref: forced === inferred.kind ? inferred.ref : raw } : inferred;
  }
  if (JIRA_KEY.test(raw.toUpperCase())) return { ok: true, kind: 'jira', ref: raw.toUpperCase() };
  if (raw.startsWith('/') || raw.startsWith('~/') || raw.toLowerCase().startsWith('file://')) return filePath(raw, home);
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(raw) ? `https://${raw}` : '');
  if (!withScheme) return fail('that is not a link, a Jira key or a file path');
  let u;
  try { u = new URL(withScheme); } catch { return fail('that is not a valid link'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return fail('only http and https links, Jira keys and file paths are accepted');
  const pr = [...`${u.origin}${u.pathname}`.matchAll(PR_URL)][0];
  if (u.hostname === 'github.com' && pr && `${u.origin}${u.pathname}`.startsWith(pr[0])) return { ok: true, kind: 'pr', ref: canonicalPr(pr) };
  if (jiraSite) {
    let site; try { site = new URL(jiraSite); } catch { site = null; }
    const m = site && u.origin === site.origin && /^\/browse\/([A-Z][A-Z0-9]+-\d+)\/?$/.exec(u.pathname);
    if (m) return { ok: true, kind: 'jira', ref: m[1] };
  }
  if ((u.hostname.endsWith('.atlassian.net') && u.pathname.startsWith('/wiki/')) || DOC_HOSTS.some((r) => r.test(u.hostname))) return { ok: true, kind: 'doc', ref: u.href };
  return { ok: true, kind: 'url', ref: u.href };
}

function filePath(raw, home) {
  let p = raw;
  if (p.toLowerCase().startsWith('file://')) { try { p = decodeURIComponent(new URL(p).pathname); } catch { return fail('that is not a valid file path'); } }
  if (p.startsWith('~/')) p = `${home}${p.slice(1)}`;
  if (!p.startsWith('/') || p.split('/').includes('..') || p.includes('\0')) return fail('use an absolute file path without .. in it (that path is not accepted)');
  return { ok: true, kind: 'file', ref: p };
}
```

Note: the test row `'/Users/chris/../../etc/passwd'` must produce an error matching `/path/` (the message above contains "path"). A scheme-less `github.com/...` host is accepted by the `^[\w.-]+\.[a-z]{2,}` branch.

- [ ] **Step 4: run, expect PASS.** Fix any rule the table disagrees with (change the code, not the table, unless the table contradicts the spec).

- [ ] **Step 5: schema.** In `src/db.js` add to the base `SCHEMA` (next to `watches`) and to `migrate`'s exec block, and set `SCHEMA_VERSION = 10`:

```sql
CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}',
  source TEXT NOT NULL DEFAULT 'you',
  checked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (ticket_id, kind, ref)
);
CREATE INDEX IF NOT EXISTS links_ticket ON links (ticket_id);
CREATE INDEX IF NOT EXISTS links_open_prs ON links (kind, state);
CREATE TABLE IF NOT EXISTS link_dismissed (
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  PRIMARY KEY (ticket_id, kind, ref)
);
```

`src/settings.js`: `links_pr_poll_min: '10',   // minutes between PR state refreshes (0 = off, max 120)`. Add a `test/db.test.js` case: an old v9 database (tickets and settings tables only, `user_version = 9`) gains `links` and `link_dismissed` and `user_version` becomes `SCHEMA_VERSION` (copy the shape of the existing "schema v8" test).

- [ ] **Step 6: write `test/links-store.test.js` (red), then `src/links/store.js`.** Interface:

```js
export function addLink(db, ticketId, { kind, ref, label = '', state = '', source = 'you', detail = {} })   // -> { link, created }, or null when source is 'auto' and the user deleted that link before; throws LinkError (status 400) for a bad kind/state/label; a repeat returns { link: existing, created: false }; clears a link_dismissed row when source is 'you' or 'claude'
export function isDismissed(db, ticketId, kind, ref)
export function listLinks(db, ticketId)            // newest last, detail parsed
export function updateLink(db, id, patch)          // label, state (validated per kind), kind (re-validates ref)
export function removeLink(db, id)                 // deletes and writes link_dismissed when the link was auto or claude
export function linkSummaries(db, ticketIds)       // Map ticket_id -> [{ kind, ref, label, state }] (max 6, PR first, then test, then the rest); ONE query
export const STATES = { pr: ['open', 'draft', 'merged', 'closed'], test: ['pass', 'fail', 'pending'] };
export class LinkError extends Error { constructor(message, status = 400) {...} }
```

Tests (assert each): add then repeat returns the same id with `created: false`; a `test` link with state `maybe` throws; a `doc` link with state `pass` throws (states only for pr and test); label over 200 chars throws; `removeLink` of an `auto` link makes `addLink(..., source: 'auto')` return `null` (suppressed) while `source: 'you'` adds it again; deleting the ticket cascades (`PRAGMA foreign_keys = ON` in the test db); `linkSummaries` orders PR before test before others and caps at 6; `updateLink` can set a test state but a `pr` state patch from the API layer is refused (the store takes `{ allowPrState: true }` for the monitor only).

- [ ] **Step 7: run both suites** (node 339 + new, web unchanged). **Commit** `feat(links): schema v10, kind inference and link store`.

---

### Task 2: API routes, board and home payloads, search and filter

**Files:**
- Modify: `src/api.js` (routes, board query, `q` search, settings validation), `src/home.js` (`links` on tasks)
- Test: `test/links-api.test.js`

Routes (all board-token routes; `needLinks` is not needed, the store is always there):

```js
on('GET',    '/api/tickets/:id/links', ...)              // 404 for an unknown ticket
on('POST',   '/api/tickets/:id/links', ({ params, body }) => { ... })   // body { ref, kind?, label?, state? }
on('PATCH',  '/api/links/:id', ...)
on('DELETE', '/api/links/:id', ...)
```

`POST` runs `inferLink(body.ref, { kind: body.kind, jiraSite: getSetting(db, 'jira_base_url') })`, maps an inference error to `HttpError(400, error)`, then `addLink(...)`; a `kind: 'test'` body may carry `state`; a `pr` body never carries state. Respond with the link. `LinkError` -> `HttpError(e.status, e.message)`.

Board payload: in `GET /api/board` after `found` is built, `const sums = linkSummaries(db, found.map((r) => r.id))` and add `links: sums.get(r.id) || []` to each row (same place `watching` is added). In `src/home.js` `homeTasks`, do the same for the returned tasks (one `linkSummaries` call for the list).

Filter and search in the board `where` list:

```js
if (query.link) {
  const [kind, state = ''] = String(query.link).split(':');
  if (query.link === 'none') where.push('NOT EXISTS (SELECT 1 FROM links l WHERE l.ticket_id = t.id)');
  else if (LINK_KINDS.includes(kind)) { where.push(`EXISTS (SELECT 1 FROM links l WHERE l.ticket_id = t.id AND l.kind = ?${state ? ' AND l.state = ?' : ''})`); params.push(kind, ...(state ? [state] : [])); }
  else throw new HttpError(400, 'link must be none, a kind, or kind:state');
}
```

and extend the `q` clause with `OR EXISTS (SELECT 1 FROM links l WHERE l.ticket_id = t.id AND (l.ref LIKE ? OR l.label LIKE ?))` (two more params).

Settings: `links_pr_poll_min` validated as a whole number 0 to 120.

- [ ] **Step 1: write `test/links-api.test.js` (red).** Cases:
  1. POST a PR URL, a Jira key, a path, a plain URL: kinds inferred, response carries `kind`, `ref`, `source: 'you'`; a repeat POST returns the same `id`.
  2. POST `javascript:alert(1)` and `hello` return 400 with the inference message; POST to an unknown ticket is 404; POST with `kind: 'test'`, `ref: 'dbt build', state: 'fail'` stores state `fail`; with `state: 'open'` for a test is 400.
  3. PATCH a test link's state and label; PATCH a `pr` link's state is 400 (`state of a pull request comes from GitHub`); DELETE returns `{ ok: true }` and the list no longer has it.
  4. `GET /api/board` rows carry `links`; `?link=pr` returns only tickets with a PR, `?link=pr:merged` only merged, `?link=test:fail`, `?link=none`, `?link=bogus` is 400; `q` matches a link ref and a label.
  5. `GET /api/home` tasks carry `links`.
  6. Settings: `links_pr_poll_min` `'0'` and `'120'` accepted, `'121'` and `'x'` refused.
- [ ] **Step 2: run, expect FAIL. Step 3: implement. Step 4: run, expect PASS** and the whole node suite green.
- [ ] **Step 5: commit** `feat(links): links API, board and home summaries, link filter and search`.

---

### Task 3: PR state through `gh`, and the monitor

**Files:**
- Modify: `src/runner/watch-check.js` (export `runGh`; no behaviour change)
- Create: `src/links/gh.js`, `src/links/monitor.js`
- Modify: `server.js` (construct, start, stop), `src/api.js` (refresh routes), `makeApi` signature (`links` monitor)
- Test: `test/links-gh.test.js`, `test/links-monitor.test.js`, `test/links-api.test.js` (refresh routes)

`src/links/gh.js`:

```js
import { runGh, checkEnv } from '../runner/watch-check.js';
import { PR_URL } from './infer.js';

// Parses a canonical PR URL into { owner, repo, number } or null. Never trusts anything but the strict pattern.
export function parsePr(ref) { const m = [...String(ref).matchAll(PR_URL)][0]; return m && m[0] === ref ? { owner: m[1], repo: m[2], number: m[3] } : null; }

// What gh printed -> { state, label, review, checks }. isDraft wins over OPEN; the check roll-up counts SUCCESS/NEUTRAL/SKIPPED
// as pass, FAILURE/ERROR/TIMED_OUT/CANCELLED/ACTION_REQUIRED as fail, anything else as pending.
export function readPr(json) {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  const raw = String(j.state || '').toUpperCase();
  const state = raw === 'MERGED' ? 'merged' : raw === 'CLOSED' ? 'closed' : j.isDraft ? 'draft' : 'open';
  const checks = { pass: 0, fail: 0, pending: 0 };
  for (const c of Array.isArray(j.statusCheckRollup) ? j.statusCheckRollup : []) {
    const v = String(c.conclusion || c.state || c.status || '').toUpperCase();
    if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(v)) checks.pass++;
    else if (['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(v)) checks.fail++;
    else checks.pending++;
  }
  return { state, label: String(j.title || '').slice(0, 200), review: String(j.reviewDecision || ''), checks };
}

// One gh call. Resolves { ok: true, ...readPr } or { ok: false, error }. Never throws.
export async function fetchPr(ref, { timeoutMs = 30000, spawnImpl, env = checkEnv() } = {}) {
  const pr = parsePr(ref);
  if (!pr) return { ok: false, error: 'not a pull request link' };
  const r = await runGh(['pr', 'view', pr.number, '--repo', `${pr.owner}/${pr.repo}`, '--json', 'state,isDraft,title,reviewDecision,statusCheckRollup'], { timeoutMs, spawnImpl, env });
  if (r.error) return { ok: false, error: r.error };
  if (r.code !== 0) return { ok: false, error: `gh could not read ${pr.owner}/${pr.repo}#${pr.number}: ${(r.output.split('\n')[0] || `exit ${r.code}`).slice(0, 200)}` };
  try { return { ok: true, ...readPr(r.output) }; } catch { return { ok: false, error: 'gh answered with something that is not JSON' }; }
}
```

In `watch-check.js` change `function runGh(` to `export function runGh(`. Its `findGh`/`checkEnv` are already exported.

`src/links/monitor.js` — `class LinkMonitor { constructor({ db, fetch = fetchPr, now = Date.now, tickMs = 60000 }) }`:
- `start()` sets an interval (unref) and ticks 15 s after start; `stop()`.
- `due()` returns the PR links that are `kind = 'pr'`, `state IN ('', 'open', 'draft')`, on tickets whose status is not `done`, where `checked_at` is empty or older than `links_pr_poll_min` (0 means none), ordered by `checked_at` ascending, limited to 30.
- `tick()` (guarded by a `busy` flag) calls `refresh(link)` for each due link sequentially.
- `async refresh(linkId)`: runs `fetch(ref)`; on success `UPDATE links SET state, label = CASE WHEN label = '' THEN ? ELSE label END (also replace when the previous label was a PR title: keep it simple, always take gh's title), detail = JSON {review, checks}, checked_at = now`; on failure keep the old state, set `detail.error`, `checked_at = now` (so it is not hammered), and return the link. Returns the updated link.
- `async refreshTicket(ticketId)` refreshes every PR link of the ticket whatever its age or state (a merged one too, in case it was reopened), sequentially.

Routes in `src/api.js`: `POST /api/links/:id/refresh` (404 unknown, 400 `only pull request links have a state`), `POST /api/tickets/:id/links/refresh` (returns the list). `makeApi({..., links })`; without it answer 503 like `needJira`.

- [ ] **Step 1: tests (red).** `links-gh.test.js`: `parsePr` accepts only the canonical form (`.../pull/934/files` is `null`, `javascript:` is `null`); `readPr` table: OPEN, DRAFT (isDraft true), MERGED, CLOSED, review decisions, check counts from a mixed roll-up (SUCCESS, FAILURE, IN_PROGRESS, SKIPPED -> 2/1/1); `fetchPr` with a fake spawn (copy `fakeGh` from `test/watch-check.test.js`) builds exactly `['pr','view','934','--repo','a/b','--json','state,isDraft,title,reviewDecision,statusCheckRollup']`, shell false, detached true; a non-zero exit gives `{ ok: false, error: /could not read a\/b#934/ }`; a hang with `timeoutMs: 60` resolves with the deadline error; non-JSON output is an error; an invalid ref never spawns. `links-monitor.test.js` with an injected `fetch` and a fake clock: due ordering and the 30 cap, `links_pr_poll_min = 0` means nothing is due, a merged PR is never due, a Done ticket's PR is not due, a failed fetch keeps the old state and stores `detail.error`, a repeated tick inside the interval does nothing, `refreshTicket` refreshes a merged link too, overlapping ticks do not run twice.
- [ ] **Step 2: run red. Step 3: implement. Step 4: run green.** Add the two refresh-route tests to `links-api.test.js` (using a monitor built with a fake fetch).
- [ ] **Step 5: wire `server.js`:** `const linkMonitor = new LinkMonitor({ db });` pass `links: linkMonitor` to `makeApi`, `linkMonitor.start()` next to `watch.start()`, `linkMonitor.stop()` in `shutdown`.
- [ ] **Step 6: real check (not in the suite).** With the real `gh` and a public PR (for example `https://github.com/cli/cli/pull/1`), run `node -e "import('./src/links/gh.js').then(async m => console.log(await m.fetchPr('https://github.com/cli/cli/pull/1')))"`; expect `ok: true`, state `merged` or `closed`. If `gh` is not signed in it says so in `error`; that is the documented behaviour.
- [ ] **Step 7: commit** `feat(links): PR state through gh, link monitor, refresh routes`.

---

### Task 4: links found in run recaps

**Files:**
- Create: `src/links/detect.js`
- Modify: `src/runner/runner.js` (`finish`, next to `applyRecap`), `src/runner/prompt.js` (one line)
- Test: `test/links-detect.test.js`, additions to `test/runner.test.js` and `test/prompt.test.js`

```js
// src/links/detect.js
import { PR_URL } from './infer.js';
import { addLink } from './store.js';
export const MAX_AUTO = 5;
// Adds the pull request URLs in `text` to the ticket as source 'auto'. Returns the links added. Dismissed ones are skipped.
export function detectLinks(db, ticketId, text) {
  const seen = new Set(); const added = [];
  for (const m of String(text || '').matchAll(PR_URL)) {
    const ref = `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}`;
    if (seen.has(ref)) continue; seen.add(ref);
    if (added.length >= MAX_AUTO) break;
    const r = addLink(db, ticketId, { kind: 'pr', ref, source: 'auto' });   // null when dismissed
    if (r?.created) added.push(r.link);
  }
  return added;
}
```

In `runner.finish`: after `if (status === 'done' && state.depth === 0) applyRecap(db, ticketId, result);` add `if (status === 'done' && state.depth === 0) { try { detectLinks(db, ticketId, result); } catch (e) { console.error('link detect failed', e); } }` (a failure here must never fail the run). Prompt line in both `buildPrompt` and `buildChildPrompt`: `When you open a pull request or run tests, record it with the link tool.` (the tool arrives in Task 5; the line is added there to keep Task 4 shippable on its own: leave the prompt change to Task 5).

- [ ] **Step 1: tests (red).** `links-detect.test.js`: two URLs in a result produce two `auto` links; the same URL twice produces one; six URLs produce five; `issues/3` and a bare `#934` produce none; a deleted auto link is not added again by a later run (dismissed); an existing manual link is not duplicated and keeps source `you`. `runner.test.js`: a root run whose fake result contains a PR URL ends `done` with a link on its ticket; a delegated child's result does not add links; a failed run adds none; a thrown `detectLinks` (stub by passing a ticket that was deleted mid-run is hard; instead assert the guard by calling `finish` path with `detectLinks` replaced via module-level injection `runner.detectLinks = () => { throw new Error('x'); }` and confirm the run is still `done`). To allow that, `Runner` calls `this.detectLinks(db, ticketId, result)` and defaults it in the constructor.
- [ ] **Step 2: run red. Step 3: implement. Step 4: green.**
- [ ] **Step 5: commit** `feat(links): add PR links found in a finished run's result`.

---

### Task 5: the `link` tool for agents

**Files:**
- Modify: `src/runner/mcp-server.js` (tool definition and call), `src/runner/mcp-config.js` (`LINK_TOOL`), `src/runner/runner.js` (allowed tools list), `src/runner/prompt.js` (the one line), `src/api.js` (`POST /api/delegate/link`), `test/fixtures/fake-claude` (a `LINK <kind> :: <ref> :: <label> :: <state>` prompt line, like `WAIT_FOR`)
- Test: `test/mcp-server.test.js`, `test/delegate.test.js`, `test/prompt.test.js`

Tool: `link { kind: 'pr' | 'test' | 'doc' | 'file' | 'url' | 'jira', ref: string, label?: string, state?: 'pass' | 'fail' | 'pending' }`. Description: records a link on the ticket you are working on; use it for a pull request you opened and for test results (`kind: "test"`, `ref` a URL or a short description, `label` what ran, `state` the outcome); `state` is for test links only, a pull request's state is read from GitHub; links already on the ticket are returned, not duplicated.

Route `POST /api/delegate/link` (run token; `ctx.callerRunId` required): find the caller in `runner.active`, take its ROOT run's ticket (`state.rootId` -> `runs.ticket_id`), run `inferLink(body.ref, { kind: body.kind, jiraSite })`, `addLink(..., source: 'claude', label, state)`; for `kind: 'pr'` ignore any `state`. Answer `{ id, kind, ref, label, state, created }` or a 400 with the message the MCP server turns into an error result. Limit 30 links per ticket from agents (`source = 'claude'`), refuse the 31st.

- [ ] **Step 1: tests (red).** `mcp-server.test.js`: `tools/list` includes `link` for every run with the schema above; a call posts to `/api/delegate/link` and returns its message; a blank `ref` is a tool error without calling the board. `delegate.test.js` (real HTTP, fake claude): a root run with `LINK test :: dbt build :: 12 unit tests :: pass` ends with a `test` link on its ticket, source `claude`, state `pass`; a child run's `LINK pr :: https://github.com/a/b/pull/1` lands on the ROOT's ticket; `LINK test :: x :: y :: maybe` returns a tool error and stores nothing; a `pr` link ignores a `state`; the board token cannot call the route (401); the 31st agent link is refused. `prompt.test.js`: both prompts contain `record it with the link tool`.
- [ ] **Step 2: run red. Step 3: implement. Step 4: green.**
- [ ] **Step 5: commit** `feat(links): link tool so agents record PRs and test results`.

---

### Task 6: web, Links tab, chips and the board filter

**Files:**
- Create: `web/src/pages/board/LinksTab.jsx`, `web/src/components/LinkChips.jsx`, `web/src/lib/links.js` (icons, labels, colours, `inferKind` mirror used only to preselect the kind in the add box)
- Modify: `web/src/pages/board/TicketDrawer.jsx` (third tab), `web/src/pages/board/Card.jsx`, `web/src/pages/home/TaskCard.jsx` (chips), `web/src/pages/Board.jsx` (filter select), `web/src/pages/Settings.jsx` (`links_pr_poll_min` field)
- Test: `LinksTab.test.jsx`, `LinkChips.test.jsx`, additions to `Board.test.jsx`, `TicketDrawer.test.jsx`, `Settings.test.jsx`, `TaskCard.test.jsx`, `Card.test.jsx`

Behaviour (each line is a test):
- `LinkChips({ links, max = 2 })`: PR chips first (open green, draft grey, merged purple, red closed), then test (green pass, red fail, amber pending), then others; `+n` when there are more; each chip is an `<a target="_blank" rel="noreferrer">` with `stopPropagation`, `title` "PR open · 2 failing checks"; `file` chips are not links (they open nothing from a card).
- `LinksTab({ ticket })`: loads `GET /api/tickets/:id/links`; the first row is the ticket's own Jira key (a `JiraLink`, read-only) when `jira_key` is set; one input "Paste a link, a Jira key or a file path" with a kind select that preselects the guess and a lone Add button; Add posts `{ ref, kind }`, shows the server's 400 message under the box, clears on success; grouped by kind with the label or ref as an external link; PR rows show state, review (`APPROVED` as "approved"), checks as "3 passing, 1 failing" and "checked 4 min ago" with a Refresh button posting `/api/links/:id/refresh`; test rows have a three-way selector (pass, fail, pending) that PATCHes; file rows have Reveal (Task 7); every row has a delete button; a "Refresh PRs" button posts `/api/tickets/:id/links/refresh`; empty state: "No links yet. Paste a pull request, a test run or a doc above."
- Drawer: tabs `Thread`, `Details`, `Links` (the Links tab only for an existing ticket; `initialTab` accepts `'links'`; `#board/7/links` opens it).
- Board: a select "Links" with options Any, Has a PR, PR open, PR merged, Tests failing, No links; sends `?link=`.
- Settings: "Refresh PR state every (minutes, 0 = off)" bound to `links_pr_poll_min`.

- [ ] **Step 1: tests (red), Step 2: run red, Step 3: implement, Step 4: green** (`cd web && npx vitest run`), `npm run web:build`.
- [ ] **Step 5: look at it.** `preview_start` the `claude-board-3211` entry (dev DB), add a PR, a test link and a path to a scratch ticket, confirm chips on the card, the filter, the tab; screenshot; delete the scratch ticket.
- [ ] **Step 6: commit** `feat(web): Links tab, link chips on cards, link filter`.

---

### Task 7: reveal a file, docs, final review, install

**Files:**
- Modify: `src/api.js` (`POST /api/links/:id/reveal`), `server.js` (the reveal callback), `electron/main.cjs` (a second message type), `README.md`, `docs/superpowers/specs/2026-11-17-typed-links-design.md` (status line)
- Test: `test/links-api.test.js` (reveal guard)

Reveal: the route takes a `file` link, checks `fs.existsSync(ref)` and that `fs.realpathSync(ref)` starts with `fs.realpathSync(os.homedir()) + path.sep`, then calls `share.reveal`-style callback `revealPath(ref)` which posts `{ type: 'reveal-path', path }` to the parent. In `electron/main.cjs`: `else if (m && m.type === 'reveal-path') revealPath(m.path)` with the same home-folder and existence checks again (the main process does not trust the server process) and `shell.showItemInFolder`. Nothing is opened or executed. Standalone (`npm start`, no parent) the route answers 400 `Reveal works in the app`.

- [ ] **Step 1: tests (red):** reveal of a path outside the home folder is 400; of a missing file is 404; of a symlink inside home that points outside is 400; of a good file calls the injected callback once with the real path; a non-file link is 400.
- [ ] **Step 2: run red, implement, run green.**
- [ ] **Step 3: README**: a "Links" section (kinds, where they come from, the filter, `gh` and `links_pr_poll_min`, what a colleague without `gh` sees).
- [ ] **Step 4: whole-branch review.** Dispatch one fresh reviewer (opus) with the spec, the plan and `git diff main...HEAD`, asking specifically about: ref validation and `javascript:`/path escapes, the `gh` argument building, link spam from agents, SQL in the filter, the cascade and dismissed behaviour, and the Electron reveal guard. Fix every confirmed finding with a regression test.
- [ ] **Step 5: verify and ship.** Both suites green; `npm run dist`; back up the live database (`cp board.db board.db.pre-v10-manual.bak`) because the first launch migrates to schema 10; check `runs.status = 'running'` is empty; swap `/Applications/Claude Board.app` and relaunch; confirm `PRAGMA user_version = 10`; add a real PR link in the app and see its state arrive within the poll interval or on Refresh; update the project memory.
- [ ] **Step 6: commit and merge** `feat(links): reveal files, docs`, then fast-forward `main` and remove the worktree.

---

## Deferred

- `note` links and the vault panel (slice 8 creates them; the kind and the column set already exist).
- Fetching titles for `doc` and `url` links.
- Importing the PRs you authored or were asked to review from GitHub in one go (slice 10 territory).
- A link detail drawer, tags on links, and link ordering by hand.
- Showing a PR's CI failures inline (today: counts only).
- A "waiting on review" board lane derived from PR review state.

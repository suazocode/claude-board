import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';
import { run, get } from '../src/db.js';
import { LinkMonitor } from '../src/links/monitor.js';

const PR = 'https://github.com/accelins/data-domain-policy/pull/934';
const refusal = (p, status, re) => assert.rejects(p, (e) => e.status === status && re.test(e.message));
async function ticket(api, title = 'T', extra = {}) { return api('POST', '/api/tickets', {}, { title, ...extra }); }

test('POST infers the kind, repeats return the same link', async () => {
  const { api } = testApp();
  const t = await ticket(api);
  const pr = await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: PR });
  assert.equal(pr.kind, 'pr'); assert.equal(pr.ref, PR); assert.equal(pr.source, 'you');
  assert.equal((await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: `${PR}/files?x=1` })).id, pr.id);
  assert.equal((await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: 'AC-93186' })).kind, 'jira');
  assert.equal((await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: '/Users/chris/notes.md' })).kind, 'file');
  assert.equal((await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: 'https://example.com/a' })).kind, 'url');
  assert.equal((await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: 'https://example.com/b', kind: 'doc', label: 'Spec' })).label, 'Spec');
  const list = await api('GET', `/api/tickets/${t.id}/links`, {}, {});
  assert.deepEqual(list.map((l) => l.kind), ['pr', 'jira', 'file', 'url', 'doc']);
});

test('POST refuses bad input with a plain 400, an unknown ticket with 404, and validates state', async () => {
  const { api } = testApp();
  const t = await ticket(api);
  await refusal(api('POST', `/api/tickets/${t.id}/links`, {}, { ref: 'javascript:alert(1)' }), 400, /http/);
  await refusal(api('POST', `/api/tickets/${t.id}/links`, {}, { ref: 'hello' }), 400, /not a link/);
  await refusal(api('POST', '/api/tickets/999/links', {}, { ref: 'https://example.com' }), 404, /ticket not found/);
  await refusal(api('GET', '/api/tickets/999/links', {}, {}), 404, /ticket not found/);
  const ok = await api('POST', `/api/tickets/${t.id}/links`, {}, { kind: 'test', ref: 'dbt build', state: 'fail' });
  assert.equal(ok.kind, 'test'); assert.equal(ok.state, 'fail');
  await refusal(api('POST', `/api/tickets/${t.id}/links`, {}, { kind: 'test', ref: 'other', state: 'open' }), 400, /state/);
  const pr = await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: PR, state: 'merged' }); // a pr body never carries state
  assert.equal(pr.state, '');
});

test('PATCH sets a test link state and label; a pr state is refused; DELETE removes', async () => {
  const { api } = testApp();
  const t = await ticket(api);
  const test_ = await api('POST', `/api/tickets/${t.id}/links`, {}, { kind: 'test', ref: 'suite' });
  const up = await api('PATCH', `/api/links/${test_.id}`, {}, { state: 'pass', label: 'green', ignored: 1 });
  assert.equal(up.state, 'pass'); assert.equal(up.label, 'green');
  const pr = await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: PR });
  await refusal(api('PATCH', `/api/links/${pr.id}`, {}, { state: 'merged' }), 400, /state of a pull request comes from GitHub/);
  assert.equal((await api('PATCH', `/api/links/${pr.id}`, {}, { label: 'Fix it' })).label, 'Fix it');
  await refusal(api('PATCH', '/api/links/999', {}, { label: 'x' }), 404, /not found/);
  assert.deepEqual(await api('DELETE', `/api/links/${test_.id}`, {}, {}), { ok: true });
  assert.deepEqual((await api('GET', `/api/tickets/${t.id}/links`, {}, {})).map((l) => l.id), [pr.id]);
  await refusal(api('DELETE', `/api/links/${test_.id}`, {}, {}), 404, /not found/);
});

const all_ = (b) => Object.values(b.columns).flat().map((r) => r.title).sort();

test('board rows carry links; the ?link= filter and q search use them', async () => {
  const { api, db } = testApp();
  const a = await ticket(api, 'has open pr'); const b = await ticket(api, 'has merged pr'); const c = await ticket(api, 'failing test'); const d = await ticket(api, 'no links');
  const pa = await api('POST', `/api/tickets/${a.id}/links`, {}, { ref: 'https://github.com/o/r/pull/1', label: 'Alpha feature' });
  const pb = await api('POST', `/api/tickets/${b.id}/links`, {}, { ref: 'https://github.com/o/r/pull/2' });
  run(db, "UPDATE links SET state = 'open' WHERE id = ?", pa.id); run(db, "UPDATE links SET state = 'merged' WHERE id = ?", pb.id);
  await api('POST', `/api/tickets/${c.id}/links`, {}, { kind: 'test', ref: 'dbt build', state: 'fail' });
  const board = await api('GET', '/api/board', {}, {});
  const rowA = board.columns.backlog.find((r) => r.id === a.id);
  assert.deepEqual({ ...rowA.links[0] }, { kind: 'pr', ref: 'https://github.com/o/r/pull/1', label: 'Alpha feature', state: 'open' });
  assert.deepEqual(board.columns.backlog.find((r) => r.id === d.id).links, []);
  assert.deepEqual(all_(await api('GET', '/api/board', { link: 'pr' }, {})), ['has merged pr', 'has open pr']);
  assert.deepEqual(all_(await api('GET', '/api/board', { link: 'pr:merged' }, {})), ['has merged pr']);
  assert.deepEqual(all_(await api('GET', '/api/board', { link: 'pr:open' }, {})), ['has open pr']);
  assert.deepEqual(all_(await api('GET', '/api/board', { link: 'test:fail' }, {})), ['failing test']);
  assert.deepEqual(all_(await api('GET', '/api/board', { link: 'none' }, {})), ['no links']);
  await refusal(api('GET', '/api/board', { link: 'bogus' }, {}), 400, /link must be/);
  await refusal(api('GET', '/api/board', { link: "pr' OR 1=1 --" }, {}), 400, /link must be/);
  assert.deepEqual(all_(await api('GET', '/api/board', { link: "pr:x' OR '1'='1" }, {})), []); // a state is a placeholder, never SQL
  assert.deepEqual(all_(await api('GET', '/api/board', { q: 'pull/2' }, {})), ['has merged pr']); // matches a link ref
  assert.deepEqual(all_(await api('GET', '/api/board', { q: 'Alpha feature' }, {})), ['has open pr']); // matches a link label
  assert.equal(get(db, 'SELECT COUNT(*) n FROM links').n, 3);
});

test('home tasks carry links', async () => {
  const { api } = testApp();
  const t = await ticket(api, 'on home', { status: 'in_progress' });
  await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: PR });
  const home = await api('GET', '/api/home', {}, {});
  const task = home.tasks.find((x) => x.id === t.id);
  assert.equal(task.links.length, 1); assert.equal(task.links[0].kind, 'pr');
});

test('links_pr_poll_min is a whole number of minutes from 0 to 120', async () => {
  const { api } = testApp();
  assert.equal((await api('GET', '/api/settings', {}, {})).links_pr_poll_min, '10');
  assert.equal((await api('PATCH', '/api/settings', {}, { links_pr_poll_min: '0' })).links_pr_poll_min, '0');
  assert.equal((await api('PATCH', '/api/settings', {}, { links_pr_poll_min: '120' })).links_pr_poll_min, '120');
  await refusal(api('PATCH', '/api/settings', {}, { links_pr_poll_min: '121' }), 400, /links_pr_poll_min/);
  await refusal(api('PATCH', '/api/settings', {}, { links_pr_poll_min: 'x' }), 400, /links_pr_poll_min/);
  await refusal(api('PATCH', '/api/settings', {}, { links_pr_poll_min: '-1' }), 400, /links_pr_poll_min/);
  assert.equal((await api('GET', '/api/settings', {}, {})).links_pr_poll_min, '120');
});

const fakeFetch = (state = 'merged') => async () => ({ ok: true, state, label: 'Title', review: 'APPROVED', checks: { pass: 2, fail: 0, pending: 0 } });

test('refresh routes answer 503 without a link monitor', async () => {
  const { api } = testApp();
  const t = await ticket(api);
  const pr = await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: PR });
  await refusal(api('POST', `/api/links/${pr.id}/refresh`, {}, {}), 503, /not available/);
  await refusal(api('POST', `/api/tickets/${t.id}/links/refresh`, {}, {}), 503, /not available/);
});

test('POST /api/links/:id/refresh reads the PR state; other kinds and unknown links are refused', async () => {
  const { api } = testApp({ links: (db) => new LinkMonitor({ db, fetch: fakeFetch('merged') }) });
  const t = await ticket(api);
  const pr = await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: PR });
  const up = await api('POST', `/api/links/${pr.id}/refresh`, {}, {});
  assert.deepEqual([up.state, up.label, up.detail.review], ['merged', 'Title', 'APPROVED']);
  const url = await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: 'https://example.com' });
  await refusal(api('POST', `/api/links/${url.id}/refresh`, {}, {}), 400, /only pull request links have a state/);
  await refusal(api('POST', '/api/links/999/refresh', {}, {}), 404, /not found/);
});

test('POST /api/tickets/:id/links/refresh refreshes every PR and returns the list', async () => {
  const { api } = testApp({ links: (db) => new LinkMonitor({ db, fetch: fakeFetch('open') }) });
  const t = await ticket(api);
  await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: PR });
  await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: 'https://github.com/o/r/pull/2' });
  await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: 'https://example.com' });
  const list = await api('POST', `/api/tickets/${t.id}/links/refresh`, {}, {});
  assert.deepEqual(list.map((l) => [l.kind, l.state]), [['pr', 'open'], ['pr', 'open'], ['url', '']]);
  await refusal(api('POST', '/api/tickets/999/links/refresh', {}, {}), 404, /ticket not found/);
});

// Reveal: show a file link in Finder. Only existing files under the home folder; the app shows them, nothing is opened.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function revealSetup() {
  const shown = [];
  const t = testApp({ revealPath: (p) => shown.push(p) });
  const home = fs.mkdtempSync(path.join(os.homedir(), '.cb-reveal-test-'));
  const outside = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cb-reveal-out-'));
  return { ...t, shown, home, outside, clean: () => { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); } };
}
const fileLink = async (api, ref) => { const tk = await ticket(api); return api('POST', `/api/tickets/${tk.id}/links`, {}, { ref, kind: 'file' }); };

test('reveal: a good file under the home folder calls the app once with the real path', async () => {
  const { api, shown, home, clean } = revealSetup();
  try {
    const f = path.join(home, 'notes.md'); fs.writeFileSync(f, 'x');
    const link = await fileLink(api, f);
    assert.deepEqual(await api('POST', `/api/links/${link.id}/reveal`, {}, {}), { ok: true });
    assert.deepEqual(shown, [fs.realpathSync(f)]);
    const folder = await fileLink(api, home); // a folder under home is fine too
    await api('POST', `/api/links/${folder.id}/reveal`, {}, {});
    assert.equal(shown.length, 2);
  } finally { clean(); }
});

test('reveal: a path outside the home folder is 400, a missing file is 404, nothing is shown', async () => {
  const { api, shown, home, outside, clean } = revealSetup();
  try {
    const out = path.join(outside, 'a.txt'); fs.writeFileSync(out, 'x');
    await refusal(api('POST', `/api/links/${(await fileLink(api, out)).id}/reveal`, {}, {}), 400, /home folder/);
    await refusal(api('POST', `/api/links/${(await fileLink(api, path.join(home, 'gone.md'))).id}/reveal`, {}, {}), 404, /does not exist/);
    await refusal(api('POST', '/api/links/999/reveal', {}, {}), 404, /link not found/);
    assert.deepEqual(shown, []);
  } finally { clean(); }
});

test('reveal: a symlink inside home that points outside is 400', async () => {
  const { api, shown, home, outside, clean } = revealSetup();
  try {
    const target = path.join(outside, 'secret.txt'); fs.writeFileSync(target, 'x');
    const sneaky = path.join(home, 'looks-fine.txt'); fs.symlinkSync(target, sneaky);
    await refusal(api('POST', `/api/links/${(await fileLink(api, sneaky)).id}/reveal`, {}, {}), 400, /home folder/);
    const dirLink = path.join(home, 'dir'); fs.symlinkSync(outside, dirLink);
    await refusal(api('POST', `/api/links/${(await fileLink(api, path.join(dirLink, 'secret.txt'))).id}/reveal`, {}, {}), 400, /home folder/);
    assert.deepEqual(shown, []);
  } finally { clean(); }
});

test('reveal: only file links can be revealed', async () => {
  const { api, shown, clean } = revealSetup();
  try {
    const tk = await ticket(api);
    const url = await api('POST', `/api/tickets/${tk.id}/links`, {}, { ref: 'https://example.com/a' });
    await refusal(api('POST', `/api/links/${url.id}/reveal`, {}, {}), 400, /only file links/);
    assert.deepEqual(shown, []);
  } finally { clean(); }
});

test('reveal: without the app (no parent process) the route says it works in the app only', async () => {
  const { api, home, clean } = (() => { const t = testApp(); const home = fs.mkdtempSync(path.join(os.homedir(), '.cb-reveal-test-')); return { ...t, home, clean: () => fs.rmSync(home, { recursive: true, force: true }) }; })();
  try {
    const f = path.join(home, 'a.md'); fs.writeFileSync(f, 'x');
    await refusal(api('POST', `/api/links/${(await fileLink(api, f)).id}/reveal`, {}, {}), 400, /^Reveal works in the app$/);
  } finally { clean(); }
});

test('a hand PATCH makes the link yours; note links are refused by POST and PATCH', async () => {
  const { api, db } = testApp();
  const t = await ticket(api);
  const { addLink } = await import('../src/links/store.js');
  const l = addLink(db, t.id, { kind: 'test', ref: 'suite', source: 'claude', state: 'pending' }).link;
  assert.equal((await api('PATCH', `/api/links/${l.id}`, {}, { state: 'fail' })).source, 'you');
  await refusal(api('POST', `/api/tickets/${t.id}/links`, {}, { ref: 'a note', kind: 'note' }), 400, /note/);
  await refusal(api('PATCH', `/api/links/${l.id}`, {}, { kind: 'note' }), 400, /note/);
  assert.equal(get(db, "SELECT COUNT(*) n FROM links WHERE kind = 'note'").n, 0);
});

test('a kind change uses the configured Jira site, so a browse URL can become a jira link', async () => {
  const { api } = testApp();
  const t = await ticket(api);
  const l = await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: 'https://accelins.atlassian.net/browse/AC-5', kind: 'url' });
  assert.equal(l.kind, 'url');
  const moved = await api('PATCH', `/api/links/${l.id}`, {}, { kind: 'jira' });
  assert.deepEqual([moved.kind, moved.ref], ['jira', 'AC-5']);
});

test('board search treats % and _ literally in the ticket and link clauses', async () => {
  const { api } = testApp();
  const a = await ticket(api, '100% done'); const b = await ticket(api, 'plain title'); const c = await ticket(api, 'snake_case'); const d = await ticket(api, 'snakeXcase');
  await api('POST', `/api/tickets/${b.id}/links`, {}, { ref: 'https://example.com/a', label: 'ten%off' });
  const titles = async (q) => all_(await api('GET', '/api/board', { q }, {}));
  assert.deepEqual(await titles('%'), ['100% done', 'plain title']); // a literal % in a title, and in the label of a link
  assert.deepEqual(await titles('0% d'), ['100% done']);
  assert.deepEqual(await titles('ai%ti'), []);        // % is not a wildcard
  assert.deepEqual(await titles('ten%off'), ['plain title']);
  assert.deepEqual(await titles('snake_case'), ['snake_case']); // _ is not a wildcard
  assert.deepEqual(await titles('\\'), []);
  assert.deepEqual(await titles('plain'), ['plain title']);
  void a; void c; void d;
});

test('refreshing a link that was deleted meanwhile is a 404, not a null', async () => {
  const gone = { refresh: async () => null, refreshTicket: async () => [] };
  const { api } = testApp({ links: gone });
  const t = await ticket(api);
  const pr = await api('POST', `/api/tickets/${t.id}/links`, {}, { ref: PR });
  await refusal(api('POST', `/api/links/${pr.id}/refresh`, {}, {}), 404, /link not found/);
});

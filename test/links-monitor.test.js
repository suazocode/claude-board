import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run, sqlNow } from '../src/db.js';
import { setSetting } from '../src/settings.js';
import { addLink, listLinks } from '../src/links/store.js';
import { LinkMonitor } from '../src/links/monitor.js';

const T0 = Date.parse('2026-11-17T10:00:00Z');
const prUrl = (n) => `https://github.com/a/b/pull/${n}`;
function setup({ fetch, poll } = {}) {
  const db = openDb(':memory:');
  run(db, "INSERT INTO tickets (title, status) VALUES ('t', 'in_progress')");
  if (poll !== undefined) setSetting(db, 'links_pr_poll_min', poll);
  const clock = { t: T0 };
  const calls = [];
  const f = fetch || (async (ref) => { calls.push(ref); return { ok: true, state: 'open', label: `title ${ref.split('/').pop()}`, review: 'APPROVED', checks: { pass: 1, fail: 0, pending: 0 } }; });
  const wrapped = async (ref) => { calls.push(ref); return f(ref); };
  const mon = new LinkMonitor({ db, fetch: fetch ? wrapped : f, now: () => clock.t });
  return { db, mon, clock, calls };
}

test('due: open, draft and unknown PRs on open tickets, oldest check first, at most 30', () => {
  const { db, mon } = setup();
  for (let i = 1; i <= 35; i++) {
    const { link } = addLink(db, 1, { kind: 'pr', ref: prUrl(i) });
    run(db, 'UPDATE links SET checked_at = ? WHERE id = ?', i <= 3 ? sqlNow(T0 - (60 - i) * 60000) : '', link.id);
  }
  const due = mon.due();
  assert.equal(due.length, 30);
  assert.deepEqual(due.slice(0, 27).map((l) => l.checked_at).every((c) => c === ''), true); // never-checked first (ascending sort)
  assert.equal(addLink(db, 1, { kind: 'url', ref: 'https://x.io' }).link.kind, 'url');
  assert.ok(due.every((l) => l.kind === 'pr'));
});

test('a link checked inside the interval is not due; once the interval passes it is', async () => {
  const { db, mon, clock } = setup({ poll: '10' });
  addLink(db, 1, { kind: 'pr', ref: prUrl(1) });
  await mon.tick();
  assert.equal(listLinks(db, 1)[0].state, 'open');
  assert.equal(mon.due().length, 0);
  clock.t += 9 * 60000; assert.equal(mon.due().length, 0);
  clock.t += 2 * 60000; assert.equal(mon.due().length, 1);
});

test('links_pr_poll_min = 0 means nothing is due; merged, closed and Done-ticket PRs are never due', () => {
  const { db, mon } = setup({ poll: '0' });
  addLink(db, 1, { kind: 'pr', ref: prUrl(1) });
  assert.equal(mon.due().length, 0);
  setSetting(db, 'links_pr_poll_min', '10');
  assert.equal(mon.due().length, 1);
  run(db, "UPDATE links SET state = 'merged'"); assert.equal(mon.due().length, 0);
  run(db, "UPDATE links SET state = 'closed'"); assert.equal(mon.due().length, 0);
  run(db, "UPDATE links SET state = 'draft'"); assert.equal(mon.due().length, 1);
  run(db, "UPDATE tickets SET status = 'done'"); assert.equal(mon.due().length, 0);
});

test('refresh stores state, title, review and checks; a later refresh replaces the title', async () => {
  const { db, mon, clock } = setup();
  const { link } = addLink(db, 1, { kind: 'pr', ref: prUrl(7), label: 'typed by hand' });
  const up = await mon.refresh(link.id);
  assert.deepEqual([up.state, up.label, up.detail.review, up.checked_at], ['open', 'title 7', 'APPROVED', sqlNow(clock.t)]);
  assert.deepEqual({ ...up.detail.checks }, { pass: 1, fail: 0, pending: 0 });
  assert.equal(await mon.refresh(99999), null);
});

test('a failed fetch keeps the old state, stores detail.error and still stamps checked_at', async () => {
  let n = 0;
  const { db, mon, clock } = setup({ fetch: async () => (++n === 1 ? { ok: true, state: 'draft', label: 'P', review: '', checks: { pass: 0, fail: 0, pending: 0 } } : { ok: false, error: 'gh is not signed in' }) });
  const { link } = addLink(db, 1, { kind: 'pr', ref: prUrl(2) });
  await mon.refresh(link.id);
  clock.t += 1000;
  const bad = await mon.refresh(link.id);
  assert.equal(bad.state, 'draft'); assert.equal(bad.label, 'P'); assert.equal(bad.detail.error, 'gh is not signed in'); assert.equal(bad.checked_at, sqlNow(clock.t));
  assert.equal(mon.due().length, 0); // not hammered
});

test('refreshTicket refreshes every PR of the ticket, merged ones too, and skips other kinds', async () => {
  const { db, mon, calls } = setup({ fetch: async () => ({ ok: true, state: 'open', label: 'reopened', review: '', checks: { pass: 0, fail: 0, pending: 0 } }) });
  const a = addLink(db, 1, { kind: 'pr', ref: prUrl(1) }).link; addLink(db, 1, { kind: 'pr', ref: prUrl(2) });
  addLink(db, 1, { kind: 'url', ref: 'https://x.io' });
  run(db, "UPDATE links SET state = 'merged' WHERE id = ?", a.id);
  const list = await mon.refreshTicket(1);
  assert.equal(calls.length, 2);
  assert.deepEqual(list.map((l) => l.kind), ['pr', 'pr', 'url']);
  assert.equal(listLinks(db, 1)[0].state, 'open');
});

test('overlapping ticks do not run twice, and fetches run one at a time', async () => {
  let release; let active = 0; let maxActive = 0;
  const gate = new Promise((r) => { release = r; });
  const { db, mon, calls } = setup({ fetch: async () => { active++; maxActive = Math.max(maxActive, active); await gate; active--; return { ok: true, state: 'open', label: '', review: '', checks: { pass: 0, fail: 0, pending: 0 } }; } });
  addLink(db, 1, { kind: 'pr', ref: prUrl(1) }); addLink(db, 1, { kind: 'pr', ref: prUrl(2) });
  const first = mon.tick(); const second = mon.tick();
  await second; // returns at once: busy
  assert.equal(calls.length, 1);
  release(); await first;
  assert.equal(calls.length, 2); assert.equal(maxActive, 1);
});

test('start and stop manage a timer that does not keep the process alive', () => {
  const { mon } = setup();
  mon.start(); mon.start();
  assert.ok(mon.timer); mon.stop(); assert.equal(mon.timer, null); assert.equal(mon.first, null);
});

test('refreshes share one serial queue: a manual refresh never overlaps a tick or another refresh, and one link is not read twice at once', async () => {
  let release; let active = 0; let maxActive = 0;
  const gate = new Promise((r) => { release = r; });
  const { db, mon, calls } = setup({ fetch: async () => { active++; maxActive = Math.max(maxActive, active); await gate; active--; return { ok: true, state: 'open', label: '', review: '', checks: { pass: 0, fail: 0, pending: 0 } }; } });
  const a = addLink(db, 1, { kind: 'pr', ref: prUrl(1) }).link; const b = addLink(db, 1, { kind: 'pr', ref: prUrl(2) }).link;
  const ticking = mon.tick();                       // reads a first
  const manualA = mon.refresh(a.id);                // same link, already being read: shares that read
  const manualB = mon.refresh(b.id);                // another link: waits its turn
  const whole = mon.refreshTicket(1);               // queues behind
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.length, 1);
  release();
  await Promise.all([ticking, manualA, manualB, whole]);
  assert.equal(maxActive, 1);
  assert.equal(calls.length, 2); // each link read once: later requests share the read already in flight
});

test('refreshTicket reads at most 10 PRs per call, least recently checked first', async () => {
  const { db, mon, clock, calls } = setup();
  for (let i = 1; i <= 12; i++) { const { link } = addLink(db, 1, { kind: 'pr', ref: prUrl(i) }); run(db, 'UPDATE links SET checked_at = ? WHERE id = ?', i <= 2 ? sqlNow(clock.t + i * 1000) : sqlNow(clock.t - (100 - i) * 1000), link.id); }
  const list = await mon.refreshTicket(1);
  assert.equal(calls.length, 10);
  assert.equal(calls.includes(prUrl(1)) || calls.includes(prUrl(2)), false); // the two checked most recently are left for next time
  assert.equal(list.length, 12);
});

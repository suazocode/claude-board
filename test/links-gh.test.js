import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { parsePr, readPr, fetchPr } from '../src/links/gh.js';

// A fake spawn for gh: records the call, answers with a scripted output and exit code.
function fakeGh({ code = 0, out = '', hang = false, fail = '' } = {}) {
  const calls = [];
  const impl = (bin, args, opts) => {
    calls.push({ bin, args, opts });
    if (fail) throw Object.assign(new Error(fail), { code: fail });
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.pid = 99999999; p.kill = () => {};
    p.stdout.setEncoding = () => {}; p.stderr.setEncoding = () => {};
    if (!hang) setImmediate(() => { if (out) p.stdout.emit('data', out); p.emit('close', code); });
    return p;
  };
  return { impl, calls };
}
const withGh = (fn) => async () => { if (!fs.existsSync('/opt/homebrew/bin/gh') && !fs.existsSync('/usr/local/bin/gh') && !fs.existsSync('/usr/bin/gh')) return; await fn(); };
const PR = 'https://github.com/a/b/pull/934';

test('parsePr accepts only the canonical pull request URL', () => {
  assert.deepEqual({ ...parsePr(PR) }, { owner: 'a', repo: 'b', number: '934' });
  for (const bad of [`${PR}/files`, `${PR}?x=1`, `${PR} --extra`, `x${PR}`, 'javascript:alert(1)', 'https://github.com/a/b/issues/9', 'http://github.com/a/b/pull/9', '', '--repo', 'https://github.com/a/b/pull/0', 'https://github.com/a/./pull/5', 'https://github.com/a/../pull/5', 'https://github.com/a/b/pull/12abc']) assert.equal(parsePr(bad), null, bad);
});

test('readPr maps state, draft, review and a mixed check roll-up', () => {
  assert.equal(readPr({ state: 'OPEN', isDraft: false }).state, 'open');
  assert.equal(readPr({ state: 'OPEN', isDraft: true }).state, 'draft');
  assert.equal(readPr({ state: 'MERGED', isDraft: false }).state, 'merged');
  assert.equal(readPr({ state: 'CLOSED', isDraft: true }).state, 'closed');
  for (const r of ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED', '']) assert.equal(readPr({ state: 'OPEN', reviewDecision: r }).review, r);
  const mixed = readPr({ state: 'OPEN', title: 'Fix it', statusCheckRollup: [
    { conclusion: 'SUCCESS', status: 'COMPLETED' }, { conclusion: 'FAILURE' }, { status: 'IN_PROGRESS', conclusion: '' }, { conclusion: 'SKIPPED' },
  ] });
  assert.deepEqual({ ...mixed.checks }, { pass: 2, fail: 1, pending: 1 });
  assert.equal(mixed.label, 'Fix it');
  assert.deepEqual({ ...readPr('{"state":"OPEN","statusCheckRollup":[{"state":"SUCCESS"},{"state":"PENDING"}]}').checks }, { pass: 1, fail: 0, pending: 1 }); // commit statuses use state
  assert.equal(readPr({ state: 'OPEN', title: 'x'.repeat(300) }).label.length, 200);
  assert.deepEqual({ ...readPr({ state: 'OPEN', statusCheckRollup: null }).checks }, { pass: 0, fail: 0, pending: 0 });
});

test('fetchPr builds the argument list from the parsed URL only, with no shell', withGh(async () => {
  const g = fakeGh({ out: '{"state":"MERGED","isDraft":false,"title":"Done","reviewDecision":"APPROVED","statusCheckRollup":[]}' });
  const r = await fetchPr(PR, { spawnImpl: g.impl });
  assert.deepEqual([r.ok, r.state, r.label, r.review], [true, 'merged', 'Done', 'APPROVED']);
  assert.deepEqual(g.calls[0].args, ['pr', 'view', '934', '--repo', 'a/b', '--json', 'state,isDraft,title,reviewDecision,statusCheckRollup']);
  assert.equal(g.calls[0].opts.shell, false); assert.equal(g.calls[0].opts.detached, true);
  assert.equal('GH_TOKEN' in g.calls[0].opts.env, false);
}));

test('fetchPr failures come back as an error, never a throw', withGh(async () => {
  const bad = await fetchPr(PR, { spawnImpl: fakeGh({ code: 1, out: 'GraphQL: Could not resolve to a PullRequest' }).impl });
  assert.equal(bad.ok, false); assert.match(bad.error, /could not read a\/b#934/);
  assert.match((await fetchPr(PR, { spawnImpl: fakeGh({ out: 'not json' }).impl })).error, /not JSON/);
  assert.match((await fetchPr(PR, { spawnImpl: fakeGh({ fail: 'ENOENT' }).impl })).error, /could not start gh/);
  const started = Date.now();
  const hung = await fetchPr(PR, { timeoutMs: 60, spawnImpl: fakeGh({ hang: true }).impl });
  assert.equal(hung.ok, false); assert.match(hung.error, /did not answer within/);
  assert.ok(Date.now() - started < 2000);
}));

test('an invalid ref never spawns', async () => {
  const g = fakeGh();
  for (const ref of ['javascript:alert(1)', `${PR}/files`, '--version', '']) { const r = await fetchPr(ref, { spawnImpl: g.impl }); assert.equal(r.ok, false); assert.match(r.error, /not a pull request link/); }
  assert.equal(g.calls.length, 0);
});

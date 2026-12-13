import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { tokenize, parseCheck, checkCommand, runWatchCheck, resolveInside, checkEnv, ALLOWED_HELP } from '../src/runner/watch-check.js';

const tmp = () => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cb-wc-'));

test('tokenize: words, single and double quotes, no escapes, nothing expands', () => {
  assert.deepEqual(tokenize('file-contains build.log "Done. PASS=3"'), ['file-contains', 'build.log', 'Done. PASS=3']);
  assert.deepEqual(tokenize("file-contains a 'x y'  ''"), ['file-contains', 'a', 'x y', '']);
  assert.deepEqual(tokenize('file-exists $HOME/x; rm -rf y'), ['file-exists', '$HOME/x;', 'rm', '-rf', 'y']); // plain text, never executed
  assert.throws(() => tokenize(''), /empty/);
  assert.throws(() => tokenize('a "b'), /quote is not closed/);
  assert.throws(() => tokenize('a\nb'), /line break/);
  assert.throws(() => tokenize('a\u0000b'), /control character/);
  assert.throws(() => tokenize('x'.repeat(1001)), /longer than/);
});

test('only the six check types are accepted, with exactly the arguments they take', () => {
  const ok = ['file-exists /tmp/x', 'file-missing build.lock', 'file-contains build.log "Completed successfully"', 'pid-exited 4242', 'gh-pr-checks 934 accelins/data-domain-policy', 'gh-run-done 12345 accelins/data-domain-policy'];
  for (const c of ok) assert.equal(checkCommand(c), null, c);
  const bad = [
    'ls', 'cat /etc/hosts', 'test -f /tmp/x', 'git fetch', 'ps -A', 'pgrep -f token', 'sort -o x y', 'uniq - out', 'jq -n env', 'gh api -iXPOST x', 'gh pr checks 1 --repo a/b', 'rm -rf x', '/bin/ls',
    'file-exists', 'file-exists a b', 'file-contains a', 'file-contains a ""', 'pid-exited abc', 'pid-exited 1', 'pid-exited -9', 'pid-exited 12 34',
    'gh-pr-checks 934', 'gh-pr-checks x a/b', 'gh-pr-checks 934 a', 'gh-pr-checks 934 https://evil.example/x', 'gh-pr-checks 934 ../x/y', 'gh-run-done 0 a/b', 'gh-run-done 1 a/b/c', 'gh-run-done 1 -a/b',
  ];
  for (const c of bad) { const why = checkCommand(c); assert.ok(why, c); assert.match(why, /^check refused: /); assert.ok(why.includes(ALLOWED_HELP), `${c}: refusal says what is allowed`); }
  assert.deepEqual(parseCheck('pid-exited 77'), { type: 'pid-exited', args: ['77'] });
});

test('file-exists and file-missing, with paths relative to the run folder', async () => {
  const cwd = tmp();
  fs.writeFileSync(path.join(cwd, 'done.flag'), 'x');
  assert.deepEqual(await runWatchCheck('file-exists done.flag', { cwd }), { code: 0, output: 'done.flag exists', error: '' });
  assert.equal((await runWatchCheck('file-exists nope.flag', { cwd })).code, 1);
  assert.equal((await runWatchCheck('file-missing nope.flag', { cwd })).code, 0);
  assert.equal((await runWatchCheck('file-missing done.flag', { cwd })).code, 1);
  assert.equal((await runWatchCheck(`file-exists ${path.join(cwd, 'done.flag')}`, { cwd: os.tmpdir() })).code, 0); // absolute, inside a temp folder
});

test('file-contains looks for plain text in the last 1 MB and reports the matching line', async () => {
  const cwd = tmp();
  const log = path.join(cwd, 'build.log');
  fs.writeFileSync(log, `${'x'.repeat(2 * 1048576)}\nstep 1\nCompleted successfully in 3 min\n`);
  const r = await runWatchCheck('file-contains build.log "Completed successfully"', { cwd });
  assert.deepEqual([r.code, r.output], [0, 'Completed successfully in 3 min']);
  assert.equal((await runWatchCheck('file-contains build.log "Failed"', { cwd })).code, 1);
  fs.writeFileSync(log, `needle\n${'x'.repeat(2 * 1048576)}\n`);
  assert.equal((await runWatchCheck('file-contains build.log "needle"', { cwd })).code, 1); // older than the last 1 MB
  assert.equal((await runWatchCheck('file-contains .* "a"', { cwd })).code, 1); // a pattern is not special: the file is just not there
  const missing = await runWatchCheck('file-contains none.log "a"', { cwd });
  assert.deepEqual([missing.code, missing.output], [1, 'the file does not exist yet']);
});

test('a path cannot leave the working folder or the temp folders: .., absolute paths, symlinks', async () => {
  const cwd = tmp(); const outside = path.join(os.homedir(), '.cb-wc-never');
  for (const p of ['../../../../etc/hosts', '/etc/hosts', os.homedir(), outside, '/']) {
    const r = await runWatchCheck(`file-exists ${p}`, { cwd });
    assert.equal(r.code, null, p); assert.match(r.error, /outside the working folder and the temp folders/, p);
  }
  fs.symlinkSync('/etc', path.join(cwd, 'etc-link'));
  const viaLink = await runWatchCheck('file-exists etc-link/hosts', { cwd });
  assert.match(viaLink.error, /outside/);
  assert.match((await runWatchCheck('file-contains etc-link/hosts "localhost"', { cwd })).error, /outside/);
  assert.match(resolveInside('x', '').error, /no longer recorded/);
});

test('pid-exited: a live process is not done, a gone one is', async () => {
  assert.equal((await runWatchCheck(`pid-exited ${process.pid}`, { cwd: '/tmp' })).code, 1);
  assert.equal((await runWatchCheck('pid-exited 2147483000', { cwd: '/tmp' })).code, 0);
});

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

test('gh-pr-checks runs gh with arguments the board builds, a tiny environment and a neutral folder; passes when nothing is pending', withGh(async () => {
  for (const [code, pass, said] of [[0, 0, /^all checks passed/], [1, 0, /^some checks FAILED/], [8, 1, /pending/]]) {
    const g = fakeGh({ code, out: code === 8 ? 'build pending' : 'build pass' });
    const r = await runWatchCheck('gh-pr-checks 934 accelins/data-domain-policy', { cwd: '/some/repo', spawnImpl: g.impl });
    assert.equal(r.code, pass);
    assert.match(r.output, said);
    assert.deepEqual(g.calls[0].args, ['pr', 'checks', '934', '--repo', 'accelins/data-domain-policy']);
    assert.equal(g.calls[0].opts.shell, false); assert.equal(g.calls[0].opts.detached, true); assert.notEqual(g.calls[0].opts.cwd, '/some/repo');
  }
  const odd = await runWatchCheck('gh-pr-checks 934 a/b', { cwd: '/x', spawnImpl: fakeGh({ code: 4, out: 'HTTP 404: Not Found' }).impl });
  assert.equal(odd.code, null); assert.match(odd.error, /gh could not read the checks: HTTP 404/);
}));

test('gh-run-done reads the run status as JSON: completed passes whatever the conclusion, anything else waits', withGh(async () => {
  const run = (out, code = 0) => runWatchCheck('gh-run-done 12345 a/b', { cwd: '/x', spawnImpl: fakeGh({ code, out }).impl });
  const done = await run('{"status":"completed","conclusion":"failure"}');
  assert.deepEqual([done.code, done.output], [0, 'status=completed conclusion=failure']);
  assert.equal((await run('{"status":"in_progress","conclusion":""}')).code, 1);
  assert.match((await run('not json')).error, /not JSON/);
  assert.match((await run('no such run', 1)).error, /gh could not read the run/);
  const g = fakeGh({ out: '{"status":"queued"}' });
  await runWatchCheck('gh-run-done 12345 a/b', { cwd: '/x', spawnImpl: g.impl });
  assert.deepEqual(g.calls[0].args, ['run', 'view', '12345', '--repo', 'a/b', '--json', 'status,conclusion']);
}));

test('a gh that cannot start or hangs ends the check at the deadline with an error, killing its group', withGh(async () => {
  assert.match((await runWatchCheck('gh-pr-checks 1 a/b', { cwd: '/x', spawnImpl: fakeGh({ fail: 'ENOENT' }).impl })).error, /could not start gh: ENOENT/);
  const started = Date.now();
  const r = await runWatchCheck('gh-pr-checks 1 a/b', { cwd: '/x', timeoutMs: 60, spawnImpl: fakeGh({ hang: true }).impl });
  assert.equal(r.code, null); assert.match(r.error, /did not answer within/);
  assert.ok(Date.now() - started < 2000);
}));

test('the check environment has no tokens and no board variables', () => {
  const env = checkEnv({ HOME: '/Users/x', GH_TOKEN: 'secret', GITHUB_TOKEN: 's', CLAUDE_BOARD_TOKEN: 't', PATH: './node_modules/.bin' });
  assert.deepEqual(Object.keys(env).sort(), ['GH_NO_UPDATE_NOTIFIER', 'GH_PROMPT_DISABLED', 'GH_SPINNER_DISABLED', 'HOME', 'LANG', 'NO_COLOR', 'PATH']);
  assert.equal(env.PATH.includes('node_modules'), false);
  assert.ok(env.PATH.split(':').every((p) => path.isAbsolute(p)));
});

test('a refused check resolves with an error and never touches the disk or runs anything', async () => {
  const cwd = tmp(); const canary = path.join(cwd, 'canary');
  fs.writeFileSync(canary, 'keep');
  for (const c of [`uniq - ${canary}`, `sort -o ${canary} x`, `git fetch . HEAD:refs/heads/x`, `file-exists ${canary}; rm ${canary}`]) {
    const r = await runWatchCheck(c, { cwd });
    assert.equal(r.code, null); assert.match(r.error, /check refused/, c);
  }
  assert.equal(fs.readFileSync(canary, 'utf8'), 'keep');
});

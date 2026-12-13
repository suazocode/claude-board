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

test('set rejects multi-line values without calling security, and stores trimmed values', async () => {
  const { exec, calls, store } = fakeExec();
  const s = makeSecrets({ exec, platform: 'darwin' });
  await assert.rejects(s.set('slack_token', 'a\nb'), /single/);
  assert.equal(calls.length, 0);
  await s.set('slack_token', '  tok  ');
  assert.equal(store.get('Claude Board/slack_token'), 'tok');
  assert.equal(await s.get('slack_token'), 'tok');
  const { set } = s; // detached use still works
  await set('slack_token', 'again');
  assert.equal(await s.get('slack_token'), 'again');
});

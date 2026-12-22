// Token storage on Windows: encrypted by Windows for the signed-in user (DPAPI, through Windows PowerShell), one file per token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeSecrets } from '../src/slack/secrets.js';

const TOKEN = 'xoxp-1 "quoted" $env:X é';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cb-sec-'));
const fileIn = (dir) => path.join(dir, 'Claude Board', 'secrets', 'slack_token');

// Stands in for powershell.exe: base64 in, base64 out, "encrypting" by reversing the bytes.
function fakePowerShell({ fail = '', keep = true } = {}) {
  const calls = [];
  const exec = (cmd, args, opts, cb) => {
    calls.push({ cmd, args, opts });
    return { stdin: { on() {}, end(s) { queueMicrotask(() => {
      if (fail) return cb(Object.assign(new Error('Command failed'), { code: 1 }), '', fail);
      cb(null, `${keep ? Buffer.from(s, 'base64').reverse().toString('base64') : ''}\r\n`, '');
    }); } } };
  };
  return { exec, calls };
}
const setup = (o) => {
  const dir = tmp(); const ps = fakePowerShell(o);
  const env = { LOCALAPPDATA: dir, SystemRoot: path.join(dir, 'Windows'), PSModulePath: 'from PowerShell 7' };
  return { dir, ps, s: makeSecrets({ exec: ps.exec, platform: 'win32', env }) };
};

test('windows: a token is saved encrypted, read back and removed, and is never on a command line or in the file', async () => {
  const { dir, ps, s } = setup();
  assert.equal(s.available, true);
  assert.equal(await s.get('slack_token'), '');
  assert.equal(ps.calls.length, 0); // nothing saved: PowerShell is not started
  await s.set('slack_token', `  ${TOKEN}  `);
  assert.equal(await s.get('slack_token'), TOKEN);
  assert.equal(await s.get('jira_token'), '');
  const onDisk = fs.readFileSync(fileIn(dir), 'utf8');
  for (const form of [TOKEN, Buffer.from(TOKEN).toString('base64')]) {
    assert.equal(onDisk.includes(form), false);
    assert.ok(ps.calls.every((c) => !c.args.join(' ').includes(form)));
  }
  await s.del('slack_token');
  assert.equal(await s.get('slack_token'), '');
  await s.del('slack_token'); // deleting a missing item is not an error
});

test('windows: PowerShell starts hidden from the system folder, without the profile or PowerShell 7\'s module path', async () => {
  const { dir, ps, s } = setup();
  await s.set('slack_token', 'x');
  const c = ps.calls[0];
  assert.equal(c.cmd, path.join(dir, 'Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  assert.ok(c.args.includes('-NoProfile') && c.args.includes('-NonInteractive'));
  assert.equal(c.opts.windowsHide, true);
  assert.equal('PSModulePath' in c.opts.env, false);
});

test('windows: a failed save keeps the token that was there before', async () => {
  const { dir, s } = setup();
  await s.set('slack_token', 'old');
  const env = { LOCALAPPDATA: dir, SystemRoot: dir };
  await assert.rejects(makeSecrets({ exec: fakePowerShell({ fail: 'blocked by policy' }).exec, platform: 'win32', env }).set('slack_token', 'new'), /blocked by policy/);
  await assert.rejects(makeSecrets({ exec: fakePowerShell({ keep: false }).exec, platform: 'win32', env }).set('slack_token', 'new'), /did not store/);
  assert.equal(await s.get('slack_token'), 'old');
});

test('windows: a file this user cannot decrypt says to save the token again', async () => {
  const { dir, s } = setup();
  await s.set('slack_token', 'x');
  const broken = makeSecrets({ exec: fakePowerShell({ fail: 'Key not valid for use in specified state.' }).exec, platform: 'win32', env: { LOCALAPPDATA: dir, SystemRoot: dir } });
  await assert.rejects(broken.get('slack_token'), /save it again in Settings.*Key not valid/s);
});

test('windows: multi-line values and odd names are refused before anything runs', async () => {
  const { ps, s } = setup();
  await assert.rejects(s.set('slack_token', 'a\nb'), /single/);
  await assert.rejects(s.set('../x', 'a'), /name/);
  assert.equal(ps.calls.length, 0);
});

test('on Windows: a real round trip, which another entry name cannot decrypt', { skip: process.platform !== 'win32' && 'needs Windows' }, async () => {
  const dir = tmp();
  const s = makeSecrets({ env: { ...process.env, LOCALAPPDATA: dir } });
  await s.set('slack_token', TOKEN);
  assert.equal(await s.get('slack_token'), TOKEN);
  assert.equal(fs.readFileSync(fileIn(dir), 'utf8').includes(TOKEN), false);
  fs.copyFileSync(fileIn(dir), path.join(path.dirname(fileIn(dir)), 'jira_token'));
  await assert.rejects(s.get('jira_token'), /save it again/);
  await s.del('slack_token');
  assert.equal(await s.get('slack_token'), '');
});

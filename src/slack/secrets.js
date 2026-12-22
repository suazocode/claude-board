import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { envVar, isWin, winSystemDir } from '../runner/platform.js';

const SERVICE = 'Claude Board';
const NOT_FOUND = 44; // errSecItemNotFound
const quote = (s) => `"${String(s).replace(/["\\]/g, '\\$&')}"`;

function cleanValue(value) {
  const v = String(value).trim();
  if (!v || /[\r\n\0]/.test(v)) throw new Error('the value must be a single non-empty line');
  return v;
}

// On Windows each token is a file under %LOCALAPPDATA%\Claude Board\secrets, encrypted by Windows for the signed-in user (DPAPI):
// another account, or the file copied to another computer, cannot read it. Windows PowerShell, which every Windows has, does the
// encrypting. Values go in and come out as base64 over stdin and stdout, never as an argument, and base64 also keeps the console's
// code page out of it. The entry's name is mixed in, so one token's file does not work as another's.
function windowsSecrets({ exec, env }) {
  const dir = path.join(envVar(env, 'LOCALAPPDATA'), SERVICE, 'secrets');
  const fileOf = (account) => { if (!/^[a-z_]+$/.test(account)) throw new Error('not a secret name'); return path.join(dir, account); };
  // PowerShell 7 puts its own module folders in PSModulePath, which breaks Windows PowerShell when the board was started from it.
  const childEnv = Object.fromEntries(Object.entries(env).filter(([k]) => k.toUpperCase() !== 'PSMODULEPATH'));
  const dpapi = (verb, account, base64) => new Promise((resolve, reject) => {
    const script = "$ErrorActionPreference = 'Stop'; [void][Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a'); "
      + `$name = [Text.Encoding]::UTF8.GetBytes('${SERVICE}/${account}'); $in = [Convert]::FromBase64String([Console]::In.ReadToEnd()); `
      + `[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${verb}($in, $name, 'CurrentUser')))`;
    const child = exec(path.join(winSystemDir(env), 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20000, windowsHide: true, env: childEnv }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || '').trim().split('\n')[0].trim() || (err.killed ? 'Windows PowerShell did not answer in time' : `Windows PowerShell could not run (${err.code})`)));
      resolve(String(stdout).trim());
    });
    child.stdin?.on?.('error', () => {}); child.stdin.end(base64);
  });
  const decrypt = async (account, sealed) => Buffer.from(await dpapi('Unprotect', account, sealed), 'base64').toString('utf8');
  return {
    available: true, place: 'Windows',
    async get(account) {
      let sealed;
      try { sealed = fs.readFileSync(fileOf(account), 'utf8').trim(); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
      try { return await decrypt(account, sealed); }
      catch (e) { throw new Error(`Windows could not decrypt the saved token; save it again in Settings (${e.message})`); }
    },
    // Read back before the old file is replaced, so a save that fails leaves the previous token working.
    async set(account, value) {
      const v = cleanValue(value), file = fileOf(account);
      const sealed = await dpapi('Protect', account, Buffer.from(v, 'utf8').toString('base64'));
      if (!sealed || (await decrypt(account, sealed)) !== v) throw new Error('Windows did not store the value');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${file}.tmp`, sealed, { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    },
    async del(account) { fs.rmSync(fileOf(account), { force: true }); },
  };
}

// macOS Keychain through the `security` CLI. Values go in over stdin (`security -i`), never as an argument, so they
// do not show in `ps`. exec and platform are injectable for tests.
export function makeSecrets({ exec = execFile, platform = process.platform, env = process.env } = {}) {
  if (isWin(platform)) return windowsSecrets({ exec, env });
  const available = platform === 'darwin';
  const security = (args, input) => new Promise((resolve, reject) => {
    const child = exec('security', args, { timeout: 10000 }, (err, stdout, stderr) => {
      if (err) { const e = new Error(String(stderr || err.message).trim()); e.code = err.code; return reject(e); }
      resolve(String(stdout));
    });
    if (input != null) { child.stdin?.on?.('error', () => {}); child.stdin.end(input); }
  });
  const api = {
    available,
    async get(account) {
      if (!available) return '';
      try { return (await security(['find-generic-password', '-s', SERVICE, '-a', account, '-w'])).trim(); }
      catch (e) { if (e.code === NOT_FOUND) return ''; throw e; }
    },
    async set(account, value) {
      if (!available) throw new Error('Keychain not available on this platform');
      const v = cleanValue(value);
      await security(['-i'], `add-generic-password -U -s ${quote(SERVICE)} -a ${quote(account)} -w ${quote(v)}\n`);
      // Interactive mode does not report failures through the exit code; read it back.
      if ((await api.get(account)) !== v) throw new Error('the Keychain did not store the value');
    },
    async del(account) {
      if (!available) return;
      try { await security(['delete-generic-password', '-s', SERVICE, '-a', account]); }
      catch (e) { if (e.code !== NOT_FOUND) throw e; }
    },
  };
  return api;
}

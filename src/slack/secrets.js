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
      const v = String(value).trim();
      if (!v || /[\r\n\0]/.test(v)) throw new Error('the value must be a single non-empty line');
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

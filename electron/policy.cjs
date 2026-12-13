// Pure URL policy for the Electron shell. No Electron imports so it can be unit-tested with node:test.
const path = require('node:path');
const EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'slack:']);
// Returns the normalised href when the target may be handed to the OS, else null.
function externalHref(target) {
  try { const u = new URL(target); return EXTERNAL_PROTOCOLS.has(u.protocol) ? u.href : null; } catch { return null; }
}
// True only when target has exactly the app's origin (scheme, host and port). A string-prefix check is not enough:
// "http://127.0.0.1:5123@evil.example/" starts with the app url but its host is evil.example.
function isAppOrigin(target, appUrl) {
  try { return new URL(target).origin === new URL(appUrl).origin; } catch { return false; }
}
// A file the server saved for the person (the Share zip, or a team export) that Finder may be asked to show: it must sit directly inside the
// Downloads folder and be a .zip or a claude-board-team-YYYY-MM-DD.json (a number may follow the date). The caller only selects it in Finder.
const TEAM_FILE = /^claude-board-team-\d{4}-\d{2}-\d{2}( \(\d+\))?\.json$/;
function isRevealableDownload(p, downloadsDir) {
  if (typeof p !== 'string' || p.includes('\0')) return false;
  const resolved = path.resolve(p);
  if (path.dirname(resolved) !== path.resolve(downloadsDir)) return false;
  const base = path.basename(resolved);
  return base.endsWith('.zip') || TEAM_FILE.test(base);
}
module.exports = { externalHref, isAppOrigin, isRevealableDownload };

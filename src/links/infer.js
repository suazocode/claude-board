import os from 'node:os';

export const LINK_KINDS = ['jira', 'pr', 'test', 'doc', 'file', 'url', 'note'];
export const MAX_REF = 500;
export const MAX_LABEL = 200;
// Global on purpose: callers use matchAll. Owner and repo are GitHub-legal characters only.
// The repo may not be . or .. (a path trick), and the number must end at a boundary: /pull/12abc is not #12.
export const PR_URL = /https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*)\/(?!\.{1,2}\/)([A-Za-z0-9._-]+)\/pull\/([1-9][0-9]{0,8})(?![A-Za-z0-9_])/g;
const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const DOC_HOSTS = [/(^|\.)docs\.google\.com$/, /(^|\.)drive\.google\.com$/, /(^|\.)notion\.so$/, /\.sharepoint\.com$/, /(^|\.)miro\.com$/];
const fail = (error) => ({ ok: false, error });

const canonicalPr = (m) => `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}`;

// Decides what a pasted thing is. Pure. { kind } forces a kind (test and note are never inferred; note is refused unless allowNote, reserved for the vault slice). { jiraSite } is
// the configured Jira site origin; { home } expands ~. Returns { ok: true, kind, ref } or { ok: false, error }.
export function inferLink(input, { kind: forced = '', jiraSite = '', home = os.homedir(), allowNote = false } = {}) {
  const raw = String(input ?? '').trim();
  if (!raw) return fail('paste a link, a Jira key or a file path');
  if (raw.length > MAX_REF) return fail(`that is longer than ${MAX_REF} characters`);
  if (forced) {
    if (!LINK_KINDS.includes(forced)) return fail(`kind must be one of ${LINK_KINDS.join(', ')}`);
    if (forced === 'note' && !allowNote) return fail('note links are not available yet');
    if (forced === 'test' || forced === 'note') return { ok: true, kind: forced, ref: raw };
    // doc and url take any http(s) link; pr, jira and file need what they say they are.
    if (forced === 'doc' || forced === 'url') {
      const u = parseUrl(raw);
      return u && (u.protocol === 'https:' || u.protocol === 'http:') ? { ok: true, kind: forced, ref: u.href } : fail('a document or web link must be an http or https link');
    }
    const inferred = inferLink(raw, { jiraSite, home });
    if (inferred.ok && inferred.kind !== forced) return fail(`that does not look like a ${forced === 'pr' ? 'GitHub pull request link' : forced === 'jira' ? 'Jira key' : 'file path'}`);
    return inferred;
  }
  if (JIRA_KEY.test(raw.toUpperCase())) return { ok: true, kind: 'jira', ref: raw.toUpperCase() };
  if (raw.startsWith('/') || raw.startsWith('~/') || raw.toLowerCase().startsWith('file://')) return filePath(raw, home);
  const withScheme = addScheme(raw);
  if (!withScheme) return fail('that is not a link, a Jira key or a file path');
  const u = parseUrl(raw);
  if (!u) return fail('that is not a valid link');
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

const addScheme = (raw) => (/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(raw) ? `https://${raw}` : ''));
function parseUrl(raw) {
  const withScheme = addScheme(raw);
  if (!withScheme) return null;
  try { return new URL(withScheme); } catch { return null; }
}

function filePath(raw, home) {
  let p = raw;
  if (p.toLowerCase().startsWith('file://')) { try { p = decodeURIComponent(new URL(p).pathname); } catch { return fail('that is not a valid file path'); } }
  if (p.startsWith('~/')) p = `${home}${p.slice(1)}`;
  if (!p.startsWith('/') || p.split('/').includes('..') || p.includes('\0')) return fail('use an absolute file path without .. in it (that path is not accepted)');
  return { ok: true, kind: 'file', ref: p };
}

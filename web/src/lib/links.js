// Typed links on a ticket (jira, pr, test, doc, file, url). The server decides what a link is; inferKind only
// preselects the kind in the Add box and mirrors src/links/infer.js.
import { jiraBase, jiraUrl } from './jira.js';

export const KINDS = ['pr', 'test', 'jira', 'doc', 'file', 'url'];
export const KIND_LABEL = { pr: 'Pull request', test: 'Test', jira: 'Jira issue', doc: 'Document', file: 'File', url: 'Web link' };
export const GROUP_LABEL = { pr: 'Pull requests', test: 'Tests', jira: 'Jira issues', doc: 'Documents', file: 'Files', url: 'Web links' };
export const TEST_STATES = ['pass', 'fail', 'pending'];

const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const PR_PATH = /^\/[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}\/)[A-Za-z0-9._-]+\/pull\/[1-9][0-9]{0,8}(\/|$)/;
const DOC_HOSTS = [/(^|\.)docs\.google\.com$/, /(^|\.)drive\.google\.com$/, /(^|\.)notion\.so$/, /\.sharepoint\.com$/, /(^|\.)miro\.com$/];

function parseUrl(raw) {
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(raw) ? `https://${raw}` : '');
  if (!withScheme) return null;
  try { return new URL(withScheme); } catch { return null; }
}

// The kind a pasted thing looks like, or '' when it is not recognisable (a test description, an unsupported scheme).
export function inferKind(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return '';
  if (JIRA_KEY.test(raw.toUpperCase())) return 'jira';
  if (raw.startsWith('/') || raw.startsWith('~/') || raw.toLowerCase().startsWith('file://')) return 'file';
  const u = parseUrl(raw);
  if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return '';
  if (u.hostname === 'github.com' && PR_PATH.test(u.pathname)) return 'pr';
  const base = jiraBase();
  if (base) {
    let site; try { site = new URL(base); } catch { site = null; }
    if (site && u.origin === site.origin && /^\/browse\/[A-Z][A-Z0-9]+-\d+\/?$/.test(u.pathname)) return 'jira';
  }
  if ((u.hostname.endsWith('.atlassian.net') && u.pathname.startsWith('/wiki/')) || DOC_HOSTS.some((r) => r.test(u.hostname))) return 'doc';
  return 'url';
}

// An href only for http and https. Anything else (javascript:, data:, file paths, a test description) gets none.
export function safeHref(ref) {
  const s = String(ref ?? '');
  if (!s || s !== s.trim()) return '';
  try { const u = new URL(s); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : ''; } catch { return ''; }
}

// Where clicking a link goes: a Jira key opens the issue, a web link opens as is, a file or a test description goes nowhere.
export function linkHref(l) { return l.kind === 'jira' ? jiraUrl(l.ref) : l.kind === 'file' ? '' : safeHref(l.ref); }

export function checksText(c) {
  if (!c) return '';
  return [[c.pass, 'passing'], [c.fail, 'failing'], [c.pending, 'pending']].filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`).join(', ');
}
const REVIEW = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes requested', REVIEW_REQUIRED: 'review required' };
export const reviewText = (r) => REVIEW[r] || '';

// Pull requests first, then tests, then the rest; stable inside each group.
const RANK = { pr: 0, test: 1 };
export const byImportance = (links) => (links || []).map((l, i) => ({ l, i })).sort((a, b) => (RANK[a.l.kind] ?? 2) - (RANK[b.l.kind] ?? 2) || a.i - b.i).map((x) => x.l);

export const fileName = (p) => String(p || '').split('/').filter(Boolean).pop() || String(p || '');
export const hostOf = (ref) => { try { return new URL(ref).hostname; } catch { return String(ref || ''); } };

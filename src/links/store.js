import { all, get, run } from '../db.js';
import { LINK_KINDS, MAX_LABEL, MAX_REF, inferLink } from './infer.js';

export const STATES = { pr: ['open', 'draft', 'merged', 'closed'], test: ['pass', 'fail', 'pending'] };
const SOURCES = ['you', 'auto', 'claude'];
const SUMMARY_MAX = 6;
const RANK = { pr: 0, test: 1 };

export class LinkError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const parse = (row) => {
  if (!row) return null;
  let detail = {};
  try { detail = JSON.parse(row.detail || '{}') || {}; } catch { /* keep {} */ }
  return { ...row, detail };
};
const getLink = (db, id) => parse(get(db, 'SELECT * FROM links WHERE id = ?', id));

function checkState(kind, state) {
  if (!state) return;
  if (!(STATES[kind] || []).includes(state)) {
    throw new LinkError(STATES[kind] ? `state for a ${kind} link must be one of ${STATES[kind].join(', ')}` : `a ${kind} link has no state`);
  }
}
const checkLabel = (label) => { if (String(label).length > MAX_LABEL) throw new LinkError(`label must be at most ${MAX_LABEL} characters`); };

// Adds a link. Returns { link, created }; a repeat of (ticket, kind, ref) returns the existing link. Returns null when
// source is 'auto' or 'claude' and the user deleted that link before. Throws LinkError for anything invalid.
export function addLink(db, ticketId, { kind, ref, label = '', state = '', source = 'you', detail = {} } = {}) {
  if (!LINK_KINDS.includes(kind)) throw new LinkError(`kind must be one of ${LINK_KINDS.join(', ')}`);
  if (!SOURCES.includes(source)) throw new LinkError(`source must be one of ${SOURCES.join(', ')}`);
  const r = String(ref ?? '').trim();
  if (!r) throw new LinkError('ref is required');
  if (r.length > MAX_REF) throw new LinkError(`ref must be at most ${MAX_REF} characters`);
  label = String(label ?? '').trim(); state = String(state ?? '');
  checkLabel(label); checkState(kind, state);
  if (!get(db, 'SELECT 1 FROM tickets WHERE id = ?', ticketId)) throw new LinkError('ticket not found', 404);
  const existing = get(db, 'SELECT * FROM links WHERE ticket_id = ? AND kind = ? AND ref = ?', ticketId, kind, r);
  if (existing) return { link: parse(existing), created: false };
  if (source !== 'you' && isDismissed(db, ticketId, kind, r)) return null; // only a hand add brings back a link you removed
  const res = run(db, 'INSERT INTO links (ticket_id, kind, ref, label, state, detail, source) VALUES (?, ?, ?, ?, ?, ?, ?)', ticketId, kind, r, label, state, JSON.stringify(detail || {}), source);
  if (source === 'you') run(db, 'DELETE FROM link_dismissed WHERE ticket_id = ? AND kind = ? AND ref = ?', ticketId, kind, r);
  return { link: getLink(db, Number(res.lastInsertRowid)), created: true };
}

export function isDismissed(db, ticketId, kind, ref) {
  return !!get(db, 'SELECT 1 FROM link_dismissed WHERE ticket_id = ? AND kind = ? AND ref = ?', ticketId, kind, ref);
}

export function listLinks(db, ticketId) {
  return all(db, 'SELECT * FROM links WHERE ticket_id = ? ORDER BY id', ticketId).map(parse);
}

// patch: label, state, kind (the ref is re-checked for the new kind), and, for the monitor only ({ allowPrState: true }),
// detail and checked_at. A pr link's state is the monitor's: the API layer does not pass allowPrState.
export function updateLink(db, id, patch = {}, { allowPrState = false, jiraSite = '' } = {}) {
  const cur = getLink(db, id);
  if (!cur) throw new LinkError('link not found', 404);
  let { kind, ref, label, state, detail, checked_at: checkedAt } = cur;
  if (patch.kind !== undefined && patch.kind !== kind) {
    const inferred = inferLink(cur.ref, { kind: patch.kind, jiraSite });
    if (!inferred.ok) throw new LinkError(inferred.error);
    kind = inferred.kind; ref = inferred.ref;
    if (state && !(STATES[kind] || []).includes(state)) state = '';
    if (get(db, 'SELECT 1 FROM links WHERE ticket_id = ? AND kind = ? AND ref = ? AND id != ?', cur.ticket_id, kind, ref, id)) throw new LinkError('that link is already on this ticket', 409);
  }
  let source = cur.source;
  if (patch.source !== undefined) {
    if (!SOURCES.includes(patch.source)) throw new LinkError(`source must be one of ${SOURCES.join(', ')}`);
    source = patch.source;
  }
  if (patch.label !== undefined) { label = String(patch.label ?? '').trim(); checkLabel(label); }
  if (patch.state !== undefined) {
    state = String(patch.state ?? '');
    if (kind === 'pr' && !allowPrState) throw new LinkError('state of a pull request comes from GitHub');
    checkState(kind, state);
  }
  if (allowPrState) {
    if (patch.detail !== undefined) detail = patch.detail || {};
    if (patch.checked_at !== undefined) checkedAt = String(patch.checked_at ?? '');
  }
  run(db, 'UPDATE links SET kind = ?, ref = ?, label = ?, state = ?, detail = ?, checked_at = ?, source = ? WHERE id = ?', kind, ref, label, state, JSON.stringify(detail || {}), checkedAt, source, id);
  return getLink(db, id);
}

// Deletes a link and remembers it, whatever its source, so the recap scanner and the agents do not add it back.
// Returns whether a row went.
export function removeLink(db, id) {
  const cur = getLink(db, id);
  if (!cur) return false;
  run(db, 'DELETE FROM links WHERE id = ?', id);
  run(db, 'INSERT OR IGNORE INTO link_dismissed (ticket_id, kind, ref) VALUES (?, ?, ?)', cur.ticket_id, cur.kind, cur.ref);
  return true;
}

// Map ticket_id -> up to 6 { kind, ref, label, state }, PR first, then test, then the rest. One query for all tickets.
export function linkSummaries(db, ticketIds) {
  const out = new Map();
  const ids = [...new Set(ticketIds)].filter((n) => Number.isInteger(n));
  if (!ids.length) return out;
  const rows = all(db, `SELECT ticket_id, kind, ref, label, state FROM links WHERE ticket_id IN (${ids.map(() => '?').join(',')}) ORDER BY ticket_id, id`, ...ids);
  for (const r of rows) {
    if (!out.has(r.ticket_id)) out.set(r.ticket_id, []);
    out.get(r.ticket_id).push({ kind: r.kind, ref: r.ref, label: r.label, state: r.state });
  }
  for (const [id, list] of out) {
    const ranked = list.map((l, i) => ({ l, i })).sort((a, b) => (RANK[a.l.kind] ?? 2) - (RANK[b.l.kind] ?? 2) || a.i - b.i);
    out.set(id, ranked.slice(0, SUMMARY_MAX).map((x) => x.l));
  }
  return out;
}

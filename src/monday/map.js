import { sqlNow } from '../db.js';

// Status labels are free text on every monday.com board. The board's own "done" mark decides Done; the words decide the rest, and a
// label nobody recognises (or none) is Backlog.
export function statusOf(label, isDone) {
  const s = String(label || '').toLowerCase();
  if (isDone || /^(done|complete|completed)$/.test(s)) return 'done';
  if (/\bnot\b|^to ?do$/.test(s)) return 'backlog'; // "Not started" must not read as started
  if (/review|approval/.test(s)) return 'in_review';
  if (/working|progress|doing|started|active|stuck|blocked/.test(s)) return 'in_progress';
  return 'backlog';
}
export function priorityOf(label) {
  const s = String(label || '').toLowerCase();
  return /critical|urgent|high/.test(s) ? 1 : /low|best effort/.test(s) ? 3 : 2;
}
export const mondayTime = (iso) => { const ms = Date.parse(iso || ''); return Number.isNaN(ms) ? '' : sqlNow(ms); };

// Only a link to monday.com itself is kept: it becomes an href on the card.
export function mondayUrl(u) {
  try { const h = new URL(u); return h.protocol === 'https:' && h.hostname.endsWith('.monday.com') ? h.href : ''; } catch { return ''; }
}

const titleOf = (c) => String(c.column?.title || '');
// Priority is a status-type column too, so the status is the column called Status, else one with it in the name, else the first that is not a priority.
function statusColumn(cols) {
  const list = cols.filter((c) => c.type === 'status');
  return list.find((c) => /^status$/i.test(titleOf(c).trim())) || list.find((c) => /status/i.test(titleOf(c))) || list.find((c) => !/priority/i.test(titleOf(c)));
}

// The ticket-shaped view of one item. `mine` is true for an item the assigned-to-me query returned (monday.com also counts my teams there).
export function itemToTicket(item, meId, { mine = false } = {}) {
  const cols = Array.isArray(item.column_values) ? item.column_values : [];
  const status = statusColumn(cols);
  const priority = cols.find((c) => c.type === 'status' && /priority/i.test(titleOf(c)));
  const people = cols.filter((c) => c.type === 'people');
  const isMine = mine || people.some((c) => (c.persons_and_teams || []).some((p) => p.kind === 'person' && String(p.id) === String(meId)));
  const board = String(item.board?.name || ''), url = mondayUrl(item.url);
  const where = `From the monday.com board ${board || '(unnamed)'}${item.group?.title ? `, group ${item.group.title}` : ''}.${url ? `\n${url}` : ''}`;
  const notes = cols.filter((c) => c.type === 'long_text' && String(c.text || '').trim()).map((c) => `**${titleOf(c)}**\n\n${String(c.text).trim()}`);
  const gone = item.state === 'archived' || item.state === 'deleted' ? item.state : '';
  return {
    source_ref: String(item.id),
    title: String(item.name || '').trim() || `monday.com item ${item.id}`,
    body: [where, ...notes].join('\n\n'),
    status: statusOf(status?.label, status?.is_done),
    priority: priorityOf(priority?.label),
    monday_url: url,
    monday_board: board,
    monday_status: gone || status?.label || '',
    monday_done: !gone && statusOf(status?.label, status?.is_done) === 'done' ? 1 : 0,
    monday_assignee: isMine ? '' : people.map((c) => String(c.text || '').trim()).filter(Boolean).join(', ') || 'unassigned',
    monday_updated: mondayTime(item.updated_at),
  };
}

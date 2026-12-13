import { run, addEvent, sqlNow } from '../db.js';

// A heading on its own line: UPDATE: / NEXT STEPS:, any case, optionally bold (**...**) or a markdown header (## ...), colon optional.
const HEADING = /^\s*(?:#+\s*)?\**\s*(update|next steps)\s*\**\s*:?\s*\**\s*$/i;
const FALLBACK_MAX = 600;

// { update, nextSteps, structured }. nextSteps is null when the text has no headings: the caller leaves the ticket's as is.
export function parseRecap(text) {
  const s = String(text ?? '').replace(/\r\n/g, '\n');
  if (!s.trim()) return { update: '', nextSteps: null, structured: false };
  const lines = s.split('\n');
  let u = -1, n = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = HEADING.exec(lines[i]);
    if (!m) continue;
    const k = m[1].toLowerCase();
    if (n < 0 && k === 'next steps') n = i;
    else if (n >= 0 && k === 'update') { u = i; break; }
  }
  if (u >= 0 && n > u) {
    const update = lines.slice(u + 1, n).join('\n').trim();
    let nextSteps = lines.slice(n + 1).join('\n').trim();
    if (/^none\.?$/i.test(nextSteps)) nextSteps = '';
    return { update, nextSteps, structured: true };
  }
  const paragraphs = s.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return { update: paragraphs[paragraphs.length - 1].slice(0, FALLBACK_MAX).trim(), nextSteps: null, structured: false };
}

export const nowSql = () => sqlNow();

// Writes a finished root run's recap into its ticket. Returns the parse, or null when the text was empty.
export function applyRecap(db, ticketId, text) {
  const r = parseRecap(text);
  if (!r.update && !r.nextSteps) return null;
  if (r.nextSteps == null) run(db, "UPDATE tickets SET update_text = ?, update_source = 'claude', update_at = ?, recap_structured = 0 WHERE id = ?", r.update, nowSql(), ticketId);
  else run(db, "UPDATE tickets SET update_text = ?, next_steps = ?, update_source = 'claude', update_at = ?, recap_structured = 1 WHERE id = ?", r.update, r.nextSteps, nowSql(), ticketId);
  addEvent(db, ticketId, 'recap', `claude: ${r.update.slice(0, 500)}`);
  return r;
}

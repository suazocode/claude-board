import { PR_URL } from './infer.js';
import { addLink } from './store.js';

export const MAX_AUTO = 5;

// Adds the pull request URLs in `text` to the ticket as source 'auto'. Returns the links added. Dismissed ones are skipped.
export function detectLinks(db, ticketId, text) {
  const seen = new Set(); const added = [];
  for (const m of String(text || '').matchAll(PR_URL)) {
    const ref = `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}`;
    if (seen.has(ref)) continue; seen.add(ref);
    if (added.length >= MAX_AUTO) break;
    const r = addLink(db, ticketId, { kind: 'pr', ref, source: 'auto' });   // null when dismissed
    if (r?.created) added.push(r.link);
  }
  return added;
}

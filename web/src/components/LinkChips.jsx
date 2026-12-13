import { byImportance, linkHref, fileName, hostOf } from '../lib/links.js';

const BASE = 'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] leading-4';
const STATE_TONE = {
  open: 'bg-done/10 text-done', draft: 'bg-line/60 text-muted', merged: 'bg-purple-500/10 text-purple-600 dark:text-purple-300', closed: 'bg-p1/10 text-p1',
  pass: 'bg-done/10 text-done', fail: 'bg-p1/10 text-p1', pending: 'bg-warn/10 text-warn',
};

function chipText(l) {
  if (l.kind === 'pr') return l.state ? `PR ${l.state}` : 'PR';
  if (l.kind === 'test') return l.state ? `tests ${l.state}` : 'tests';
  if (l.kind === 'jira') return l.ref;
  if (l.kind === 'doc') return l.label || 'doc';
  if (l.kind === 'file') return fileName(l.ref);
  return hostOf(l.ref);
}

// Up to `max` chips for a card: pull requests first (coloured by state), then tests, then the rest, then "+n".
// A chip is a new-tab link when the link has a safe web address; a click never reaches the card behind it.
export default function LinkChips({ links, max = 2 }) {
  const list = byImportance(links);
  if (!list.length) return null;
  const shown = list.slice(0, max);
  return (
    <>
      {shown.map((l, i) => {
        const href = linkHref(l);
        const tone = (l.kind === 'pr' || l.kind === 'test') && STATE_TONE[l.state] ? STATE_TONE[l.state] : 'bg-line/60 text-muted';
        const title = [chipText(l), l.label || l.ref].filter(Boolean).join(' · ');
        const common = { 'data-testid': 'link-chip', title, className: `${BASE} ${tone}${href ? ' hover:underline' : ''}` };
        return href
          ? <a key={`${l.kind}-${l.ref}-${i}`} href={href} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} {...common}>{chipText(l)}</a>
          : <span key={`${l.kind}-${l.ref}-${i}`} {...common}>{chipText(l)}</span>;
      })}
      {list.length > shown.length && <span className={`${BASE} bg-line/60 text-muted`} title={`${list.length - shown.length} more links`}>+{list.length - shown.length}</span>}
    </>
  );
}

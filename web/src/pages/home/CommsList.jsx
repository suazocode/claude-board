import { ago } from '../../lib/format.js';

// Teams or Gmail messages waiting for a reply. Answering happens in the tool itself; Done hides one here.
export default function CommsList({ inbox, onDismiss, onRefresh, busy = false }) {
  const { label, items = [] } = inbox;
  const viaClaude = inbox.source !== 'code';
  if (inbox.configured === false) {
    return <section aria-label={label}><h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">{label}</h2><p className="text-sm text-muted">{inbox.last_error || `${label} is not connected yet.`} <a className="text-accent hover:underline" href="#settings">Finish it in Settings</a></p></section>;
  }
  return (
    <section aria-label={label}>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">{`${label} · ${items.length} to address`}</h2>
        <span className="flex-1" />
        {viaClaude && <span className="text-[11px] text-muted" title={`Read through Claude's ${label} connection`}>via Claude</span>}
        {inbox.fetched_at && <span className="text-[11px] text-muted">fetched {ago(inbox.fetched_at)}</span>}
        <button type="button" aria-label={`Refresh ${label}`} className="rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent disabled:opacity-50" disabled={busy} onClick={() => onRefresh(inbox.tool)}>{busy ? 'Checking…' : 'Refresh'}</button>
      </div>
      {inbox.last_error && <p className="mb-2 text-xs text-p1">{inbox.last_error}</p>}
      {items.length === 0 && !inbox.last_error && <p className="text-sm text-muted">{inbox.fetched_at ? 'Nothing to address' : `Not checked yet. Press Refresh${viaClaude ? ' to ask Claude (about a minute)' : ''}.`}</p>}
      <ul className="flex flex-col gap-2">
        {items.map((m) => (
          <li key={m.item_id} className="border-l-2 border-line pl-3">
            <div className="text-xs font-medium">{[m.author_name || 'someone', m.place, ago(m.posted_at)].filter(Boolean).join(' · ')}</div>
            <div className="line-clamp-3 whitespace-pre-wrap text-sm">{m.text}</div>
            <div className="mt-1 flex gap-3 text-xs">
              {m.permalink && <a className="text-accent hover:underline" href={m.permalink} target="_blank" rel="noreferrer">Open in {label}</a>}
              <button type="button" className="text-muted hover:text-ink" onClick={() => onDismiss(inbox.tool, m.item_id)}>Done</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

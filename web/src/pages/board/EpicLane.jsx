import { useState } from 'react';
import Card from './Card.jsx';

// Epics assigned to me, plus any epic I track by key. They are long-running containers, not work items, so they sit in
// one horizontal lane at the top. Tracking works for epics owned by someone else: type the key, the board imports it and
// the Jira sync keeps it fresh.
export default function EpicLane({ epics, onOpen, onRun, onTrack, onUntrack, running = [] }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const track = async (e) => {
    e.preventDefault();
    const k = key.trim();
    if (!k || busy || !onTrack) return;
    setBusy(true);
    try { if (await onTrack(k)) setKey(''); } finally { setBusy(false); }
  };
  return (
    <section data-lane="epics" className="rounded-2xl border border-transparent bg-line/30 p-2">
      <header className="flex flex-wrap items-center justify-between gap-2 px-2 py-1 text-xs font-semibold uppercase tracking-wide text-muted">
        <span>My epics · {epics.length}</span>
        {onTrack && (
          <form onSubmit={track} className="flex items-center gap-1.5 normal-case tracking-normal">
            <input aria-label="Jira key of an epic to track" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Track an epic, e.g. AC-93186" className="input h-7 w-52 py-0 text-xs font-normal" />
            <button type="submit" className="btn h-7 py-0 text-xs" disabled={busy || !key.trim()}>{busy ? 'Adding…' : 'Track'}</button>
          </form>
        )}
      </header>
      {epics.length === 0
        ? <p className="px-2 pb-1 text-xs text-muted">No epics assigned to you. They appear here after a Jira sync, or track one by its key.</p>
        : <div className="flex gap-2 overflow-x-auto pb-1">
          {epics.map((t) => (
            <div key={t.id} className="relative w-72 shrink-0">
              <Card ticket={t} onOpen={onOpen} onRun={onRun} showStatus running={running.includes(t.id)} />
              {t.jira_tracked && onUntrack && (
                <button type="button" aria-label={`Stop tracking ${t.jira_key}`} title="Stop tracking this epic" onClick={() => onUntrack(t)}
                  className="absolute right-1.5 top-1.5 rounded-md border border-line bg-panel px-1.5 text-[11px] text-muted hover:border-accent hover:text-accent">✕</button>
              )}
            </div>
          ))}
        </div>}
    </section>
  );
}

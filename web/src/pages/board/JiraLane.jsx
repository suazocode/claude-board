import { useEffect, useRef, useState } from 'react';
import Card from './Card.jsx';

// One lane per tracker: Jira, or monday.com through `name`. New Jira keys (or monday.com items) land here with their mapped status until Chris places them. Accept, or a drag
// onto the mapped column, places it unlocked; a drag onto another column places it and locks the
// status, so the next sync does not move it back. Either way the server clears the flag.
// Reject (two clicks) deletes the ticket here and remembers its key so Jira does not bring it back.
export default function JiraLane({ name = 'Jira', tickets, onOpen, onAccept, onReject, running = [] }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(null); // id of the card whose Reject is waiting for the second click
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!tickets.length) return null;
  const accept = async (ids) => {
    if (busy) return;
    setBusy(true);
    try { await onAccept(ids); } finally { setBusy(false); }
  };
  const reject = async (id) => {
    if (busy) return;
    if (asking !== id) { setAsking(id); clearTimeout(timer.current); timer.current = setTimeout(() => setAsking(null), 4000); return; }
    clearTimeout(timer.current); setAsking(null); setBusy(true);
    try { await onReject([id]); } finally { setBusy(false); }
  };
  return (
    <section data-lane={name === 'Jira' ? 'jira' : 'monday'} className="rounded-2xl border border-accent/30 bg-accent/5 p-2">
      <header className="flex items-center justify-between px-2 py-1 text-xs font-semibold uppercase tracking-wide text-muted">
        <span>{`From ${name} · ${tickets.length}`}</span>
        <button type="button" className="rounded-md border border-line px-2 py-0.5 text-[11px] normal-case tracking-normal hover:border-accent hover:text-accent disabled:opacity-50" disabled={busy} onClick={() => accept(null)}>Accept all</button>
      </header>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {tickets.map((t) => (
          <div key={t.id} className="flex w-72 shrink-0 flex-col gap-1">
            <Card ticket={t} onOpen={onOpen} showStatus inLane running={running.includes(t.id)} />
            <div className="flex justify-end gap-1.5">
              {onReject && (
                <button type="button" aria-label={asking === t.id ? `Confirm reject ${t.title}` : `Reject ${t.title}`} disabled={busy} onClick={() => reject(t.id)}
                  title={`Remove this ticket from the board. ${name} is not changed, and the next sync will not bring it back.`}
                  className={`rounded-md border px-1.5 py-0.5 text-[11px] disabled:opacity-50 ${asking === t.id ? 'border-p1 text-p1' : 'border-line text-muted hover:border-p1 hover:text-p1'}`}>{asking === t.id ? 'Confirm reject' : 'Reject'}</button>
              )}
              <button type="button" aria-label={`Accept ${t.title}`} title="Place this ticket in its mapped column" disabled={busy} onClick={() => accept([t.id])}
                className="rounded-md border border-line px-1.5 py-0.5 text-[11px] text-muted hover:border-accent hover:text-accent disabled:opacity-50">Accept</button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

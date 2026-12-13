import { useEffect, useRef, useState } from 'react';
import Card from './Card.jsx';
import { STATUS_LABEL } from '../../lib/status.js';


export default function Column({ status, tickets, onDrop, onOpen, onRun, onArchive, onUnarchive, onArchiveAll, running = [] }) {
  const [over, setOver] = useState(false);
  // Archive all: the first click fixes the list of ids and shows its count, the second sends exactly that list. It lapses after 4 seconds.
  const [asking, setAsking] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const archivable = status === 'done' && onArchiveAll ? tickets.filter((t) => !t.archived).map((t) => t.id) : [];
  const archiveAll = () => {
    if (!asking) { setAsking(archivable); clearTimeout(timer.current); timer.current = setTimeout(() => setAsking(null), 4000); return; }
    clearTimeout(timer.current); setAsking(null);
    // Only cards still shown: a filter changed since the first click must not archive what is now hidden.
    const shown = new Set(archivable);
    const ids = asking.filter((id) => shown.has(id));
    if (ids.length) onArchiveAll(ids);
  };
  return (
    <section
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const id = Number(e.dataTransfer.getData('application/x-claude-board-ticket')); if (id) onDrop(id, status); }}
      className={`flex min-h-[60vh] flex-col gap-2 rounded-2xl border p-2 transition ${over ? 'border-accent bg-accent/5' : 'border-transparent bg-line/30'}`}>
      <header className="flex items-center justify-between px-2 py-1 text-xs font-semibold uppercase tracking-wide text-muted">
        <span>{STATUS_LABEL[status]}</span>
        <span className="flex items-center gap-2">
          {(archivable.length > 0 || asking) && (
            <button type="button" title="Clear every Done card shown here off the board. Nothing is deleted." onClick={archiveAll}
              className={`rounded-md border px-2 py-0.5 text-[11px] normal-case tracking-normal ${asking ? 'border-p1 text-p1' : 'border-line hover:border-accent hover:text-accent'}`}>{asking ? `Confirm archive ${asking.length}` : 'Archive all'}</button>
          )}
          <span>{tickets.length}</span>
        </span>
      </header>
      {tickets.map((t) => <Card key={t.id} ticket={t} onOpen={onOpen} onRun={onRun} onArchive={onArchive} onUnarchive={onUnarchive} running={running.includes(t.id)} />)}
    </section>
  );
}

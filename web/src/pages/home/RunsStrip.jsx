import { elapsed } from '../../lib/format.js';

export default function RunsStrip({ runs, onOpen, onStop }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel px-3 py-2 text-sm">
      {runs.length === 0 && <span className="text-muted">No runs in progress</span>}
      {runs.map((r) => (
        <span key={r.run_id} className="inline-flex items-center gap-2 rounded-full border border-line px-2.5 py-0.5">
          <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
          <button type="button" className="hover:text-accent" onClick={() => onOpen(r.ticket_id)}>{`${r.agent_emoji || ''} ${r.agent_name || 'agent'}`.trim()} · {r.title}</button>
          <span className="text-xs text-muted">{elapsed(r.elapsed_s)}</span>
          <button type="button" aria-label={`Stop run ${r.run_id}`} className="text-xs text-muted hover:text-p1" onClick={() => onStop(r.run_id)}>Stop</button>
        </span>
      ))}
    </div>
  );
}

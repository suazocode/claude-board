import { ago } from '../../lib/format.js';
import { STATUS_LABEL } from '../../lib/status.js';

const text = (m) => {
  if (m.kind === 'status') { const to = (m.detail || '').split('->').pop().trim(); return `→ ${STATUS_LABEL[to] || to}`; }
  if (m.kind === 'created') return 'created';
  return m.detail; // run #N done ($0.41)
};

export default function MovedList({ moved, onOpen }) {
  return (
    <section>
      <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Moved in the last 24h</h2>
      {moved.length === 0 && <p className="text-sm text-muted">Nothing moved in the last 24 hours</p>}
      <ul className="divide-y divide-line text-sm">
        {moved.map((m, i) => (
          <li key={`${m.ticket_id}-${m.created_at}-${i}`} className="flex gap-2 py-1.5">
            <button type="button" className="truncate text-left hover:text-accent" onClick={() => onOpen(m.ticket_id)}>{m.title}</button>
            <span className="shrink-0 text-muted">{text(m)}</span>
            <span className="ml-auto shrink-0 text-xs text-muted">{ago(m.created_at)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

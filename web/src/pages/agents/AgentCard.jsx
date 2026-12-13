import { useState } from 'react';
import { Pill } from '../../components/Pill.jsx';

export const AGENT_MIME = 'application/x-claude-board-agent';

// One box on the org chart. Drag it onto another card to change who it reports to.
export default function AgentCard({ agent: a, onOpen, onDrop }) {
  const [over, setOver] = useState(false);
  const inherited = !a.default_model;
  return (
    <div data-agent={a.id} draggable role="button" tabIndex={0}
      onDragStart={(e) => e.dataTransfer.setData(AGENT_MIME, String(a.id))}
      onDragOver={(e) => { if (!e.dataTransfer.types?.includes(AGENT_MIME)) return; e.preventDefault(); setOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); const id = Number(e.dataTransfer.getData(AGENT_MIME)); if (id) onDrop(id, a.id); }}
      onClick={() => onOpen(a.id)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(a.id); } }}
      className={`w-56 cursor-pointer rounded-xl border bg-panel p-3 text-left shadow-sm transition hover:-translate-y-px hover:shadow-md ${over ? 'border-accent ring-2 ring-accent/20' : 'border-line'} ${a.active ? '' : 'opacity-50'}`}>
      <div className="flex items-center gap-2 text-sm font-semibold"><span>{a.emoji}</span><span className="truncate">{a.name}</span></div>
      <div className="mt-0.5 truncate text-xs text-muted" title={a.role}>{a.role || <i>no role</i>}</div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
        <Pill tone={inherited ? 'default' : 'work'} title={inherited ? 'Inherited from the agent it reports to' : 'Set on this agent'}>{inherited ? `${a.resolved_model} (inherited)` : a.resolved_model}</Pill>
        <span>{a.skills.length} skill{a.skills.length === 1 ? '' : 's'}</span>
        {a.running && <Pill tone="work" title="a run is in progress"><span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />running</Pill>}
        {a.open_tickets > 0 && <span>· {a.open_tickets} open</span>}
        {a.source === 'paperclip' && <Pill tone="src">paperclip</Pill>}
      </div>
    </div>
  );
}

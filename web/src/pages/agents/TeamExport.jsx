import { useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import Drawer from '../../components/Drawer.jsx';

export default function TeamExport({ agents, onClose }) {
  const toast = useToast();
  const [ticked, setTicked] = useState(() => new Set(agents.filter((a) => a.active).map((a) => a.id)));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const flip = (id) => setTicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const go = async () => {
    if (busy || !ticked.size) return;
    setBusy(true);
    try { setDone(await api('POST', '/api/team/export', { ids: [...ticked] })); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const footer = <button type="button" className="btn-primary" onClick={go} disabled={busy || !ticked.size}>{`Export ${ticked.size} agent${ticked.size === 1 ? '' : 's'}`}</button>;
  return (
    <Drawer title="Export team" onClose={onClose} footer={footer}>
      <p className="mb-2 text-sm text-muted">Writes one file you can send to a colleague. It holds each agent's name, role, persona, skills, model, reporting line and permissions. It never holds tickets, run history, settings, tokens or folder paths.</p>
      <p className="mb-3 text-xs text-muted">The persona text is shared as it is. Leave out any agent whose persona has company names or rules you do not want to share.</p>
      {agents.map((a) => (
        <label key={a.id} className="flex items-center gap-2 py-1 text-sm">
          <input type="checkbox" checked={ticked.has(a.id)} onChange={() => flip(a.id)} aria-label={a.name} />
          <span>{`${a.emoji || ''} ${a.name}`.trim()}</span>
          {!a.active && <span className="text-xs text-muted">(inactive)</span>}
          <span className="truncate text-xs text-muted">{a.role}</span>
        </label>
      ))}
      {done && <p role="status" className="mt-3 break-all text-sm">{`Saved ${done.count} agent${done.count === 1 ? '' : 's'} to ${done.path}`}</p>}
    </Drawer>
  );
}

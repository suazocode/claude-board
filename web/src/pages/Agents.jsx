import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { navigate } from '../lib/router.js';
import { useToast } from '../lib/toast.jsx';
import TreeNode from './agents/TreeNode.jsx';
import AgentDrawer from './agents/AgentDrawer.jsx';
import TeamExport from './agents/TeamExport.jsx';
import TeamImport from './agents/TeamImport.jsx';
import { AGENT_MIME } from './agents/AgentCard.jsx';

// Walks the nested tree to find a node and the set of ids at or below it.
function subtreeIds(roots, id) {
  const out = new Set();
  const visit = (n, inside) => { const hit = inside || n.id === id; if (hit) out.add(n.id); n.children.forEach((c) => visit(c, hit)); };
  roots.forEach((r) => visit(r, false));
  return out;
}

// Drops inactive agents from the chart and lifts their reports into their place, so the tree stays connected.
const pruneInactive = (nodes) => nodes.flatMap((n) => (n.active ? [{ ...n, children: pruneInactive(n.children) }] : pruneInactive(n.children)));

export default function Agents({ arg }) {
  const toast = useToast();
  const [tree, setTree] = useState([]);
  const [agents, setAgents] = useState([]);
  const [skills, setSkills] = useState([]);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [overTop, setOverTop] = useState(false);
  const [dialog, setDialog] = useState(null); // 'export' | 'import' | 'starter'
  const [showInactive, setShowInactive] = useState(() => { try { return localStorage.getItem('agents.showInactive') === '1'; } catch { return false; } });

  const load = useCallback(async () => {
    try {
      const [t, a, s] = await Promise.all([api('GET', '/api/agents/tree'), api('GET', '/api/agents?all=1'), api('GET', '/api/skills')]);
      setTree(t); setAgents(a); setSkills(s); setLoaded(true); setError('');
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const reparent = async (id, reportsTo) => {
    if (id === reportsTo) return;
    if (reportsTo != null && subtreeIds(tree, id).has(reportsTo)) { toast('An agent cannot report to itself or to one of its own reports'); return; }
    const current = agents.find((a) => a.id === id);
    if (current && (current.reports_to ?? null) === reportsTo) return;
    try { await api('PATCH', `/api/agents/${id}`, { reports_to: reportsTo }); toast(reportsTo == null ? 'Moved to the top level' : 'Reporting line updated'); load(); }
    catch (e) { toast(e.message); }
  };
  const rescan = async () => { try { const r = await api('POST', '/api/skills/refresh'); toast(`${r.count} skills found`); load(); } catch (e) { toast(e.message); } };
  const open = (id) => navigate(`#agents/${id}`);
  const close = useCallback(() => navigate('#agents'), []);
  const saved = useCallback(() => { navigate('#agents'); load(); }, [load]);
  const shown = showInactive ? tree : pruneInactive(tree);
  const active = agents.filter((a) => a.active).length;
  const drawerId = arg === 'new' ? null : Number(arg);

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">{active} active, {agents.length - active} inactive. Drag a card onto another to change who it reports to.</span>
        <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={showInactive} onChange={(e) => { setShowInactive(e.target.checked); try { localStorage.setItem('agents.showInactive', e.target.checked ? '1' : '0'); } catch {} }} /> Show inactive</label>
        <span className="flex-1" />
        <button type="button" className="btn" onClick={() => setDialog('export')}>Export team…</button>
        <button type="button" className="btn" onClick={() => setDialog('import')}>Import team…</button>
        <button type="button" className="btn" onClick={() => setDialog('starter')}>Restore starter team</button>
        <button type="button" className="btn" onClick={rescan}>Rescan skills ({skills.length})</button>
        <button type="button" className="btn-primary" onClick={() => navigate('#agents/new')}>New agent</button>
      </div>
      {error && <p className="text-p1">{error}</p>}
      <div data-dropzone="top"
        onDragOver={(e) => { if (!e.dataTransfer.types?.includes(AGENT_MIME)) return; e.preventDefault(); setOverTop(true); }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOverTop(false); }}
        onDrop={(e) => { e.preventDefault(); setOverTop(false); const id = Number(e.dataTransfer.getData(AGENT_MIME)); if (id) reparent(id, null); }}
        className={`rounded-lg border border-dashed px-3 py-2 text-center text-xs transition ${overTop ? 'border-accent bg-accent/5 text-accent' : 'border-line text-muted'}`}>
        Top level — drop a card here to remove its reporting line
      </div>
      <div className="flex-1 overflow-auto pb-6">
        <div className="flex items-start gap-8">
          {shown.map((root) => <TreeNode key={root.id} node={root} onOpen={open} onDrop={reparent} />)}
          {loaded && !shown.length && <p className="text-sm text-muted">{tree.length ? 'All agents are inactive. Tick "Show inactive" to see them.' : 'No agents yet.'}</p>}
        </div>
      </div>
      {dialog === 'export' && <TeamExport agents={agents} onClose={() => setDialog(null)} />}
      {(dialog === 'import' || dialog === 'starter') && <TeamImport key={dialog} starter={dialog === 'starter'} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} />}
      {loaded && (arg === 'new' || (Number.isInteger(drawerId) && drawerId > 0)) && <AgentDrawer key={arg} id={drawerId} agents={agents} skills={skills} onClose={close} onSaved={saved} />}
    </div>
  );
}

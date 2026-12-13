import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import Drawer from '../../components/Drawer.jsx';
import { Pill } from '../../components/Pill.jsx';

const LABEL = { new: 'New', same: 'Same as yours', different: 'Different from yours' };
const readText = (file) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(new Error('could not read that file')); r.readAsText(file); });
const hasPermissions = (p) => !!p.permission_mode || p.allowed_tools.length > 0 || p.max_budget_usd != null;
// The tick matters when the file carries permissions, or would change whether an existing agent only delegates (directs_only).
const needsTick = (a) => hasPermissions(a.permissions) || (a.status === 'different' && a.differs.includes('directs_only'));
const said = (r) => [['added', r.added], ['replaced', r.replaced], ['kept as copies', r.copied], ['skipped', r.skipped]].filter(([, l]) => l.length).map(([w, l]) => `${l.length} ${w}`).join(', ') || 'nothing changed';

// starter: no file, the built-in starter team is previewed straight away (Restore starter team).
export default function TeamImport({ starter = false, onClose, onDone }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [pre, setPre] = useState(null);
  const [choice, setChoice] = useState({});
  const [withPerms, setWithPerms] = useState(false);
  const [shown, setShown] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const source = (t) => (starter ? { starter: true } : { text: t });

  const load = useCallback(async (t) => {
    setError(''); setPre(null); setWithPerms(false); setShown(new Set());
    try {
      const p = await api('POST', '/api/team/preview', starter ? { starter: true } : { text: t });
      setPre(p);
      setChoice(Object.fromEntries(p.agents.map((a) => [a.name, a.status === 'new' ? 'add' : 'skip'])));
    } catch (e) { setError(e.message); }
  }, [starter]);
  useEffect(() => { if (starter) load(''); }, [starter, load]);

  const pick = async (e) => {
    // Whatever the last file showed is gone before the new one is read, so a failed read cannot leave the old file importable.
    setPre(null); setText(''); setChoice({}); setWithPerms(false); setError('');
    const f = e.target.files?.[0];
    if (!f) return;
    try { const t = await readText(f); setText(t); await load(t); } catch (err) { setError(err.message); }
  };
  const flip = (name) => setShown((s) => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });
  const go = async () => {
    if (busy) return;
    setBusy(true);
    try { const r = await api('POST', '/api/team/import', { ...source(text), choices: choice, with_permissions: anyPerms && withPerms }); toast(`Imported: ${said(r)}`); onDone(r); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };

  const anyPerms = !!pre?.agents.some(needsTick);
  const footer = pre ? <button type="button" className="btn-primary" onClick={go} disabled={busy}>Import</button> : null;
  return (
    <Drawer title={starter ? 'Restore starter team' : 'Import team'} onClose={onClose} footer={footer}>
      {!starter && <label className="mb-3 block text-sm">Team file <input type="file" accept=".json,application/json" aria-label="Team file" onChange={pick} className="mt-1 block text-xs" /></label>}
      {error && <p className="mb-2 text-sm text-p1">{error}</p>}
      {!pre && !error && starter && <p className="text-sm text-muted">Loading…</p>}
      {pre && (
        <>
          <p className="mb-2 text-xs text-muted">Nothing changes until you press Import. Read each persona first: it steers an agent that can run tools on this Mac.</p>
          {pre.problems.length > 0 && <ul className="mb-3 list-disc pl-5 text-xs text-muted">{pre.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          {pre.agents.map((a) => (
            <div key={a.name} className="mb-3 rounded-lg border border-line p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">{`${a.emoji || ''} ${a.name}`.trim()}</span>
                <Pill tone="src">{LABEL[a.status]}</Pill>
                <span className="text-xs text-muted">{a.default_model || 'inherits model'}{a.reports_to ? `, reports to ${a.reports_to}` : ''}, {a.skills.length} skill{a.skills.length === 1 ? '' : 's'}</span>
                <span className="flex-1" />
                {a.status !== 'same' && (
                  <select aria-label={`Choice for ${a.name}`} className="input w-auto" value={choice[a.name]} onChange={(e) => setChoice((c) => ({ ...c, [a.name]: e.target.value }))}>
                    {a.status === 'new'
                      ? [<option key="add" value="add">Add</option>, <option key="skip" value="skip">Skip</option>]
                      : [<option key="skip" value="skip">Skip</option>, <option key="replace" value="replace">Replace yours</option>, <option key="copy" value="copy">Keep both</option>]}
                  </select>
                )}
              </div>
              {a.role && <p className="mt-1 text-xs text-muted">{a.role}</p>}
              {a.status === 'different' && <p className="mt-1 text-xs">Differs in: {a.differs.join(', ')}</p>}
              {a.missing_skills.length > 0 && <p className="mt-1 text-xs text-muted">{`Skills not installed here: ${a.missing_skills.join(', ')}`}</p>}
              {a.looser.length > 0 && <p className="mt-1 text-xs text-p1">Permissions in the file are looser than your defaults: {a.looser.join('; ')}.</p>}
              <button type="button" className="mt-1 text-xs text-accent" aria-label={`Show persona for ${a.name}`} onClick={() => flip(a.name)}>{shown.has(a.name) ? 'Hide persona' : 'Show persona'}</button>
              {shown.has(a.name) && (
                <div className={a.status === 'different' ? 'mt-1 grid grid-cols-2 gap-2' : 'mt-1'}>
                  {a.status === 'different' && <div><div className="text-xs text-muted">Yours</div><pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-black/5 p-2 text-xs">{a.current_persona}</pre></div>}
                  <div>{a.status === 'different' && <div className="text-xs text-muted">Imported</div>}<pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-black/5 p-2 text-xs">{a.persona}</pre></div>
                </div>
              )}
            </div>
          ))}
          {anyPerms && <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={withPerms} onChange={(e) => setWithPerms(e.target.checked)} /> Also import permissions (modes, allowed tools, spend caps, delegate-only setting)</label>}
        </>
      )}
    </Drawer>
  );
}

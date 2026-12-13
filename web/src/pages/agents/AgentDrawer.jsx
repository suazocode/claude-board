import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import { MODELS, MODEL_LABEL } from '../../lib/models.js';
import Drawer from '../../components/Drawer.jsx';
import Field from '../../components/Field.jsx';
import { Pill } from '../../components/Pill.jsx';
import { TEMPLATE, templateFor, missingHeadings, withoutGuidance } from '../../lib/persona-template.js';

const PERSONA_LIMIT = 20000; // the runner cuts a persona here (src/runner/policy.js MAX_SYSTEM_PROMPT_CHARS)

const EMPTY = { id: null, name: '', role: '', area: 'both', emoji: '', default_repo: '', skills: [], system_prompt: '', active: true, source: 'manual', default_model: '', permission_mode: '', directs_only: false, reports_to: null, allowed_tools: [], max_budget_usd: null };

// ids of `id` and everything below it, from the flat agents list; these cannot be chosen as "reports to".
function selfAndReports(agents, id) {
  const out = new Set(id == null ? [] : [id]);
  let grew = true;
  while (grew) { grew = false; for (const a of agents) if (a.reports_to != null && out.has(a.reports_to) && !out.has(a.id)) { out.add(a.id); grew = true; } }
  return out;
}

export default function AgentDrawer({ id, agents, skills, onClose, onSaved }) {
  const toast = useToast();
  const [a, setA] = useState(null);
  const [form, setForm] = useState(null);
  const [ticked, setTicked] = useState(new Set());
  const [extra, setExtra] = useState('');
  const [filter, setFilter] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const timerRef = useRef(null);
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const skillKey = skills.map((s) => s.name).join('|');
  const skillsRef = useRef(skills);
  skillsRef.current = skills;

  const load = useCallback(async () => {
    const data = id ? await api('GET', `/api/agents/${id}`) : EMPTY;
    const known = new Set(skillsRef.current.map((s) => s.name));
    setA(data);
    setForm({ name: data.name, role: data.role, area: data.area, emoji: data.emoji, default_repo: data.default_repo, system_prompt: id ? data.system_prompt : TEMPLATE, active: !!data.active, directs_only: !!data.directs_only,
      default_model: data.default_model || '', permission_mode: data.permission_mode || '', reports_to: data.reports_to == null ? '' : String(data.reports_to), allowed_tools: (data.allowed_tools || []).join(', '), max_budget_usd: data.max_budget_usd == null ? '' : String(data.max_budget_usd) });
    setTicked(new Set(data.skills.filter((s) => known.has(s))));
    setExtra(data.skills.filter((s) => !known.has(s)).join(', '));
  }, [id, skillKey]);
  useEffect(() => { load().catch((e) => toast(e.message)); }, [load, toast]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const toggle = (name) => setTicked((s) => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });

  // Empty box: the whole template. Filled box: only the headings it lacks, at the end.
  const insertTemplate = () => setForm((f) => {
    const have = f.system_prompt.replace(/\s+$/, '');
    if (!have) return { ...f, system_prompt: TEMPLATE };
    const lacking = missingHeadings(have);
    return lacking.length ? { ...f, system_prompt: `${have}\n\n${templateFor(lacking)}` } : f;
  });

  const save = async () => {
    if (busy) return;
    setBusy(true);
    // The template's guidance lines never reach a run; a persona that is only the template is saved blank.
    const persona = withoutGuidance(form.system_prompt);
    const body = { ...form, system_prompt: persona, skills: [...new Set([...ticked, ...extra.split(',').map((s) => s.trim()).filter(Boolean)])] };
    try {
      const saved = id ? await api('PATCH', `/api/agents/${id}`, body) : await api('POST', '/api/agents', body);
      toast(`Saved ${saved.name}`); onSaved();
    } catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const del = async () => {
    if (busy) return;
    if (!confirmDelete) { setConfirmDelete(true); clearTimeout(timerRef.current); timerRef.current = setTimeout(() => setConfirmDelete(false), 4000); return; }
    setBusy(true);
    try { await api('DELETE', `/api/agents/${id}`); toast(`Deleted ${a.name}; its tickets are unassigned and its reports move to the top level`); onSaved(); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };

  const title = id ? (a ? a.name : `Agent #${id}`) : 'New agent';
  if (!a || !form) return <Drawer title={title} onClose={onClose}><p className="text-sm text-muted">Loading…</p></Drawer>;
  const lacking = missingHeadings(form.system_prompt);
  const len = form.system_prompt.length;
  const excluded = selfAndReports(agents, id);
  const bosses = agents.filter((x) => !excluded.has(x.id));
  const visible = skills.filter((s) => s.name.toLowerCase().includes(filter.toLowerCase()));
  const footer = (
    <>
      <button type="button" className="btn-primary" onClick={save} disabled={busy}>Save</button>
      {id && <button type="button" className="btn-danger" onClick={del} disabled={busy}>{confirmDelete ? 'Confirm delete' : 'Delete'}</button>}
    </>
  );
  return (
    <Drawer title={title} onClose={onClose} footer={footer}>
      <Pill tone="src">{a.source}</Pill>
      <div className="grid grid-cols-[1fr_80px] gap-3">
        <Field id="a-name" label="Name"><input id="a-name" className="input" value={form.name} onChange={set('name')} /></Field>
        <Field id="a-emoji" label="Emoji"><input id="a-emoji" className="input" value={form.emoji} onChange={set('emoji')} /></Field>
      </div>
      <Field id="a-role" label="Role (one line)"><input id="a-role" className="input" value={form.role} onChange={set('role')} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field id="a-reports" label="Reports to">
          <select id="a-reports" className="input" value={form.reports_to} onChange={set('reports_to')}>
            <option value="">Nobody (top level)</option>
            {bosses.map((b) => <option key={b.id} value={b.id}>{`${b.emoji || ''} ${b.name}`.trim()}{b.active ? '' : ' (inactive)'}</option>)}
          </select>
        </Field>
        <Field id="a-model" label="Default model">
          <select id="a-model" className="input" value={form.default_model} onChange={set('default_model')}>
            <option value="">Inherit from the agent it reports to</option>
            {MODELS.map((m) => <option key={m} value={m}>{MODEL_LABEL[m]}</option>)}
          </select>
        </Field>
        <Field id="a-perm" label="Permissions for runs">
          <select id="a-perm" className="input" value={form.permission_mode} onChange={set('permission_mode')}>
            <option value="">Default (read-only tools; edits and commands need Allowed tools)</option>
            <option value="acceptEdits">Accept edits (writes files; commands still need Allowed tools)</option>
            <option value="plan">Plan only (no changes)</option>
          </select>
        </Field>
        <Field id="a-area" label="Area">
          <select id="a-area" className="input" value={form.area} onChange={set('area')}>{['work', 'home', 'both'].map((x) => <option key={x} value={x}>{x}</option>)}</select>
        </Field>
        <Field id="a-repo" label="Default repo"><input id="a-repo" className="input" value={form.default_repo} onChange={set('default_repo')} /></Field>
        <Field id="a-tools" label="Allowed tools (comma separated, blank = CLI default)"><input id="a-tools" className="input font-mono text-xs" value={form.allowed_tools} onChange={set('allowed_tools')} placeholder="Read, Edit, Bash(git *)" /></Field>
        <Field id="a-budget" label="Budget per run (USD, blank = no cap)"><input id="a-budget" type="number" min="0" step="0.5" className="input" value={form.max_budget_usd} onChange={set('max_budget_usd')} /></Field>
      </div>
      {id && (() => { const reps = agents.filter((x) => x.reports_to === id && x.active); return (
        <p className="mb-2 text-xs text-muted">Delegates to: {reps.length ? reps.map((x) => `${x.emoji || ''} ${x.name}`.trim()).join(', ') : 'nobody (no active reports, so no delegate tool in its runs)'}</p>
      ); })()}
      <div className="label">Allowed skills <span className="text-muted/70">(scanned from ~/.claude; type extra ones below)</span></div>
      <input className="input mb-2" placeholder="Filter skills" aria-label="Filter skills" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="max-h-56 overflow-auto rounded-lg border border-line p-2">
        {visible.map((s) => (
          <label key={s.name} className="flex items-center gap-2 py-0.5 text-sm" title={s.description}>
            <input type="checkbox" checked={ticked.has(s.name)} onChange={() => toggle(s.name)} aria-label={s.name} />
            <span className="font-mono text-xs">{s.name}</span>
          </label>
        ))}
        {!visible.length && <div className="text-sm text-muted">no skills match</div>}
      </div>
      <input className="input mt-2" placeholder="Extra skills, comma separated" aria-label="Extra skills" value={extra} onChange={(e) => setExtra(e.target.value)} />
      <Field id="a-prompt" label="Persona (system prompt)"><textarea id="a-prompt" className="input min-h-96 font-mono text-xs" rows={24} value={form.system_prompt} onChange={set('system_prompt')} /></Field>
      <div className="-mt-1 mb-2 flex flex-wrap items-center gap-3 text-xs">
        <button type="button" className="btn" onClick={insertTemplate} disabled={!lacking.length}>Insert template</button>
        <span className={len > PERSONA_LIMIT ? 'text-p1' : 'text-muted'}>{`${len.toLocaleString('en-GB')} / ${PERSONA_LIMIT.toLocaleString('en-GB')} characters${len > PERSONA_LIMIT ? ': the part past the limit is ignored when a run starts' : ''}`}</span>
        {form.system_prompt.trim() && lacking.length > 0 && <span className="text-muted">{`Missing: ${lacking.join(', ')}`}</span>}
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.directs_only} onChange={set('directs_only')} /> Directs only: no built-in tools (Bash, Edit, Write, Read and so on); connector tools such as Slack are not removed</label>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.active} onChange={set('active')} /> Active</label>
    </Drawer>
  );
}

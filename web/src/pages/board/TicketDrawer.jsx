import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { navigate } from '../../lib/router.js';
import { useToast } from '../../lib/toast.jsx';
import { fmtTs, ago } from '../../lib/format.js';
import Drawer from '../../components/Drawer.jsx';
import Field from '../../components/Field.jsx';
import ThreadPanel from './ThreadPanel.jsx';
import FableCard from './FableCard.jsx';
import SubtasksCard from './SubtasksCard.jsx';
import SubtasksSection from './SubtasksSection.jsx';
import LinksTab from './LinksTab.jsx';
import MdField from './MdField.jsx';
import Markdown from '../../components/Markdown.jsx';
import { Pill } from '../../components/Pill.jsx';
import JiraLink from '../../components/JiraLink.jsx';
import MondayLink from '../../components/MondayLink.jsx';
import { STATUS_LABEL } from '../../lib/status.js';
import { MODELS, MODEL_LABEL } from '../../lib/models.js';

const SOURCE = { claude: 'Claude', you: 'you' };
function SourceBadge({ t }) {
  if (!t.update_source) return null;
  return <span className={`rounded-full border px-1.5 text-[10px] ${t.update_source === 'you' ? 'border-done text-done' : 'border-accent text-accent'}`}>{SOURCE[t.update_source] || t.update_source} · {ago(t.update_at)}</span>;
}

function JiraSection({ t }) {
  if (!t.jira_synced_at) {
    return (
      <section aria-label="Jira" className="mt-2 rounded-xl border border-line p-3 text-xs text-muted">
        <span className="font-semibold uppercase tracking-wide">Jira</span> <span>Not synced yet</span>
      </section>
    );
  }
  return (
    <section aria-label="Jira" className="mt-2 rounded-xl border border-line p-3 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted">
        <span className="font-semibold uppercase tracking-wide">Jira</span>
        {t.jira_status && <span>status <b className="text-ink">{t.jira_status}</b></span>}
        <span>assignee <b className="text-ink">{t.jira_assignee || 'you'}</b></span>
        {t.jira_type && <span>type <b className="text-ink">{t.jira_type}</b></span>}
        {t.jira_updated && <span>updated in Jira {ago(t.jira_updated)}</span>}
        {t.jira_synced_at && <span>synced {ago(t.jira_synced_at)}</span>}
      </div>
      {t.jira_comment ? (
        <div className="mt-2">
          <div className="text-muted">{t.jira_comment_by} · {ago(t.jira_comment_at)}</div>
          <Markdown text={t.jira_comment} className="mt-0.5" />
        </div>
      ) : <p className="mt-2 text-muted">No comments synced</p>}
    </section>
  );
}

function MondaySection({ t }) {
  return (
    <section aria-label="monday.com" className="mt-2 rounded-xl border border-line p-3 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted">
        <span className="font-semibold tracking-wide">monday.com</span>
        {t.monday_board && <span>board <b className="text-ink">{t.monday_board}</b></span>}
        <span>status <b className="text-ink">{t.monday_status || 'none'}</b></span>
        <span>assignee <b className="text-ink">{t.monday_assignee || 'you'}</b></span>
        {t.monday_updated && <span>updated there {ago(t.monday_updated)}</span>}
        {t.monday_synced_at && <span>synced {ago(t.monday_synced_at)}</span>}
      </div>
      {t.monday_comment ? (
        <div className="mt-2">
          <div className="text-muted">{t.monday_comment_by} · {ago(t.monday_comment_at)}</div>
          <p className="mt-0.5 whitespace-pre-wrap text-sm">{t.monday_comment}</p>
        </div>
      ) : <p className="mt-2 text-muted">No updates synced</p>}
    </section>
  );
}

const MD_FIELDS = ['body', 'update_text', 'next_steps']; // the markdown fields; a new ticket opens them all for editing
const EMPTY = (area) => ({ id: null, title: '', body: '', area, status: 'backlog', priority: 2, agent_id: null, model_override: '', resolved_model: 'sonnet', agent_model: 'sonnet', repo: '', jira_key: '', tags: [], due_date: '', update_text: '', next_steps: '', update_source: '', update_at: '', status_locked: false, budget_usd: null, source: 'manual', events: [] });

function toForm(t) {
  return { title: t.title, body: t.body, area: t.area, status: t.status, priority: String(t.priority), agent_id: t.agent_id == null ? '' : String(t.agent_id), model_override: t.model_override || '', repo: t.repo, jira_key: t.jira_key, tags: (t.tags || []).join(', '), due_date: t.due_date, update_text: t.update_text || '', next_steps: t.next_steps || '', status_locked: !!t.status_locked, budget_usd: t.budget_usd == null ? '' : String(t.budget_usd) };
}

const TABS = [['thread', 'Thread'], ['details', 'Details'], ['links', 'Links']];
// The tabs as a vertical rail beside the content, so they stay in view however far the content is scrolled.
// Only the selected tab is in the tab order; Up and Down move between them and wrap.
function TabRail({ tab, onTab }) {
  const refs = useRef({});
  const go = (e, i) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const next = TABS[(i + (e.key === 'ArrowDown' ? 1 : TABS.length - 1)) % TABS.length][0];
    onTab(next);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-orientation="vertical" className="flex flex-col gap-1">
      {TABS.map(([k, label], i) => (
        <button key={k} ref={(el) => { refs.current[k] = el; }} type="button" role="tab" aria-selected={tab === k} tabIndex={tab === k ? 0 : -1} onClick={() => onTab(k)} onKeyDown={(e) => go(e, i)}
          className={`rounded-md border-l-2 px-2 py-1.5 text-left text-sm ${tab === k ? 'border-accent bg-accent/10 font-medium text-accent' : 'border-transparent text-muted hover:text-ink'}`}>{label}</button>
      ))}
    </div>
  );
}

export default function TicketDrawer({ id, defaultArea, agents, initialTab = 'details', onClose }) {
  const toast = useToast();
  const [t, setT] = useState(null);
  const [form, setForm] = useState(null);
  const [tab, setTab] = useState(initialTab);
  const [note, setNote] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState({});
  const edit = (k) => (on) => setEditing((e) => ({ ...e, [k]: on ? 'focus' : false })); // focus only what the user opened
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const load = useCallback(async () => {
    const data = id ? await api('GET', `/api/tickets/${id}`) : EMPTY(defaultArea);
    setT(data); setForm(toForm(data));
    setEditing(id ? {} : Object.fromEntries(MD_FIELDS.map((k) => [k, true])));
  }, [id, defaultArea]);
  useEffect(() => { load().catch((e) => toast(e.message)); }, [load, toast]);

  // The live cards' reload (Fable, subtask proposal, Subtasks): take the request, the proposal, the subtask rows, the status a decision moved and the history from the server, and leave the form alone so
  // nothing typed is lost. A status the person changed by hand in the form stays as they set it. Failures are the card's to ignore.
  const tRef = useRef(null);
  tRef.current = t;
  const reloadLive = useCallback(async () => {
    const data = await api('GET', `/api/tickets/${id}`);
    const before = tRef.current;
    setT((prev) => (prev ? { ...prev, fable_request: data.fable_request, subtask_proposal: data.subtask_proposal, subtasks: data.subtasks, subtask_cost: data.subtask_cost, own_cost: data.own_cost, jira_write: data.jira_write, status: data.status, events: data.events, archived: data.archived, archived_at: data.archived_at } : prev));
    if (before) setForm((f) => (f && f.status === before.status ? { ...f, status: data.status } : f));
  }, [id]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const coerce = (f) => ({ ...f, ...('priority' in f ? { priority: Number(f.priority) } : {}), ...('agent_id' in f ? { agent_id: f.agent_id || null } : {}), ...('budget_usd' in f ? { budget_usd: f.budget_usd === '' ? null : Number(f.budget_usd) } : {}) });
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      let saved;
      if (id) {
        const base = toForm(t);
        const changed = Object.fromEntries(Object.entries(form).filter(([k, v]) => v !== base[k]));
        saved = Object.keys(changed).length ? await api('PATCH', `/api/tickets/${id}`, coerce(changed)) : t;
      } else {
        saved = await api('POST', '/api/tickets', coerce(form));
      }
      toast(`Saved #${saved.id}`);
      if (id) await load(); else navigate(`#board/${saved.id}`);
    } catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const addNote = async () => {
    if (busy || !note.trim()) return;
    setBusy(true);
    try { await api('POST', `/api/tickets/${id}/events`, { kind: 'note', detail: note.trim() }); setNote(''); await load(); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const del = async () => {
    if (busy) return;
    if (!confirmDelete) { setConfirmDelete(true); clearTimeout(timer.current); timer.current = setTimeout(() => setConfirmDelete(false), 4000); return; }
    setBusy(true);
    try { await api('DELETE', `/api/tickets/${id}`); toast(`Deleted #${id}`); onClose(); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };

  // Archive and Unarchive answer the ticket, so the drawer takes it as it is and keeps any edits in the form.
  const archiveAs = async (verb) => {
    if (busy) return;
    setBusy(true);
    try { const next = await api('POST', `/api/tickets/${id}/${verb}`, {}); setT(next); toast(verb === 'archive' ? `Archived #${id}` : `#${id} brought back to Done`); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };

  if (!t || !form) return <Drawer title={id ? `Ticket #${id}` : 'New ticket'} onClose={onClose}><p className="text-sm text-muted">Loading…</p></Drawer>;
  const title = id ? `Ticket #${id}` : 'New ticket';
  const footer = (
    <>
      <button type="button" className="btn-primary" disabled={busy} onClick={save}>Save</button>
      {id && t.status === 'done' && !t.archived && <button type="button" className="btn" disabled={busy} onClick={() => archiveAs('archive')} title="Clear this ticket off the board. Nothing is deleted.">Archive</button>}
      {id && t.archived && <button type="button" className="btn" disabled={busy} onClick={() => archiveAs('unarchive')} title="Bring this ticket back onto the board">Unarchive</button>}
      {id && <button type="button" className="btn-danger" disabled={busy} onClick={del}>{confirmDelete ? 'Confirm delete' : 'Delete'}</button>}
    </>
  );

  return (
    <Drawer title={title} onClose={onClose} footer={tab === 'details' ? footer : null} rail={id ? <TabRail tab={tab} onTab={setTab} /> : null}>
      {/* In the content area, above whichever tab is open, so a pending request is seen from every tab. */}
      {id && <FableCard request={t.fable_request} onChanged={reloadLive} />}
      {id && <SubtasksCard key={t.subtask_proposal?.id ?? 'none'} proposal={t.subtask_proposal} agents={agents} onChanged={reloadLive} />}
      {/* Also above the tabs, so a parent's subtasks (and Run all) are in view from every tab. A subtask has none of its own. */}
      {id && !t.parent_id && Array.isArray(t.subtasks) && <SubtasksSection ticket={t} agents={agents} onChanged={reloadLive} />}
      {id && tab === 'thread' ? <ThreadPanel ticketId={id} agents={agents} defaultAgentId={t.agent_id} /> : id && tab === 'links' ? <LinksTab ticket={t} /> : (
        <>
      <div className="flex items-center gap-2 text-xs text-muted">
        <Pill tone="src">{t.source}</Pill>
        {t.archived && <Pill title={`archived ${t.archived_at} UTC`}>archived</Pill>}
        {t.id && t.jira_key && <JiraLink jiraKey={t.jira_key} />}
        <MondayLink url={t.monday_url} />
        {t.parent_id && <button type="button" className="rounded-full bg-line/60 px-2 py-0.5 text-[11px] leading-4 hover:text-accent" title="Open the parent ticket" onClick={() => navigate(`#board/${t.parent_id}`)}>{`Subtask of #${t.parent_id}`}</button>}
        {t.source === 'slack-watcher' && (
          <span>
            Slack thread {t.slack_link ? <a className="text-accent" href={t.slack_link} target="_blank" rel="noreferrer">{t.slack_thread_ts}</a> : t.slack_thread_ts}
            {' · '}watcher status <b>{t.watcher_status}</b>
            {t.worker_session_id && <> · worker <code>{t.worker_session_id}</code></>}
            {t.cwd && <> · cwd <code>{t.cwd}</code>{t.worktree ? ' (worktree)' : ''}</>}
          </span>
        )}
        {t.source === 'markdown' && <span>from {t.source_ref}</span>}
      </div>
      {t.id && (t.source === 'jira' || t.jira_key) && <JiraSection t={t} />}
      {t.id && t.source === 'monday' && <MondaySection t={t} />}

      <Field id="f-title" label="Title"><input id="f-title" className="input" value={form.title} onChange={set('title')} /></Field>
      <MdField id="f-body" label="Body" value={form.body} onChange={set('body')} placeholder="What this ticket is about, in markdown." editing={editing.body || false} onEdit={edit('body')} minH="min-h-24" />
      <div className="grid grid-cols-3 gap-3">
        <Field id="f-area" label="Area">
          <select id="f-area" className="input" value={form.area} onChange={set('area')}><option value="work">work</option><option value="home">home</option></select>
        </Field>
        <Field id="f-status" label="Status">
          <select id="f-status" className="input" value={form.status} onChange={set('status')}>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </Field>
        <Field id="f-priority" label="Priority">
          <select id="f-priority" className="input" value={form.priority} onChange={set('priority')}><option value="1">P1 high</option><option value="2">P2 normal</option><option value="3">P3 low</option></select>
        </Field>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Field id="f-agent" label="Agent">
          <select id="f-agent" className="input" value={form.agent_id} onChange={set('agent_id')}>
            <option value="">unassigned</option>
            {t.agent && !agents.some((a) => a.id === t.agent_id) && <option value={String(t.agent_id)} disabled>{`${t.agent.emoji || ''} ${t.agent.name}`.trim()} (inactive)</option>}
            {agents.map((a) => <option key={a.id} value={a.id}>{`${a.emoji || ''} ${a.name}`.trim()} ({a.area})</option>)}
          </select>
        </Field>
        <Field id="f-model" label="Model">
          <select id="f-model" className="input" value={form.model_override} onChange={set('model_override')}>
            <option value="">Agent default ({t.agent_model || t.resolved_model || 'sonnet'})</option>
            {MODELS.map((m) => <option key={m} value={m}>{MODEL_LABEL[m]}</option>)}
          </select>
        </Field>
        <Field id="f-budget" label="Run budget (USD)"><input id="f-budget" type="number" min="0" step="0.5" placeholder="blank = agent's" className="input" value={form.budget_usd} onChange={set('budget_usd')} /></Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field id="f-repo" label="Repo or area"><input id="f-repo" className="input" value={form.repo} onChange={set('repo')} placeholder="data-domain-policy, shelfline, ..." /></Field>
        <Field id="f-jira" label="Jira key"><input id="f-jira" className="input" value={form.jira_key} onChange={set('jira_key')} /></Field>
        <Field id="f-tags" label="Tags (comma separated)"><input id="f-tags" className="input" value={form.tags} onChange={set('tags')} /></Field>
        <Field id="f-due" label="Due date"><input id="f-due" type="date" className="input" value={form.due_date} onChange={set('due_date')} /></Field>
      </div>
      <MdField id="f-update" label="Update" value={form.update_text} onChange={set('update_text')} placeholder="What happened, where it stands. Filled by the next run; edit to override." editing={editing.update_text || false} onEdit={edit('update_text')} badge={<SourceBadge t={t} />} />
      <MdField id="f-next" label="Next steps" value={form.next_steps} onChange={set('next_steps')} placeholder="What should happen next. The Run button hands this to the agent." editing={editing.next_steps || false} onEdit={edit('next_steps')} badge={<SourceBadge t={t} />} />
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.status_locked} onChange={set('status_locked')} /> Lock status (a sync will not move it)</label>

      {id && (
        <div className="mt-5">
          <div className="label">History</div>
          <div className="flex gap-2">
            <input aria-label="Note" className="input" placeholder="Add a note to the history" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addNote(); }} />
            <button type="button" className="btn shrink-0" onClick={addNote}>Add note</button>
          </div>
          <ul className="mt-2 divide-y divide-line text-sm">
            {t.events.map((e) => (
              <li key={e.id} className="flex gap-3 py-1.5"><time className="w-28 shrink-0 text-xs text-muted">{fmtTs(e.created_at)}</time><span className="w-16 shrink-0 text-xs font-medium text-muted">{e.kind}</span><span className="break-words">{e.detail}</span></li>
            ))}
            {!t.events.length && <li className="py-1.5 text-muted">nothing yet</li>}
          </ul>
        </div>
      )}
        </>
      )}
    </Drawer>
  );
}

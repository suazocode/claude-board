// web/src/pages/board/SubtasksSection.jsx
import { useEffect, useRef, useState } from 'react';
import { api, decideApi } from '../../api.js';
import { navigate } from '../../lib/router.js';
import { useToast } from '../../lib/toast.jsx';
import { fmtUsd } from '../../lib/format.js';
import { STATUS_LABEL } from '../../lib/status.js';
import { plain } from '../../lib/markdown.js';
import { Pill } from '../../components/Pill.jsx';
import JiraLink from '../../components/JiraLink.jsx';

const isLive = (s) => !!s.running_run_id || !!s.queued;
const runnable = (s) => s.status === 'backlog' && !!s.agent_id && !s.running_run_id && !s.queued;

// The parent's Subtasks: one row per subtask (status, agent, Running or Queued, cost so far, latest update, Jira key), Run all, Stop all and
// Add subtask. While any subtask is running or queued it asks for the ticket again every few seconds. Create, Retry Jira and Add use
// decideApi, which carries the decide secret in the app; Run all and Stop all are plain board calls like the Run button.
export default function SubtasksSection({ ticket: t, agents = [], onChanged }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ title: '', body: '', agent_id: '', jira: true });
  const rows = t.subtasks || [];
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const reload = async () => { try { await changed.current?.(); } catch { /* keep what is shown */ } };
  const live = rows.some(isLive);
  useEffect(() => {
    if (!live) return undefined;
    const timer = setInterval(reload, 4000);
    return () => clearInterval(timer);
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  const hasKey = !!t.jira_key;
  const canJira = hasKey && !!t.jira_write?.ok;
  const act = async (fn, msg) => {
    if (busy) return;
    setBusy(true);
    try { const out = await fn(); const m = typeof msg === 'function' ? msg(out) : msg; if (m) toast(m); } catch (e) { toast(e.message); }
    await reload();
    setBusy(false);
  };
  const runAll = () => act(() => api('POST', `/api/tickets/${t.id}/run-all`, {}), (o) => (o.failed?.length ? `Could not start: ${o.failed[0].error}` : `Started ${o.started.length}${o.queued.length ? `, ${o.queued.length} waiting for a free slot` : ''}`));
  const stopAll = () => act(() => api('POST', `/api/tickets/${t.id}/stop-all`, {}), (o) => `Stopped ${o.stopped}, ${o.dequeued} taken off the queue`);
  const retry = (id) => act(() => decideApi('POST', `/api/subtask-proposals/${id}/retry-jira`, { parent_key: t.jira_key || '' }), 'Tried Jira again');
  const add = () => act(async () => {
    const out = await decideApi('POST', `/api/tickets/${t.id}/subtasks`, { title: form.title.trim(), body: form.body.trim(), agent_id: form.agent_id === '' ? null : Number(form.agent_id), jira: canJira && form.jira, parent_key: t.jira_key || '' });
    setAdding(false); setForm({ title: '', body: '', agent_id: '', jira: true });
    return out;
  }, (o) => (o.jira_error ? `Subtask #${o.ticket.id} added. Jira: ${o.jira_error}` : `Subtask #${o.ticket.id} added`));
  const failed = rows.filter((s) => s.jira_error);
  const proposals = [...new Set(failed.map((s) => s.jira_proposal_id).filter((x) => x != null))];
  return (
    <section aria-label="Subtasks" className="mt-2 rounded-xl border border-line p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span className="font-semibold uppercase tracking-wide">Subtasks</span>
        {rows.length > 0 && <span>{`${rows.filter((s) => s.status === 'done').length} of ${rows.length} done`}</span>}
        {rows.length > 0 && <span>{`Subtask runs ${fmtUsd(t.subtask_cost || 0)} · this ticket ${fmtUsd(t.own_cost || 0)}`}</span>}
        <span className="flex-1" />
        <button type="button" className="btn" disabled={busy || !rows.some(runnable)} onClick={runAll} title="Start the Backlog subtasks that have an agent. At most the number in Settings run at once; the rest wait.">Run all</button>
        <button type="button" className="btn" disabled={busy || !live} onClick={stopAll} title="Stop the running subtasks and empty the queue">Stop all</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setAdding((v) => !v)}>Add subtask</button>
      </div>
      {rows.length === 0 && !adding && <p className="mt-2 text-xs text-muted">No subtasks yet. An agent can propose a split, or add one yourself.</p>}
      <ul className="mt-2 divide-y divide-line">
        {rows.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5">
            <button type="button" className="min-w-0 flex-1 text-left font-medium hover:text-accent" title="Open this subtask" onClick={() => navigate(`#board/${s.id}`)}>{s.title}</button>
            <Pill>{STATUS_LABEL[s.status] || s.status}</Pill>
            <span className="text-xs text-muted">{s.agent_name ? `${s.agent_emoji || ''} ${s.agent_name}`.trim() : 'no agent'}</span>
            {s.running_run_id && <Pill tone="work"><span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />Running</Pill>}
            {s.queued && <Pill tone="lock">Queued</Pill>}
            {s.cost_usd > 0 && <span className="text-xs text-muted">{fmtUsd(s.cost_usd)}</span>}
            {s.jira_key && <JiraLink jiraKey={s.jira_key} />}
            {s.update_text && <p className="w-full text-xs text-muted">{plain(s.update_text).slice(0, 160)}</p>}
          </li>
        ))}
      </ul>
      {failed.length > 0 && (
        <div className="mt-2 rounded-lg bg-warn/10 p-2 text-xs">
          <div className="font-medium">Not created in Jira</div>
          <ul className="mt-1">{failed.map((s) => <li key={s.id}>{`#${s.id}: ${s.jira_error}`}</li>)}</ul>
          <div className="mt-1 flex gap-2">{proposals.map((id) => <button key={id} type="button" className="btn" disabled={busy} onClick={() => retry(id)}>Retry Jira</button>)}</div>
        </div>
      )}
      {adding && (
        <div className="mt-2 rounded-lg border border-line p-2">
          <input aria-label="New subtask title" className="input" placeholder="Title" maxLength={140} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
          <textarea aria-label="New subtask body" className="input mt-1" rows={2} maxLength={4000} placeholder="What to do and what done looks like" value={form.body} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))} />
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <select aria-label="New subtask agent" className="input w-auto" value={form.agent_id} onChange={(e) => setForm((f) => ({ ...f, agent_id: e.target.value }))}>
              <option value="">no agent yet</option>
              {agents.map((a) => <option key={a.id} value={String(a.id)}>{`${a.emoji || ''} ${a.name}`.trim()}</option>)}
            </select>
            {hasKey && (
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" aria-label="Also create in Jira" disabled={!canJira} checked={canJira && form.jira} onChange={(e) => setForm((f) => ({ ...f, jira: e.target.checked }))} />
                Also create in Jira{!canJira && t.jira_write?.reason ? <span className="text-muted">{t.jira_write.reason}</span> : null}
              </label>
            )}
            <button type="button" className="btn-primary" disabled={busy || form.title.trim().length < 3} onClick={add}>Add</button>
          </div>
        </div>
      )}
    </section>
  );
}

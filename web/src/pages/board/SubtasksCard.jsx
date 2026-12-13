// web/src/pages/board/SubtasksCard.jsx
import { useRef, useState } from 'react';
import { api, decideApi } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import { ago } from '../../lib/format.js';

const fromItem = (i, n) => ({ key: `item-${n}`, index: n, on: true, title: i.title, body: i.body || '', agent_id: i.agent_id == null ? '' : String(i.agent_id), reason: i.reason || '', jira: i.jira !== false });
let handCount = 0;

// One pending subtask proposal: each item with a tick, an editable title, an agent picker, its reason and, when the parent has a Jira key,
// "Also create in Jira". Chris decides here: Create selected or Dismiss. Titles, bodies and reasons are shown as plain text.
// Key the card by proposal id so its edits reset when a different proposal arrives.
export default function SubtasksCard({ proposal: p, agents = [], onChanged }) {
  const toast = useToast();
  const [rows, setRows] = useState(() => (p ? p.items.map(fromItem) : []));
  const [busy, setBusy] = useState(false);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  if (!p || p.status !== 'pending') return null;
  const hasKey = !!p.parent_jira_key;
  const canJira = hasKey && !!p.jira?.ok;
  const patch = (key, fields) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...fields } : r)));
  const chosen = rows.filter((r) => r.on && r.title.trim());
  // The ticket is the source of truth: ask for it again. A failed reload is not worth a message, the next one will do.
  const reload = async () => { try { await changed.current?.(); } catch { /* keep what is shown */ } };
  const create = async () => {
    if (busy || !chosen.length) return;
    setBusy(true);
    try {
      const items = chosen.map((r) => ({ ...(r.index === null ? { body: r.body } : { index: r.index }), title: r.title.trim(), agent_id: r.agent_id === '' ? null : Number(r.agent_id), jira: canJira && r.jira }));
      const out = await decideApi('POST', `/api/subtask-proposals/${p.id}/create`, { items, parent_key: p.parent_jira_key || '' }); // the key the card showed: the server refuses if it has changed
      const made = (out.items || []).filter((i) => i.ticket_id);
      const failed = made.filter((i) => i.jira && !i.jira_key).length;
      toast(failed ? `Created ${made.length}. ${failed} could not be created in Jira: use Retry Jira in the Subtasks section.` : `Created ${made.length} subtask${made.length === 1 ? '' : 's'}`);
    } catch (e) { toast(e.message); }
    await reload();
    setBusy(false);
  };
  const dismiss = async () => {
    if (busy) return;
    setBusy(true);
    try { await api('POST', `/api/subtask-proposals/${p.id}/dismiss`, {}); } catch (e) { toast(e.message); }
    await reload();
    setBusy(false);
  };
  const add = () => setRows((rs) => [...rs, { key: `hand-${++handCount}`, index: null, on: true, title: '', body: '', agent_id: '', reason: '', jira: true }]);
  return (
    <section aria-label="Subtask proposal" className="mb-3 rounded-xl border border-accent/40 bg-accent/5 p-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{`${p.agent_name || 'An agent'} proposes splitting this ticket into ${p.items.length} subtask${p.items.length === 1 ? '' : 's'}`}</span>
        <span className="text-xs text-muted">{ago(p.created_at)}</span>
      </div>
      <ul className="mt-2 divide-y divide-line">
        {rows.map((r, n) => (
          <li key={r.key} className="py-2">
            <div className="flex items-center gap-2">
              <input type="checkbox" aria-label={`Include item ${n + 1}`} checked={r.on} onChange={(e) => patch(r.key, { on: e.target.checked })} />
              <input aria-label={`Title of item ${n + 1}`} className="input" value={r.title} maxLength={140} placeholder="Title" onChange={(e) => patch(r.key, { title: e.target.value })} />
              <select aria-label={`Agent for item ${n + 1}`} className="input w-auto" value={r.agent_id} onChange={(e) => patch(r.key, { agent_id: e.target.value })}>
                <option value="">no agent yet</option>
                {agents.map((a) => <option key={a.id} value={String(a.id)}>{`${a.emoji || ''} ${a.name}`.trim()}</option>)}
              </select>
            </div>
            {r.reason && <p className="ml-6 mt-1 text-xs text-muted">{r.reason}</p>}
            {r.index === null
              ? <textarea aria-label={`Body of item ${n + 1}`} className="input ml-6 mt-1 w-[calc(100%-1.5rem)]" rows={2} maxLength={4000} placeholder="What to do and what done looks like" value={r.body} onChange={(e) => patch(r.key, { body: e.target.value })} />
              : r.body && <details className="ml-6 mt-1 text-xs"><summary className="cursor-pointer text-muted">Body</summary><p className="mt-1 whitespace-pre-wrap">{r.body}</p></details>}
            {hasKey && (
              <label className="ml-6 mt-1 flex items-center gap-2 text-xs">
                <input type="checkbox" aria-label={`Also create item ${n + 1} in Jira`} disabled={!canJira} checked={canJira && r.jira} onChange={(e) => patch(r.key, { jira: e.target.checked })} />
                Also create in Jira
                {!canJira && p.jira?.reason && <span className="text-muted">{p.jira.reason}</span>}
              </label>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={busy || !chosen.length} onClick={create}>{busy ? 'Creating...' : `Create selected (${chosen.length})`}</button>
        <button type="button" className="btn" disabled={busy} onClick={dismiss}>Dismiss</button>
        <button type="button" className="btn" disabled={busy || rows.length >= 12} onClick={add}>Add an item</button>
      </div>
    </section>
  );
}

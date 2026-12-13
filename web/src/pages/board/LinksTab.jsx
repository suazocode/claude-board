import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import { ago } from '../../lib/format.js';
import { KINDS, KIND_LABEL, GROUP_LABEL, TEST_STATES, inferKind, linkHref, checksText, reviewText } from '../../lib/links.js';
import JiraLink from '../../components/JiraLink.jsx';
import { Pill } from '../../components/Pill.jsx';

const SMALL_BTN = 'rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent disabled:opacity-50';
const PR_TONE = { open: 'bg-done/10 text-done', draft: 'bg-line/60 text-muted', merged: 'bg-purple-500/10 text-purple-600 dark:text-purple-300', closed: 'bg-p1/10 text-p1' };

function Badge({ state }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] leading-4 ${PR_TONE[state] || 'bg-warn/10 text-warn'}`}>{state || 'state unknown'}</span>;
}

function Row({ link: l, busy, onDelete, onRefresh, onState, onReveal }) {
  const href = linkHref(l);
  const name = l.label || l.ref;
  const detail = l.detail || {};
  const review = reviewText(detail.review);
  const checks = checksText(detail.checks);
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-sm">
      {href
        ? <a href={href} target="_blank" rel="noreferrer" className="min-w-0 max-w-full truncate text-accent hover:underline" title={l.ref}>{name}</a>
        : <span className="min-w-0 max-w-full truncate" title={l.ref}>{name}</span>}
      {l.kind === 'pr' && <Badge state={l.state} />}
      {l.kind === 'pr' && review && <span className="text-xs text-muted">{review}</span>}
      {l.kind === 'pr' && checks && <span className="text-xs text-muted">{checks}</span>}
      {l.kind === 'pr' && detail.error && <span className="text-xs text-warn">{detail.error}</span>}
      {l.kind === 'pr' && l.checked_at && <span className="text-xs text-muted">checked {ago(l.checked_at)}</span>}
      {l.kind === 'test' && (
        <select aria-label={`Result of ${name}`} className="input w-auto py-0.5 text-xs" value={l.state || ''} disabled={busy} onChange={(e) => onState(l, e.target.value)}>
          {!l.state && <option value="">no result</option>}
          {TEST_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      )}
      <span className="flex-1" />
      {l.source !== 'you' && <span className="text-[10px] text-muted">{l.source === 'claude' ? 'by an agent' : 'found in a recap'}</span>}
      {l.kind === 'pr' && <button type="button" className={SMALL_BTN} disabled={busy} onClick={() => onRefresh(l)}>Refresh</button>}
      {l.kind === 'file' && <button type="button" className={SMALL_BTN} disabled={busy} onClick={() => onReveal(l)}>Reveal</button>}
      <button type="button" className={SMALL_BTN} aria-label={`Delete ${name}`} disabled={busy} onClick={() => onDelete(l)}>Delete</button>
    </li>
  );
}

// The Links tab of the ticket drawer: add a link, see the ticket's links grouped by kind, refresh PR state, set a test result.
export default function LinksTab({ ticket }) {
  const toast = useToast();
  const id = ticket.id;
  const [links, setLinks] = useState(null);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState(null); // a kind chosen by hand; null = follow the guess
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { api('GET', `/api/tickets/${id}/links`).then(setLinks).catch((e) => { setLinks([]); toast(e.message); }); }, [id, toast]);

  const guess = inferKind(text);
  const kind = picked ?? guess;
  const replace = useCallback((next) => setLinks((cur) => (cur || []).map((x) => (x.id === next.id ? next : x))), []);
  const reload = useCallback(() => api('GET', `/api/tickets/${id}/links`).then(setLinks), [id]);

  // One call at a time; whatever the server says goes to a toast.
  const act = async (fn) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const add = async () => {
    const ref = text.trim();
    if (busy || !ref) return;
    setBusy(true); setError('');
    try {
      const link = await api('POST', `/api/tickets/${id}/links`, { ref, ...(kind ? { kind } : {}) });
      setLinks((cur) => ((cur || []).some((x) => x.id === link.id) ? (cur || []).map((x) => (x.id === link.id ? link : x)) : [...(cur || []), link]));
      setText(''); setPicked(null);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const del = (l) => act(async () => { await api('DELETE', `/api/links/${l.id}`); setLinks((cur) => cur.filter((x) => x.id !== l.id)); });
  // The link may have been deleted while it was read (an empty answer, or a 404): show the list as it is now.
  const refresh = (l) => act(async () => {
    let r = null;
    try { r = await api('POST', `/api/links/${l.id}/refresh`); } catch (e) { if (e.status === 404) { await reload(); return; } throw e; }
    if (r && r.id) replace(r); else await reload();
  });
  const setState = (l, state) => act(async () => replace(await api('PATCH', `/api/links/${l.id}`, { state })));
  const reveal = (l) => act(async () => { await api('POST', `/api/links/${l.id}/reveal`); });
  const refreshAll = () => act(async () => { const r = await api('POST', `/api/tickets/${id}/links/refresh`); if (Array.isArray(r)) setLinks(r); else await reload(); });

  const groups = KINDS.map((k) => [k, (links || []).filter((l) => l.kind === k)]).filter(([, list]) => list.length);
  return (
    <div>
      <div className="flex gap-2">
        <input aria-label="Paste a link, a Jira key or a file path" className="input" placeholder="Paste a link, a Jira key or a file path" value={text}
          onChange={(e) => { setText(e.target.value); setPicked(null); setError(''); }} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
        <select aria-label="Kind" className="input w-auto shrink-0" value={kind} onChange={(e) => setPicked(e.target.value)}>
          <option value="">kind?</option>
          {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
        <button type="button" className="btn-primary shrink-0" disabled={busy} onClick={add}>Add</button>
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-p1">{error}</p>}

      {ticket.jira_key && (
        <div data-testid="own-jira" className="mt-3 flex items-center gap-2 text-sm">
          <JiraLink jiraKey={ticket.jira_key} /><span className="text-xs text-muted">this ticket's Jira issue</span>
        </div>
      )}

      {links === null && <p className="mt-3 text-sm text-muted">Loading…</p>}
      {links !== null && links.length === 0 && <p className="mt-3 text-sm text-muted">No links yet. Paste a pull request, a test run or a doc above.</p>}
      {groups.map(([k, list]) => (
        <section key={k} className="mt-3">
          <div className="flex items-center gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">{GROUP_LABEL[k]}</h4>
            {k === 'pr' && <button type="button" className={SMALL_BTN} disabled={busy} onClick={refreshAll}>Refresh PRs</button>}
          </div>
          <ul className="divide-y divide-line">
            {list.map((l) => <Row key={l.id} link={l} busy={busy} onDelete={del} onRefresh={refresh} onState={setState} onReveal={reveal} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import { fmtTs } from '../../lib/format.js';
import { useRunStream } from '../../lib/useRunStream.js';
import { Pill } from '../../components/Pill.jsx';
import Markdown from '../../components/Markdown.jsx';
import DelegationTree from './DelegationTree.jsx';
import WatchBox from './WatchBox.jsx';

const WHO = { you: 'You', claude: 'Claude', system: 'System' };

// The nearest ancestor that scrolls (the drawer body); null when there is none, as in a test DOM.
function scrollParent(el) {
  for (let p = el?.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowY; if (o === 'auto' || o === 'scroll') return p; }
  return null;
}

// The conversation on a ticket: past comments, the live run (if any) and the composer.
export default function ThreadPanel({ ticketId, agents, defaultAgentId }) {
  const toast = useToast();
  const [thread, setThread] = useState(null);
  const [text, setText] = useState('');
  const [agentId, setAgentId] = useState(defaultAgentId == null ? '' : String(defaultAgentId));
  const [runId, setRunId] = useState(null);
  const [busy, setBusy] = useState(false);
  const live = useRunStream(runId);
  const endRef = useRef(null);
  const stick = useRef(true); // true while the reader is at (or near) the bottom, so new text keeps them there
  // Open at the latest message; after that follow new messages and live output only if the reader has not scrolled up.
  useEffect(() => {
    if (!thread) return undefined;
    const sc = scrollParent(endRef.current);
    if (!sc) return undefined;
    const onScroll = () => { stick.current = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 160; };
    sc.addEventListener('scroll', onScroll);
    return () => sc.removeEventListener('scroll', onScroll);
  }, [!!thread]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (thread && stick.current) endRef.current?.scrollIntoView?.({ block: 'end' }); }, [thread, live.text, runId]);

  const load = useCallback(async () => {
    try { const t = await api('GET', `/api/tickets/${ticketId}/thread`); setThread(t); setRunId(t.active_run_id || null); }
    catch (e) { toast(e.message); }
  }, [ticketId, toast]);
  useEffect(() => { load(); }, [load]);
  // When the live run ends, pull the saved comment and clear the live box.
  useEffect(() => { if (runId && live.status && live.status !== 'running') { setRunId(null); load(); } }, [live.status, runId, load]);
  // A delegated child finishing writes its reply as a comment; pull it in so the chain fills out while the root still runs.
  const endedChildren = live.children.filter((c) => c.status !== 'running').length;
  useEffect(() => { if (runId && endedChildren) load(); }, [endedChildren, runId, load]);
  // When the root ends the server stops any child it was waiting on, and that child finishes a moment later: keep
  // reloading (every 1.5 s, at most 10 times) while the thread still shows a run as running with no active root.
  const lingering = !!thread && !thread.active_run_id && thread.runs.some((r) => r.status === 'running');
  useEffect(() => {
    if (!lingering) return undefined;
    let polls = 0;
    const timer = setInterval(() => { polls += 1; if (polls >= 10) clearInterval(timer); load(); }, 1500);
    return () => clearInterval(timer);
  }, [lingering, load]);

  const startRun = async () => {
    if (busy) return;
    setBusy(true);
    try { await api('POST', `/api/tickets/${ticketId}/runs`, { text, agent_id: agentId || undefined }); setText(''); await load(); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const addComment = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    try { await api('POST', `/api/tickets/${ticketId}/comments`, { body: text }); setText(''); await load(); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  // Command+Enter (or Control+Enter) sends the message, as the Run button does. It needs some text, so a stray keystroke never starts a blank run.
  const onMessageKey = (e) => {
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.nativeEvent?.isComposing || e.isComposing) return;
    e.preventDefault();
    if (!busy && !runId && text.trim()) startRun();
  };
  const stop = async () => { try { await api('POST', `/api/runs/${runId}/stop`); } catch (e) { toast(e.message); } };

  if (!thread) return <p className="text-sm text-muted">Loading…</p>;
  const runsById = Object.fromEntries(thread.runs.map((r) => [r.id, r]));
  const isChildRun = (id) => id && runsById[id] && runsById[id].parent_run_id != null;
  const topLevel = thread.comments.filter((c) => !isChildRun(c.run_id));
  const childCount = (id) => thread.runs.filter((r) => r.parent_run_id === id).length;
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2">
        {topLevel.map((c) => {
          const r = c.run_id ? runsById[c.run_id] : null;
          const who = c.author === 'claude' && c.agent_name ? `${c.agent_emoji || ''} ${c.agent_name}`.trim() : (WHO[c.author] || c.author);
          return (
            <li key={c.id} className={`rounded-xl border border-line p-3 text-sm ${c.author === 'you' ? 'bg-panel' : c.author === 'system' ? 'bg-warn/5' : 'bg-accent/5'}`}>
              <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                <span className="font-medium text-ink">{who}</span>
                {c.author === 'you' && c.agent_name && <span>to {`${c.agent_emoji || ''} ${c.agent_name}`.trim()}</span>}
                <time>{fmtTs(c.created_at)}</time>
                {r && c.author !== 'you' && <Pill tone="src">{r.model}{r.cost_usd != null ? ` · $${Number(r.cost_usd).toFixed(2)}` : ''}</Pill>}
              </div>
              {r && c.author !== 'you' && childCount(r.id) > 0 && (
                <div className="mb-2">
                  <div className="mb-1 text-xs text-muted">{childCount(r.id)} delegation{childCount(r.id) === 1 ? '' : 's'}</div>
                  <DelegationTree parentId={r.id} runs={thread.runs} comments={thread.comments} />
                </div>
              )}
              <Markdown text={c.body} />
            </li>
          );
        })}
        {!topLevel.length && !runId && <li className="text-sm text-muted">No messages yet. Write one below, or press Run to let the agent take the ticket as it stands.</li>}
      </ul>

      {runId && (
        <div className="rounded-xl border border-accent/40 bg-accent/5 p-3 text-sm">
          <div className="mb-1 flex items-center gap-2 text-xs text-muted">
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" />
            <span>Running{live.tools.length ? ` · ${live.tools.length} tool call${live.tools.length === 1 ? '' : 's'} (${[...new Set(live.tools)].join(', ')})` : ''}</span>
            <button type="button" className="btn ml-auto" onClick={stop}>Stop</button>
          </div>
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-sans">{live.text || '…'}</pre>
          {live.children.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1 border-t border-line/60 pt-2 text-xs">
              {live.children.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink"><span aria-hidden="true">↳</span> {`${c.agent_emoji || ''} ${c.agent_name || 'agent'} · ${c.model || '?'} · ${c.status}`.trim()}{c.cost_usd != null ? ` · $${Number(c.cost_usd).toFixed(2)}` : ''}</span>
                  {c.task && <span className="truncate text-muted" title={c.task}>{c.task}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {(thread.watches || []).filter((w) => w.state === 'waiting').map((w) => <WatchBox key={w.id} watch={w} onChanged={load} />)}

      <div className="rounded-xl border border-line p-3">
        <textarea aria-label="Message" className="input min-h-20" placeholder="Tell the agent what to do (⌘↵ to send), or leave blank and press Run to implement the ticket as written" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onMessageKey} />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select aria-label="Run as" className="input w-auto" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">Ticket's agent (or the Task Orchestrator)</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{`${a.emoji || ''} ${a.name}`.trim()}</option>)}
          </select>
          <span className="flex-1" />
          <button type="button" className="btn" disabled={busy || !text.trim()} onClick={addComment}>Add comment</button>
          <button type="button" className="btn-primary" disabled={busy || !!runId} onClick={startRun}>Run</button>
        </div>
      </div>
      <div ref={endRef} />
    </div>
  );
}

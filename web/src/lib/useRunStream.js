import { useEffect, useState } from 'react';
import { streamUrl } from '../api.js';

const IDLE = { text: '', tools: [], children: [], status: null, error: '', cost_usd: null };
const upsert = (list, child) => (list.some((c) => c.id === child.id) ? list.map((c) => (c.id === child.id ? { ...c, ...child } : c)) : [...list, child]);

// Follows one run over server-sent events: text so far, tool calls seen, delegated child runs, and how it ended.
export function useRunStream(runId) {
  const [state, setState] = useState(IDLE);
  useEffect(() => {
    if (!runId) { setState(IDLE); return undefined; }
    setState({ ...IDLE, status: 'running' });
    const es = new EventSource(streamUrl(`/api/runs/${runId}/stream`));
    const on = (kind, fn) => es.addEventListener(kind, (e) => fn(JSON.parse(e.data)));
    // A replay (first event after connect or reconnect) restates the text so far; tool calls that follow are re-sent too.
    on('text', (ev) => setState((s) => (ev.replay ? { ...s, text: ev.text, tools: [] } : { ...s, text: s.text + ev.text })));
    on('tool', (ev) => setState((s) => ({ ...s, tools: [...s.tools, ev.name] })));
    on('child', (ev) => setState((s) => ({ ...s, children: upsert(s.children, ev.child) })));
    on('end', (ev) => { setState((s) => ({ ...s, status: ev.status, error: ev.error || '', cost_usd: ev.cost_usd ?? null })); es.close(); });
    es.onerror = () => { if (es.readyState === EventSource.CLOSED) setState((s) => ({ ...s, status: 'failed', error: 'stream lost' })); };
    return () => es.close();
  }, [runId]);
  return state;
}

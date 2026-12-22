import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { navigate } from '../lib/router.js';
import { useToast } from '../lib/toast.jsx';
import RunsStrip from './home/RunsStrip.jsx';
import CountsRow from './home/CountsRow.jsx';
import TaskCard from './home/TaskCard.jsx';
import SlackList from './home/SlackList.jsx';
import CommsList from './home/CommsList.jsx';
import MovedList from './home/MovedList.jsx';

const REFRESH_MS = 30000;

export default function Home() {
  const toast = useToast();
  const [home, setHome] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setHome(await api('GET', '/api/home')); setError(''); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, REFRESH_MS);
    const onShow = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow); };
  }, [load]);

  const act = async (fn, msg) => { try { await fn(); if (msg) toast(msg); } catch (e) { toast(e.message); } finally { load(); } };
  const runTicket = (id) => act(() => api('POST', `/api/tickets/${id}/runs`, {}), `Run started on #${id}`);
  const stopRun = (runId) => act(() => api('POST', `/api/runs/${runId}/stop`), 'Stopping');
  const dismiss = (channel, ts) => act(() => api('POST', `/api/slack/${encodeURIComponent(channel)}/${encodeURIComponent(ts)}/dismiss`));
  const refreshSlack = () => act(() => api('POST', '/api/slack/refresh'));
  const dismissComms = (tool, id) => act(() => api('POST', `/api/comms/${tool}/${encodeURIComponent(id)}/dismiss`));
  const [checking, setChecking] = useState({}); // tools with a check running: it takes a minute or so
  const refreshComms = async (tool) => {
    setChecking((c) => ({ ...c, [tool]: true }));
    try { await act(() => api('POST', `/api/comms/${tool}/refresh`)); } finally { setChecking((c) => ({ ...c, [tool]: false })); }
  };
  const open = (id) => navigate(`#board/${id}`);

  if (error && !home) return <p className="text-p1">{error}</p>;
  if (!home) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="flex flex-col gap-4">
      <RunsStrip runs={home.runs} onOpen={(id) => navigate(`#board/${id}/thread`)} onStop={stopRun} />
      <CountsRow counts={home.counts} tools={home.tools} />
      {error && <p className="text-xs text-p1">{error}</p>}
      <div className="grid grid-cols-[1.7fr_1fr] gap-4">
        <section>
          <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Today · {home.tasks.length}</h2>
          {home.tasks.length === 0 && <p className="text-sm text-muted">Nothing due or active</p>}
          <div className="flex flex-col gap-2">{home.tasks.map((t) => <TaskCard key={t.id} task={t} onOpen={open} onRun={runTicket} onStop={stopRun} />)}</div>
        </section>
        <div className="flex flex-col gap-4">
          {home.tools?.slack !== false && <SlackList slack={home.slack} onDismiss={dismiss} onRefresh={refreshSlack} />}
          {(home.comms || []).map((c) => <CommsList key={c.tool} inbox={c} onDismiss={dismissComms} onRefresh={refreshComms} busy={!!checking[c.tool]} />)}
          <MovedList moved={home.moved} onOpen={open} />
        </div>
      </div>
    </div>
  );
}

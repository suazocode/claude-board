import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { navigate } from '../lib/router.js';
import { useToast } from '../lib/toast.jsx';
import { fmtTs, ago } from '../lib/format.js';
import Segmented from '../components/Segmented.jsx';
import Column from './board/Column.jsx';
import { STATUS_LABEL } from '../lib/status.js';
import EpicLane from './board/EpicLane.jsx';
import JiraLane from './board/JiraLane.jsx';
import TicketDrawer from './board/TicketDrawer.jsx';

export default function Board({ arg }) {
  const toast = useToast();
  const [area, setArea] = useState(() => { try { const v = localStorage.getItem('area'); return ['all', 'work', 'home'].includes(v) ? v : 'all'; } catch { return 'all'; } });
  const [q, setQ] = useState('');
  const [agent, setAgent] = useState('');
  const [sprint, setSprint] = useState('');
  const [link, setLink] = useState('');
  const [showArchived, setShowArchived] = useState(() => { try { return localStorage.getItem('showArchived') === '1'; } catch { return false; } });
  const [agents, setAgents] = useState([]);
  const [board, setBoard] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ area });
      if (q) qs.set('q', q);
      if (agent) qs.set('agent_id', agent);
      if (sprint) qs.set('sprint', sprint);
      if (link) qs.set('link', link);
      if (showArchived) qs.set('archived', '1');
      const [b, p] = await Promise.all([api('GET', `/api/board?${qs}`), api('GET', '/api/agents')]);
      setBoard(b); setAgents(p); setError('');
    } catch (e) { setError(e.message); }
  }, [area, q, agent, sprint, link, showArchived]);

  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => { const t = setInterval(() => { if (!arg) load(); }, 30000); return () => clearInterval(t); }, [load, arg]);

  const move = async (id, status) => {
    if (board?.columns[status]?.some((t) => t.id === id)) return;
    try { await api('PATCH', `/api/tickets/${id}`, { status }); toast(`#${id} moved to ${STATUS_LABEL[status]}`); load(); }
    catch (e) { toast(e.message); }
  };
  const sync = async () => {
    try { const r = await api('POST', '/api/sync/watcher'); toast(r.ok ? `Watcher: ${r.created} new, ${r.updated} updated of ${r.threads} threads` : r.reason); load(); }
    catch (e) { toast(e.message); }
  };
  // The lane buttons, for one tracker: 'jira' or 'monday'.
  const accept = (tracker, name) => async (ids) => {
    try { const r = await api('POST', `/api/${tracker}/accept`, ids ? { ids } : {}); toast(`Accepted ${r.accepted} from ${name}`); load(); }
    catch (e) { toast(e.message); }
  };
  const reject = (tracker, name) => async (ids) => {
    try { const r = await api('POST', `/api/${tracker}/reject`, { ids }); toast(r.rejected ? `Rejected ${r.rejected} from ${name}. It will not come back on the next sync.` : 'Nothing to reject: it was already placed or removed'); load(); }
    catch (e) { toast(e.message); }
  };
  const track = async (key) => {
    try { const t = await api('POST', '/api/jira/track', { key }); toast(`Tracking ${t.jira_key}${t.jira_assignee && t.jira_assignee !== 'unassigned' ? ` (assigned to ${t.jira_assignee})` : ''}`); load(); return true; }
    catch (e) { toast(e.message); return false; }
  };
  const untrack = async (t) => {
    try { await api('DELETE', `/api/jira/track/${encodeURIComponent(t.jira_key)}`); toast(`Stopped tracking ${t.jira_key}`); load(); }
    catch (e) { toast(e.message); }
  };
  const syncJira = async () => {
    try { const r = await api('POST', '/api/jira/sync'); toast(r?.last_error ? `Jira: ${r.last_error}` : `Jira synced · ${r?.lane ?? 0} in the lane`); load(); }
    catch (e) { toast(e.message); }
  };
  const syncMonday = async () => {
    try { const r = await api('POST', '/api/monday/sync'); toast(r?.last_error ? `monday.com: ${r.last_error}` : `monday.com synced · ${r?.lane ?? 0} in the lane`); load(); }
    catch (e) { toast(e.message); }
  };
  const archive = async (id) => {
    try { await api('POST', `/api/tickets/${id}/archive`, {}); toast(`#${id} archived`); load(); }
    catch (e) { toast(e.message); }
  };
  const unarchive = async (id) => {
    try { await api('POST', `/api/tickets/${id}/unarchive`, {}); toast(`#${id} brought back to Done`); load(); }
    catch (e) { toast(e.message); }
  };
  const archiveAll = async (ids) => {
    try {
      const r = await api('POST', '/api/tickets/archive', { ids });
      toast(r.skipped ? `Archived ${r.archived}. Skipped ${r.skipped} (a run is active, a watch is waiting, or it is not in Done).` : `Archived ${r.archived}`);
      load();
    } catch (e) { toast(e.message); }
  };
  const toggleArchived = (on) => { setShowArchived(on); try { localStorage.setItem('showArchived', on ? '1' : '0'); } catch { /* the choice just is not remembered */ } };
  const runTicket = async (id) => {
    try { await api('POST', `/api/tickets/${id}/runs`, {}); toast(`Run started on #${id}`); navigate(`#board/${id}/thread`); load(); }
    catch (e) { toast(e.message); }
  };
  const [idPart, tabPart] = String(arg).split('/');
  const drawerId = idPart === 'new' ? null : Number(idPart);
  const open = (id) => navigate(`#board/${id}`);
  const close = useCallback(() => { navigate('#board'); load(); }, [load]);

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented value={area} onChange={(a) => { setArea(a); localStorage.setItem('area', a); }} options={[['all', 'All'], ['work', 'Work'], ['home', 'Home']]} />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title, body, Jira key" className="input w-64" />
        <select aria-label="Filter by agent" value={agent} onChange={(e) => setAgent(e.target.value)} className="input w-auto">
          <option value="">Any agent</option>
          {agents.map((p) => <option key={p.id} value={p.id}>{`${p.emoji || ''} ${p.name}`.trim()}</option>)}
        </select>
        <select aria-label="Filter by links" value={link} onChange={(e) => setLink(e.target.value)} className="input w-auto">
          <option value="">Any links</option>
          <option value="pr">Has a PR</option>
          <option value="pr:open">PR open</option>
          <option value="pr:merged">PR merged</option>
          <option value="test:fail">Tests failing</option>
          <option value="none">No links</option>
        </select>
        {(board?.sprints?.length > 0 || sprint) && (
          <select aria-label="Filter by sprint" value={sprint} onChange={(e) => setSprint(e.target.value)} className="input w-auto">
            <option value="">Any sprint</option>
            {(board?.sprints || []).map((s) => <option key={s.id} value={s.name}>{s.name}</option>)}
          </select>
        )}
        <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={showArchived} onChange={(e) => toggleArchived(e.target.checked)} /> Show archived</label>
        <span className="flex-1" />
        {board?.watcher?.enabled && <span className="text-xs text-muted">Watcher sync {board.watcher.last_sync ? `${fmtTs(board.watcher.last_sync)} UTC` : 'never'}</span>}
        {board?.watcher?.enabled && <button type="button" className="btn" onClick={sync}>Sync watcher</button>}
        {board?.jira?.configured && <span className="text-xs text-muted">Jira sync {board.jira.last_sync ? ago(board.jira.last_sync) : 'never'}</span>}
        {board?.jira?.configured && <button type="button" className="btn" onClick={syncJira}>Sync Jira</button>}
        {board?.monday?.configured && <span className="text-xs text-muted">monday.com sync {board.monday.last_sync ? ago(board.monday.last_sync) : 'never'}</span>}
        {board?.monday?.configured && <button type="button" className="btn" onClick={syncMonday}>Sync monday.com</button>}
        <button type="button" className="btn-primary" onClick={() => navigate('#board/new')}>New ticket</button>
      </div>
      {error && <p className="text-p1">{error}</p>}
      {board?.jira?.last_error && <p className="text-xs text-p1">Jira sync: {board.jira.last_error}</p>}
      {board?.monday?.last_error && <p className="text-xs text-p1">monday.com sync: {board.monday.last_error}</p>}
      {/* Epics are a Jira thing: with Jira off the lane goes, unless it still holds some. */}
      {board && (board.jira?.enabled !== false || board.epics?.length > 0) && <EpicLane epics={board.epics || []} onOpen={open} onRun={runTicket} onTrack={track} onUntrack={untrack} running={board.running || []} />}
      {board && <JiraLane tickets={board.jira_inbox || []} onOpen={open} onAccept={accept('jira', 'Jira')} onReject={reject('jira', 'Jira')} running={board.running || []} />}
      {board && <JiraLane name="monday.com" tickets={board.monday_inbox || []} onOpen={open} onAccept={accept('monday', 'monday.com')} onReject={reject('monday', 'monday.com')} running={board.running || []} />}
      {board && (
        <div className="grid flex-1 grid-cols-4 gap-3">
          {board.statuses.map((s) => <Column key={s} status={s} tickets={board.columns[s]} onDrop={move} onOpen={open} onRun={runTicket} onArchive={archive} onUnarchive={unarchive} onArchiveAll={archiveAll} running={board.running || []} />)}
        </div>
      )}
      <p className="text-xs text-muted">Drag a card between columns to change its status. Done tickets older than 14 days are hidden. Archive clears a Done ticket off the board without deleting it; Show archived brings it back into view.</p>
      {arg && (idPart === 'new' || (Number.isInteger(drawerId) && drawerId > 0)) && <TicketDrawer key={arg} id={drawerId} initialTab={idPart === 'new' ? 'details' : tabPart === 'details' ? 'details' : tabPart === 'links' ? 'links' : 'thread'} defaultArea={area === 'home' ? 'home' : 'work'} agents={agents} onClose={close} />}
    </div>
  );
}

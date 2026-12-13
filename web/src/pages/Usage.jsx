import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { useToast } from '../lib/toast.jsx';
import { ago, fmtUsd, fmtTokens, shortPath } from '../lib/format.js';
import Segmented from '../components/Segmented.jsx';
import UsageChart from './usage/UsageChart.jsx';

const PERIODS = [['7', '7d'], ['30', '30d'], ['90', '90d'], ['all', 'All']];
const REFRESH_MS = 60000;
const n = (v) => Number(v).toLocaleString('en-GB');

function Tile({ label, value, sub }) {
  return <div className="rounded-xl border border-line bg-panel px-4 py-3"><div className="text-2xl font-semibold">{value}</div><div className="text-xs text-muted">{label}{sub ? ` · ${sub}` : ''}</div></div>;
}
function Table({ title, head, rows, scroll }) {
  return (
    <section className="rounded-xl border border-line bg-panel p-3">
      <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">{title}</h2>
      {rows.length === 0 ? <p className="text-sm text-muted">Nothing yet</p> : (
        <div className={scroll ? "max-h-[34rem] overflow-y-auto" : undefined}><table className="w-full text-sm"><thead><tr className="text-left text-xs text-muted">{head.map((h, i) => <th key={h} className={i ? 'pl-3 text-right' : ''}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-line/60">{r.map((c, j) => <td key={j} className={`py-1 ${j ? 'pl-3 text-right tabular-nums' : 'w-full max-w-0 truncate'}`}>{c}</td>)}</tr>)}</tbody></table></div>
      )}
    </section>
  );
}

// Claude Code use from the local transcripts (API-equivalent cost at list price: Chris is on a subscription) plus the
// board's own run spend. The server scans ~/.claude/projects in the background; Rescan asks for one now.
export default function Usage() {
  const toast = useToast();
  const [period, setPeriod] = useState('30');
  const [r, setR] = useState(null);
  const [error, setError] = useState('');
  const seq = useRef(0); // only the latest request may set state: a slow 30d answer must not replace a newer 7d one
  const load = useCallback(async (p = period) => {
    const mine = ++seq.current;
    try { const data = await api('GET', `/api/usage?days=${p}`); if (mine === seq.current) { setR(data); setError(''); } } catch (e) { if (mine === seq.current) setError(e.message); }
  }, [period]);
  useEffect(() => { load(period); }, [load, period]);
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, REFRESH_MS); return () => clearInterval(t); }, [load]);
  const rescan = async () => { try { const { started } = await api('POST', '/api/usage/scan'); toast(started ? 'Scanning transcripts' : 'A scan is already running'); setTimeout(() => load(), 1500); } catch (e) { toast(e.message); } };

  if (error && !r) return <p className="text-p1">{error}</p>;
  if (!r) return <p className="text-sm text-muted">Loading…</p>;
  const c = r.claude.totals, runs = r.runs.totals, s = r.scan;
  const tokensIn = c.input + c.cache_write + c.cache_read;
  const cacheShare = tokensIn ? Math.round((c.cache_read / tokensIn) * 100) : 0;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-base font-semibold">Usage <span className="font-normal text-muted">· {r.days === 'all' ? 'all time' : `last ${r.days} days`}</span></h1>
        <Segmented value={period} onChange={setPeriod} options={PERIODS} />
        <span className="ml-auto text-xs text-muted">
          {s.scanning ? 'scanning…' : `${n(s.files)} files · ${n(s.calls)} calls${s.last_scan_at ? ` · scanned ${ago(s.last_scan_at)}` : ''}`}
          {' '}<button type="button" className="text-accent hover:underline" onClick={rescan}>Rescan</button>
        </span>
      </div>
      {s.last_error && <p className="text-xs text-p1">{s.last_error}</p>}
      {error && <p className="text-xs text-p1">{error}</p>}
      <div className="grid grid-cols-4 gap-3">
        <Tile label="API-equivalent cost" value={fmtUsd(c.cost)} sub={`${n(c.calls)} calls`} />
        <Tile label="Tokens in" value={fmtTokens(tokensIn)} sub={`${cacheShare}% cache reads`} />
        <Tile label="Tokens out" value={fmtTokens(c.output)} />
        <Tile label="Board run spend" value={fmtUsd(runs.cost)} sub={`${n(runs.runs)} runs${runs.failed ? `, ${runs.failed} failed` : ''}, included above`} />
      </div>
      {c.unpriced_tokens > 0 && <p className="text-xs text-muted">Unpriced: {fmtTokens(c.unpriced_tokens)} tokens on {c.unpriced_models.join(', ')} (not in the price table)</p>}
      <section className="rounded-xl border border-line bg-panel p-3">
        <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Cost per day · API-equivalent; board runs shown inside</h2>
        <UsageChart days={r.claude.days} runDays={r.runs.days} />
      </section>
      <div className="grid grid-cols-[5fr_6fr] items-start gap-3">
        <div className="flex flex-col gap-3">
        <Table title="By model" head={['Model', 'Calls', 'In', 'Out', 'Cost']} rows={r.claude.models.map((m) => [m.model, n(m.calls), fmtTokens(m.input + m.cache_write + m.cache_read), fmtTokens(m.output), m.cost ? fmtUsd(m.cost) : '—'])} />
        <Table title="Board runs by agent" head={['Agent', 'Runs', 'Cost']} rows={r.runs.agents.map((a) => [`${a.agent_emoji} ${a.agent_name}`.trim(), n(a.runs), fmtUsd(a.cost)])} />
        <Table title="Board runs by ticket" head={['Ticket', 'Runs', 'Cost']} rows={r.runs.tickets.map((t) => [<a key={t.ticket_id} className="text-accent hover:underline" title={t.title} href={`#board/${t.ticket_id}`}>{t.jira_key || `#${t.ticket_id}`}</a>, n(t.runs), fmtUsd(t.cost)])} />
        </div>
        <Table scroll title="By project" head={['Project', 'Calls', 'In', 'Out', 'Cost']} rows={r.claude.projects.map((p) => [<span key={p.project} title={p.project}>{shortPath(p.project)}</span>, n(p.calls), fmtTokens(p.input + p.cache_write + p.cache_read), fmtTokens(p.output), fmtUsd(p.cost)])} />
      </div>
    </div>
  );
}

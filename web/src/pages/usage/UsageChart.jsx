import { fmtUsd } from '../../lib/format.js';

// Daily API-equivalent cost (bars). Board runs are `claude -p` sessions whose transcripts are already in that cost, so
// their spend is a narrow bar drawn inside the main one, never stacked on top. Inline SVG; no library.
export default function UsageChart({ days, runDays }) {
  const runBy = Object.fromEntries((runDays || []).map((d) => [d.day, d.cost]));
  const rows = (days || []).map((d) => ({ day: d.day, claude: d.cost, runs: runBy[d.day] || 0 }));
  if (!rows.length) return <p className="text-sm text-muted">No calls in this period</p>;
  const W = 800, H = 160, PAD = 24;
  const max = Math.max(...rows.map((r) => r.claude), 0.01);
  const bw = (W - PAD) / rows.length;
  const y = (v) => H - PAD - (Math.min(v, max) / max) * (H - PAD * 2);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-40 w-full" role="img" aria-label="Cost per day">
      <text x={0} y={PAD - 8} className="fill-muted text-[10px]">{fmtUsd(max)}</text>
      <line x1={0} x2={W} y1={H - PAD} y2={H - PAD} className="stroke-line" />
      {rows.map((r, i) => {
        const x = PAD / 2 + i * bw, w = Math.max(bw - 2, 1), rw = Math.max(w / 3, 1);
        const top = y(r.claude), rtop = y(r.runs);
        return (
          <g key={r.day}>
            <title>{`${r.day}: ${fmtUsd(r.claude)} API-equivalent${r.runs ? `, of which ${fmtUsd(r.runs)} board runs` : ''}`}</title>
            <rect data-day={r.day} x={x + 1} width={w} y={top} height={Math.max(H - PAD - top, 0)} className="fill-accent/30" />
            {r.runs > 0 && <rect data-runs={r.day} x={x + 1 + (w - rw) / 2} width={rw} y={rtop} height={Math.max(H - PAD - rtop, 0)} className="fill-accent" />}
            {(rows.length <= 14 || i % Math.ceil(rows.length / 10) === 0) && <text x={x + bw / 2} y={H - 6} textAnchor="middle" className="fill-muted text-[9px]">{r.day.slice(5)}</text>}
          </g>
        );
      })}
    </svg>
  );
}

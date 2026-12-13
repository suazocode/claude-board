import { useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import { fmtTs } from '../../lib/format.js';

const parse = (s) => (s ? Date.parse(`${String(s).replace(' ', 'T')}Z`) : NaN);

// One waiting watch: what the parked ticket waits for, how the board's checks are going, and Check now / Cancel.
export default function WatchBox({ watch: w, onChanged, now = Date.now() }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const from = parse(w.last_checked_at) || parse(w.created_at);
  const next = Number.isFinite(from) ? Math.max(0, Math.round((from + w.every_s * 1000 - now) / 1000)) : w.every_s;
  const act = async (what) => {
    if (busy) return;
    setBusy(true);
    try { await api('POST', `/api/watches/${w.id}/${what}`); await onChanged?.(); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  return (
    <div role="status" aria-label={`Watch: ${w.description}`} className="rounded-xl border border-warn/40 bg-warn/5 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Waiting for: {w.description}</span>
        <span className="flex-1" />
        <button type="button" className="btn" disabled={busy} onClick={() => act('check')}>Check now</button>
        <button type="button" className="btn" disabled={busy} onClick={() => act('cancel')}>Cancel</button>
      </div>
      <div className="mt-1 text-xs text-muted">
        {w.checks ? `checked ${w.checks} time${w.checks === 1 ? '' : 's'}, last at ${fmtTs(w.last_checked_at)}` : 'not checked yet'}, next in about {next}s · gives up at {fmtTs(w.deadline_at)} UTC
      </div>
      <code className="mt-1 block truncate text-[11px] text-muted" title={w.command}>{w.command}</code>
      {w.last_output && <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap text-[11px] text-muted">{w.last_output.slice(-600)}</pre>}
    </div>
  );
}

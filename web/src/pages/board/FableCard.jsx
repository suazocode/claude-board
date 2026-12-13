import { useEffect, useRef, useState } from 'react';
import { decideApi } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import { ago } from '../../lib/format.js';

const price = (p) => (p ? `$${p.input} in / $${p.output} out` : 'price unknown');

// One pending Fable request on a ticket: who asked and why, what it would cost, and the two buttons. Chris decides here and nowhere else.
// The board refuses both buttons while the agent's run is still going (can_decide), because either answer resumes that session.
export default function FableCard({ request: r, onChanged }) {
  const toast = useToast();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  // The ticket is the source of truth: ask for it again. A failed reload is not worth a message, the next one will do.
  const reload = async () => { try { await changed.current?.(); } catch { /* keep what is shown */ } };
  // While the agent's run is still going the buttons are off; look again every few seconds so they come on when it ends.
  const waiting = !!r && r.status === 'pending' && !r.can_decide;
  useEffect(() => {
    if (!waiting) return undefined;
    const t = setInterval(reload, 3000);
    return () => clearInterval(t);
  }, [waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!r || r.status !== 'pending') return null;
  const decide = async (decision) => {
    if (busy) return;
    setBusy(true);
    try { await decideApi('POST', `/api/model-requests/${r.id}/decide`, { decision, note: note.trim() }); setNote(''); }
    catch (e) { toast(e.message); } // a refusal usually means the card is out of date (decided elsewhere, a run started): show what is true now
    await reload();
    setBusy(false);
  };
  const blocked = busy || !r.can_decide;
  const from = r.prices?.from; const fable = r.prices?.fable;
  const times = from && fable && from.output > 0 ? Math.round((fable.output / from.output) * 10) / 10 : null;
  const prices = `${r.from_model || 'its normal model'}: ${price(from)}, Fable: ${price(fable)}${times ? ` (${times}x)` : ''}`;
  return (
    <section aria-label="Fable request" className="mb-3 rounded-xl border border-warn/40 bg-warn/5 p-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{`${r.agent_name || 'An agent'} asks to continue on Fable`}</span>
        <span className="text-xs text-muted">{ago(r.created_at)}</span>
      </div>
      <p className="mt-2 whitespace-pre-wrap">{r.reason}</p>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-muted">Would have used</dt><dd>{r.from_model || 'its normal model'}</dd>
        <dt className="text-muted">Budget cap</dt><dd>{r.cap_usd != null ? `$${r.cap_usd} for the run` : 'no cap'}</dd>
        <dt className="text-muted">List price per million tokens</dt><dd>{prices}</dd>
      </dl>
      <label className="mt-3 block text-xs text-muted" htmlFor={`fable-note-${r.id}`}>Note (optional, sent to the agent with your answer)</label>
      <textarea id={`fable-note-${r.id}`} className="input mt-1" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={blocked} onClick={() => decide('approve')}>Approve for one run</button>
        <button type="button" className="btn" disabled={blocked} onClick={() => decide('deny')}>Deny</button>
        {!r.can_decide && <span className="text-xs text-muted">The agent is still finishing its turn.</span>}
      </div>
    </section>
  );
}

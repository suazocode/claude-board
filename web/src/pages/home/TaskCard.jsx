import { useMemo, useState } from 'react';
import { ago } from '../../lib/format.js';
import { STATUS_LABEL } from '../../lib/status.js';
import { Pill } from '../../components/Pill.jsx';
import JiraLink from '../../components/JiraLink.jsx';
import MondayLink from '../../components/MondayLink.jsx';
import LinkChips from '../../components/LinkChips.jsx';
import Markdown from '../../components/Markdown.jsx';
import { plain } from '../../lib/markdown.js';

// Whole days since local midnight of the due date, at least 1 (floor, so mid-day never rounds up a day).
const daysOverdue = (due) => Math.max(1, Math.floor((Date.now() - Date.parse(`${due}T00:00:00`)) / 86400000));
const BTN = 'rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent';
const BTN_DANGER = 'rounded-md border border-line px-2 py-0.5 text-xs text-p1 hover:border-accent hover:text-accent';
const BTN_PRIMARY = 'rounded-md border border-accent bg-accent px-2 py-0.5 text-xs text-white hover:bg-accent/90';
const SOURCE = { claude: 'Claude', you: 'you' };

// Compact: leads with next steps; the update is one collapsed line. Editing lives in the ticket drawer (Open).
export default function TaskCard({ task: t, onOpen, onRun, onStop }) {
  const [showUpdate, setShowUpdate] = useState(false);
  const source = SOURCE[t.update_source] || '';
  const when = t.update_at ? ago(t.update_at) : '';
  const badge = source ? `${source} · ${when}` : '';
  const update = (t.update_text || '').trim();
  const preview = useMemo(() => plain(update), [update]);
  const meta = [t.agent_name ? `${t.agent_emoji || ''} ${t.agent_name}`.trim() : 'no agent', STATUS_LABEL[t.status] || t.status, t.last_run_at ? `last run ${ago(t.last_run_at)}` : 'never ran', t.last_run_cost != null ? `$${Number(t.last_run_cost).toFixed(2)}` : ''].filter(Boolean).join(' · ');
  return (
    <div className="rounded-xl border border-line bg-panel px-4 py-3 shadow-sm">
      <div className="flex items-baseline gap-2">
        {t.due_state === 'overdue' && <span className="text-[11px] font-semibold uppercase text-p1">Overdue {daysOverdue(t.due_date)}d</span>}
        {t.due_state === 'today' && <span className="text-[11px] font-semibold uppercase text-warn">Due today</span>}
        <span className="font-medium">{t.title}</span>
        {t.watching > 0 && <Pill tone="lock" title="parked: the board is checking for something to finish">watching</Pill>}
        {t.fable_pending > 0 && <Pill tone="p1" title="an agent asked to use Fable: open the ticket to decide">Fable request</Pill>}
        {t.running_run_id && <Pill tone="work"><span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />running</Pill>}
      </div>
      <div className="mt-0.5 text-[11px] text-muted">{meta}</div>
      <div className="mt-2 flex items-center justify-between text-[10px] uppercase tracking-wide text-muted">
        <span>Next steps</span>
        {badge && <span className={`rounded-full border px-1.5 normal-case ${t.update_source === 'you' ? 'border-done text-done' : 'border-accent text-accent'}`}>{badge}</span>}
      </div>
      <div className="text-sm">{t.next_steps?.trim() ? <Markdown text={t.next_steps} /> : <span className="italic text-muted">No next steps yet</span>}</div>
      {update && (
        <button type="button" aria-expanded={showUpdate} onClick={() => setShowUpdate((s) => !s)} className="mt-1.5 block w-full text-left text-xs text-muted hover:text-ink">
          {showUpdate ? '▾' : '▸'} Update from {source || 'Claude'}, {when}{showUpdate ? '' : `: ${preview.slice(0, 140)}${preview.length > 140 ? '…' : ''}`}
        </button>
      )}
      {showUpdate && <Markdown text={update} className="mt-1 rounded-lg bg-bg px-2.5 py-1.5" />}
      {!t.recap_structured && <div className="mt-1 text-[11px] text-p1">recap not structured</div>}
      <div className="mt-2.5 flex items-center gap-1.5">
        {t.jira_key && <JiraLink jiraKey={t.jira_key} />}
        <MondayLink url={t.monday_url} />
        <LinkChips links={t.links} />
        <span className="flex-1" />
        <button type="button" className={BTN} onClick={() => onOpen(t.id)}>Open</button>
        {t.running_run_id
          ? <button type="button" className={BTN_DANGER} onClick={() => onStop(t.running_run_id)}>Stop</button>
          : <button type="button" className={BTN_PRIMARY} onClick={() => onRun(t.id)}>▶ Run</button>}
      </div>
    </div>
  );
}

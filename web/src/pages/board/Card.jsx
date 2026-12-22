import { useMemo, useState } from 'react';
import { STATUS_LABEL } from '../../lib/status.js';
import { Pill } from '../../components/Pill.jsx';
import JiraLink from '../../components/JiraLink.jsx';
import MondayLink from '../../components/MondayLink.jsx';
import LinkChips from '../../components/LinkChips.jsx';
import { plain } from '../../lib/markdown.js';

export default function Card({ ticket: t, onOpen, onRun, onArchive, onUnarchive, running, showStatus, inLane }) {
  const comment = useMemo(() => plain(t.jira_comment).slice(0, 200), [t.jira_comment]); // parsed once per comment, not per render
  const who = t.agent_name ? `${t.agent_emoji || ''} ${t.agent_name}`.trim() : 'no agent';
  const [pressing, setPressing] = useState(false); // true while the pointer is down on an Archive button: a press and move there must not pick the card up
  const press = { onMouseDown: () => setPressing(true), onMouseUp: () => setPressing(false), onMouseLeave: () => setPressing(false) };
  const canArchive = !!onArchive && t.status === 'done' && !t.archived;
  const canUnarchive = !!onUnarchive && !!t.archived;
  // The tint: red when the last run failed, amber when the agent has finished and the next move is Chris's. A running or archived card has neither.
  const hue = running || t.archived ? '' : t.run_failed ? 'failed' : t.awaiting_input ? 'finished' : '';
  const HUES = { failed: ['border-p1/50 bg-p1/10', 'The last run failed: open the ticket to see why'], finished: ['border-warn/50 bg-warn/10', 'The agent has finished: waiting for you'] };
  return (
    <div draggable={!t.archived && !pressing} role="button" tabIndex={0} onDragStart={(e) => e.dataTransfer.setData('application/x-claude-board-ticket', String(t.id))} onClick={() => onOpen(t.id)}
      data-awaiting={hue || undefined} title={hue ? HUES[hue][1] : undefined}
      onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(t.id); } }}
      className={`cursor-pointer rounded-xl border p-3 ${hue ? HUES[hue][0] : 'border-line bg-panel'} shadow-sm transition hover:-translate-y-px hover:shadow-md ${t.archived ? 'opacity-60' : ''}`}>
      <div className="text-[13px] font-medium leading-snug">{t.title}</div>
      {t.subtask_counts && <div className="mt-0.5 text-[11px] text-muted">{`${t.subtask_counts.done}/${t.subtask_counts.total} done${t.subtask_counts.running ? `, ${t.subtask_counts.running} running` : ''}${t.subtask_counts.queued ? `, ${t.subtask_counts.queued} waiting` : ''}`}</div>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
        <span className={t.agent_name ? '' : 'italic'}>{who}</span>
        <Pill tone={t.area}>{t.area}</Pill>
        {t.priority === 1 && <Pill tone="p1">P1</Pill>}
        {t.priority === 3 && <Pill>P3</Pill>}
        {t.jira_key && <JiraLink jiraKey={t.jira_key} />}
        {t.parent_id && <Pill title="a subtask: open it to see its parent">{`Subtask of #${t.parent_id}`}</Pill>}
        <LinkChips links={t.links} />
        {t.jira_status && <Pill tone="src" title={t.jira_comment ? `${t.jira_comment_by || 'comment'}: ${comment}` : 'Jira status'}>{t.jira_status}</Pill>}
        {t.jira_sprint && <Pill tone="src" title={`Jira sprint: ${t.jira_sprint}`}>{t.jira_sprint.match(/Sprint\s*\d+\s*$/i)?.[0] || t.jira_sprint}</Pill>}
        {t.jira_assignee && <Pill tone="lock" title="assigned to someone else in Jira">{t.jira_assignee === 'unassigned' ? 'unassigned in Jira' : `assigned to ${t.jira_assignee}`}</Pill>}
        <MondayLink url={t.monday_url} />
        {t.monday_board && <Pill tone="src" title="monday.com board">{t.monday_board}</Pill>}
        {t.monday_status && <Pill tone="src" title={t.monday_comment ? `${t.monday_comment_by || 'update'}: ${t.monday_comment.slice(0, 200)}` : 'monday.com status'}>{t.monday_status}</Pill>}
        {t.monday_assignee && <Pill tone="lock" title="not assigned to you in monday.com">{t.monday_assignee === 'unassigned' ? 'unassigned in monday.com' : `assigned to ${t.monday_assignee}`}</Pill>}
        {!!t.jira_inbox && !inLane && <span title={`new from ${t.source === 'monday' ? 'monday.com' : 'Jira'}, not placed yet`} className="inline-flex items-center rounded-full border border-accent px-2 py-0.5 text-[11px] leading-4 text-accent">new</span>}
        {t.source === 'slack-watcher' && <Pill tone="src" title={`watcher status ${t.watcher_status}`}>slack:{t.watcher_status}</Pill>}
        {t.source === 'markdown' && <Pill tone="src">md</Pill>}
        {t.status_locked && <Pill tone="lock" title="sync will not move this ticket">locked</Pill>}
        {t.repo && <Pill>{t.repo}</Pill>}
        {showStatus && <Pill>{STATUS_LABEL[t.status] || t.status}</Pill>}
        {t.archived && <Pill title={`archived ${t.archived_at} UTC`}>archived</Pill>}
        {t.watching > 0 && <Pill tone="lock" title="parked: the board is checking for something to finish">watching</Pill>}
        {t.fable_pending > 0 && <Pill tone="p1" title="an agent asked to use Fable: open the ticket to decide">Fable request</Pill>}
        {running && <Pill tone="work" title="a run is in progress"><span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />running</Pill>}
        {onRun && !running && (
          <button type="button" aria-label={`Run ${t.title}`} title="Run this ticket with its agent" onClick={(e) => { e.stopPropagation(); onRun(t.id); }}
            className="ml-auto rounded-md border border-line px-1.5 py-0.5 text-[11px] text-muted hover:border-accent hover:text-accent">▶ Run</button>
        )}
      </div>
      {(canArchive || canUnarchive) && (
        <div className="mt-2 flex justify-end">
          {canArchive && (
            <button type="button" aria-label={`Archive ${t.title}`} title="Clear this ticket off the board. Nothing is deleted." {...press} onClick={(e) => { e.stopPropagation(); onArchive(t.id); }}
              className="rounded-md border border-line px-1.5 py-0.5 text-[11px] text-muted hover:border-accent hover:text-accent">Archive</button>
          )}
          {canUnarchive && (
            <button type="button" aria-label={`Unarchive ${t.title}`} title="Bring this ticket back onto the board" {...press} onClick={(e) => { e.stopPropagation(); onUnarchive(t.id); }}
              className="rounded-md border border-line px-1.5 py-0.5 text-[11px] text-muted hover:border-accent hover:text-accent">Unarchive</button>
          )}
        </div>
      )}
    </div>
  );
}

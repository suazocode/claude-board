import { useRef, useState } from 'react';
import { Pill } from '../../components/Pill.jsx';
import Markdown from '../../components/Markdown.jsx';

const label = (r) => `${r.agent_emoji || ''} ${r.agent_name || 'agent'}`.trim();
const status = (r) => `${r.model || '?'} · ${r.status}${r.cost_usd != null ? ` · $${Number(r.cost_usd).toFixed(2)}` : ''}`;

// The child runs a run started, nested as collapsible blocks: agent, model, status, cost, the task it was given,
// its reply (the comment its run wrote) and, inside, anything it delegated in turn. Done children start collapsed.
export default function DelegationTree({ parentId, runs, comments, depth = 0 }) {
  const kids = runs.filter((r) => r.parent_run_id === parentId && r.id !== parentId).sort((a, b) => a.id - b.id);
  // Open/closed is decided once per run (open unless done) and after that follows the user's toggles, so a child
  // whose status flips to done on a reload does not snap shut.
  const firstSeen = useRef(new Map());
  const [toggled, setToggled] = useState({});
  if (!kids.length) return null;
  for (const r of kids) if (!firstSeen.current.has(r.id)) firstSeen.current.set(r.id, r.status !== 'done');
  const replyOf = (id) => comments.find((c) => c.run_id === id && c.author !== 'you');
  return (
    <ul className={`flex flex-col gap-1 ${depth ? 'ml-3 border-l border-line pl-3' : ''}`}>
      {kids.map((r) => {
        const reply = replyOf(r.id);
        return (
          <li key={r.id}>
            <details open={toggled[r.id] ?? firstSeen.current.get(r.id)} onToggle={(e) => { const o = e.currentTarget.open; setToggled((t) => (t[r.id] === o ? t : { ...t, [r.id]: o })); }} className="rounded-lg border border-line bg-panel/60 text-sm">
              <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-2 py-1 text-xs">
                <span className="font-medium text-ink"><span aria-hidden="true">↳</span> {label(r)}</span>
                <Pill tone={r.status === 'failed' || r.status === 'stopped' ? 'p1' : r.status === 'running' ? 'work' : 'src'}>{status(r)}</Pill>
              </summary>
              <div className="flex flex-col gap-2 px-3 pb-2">
                {r.task && <div className="text-xs text-muted"><span className="font-medium">Task:</span> <span className="whitespace-pre-wrap">{r.task}</span></div>}
                {reply && <Markdown text={reply.body} />}
                {!reply && r.status === 'running' && <div className="text-xs text-muted">working…</div>}
                {r.error && !reply && <div className="text-xs text-p1">{r.error}</div>}
                <DelegationTree parentId={r.id} runs={runs} comments={comments} depth={depth + 1} />
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}

import { ago } from '../../lib/format.js';

// Slack mentions in channels that are waiting for a reply from Chris (direct messages are left out). Reply happens in Slack (Open in Slack); Done hides one here.
export default function SlackList({ slack, onDismiss, onRefresh }) {
  const items = slack.items || [];
  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Slack{slack.configured ? ` · ${items.length} to address` : ''}</h2>
        <span className="flex-1" />
        {slack.source === 'claude' && <span className="text-[11px] text-muted" title="Read through Claude's Slack connection">via Claude</span>}
        {slack.fetched_at && <span className="text-[11px] text-muted">fetched {ago(slack.fetched_at)}</span>}
        {slack.configured && <button type="button" className="rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent" onClick={onRefresh}>Refresh</button>}
      </div>
      {!slack.configured && <p className="text-sm text-muted">Connect Slack in Settings to see Slack mentions in channels waiting for a reply.</p>}
      {slack.last_error && <p className="mb-2 text-xs text-p1">{slack.last_error}</p>}
      {slack.configured && items.length === 0 && <p className="text-sm text-muted">{slack.source === 'claude' && !slack.fetched_at ? 'Not checked yet. Press Refresh to ask Claude (about a minute).' : 'Nothing to address'}</p>}
      <ul className="flex flex-col gap-2">
        {items.map((m) => (
          <li key={`${m.channel}/${m.ts}`} className="border-l-2 border-line pl-3">
            <div className="text-xs font-medium">{m.author_name || m.author_id || 'someone'} · #{m.channel_name || 'channel'} · {ago(m.posted_at)}</div>
            <div className="line-clamp-3 whitespace-pre-wrap text-sm">{m.text}</div>
            <div className="mt-1 flex gap-3 text-xs">
              {m.permalink && <a className="text-accent hover:underline" href={m.permalink} target="_blank" rel="noreferrer">Open in Slack</a>}
              <button type="button" className="text-muted hover:text-ink" onClick={() => onDismiss(m.channel, m.ts)}>Done</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

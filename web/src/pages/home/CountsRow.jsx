const TILES = [['backlog', 'Backlog'], ['in_progress', 'In progress'], ['in_review', 'In review'], ['done_7d', 'Done this week']];

// The tracker tiles follow Settings > Integrations; one that is switched off still shows while tickets from it wait in its lane.
export default function CountsRow({ counts, tools }) {
  const tiles = [...TILES,
    ...(tools?.jira !== false || counts.jira_inbox > 0 ? [['jira_inbox', 'New from Jira']] : []),
    ...(tools?.monday || counts.monday_inbox > 0 ? [['monday_inbox', 'New from monday.com']] : [])];
  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${tiles.length}, minmax(0, 1fr))` }}>
      {tiles.map(([k, label]) => (
        <a key={k} href="#board" className="rounded-xl border border-line bg-panel px-4 py-3 transition hover:border-accent">
          <div className="text-2xl font-semibold">{counts[k] ?? 0}</div>
          <div className="text-xs text-muted">{label}</div>
        </a>
      ))}
    </div>
  );
}

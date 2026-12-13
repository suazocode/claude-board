const TILES = [['backlog', 'Backlog'], ['in_progress', 'In progress'], ['in_review', 'In review'], ['done_7d', 'Done this week'], ['jira_inbox', 'New from Jira']];

export default function CountsRow({ counts }) {
  return (
    <div className="grid grid-cols-5 gap-3">
      {TILES.map(([k, label]) => (
        <a key={k} href="#board" className="rounded-xl border border-line bg-panel px-4 py-3 transition hover:border-accent">
          <div className="text-2xl font-semibold">{counts[k] ?? 0}</div>
          <div className="text-xs text-muted">{label}</div>
        </a>
      ))}
    </div>
  );
}

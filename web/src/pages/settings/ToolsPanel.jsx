const GROUPS = [
  ['Messages waiting for you', [['use_slack', 'Slack'], ['use_teams', 'Microsoft Teams'], ['use_gmail', 'Gmail']]],
  ['Work tracking', [['use_jira', 'Jira'], ['use_monday', 'monday.com']]],
];

// Settings > Tools: which tools the board reads. A form read from an older server has no switches: Slack and Jira count as on.
export const isOn = (form, key) => (form[key] ?? (key === 'use_slack' || key === 'use_jira' ? '1' : '0')) === '1';

export default function ToolsPanel({ form, set }) {
  return (
    <section aria-label="Tools" className="mt-3">
      <h3 className="text-sm font-semibold">Tools</h3>
      <p className="mt-1 text-xs text-muted">Pick the tools the board reads. Each one you tick gets its own section below; press Save to keep the choice. Switching a tool off stops its checks and keeps its login and the tickets it already brought in. It does not change which connections an agent has in a run.</p>
      <div className="mt-2 grid grid-cols-2 gap-3">
        {GROUPS.map(([title, tools]) => (
          <fieldset key={title} className="rounded-lg border border-line p-3">
            <legend className="px-1 text-xs font-medium text-muted">{title}</legend>
            {tools.map(([k, label]) => <label key={k} className="flex items-center gap-2 py-0.5 text-sm"><input type="checkbox" checked={isOn(form, k)} onChange={set(k)} /> {label}</label>)}
          </fieldset>
        ))}
      </div>
    </section>
  );
}

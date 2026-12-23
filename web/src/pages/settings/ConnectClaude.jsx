import { api } from '../../api.js';

const LINK = 'https://claude.ai/customize/connectors';

// The steps for a tool that Claude reads: connect it in Claude, then let the board ask once. `values` are the settings that switch it on.
export default function ConnectClaude({ label, connector = label, refresh, values, row, busy, act, save, toast }) {
  const live = row.on && row.via === 'claude';
  const check = () => act(async () => {
    await save(values);
    const r = await api('POST', refresh);
    toast(r.last_error ? `${label}: ${r.last_error}` : `${label}: ${r.items?.length ?? 0} to address`);
  });
  return (
    <div className="mt-3 text-xs">
      <ol className="list-decimal space-y-1 pl-5">
        <li>In <a className="text-accent hover:underline" href={LINK} target="_blank" rel="noreferrer">Claude's connectors</a>, connect <b>{connector}</b>.</li>
        <li>Come back here and press the button. Claude looks once, which takes a minute or two.</li>
      </ol>
      <button type="button" className="btn mt-2" disabled={busy} onClick={check}>{busy ? 'Working…' : live ? 'Check now' : `Connect ${label} through Claude`}</button>
      <p className="mt-2 text-muted">Every check asks Claude (read-only, the small model) and uses about 30 cents of tokens. Checks run between 06:00 and 20:00, and when you press Refresh on the Home page.</p>
    </div>
  );
}

import { useState } from 'react';
import { api } from '../../api.js';
import Field from '../../components/Field.jsx';
import ConnectClaude from './ConnectClaude.jsx';
import TokenLine from './TokenLine.jsx';

export default function SlackSetup({ form, set, row, secret, loading, busy, act, save, toast }) {
  const [token, setToken] = useState('');
  const source = form.slack_source ?? 'auto';
  const saveToken = () => act(async () => {
    await api('PUT', '/api/secrets/slack_token', { token: token.trim() });
    setToken(''); toast('Slack token saved');
    if (!row.on || source === 'claude') await save({ use_slack: '1', slack_source: source === 'claude' ? 'auto' : source });
  });
  const clearToken = () => act(async () => { await api('DELETE', '/api/secrets/slack_token'); toast('Slack token removed'); });
  return (
    <>
      <Field id="s-slack-source" label="Where Slack comes from">
        <select id="s-slack-source" className="input" value={source} onChange={set('slack_source')}>
          <option value="auto">Automatic: a Slack token if one is set, otherwise Claude's Slack connection</option>
          <option value="claude">Claude's Slack connection (no Slack app needed, uses tokens)</option>
          <option value="token">A Slack token only</option>
        </select>
      </Field>
      <p className="mt-1 text-xs text-muted">Only mentions of you in channels are shown; direct messages and group direct messages are left out.</p>
      {(source === 'claude' || (source === 'auto' && !secret?.set)) && <>
        <ConnectClaude label="Slack" refresh="/api/slack/refresh" values={{ use_slack: '1', slack_source: source }} row={row} busy={busy} act={act} save={save} toast={toast} />
        <div className="mt-2 grid grid-cols-2 gap-3">
          <Field id="s-slack-claude-poll" label="Claude checks every (minutes, 15–720)"><input id="s-slack-claude-poll" type="number" min="15" max="720" step="15" className="input" value={form.slack_claude_poll_min ?? ''} onChange={set('slack_claude_poll_min')} /></Field>
        </div>
      </>}
      {source !== 'claude' && <>
        <h4 className="mt-4 text-sm font-medium">Slack token{source === 'auto' ? ' (optional, only if you can create a Slack app)' : ''}</h4>
        <p className="mt-1 text-xs text-muted">With a token the board checks Slack itself and uses no Claude tokens. It is a user token (xoxp-…) with search:read, channels:history, groups:history and users:read. It is stored in the macOS Keychain (on Windows, in a file only your Windows account can decrypt), never in the database, and only ever sent to slack.com.</p>
        <TokenLine secret={secret} loading={loading} name={secret?.user?.name && `@${secret.user.name}`} label="Slack" onClear={clearToken} busy={busy} />
        <Field id="s-slack-token" label="Slack user token">
          <div className="flex gap-2">
            <input id="s-slack-token" type="password" autoComplete="off" className="input font-mono text-xs" value={token} onChange={(e) => setToken(e.target.value)} placeholder="xoxp-…" />
            <button type="button" className="btn shrink-0" aria-label={row.on ? 'Save token for Slack' : 'Connect Slack with this token'} onClick={saveToken} disabled={busy || !token.trim()}>{row.on ? 'Save token' : 'Connect'}</button>
          </div>
        </Field>
      </>}
      <div className="grid grid-cols-2 gap-3">
        {source !== 'claude' && <Field id="s-slack-poll" label="Token source polls every (minutes, 1–30)"><input id="s-slack-poll" type="number" min="1" max="30" step="1" className="input" value={form.slack_poll_min ?? ''} onChange={set('slack_poll_min')} /></Field>}
        <Field id="s-slack-days" label="Look back (days, 1–30)"><input id="s-slack-days" type="number" min="1" max="30" step="1" className="input" value={form.slack_mention_days ?? ''} onChange={set('slack_mention_days')} /></Field>
      </div>
    </>
  );
}

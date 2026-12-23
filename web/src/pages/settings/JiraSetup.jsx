import { useState } from 'react';
import { api } from '../../api.js';
import Field from '../../components/Field.jsx';
import JiraTeamPanel from './JiraTeamPanel.jsx';
import TokenLine from './TokenLine.jsx';

export default function JiraSetup({ form, setForm, set, row, secret, loading, busy, act, save, toast }) {
  const [token, setToken] = useState('');
  const connect = () => act(async () => {
    await save({ jira_base_url: form.jira_base_url, jira_email: form.jira_email ?? '' });
    await api('PUT', '/api/secrets/jira_token', { token: token.trim() });
    setToken(''); toast('Jira token saved');
    if (!row.on) await save({ use_jira: '1' });
  });
  const sync = () => act(async () => {
    const r = await api('POST', '/api/jira/sync'), x = r.last_result;
    toast(r.configured === false ? 'Jira: not set up yet (save the site and email, then a token)' : r.last_error ? `Jira: ${r.last_error}` : x ? `Jira: ${x.created} new, ${x.updated} updated, ${x.moved} moved, ${x.closed} closed` : 'Jira: nothing to sync');
  });
  return (
    <>
      <p className="mt-2 text-xs text-muted">Create an API token under <a className="text-accent hover:underline" href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noreferrer">your Atlassian account</a>, for the email below. It is stored in the macOS Keychain (on Windows, in a file only your Windows account can decrypt), never in the database, and only ever sent to your Jira site.</p>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <Field id="s-jira" label="Jira site (blank = no links)"><input id="s-jira" className="input font-mono text-xs" value={form.jira_base_url ?? ''} onChange={set('jira_base_url')} placeholder="https://example.atlassian.net" /></Field>
        <Field id="s-jira-email" label="Email"><input id="s-jira-email" type="email" className="input" value={form.jira_email ?? ''} onChange={set('jira_email')} /></Field>
      </div>
      <TokenLine secret={secret} loading={loading} name={secret?.user?.displayName} label="Jira" />
      <Field id="s-jira-token" label="Jira API token">
        <div className="flex gap-2">
          <input id="s-jira-token" type="password" autoComplete="off" className="input font-mono text-xs" value={token} onChange={(e) => setToken(e.target.value)} />
          <button type="button" className="btn shrink-0" aria-label={secret?.set ? 'Save token for Jira' : 'Connect Jira with this token'} onClick={connect} disabled={busy || !token.trim()}>{secret?.set ? 'Save token' : 'Connect'}</button>
        </div>
      </Field>
      {row.on && <>
        <div className="grid grid-cols-2 items-end gap-3">
          <Field id="s-jira-poll" label="Poll every (minutes, 1–60)"><input id="s-jira-poll" type="number" min="1" max="60" step="1" className="input" value={form.jira_poll_min ?? ''} onChange={set('jira_poll_min')} /></Field>
          <div className="pb-1"><button type="button" className="btn" onClick={sync} disabled={busy}>Sync now</button></div>
        </div>
        <JiraTeamPanel form={form} setForm={setForm} />
      </>}
    </>
  );
}

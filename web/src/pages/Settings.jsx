import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useToast } from '../lib/toast.jsx';
import { MODELS, MODEL_LABEL } from '../lib/models.js';
import { ago } from '../lib/format.js';
import { setJiraBase } from '../lib/jira.js';
import Field from '../components/Field.jsx';
import SharePanel from './settings/SharePanel.jsx';
import ToolsPanel, { isOn } from './settings/ToolsPanel.jsx';
import MondayPanel from './settings/MondayPanel.jsx';
import JiraTeamPanel from './settings/JiraTeamPanel.jsx';

export default function Settings() {
  const toast = useToast();
  const [form, setForm] = useState(null);
  const [detected, setDetected] = useState(null);
  const [busy, setBusy] = useState(false);

  const [secret, setSecret] = useState(null);
  const [token, setToken] = useState('');
  const loadSecret = useCallback(() => api('GET', '/api/secrets').then(setSecret).catch((e) => setSecret({ slack_token: { set: false, user: null, checked_at: null, error: e.message }, jira_token: { set: false, user: null, checked_at: null, error: e.message } })), []);
  useEffect(() => { loadSecret(); }, [loadSecret]);
  const [jtoken, setJtoken] = useState('');
  const saveJiraToken = async () => {
    if (busy || !jtoken.trim()) return;
    setBusy(true);
    try { await api('PATCH', '/api/settings', { jira_base_url: form.jira_base_url, jira_email: form.jira_email ?? '' }); setJiraBase(form.jira_base_url); await api('PUT', '/api/secrets/jira_token', { token: jtoken.trim() }); setJtoken(''); toast('Jira token saved'); await loadSecret(); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const clearJiraToken = async () => {
    if (busy) return;
    setBusy(true);
    try { await api('DELETE', '/api/secrets/jira_token'); toast('Jira token removed'); await loadSecret(); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const syncJira = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api('POST', '/api/jira/sync');
      const x = r.last_result;
      toast(r.configured === false ? 'Jira: not set up yet (save the site and email, then a token)' : r.last_error ? `Jira: ${r.last_error}` : x ? `Jira: ${x.created} new, ${x.updated} updated, ${x.moved} moved, ${x.closed} closed` : 'Jira: nothing to sync');
    } catch (e) { toast(e.message); } finally { setBusy(false); }
    await loadSecret();
  };
  const saveToken = async () => {
    if (busy || !token.trim()) return;
    setBusy(true);
    try { await api('PUT', '/api/secrets/slack_token', { token: token.trim() }); setToken(''); toast('Slack token saved'); await loadSecret(); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const clearToken = async () => {
    if (busy) return;
    setBusy(true);
    try { await api('DELETE', '/api/secrets/slack_token'); toast('Slack token removed'); await loadSecret(); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };

  useEffect(() => { api('GET', '/api/settings').then(setForm).catch((e) => toast(e.message)); }, [toast]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? (e.target.checked ? '1' : '0') : e.target.value }));

  const detect = async () => { try { setDetected(await api('POST', '/api/settings/detect-claude')); } catch (e) { toast(e.message); } };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    // slack_owner_id is the app's (it changes when the token does); sending the value read at mount would be stale.
    const { slack_owner_id: _owner, slack_claude_last: _s, teams_last: _t, gmail_last: _g, ...body } = form;
    try { const saved = await api('PATCH', '/api/settings', body); setForm(saved); setJiraBase(saved.jira_base_url); toast('Settings saved'); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };

  if (!form) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="max-w-2xl">
      <h2 className="text-lg font-semibold">Settings</h2>
      <ToolsPanel form={form} set={set} />
      <h3 className="mt-6 text-sm font-semibold">Claude and runs</h3>
      <Field id="s-bin" label="Claude binary">
        <div className="flex gap-2">
          <input id="s-bin" className="input font-mono text-xs" value={form.claude_bin} onChange={set('claude_bin')} placeholder="Click Detect, or paste the path to the claude CLI" />
          <button type="button" className="btn shrink-0" onClick={detect}>Detect</button>
        </div>
      </Field>
      {detected && (
        <div className="mt-2 rounded-lg border border-line p-2 text-xs">
          {detected.current && <div className="mb-1 text-muted">Current: {detected.current.path} — {detected.current.version || 'did not answer --version'}</div>}
          {detected.candidates.length === 0 && <div className="text-muted">No claude binary found in the usual places.</div>}
          {detected.candidates.map((c, i) => (
            <div key={c.path} className="flex items-center gap-2 py-0.5">
              <span className="font-mono">{c.path}</span>
              <span className="text-muted">{c.version || c.source}{i === 0 && detected.first_version ? ` · ${detected.first_version}` : ''}</span>
              <button type="button" className="btn ml-auto" onClick={() => setForm((f) => ({ ...f, claude_bin: c.path }))}>Use</button>
            </div>
          ))}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field id="s-model" label="Default model">
          <select id="s-model" className="input" value={form.default_model} onChange={set('default_model')}>{MODELS.map((m) => <option key={m} value={m}>{MODEL_LABEL[m]}</option>)}</select>
        </Field>
        <Field id="s-git" label="Git root (blank = ~/Developer/git)"><input id="s-git" className="input font-mono text-xs" value={form.git_root} onChange={set('git_root')} /></Field>
        <Field id="s-budget" label="Budget per run, USD (blank = no cap)"><input id="s-budget" type="number" min="0" step="0.5" className="input" value={form.run_budget_usd} onChange={set('run_budget_usd')} /></Field>
        <Field id="s-idle" label="Stop a run after this many minutes with no output (0 = off)"><input id="s-idle" type="number" min="0" max="1440" step="1" className="input" value={form.run_idle_min} onChange={set('run_idle_min')} /></Field>
        <Field id="s-timeout" label="Hard ceiling per run, minutes (0 = none)"><input id="s-timeout" type="number" min="0" max="1440" step="1" className="input" value={form.run_timeout_min} onChange={set('run_timeout_min')} /></Field>
        <Field id="s-depth" label="Delegation depth (levels incl. the top run, 1–5)"><input id="s-depth" type="number" min="1" max="5" step="1" className="input" value={form.delegate_max_depth} onChange={set('delegate_max_depth')} /></Field>
        <Field id="s-children" label="Children per run (0 = delegation off)"><input id="s-children" type="number" min="0" max="20" step="1" className="input" value={form.delegate_max_children} onChange={set('delegate_max_children')} /></Field>
        <Field id="s-chain" label="Chain budget, USD (blank = no cap)"><input id="s-chain" type="number" min="0" step="0.5" className="input" value={form.delegate_chain_budget_usd} onChange={set('delegate_chain_budget_usd')} /></Field>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.run_publish === '1'} onChange={set('run_publish')} /> Let agents push branches and open pull requests when a ticket calls for it</label>
      <p className="mt-1 text-xs text-muted">Off: every run is told to stop before pushing or opening a pull request and hand you the command. Force-pushes and pushes to main stay off either way. Messages (Slack, email, Teams) always follow the ask-first rule, whatever this says: agents write the draft and ask you, unless the ticket or your text tells them to send it.</p>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.fable_requests === '1'} onChange={set('fable_requests')} /> Let agents ask to use Fable (the most expensive model)</label>
      <p className="mt-1 text-xs text-muted">An agent running a ticket may ask for one run on Fable and give a reason. Every use still needs your click on the ticket, and nothing runs on Fable until you approve. Off: the request tool refuses.</p>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.subtask_proposals === '1'} onChange={set('subtask_proposals')} /> Let agents propose splitting a ticket into subtasks</label>
      <p className="mt-1 text-xs text-muted">An agent running a ticket may propose a split into subtasks. Nothing is created until you click Create on the ticket, and Run all is a separate click. Off: the tool refuses.</p>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <Field id="s-parallel" label="Subtask runs at once (1–8)"><input id="s-parallel" type="number" min="1" max="8" step="1" className="input" value={form.parallel_runs ?? ''} onChange={set('parallel_runs')} /></Field>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.watcher_sync === '1'} onChange={set('watcher_sync')} /> Sync tickets from the Slack task watcher (off: the board is Jira-driven)</label>
      <p className="mt-1 text-xs text-muted">Changing the watcher setting takes effect at the next app start.</p>
      {isOn(form, 'use_slack') && <>
      <h3 className="mt-6 text-sm font-semibold">Slack</h3>
      <Field id="s-slack-source" label="Where Slack comes from">
        <select id="s-slack-source" className="input" value={form.slack_source} onChange={set('slack_source')}>
          <option value="auto">Automatic: a Slack token if one is set, otherwise Claude's Slack connection</option>
          <option value="claude">Claude's Slack connection (no token needed)</option>
          <option value="token">A Slack token only</option>
        </select>
      </Field>
      <p className="mt-1 text-xs text-muted">Claude's Slack connection is the one you set up under Claude Settings &gt; Connectors, so it needs no Slack app and no key. The board asks Claude (read-only, the small model) to list the mentions of you in channels that are waiting for a reply. Direct messages and group direct messages are left out. Each check costs about 30 cents of tokens and takes a minute or two, so it runs every {form.slack_claude_poll_min || 120} minutes between 06:00 and 20:00, and when you press Refresh on the Home page.</p>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <Field id="s-slack-claude-poll" label="Claude checks every (minutes, 15–720)"><input id="s-slack-claude-poll" type="number" min="15" max="720" step="15" className="input" value={form.slack_claude_poll_min} onChange={set('slack_claude_poll_min')} /></Field>
      </div>
      <h4 className="mt-4 text-sm font-medium">Slack token (optional, only if you can create a Slack app)</h4>
      <p className="mt-1 text-xs text-muted">A user token (xoxp-…) with search:read, channels:history, groups:history and users:read. Only mentions of you in channels are shown; direct messages and group direct messages are left out. It is stored in the macOS Keychain (on Windows, in a file only your Windows account can decrypt), never in the database, and only ever sent to slack.com.</p>
      <div className="mt-2 text-xs">
        {secret?.slack_token?.set
          ? <span>Set · signed in as @{secret.slack_token.user?.name || '?'} · checked {ago(secret.slack_token.checked_at)} <button type="button" className="ml-2 rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent" aria-label="Clear Slack token" onClick={clearToken} disabled={busy}>Clear</button></span>
          : <span className="text-muted">{secret?.slack_token?.error ? secret.slack_token.error : secret === null ? 'Checking…' : 'Not set'}</span>}
      </div>
      <Field id="s-slack-token" label="Slack user token">
        <div className="flex gap-2">
          <input id="s-slack-token" type="password" autoComplete="off" className="input font-mono text-xs" value={token} onChange={(e) => setToken(e.target.value)} placeholder="xoxp-…" />
          <button type="button" className="btn shrink-0" aria-label="Save Slack token" onClick={saveToken} disabled={busy || !token.trim()}>Save token</button>
        </div>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field id="s-slack-poll" label="Token source polls every (minutes, 1–30)"><input id="s-slack-poll" type="number" min="1" max="30" step="1" className="input" value={form.slack_poll_min} onChange={set('slack_poll_min')} /></Field>
        <Field id="s-slack-days" label="Look back (days, 1–30)"><input id="s-slack-days" type="number" min="1" max="30" step="1" className="input" value={form.slack_mention_days} onChange={set('slack_mention_days')} /></Field>
      </div>
      </>}
      {(isOn(form, 'use_teams') || isOn(form, 'use_gmail')) && (
        <section aria-label="Teams and Gmail">
          <h3 className="mt-6 text-sm font-semibold">{[isOn(form, 'use_teams') && 'Teams', isOn(form, 'use_gmail') && 'Gmail'].filter(Boolean).join(' and ')}</h3>
          <p className="mt-1 text-xs text-muted">Read through the connections you set up under Claude Settings &gt; Connectors, so there is no key to enter here. The board only reads, and answering happens in the tool itself.</p>
          {isOn(form, 'use_teams') && <p className="mt-1 text-xs text-muted">Teams needs Claude's Microsoft 365 connection, which takes a work or school account and an administrator's approval. It lists mentions of you in channels that wait for a reply; chats are left out.</p>}
          {isOn(form, 'use_gmail') && <p className="mt-1 text-xs text-muted">Gmail needs Claude's Gmail connection. It lists inbox threads where a person is waiting for your reply; newsletters and automatic mail are left out. The sender, subject and first lines are kept in this computer's board database.</p>}
          <p className="mt-1 text-xs text-muted">Each check of each tool is a model call (the same kind as Claude's Slack check, about 30 cents of tokens). Checks run between 06:00 and 20:00, and when you press Refresh on the Home page.</p>
          <div className="mt-2 grid grid-cols-2 gap-3">
            <Field id="s-comms-poll" label="Check every (minutes, 15–720)"><input id="s-comms-poll" type="number" min="15" max="720" step="15" className="input" value={form.comms_poll_min ?? ''} onChange={set('comms_poll_min')} /></Field>
            <Field id="s-comms-days" label="Look back this many days (1–30)"><input id="s-comms-days" type="number" min="1" max="30" step="1" className="input" value={form.comms_days ?? ''} onChange={set('comms_days')} /></Field>
          </div>
        </section>
      )}
      {isOn(form, 'use_jira') && <>
      <h3 className="mt-6 text-sm font-semibold">Jira</h3>
      <p className="mt-1 text-xs text-muted">An Atlassian API token for the email below. It is stored in the macOS Keychain (on Windows, in a file only your Windows account can decrypt), never in the database, and only ever sent to your Jira site.</p>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <Field id="s-jira" label="Jira site (blank = no links)"><input id="s-jira" className="input font-mono text-xs" value={form.jira_base_url} onChange={set('jira_base_url')} placeholder="https://example.atlassian.net" /></Field>
        <Field id="s-jira-email" label="Email"><input id="s-jira-email" type="email" className="input" value={form.jira_email ?? ''} onChange={set('jira_email')} /></Field>
      </div>
      <div className="mt-2 text-xs">
        {secret?.jira_token?.set
          ? <span>Set · signed in as {secret.jira_token.user?.displayName || '?'} · checked {ago(secret.jira_token.checked_at)} <button type="button" className="ml-2 rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent" aria-label="Clear Jira token" onClick={clearJiraToken} disabled={busy}>Clear</button></span>
          : <span className="text-muted">{secret?.jira_token?.error ? secret.jira_token.error : secret === null ? 'Checking…' : 'Not set'}</span>}
      </div>
      <Field id="s-jira-token" label="Jira API token">
        <div className="flex gap-2">
          <input id="s-jira-token" type="password" autoComplete="off" className="input font-mono text-xs" value={jtoken} onChange={(e) => setJtoken(e.target.value)} />
          <button type="button" className="btn shrink-0" aria-label="Save Jira token" onClick={saveJiraToken} disabled={busy || !jtoken.trim()}>Save token</button>
        </div>
      </Field>
      <div className="grid grid-cols-2 items-end gap-3">
        <Field id="s-jira-poll" label="Poll every (minutes, 1–60)"><input id="s-jira-poll" type="number" min="1" max="60" step="1" className="input" value={form.jira_poll_min ?? ''} onChange={set('jira_poll_min')} /></Field>
        <div className="pb-1"><button type="button" className="btn" onClick={syncJira} disabled={busy}>Sync now</button></div>
      </div>
      <JiraTeamPanel form={form} setForm={setForm} />
      </>}
      {isOn(form, 'use_monday') && <MondayPanel form={form} setForm={setForm} set={set} secret={secret?.monday_token} reloadSecret={loadSecret} />}
      <h3 className="mt-6 text-sm font-semibold">Links</h3>
      <p className="mt-1 text-xs text-muted">Pull request links show open, draft, merged or closed, with review and check counts, read through the GitHub command line (gh). Merged and closed pull requests are read once and never again.</p>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <Field id="s-links-poll" label="Refresh PR state every (minutes, 0 = off)"><input id="s-links-poll" type="number" min="0" max="120" step="1" className="input" value={form.links_pr_poll_min ?? ''} onChange={set('links_pr_poll_min')} /></Field>
      </div>
      <div className="mt-4"><button type="button" className="btn-primary" onClick={save} disabled={busy}>Save</button></div>
      <SharePanel />
    </div>
  );
}

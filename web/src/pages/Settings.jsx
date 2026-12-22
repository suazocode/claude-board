import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useToast } from '../lib/toast.jsx';
import { MODELS, MODEL_LABEL } from '../lib/models.js';
import { setJiraBase } from '../lib/jira.js';
import Field from '../components/Field.jsx';
import SharePanel from './settings/SharePanel.jsx';
import IntegrationsPanel from './settings/IntegrationsPanel.jsx';

export default function Settings() {
  const toast = useToast();
  const [form, setForm] = useState(null);
  const [detected, setDetected] = useState(null);
  const [busy, setBusy] = useState(false);

  const [secret, setSecret] = useState(null);
  const loadSecret = useCallback(() => api('GET', '/api/secrets').then(setSecret).catch((e) => setSecret({ slack_token: { set: false, user: null, checked_at: null, error: e.message }, jira_token: { set: false, user: null, checked_at: null, error: e.message } })), []);
  useEffect(() => { loadSecret(); }, [loadSecret]);
  useEffect(() => { api('GET', '/api/settings').then(setForm).catch((e) => toast(e.message)); }, [toast]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? (e.target.checked ? '1' : '0') : e.target.value }));

  const detect = async () => { try { setDetected(await api('POST', '/api/settings/detect-claude')); } catch (e) { toast(e.message); } };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    // slack_owner_id is the app's (it changes when the token does); sending the value read at mount would be stale.
    const { slack_owner_id: _owner, slack_claude_last: _s, teams_last: _t, gmail_last: _g, gmail_email: _e, ...body } = form;
    try { const saved = await api('PATCH', '/api/settings', body); setForm(saved); setJiraBase(saved.jira_base_url); toast('Settings saved'); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };

  if (!form) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="max-w-2xl">
      <h2 className="text-lg font-semibold">Settings</h2>
      <IntegrationsPanel form={form} setForm={setForm} set={set} secrets={secret} reloadSecrets={loadSecret} />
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

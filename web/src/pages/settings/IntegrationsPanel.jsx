import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import { ago } from '../../lib/format.js';
import { setJiraBase } from '../../lib/jira.js';
import SlackSetup from './SlackSetup.jsx';
import TeamsSetup from './TeamsSetup.jsx';
import GmailSetup from './GmailSetup.jsx';
import JiraSetup from './JiraSetup.jsx';
import MondaySetup from './MondaySetup.jsx';

// `keys` are the settings that belong to a tool, sent by its own Save button; `secret` is the login the board itself keeps.
const TOOLS = [
  { id: 'slack', label: 'Slack', mark: 'S', tint: 'bg-purple-700', about: 'Mentions of you in channels that wait for a reply', secret: 'slack_token', Setup: SlackSetup, keys: ['slack_source', 'slack_claude_poll_min', 'slack_poll_min', 'slack_mention_days'] },
  { id: 'gmail', label: 'Gmail', mark: 'G', tint: 'bg-red-600', about: 'Email from people who wait for your reply', secret: 'gmail_password', Setup: GmailSetup, keys: ['gmail_source', 'gmail_poll_min', 'comms_poll_min', 'comms_days'] },
  { id: 'teams', label: 'Microsoft Teams', mark: 'T', tint: 'bg-indigo-600', about: 'Mentions of you in channels that wait for a reply', Setup: TeamsSetup, keys: ['comms_poll_min', 'comms_days'] },
  { id: 'jira', label: 'Jira', mark: 'J', tint: 'bg-blue-600', about: 'Issues assigned to you, as tickets on the board', secret: 'jira_token', Setup: JiraSetup, keys: ['jira_base_url', 'jira_email', 'jira_poll_min', 'jira_team', 'jira_sprints'] },
  { id: 'monday', label: 'monday.com', mark: 'm', tint: 'bg-amber-600', about: 'Items assigned to you, as tickets on the board', secret: 'monday_token', Setup: MondaySetup, keys: ['monday_boards', 'monday_poll_min'] },
];

// A form read from an older server has no switches: Slack and Jira count as on.
const isOn = (form, id) => (form[`use_${id}`] ?? (id === 'slack' || id === 'jira' ? '1' : '0')) === '1';

function status(r) {
  const who = r.account ? ` as ${r.account}` : '', when = r.checked_at ? ` · checked ${ago(r.checked_at)}` : '';
  if (r.state === 'connected') return { dot: 'bg-done', text: `Connected${who}${r.via === 'claude' ? ' through Claude' : ''}${when}` };
  if (r.state === 'error') return { dot: 'bg-p1', text: r.detail };
  if (r.state === 'needs_setup') return { dot: 'bg-warn', text: `Not finished: ${r.detail}` };
  if (r.state === 'unchecked') return { dot: 'bg-warn', text: `On${r.via === 'claude' ? ', through Claude' : ''}. Not checked yet since the app started` };
  return { dot: 'bg-line', text: r.has_login ? 'Switched off. Your login is saved' : 'Not connected' };
}

// Settings > Integrations: every tool the board can read, connected ones first. Each opens in place to connect, change or disconnect it, and saves by itself.
export default function IntegrationsPanel({ form, setForm, set, secrets, reloadSecrets }) {
  const toast = useToast();
  const [rows, setRows] = useState([]);
  const [open, setOpen] = useState('');
  const [pinned, setPinned] = useState(false); // the group the open tool was in: it stays there until closed, or its form would start over
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false); // Disconnect was pressed once
  const loadRows = useCallback(() => api('GET', '/api/integrations').then((r) => { if (Array.isArray(r)) setRows(r); }).catch(() => {}), []);
  useEffect(() => { loadRows(); const t = setInterval(loadRows, 15000); return () => clearInterval(t); }, [loadRows]);

  const act = async (fn) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (e) { toast(e.message); } finally { await Promise.all([loadRows(), reloadSecrets()]); setBusy(false); }
  };
  // Saves these settings only, and leaves other unsaved edits on the page alone.
  const save = async (values) => {
    const saved = await api('PATCH', '/api/settings', values);
    if ('jira_base_url' in values) setJiraBase(saved.jira_base_url ?? values.jira_base_url);
    setForm((f) => ({ ...f, ...Object.fromEntries(Object.keys(values).map((k) => [k, saved[k] ?? values[k]])) }));
  };
  const saveOptions = (t) => act(async () => { await save(Object.fromEntries(t.keys.filter((k) => form[k] !== undefined).map((k) => [k, form[k]]))); toast(`${t.label} options saved`); });
  const show = (t) => { setPinned(connected(t)); setOpen((o) => (o === t.id ? '' : t.id)); setAsking(false); };
  const disconnect = (t, row) => act(async () => {
    await save({ [`use_${t.id}`]: '0' });
    if (t.secret && row.has_login) await api('DELETE', `/api/secrets/${t.secret}`);
    setAsking(false); setOpen(''); toast(`${t.label} disconnected`);
  });

  const list = TOOLS.map((t) => {
    const on = isOn(form, t.id);
    return { ...t, row: rows.find((r) => r.id === t.id) || { id: t.id, on, state: on ? 'unchecked' : 'off', via: '', has_login: !!secrets?.[t.secret]?.set, account: '', detail: '', checked_at: null } };
  });
  const connected = (t) => !['off', 'needs_setup'].includes(t.row.state);
  const active = (t) => (open === t.id ? pinned : connected(t));

  const item = (t) => {
    const { row, Setup } = t, s = status(row), isOpen = open === t.id;
    const turnOn = row.state === 'off' && row.has_login;
    const verb = isOpen ? 'Close' : turnOn ? 'Turn on' : row.state === 'off' ? 'Connect' : row.state === 'needs_setup' ? 'Finish setup' : 'Manage';
    return (
      <li key={t.id} className="border-t border-line first:border-t-0">
        <div className="flex items-center gap-3 px-3 py-2.5">
          <span aria-hidden="true" className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-sm font-semibold text-white ${t.tint}`}>{t.mark}</span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">{t.label}</div>
            <div className="text-xs text-muted">{t.about}</div>
            <div className="mt-0.5 flex items-start gap-1.5 text-xs"><span aria-hidden="true" className={`mt-1 h-2 w-2 shrink-0 rounded-full ${s.dot}`} /><span className={row.state === 'error' ? 'text-p1' : 'text-muted'}>{s.text}</span></div>
          </div>
          <button type="button" className="btn shrink-0" aria-label={`${verb} ${t.label}`} aria-expanded={isOpen} disabled={busy && !isOpen}
            onClick={() => (turnOn && !isOpen ? act(async () => { await save({ [`use_${t.id}`]: '1' }); show(t); }) : show(t))}>{verb}</button>
        </div>
        {isOpen && (
          <section aria-label={t.label} className="border-t border-line bg-line/10 px-4 pb-4 pt-1">
            <Setup form={form} setForm={setForm} set={set} row={row} secret={secrets?.[t.secret]} loading={secrets === null} busy={busy} act={act} save={save} toast={toast} />
            {(row.on || row.has_login) && (
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-xs">
                <button type="button" className="btn" disabled={busy} onClick={() => saveOptions(t)}>Save options</button>
                <span className="flex-1" />
                {asking ? <>
                  <span>{row.has_login ? 'This removes the login saved on this computer.' : 'The board stops checking it.'} Tickets already on the board stay.</span>
                  <button type="button" className="btn text-p1" disabled={busy} onClick={() => disconnect(t, row)}>Yes, disconnect</button>
                  <button type="button" className="btn" onClick={() => setAsking(false)}>Cancel</button>
                </> : <>
                  {row.on && row.has_login && <button type="button" className="btn" disabled={busy} title="Stops the checks and keeps your login" onClick={() => act(async () => { await save({ [`use_${t.id}`]: '0' }); setOpen(''); })}>Turn off</button>}
                  <button type="button" className="btn" disabled={busy} onClick={() => setAsking(true)}>Disconnect</button>
                </>}
              </div>
            )}
          </section>
        )}
      </li>
    );
  };
  const group = (title, items) => items.length > 0 && (
    <div className="mt-3">
      <h4 className="mb-1 text-xs font-medium text-muted">{title}</h4>
      <ul aria-label={title} className="overflow-hidden rounded-lg border border-line">{items.map(item)}</ul>
    </div>
  );
  return (
    <section aria-label="Integrations" className="mt-3">
      <h3 className="text-sm font-semibold">Integrations</h3>
      <p className="mt-1 text-xs text-muted">Connect the tools the board reads, in any mix. This does not change which connections an agent has in a run.</p>
      {group('Connected', list.filter(active))}
      {group('Available', list.filter((t) => !active(t)))}
    </section>
  );
}

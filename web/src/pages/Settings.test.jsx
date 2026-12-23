import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Settings from './Settings.jsx';
import { ToastProvider } from '../lib/toast.jsx';
import { jiraUrl, setJiraBase } from '../lib/jira.js';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const S = { claude_bin: '', default_model: 'sonnet', git_root: '', watcher_sync: '0', run_budget_usd: '2', run_publish: '1', slack_source: 'auto', slack_claude_poll_min: '90', run_idle_min: '20', run_timeout_min: '240', delegate_max_depth: '3', delegate_max_children: '5', delegate_chain_budget_usd: '10', slack_poll_min: '2', slack_mention_days: '7', jira_base_url: 'https://accelins.atlassian.net', jira_email: 'chris@example.com', jira_poll_min: '5' };
const open = async (name) => fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^(Connect|Manage|Finish setup|Turn on) ${name}$`) }));
const NOJ = { set: false, user: null, checked_at: null };
afterEach(() => { vi.unstubAllGlobals(); setJiraBase('https://accelins.atlassian.net'); });

test('loads settings, detects binaries, saves a chosen one', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url) === '/api/settings/detect-claude') return ok({ candidates: [{ path: '/a/claude', version: '2.1.321', source: 'desktop' }], current: null, first_version: '2.1.321 (Claude Code)' });
    if (init.method === 'PATCH') return ok({ ...S, ...JSON.parse(init.body) });
    return ok(S);
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  expect((await screen.findByLabelText('Default model')).value).toBe('sonnet');
  fireEvent.click(screen.getByText('Detect'));
  fireEvent.click(await screen.findByText('Use'));
  expect(screen.getByLabelText('Claude binary').value).toBe('/a/claude');
  fireEvent.change(screen.getByLabelText('Default model'), { target: { value: 'opus' } });
  expect(screen.getByLabelText(/Delegation depth/).value).toBe('3');
  fireEvent.change(screen.getByLabelText(/Children per run/), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText(/Chain budget/), { target: { value: '4' } });
  expect(screen.getByLabelText(/with no output/).value).toBe('20');
  expect(screen.getByLabelText(/Hard ceiling per run/).value).toBe('240');
  fireEvent.change(screen.getByLabelText(/with no output/), { target: { value: '15' } });
  await open('Jira');
  expect(screen.getByLabelText(/Jira site/).value).toBe('https://accelins.atlassian.net');
  fireEvent.change(screen.getByLabelText(/Jira site/), { target: { value: '' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/settings' && i.method === 'PATCH' && JSON.parse(i.body).claude_bin === '/a/claude' && JSON.parse(i.body).default_model === 'opus' && JSON.parse(i.body).delegate_max_children === '2' && JSON.parse(i.body).delegate_chain_budget_usd === '4' && JSON.parse(i.body).run_idle_min === '15' && JSON.parse(i.body).jira_base_url === '')).toBe(true));
  await waitFor(() => expect(jiraUrl('AC-1')).toBe('')); // the saved base takes effect without a reload
});

test('Slack section: shows the token state, saves a token, clears it', async () => {
  const calls = [];
  let secret = { slack_token: { set: false, user: null, checked_at: null }, jira_token: NOJ };
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url) === '/api/secrets' && (!init.method || init.method === 'GET')) return ok(secret);
    if (String(url) === '/api/secrets/slack_token' && init.method === 'PUT') { secret = { jira_token: NOJ, slack_token: { set: true, user: { id: 'U1', name: 'chris' }, checked_at: '2026-11-11 12:00:00' } }; return ok({ ok: true, user: secret.slack_token.user }); }
    if (String(url) === '/api/secrets/slack_token' && init.method === 'DELETE') { secret = { jira_token: NOJ, slack_token: { set: false, user: null, checked_at: null } }; return ok({ ok: true }); }
    if (init.method === 'PATCH') return ok({ ...S, ...JSON.parse(init.body) });
    return ok(S);
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  await open('Slack');
  expect(await screen.findByText('Not set')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Slack user token'), { target: { value: 'xoxp-abc' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save token for Slack' }));
  expect(await screen.findByText(/signed in as @chris/)).toBeTruthy();
  expect(screen.getByLabelText('Slack user token').value).toBe('');
  expect(calls.some(([u, i]) => u === '/api/secrets/slack_token' && i.method === 'PUT' && JSON.parse(i.body).token === 'xoxp-abc')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Clear Slack token' }));
  await waitFor(() => expect(screen.getByText('Not set')).toBeTruthy());
  expect(calls.some(([u, i]) => u === '/api/secrets/slack_token' && i.method === 'DELETE')).toBe(true);
  fireEvent.change(screen.getByLabelText(/Token source polls every/), { target: { value: '5' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/settings' && i.method === 'PATCH' && JSON.parse(i.body).slack_poll_min === '5')).toBe(true));
});

test('Save after saving a token never sends slack_owner_id', async () => {
  const calls = [];
  let owner = '';
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url) === '/api/secrets') return ok({ jira_token: NOJ, slack_token: { set: !!owner, user: owner ? { id: owner, name: 'chris' } : null, checked_at: owner ? '2026-11-11 12:00:00' : null } });
    if (String(url) === '/api/secrets/slack_token' && init.method === 'PUT') { owner = 'U1'; return ok({ ok: true, user: { id: 'U1', name: 'chris' } }); }
    if (init.method === 'PATCH') return ok({ ...S, slack_owner_id: owner, ...JSON.parse(init.body) });
    return ok({ ...S, slack_owner_id: owner });
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  await open('Slack');
  expect(await screen.findByText('Not set')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Slack user token'), { target: { value: 'xoxp-abc' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save token for Slack' }));
  expect(await screen.findByText(/signed in as @chris/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Token source polls every/), { target: { value: '5' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/settings' && i.method === 'PATCH')).toBe(true));
  const body = JSON.parse(calls.find(([u, i]) => u === '/api/settings' && i.method === 'PATCH')[1].body);
  expect(body.slack_poll_min).toBe('5');
  expect('slack_owner_id' in body).toBe(false);
});

test('Slack section says Checking… until the token state arrives', async () => {
  vi.stubGlobal('fetch', vi.fn((url) => (String(url) === '/api/secrets' ? new Promise(() => {}) : ok(S))));
  render(<ToastProvider><Settings /></ToastProvider>);
  await open('Slack');
  expect(await screen.findByText('Checking…')).toBeTruthy();
  expect(screen.queryByText('Not set')).toBeNull();
});

test('Jira section: saves the token, shows the signed-in line, clears it, syncs, saves email and poll', async () => {
  const calls = [];
  let jira = NOJ;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    const u = String(url);
    if (u === '/api/secrets') return ok({ slack_token: { set: false, user: null, checked_at: null }, jira_token: jira });
    if (u === '/api/secrets/jira_token' && init.method === 'PUT') { jira = { set: true, user: { accountId: 'a1', displayName: 'Chris R' }, checked_at: '2026-11-11 12:00:00' }; return ok({ ok: true, user: jira.user }); }
    if (u === '/api/secrets/jira_token' && init.method === 'DELETE') { jira = NOJ; return ok({ ok: true }); }
    if (u === '/api/jira/sync') return ok({ configured: true, last_error: null, last_result: { created: 2, updated: 1, moved: 0, closed: 3 } });
    if (init.method === 'PATCH') return ok({ ...S, ...JSON.parse(init.body) });
    return ok(S);
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  await open('Jira');
  expect((await screen.findByLabelText('Email')).value).toBe('chris@example.com');
  fireEvent.change(screen.getByLabelText('Jira API token'), { target: { value: 'tok-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect Jira with this token' }));
  expect(await screen.findByText(/signed in as Chris R/)).toBeTruthy();
  expect(screen.getByLabelText('Jira API token').value).toBe('');
  expect(calls.some(([u, i]) => u === '/api/secrets/jira_token' && i.method === 'PUT' && JSON.parse(i.body).token === 'tok-1')).toBe(true);
  const iPut = calls.findIndex(([u, i]) => u === '/api/secrets/jira_token' && i.method === 'PUT');
  const iPatch = calls.findIndex(([u, i]) => u === '/api/settings' && i.method === 'PATCH');
  expect(iPatch).toBeGreaterThan(-1);
  expect(iPatch).toBeLessThan(iPut);
  expect(JSON.parse(calls[iPatch][1].body)).toEqual({ jira_base_url: 'https://accelins.atlassian.net', jira_email: 'chris@example.com' });
  fireEvent.click(screen.getByText('Sync now'));
  expect(await screen.findByText('Jira: 2 new, 1 updated, 0 moved, 3 closed')).toBeTruthy();
  expect(calls.some(([u, i]) => u === '/api/jira/sync' && i.method === 'POST')).toBe(true);
  await waitFor(() => expect(screen.getByText('Save options').disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'x@y.z' } });
  fireEvent.change(screen.getByLabelText(/Poll every \(minutes, 1–60\)/), { target: { value: '9' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/settings' && i.method === 'PATCH' && JSON.parse(i.body).jira_email === 'x@y.z' && JSON.parse(i.body).jira_poll_min === '9')).toBe(true));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' }).disabled).toBe(false));
  fireEvent.click(screen.getByText('Disconnect'));
  expect(calls.some(([, i]) => i.method === 'DELETE')).toBe(false); // asks first
  fireEvent.click(screen.getByText('Yes, disconnect'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/secrets/jira_token' && i.method === 'DELETE')).toBe(true));
  expect(calls.some(([u, i]) => u === '/api/settings' && i.method === 'PATCH' && i.body === '{"use_jira":"0"}')).toBe(true);
});

test('Sync now toasts the error when the sync failed', async () => {
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    const u = String(url);
    if (u === '/api/secrets') return ok({ slack_token: NOJ, jira_token: NOJ });
    if (u === '/api/jira/sync') return ok({ configured: true, last_error: 'Jira 401', last_result: null });
    return ok(S);
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  await open('Jira');
  fireEvent.click(await screen.findByText('Sync now'));
  expect(await screen.findByText('Jira: Jira 401')).toBeTruthy();
});

test('Sync now says so when Jira is not set up', async () => {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url);
    if (u === '/api/secrets') return ok({ slack_token: NOJ, jira_token: NOJ });
    if (u === '/api/jira/sync') return ok({ configured: false, last_error: null, last_result: null });
    return ok(S);
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  await open('Jira');
  fireEvent.click(await screen.findByText('Sync now'));
  expect(await screen.findByText('Jira: not set up yet (save the site and email, then a token)')).toBeTruthy();
});

test('a failed secrets fetch shows the error on the token lines', async () => {
  vi.stubGlobal('fetch', vi.fn((url) => (String(url) === '/api/secrets' ? Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: 'keychain down' }) }) : ok(S))));
  render(<ToastProvider><Settings /></ToastProvider>);
  for (const name of ['Slack', 'Jira']) { await open(name); expect(await screen.findByText('keychain down')).toBeTruthy(); }
});

test('Slack source: choosing Claude saves slack_source and the Claude check interval', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.method || 'GET', init.body]);
    if (String(url) === '/api/secrets') return ok({ slack_token: NOJ, jira_token: NOJ });
    if (String(url) === '/api/health' || String(url).startsWith('/api/share') || String(url).startsWith('/api/jira')) return ok({});
    return ok(init.method === 'PATCH' ? JSON.parse(init.body) : S);
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  await open('Slack');
  fireEvent.change(await screen.findByLabelText('Where Slack comes from'), { target: { value: 'claude' } });
  fireEvent.change(screen.getByLabelText(/Claude checks every/), { target: { value: '120' } });
  expect(screen.getByText(/between 06:00 and 20:00/)).toBeTruthy();
  expect(screen.queryByLabelText('Slack user token')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(calls.some(([u, m]) => u === '/api/settings' && m === 'PATCH')).toBe(true));
  const body = JSON.parse(calls.find(([u, m]) => u === '/api/settings' && m === 'PATCH')[2]);
  expect([body.slack_source, body.slack_claude_poll_min]).toEqual(['claude', '120']);
});

test('the PR refresh interval is a setting and saves with the rest', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (init.method === 'PATCH') return ok({ ...S, links_pr_poll_min: '10', ...JSON.parse(init.body) });
    return ok({ ...S, links_pr_poll_min: '10' });
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  const field = await screen.findByLabelText('Refresh PR state every (minutes, 0 = off)');
  expect(field.value).toBe('10');
  fireEvent.change(field, { target: { value: '0' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([, i]) => i.method === 'PATCH' && JSON.parse(i.body).links_pr_poll_min === '0')).toBe(true));
});

function stubSettingsPage() {
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    if (String(url) === '/api/secrets') return ok({ slack_token: NOJ, jira_token: NOJ });
    if (String(url) === '/api/health' || String(url).startsWith('/api/share') || String(url).startsWith('/api/jira')) return ok({});
    return ok(init.method === 'PATCH' ? JSON.parse(init.body) : S);
  }));
}

test('Slack source: there is no Off choice, only Automatic, Claude and token', async () => {
  stubSettingsPage();
  render(<ToastProvider><Settings /></ToastProvider>);
  await open('Slack');
  const select = await screen.findByLabelText('Where Slack comes from');
  expect([...select.querySelectorAll('option')].map((o) => o.value)).toEqual(['auto', 'claude', 'token']);
  expect(screen.queryByRole('option', { name: 'Off' })).toBeNull();
});

test('the publish switch is about branches and pull requests, and says messages always ask first', async () => {
  stubSettingsPage();
  render(<ToastProvider><Settings /></ToastProvider>);
  const box = await screen.findByLabelText('Let agents push branches and open pull requests when a ticket calls for it');
  expect(box.checked).toBe(true);
  expect(screen.getByText(/Messages \(Slack, email, Teams\) always follow the ask-first rule/)).toBeTruthy();
  expect(screen.queryByText(/post to Slack/i)).toBeNull();
});

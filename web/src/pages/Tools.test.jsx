import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import Settings from './Settings.jsx';
import Home from './Home.jsx';
import JiraLane from './board/JiraLane.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const wrap = (el) => render(<ToastProvider>{el}</ToastProvider>);
afterEach(() => vi.unstubAllGlobals());

const ROWS = [
  { id: 'slack', on: true, state: 'connected', via: 'claude', has_login: false, account: 'chris', detail: '', checked_at: null },
  { id: 'teams', on: false, state: 'off', via: 'claude', has_login: false, account: '', detail: '', checked_at: null },
  { id: 'gmail', on: false, state: 'off', via: 'code', has_login: false, account: '', detail: '', checked_at: null },
  { id: 'jira', on: true, state: 'needs_setup', via: 'code', has_login: false, account: '', detail: 'Add your email', checked_at: null },
  { id: 'monday', on: false, state: 'off', via: 'code', has_login: true, account: '', detail: '', checked_at: null },
];
// A server that remembers: PATCH changes the settings, and `routes` answers the rest.
function server(routes = {}, rows = ROWS, settings = {}) {
  const calls = [], state = { default_model: 'sonnet', use_slack: '1', use_jira: '1', use_gmail: '0', use_teams: '0', use_monday: '0', gmail_source: 'code', comms_days: '7', ...settings };
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    const key = `${init.method || 'GET'} ${url}`, body = init.body && JSON.parse(init.body); calls.push([key, body]);
    if (key in routes) { const r = routes[key]; return r.error ? Promise.resolve({ ok: false, status: 400, json: () => Promise.resolve(r) }) : ok(typeof r === 'function' ? r(body) : r); }
    if (key === 'GET /api/integrations') return ok(rows.map((r) => { const on = state[`use_${r.id}`] === '1'; return { ...r, on, state: on ? (r.on ? r.state : 'connected') : 'off' }; }));
    if (key === 'GET /api/secrets') return ok({});
    if (key === 'PATCH /api/settings') return ok({ ...Object.assign(state, body) });
    return ok(url === '/api/settings' ? { ...state } : {});
  }));
  return calls;
}
const group = (name) => within(screen.getByRole('list', { name }));
const btn = (name) => screen.findByRole('button', { name });

test('Integrations: connected tools come first, each says how it stands, and one opens at a time', async () => {
  server();
  wrap(<Settings />);
  await btn('Finish setup Jira');
  expect(group('Connected').getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Manage Slack']);
  expect(group('Available').getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Connect Gmail', 'Connect Microsoft Teams', 'Finish setup Jira', 'Turn on monday.com']);
  expect(screen.getByText('Connected as chris through Claude')).toBeTruthy();
  expect(screen.getByText('Not finished: Add your email')).toBeTruthy();
  fireEvent.click(await btn('Connect Gmail'));
  expect(screen.getByRole('region', { name: 'Gmail' })).toBeTruthy();
  fireEvent.click(await btn('Finish setup Jira'));
  expect(screen.queryByRole('region', { name: 'Gmail' })).toBeNull();
  expect(screen.getByLabelText('Jira API token')).toBeTruthy();
  fireEvent.click(await btn('Close Jira'));
  expect(screen.queryByLabelText('Jira API token')).toBeNull();
});

test('Gmail connects with an app password, which switches it on and checks once; no Save needed', async () => {
  const calls = server({ 'PUT /api/secrets/gmail_password': { ok: true }, 'POST /api/comms/gmail/refresh': { items: [1, 2], last_error: '' } });
  wrap(<Settings />);
  fireEvent.click(await btn('Connect Gmail'));
  expect(screen.getByText('app password', { selector: 'a' }).getAttribute('href')).toBe('https://myaccount.google.com/apppasswords');
  fireEvent.change(screen.getByLabelText('Gmail address'), { target: { value: 'chris@example.com' } });
  fireEvent.change(screen.getByLabelText('App password'), { target: { value: 'abcd abcd abcd abcd' } });
  fireEvent.click(await btn('Connect Gmail with this password'));
  await screen.findByText('Gmail connected: 2 to address');
  const sent = calls.filter(([k]) => !k.startsWith('GET'));
  expect(sent).toEqual([['PUT /api/secrets/gmail_password', { email: 'chris@example.com', password: 'abcd abcd abcd abcd' }], ['PATCH /api/settings', { use_gmail: '1', gmail_source: 'code' }], ['POST /api/comms/gmail/refresh', undefined]]);
  expect(await btn('Close Gmail')).toBeTruthy();
  expect(screen.getByLabelText('App password').value).toBe('');
});

test('a refused app password shows why and switches nothing on', async () => {
  const calls = server({ 'PUT /api/secrets/gmail_password': { error: 'Gmail refused the sign-in' } });
  wrap(<Settings />);
  fireEvent.click(await btn('Connect Gmail'));
  fireEvent.change(screen.getByLabelText('Gmail address'), { target: { value: 'chris@example.com' } });
  fireEvent.change(screen.getByLabelText('App password'), { target: { value: 'x' } });
  fireEvent.click(await btn('Connect Gmail with this password'));
  await screen.findByText('Gmail refused the sign-in');
  expect(calls.some(([k]) => k.startsWith('PATCH'))).toBe(false);
});

test('Claude stays a choice for Gmail, and the only one for Teams; nothing is asked until the button is pressed', async () => {
  const calls = server({ 'POST /api/comms/gmail/refresh': { items: [], last_error: '' }, 'POST /api/comms/teams/refresh': { items: [], last_error: 'Teams is not connected to Claude' } });
  wrap(<Settings />);
  fireEvent.click(await btn('Connect Gmail'));
  fireEvent.change(screen.getByLabelText('Who checks Gmail'), { target: { value: 'claude' } });
  expect(screen.queryByLabelText('App password')).toBeNull();
  expect(screen.getByText(/about 30 cents of tokens/)).toBeTruthy();
  expect(calls.every(([k]) => k.startsWith('GET'))).toBe(true);
  fireEvent.click(await btn('Connect Gmail through Claude'));
  await screen.findByText('Gmail: 0 to address');
  expect(calls.find(([k]) => k === 'PATCH /api/settings')[1]).toEqual({ use_gmail: '1', gmail_source: 'claude' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Connect Microsoft Teams' }).disabled).toBe(false));
  fireEvent.click(await btn('Connect Microsoft Teams'));
  fireEvent.click(await btn('Connect Teams through Claude'));
  await screen.findByText('Teams: Teams is not connected to Claude');
});

test('Save options sends only that tool\'s settings; Turn off keeps the login', async () => {
  const calls = server({}, [{ id: 'gmail', on: true, state: 'connected', via: 'code', has_login: true, account: 'chris@example.com', detail: '', checked_at: null }], { use_gmail: '1', gmail_poll_min: '5' });
  wrap(<Settings />);
  fireEvent.click(await btn('Manage Gmail'));
  fireEvent.change(screen.getByLabelText('Check every (minutes, 1–60)'), { target: { value: '10' } });
  fireEvent.click(screen.getByText('Save options'));
  await screen.findByText('Gmail options saved');
  expect(calls.find(([k]) => k === 'PATCH /api/settings')[1]).toEqual({ gmail_source: 'code', gmail_poll_min: '10', comms_days: '7' });
  await waitFor(() => expect(screen.getByText('Turn off').disabled).toBe(false));
  fireEvent.click(screen.getByText('Turn off'));
  expect(await btn('Turn on Gmail')).toBeTruthy();
  expect(calls.some(([k]) => k.startsWith('DELETE'))).toBe(false);
});

test('monday.com: connecting lists the boards; Save and sync saves the picked ones first', async () => {
  let set = false;
  const calls = server({ 'GET /api/secrets': () => ({ monday_token: { set, user: { id: '7', name: 'Chris' }, checked_at: '2026-12-20 12:00:00' } }), 'PUT /api/secrets/monday_token': () => { set = true; return { ok: true }; },
    'GET /api/monday/boards': { boards: [{ id: '1', name: 'Roadmap', workspace: 'Main' }, { id: '2', name: 'Bugs', workspace: '' }] }, 'POST /api/monday/sync': { configured: true, last_error: '', last_result: { created: 2, updated: 0, moved: 0 } } },
  ROWS.map((r) => ({ ...r, has_login: false })));
  wrap(<Settings />);
  fireEvent.click(await btn('Connect monday.com'));
  fireEvent.change(screen.getByLabelText('monday.com API token'), { target: { value: 'secret-token' } });
  fireEvent.click(await btn('Connect monday.com with this token'));
  fireEvent.click(await screen.findByLabelText(/Bugs/));
  await waitFor(() => expect(screen.getByLabelText('Save and sync monday.com').disabled).toBe(false));
  fireEvent.click(screen.getByLabelText('Save and sync monday.com'));
  await screen.findByText('monday.com: 2 new, 0 updated, 0 moved');
  const patches = calls.filter(([k]) => k === 'PATCH /api/settings').map(([, b]) => b);
  expect(patches).toEqual([{ use_monday: '1' }, { use_monday: '1', monday_boards: '[{"id":"2","name":"Bugs"}]' }]);
});

test('Home: Gmail read by code does not say Claude, and without a password it points to Settings', async () => {
  const gmail = { tool: 'gmail', label: 'Gmail', source: 'code', configured: true, items: [], fetched_at: null, last_error: '' };
  const home = { runs: [], tasks: [], moved: [], counts: {}, slack: { items: [] }, tools: { slack: false }, comms: [gmail] };
  vi.stubGlobal('fetch', vi.fn(() => ok(home)));
  const { unmount } = wrap(<Home />);
  expect(await screen.findByText('Not checked yet. Press Refresh.')).toBeTruthy();
  expect(screen.queryByText('via Claude')).toBeNull();
  unmount();
  home.comms = [{ ...gmail, configured: false }];
  wrap(<Home />);
  expect((await screen.findByText('Finish it in Settings')).getAttribute('href')).toBe('#settings');
});

test('Home shows only the tools that are on, and Done and Refresh go to the right one', async () => {
  const calls = [];
  const home = { runs: [], tasks: [], moved: [], counts: { monday_inbox: 4 }, slack: { configured: false, items: [], source: 'off' }, tools: { slack: false, jira: false, monday: true },
    comms: [{ tool: 'gmail', label: 'Gmail', items: [{ item_id: 'aa11', author_name: 'Sam', place: 'Quote', text: 'ok?', permalink: 'https://mail.google.com/x', posted_at: '2026-12-20 09:00:00' }], fetched_at: null, last_error: '' }] };
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push(`${init.method || 'GET'} ${url}`); return ok(home); }));
  wrap(<Home />);
  const box = within(await screen.findByRole('region', { name: 'Gmail' }));
  expect(screen.queryByText(/^Slack/)).toBeNull();
  expect(screen.queryByText('New from Jira')).toBeNull();
  expect(screen.getByText('New from monday.com').previousSibling.textContent).toBe('4');
  expect(box.getByText('Open in Gmail').getAttribute('href')).toBe('https://mail.google.com/x');
  fireEvent.click(box.getByText('Done'));
  fireEvent.click(box.getByLabelText('Refresh Gmail'));
  await waitFor(() => expect(calls).toEqual(expect.arrayContaining(['POST /api/comms/gmail/aa11/dismiss', 'POST /api/comms/gmail/refresh'])));
});

test('the monday.com lane names its tool and links the item', () => {
  render(<JiraLane name="monday.com" tickets={[{ id: 1, title: 'Fix it', area: 'work', priority: 2, status: 'backlog', source: 'monday', jira_inbox: true, monday_url: 'https://acme.monday.com/boards/1/pulses/5', monday_status: 'Stuck', monday_board: 'Roadmap', monday_assignee: 'unassigned' }]} onOpen={() => {}} onAccept={() => {}} onReject={() => {}} />);
  expect(screen.getByText('From monday.com · 1')).toBeTruthy();
  expect(screen.getByTitle('Open in monday.com').getAttribute('href')).toBe('https://acme.monday.com/boards/1/pulses/5');
  expect(screen.getByText('Stuck')).toBeTruthy();
  expect(screen.getByText('unassigned in monday.com')).toBeTruthy();
});

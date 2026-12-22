import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import Settings from './Settings.jsx';
import Home from './Home.jsx';
import JiraLane from './board/JiraLane.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const wrap = (el) => render(<ToastProvider>{el}</ToastProvider>);
afterEach(() => vi.unstubAllGlobals());

test('Settings: Slack and Jira start ticked, the others do not; ticking shows a section, unticking hides it, Save sends the choice', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return ok(init.method === 'PATCH' ? { ...JSON.parse(init.body) } : { default_model: 'sonnet', gmail_last: 'x' }); }));
  wrap(<Settings />);
  const tools = within(await screen.findByRole('region', { name: 'Tools' }));
  expect(['Slack', 'Microsoft Teams', 'Gmail', 'Jira', 'monday.com'].map((n) => tools.getByLabelText(n).checked)).toEqual([true, false, false, true, false]);
  expect(screen.getByLabelText('Jira API token')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'monday.com' })).toBeNull();
  for (const n of ['Slack', 'Gmail', 'Jira', 'monday.com']) fireEvent.click(tools.getByLabelText(n));
  expect(screen.queryByLabelText('Jira API token')).toBeNull();
  expect(screen.queryByLabelText('Slack user token')).toBeNull();
  expect(screen.getByRole('region', { name: 'monday.com' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Gmail' })).toBeTruthy();
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([, i]) => i.method === 'PATCH')).toBe(true));
  const sent = JSON.parse(calls.find(([, i]) => i.method === 'PATCH')[1].body);
  expect([sent.use_slack, sent.use_gmail, sent.use_jira, sent.use_monday, 'gmail_last' in sent]).toEqual(['0', '1', '0', '1', false]);
});

test('Settings, monday.com: saving a token lists the boards; Sync now saves the picked ones first', async () => {
  const calls = []; let set = false;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    const u = String(url); calls.push([`${init.method || 'GET'} ${u}`, init.body && JSON.parse(init.body)]);
    if (u === '/api/secrets') return ok({ monday_token: { set, user: { id: '7', name: 'Chris' }, checked_at: '2026-12-20 12:00:00' } });
    if (u === '/api/secrets/monday_token') { set = true; return ok({ ok: true }); }
    if (u === '/api/monday/boards') return ok({ boards: [{ id: '1', name: 'Roadmap', workspace: 'Main' }, { id: '2', name: 'Bugs', workspace: '' }] });
    if (u === '/api/monday/sync') return ok({ configured: true, last_error: '', last_result: { created: 2, updated: 0, moved: 0 } });
    return ok({ default_model: 'sonnet', use_monday: '1', monday_boards: '[]' });
  }));
  wrap(<Settings />);
  fireEvent.change(await screen.findByLabelText('monday.com API token'), { target: { value: 'secret-token' } });
  fireEvent.click(screen.getByLabelText('Save monday.com token'));
  fireEvent.click(await screen.findByLabelText(/Bugs/));
  await waitFor(() => expect(screen.getByLabelText('Sync monday.com now').disabled).toBe(false));
  fireEvent.click(screen.getByLabelText('Sync monday.com now'));
  await screen.findByText('monday.com: 2 new, 0 updated, 0 moved');
  const names = calls.map((c) => c[0]);
  expect(names.indexOf('PATCH /api/settings')).toBeLessThan(names.indexOf('POST /api/monday/sync'));
  expect(calls.find((c) => c[0] === 'PATCH /api/settings')[1]).toEqual({ use_monday: '1', monday_boards: '[{"id":"2","name":"Bugs"}]' });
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

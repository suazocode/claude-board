import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Home from './Home.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
export const HOME = {
  runs: [{ run_id: 5, ticket_id: 1, title: 'Incremental load', agent_name: 'Engineer', agent_emoji: '🛠', started_at: '2026-11-11 10:00:00', elapsed_s: 250 }],
  tasks: [
    { id: 1, title: 'Incremental load', status: 'in_progress', priority: 2, due_date: '', due_state: 'none', agent_name: 'Engineer', agent_emoji: '🛠', update_text: 'PR open.', next_steps: 'pre-release dbt ls', update_source: 'claude', update_at: '2026-11-11 10:00:00', recap_structured: true, jira_key: 'AC-88760', running_run_id: 5, last_run_at: '2026-11-11 09:00:00', last_run_cost: 0.41 },
    { id: 2, title: 'Buildings count', status: 'backlog', priority: 1, due_date: '2026-11-09', due_state: 'overdue', agent_name: '', agent_emoji: '', update_text: 'last paragraph', next_steps: '', update_source: 'claude', update_at: '2026-11-10 10:00:00', recap_structured: false, jira_key: 'AC-89751', running_run_id: null, last_run_at: null, last_run_cost: null },
  ],
  slack: { configured: true, user: { id: 'U1', name: 'chris' }, fetched_at: '2026-11-11 11:58:00', last_error: '', items: [
    { channel: 'C2', ts: '1700000200.000000', thread_ts: '1700000200.000000', kind: 'mention', author_id: 'U2', author_name: 'natalie', channel_name: 'data-platform', text: '<@U1> can you confirm the wording?', permalink: 'https://acme.slack.com/archives/C2/p1', posted_at: '2026-11-11 11:20:00', fetched_at: '2026-11-11 11:58:00', replied_at: null, dismissed_at: null },
    { channel: 'C1', ts: '1700000100.000000', thread_ts: '1700000100.000000', kind: 'mention', author_id: 'U3', author_name: 'ben', channel_name: 'exposure-squad', text: '<@U1> ready for a second look?', permalink: 'https://acme.slack.com/archives/C1/p2', posted_at: '2026-11-11 09:00:00', fetched_at: '2026-11-11 11:58:00', replied_at: null, dismissed_at: null },
  ] },
  counts: { backlog: 14, in_progress: 5, in_review: 3, done_7d: 7, jira_inbox: 6 },
  moved: [{ ticket_id: 9, title: 'Pipeline guards', kind: 'status', detail: 'in_progress -> done', created_at: '2026-11-11 08:00:00' }],
};

// Only Date is faked (ages and the overdue count depend on it); timers stay real so waitFor and the refetch work.
const NOW = Date.parse('2026-11-11T12:00:00Z');
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); window.location.hash = ''; });
function stub(home = HOME, calls = []) {
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); if (String(url) === '/api/home') return ok(home); return ok({ ok: true }); }));
  return calls;
}

test('renders the strip, counts and moved sections', async () => {
  stub();
  render(<ToastProvider><Home /></ToastProvider>);
  expect(await screen.findByText('Done this week')).toBeTruthy();
  expect(screen.getByText('4m')).toBeTruthy();                       // runs strip elapsed
  expect(screen.getByText('14')).toBeTruthy();                       // backlog count
  expect(screen.getByText('New from Jira').closest('a').getAttribute('href')).toBe('#board');
  expect(screen.getByText('6')).toBeTruthy();                        // jira inbox count
  expect(screen.getByText('Buildings count')).toBeTruthy();
  expect(screen.getByText(/Overdue 2d/)).toBeTruthy();
  expect(screen.getByText('recap not structured')).toBeTruthy();
  expect(screen.getByText('<@U1> can you confirm the wording?')).toBeTruthy();
  expect(screen.getByText(/#exposure-squad/)).toBeTruthy();
  expect(screen.getByText(/#data-platform/)).toBeTruthy();
  expect(screen.queryByText(/\bDM\b/)).toBeNull();
  expect(screen.getByText(/Pipeline guards/)).toBeTruthy();
});

test('empty states', async () => {
  stub({ ...HOME, runs: [], tasks: [], slack: { configured: false, user: null, items: [], fetched_at: null, last_error: '' }, moved: [] });
  render(<ToastProvider><Home /></ToastProvider>);
  expect(await screen.findByText('No runs in progress')).toBeTruthy();
  expect(screen.getByText('Nothing due or active')).toBeTruthy();
  expect(screen.getByText(/Connect Slack in Settings/)).toBeTruthy();
  expect(screen.getByText('Nothing moved in the last 24 hours')).toBeTruthy();
});

test('Done on a Slack item posts dismiss and refetches', async () => {
  const calls = stub();
  render(<ToastProvider><Home /></ToastProvider>);
  fireEvent.click((await screen.findAllByText('Done'))[0]);
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/slack/C2/1700000200.000000/dismiss' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(calls.filter(([u]) => u === '/api/home').length).toBe(2));
});

test('a count tile links to the board and a task opens its drawer', async () => {
  stub();
  render(<ToastProvider><Home /></ToastProvider>);
  await screen.findByText('Buildings count');
  expect(screen.getByText('Backlog').closest('a').getAttribute('href')).toBe('#board');
  fireEvent.click(screen.getAllByText('Open')[1]);
  expect(window.location.hash).toBe('#board/2');
});

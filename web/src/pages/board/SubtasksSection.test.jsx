// web/src/pages/board/SubtasksSection.test.jsx
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import SubtasksSection from './SubtasksSection.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const S = (over) => ({ id: 11, title: 'Write the loader', status: 'in_progress', agent_id: 2, agent_name: 'QA', agent_emoji: '', running_run_id: null, queued: false, cost_usd: 0, update_text: '', jira_key: '', jira_error: '', jira_proposal_id: null, ...over });
const T = (over = {}) => ({ id: 7, jira_key: 'AC-10', subtask_cost: 0.42, own_cost: 0.1, jira_write: { ok: true, reason: '' },
  subtasks: [S({ running_run_id: 31, cost_usd: 0.3, update_text: 'Loaded 3 files.', jira_key: 'AC-901' }), S({ id: 12, title: 'Add the mart model', status: 'backlog', agent_name: 'Engineer', queued: true, cost_usd: 0.12, jira_error: 'jira http 400: bad summary', jira_proposal_id: 4 }), S({ id: 13, title: 'Write the docs', status: 'done' })], ...over });
const AGENTS = [{ id: 2, name: 'QA', emoji: '' }, { id: 3, name: 'Engineer', emoji: '' }];

function stub(reply = {}) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return ok(reply); }));
  return calls;
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const section = (t = T(), onChanged = () => {}) => render(<ToastProvider><SubtasksSection ticket={t} agents={AGENTS} onChanged={onChanged} /></ToastProvider>);

test('each row shows its status, agent, a Running or Queued pill, cost so far, the latest update and a Jira link; the header sums the costs', () => {
  stub();
  section();
  expect(screen.getByRole('region', { name: 'Subtasks' })).toBeTruthy();
  expect(screen.getByText('1 of 3 done')).toBeTruthy();
  expect(screen.getByText('Subtask runs $0.42 · this ticket $0.10')).toBeTruthy();
  expect(screen.getByText('Running')).toBeTruthy();
  expect(screen.getByText('Queued')).toBeTruthy();
  expect(screen.getByText('$0.30')).toBeTruthy();
  expect(screen.getByText('Loaded 3 files.')).toBeTruthy();
  expect(screen.getByText(/AC-901/).closest('a').getAttribute('href')).toBe('https://accelins.atlassian.net/browse/AC-901');
  expect(screen.getByText('Done')).toBeTruthy();
});

test('clicking a row opens that subtask', () => {
  stub();
  section();
  fireEvent.click(screen.getByText('Write the loader'));
  expect(window.location.hash).toBe('#board/11');
});

test('Run all posts and says what it did; it is off when nothing can start. Stop all posts and is off when nothing is live', async () => {
  const calls = stub({ started: [14], queued: [15, 16], failed: [] });
  const runnable = T({ subtasks: [S({ id: 14, status: 'backlog' })] });
  section(runnable);
  expect(screen.getByRole('button', { name: 'Stop all' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Run all' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/run-all' && i.method === 'POST')).toBe(true));
  expect(await screen.findByText('Started 1, 2 waiting for a free slot')).toBeTruthy();
});

test('Run all is off when nothing is runnable, Stop all is on while something is live and posts', async () => {
  const calls = stub({ stopped: 1, dequeued: 1 });
  section();
  expect(screen.getByRole('button', { name: 'Run all' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Stop all' }));
  await waitFor(() => expect(calls.some(([u]) => u === '/api/tickets/7/stop-all')).toBe(true));
  expect(await screen.findByText('Stopped 1, 1 taken off the queue')).toBeTruthy();
});

test('a subtask that could not be made in Jira shows the error and one Retry Jira for its proposal', async () => {
  const calls = stub({});
  const onChanged = vi.fn();
  section(T(), onChanged);
  expect(screen.getByText(/#12: jira http 400: bad summary/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry Jira' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/subtask-proposals/4/retry-jira' && i.method === 'POST' && JSON.parse(i.body).parent_key === 'AC-10')).toBe(true));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
});

test('Add subtask posts the form to the hand-add route; the Jira tick is only offered when the ticket has a key', async () => {
  const calls = stub({ ticket: { id: 20 }, proposal_id: 9, jira_key: 'AC-905', jira_error: '' });
  const { unmount } = section();
  fireEvent.click(screen.getByRole('button', { name: 'Add subtask' }));
  fireEvent.change(screen.getByLabelText('New subtask title'), { target: { value: 'By hand' } });
  fireEvent.change(screen.getByLabelText('New subtask body'), { target: { value: 'Details' } });
  fireEvent.change(screen.getByLabelText('New subtask agent'), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(calls.length).toBe(1));
  expect(calls[0][0]).toBe('/api/tickets/7/subtasks');
  expect(JSON.parse(calls[0][1].body)).toEqual({ title: 'By hand', body: 'Details', agent_id: 3, jira: true, parent_key: 'AC-10' });
  unmount();
  section(T({ jira_key: '' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add subtask' }));
  expect(screen.queryByLabelText(/Also create in Jira/)).toBeNull();
});

test('it reloads every few seconds while a subtask is running or queued, and not otherwise', () => {
  stub();
  vi.useFakeTimers();
  const onChanged = vi.fn();
  const { unmount } = section(T(), onChanged);
  act(() => { vi.advanceTimersByTime(4100); });
  expect(onChanged).toHaveBeenCalled();
  unmount();
  const quiet = vi.fn();
  section(T({ subtasks: [S({ status: 'done' })] }), quiet);
  act(() => { vi.advanceTimersByTime(9000); });
  expect(quiet).not.toHaveBeenCalled();
});

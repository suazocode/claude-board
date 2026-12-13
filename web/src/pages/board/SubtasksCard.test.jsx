// web/src/pages/board/SubtasksCard.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SubtasksCard from './SubtasksCard.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const P = { id: 4, ticket_id: 7, status: 'pending', agent_name: 'Task Orchestrator', created_at: '2026-12-01 10:00:00', parent_jira_key: 'AC-10', jira: { ok: true, reason: '' },
  items: [
    { title: 'Write the loader', body: 'Load the file.', agent_id: 2, reason: 'It does not depend on the mart.', jira: true },
    { title: 'Add the mart model', body: 'Build it.', agent_id: null, reason: 'Can run alongside.', jira: true },
  ] };
const AGENTS = [{ id: 2, name: 'QA', emoji: '' }, { id: 3, name: 'Engineer', emoji: '' }];

function stub(reply = { items: [] }) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return ok(reply); }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());
const card = (props = {}, onChanged = () => {}) => render(<ToastProvider><SubtasksCard proposal={{ ...P, ...props }} agents={AGENTS} onChanged={onChanged} /></ToastProvider>);
const body = (calls, n = 0) => JSON.parse(calls[n][1].body);

test('shows who proposes, each item with its title, agent, reason and Jira tick', () => {
  stub();
  card();
  expect(screen.getByText('Task Orchestrator proposes splitting this ticket into 2 subtasks')).toBeTruthy();
  expect(screen.getByLabelText('Title of item 1').value).toBe('Write the loader');
  expect(screen.getByLabelText('Agent for item 1').value).toBe('2');
  expect(screen.getByLabelText('Agent for item 2').value).toBe('');
  expect(screen.getByText('It does not depend on the mart.')).toBeTruthy();
  expect(screen.getByLabelText('Also create item 1 in Jira').checked).toBe(true);
  expect(screen.getByRole('button', { name: /Create selected \(2\)/ }).disabled).toBe(false);
});

test('the Jira tick is hidden without a parent Jira key, and disabled with the reason when Jira cannot be written', () => {
  stub();
  const { unmount } = card({ parent_jira_key: '' });
  expect(screen.queryByLabelText(/in Jira/)).toBeNull();
  unmount();
  card({ jira: { ok: false, reason: 'Add a Jira API token in Settings.' } });
  const tick = screen.getByLabelText('Also create item 1 in Jira');
  expect([tick.disabled, tick.checked]).toEqual([true, false]);
  expect(screen.getAllByText('Add a Jira API token in Settings.').length).toBeGreaterThan(0);
});

test('Create sends only the ticked items, with the edited title, agent and Jira tick, then reloads', async () => {
  const calls = stub({ items: [{ title: 'Load the file (v2)', ticket_id: 11, jira: false, jira_key: '', jira_error: '' }] });
  const onChanged = vi.fn();
  card({}, onChanged);
  fireEvent.change(screen.getByLabelText('Title of item 1'), { target: { value: 'Load the file (v2)' } });
  fireEvent.change(screen.getByLabelText('Agent for item 1'), { target: { value: '3' } });
  fireEvent.click(screen.getByLabelText('Also create item 1 in Jira'));
  fireEvent.click(screen.getByLabelText('Include item 2'));
  fireEvent.click(screen.getByRole('button', { name: /Create selected \(1\)/ }));
  await waitFor(() => expect(calls.length).toBe(1));
  expect(calls[0][0]).toBe('/api/subtask-proposals/4/create');
  expect(body(calls)).toEqual({ items: [{ index: 0, title: 'Load the file (v2)', agent_id: 3, jira: false }], parent_key: 'AC-10' });
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
});

test('an item added by hand goes without an index and with its body; a Jira failure in the answer is said plainly', async () => {
  const calls = stub({ items: [{ ticket_id: 11, jira: true, jira_key: '', jira_error: 'jira http 400: x' }, { ticket_id: 12, jira: true, jira_key: 'AC-5', jira_error: '' }] });
  card();
  fireEvent.click(screen.getByRole('button', { name: 'Add an item' }));
  fireEvent.change(screen.getByLabelText('Title of item 3'), { target: { value: 'Extra by hand' } });
  fireEvent.change(screen.getByLabelText('Body of item 3'), { target: { value: 'Hand body' } });
  fireEvent.click(screen.getByLabelText('Include item 1'));
  fireEvent.click(screen.getByLabelText('Include item 2'));
  fireEvent.click(screen.getByRole('button', { name: /Create selected \(1\)/ }));
  await waitFor(() => expect(calls.length).toBe(1));
  expect(body(calls)).toEqual({ items: [{ body: 'Hand body', title: 'Extra by hand', agent_id: null, jira: true }], parent_key: 'AC-10' });
  expect(await screen.findByText(/1 could not be created in Jira/)).toBeTruthy();
});

test('Create is off when nothing is ticked; Dismiss posts and reloads, and a refusal is shown and still reloads', async () => {
  const calls = stub();
  const onChanged = vi.fn();
  card({}, onChanged);
  fireEvent.click(screen.getByLabelText('Include item 1'));
  fireEvent.click(screen.getByLabelText('Include item 2'));
  expect(screen.getByRole('button', { name: /Create selected \(0\)/ }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/subtask-proposals/4/dismiss' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 409, statusText: 'Conflict', json: () => Promise.resolve({ error: 'this proposal is already created' }) })));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(await screen.findByText(/already created/)).toBeTruthy();
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
});

test('a proposal that is not pending shows nothing', () => {
  stub();
  const { container } = card({ status: 'created' });
  expect(container.textContent).toBe('');
});

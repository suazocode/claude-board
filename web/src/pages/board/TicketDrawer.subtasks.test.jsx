// web/src/pages/board/TicketDrawer.subtasks.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TicketDrawer from './TicketDrawer.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const PROPOSAL = { id: 4, ticket_id: 7, status: 'pending', agent_name: 'Task Orchestrator', created_at: '2026-12-01 10:00:00', parent_jira_key: '', jira: { ok: false, reason: '' },
  items: [{ title: 'Write the loader', body: 'b', agent_id: null, reason: 'r1', jira: true }, { title: 'Add the mart', body: 'b', agent_id: null, reason: 'r2', jira: true }] };
const TICKET = { id: 7, title: 'Big job', body: '', area: 'work', status: 'in_review', priority: 2, agent_id: null, model_override: '', resolved_model: 'sonnet', agent_model: 'sonnet', repo: '', jira_key: '', tags: [], due_date: '', update_text: '', next_steps: '', update_source: '', update_at: '', status_locked: false, budget_usd: null, source: 'manual', events: [], parent_id: null,
  subtasks: [], subtask_cost: 0, own_cost: 0, jira_write: { ok: false, reason: '' } };

afterEach(() => vi.unstubAllGlobals());
const open = () => render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);

test('a pending proposal shows its card above the tabs, and dismissing it reloads the ticket', async () => {
  const calls = [];
  let pending = PROPOSAL;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (init.method === 'POST') { pending = null; return ok({}); }
    return ok({ ...TICKET, subtask_proposal: pending });
  }));
  open();
  expect(await screen.findByText('Task Orchestrator proposes splitting this ticket into 2 subtasks')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Subtasks' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/subtask-proposals/4/dismiss' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(screen.queryByText(/proposes splitting this ticket/)).toBeNull());
  expect(calls.filter(([u, i]) => u === '/api/tickets/7' && i.method === 'GET').length).toBe(2);
});

test('a subtask shows "Subtask of #N" that opens the parent, and has no Subtasks section of its own', async () => {
  vi.stubGlobal('fetch', vi.fn(() => ok({ ...TICKET, parent_id: 5, subtask_proposal: null })));
  open();
  const link = await screen.findByRole('button', { name: 'Subtask of #5' });
  expect(screen.queryByRole('region', { name: 'Subtasks' })).toBeNull();
  fireEvent.click(link);
  expect(window.location.hash).toBe('#board/5');
});

test('a ticket from an older server without subtask fields shows no card and no section', async () => {
  const { subtasks: _s, subtask_cost: _c, own_cost: _o, jira_write: _j, ...old } = TICKET;
  vi.stubGlobal('fetch', vi.fn(() => ok(old)));
  open();
  await screen.findByLabelText('Title');
  expect(screen.queryByRole('region', { name: 'Subtasks' })).toBeNull();
  expect(screen.queryByText(/proposes splitting/)).toBeNull();
});

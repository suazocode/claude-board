// web/src/pages/board/TicketDrawer.fable.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TicketDrawer from './TicketDrawer.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const FABLE = { id: 3, ticket_id: 7, status: 'pending', agent_name: 'Task Orchestrator', reason: 'Sonnet kept missing the fan-out in the join.', from_model: 'sonnet', cap_usd: null, can_decide: true, created_at: '2026-11-25 10:00:00',
  prices: { from: { model: 'sonnet', input: 2, output: 10 }, fable: { model: 'fable', input: 8, output: 40 } } };
const TICKET = { id: 7, title: 'Hard one', body: '', area: 'work', status: 'in_review', priority: 2, agent_id: null, model_override: '', resolved_model: 'sonnet', agent_model: 'sonnet', repo: '', jira_key: '', tags: [], due_date: '', update_text: '', next_steps: '', update_source: '', update_at: '', status_locked: false, budget_usd: null, source: 'manual', events: [] };

afterEach(() => vi.unstubAllGlobals());

test('a ticket with a pending request shows the card above the tabs, and deciding reloads the ticket', async () => {
  const calls = [];
  let pending = FABLE;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (init.method === 'POST') { pending = null; return ok({}); }
    return ok({ ...TICKET, fable_request: pending });
  }));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  expect(await screen.findByText('Task Orchestrator asks to continue on Fable')).toBeTruthy();
  expect(screen.getByText('no cap')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/model-requests/3/decide' && i.method === 'POST' && JSON.parse(i.body).decision === 'deny')).toBe(true));
  await waitFor(() => expect(screen.queryByText('Task Orchestrator asks to continue on Fable')).toBeNull());
  expect(calls.filter(([u, i]) => u === '/api/tickets/7' && i.method === 'GET').length).toBe(2);
});

test('a ticket with no request shows no card', async () => {
  vi.stubGlobal('fetch', vi.fn(() => ok({ ...TICKET, fable_request: null })));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByRole('region', { name: 'Fable request' })).toBeNull();
  expect(screen.queryByText(/asks to continue on Fable/)).toBeNull();
});

class FakeEventSource { static CLOSED = 2; constructor() { this.readyState = 1; } addEventListener() {} close() {} }

test('the card stays above the tab content when another tab is open', async () => {
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', vi.fn((url) => ok(String(url) === '/api/tickets/7' ? { ...TICKET, fable_request: FABLE } : { comments: [], runs: [], active_run_id: null })));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} initialTab="thread" onClose={() => {}} /></ToastProvider>);
  expect(await screen.findByText('Task Orchestrator asks to continue on Fable')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Thread' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('navigation', { name: 'Sections' }).contains(screen.getByRole('region', { name: 'Fable request' }))).toBe(false);
});

test('deciding reloads the request and status but keeps what was typed in the form', async () => {
  let after = false;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    if (init.method === 'POST') { after = true; return ok({}); }
    return ok(after ? { ...TICKET, status: 'in_progress', title: 'Server title', fable_request: null } : { ...TICKET, fable_request: FABLE });
  }));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  const title = await screen.findByLabelText('Title');
  fireEvent.change(title, { target: { value: 'My unsaved edit' } });
  expect(screen.getByLabelText('Status').value).toBe('in_review');
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(screen.queryByText('Task Orchestrator asks to continue on Fable')).toBeNull());
  expect(screen.getByLabelText('Title').value).toBe('My unsaved edit');
  expect(screen.getByLabelText('Status').value).toBe('in_progress');
});

test('a reload that fails after a decision shows no refusal', async () => {
  let after = false;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    if (init.method === 'POST') { after = true; return ok({}); }
    if (after) return Promise.resolve({ ok: false, status: 500, statusText: 'Server Error', json: () => Promise.resolve({ error: 'reload broke' }) });
    return ok({ ...TICKET, fable_request: FABLE });
  }));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(fetch.mock.calls.some(([, i]) => i?.method === 'POST')).toBe(true));
  await new Promise((r) => setTimeout(r, 30));
  expect(screen.queryByText(/reload broke/)).toBeNull();
});

test('a status picked by hand before deciding is not overwritten by the reload', async () => {
  let after = false;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    if (init.method === 'POST') { after = true; return ok({}); }
    return ok(after ? { ...TICKET, status: 'in_progress', fable_request: null } : { ...TICKET, fable_request: FABLE });
  }));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  fireEvent.change(await screen.findByLabelText('Status'), { target: { value: 'backlog' } });
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(screen.queryByText('Task Orchestrator asks to continue on Fable')).toBeNull());
  expect(screen.getByLabelText('Status').value).toBe('backlog');
});

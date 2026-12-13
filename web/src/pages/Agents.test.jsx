import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import Agents from './Agents.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const base = { role: '', area: 'both', emoji: '', default_repo: '', skills: [], system_prompt: '', active: true, source: 'seed', allowed_tools: [], max_budget_usd: null, open_tickets: 0 };
const ENG = { ...base, id: 2, name: 'Engineer', role: 'Builds it', default_model: '', reports_to: 1, resolved_model: 'opus', skills: ['a', 'b'], children: [] };
const ARCH = { ...base, id: 3, name: 'Architect', default_model: 'opus', reports_to: 1, resolved_model: 'opus', children: [] };
const CEO = { ...base, id: 1, name: 'CEO', emoji: '🎩', default_model: 'opus', reports_to: null, resolved_model: 'opus', open_tickets: 2, children: [ARCH, ENG] };
const LONER = { ...base, id: 4, name: 'Loner', default_model: '', reports_to: null, resolved_model: 'sonnet', active: false, children: [] };
const FLAT = [CEO, ENG, ARCH, LONER].map(({ children, ...a }) => a);

afterEach(() => { vi.unstubAllGlobals(); window.location.hash = ''; localStorage.removeItem('agents.showInactive'); });

function stub() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    const u = String(url);
    if (u === '/api/agents/tree') return ok([CEO, LONER]);
    if (u === '/api/agents?all=1') return ok(FLAT);
    if (u === '/api/agents/2') return ok(FLAT[1]);
    if (u === '/api/team/preview') return ok({ meta: {}, problems: [], counts: { new: 0, same: 0, different: 0 }, agents: [] });
    if (u === '/api/skills') return ok([{ name: 'a', description: '' }, { name: 'b', description: '' }, { name: 'c', description: '' }]);
    if (init.method === 'PATCH') return ok({ ...FLAT[1], ...JSON.parse(init.body) });
    return ok({});
  }));
  return calls;
}

test('renders the tree with models, skill counts and inherited markers', async () => {
  stub();
  localStorage.setItem('agents.showInactive', '1');
  render(<ToastProvider><Agents arg="" /></ToastProvider>);
  const ceo = (await screen.findByText('CEO')).closest('[data-agent]');
  expect(within(ceo).getByText('opus')).toBeTruthy();
  expect(screen.getByText(/2 open/)).toBeTruthy(); // rendered as "· 2 open"
  const eng = screen.getByText('Engineer').closest('[data-agent]');
  expect(within(eng).getByText('opus (inherited)')).toBeTruthy();
  expect(within(eng).getByText('2 skills')).toBeTruthy();
  expect(screen.getByText('Loner').closest('[data-agent]').className).toMatch(/opacity-50/);
});

test('dropping an agent card onto another PATCHes reports_to; dropping on Top level clears it', async () => {
  const calls = stub();
  render(<ToastProvider><Agents arg="" /></ToastProvider>);
  await screen.findByText('CEO');
  const arch = screen.getByText('Architect').closest('[data-agent]');
  const dt = { types: ['application/x-claude-board-agent'], getData: () => '2', setData: () => {} };
  fireEvent.dragOver(arch, { dataTransfer: dt });
  fireEvent.drop(arch, { dataTransfer: dt });
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/agents/2' && i.method === 'PATCH' && JSON.parse(i.body).reports_to === 3)).toBe(true));
  const top = screen.getByText(/Top level/).closest('[data-dropzone]');
  fireEvent.dragOver(top, { dataTransfer: dt });
  fireEvent.drop(top, { dataTransfer: dt });
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/agents/2' && i.method === 'PATCH' && JSON.parse(i.body).reports_to === null)).toBe(true));
});

test('dropping an agent onto its own report is refused client-side', async () => {
  const calls = stub();
  render(<ToastProvider><Agents arg="" /></ToastProvider>);
  await screen.findByText('CEO');
  const eng = screen.getByText('Engineer').closest('[data-agent]');
  const dt = { types: ['application/x-claude-board-agent'], getData: () => '1', setData: () => {} }; // CEO onto Engineer
  fireEvent.dragOver(eng, { dataTransfer: dt });
  fireEvent.drop(eng, { dataTransfer: dt });
  expect(await screen.findByRole('status')).toBeTruthy();
  expect(calls.some(([, i]) => i.method === 'PATCH')).toBe(false);
});

test('the drawer edits the default model and reporting line', async () => {
  const calls = stub();
  render(<ToastProvider><Agents arg="2" /></ToastProvider>);
  const model = await screen.findByLabelText('Default model');
  expect(model.value).toBe('');
  fireEvent.change(model, { target: { value: 'haiku' } });
  const reports = screen.getByLabelText('Reports to');
  expect(within(reports).queryByText(/Engineer/)).toBeNull(); // not itself
  fireEvent.change(reports, { target: { value: '3' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/agents/2' && i.method === 'PATCH' && JSON.parse(i.body).default_model === 'haiku' && JSON.parse(i.body).reports_to === '3')).toBe(true));
});

test('inactive agents are hidden until Show inactive is ticked', async () => {
  stub();
  render(<ToastProvider><Agents arg="" /></ToastProvider>);
  await screen.findByText('CEO');
  expect(screen.queryByText('Loner')).toBeNull();
  fireEvent.click(screen.getByLabelText('Show inactive'));
  expect(screen.getByText('Loner')).toBeTruthy();
});

test('the header offers Export team, Import team and Restore starter team', async () => {
  const calls = stub();
  render(<ToastProvider><Agents arg="" /></ToastProvider>);
  await screen.findByText('CEO');
  expect(screen.getByRole('button', { name: 'Import team…' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Export team…' }));
  expect(await screen.findByRole('dialog', { name: 'Export team' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: 'Restore starter team' }));
  expect(await screen.findByRole('dialog', { name: 'Restore starter team' })).toBeTruthy();
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/team/preview' && JSON.parse(i.body).starter === true)).toBe(true));
});

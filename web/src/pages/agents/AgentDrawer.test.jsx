import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AgentDrawer from './AgentDrawer.jsx';
import { ToastProvider } from '../../lib/toast.jsx';
import { TEMPLATE } from '../../lib/persona-template.js';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const AGENT = { id: 2, name: 'Engineer', role: 'Builds', area: 'both', emoji: '', default_repo: '', skills: [], system_prompt: '## Mission\nBuild it.', active: true, source: 'seed',
  default_model: '', permission_mode: '', directs_only: false, reports_to: null, allowed_tools: [], max_budget_usd: null };
afterEach(() => vi.unstubAllGlobals());

function stub() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url) === '/api/agents/2' && !init.method) return ok(AGENT);
    return ok({ ...AGENT, ...(init.body ? JSON.parse(init.body) : {}) });
  }));
  return calls;
}
const mount = (id) => render(<ToastProvider><AgentDrawer id={id} agents={[AGENT]} skills={[]} onClose={() => {}} onSaved={() => {}} /></ToastProvider>);
const box = () => screen.getByLabelText('Persona (system prompt)');

test('an existing persona shows its length against the limit and which headings it lacks', async () => {
  stub(); mount(2);
  await screen.findByDisplayValue('Engineer'); // the Name field; a multi-line value cannot be matched by display value
  expect(screen.getByText(/20 \/ 20,000 characters/)).toBeTruthy();
  expect(screen.getByText('Missing: How you work, Hard rules, Done means, Hand-off')).toBeTruthy();
});

test('Insert template on a filled persona adds only the missing headings, once, and then switches off', async () => {
  stub(); mount(2);
  await screen.findByDisplayValue('Engineer'); // the Name field; a multi-line value cannot be matched by display value
  fireEvent.click(screen.getByRole('button', { name: 'Insert template' }));
  expect(box().value.startsWith('## Mission\nBuild it.\n\n## How you work\n')).toBe(true);
  expect(box().value.match(/^## Mission$/gm)).toHaveLength(1);
  for (const h of ['How you work', 'Hard rules', 'Done means', 'Hand-off']) expect(box().value).toContain(`## ${h}\n<`);
  expect(screen.queryByText(/^Missing:/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Insert template' }).disabled).toBe(true);
});

test('a new agent starts with the template; clearing the box and inserting puts it back', async () => {
  stub(); mount(null);
  await screen.findByLabelText('Name');
  expect(box().value).toBe(TEMPLATE);
  fireEvent.change(box(), { target: { value: '' } });
  expect(screen.queryByText(/^Missing:/)).toBeNull(); // an empty box gets the button, not a nag
  fireEvent.click(screen.getByRole('button', { name: 'Insert template' }));
  expect(box().value).toBe(TEMPLATE);
});

test('saving a new agent whose persona is still the untouched template sends a blank persona; an edited one is sent as written', async () => {
  const calls = stub(); mount(null);
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Scribe' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(calls.some(([, i]) => i.method === 'POST')).toBe(true));
  expect(JSON.parse(calls.find(([, i]) => i.method === 'POST')[1].body).system_prompt).toBe('');
  fireEvent.change(box(), { target: { value: '## Mission\nWrite.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(calls.filter(([, i]) => i.method === 'POST').length).toBe(2));
  expect(JSON.parse(calls.filter(([, i]) => i.method === 'POST')[1][1].body).system_prompt).toBe('## Mission\nWrite.');
});

test('past the limit the counter says what happens', async () => {
  stub(); mount(2);
  await screen.findByDisplayValue('Engineer'); // the Name field; a multi-line value cannot be matched by display value
  fireEvent.change(box(), { target: { value: 'x'.repeat(20001) } });
  expect(screen.getByText(/20,001 \/ 20,000 characters.*ignored when a run starts/)).toBeTruthy();
});

test('guidance lines left in the template are not saved; the filled sections are', async () => {
  const calls = stub(); mount(null);
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Scribe' } });
  fireEvent.change(box(), { target: { value: TEMPLATE.replace('<What you are for, in one or two sentences, and what you are not for.>', 'Write the notes.') } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(calls.some(([, i]) => i.method === 'POST')).toBe(true));
  const sent = JSON.parse(calls.find(([, i]) => i.method === 'POST')[1].body).system_prompt;
  expect(sent).toContain('## Mission\nWrite the notes.');
  expect(sent).not.toMatch(/<.+>/);
});

test('the Directs only label says built-in tools go and connector tools stay', async () => {
  stub(); mount(2);
  await screen.findByDisplayValue('Engineer');
  const label = screen.getByText(/^Directs only:/).closest('label').textContent;
  expect(label).toMatch(/no built-in tools \(Bash, Edit, Write, Read and so on\)/);
  expect(label).toMatch(/connector tools .*are not removed/);
  expect(label).not.toMatch(/only delegate/);
});

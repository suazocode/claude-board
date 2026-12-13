// web/src/pages/agents/TeamImport.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TeamImport from './TeamImport.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const A = (o) => ({ name: 'A', role: 'r', emoji: '', default_model: '', reports_to: '', skills: [], missing_skills: [], directs_only: false, persona: 'imported text', current_persona: '', differs: [], looser: [], status: 'new',
  permissions: { permission_mode: '', allowed_tools: [], max_budget_usd: null }, ...o });
const PRE = { meta: {}, problems: ['Reviewer: allowed tool "-rf" not accepted; dropped'], counts: { new: 1, same: 1, different: 1 }, agents: [
  A({ name: 'Fresh' }),
  A({ name: 'Same', status: 'same' }),
  A({ name: 'Diff', status: 'different', differs: ['persona', 'skills'], persona: 'their words', current_persona: 'my words', missing_skills: ['lack'],
    permissions: { permission_mode: 'acceptEdits', allowed_tools: ['Bash(git *)'], max_budget_usd: 0 }, looser: ['lets runs write files', 'allows shell commands', 'no spend cap'] }),
] };
afterEach(() => vi.unstubAllGlobals());

function stub() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.body ? JSON.parse(init.body) : null]);
    if (String(url) === '/api/team/preview') return ok(PRE);
    return ok({ added: ['Fresh'], replaced: ['Diff'], copied: [], skipped: [], unchanged: ['Same'], notes: [] });
  }));
  return calls;
}
const mount = (props = {}) => render(<ToastProvider><TeamImport starter onClose={() => {}} onDone={() => {}} {...props} /></ToastProvider>);

test('starter mode previews at once, with a label and a default choice for each agent', async () => {
  const calls = stub();
  mount();
  expect(await screen.findByText('Fresh')).toBeTruthy();
  expect(calls[0]).toEqual(['/api/team/preview', { starter: true }]);
  expect(screen.getByText('New')).toBeTruthy(); expect(screen.getByText('Same as yours')).toBeTruthy(); expect(screen.getByText('Different from yours')).toBeTruthy();
  expect(screen.getByLabelText('Choice for Fresh').value).toBe('add');
  expect(screen.getByLabelText('Choice for Diff').value).toBe('skip');
  expect(screen.queryByLabelText('Choice for Same')).toBeNull();
  expect(screen.getByText(/allowed tool "-rf" not accepted/)).toBeTruthy();
});

test('a different agent shows what differs, missing skills, and both persona texts on request', async () => {
  stub(); mount();
  await screen.findByText('Diff');
  expect(screen.getByText(/persona, skills/)).toBeTruthy();
  expect(screen.getByText(/not installed here: lack/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show persona for Diff' }));
  expect(screen.getByText('their words')).toBeTruthy(); expect(screen.getByText('my words')).toBeTruthy();
});

test('looser permissions are warned about and sent only when the box is ticked', async () => {
  const calls = stub(); mount();
  await screen.findByText('Diff');
  expect(screen.getByText(/lets runs write files/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Choice for Diff'), { target: { value: 'replace' } });
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await waitFor(() => expect(calls.some(([u]) => u === '/api/team/import')).toBe(true));
  let body = calls.find(([u]) => u === '/api/team/import')[1];
  expect(body).toEqual({ starter: true, choices: { Fresh: 'add', Diff: 'replace', Same: 'skip' }, with_permissions: false });
  fireEvent.click(screen.getByLabelText(/Also import permissions/));
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await waitFor(() => expect(calls.filter(([u]) => u === '/api/team/import').length).toBe(2));
  body = calls.filter(([u]) => u === '/api/team/import')[1][1];
  expect(body.with_permissions).toBe(true);
});

test('file mode reads the chosen file, previews it and sends its text on import', async () => {
  const calls = stub();
  mount({ starter: false });
  const file = new File(['{"format":"claude-board-team"}'], 'team.json', { type: 'application/json' });
  fireEvent.change(screen.getByLabelText('Team file'), { target: { files: [file] } });
  await screen.findByText('Fresh');
  expect(calls[0]).toEqual(['/api/team/preview', { text: '{"format":"claude-board-team"}' }]);
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await waitFor(() => expect(calls.some(([u]) => u === '/api/team/import')).toBe(true));
  expect(calls.find(([u]) => u === '/api/team/import')[1].text).toBe('{"format":"claude-board-team"}');
});

test('a refused file shows the reason and no table', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 400, statusText: 'Bad', json: () => Promise.resolve({ error: 'this is not a Claude Board team file' }) })));
  mount({ starter: false });
  fireEvent.change(screen.getByLabelText('Team file'), { target: { files: [new File(['x'], 'x.json')] } });
  expect(await screen.findByText('this is not a Claude Board team file')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
});

// ---- review fixes ----
const PERM = { permission_mode: 'acceptEdits', allowed_tools: [], max_budget_usd: null };
const PRE_PERMS = { meta: {}, problems: [], counts: { new: 1, same: 0, different: 0 }, agents: [A({ name: 'Risky', permissions: PERM, looser: ['lets runs write files'] })] };
const PRE_PLAIN = { meta: {}, problems: [], counts: { new: 1, same: 0, different: 0 }, agents: [A({ name: 'Plain' })] };
const pickFile = (text) => fireEvent.change(screen.getByLabelText('Team file'), { target: { files: [new File([text], 'team.json')] } });
function stubSeq(previews) {
  const calls = []; let n = 0;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.body ? JSON.parse(init.body) : null]);
    if (String(url) === '/api/team/preview') return ok(previews[Math.min(n++, previews.length - 1)]);
    return ok({ added: [], replaced: [], copied: [], skipped: [], unchanged: [], notes: [] });
  }));
  return calls;
}
const imports = (calls) => calls.filter(([u]) => u === '/api/team/import').map(([, b]) => b);

test('the permissions tick does not carry over to the next file, and is not sent when the file has no permissions', async () => {
  const calls = stubSeq([PRE_PERMS, PRE_PERMS, PRE_PLAIN]);
  mount({ starter: false });
  pickFile('one');
  await screen.findByText('Risky');
  fireEvent.click(screen.getByLabelText(/Also import permissions/));
  expect(screen.getByLabelText(/Also import permissions/).checked).toBe(true);
  pickFile('two'); // a new file with permissions again: the tick starts off
  await waitFor(() => expect(calls.filter(([u]) => u === '/api/team/preview').length).toBe(2));
  await screen.findByText('Risky');
  expect(screen.getByLabelText(/Also import permissions/).checked).toBe(false);
  fireEvent.click(screen.getByLabelText(/Also import permissions/));
  pickFile('three'); // a file with none: no tick shown, and nothing sent as ticked
  await screen.findByText('Plain');
  expect(screen.queryByLabelText(/Also import permissions/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await waitFor(() => expect(imports(calls).length).toBe(1));
  expect(imports(calls)[0].with_permissions).toBe(false);
});

test('a difference in directs_only alone still offers the permissions tick', async () => {
  stubSeq([{ meta: {}, problems: [], counts: { new: 0, same: 0, different: 1 }, agents: [A({ name: 'Boss', status: 'different', differs: ['directs_only'], current_persona: 'x', looser: ['removes the delegate-only restriction (agent gets file/shell tools)'] })] }]);
  mount();
  await screen.findByText('Boss');
  expect(screen.getByLabelText(/Also import permissions/)).toBeTruthy();
  expect(screen.getByText(/removes the delegate-only restriction/)).toBeTruthy();
});

test('a file that cannot be read leaves nothing importable from the file before it', async () => {
  stubSeq([PRE_PLAIN]);
  mount({ starter: false });
  pickFile('one');
  await screen.findByText('Plain');
  expect(screen.getByRole('button', { name: 'Import' })).toBeTruthy();
  const Real = globalThis.FileReader;
  vi.stubGlobal('FileReader', class { readAsText() { setTimeout(() => this.onerror(new Error('boom')), 0); } });
  pickFile('two');
  expect(await screen.findByText('could not read that file')).toBeTruthy();
  expect(screen.queryByText('Plain')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
  vi.stubGlobal('FileReader', Real);
});

test('clearing the file chooser clears the preview', async () => {
  stubSeq([PRE_PLAIN]);
  mount({ starter: false });
  pickFile('one');
  await screen.findByText('Plain');
  fireEvent.change(screen.getByLabelText('Team file'), { target: { files: [] } });
  expect(screen.queryByText('Plain')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
});

import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import LinksTab from './LinksTab.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const fail = (status, error) => Promise.resolve({ ok: false, status, statusText: 'Bad', json: () => Promise.resolve({ error }) });
const NOW = Date.parse('2026-11-17T12:00:00Z');
const PR = { id: 1, ticket_id: 7, kind: 'pr', ref: 'https://github.com/a/b/pull/934', label: 'Fix the mart', state: 'open', detail: { review: 'APPROVED', checks: { pass: 3, fail: 1, pending: 0 } }, source: 'you', checked_at: '2026-11-17 11:56:00' };
const TEST = { id: 2, ticket_id: 7, kind: 'test', ref: 'dbt build, 12 unit tests', label: '', state: 'pending', detail: {}, source: 'claude', checked_at: '' };
const DOC = { id: 3, ticket_id: 7, kind: 'doc', ref: 'https://docs.google.com/document/d/1', label: 'Design', state: '', detail: {}, source: 'you', checked_at: '' };
const FILE = { id: 4, ticket_id: 7, kind: 'file', ref: '/Users/chris/notes.md', label: '', state: '', detail: {}, source: 'you', checked_at: '' };
const BAD = { id: 5, ticket_id: 7, kind: 'url', ref: 'javascript:alert(1)', label: '', state: '', detail: {}, source: 'you', checked_at: '' };

beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

// handlers: { 'METHOD path': (init) => response promise }
function stub(handlers = {}, list = [PR, TEST, DOC, FILE]) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    const key = `${init.method || 'GET'} ${String(url)}`;
    calls.push([String(url), init]);
    if (handlers[key]) return handlers[key](init);
    if (key === 'GET /api/tickets/7/links') return ok(list);
    return fail(404, `unexpected ${key}`);
  }));
  return calls;
}
const renderTab = (ticket = { id: 7, jira_key: '' }) => render(<ToastProvider><LinksTab ticket={ticket} /></ToastProvider>);
const row = (text) => screen.getByText(text).closest('li');

test('the ticket own Jira key is the first row, read-only; extra links follow grouped by kind', async () => {
  stub();
  renderTab({ id: 7, jira_key: 'AC-5' });
  await screen.findByText('Fix the mart');
  const own = screen.getByTestId('own-jira');
  expect(within(own).getByText(/AC-5/).closest('a').getAttribute('href')).toBe('https://accelins.atlassian.net/browse/AC-5');
  expect(within(own).queryByRole('button')).toBeNull();
  const groups = screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent);
  expect(groups).toEqual(['Pull requests', 'Tests', 'Documents', 'Files']);
});

test('an empty ticket says so', async () => {
  stub({}, []);
  renderTab();
  expect(await screen.findByText('No links yet. Paste a pull request, a test run or a doc above.')).toBeTruthy();
});

test('a PR row shows state, review, checks, how long ago it was read, and opens in a new tab', async () => {
  stub();
  renderTab();
  const li = (await screen.findByText('Fix the mart')).closest('li');
  expect(within(li).getByText('open')).toBeTruthy();
  expect(within(li).getByText('approved')).toBeTruthy();
  expect(within(li).getByText('3 passing, 1 failing')).toBeTruthy();
  expect(within(li).getByText('checked 4m ago')).toBeTruthy();
  const a = within(li).getByText('Fix the mart').closest('a');
  expect(a.getAttribute('href')).toBe('https://github.com/a/b/pull/934');
  expect(a.getAttribute('target')).toBe('_blank');
  expect(a.getAttribute('rel')).toBe('noreferrer');
});

test('a PR that could not be read shows unknown and the error', async () => {
  stub({}, [{ ...PR, state: '', label: '', detail: { error: 'gh is not signed in' }, checked_at: '' }]);
  renderTab();
  expect(await screen.findByText('state unknown')).toBeTruthy();
  expect(screen.getByText('gh is not signed in')).toBeTruthy();
});

test('only http and https refs become anchors: javascript:, file paths and test descriptions are plain text', async () => {
  stub({}, [BAD, FILE, TEST]);
  renderTab();
  await screen.findByText('javascript:alert(1)');
  expect(screen.getByText('javascript:alert(1)').closest('a')).toBeNull();
  expect(screen.getByText('/Users/chris/notes.md').closest('a')).toBeNull();
  expect(screen.getByText('dbt build, 12 unit tests').closest('a')).toBeNull();
  expect(document.querySelectorAll('a[href^="javascript"]').length).toBe(0);
});

test('adding: the kind is guessed from what is pasted, Add posts ref and kind, the box clears and the link appears', async () => {
  const added = { id: 9, ticket_id: 7, kind: 'pr', ref: 'https://github.com/a/b/pull/1', label: '', state: '', detail: {}, source: 'you', checked_at: '' };
  const calls = stub({ 'POST /api/tickets/7/links': () => ok(added) }, []);
  renderTab();
  const box = await screen.findByLabelText('Paste a link, a Jira key or a file path');
  fireEvent.change(box, { target: { value: 'https://github.com/a/b/pull/1' } });
  expect(screen.getByLabelText('Kind').value).toBe('pr');
  fireEvent.click(screen.getByText('Add'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/links' && i.method === 'POST')).toBe(true));
  const body = JSON.parse(calls.find(([, i]) => i.method === 'POST')[1].body);
  expect(body).toEqual({ ref: 'https://github.com/a/b/pull/1', kind: 'pr' });
  await screen.findByText('Pull requests');
  expect(box.value).toBe('');
});

test('the kind can be changed before adding; a test needs it picked by hand', async () => {
  const calls = stub({ 'POST /api/tickets/7/links': () => ok(TEST) }, []);
  renderTab();
  const box = await screen.findByLabelText('Paste a link, a Jira key or a file path');
  fireEvent.change(box, { target: { value: 'dbt build, 12 unit tests' } });
  const kind = screen.getByLabelText('Kind');
  expect(kind.value).toBe('');
  fireEvent.change(kind, { target: { value: 'test' } });
  fireEvent.click(screen.getByText('Add'));
  await waitFor(() => expect(calls.some(([, i]) => i.method === 'POST')).toBe(true));
  expect(JSON.parse(calls.find(([, i]) => i.method === 'POST')[1].body)).toEqual({ ref: 'dbt build, 12 unit tests', kind: 'test' });
});

test('a refused add shows the server message under the box and keeps the text', async () => {
  stub({ 'POST /api/tickets/7/links': () => fail(400, 'only http and https links, Jira keys and file paths are accepted') }, []);
  renderTab();
  const box = await screen.findByLabelText('Paste a link, a Jira key or a file path');
  fireEvent.change(box, { target: { value: 'ftp://x/y' } });
  fireEvent.click(screen.getByText('Add'));
  expect(await screen.findByText('only http and https links, Jira keys and file paths are accepted')).toBeTruthy();
  expect(box.value).toBe('ftp://x/y');
});

test('a blank box does not post', async () => {
  const calls = stub({}, []);
  renderTab();
  await screen.findByLabelText('Paste a link, a Jira key or a file path');
  fireEvent.click(screen.getByText('Add'));
  expect(calls.some(([, i]) => i.method === 'POST')).toBe(false);
});

test('a test row has a pass, fail, pending selector that PATCHes the state', async () => {
  const calls = stub({ 'PATCH /api/links/2': () => ok({ ...TEST, state: 'fail' }) });
  renderTab();
  await screen.findByText('dbt build, 12 unit tests');
  const sel = screen.getByLabelText('Result of dbt build, 12 unit tests');
  expect(sel.value).toBe('pending');
  expect([...sel.options].map((o) => o.value)).toEqual(['pass', 'fail', 'pending']);
  fireEvent.change(sel, { target: { value: 'fail' } });
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/links/2' && i.method === 'PATCH')).toBe(true));
  expect(JSON.parse(calls.find(([, i]) => i.method === 'PATCH')[1].body)).toEqual({ state: 'fail' });
  await waitFor(() => expect(screen.getByLabelText('Result of dbt build, 12 unit tests').value).toBe('fail'));
});

test('Delete removes the row after the server agrees', async () => {
  const calls = stub({ 'DELETE /api/links/3': () => ok({ ok: true }) });
  renderTab();
  await screen.findByText('Design');
  fireEvent.click(screen.getByLabelText('Delete Design'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/links/3' && i.method === 'DELETE')).toBe(true));
  await waitFor(() => expect(screen.queryByText('Design')).toBeNull());
});

test('Refresh on a PR row posts to the link and shows the new state', async () => {
  const calls = stub({ 'POST /api/links/1/refresh': () => ok({ ...PR, state: 'merged', checked_at: '2026-11-17 12:00:00' }) });
  renderTab();
  const li = (await screen.findByText('Fix the mart')).closest('li');
  fireEvent.click(within(li).getByText('Refresh'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/links/1/refresh' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(within(row('Fix the mart')).getByText('merged')).toBeTruthy());
  expect(within(row('Fix the mart')).getByText('checked just now')).toBeTruthy();
});

test('Refresh PRs posts to the ticket and replaces the list', async () => {
  const calls = stub({ 'POST /api/tickets/7/links/refresh': () => ok([{ ...PR, state: 'closed' }, DOC]) });
  renderTab();
  await screen.findByText('Fix the mart');
  fireEvent.click(screen.getByText('Refresh PRs'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/links/refresh' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(within(row('Fix the mart')).getByText('closed')).toBeTruthy());
  expect(screen.queryByText('dbt build, 12 unit tests')).toBeNull();
});

test('no Refresh PRs button without a pull request', async () => {
  stub({}, [DOC]);
  renderTab();
  await screen.findByText('Design');
  expect(screen.queryByText('Refresh PRs')).toBeNull();
});

test('Reveal on a file row posts to the link; a refusal shows the server message', async () => {
  const calls = stub({ 'POST /api/links/4/reveal': () => fail(400, 'Reveal works in the app') });
  renderTab();
  const li = (await screen.findByText('/Users/chris/notes.md')).closest('li');
  fireEvent.click(within(li).getByText('Reveal'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/links/4/reveal' && i.method === 'POST')).toBe(true));
  expect(await screen.findByText('Reveal works in the app')).toBeTruthy();
});

test('a refresh answered with nothing (the link was deleted meanwhile) reloads the list instead of crashing', async () => {
  let gets = 0;
  const calls = stub({ 'POST /api/links/1/refresh': () => ok(null), 'GET /api/tickets/7/links': () => { gets++; return ok(gets === 1 ? [PR, DOC] : [DOC]); } });
  renderTab();
  const li = (await screen.findByText('Fix the mart')).closest('li');
  fireEvent.click(within(li).getByText('Refresh'));
  await waitFor(() => expect(screen.queryByText('Fix the mart')).toBeNull());
  expect(screen.getByText('Design')).toBeTruthy();
  expect(gets).toBe(2);
  expect(calls.some(([u, i]) => u === '/api/links/1/refresh' && i.method === 'POST')).toBe(true);
});

test('a refresh refused with 404 reloads the list too, and Refresh PRs with a non-list answer reloads', async () => {
  let gets = 0;
  stub({ 'POST /api/links/1/refresh': () => fail(404, 'link not found'), 'POST /api/tickets/7/links/refresh': () => ok(null), 'GET /api/tickets/7/links': () => { gets++; return ok([PR, DOC]); } });
  renderTab();
  const li = (await screen.findByText('Fix the mart')).closest('li');
  fireEvent.click(within(li).getByText('Refresh'));
  await waitFor(() => expect(gets).toBe(2));
  fireEvent.click(screen.getByText('Refresh PRs'));
  await waitFor(() => expect(gets).toBe(3));
  expect(screen.getByText('Fix the mart')).toBeTruthy();
});

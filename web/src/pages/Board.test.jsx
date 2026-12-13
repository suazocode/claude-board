import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Board from './Board.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const BOARD = {
  statuses: ['backlog', 'in_progress', 'in_review', 'done'],
  columns: {
    backlog: [{ id: 7, title: 'Book dentist', area: 'home', priority: 1, status: 'backlog', tags: [], source: 'manual', agent_name: 'Home Admin', agent_emoji: '🏠' }],
    in_progress: [], in_review: [], done: [],
  },
  epics: [],
  running: [],
  watcher: { last_sync: null },
};

afterEach(() => { vi.unstubAllGlobals(); window.location.hash = ''; localStorage.removeItem('showArchived'); });

function stub(board = BOARD, calls = []) {
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).startsWith('/api/agents')) return ok([{ id: 1, name: 'Home Admin', emoji: '🏠' }]);
    if (init.method === 'POST' && String(url).endsWith('/runs')) return ok({ id: 9, status: 'running' });
    if (init.method === 'PATCH') return ok({ id: 7, status: 'done' });
    if (init.method === 'POST' && String(url) === '/api/jira/accept') return ok({ accepted: 1 });
    if (init.method === 'POST' && String(url) === '/api/jira/sync') return ok({ configured: true, last_sync: null, last_error: '', lane: 3 });
    return ok(board);
  }));
  return calls;
}

test('renders the four columns and the cards from the API', async () => {
  stub();
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  expect(await screen.findByText('Book dentist')).toBeTruthy();
  ['Backlog', 'In Progress', 'In Review', 'Done'].forEach((h) => expect(screen.getAllByText(h).some((el) => el.closest('header'))).toBe(true)); // the four columns, in that wording
  expect(screen.queryByText('Waiting on Chris')).toBeNull();
  expect(screen.getByText('P1')).toBeTruthy();
  // The agent filter <select> also contains "🏠 Home Admin", so expect at least two matches (option + card).
  expect(screen.getAllByText('🏠 Home Admin').length).toBeGreaterThanOrEqual(2);
});

test('dropping a card on a column PATCHes its status', async () => {
  const calls = [];
  stub(BOARD, calls);
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Book dentist');
  const done = screen.getByText('Done').closest('section');
  const dt = { getData: () => '7', setData: () => {} };
  fireEvent.dragOver(done, { dataTransfer: dt });
  fireEvent.drop(done, { dataTransfer: dt });
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7' && i.method === 'PATCH' && JSON.parse(i.body).status === 'done')).toBe(true));
});

test('choosing an agent filters the board by agent_id', async () => {
  const calls = [];
  stub(BOARD, calls);
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findAllByText('🏠 Home Admin');
  fireEvent.change(screen.getByLabelText('Filter by agent'), { target: { value: '1' } });
  await waitFor(() => expect(calls.some(([u]) => /^\/api\/board\?.*agent_id=1/.test(u))).toBe(true));
});

test('the Run button on a card starts a run and opens the ticket', async () => {
  const calls = [];
  stub(BOARD, calls);
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Book dentist');
  fireEvent.click(screen.getByLabelText('Run Book dentist'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/runs' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(window.location.hash).toBe('#board/7/thread'));
});

test('epics sit in their own lane above the columns, and running tickets show a badge', async () => {
  const epic = { id: 8, title: 'Big epic', area: 'work', priority: 2, status: 'in_progress', tags: ['epic'], source: 'jira', jira_key: 'AC-9' };
  stub({ ...BOARD, epics: [epic], running: [7] });
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Big epic');
  expect(screen.getByText('Big epic').closest('[data-lane]')).toBeTruthy();
  expect(screen.getByText('Done').closest('section').textContent.includes('Big epic')).toBe(false);
  expect(screen.getByText('Book dentist').closest('[draggable]').textContent).toMatch(/running/);
});

const LANE = { id: 21, title: 'AC-21 - New thing', area: 'work', priority: 2, status: 'in_progress', tags: [], source: 'jira', jira_key: 'AC-21', jira_inbox: true, jira_status: 'In Progress' };

test('the From Jira lane shows jira_inbox tickets above the columns and Accept POSTs their ids', async () => {
  const calls = [];
  stub({ ...BOARD, jira_inbox: [LANE], jira: { configured: true, last_sync: null, last_error: '' } }, calls);
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('AC-21 - New thing');
  expect(screen.getByText('AC-21 - New thing').closest('[data-lane="jira"]')).toBeTruthy();
  expect(screen.getAllByText('In Progress').find((el) => el.closest('header')).closest('section').textContent.includes('AC-21 - New thing')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Accept AC-21 - New thing' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/jira/accept' && i.method === 'POST' && JSON.stringify(JSON.parse(i.body)) === JSON.stringify({ ids: [21] }))).toBe(true));
  fireEvent.click(screen.getByRole('button', { name: 'Accept all' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/jira/accept' && JSON.stringify(JSON.parse(i.body)) === '{}')).toBe(true));
});

test('dropping a lane card on a column PATCHes its status', async () => {
  const calls = [];
  stub({ ...BOARD, jira_inbox: [LANE] }, calls);
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('AC-21 - New thing');
  const backlog = screen.getByText('Backlog').closest('section');
  const dt = { getData: () => '21', setData: () => {} };
  fireEvent.drop(backlog, { dataTransfer: dt });
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/21' && i.method === 'PATCH' && JSON.parse(i.body).status === 'backlog')).toBe(true));
});

test('Sync Jira shows when Jira is configured, POSTs the sync, and the last error shows', async () => {
  const calls = [];
  stub({ ...BOARD, jira_inbox: [], jira: { configured: true, last_sync: null, last_error: 'token rejected' } }, calls);
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Sync Jira' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/jira/sync' && i.method === 'POST')).toBe(true));
  expect(screen.getByText(/token rejected/)).toBeTruthy();
});

test('no Sync Jira button when Jira is not configured, and no lane without inbox tickets', async () => {
  stub({ ...BOARD, jira: { configured: false } });
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Book dentist');
  expect(screen.queryByRole('button', { name: 'Sync Jira' })).toBeNull();
  expect(document.querySelector('[data-lane="jira"]')).toBeNull();
});

test('a clean Sync Jira toasts how many tickets sit in the lane', async () => {
  stub({ ...BOARD, jira_inbox: [], jira: { configured: true, last_sync: null, last_error: '' } });
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Sync Jira' }));
  expect(await screen.findByText('Jira synced · 3 in the lane')).toBeTruthy();
});

test('the epics lane is the first thing on the board, above the Jira lane, and says so when there are none', async () => {
  const epic = { id: 8, title: 'Big epic', area: 'work', priority: 2, status: 'in_progress', tags: ['epic'], source: 'jira', jira_key: 'AC-9' };
  stub({ ...BOARD, epics: [epic], jira_inbox: [LANE], jira: { configured: true, last_sync: null, last_error: '' } });
  const { container, unmount } = render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Big epic');
  const lanes = [...container.querySelectorAll('[data-lane]')].map((l) => l.getAttribute('data-lane'));
  expect(lanes).toEqual(['epics', 'jira']);
  expect(screen.getByText(/My epics/)).toBeTruthy();
  unmount();
  stub({ ...BOARD, epics: [] });
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  expect((await screen.findByText(/No epics assigned to you/)).closest('[data-lane="epics"]')).toBeTruthy();
});

test('opening a ticket lands on its Thread tab; the Details tab is one click or a #board/7/details link away', async () => {
  stub();
  render(<ToastProvider><Board arg="7" /></ToastProvider>);
  const thread = await screen.findByRole('tab', { name: 'Thread' });
  expect(thread.getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected')).toBe('false');
});

test('tracking an epic posts its key, reloads the board and clears the box; a refusal shows the reason and keeps the key', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.method || 'GET', init.body]);
    if (String(url).startsWith('/api/agents')) return ok([]);
    if (init.method === 'POST' && String(url) === '/api/jira/track') return JSON.parse(init.body).key === 'AC-1' ? Promise.resolve({ ok: false, status: 400, json: () => Promise.resolve({ error: 'AC-1 was not found, or your Jira login cannot see it' }) }) : ok({ jira_key: 'AC-93186', jira_assignee: 'Sam Other' });
    return ok(BOARD);
  }));
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  const box = await screen.findByLabelText('Jira key of an epic to track');
  fireEvent.change(box, { target: { value: 'AC-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Track' }));
  expect(await screen.findByText(/AC-1 was not found/)).toBeTruthy();
  expect(box.value).toBe('AC-1');
  fireEvent.change(box, { target: { value: 'AC-93186' } });
  fireEvent.click(screen.getByRole('button', { name: 'Track' }));
  expect(await screen.findByText('Tracking AC-93186 (assigned to Sam Other)')).toBeTruthy();
  await waitFor(() => expect(box.value).toBe(''));
  expect(calls.filter(([u, m]) => u === '/api/jira/track' && m === 'POST').map(([, , b]) => JSON.parse(b).key)).toEqual(['AC-1', 'AC-93186']);
});

test('a tracked epic has a stop button that deletes the tracking; an epic that is only mine has none', async () => {
  const mine = { id: 8, title: 'Mine', area: 'work', priority: 2, status: 'in_progress', tags: ['epic'], source: 'jira', jira_key: 'AC-8', jira_assignee: '', jira_tracked: false };
  const theirs = { id: 9, title: 'Theirs', area: 'work', priority: 2, status: 'backlog', tags: ['epic'], source: 'jira', jira_key: 'AC-9', jira_assignee: 'Sam Other', jira_tracked: true };
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init.method || 'GET']); if (String(url).startsWith('/api/agents')) return ok([]); if (init.method === 'DELETE') return ok({ ok: true, removed: true }); return ok({ ...BOARD, epics: [mine, theirs] }); }));
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Theirs');
  expect(screen.queryByRole('button', { name: 'Stop tracking AC-8' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Stop tracking AC-9' }));
  await waitFor(() => expect(calls.some(([u, m]) => u === '/api/jira/track/AC-9' && m === 'DELETE')).toBe(true));
});

test('the sprint filter appears when sprints are followed, refetches with sprint=, and the card shows its sprint', async () => {
  const calls = [];
  const card = { id: 7, title: 'In sprint', area: 'work', priority: 2, status: 'backlog', tags: [], source: 'jira', jira_key: 'AC-7', jira_sprint: 'PA&E Exposure - Sprint 113' };
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push(String(url)); if (String(url).startsWith('/api/agents')) return ok([]); return ok({ ...BOARD, columns: { ...BOARD.columns, backlog: [card] }, sprints: [{ id: 1, name: 'PA&E Exposure - Sprint 113' }, { id: 2, name: 'Platform Analytics Sprint 114' }] }); }));
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('In sprint');
  expect(screen.getByText('Sprint 113', { selector: 'span' })).toBeTruthy(); // the chip is short, the title has the full name
  fireEvent.change(screen.getByLabelText('Filter by sprint'), { target: { value: 'Platform Analytics Sprint 114' } });
  await waitFor(() => expect(calls.some((u) => u.includes('sprint=Platform+Analytics+Sprint+114'))).toBe(true));
});

test('the Links filter sends ?link= for each choice and clears with Any', async () => {
  const calls = [];
  stub(BOARD, calls);
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Book dentist');
  const sel = screen.getByLabelText('Filter by links');
  expect([...sel.options].map((o) => o.textContent)).toEqual(['Any links', 'Has a PR', 'PR open', 'PR merged', 'Tests failing', 'No links']);
  for (const [value, link] of [['pr', 'pr'], ['pr:open', 'pr%3Aopen'], ['pr:merged', 'pr%3Amerged'], ['test:fail', 'test%3Afail'], ['none', 'none']]) {
    fireEvent.change(sel, { target: { value } });
    await waitFor(() => expect(calls.some(([u]) => u.startsWith('/api/board?') && u.includes(`link=${link}`))).toBe(true));
  }
  fireEvent.change(sel, { target: { value: '' } });
  await waitFor(() => expect(calls.filter(([u]) => u.startsWith('/api/board?') && !u.includes('link=')).length).toBeGreaterThan(1));
});

test('board cards show their link chips', async () => {
  const board = { ...BOARD, columns: { ...BOARD.columns, backlog: [{ ...BOARD.columns.backlog[0], links: [{ kind: 'pr', ref: 'https://github.com/a/b/pull/3', label: 'X', state: 'open' }] }] } };
  stub(board);
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  expect(await screen.findByText('PR open')).toBeTruthy();
});

test('#board/7/links opens the drawer on the Links tab', async () => {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url);
    if (u.startsWith('/api/agents')) return ok([]);
    if (u === '/api/tickets/7/links') return ok([]);
    if (u === '/api/tickets/7') return ok({ id: 7, title: 'Book dentist', body: '', area: 'home', status: 'backlog', priority: 1, agent_id: null, model_override: '', resolved_model: 'sonnet', repo: '', jira_key: '', tags: [], due_date: '', update_text: '', next_steps: '', status_locked: false, budget_usd: null, source: 'manual', events: [] });
    return ok(BOARD);
  }));
  render(<ToastProvider><Board arg="7/links" /></ToastProvider>);
  expect(await screen.findByText('No links yet. Paste a pull request, a test run or a doc above.')).toBeTruthy();
});

const DONE = (id, title, extra = {}) => ({ id, title, area: 'work', priority: 2, status: 'done', tags: [], source: 'manual', links: [], ...extra });
const withDone = (done) => ({ ...BOARD, columns: { ...BOARD.columns, done } });

test('Archive on a Done card POSTs its archive route, reloads and says so; the drawer stays shut', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.method || 'GET']);
    if (String(url).startsWith('/api/agents')) return ok([]);
    if (init.method === 'POST') return ok(DONE(7, 'Shipped', { archived: true }));
    return ok(withDone([DONE(7, 'Shipped')]));
  }));
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Shipped');
  fireEvent.click(screen.getByRole('button', { name: 'Archive Shipped' }));
  await waitFor(() => expect(calls).toContainEqual(['/api/tickets/7/archive', 'POST']));
  expect(await screen.findByText('#7 archived')).toBeTruthy();
  expect(window.location.hash).toBe('');
  await waitFor(() => expect(calls.filter(([u]) => u.startsWith('/api/board')).length).toBeGreaterThan(1)); // reloaded
});

test('Archive all asks with the count, then POSTs the Done ids and reports what was skipped', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.method || 'GET', init.body]);
    if (String(url).startsWith('/api/agents')) return ok([]);
    if (init.method === 'POST' && String(url) === '/api/tickets/archive') return ok({ archived: 1, skipped: 1 });
    return ok(withDone([DONE(1, 'First'), DONE(2, 'Second')]));
  }));
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('First');
  fireEvent.click(screen.getByRole('button', { name: 'Archive all' }));
  expect(calls.some(([u]) => u === '/api/tickets/archive')).toBe(false); // first click only asks
  fireEvent.click(screen.getByRole('button', { name: 'Confirm archive 2' }));
  await waitFor(() => expect(calls.some(([u, m, b]) => u === '/api/tickets/archive' && m === 'POST' && JSON.stringify(JSON.parse(b)) === JSON.stringify({ ids: [1, 2] }))).toBe(true));
  expect(await screen.findByText(/Archived 1\. Skipped 1/)).toBeTruthy();
});

test('Show archived is remembered, asks the board for archived=1 and shows dimmed cards with Unarchive', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.method || 'GET']);
    if (String(url).startsWith('/api/agents')) return ok([]);
    if (init.method === 'POST') return ok(DONE(1, 'Cleared'));
    return ok(String(url).includes('archived=1') ? withDone([DONE(1, 'Cleared', { archived: true, archived_at: '2026-11-20 10:00:00' })]) : BOARD);
  }));
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Book dentist');
  expect(calls.some(([u]) => u.includes('archived=1'))).toBe(false);
  fireEvent.click(screen.getByLabelText('Show archived'));
  expect(await screen.findByText('Cleared')).toBeTruthy();
  expect(localStorage.getItem('showArchived')).toBe('1');
  expect(screen.getByText('Cleared').closest('[draggable]').className).toMatch(/opacity-60/);
  fireEvent.click(screen.getByRole('button', { name: 'Unarchive Cleared' }));
  await waitFor(() => expect(calls).toContainEqual(['/api/tickets/1/unarchive', 'POST']));
  expect(await screen.findByText('#1 brought back to Done')).toBeTruthy();
});

test('a remembered Show archived choice is used for the first board request', async () => {
  localStorage.setItem('showArchived', '1');
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url) => { calls.push(String(url)); return String(url).startsWith('/api/agents') ? ok([]) : ok(BOARD); }));
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Book dentist');
  expect(screen.getByLabelText('Show archived').checked).toBe(true);
  expect(calls.find((u) => u.startsWith('/api/board')).includes('archived=1')).toBe(true);
});

import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TicketDrawer from './TicketDrawer.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const TICKET = { id: 7, title: 'Old title', body: '', area: 'work', status: 'backlog', priority: 2, agent_id: null, model_override: '', resolved_model: 'sonnet', repo: '', jira_key: '', tags: ['a'], due_date: '', update_text: 'PR open.', next_steps: 'merge', update_source: 'claude', update_at: '2026-11-11 10:00:00', status_locked: false, budget_usd: null, source: 'manual', events: [{ id: 1, kind: 'created', detail: 'created on the board', created_at: '2026-11-10 09:00:00' }] };

afterEach(() => vi.unstubAllGlobals());

function stub(ticket = TICKET) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).endsWith('/thread')) return ok({ comments: [], runs: [], active_run_id: null });
    if (init.method === 'PATCH') return ok({ ...TICKET, title: JSON.parse(init.body).title });
    if (init.method === 'POST' && String(url) === '/api/tickets') return ok({ ...TICKET, id: 9, title: JSON.parse(init.body).title });
    if (init.method === 'POST') return ok(TICKET);
    return ok(ticket);
  }));
  return calls;
}

test('saving an existing ticket sends a PATCH with the edited fields', async () => {
  const calls = stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  const title = await screen.findByLabelText('Title');
  expect(title.value).toBe('Old title');
  fireEvent.change(title, { target: { value: 'New title' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7' && i.method === 'PATCH' && JSON.stringify(JSON.parse(i.body)) === JSON.stringify({ title: 'New title' }))).toBe(true));
  expect(screen.getByText('created on the board')).toBeTruthy();
});

test('a new ticket POSTs and navigates to the created id', async () => {
  const calls = stub();
  window.location.hash = '#board/new';
  render(<ToastProvider><TicketDrawer id={null} defaultArea="home" agents={[]} onClose={() => {}} /></ToastProvider>);
  fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Brand new' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets' && i.method === 'POST' && JSON.parse(i.body).area === 'home')).toBe(true));
  await waitFor(() => expect(window.location.hash).toBe('#board/9'));
});

test('adding a note POSTs an event', async () => {
  const calls = stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  fireEvent.change(screen.getByPlaceholderText('Add a note to the history'), { target: { value: 'spoke to Natalie' } });
  fireEvent.click(screen.getByText('Add note'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/events' && i.method === 'POST' && JSON.parse(i.body).detail === 'spoke to Natalie')).toBe(true));
});

test('changing only the status of a watcher ticket sends just that field', async () => {
  const calls = [];
  const W = { ...TICKET, source: 'slack-watcher', watcher_status: 'running', slack_thread_ts: '1.2', slack_link: '' };
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    return ok(init.method === 'PATCH' ? { ...W, status: 'done' } : W);
  }));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  fireEvent.change(await screen.findByLabelText('Status'), { target: { value: 'done' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([, i]) => i.method === 'PATCH')).toBe(true));
  const patch = calls.find(([, i]) => i.method === 'PATCH')[1];
  expect(JSON.parse(patch.body)).toEqual({ status: 'done' });
});

test('choosing a model sends model_override and the inherit option names the resolved model', async () => {
  const calls = stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  const model = await screen.findByLabelText('Model');
  expect(screen.getByText('Agent default (sonnet)')).toBeTruthy();
  fireEvent.change(model, { target: { value: 'opus' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7' && i.method === 'PATCH' && JSON.stringify(JSON.parse(i.body)) === JSON.stringify({ model_override: 'opus' }))).toBe(true));
});

test("the inherit option names the agent's model, not the override", async () => {
  vi.stubGlobal('fetch', vi.fn(() => ok({ ...TICKET, model_override: 'opus', resolved_model: 'opus', agent_model: 'sonnet' })));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  const model = await screen.findByLabelText('Model');
  expect(screen.getByText('Agent default (sonnet)')).toBeTruthy();
  expect(model.value).toBe('opus');
});

test('the drawer has Details and Thread tabs and no dispatch stub', async () => {
  stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByText('Dispatch (stub)')).toBeNull();
  expect(screen.queryByText('Preview brief')).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Thread' }));
  expect(await screen.findByLabelText('Message')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
  expect(screen.getByLabelText('Title')).toBeTruthy();
});

test('initialTab thread opens on the thread', async () => {
  stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} initialTab="thread" onClose={() => {}} /></ToastProvider>);
  expect(await screen.findByLabelText('Message')).toBeTruthy();
});

test('shows the Update section with source badges and PATCHes only changed fields', async () => {
  const calls = stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  fireEvent.click(screen.getByLabelText('Edit Update'));
  fireEvent.click(screen.getByLabelText('Edit Next steps'));
  expect(screen.getByLabelText('Update').value).toBe('PR open.');
  expect(screen.getByLabelText('Next steps').value).toBe('merge');
  expect(screen.getAllByText(/Claude ·/).length).toBe(2);
  expect(screen.queryByLabelText(/Recap/)).toBeNull();
  fireEvent.change(screen.getByLabelText('Next steps'), { target: { value: 'merge, then release' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7' && i.method === 'PATCH' && JSON.parse(i.body).next_steps === 'merge, then release' && !('update_text' in JSON.parse(i.body)))).toBe(true));
});

test('the details tab links a Jira key to the issue, and shows no link without one', async () => {
  stub({ ...TICKET, jira_key: 'AC-1' });
  const { unmount } = render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.getByTitle('Open in Jira').getAttribute('href')).toMatch(/\/browse\/AC-1$/);
  unmount();
  stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByTitle('Open in Jira')).toBeNull();
});

test('a Jira ticket shows a Jira section with status, assignee, type, times and the latest comment', async () => {
  const recent = new Date(Date.now() - 5 * 60000).toISOString().slice(0, 19).replace('T', ' ');
  stub({ ...TICKET, source: 'jira', source_ref: 'AC-5', jira_key: 'AC-5', jira_status: 'In Review', jira_status_category: 'indeterminate', jira_assignee: '', jira_type: 'Story', jira_updated: recent, jira_synced_at: recent, jira_comment: 'line one\nline two', jira_comment_by: 'Natalie', jira_comment_at: recent });
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  const section = screen.getByRole('region', { name: 'Jira' });
  expect(section.textContent).toMatch(/In Review/);
  expect(section.textContent).toMatch(/you/);
  expect(section.textContent).toMatch(/Story/);
  expect(section.textContent).toMatch(/updated in Jira 5m ago/);
  expect(section.textContent).toMatch(/synced 5m ago/);
  expect(section.textContent).toMatch(/Natalie · 5m ago/);
  const md = section.querySelector('.md');
  expect(md.querySelector('p').textContent).toBe('line oneline two');
  expect(md.querySelector('p br')).toBeTruthy();
});

test('the Jira section says when no comments are synced and names another assignee; non-Jira tickets have none', async () => {
  stub({ ...TICKET, jira_key: 'AC-6', jira_status: 'To Do', jira_assignee: 'Ben', jira_type: 'Bug', jira_comment: '', jira_synced_at: '2026-11-11 10:00:00' });
  const { unmount } = render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  const section = screen.getByRole('region', { name: 'Jira' });
  expect(section.textContent).toMatch(/No comments synced/);
  expect(section.textContent).toMatch(/Ben/);
  unmount();
  stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByRole('region', { name: 'Jira' })).toBeNull();
});

test('a ticket with a Jira key that has never synced says Not synced yet instead of claiming the assignee', async () => {
  stub({ ...TICKET, jira_key: 'AC-7' });
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  const section = screen.getByRole('region', { name: 'Jira' });
  expect(section.textContent).toMatch(/Not synced yet/);
  expect(section.textContent).not.toMatch(/assignee|No comments synced/);
});

test('Body, Update and Next steps render markdown until Edit is clicked; Done returns to the rendered view', async () => {
  stub({ ...TICKET, body: '## Scope\n\n- **first** item', next_steps: '- merge\n- release' });
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByLabelText('Body')).toBeNull();
  expect(screen.getByRole('heading', { level: 2, name: 'Scope' })).toBeTruthy();
  expect(screen.getByText('first').tagName).toBe('STRONG');
  expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(expect.arrayContaining(['first item', 'merge', 'release']));
  fireEvent.click(screen.getByRole('heading', { name: 'Scope' }));
  const body = screen.getByLabelText('Body');
  expect(body.tagName).toBe('TEXTAREA');
  expect(body.value).toBe('## Scope\n\n- **first** item');
  fireEvent.change(body, { target: { value: '## Scope\n\nchanged' } });
  fireEvent.click(screen.getByLabelText('Done editing Body'));
  expect(screen.queryByLabelText('Body')).toBeNull();
  expect(screen.getByText('changed')).toBeTruthy(); // the edit survives the switch back
});

test('an empty field shows its placeholder and opens the textarea on click; a new ticket starts in edit mode', async () => {
  stub({ ...TICKET, body: '', update_text: '', next_steps: '', update_source: '', update_at: '' });
  const { unmount } = render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  fireEvent.click(screen.getByText('What should happen next. The Run button hands this to the agent.'));
  expect(screen.getByLabelText('Next steps').tagName).toBe('TEXTAREA');
  unmount();
  stub();
  render(<ToastProvider><TicketDrawer id={null} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.getByLabelText('Body').tagName).toBe('TEXTAREA');
  expect(screen.getByLabelText('Update').tagName).toBe('TEXTAREA');
  expect(screen.getByLabelText('Next steps').tagName).toBe('TEXTAREA');
});

test('saving an edited Body PATCHes it and the drawer returns to the rendered view', async () => {
  const calls = stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  fireEvent.click(screen.getByLabelText('Edit Body'));
  fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'new **body**' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7' && i.method === 'PATCH' && JSON.parse(i.body).body === 'new **body**')).toBe(true));
  await waitFor(() => expect(screen.queryByLabelText('Body')).toBeNull());
});

test('the rendered box is not a button; a new ticket focuses nothing, Edit focuses the textarea', async () => {
  stub({ ...TICKET, body: '## Scope' });
  const { unmount } = render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByLabelText('Body (click to edit)')).toBeNull();
  expect(screen.getByRole('heading', { name: 'Scope' }).closest('[role=button]')).toBeNull();
  fireEvent.click(screen.getByLabelText('Edit Body'));
  expect(document.activeElement).toBe(screen.getByLabelText('Body'));
  unmount();
  stub();
  render(<ToastProvider><TicketDrawer id={null} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(document.activeElement.tagName).not.toBe('TEXTAREA');
});

test('Escape in a field stops editing, keeps the text and does not close the drawer', async () => {
  stub({ ...TICKET, body: '## Scope' });
  const onClose = vi.fn();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={onClose} /></ToastProvider>);
  await screen.findByLabelText('Title');
  fireEvent.click(screen.getByRole('heading', { name: 'Scope' }));
  const body = screen.getByLabelText('Body');
  fireEvent.change(body, { target: { value: 'kept **text**' } });
  fireEvent.keyDown(body, { key: 'Escape' });
  expect(screen.queryByLabelText('Body')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByText('text').tagName).toBe('STRONG');
});

test('a click on a link in a rendered field does not open the editor', async () => {
  stub({ ...TICKET, body: '[x](https://a.b)' });
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  const link = screen.getByRole('link', { name: 'x' });
  link.addEventListener('click', (e) => e.preventDefault()); // jsdom: no navigation
  link.click();
  expect(screen.queryByLabelText('Body')).toBeNull();
});

function stubLinks() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url) === '/api/tickets/7/links') return ok([{ id: 1, ticket_id: 7, kind: 'doc', ref: 'https://docs.google.com/d/1', label: 'Design doc', state: '', detail: {}, source: 'you', checked_at: '' }]);
    if (String(url).endsWith('/thread')) return ok({ comments: [], runs: [], active_run_id: null });
    return ok(TICKET);
  }));
  return calls;
}

test('an existing ticket has Thread, Details and Links tabs; Links lists the ticket links and hides Save', async () => {
  stubLinks();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.getAllByRole('tab').map((x) => x.textContent)).toEqual(['Thread', 'Details', 'Links']);
  fireEvent.click(screen.getByRole('tab', { name: 'Links' }));
  expect(await screen.findByText('Design doc')).toBeTruthy();
  expect(screen.queryByText('Save')).toBeNull();
});

test('initialTab links opens the Links tab straight away', async () => {
  stubLinks();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} initialTab="links" onClose={() => {}} /></ToastProvider>);
  expect(await screen.findByText('Design doc')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Links' }).getAttribute('aria-selected')).toBe('true');
});

test('a new ticket has no tabs and so no Links tab', async () => {
  stubLinks();
  render(<ToastProvider><TicketDrawer id={null} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByRole('tab', { name: 'Links' })).toBeNull();
});

test('a Done ticket has an Archive button; after it the drawer shows archived and offers Unarchive, and the edits in the form survive', async () => {
  const calls = [];
  let current = { ...TICKET, status: 'done' };
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.method || 'GET']);
    if (init.method === 'POST' && String(url) === '/api/tickets/7/archive') { current = { ...current, archived: true, archived_at: '2026-11-25 10:00:00' }; return ok(current); }
    if (init.method === 'POST' && String(url) === '/api/tickets/7/unarchive') { current = { ...current, archived: false, archived_at: '' }; return ok(current); }
    return ok(current);
  }));
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  const title = await screen.findByLabelText('Title');
  fireEvent.change(title, { target: { value: 'Half-edited title' } });
  expect(screen.queryByRole('button', { name: 'Unarchive' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Unarchive' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy());
  expect(calls).toContainEqual(['/api/tickets/7/archive', 'POST']);
  expect(calls).toContainEqual(['/api/tickets/7/unarchive', 'POST']);
  expect(screen.getByLabelText('Title').value).toBe('Half-edited title');
});

test('an archived ticket shows an archived badge in the drawer; a ticket that is not Done, and a new ticket, have no Archive button', async () => {
  stub({ ...TICKET, status: 'done', archived: true, archived_at: '2026-11-25 10:00:00' });
  const first = render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.getByText('archived').getAttribute('title')).toBe('archived 2026-11-25 10:00:00 UTC');
  expect(screen.getByRole('button', { name: 'Unarchive' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  first.unmount();
  stub(); // backlog
  const second = render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  second.unmount();
  render(<ToastProvider><TicketDrawer id={null} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
});

test('the tabs are a vertical rail outside the scrolling content, so they stay in view', async () => {
  stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  const title = await screen.findByLabelText('Title');
  const tablist = screen.getByRole('tablist');
  expect(tablist.getAttribute('aria-orientation')).toBe('vertical');
  expect(tablist.closest('.overflow-auto')).toBeNull(); // the rail does not scroll away with the content
  expect(title.closest('.overflow-auto')).not.toBeNull(); // the content still scrolls on its own
});

test('Up and Down move between the tabs and wrap round', async () => {
  stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  const sel = () => screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true').textContent;
  expect(sel()).toBe('Details');
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Details' }), { key: 'ArrowDown' });
  expect(sel()).toBe('Links');
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Links' }), { key: 'ArrowDown' });
  expect(sel()).toBe('Thread'); // wraps to the first
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Thread' }), { key: 'ArrowUp' });
  expect(sel()).toBe('Links'); // and back to the last
});

test('only the selected tab is in the tab order', async () => {
  stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  const stops = screen.getAllByRole('tab').map((t) => [t.textContent, t.tabIndex]);
  expect(stops).toEqual([['Thread', -1], ['Details', 0], ['Links', -1]]);
});

test('a new ticket has no tab rail', async () => {
  stub();
  render(<ToastProvider><TicketDrawer id={null} defaultArea="home" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByRole('tablist')).toBeNull();
});

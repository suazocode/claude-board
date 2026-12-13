import { render, screen, fireEvent } from '@testing-library/react';
import Card from './Card.jsx';

const t = { id: 5, title: 'Fix it', area: 'work', priority: 2, status: 'backlog', jira_key: 'AC-12' };

test('a card with a Jira key links to the issue and the link does not open the drawer', () => {
  const onOpen = vi.fn();
  render(<Card ticket={t} onOpen={onOpen} />);
  const a = screen.getByText(/AC-12/).closest('a');
  expect(a.getAttribute('href')).toBe('https://accelins.atlassian.net/browse/AC-12');
  fireEvent.click(a);
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Fix it'));
  expect(onOpen).toHaveBeenCalledWith(5);
});

test('a Jira ticket shows its Jira status with the latest comment as the tooltip, a not-yours chip and a new chip', () => {
  render(<Card ticket={{ ...t, source: 'jira', jira_status: 'In Review', jira_comment: 'Looks good', jira_comment_by: 'Natalie', jira_assignee: 'Ben', jira_inbox: true }} onOpen={() => {}} />);
  expect(screen.getByText('In Review').getAttribute('title')).toBe('Natalie: Looks good');
  expect(screen.getByText('assigned to Ben').getAttribute('title')).toBe('assigned to someone else in Jira');
  expect(screen.getByText('new').className).toMatch(/border-accent/);
});

test('Jira chips stay away when the fields are empty, and a status without a comment says so', () => {
  const { container, unmount } = render(<Card ticket={{ ...t, jira_status: '', jira_assignee: '', jira_inbox: false }} onOpen={() => {}} />);
  expect(screen.queryByText(/assigned/)).toBeNull();
  expect(screen.queryByText('new')).toBeNull();
  expect(container.textContent).not.toMatch(/false|^0|0$/);
  unmount();
  render(<Card ticket={{ ...t, jira_status: 'To Do', jira_inbox: 0 }} onOpen={() => {}} />);
  expect(screen.getByText('To Do').getAttribute('title')).toBe('Jira status');
  expect(screen.queryByText('0')).toBeNull();
});

test('an unassigned Jira issue says so, a comment without an author never starts with a colon, and the lane hides the new chip', () => {
  const { unmount } = render(<Card ticket={{ ...t, jira_status: 'To Do', jira_comment: 'hi', jira_comment_by: '', jira_assignee: 'unassigned', jira_inbox: true }} onOpen={() => {}} inLane />);
  expect(screen.getByText('unassigned in Jira')).toBeTruthy();
  expect(screen.getByText('To Do').getAttribute('title')).toBe('comment: hi');
  expect(screen.queryByText('new')).toBeNull();
  unmount();
});

test('the Jira status tooltip shows the comment as plain text', () => {
  render(<Card ticket={{ ...t, jira_status: 'In Review', jira_comment: '**Looks** `good`', jira_comment_by: 'Natalie' }} onOpen={() => {}} />);
  expect(screen.getByText('In Review').closest('[title]').getAttribute('title')).toBe('Natalie: Looks good');
});

test('a parked ticket shows a watching badge; none without waiting watches', () => {
  const { unmount } = render(<Card ticket={{ ...t, watching: 2 }} onOpen={() => {}} />);
  expect(screen.getByText('watching')).toBeTruthy();
  unmount();
  render(<Card ticket={{ ...t, watching: 0 }} onOpen={() => {}} />);
  expect(screen.queryByText('watching')).toBeNull();
});

test('a card with links shows up to two chips, PR first, and a chip click does not open the drawer', () => {
  const onOpen = vi.fn();
  const links = [{ kind: 'test', ref: 'https://ci.example.com/1', label: '', state: 'fail' }, { kind: 'pr', ref: 'https://github.com/a/b/pull/9', label: 'Fix', state: 'merged' }, { kind: 'doc', ref: 'https://docs.google.com/d/1', label: '', state: '' }];
  render(<Card ticket={{ ...t, links }} onOpen={onOpen} />);
  expect(screen.getAllByTestId('link-chip').map((c) => c.textContent.replace('↗', ''))).toEqual(['PR merged', 'tests fail']);
  expect(screen.getByText('+1')).toBeTruthy();
  fireEvent.click(screen.getByText('PR merged'));
  expect(onOpen).not.toHaveBeenCalled();
});

test('a card without links shows no link chips', () => {
  render(<Card ticket={{ ...t, links: [] }} onOpen={() => {}} />);
  expect(screen.queryByTestId('link-chip')).toBeNull();
});

const doneT = { ...t, status: 'done' };

test('a Done card has an Archive button that sends its id and does not open the drawer', () => {
  const onOpen = vi.fn(), onArchive = vi.fn();
  render(<Card ticket={doneT} onOpen={onOpen} onArchive={onArchive} onUnarchive={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive Fix it' }));
  expect(onArchive).toHaveBeenCalledWith(5);
  expect(onOpen).not.toHaveBeenCalled();
});

test('Archive shows only on a Done card that is not archived, and only when the board passes a handler', () => {
  const { unmount } = render(<Card ticket={t} onOpen={() => {}} onArchive={() => {}} onUnarchive={() => {}} />); // backlog
  expect(screen.queryByRole('button', { name: 'Archive Fix it' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Unarchive Fix it' })).toBeNull();
  unmount();
  render(<Card ticket={doneT} onOpen={() => {}} />); // no handlers: a lane card, say
  expect(screen.queryByRole('button', { name: 'Archive Fix it' })).toBeNull();
});

test('pressing on the Archive button does not pick the card up', () => {
  render(<Card ticket={doneT} onOpen={() => {}} onArchive={() => {}} />);
  const card = screen.getByText('Fix it').closest('[draggable]');
  const button = screen.getByRole('button', { name: 'Archive Fix it' });
  expect(card.getAttribute('draggable')).toBe('true');
  fireEvent.mouseDown(button);
  expect(card.getAttribute('draggable')).toBe('false');
  fireEvent.mouseUp(button);
  expect(card.getAttribute('draggable')).toBe('true');
});

test('an archived card is dimmed, says so, cannot be dragged, and offers Unarchive instead of Archive', () => {
  const onOpen = vi.fn(), onUnarchive = vi.fn();
  render(<Card ticket={{ ...doneT, archived: true, archived_at: '2026-11-20 10:00:00' }} onOpen={onOpen} onArchive={() => {}} onUnarchive={onUnarchive} />);
  const card = screen.getByText('Fix it').closest('[draggable]');
  expect(card.className).toMatch(/opacity-60/);
  expect(card.getAttribute('draggable')).toBe('false');
  expect(screen.getByText('archived').getAttribute('title')).toBe('archived 2026-11-20 10:00:00 UTC');
  expect(screen.queryByRole('button', { name: 'Archive Fix it' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Unarchive Fix it' }));
  expect(onUnarchive).toHaveBeenCalledWith(5);
  expect(onOpen).not.toHaveBeenCalled();
});

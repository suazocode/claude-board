import { render, screen, fireEvent } from '@testing-library/react';
import TaskCard from './TaskCard.jsx';

const base = { id: 2, title: 'Buildings count', status: 'backlog', priority: 1, due_date: '2026-11-09', due_state: 'overdue', agent_name: 'Engineer', agent_emoji: '🛠', update_text: 'Draft PR opened.', next_steps: 'Take it out of draft', update_source: 'you', update_at: '2026-11-11 10:00:00', recap_structured: true, jira_key: 'AC-89751', running_run_id: null, last_run_at: '2026-11-11 09:00:00', last_run_cost: 0.41 };
const NOW = Date.parse('2026-11-11T12:00:00Z');
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => vi.useRealTimers());

test('shows due flag, meta, next steps with source, collapsed update, chips and buttons', () => {
  const onRun = vi.fn(); const onOpen = vi.fn();
  render(<TaskCard task={base} onOpen={onOpen} onRun={onRun} onStop={() => {}} />);
  expect(screen.getByText('Overdue 2d')).toBeTruthy();
  expect(screen.getByText(/🛠 Engineer · Backlog · last run 3h ago · \$0\.41/)).toBeTruthy();
  expect(screen.getByText('Take it out of draft')).toBeTruthy();
  expect(screen.getByText('you · 2h ago')).toBeTruthy();
  expect(screen.getByText(/▸ Update from you, 2h ago: Draft PR opened\./)).toBeTruthy();
  expect(screen.getByText('AC-89751')).toBeTruthy();
  fireEvent.click(screen.getByText('▶ Run'));
  expect(onRun).toHaveBeenCalledWith(2);
  fireEvent.click(screen.getByText('Open'));
  expect(onOpen).toHaveBeenCalledWith(2);
});

test('the Jira key chip links to the issue', () => {
  render(<TaskCard task={base} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  const a = screen.getByText('AC-89751').closest('a');
  expect(a.getAttribute('href')).toBe('https://accelins.atlassian.net/browse/AC-89751');
});

test('the update line expands and collapses', () => {
  render(<TaskCard task={{ ...base, update_text: 'Long update text.' }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  const btn = screen.getByText(/▸ Update from/);
  expect(btn.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(btn);
  expect(screen.getByText('Long update text.')).toBeTruthy();
  expect(screen.getByText(/▾ Update from you/)).toBeTruthy();
  expect(btn.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(btn);
  expect(screen.queryByText('Long update text.')).toBeNull();
  expect(btn.getAttribute('aria-expanded')).toBe('false');
});

test('due today, no next steps, unstructured flag, running state with Stop', () => {
  const onStop = vi.fn();
  render(<TaskCard task={{ ...base, due_state: 'today', next_steps: '', recap_structured: false, running_run_id: 9, update_source: 'claude' }} onOpen={() => {}} onRun={() => {}} onStop={onStop} />);
  expect(screen.getByText('Due today')).toBeTruthy();
  expect(screen.getByText('No next steps yet')).toBeTruthy();
  expect(screen.getByText('recap not structured')).toBeTruthy();
  expect(screen.getByText('running')).toBeTruthy();
  expect(screen.queryByText('▶ Run')).toBeNull();
  fireEvent.click(screen.getByText('Stop'));
  expect(onStop).toHaveBeenCalledWith(9);
});

test('never ran, no update', () => {
  render(<TaskCard task={{ ...base, due_state: 'none', update_text: '', next_steps: '', update_source: '', update_at: '', last_run_at: null, last_run_cost: null, agent_name: '' }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect(screen.getByText(/no agent · Backlog · never ran/)).toBeTruthy();
  expect(screen.queryByText(/Update from/)).toBeNull();
  expect(screen.queryByText(/Overdue|Due today/)).toBeNull();
});

test('next steps and the expanded update render markdown; the collapsed preview is plain', () => {
  const { container } = render(<TaskCard task={{ ...base, next_steps: '- **merge** it\n- release', update_text: '## Done\n\nPR `#934` is **green**.' }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect([...container.querySelectorAll('.md li')].map((li) => li.textContent)).toEqual(['merge it', 'release']);
  expect(container.querySelector('.md li strong').textContent).toBe('merge');
  expect(screen.getByText(/▸ Update from you, 2h ago: Done PR #934 is green\./)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  expect(screen.getByRole('heading', { level: 2, name: 'Done' })).toBeTruthy();
  expect(container.querySelector('.md code').textContent).toBe('#934');
});

test('whitespace-only next steps show the placeholder', () => {
  render(<TaskCard task={{ ...base, next_steps: '  \n' }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect(screen.getByText('No next steps yet')).toBeTruthy();
});

test('a parked task shows a watching badge', () => {
  const { unmount } = render(<TaskCard task={{ ...base, watching: 1 }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect(screen.getByText('watching')).toBeTruthy();
  unmount();
  render(<TaskCard task={{ ...base, watching: 0 }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect(screen.queryByText('watching')).toBeNull();
});

test('a task with links shows PR and test chips; none without', () => {
  const links = [{ kind: 'test', ref: 'https://ci.example.com/1', label: '', state: 'pass' }, { kind: 'pr', ref: 'https://github.com/a/b/pull/9', label: 'Fix', state: 'open' }];
  const { unmount } = render(<TaskCard task={{ ...base, links }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect(screen.getAllByTestId('link-chip').map((c) => c.textContent.replace('↗', ''))).toEqual(['PR open', 'tests pass']);
  unmount();
  render(<TaskCard task={{ ...base, links: [] }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect(screen.queryByTestId('link-chip')).toBeNull();
});

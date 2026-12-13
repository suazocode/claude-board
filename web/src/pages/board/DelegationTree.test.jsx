import { render, screen } from '@testing-library/react';
import DelegationTree from './DelegationTree.jsx';

const RUNS = [
  { id: 1, parent_run_id: null, depth: 0, agent_name: 'CEO', model: 'opus', status: 'done' },
  { id: 2, parent_run_id: 1, depth: 1, agent_name: 'Engineer', agent_emoji: '🛠️', model: 'sonnet', status: 'done', cost_usd: 0.03, task: 'Build it' },
  { id: 3, parent_run_id: 2, depth: 2, agent_name: 'Tester', model: 'haiku', status: 'failed', error: 'budget exceeded', task: 'Test it' },
  { id: 4, parent_run_id: 1, depth: 1, agent_name: 'Reviewer', model: 'opus', status: 'running', task: 'Review it' },
];
const COMMENTS = [
  { id: 10, author: 'claude', run_id: 2, body: 'Built, tests green' },
  { id: 11, author: 'system', run_id: 3, body: 'Run failed: budget exceeded' },
];

test('renders children nested under their parent with agent, model, status, cost, task and reply; done ones collapsed, others open', () => {
  render(<DelegationTree parentId={1} runs={RUNS} comments={COMMENTS} />);
  expect(screen.getByText(/🛠️ Engineer/)).toBeTruthy();
  expect(screen.getByText(/sonnet · done · \$0\.03/)).toBeTruthy();
  expect(screen.getByText(/haiku · failed/)).toBeTruthy();
  expect(screen.getByText(/opus · running/)).toBeTruthy();
  // a done child is collapsed: its task and reply sit inside a closed <details> (still in the DOM, so queryable)
  const eng = screen.getByText(/🛠️ Engineer/).closest('details');
  expect(eng.open).toBe(false);
  expect(screen.getByText('Build it')).toBeTruthy();
  expect(screen.getByText('Built, tests green')).toBeTruthy();
  // the failed grandchild sits inside Engineer's block and is open
  const tester = screen.getByText(/haiku · failed/).closest('details');
  expect(eng.contains(tester)).toBe(true);
  expect(tester.open).toBe(true);
  expect(screen.getByText('Run failed: budget exceeded')).toBeTruthy();
});

test('renders nothing when the run has no children', () => {
  const { container } = render(<DelegationTree parentId={3} runs={RUNS} comments={COMMENTS} />);
  expect(container.innerHTML).toBe('');
});

test('a child that flips from running to done on a reload stays open', () => {
  const run = (status) => [{ id: 4, parent_run_id: 1, depth: 1, agent_name: 'Reviewer', model: 'opus', status }];
  const { rerender } = render(<DelegationTree parentId={1} runs={run('running')} comments={[]} />);
  expect(screen.getByText(/opus · running/).closest('details').open).toBe(true);
  rerender(<DelegationTree parentId={1} runs={run('done')} comments={[{ id: 1, author: 'claude', run_id: 4, body: 'Reviewed' }]} />);
  expect(screen.getByText(/opus · done/).closest('details').open).toBe(true);
});

test('a delegated reply renders markdown', () => {
  const runs = [{ id: 4, parent_run_id: 1, depth: 1, agent_name: 'Reviewer', model: 'opus', status: 'done' }];
  render(<DelegationTree parentId={1} runs={runs} comments={[{ id: 1, author: 'claude', run_id: 4, body: '**done**' }]} />);
  expect(screen.getByText('done', { selector: 'strong' })).toBeTruthy();
});

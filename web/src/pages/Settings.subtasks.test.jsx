// web/src/pages/Settings.subtasks.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Settings from './Settings.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const S = { claude_bin: '', default_model: 'sonnet', git_root: '', watcher_sync: '0', run_budget_usd: '2', run_publish: '1', fable_requests: '1', subtask_proposals: '1', parallel_runs: '3', slack_source: 'auto', slack_claude_poll_min: '90', run_idle_min: '20', run_timeout_min: '240', delegate_max_depth: '3', delegate_max_children: '5', delegate_chain_budget_usd: '10', slack_poll_min: '2', slack_mention_days: '7', jira_base_url: 'https://accelins.atlassian.net', jira_email: '', jira_poll_min: '5' };
afterEach(() => vi.unstubAllGlobals());

test('the subtask checkbox and the runs-at-once number follow the settings and save', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (init.method === 'PATCH') return ok({ ...S, ...JSON.parse(init.body) });
    return ok(S);
  }));
  render(<ToastProvider><Settings /></ToastProvider>);
  const box = await screen.findByLabelText(/Let agents propose splitting a ticket into subtasks/);
  expect(box.checked).toBe(true);
  expect(screen.getByText(/Nothing is created until you click Create/)).toBeTruthy();
  const n = screen.getByLabelText(/Subtask runs at once/);
  expect(n.value).toBe('3');
  fireEvent.click(box);
  fireEvent.change(n, { target: { value: '5' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/settings' && i.method === 'PATCH' && JSON.parse(i.body).subtask_proposals === '0' && JSON.parse(i.body).parallel_runs === '5')).toBe(true));
});

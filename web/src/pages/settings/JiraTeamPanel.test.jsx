import { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import JiraTeamPanel from './JiraTeamPanel.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const TEAM = { id: '328245d5-fcf1-412d-a4b5-892a78dd15fc', name: 'PA&E- Platform Exposure' };
const SPRINTS = [{ id: 15117, name: 'PA&E Exposure - Sprint 113', state: 'active', start: '2026-10-27T13:16:02.417Z', end: '2026-11-10T13:16:54.000Z' }, { id: 15235, name: 'PA&E - Exposure - Sprint 114', state: 'future', start: '2026-11-02T23:00:00.000Z', end: '' }];
afterEach(() => vi.unstubAllGlobals());
let latest;
function Host({ initial }) { const [form, setForm] = useState(initial); latest = form; return <ToastProvider><JiraTeamPanel form={form} setForm={setForm} /></ToastProvider>; }
function stub(calls = []) {
  vi.stubGlobal('fetch', vi.fn((url) => { calls.push(String(url)); if (String(url) === '/api/jira/teams') return ok({ teams: [{ ...TEAM, count: 12 }, { id: '27e09dc2-559f-4e6d-9b7c-f0b0b0e80585', name: 'Templar', count: 1 }] }); return ok({ sprints: SPRINTS }); }));
  return calls;
}

test('pick a team from your own tickets, then follow several of its sprints; both land in the form as JSON', async () => {
  const calls = stub();
  render(<Host initial={{ jira_team: '', jira_sprints: '[]' }} />);
  expect(screen.getByText('not chosen')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Find my teams' }));
  fireEvent.change(await screen.findByLabelText('Choose your team'), { target: { value: TEAM.id } });
  expect(JSON.parse(latest.jira_team)).toEqual(TEAM);
  fireEvent.click(screen.getByRole('button', { name: 'Load sprints' }));
  fireEvent.click(await screen.findByLabelText(/Sprint 113/));
  fireEvent.click(screen.getByLabelText(/Sprint 114/));
  expect(JSON.parse(latest.jira_sprints)).toEqual([{ id: 15117, name: 'PA&E Exposure - Sprint 113' }, { id: 15235, name: 'PA&E - Exposure - Sprint 114' }]);
  fireEvent.click(screen.getByLabelText(/Sprint 113/)); // untick one
  expect(JSON.parse(latest.jira_sprints).map((s) => s.id)).toEqual([15235]);
  expect(calls).toContain(`/api/jira/sprints?team_id=${TEAM.id}`);
});

test('changing the team clears the followed sprints; a followed sprint that is no longer open stays listed', async () => {
  stub();
  render(<Host initial={{ jira_team: JSON.stringify(TEAM), jira_sprints: JSON.stringify([{ id: 99, name: 'Old sprint 99' }]) }} />);
  expect(screen.getByText('Old sprint 99')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Load sprints' }));
  await screen.findByLabelText(/Sprint 113/);
  expect(screen.getByText('followed, no longer open')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Change team' }));
  fireEvent.change(await screen.findByLabelText('Choose your team'), { target: { value: '27e09dc2-559f-4e6d-9b7c-f0b0b0e80585' } });
  await waitFor(() => expect(latest.jira_sprints).toBe('[]'));
});

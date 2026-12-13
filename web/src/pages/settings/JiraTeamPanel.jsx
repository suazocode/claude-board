import { useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';

const parseTeam = (s) => { try { const t = JSON.parse(s || ''); return t && t.id ? t : null; } catch { return null; } };
const parseSprints = (s) => { try { const l = JSON.parse(s || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
const day = (iso) => (iso ? String(iso).slice(0, 10) : '');

// Settings > Jira > Team and sprints. The team is picked from the teams on your own tickets; the sprints are the open
// sprints of that team, several can be followed. Both are saved with the page's Save button, as JSON in two settings.
export default function JiraTeamPanel({ form, setForm }) {
  const toast = useToast();
  const [teams, setTeams] = useState(null);
  const [sprints, setSprints] = useState(null);
  const [busy, setBusy] = useState(false);
  const team = parseTeam(form.jira_team);
  const followed = parseSprints(form.jira_sprints);
  const followedIds = new Set(followed.map((s) => s.id));
  const put = (k, v) => setForm((f) => ({ ...f, [k]: JSON.stringify(v) }));

  const findTeams = async () => {
    setBusy(true);
    try { setTeams((await api('GET', '/api/jira/teams')).teams); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const loadSprints = async () => {
    if (!team) return;
    setBusy(true);
    try { setSprints((await api('GET', `/api/jira/sprints?team_id=${encodeURIComponent(team.id)}`)).sprints); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const pickTeam = (id) => {
    const t = (teams || []).find((x) => x.id === id);
    if (!t) return;
    setForm((f) => ({ ...f, jira_team: JSON.stringify({ id: t.id, name: t.name }), jira_sprints: '[]' })); // sprints belong to the team
    setSprints(null);
  };
  const toggle = (s) => put('jira_sprints', followedIds.has(s.id) ? followed.filter((x) => x.id !== s.id) : [...followed, { id: s.id, name: s.name }]);

  return (
    <section aria-label="Team and sprints" className="mt-4">
      <h4 className="text-sm font-medium">Team and sprints</h4>
      <p className="mt-1 text-xs text-muted">Choose the team you are in, then the sprints to follow. Tickets show their sprint, and the board can be filtered by the sprints you follow. Press Save to keep the choice.</p>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <span>Team: <b>{team ? team.name : 'not chosen'}</b></span>
        <button type="button" className="btn" onClick={findTeams} disabled={busy}>{team ? 'Change team' : 'Find my teams'}</button>
        {teams && (
          <select aria-label="Choose your team" className="input w-auto" value="" onChange={(e) => pickTeam(e.target.value)}>
            <option value="">{teams.length ? 'Pick a team…' : 'No teams found on your tickets'}</option>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.count})</option>)}
          </select>
        )}
      </div>
      {team && (
        <div className="mt-3 text-xs">
          <div className="flex items-center gap-2">
            <span>Sprints followed: <b>{followed.length}</b></span>
            <button type="button" className="btn" onClick={loadSprints} disabled={busy}>{sprints ? 'Reload sprints' : 'Load sprints'}</button>
          </div>
          {followed.length > 0 && !sprints && <ul className="mt-1 list-disc pl-5 text-muted">{followed.map((s) => <li key={s.id}>{s.name}</li>)}</ul>}
          {sprints && (
            <ul className="mt-2 flex flex-col gap-1">
              {sprints.length === 0 && <li className="text-muted">No open sprints found for this team.</li>}
              {sprints.map((s) => (
                <li key={s.id}>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={followedIds.has(s.id)} onChange={() => toggle(s)} />
                    <span>{s.name}</span><span className="text-muted">{s.state}{s.start ? ` · ${day(s.start)}` : ''}{s.end ? ` to ${day(s.end)}` : ''}</span></label>
                </li>
              ))}
              {followed.filter((f) => !sprints.some((s) => s.id === f.id)).map((s) => (
                <li key={s.id}><label className="flex items-center gap-2"><input type="checkbox" checked onChange={() => toggle(s)} /><span>{s.name}</span><span className="text-muted">followed, no longer open</span></label></li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

import Field from '../../components/Field.jsx';
import ConnectClaude from './ConnectClaude.jsx';

export default function TeamsSetup({ form, set, ...rest }) {
  return (
    <>
      <p className="mt-2 text-xs text-muted">Teams is read through Claude's Microsoft 365 connection, which takes a work or school account and an administrator's approval. Mentions in channels are listed; chats are left out.</p>
      <ConnectClaude label="Teams" connector="Microsoft 365" refresh="/api/comms/teams/refresh" values={{ use_teams: '1' }} {...rest} />
      <div className="mt-2 grid grid-cols-2 gap-3">
        <Field id="s-teams-poll" label="Check every (minutes, 15–720)"><input id="s-teams-poll" type="number" min="15" max="720" step="15" className="input" value={form.comms_poll_min ?? ''} onChange={set('comms_poll_min')} /></Field>
        <Field id="s-teams-days" label="Look back (days, 1–30)"><input id="s-teams-days" type="number" min="1" max="30" step="1" className="input" value={form.comms_days ?? ''} onChange={set('comms_days')} /></Field>
      </div>
    </>
  );
}

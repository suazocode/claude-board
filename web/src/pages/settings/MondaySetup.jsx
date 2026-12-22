import { useState } from 'react';
import { api } from '../../api.js';
import Field from '../../components/Field.jsx';
import TokenLine from './TokenLine.jsx';

const parseBoards = (s) => { try { const l = JSON.parse(s || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };

// The token, the boards to follow, how often, and Save and sync.
export default function MondaySetup({ form, setForm, set, row, secret, loading, busy, act, save, toast }) {
  const [token, setToken] = useState('');
  const [boards, setBoards] = useState(null);
  const [find, setFind] = useState('');
  const followed = parseBoards(form.monday_boards);
  const ids = new Set(followed.map((b) => b.id));

  const connect = () => act(async () => {
    await api('PUT', '/api/secrets/monday_token', { token: token.trim() });
    setToken(''); toast('monday.com token saved');
    if (!row.on) await save({ use_monday: '1' });
    setBoards((await api('GET', '/api/monday/boards')).boards);
  });
  const loadBoards = () => act(async () => setBoards((await api('GET', '/api/monday/boards')).boards));
  const toggle = (b) => setForm((f) => ({ ...f, monday_boards: JSON.stringify(ids.has(b.id) ? followed.filter((x) => x.id !== b.id) : [...followed, { id: b.id, name: b.name }]) }));
  const sync = () => act(async () => {
    await save({ use_monday: '1', monday_boards: form.monday_boards || '[]' });
    const r = await api('POST', '/api/monday/sync');
    const x = r.last_result;
    toast(!r.configured ? 'monday.com: not set up yet (save a token and pick a board)' : r.last_error ? `monday.com: ${r.last_error}` : `monday.com: ${x?.created ?? 0} new, ${x?.updated ?? 0} updated, ${x?.moved ?? 0} moved`);
  });

  const q = find.trim().toLowerCase();
  const shown = [...followed.filter((f) => !(boards || []).some((b) => b.id === f.id)), ...(boards || [])].filter((b) => ids.has(b.id) || !q || `${b.name} ${b.workspace || ''}`.toLowerCase().includes(q));
  return (
    <>
      <p className="mt-2 text-xs text-muted">Your personal API token: in monday.com, click your picture, then Developers, then API token, then Show. It is stored in the macOS Keychain (on Windows, in a file only your Windows account can decrypt), never in the database, and only ever sent to api.monday.com. The board only reads from monday.com.</p>
      <TokenLine secret={secret} loading={loading} name={secret?.user?.name} label="monday.com" />
      <Field id="s-monday-token" label="monday.com API token">
        <div className="flex gap-2">
          <input id="s-monday-token" type="password" autoComplete="off" className="input font-mono text-xs" value={token} onChange={(e) => setToken(e.target.value)} />
          <button type="button" className="btn shrink-0" aria-label={secret?.set ? 'Save token for monday.com' : 'Connect monday.com with this token'} onClick={connect} disabled={busy || !token.trim()}>{secret?.set ? 'Save token' : 'Connect'}</button>
        </div>
      </Field>
      <h4 className="mt-4 text-sm font-medium">Boards to follow</h4>
      <p className="mt-1 text-xs text-muted">Items assigned to you on these boards (up to 20) arrive in the From monday.com lane. Subitems are not read.</p>
      <div className="mt-2 flex items-center gap-2 text-xs">
        <span>Following: <b>{followed.length}</b></span>
        <button type="button" className="btn" onClick={loadBoards} disabled={busy || !secret?.set}>{boards ? 'Reload boards' : 'Load my boards'}</button>
        {boards && boards.length > 10 && <input aria-label="Find a board" className="input w-48" placeholder="Find a board" value={find} onChange={(e) => setFind(e.target.value)} />}
      </div>
      {boards && boards.length === 0 && <p className="mt-2 text-xs text-muted">This token can see no boards.</p>}
      {shown.length > 0 && (
        <ul className="mt-2 flex max-h-60 flex-col gap-1 overflow-auto text-xs">
          {shown.map((b) => <li key={b.id}><label className="flex items-center gap-2"><input type="checkbox" checked={ids.has(b.id)} disabled={!ids.has(b.id) && followed.length >= 20} onChange={() => toggle(b)} /><span>{b.name || b.id}</span>{b.workspace && <span className="text-muted">{b.workspace}</span>}</label></li>)}
        </ul>
      )}
      <div className="grid grid-cols-2 items-end gap-3">
        <Field id="s-monday-poll" label="Check monday.com every (minutes, 1–60)"><input id="s-monday-poll" type="number" min="1" max="60" step="1" className="input" value={form.monday_poll_min ?? ''} onChange={set('monday_poll_min')} /></Field>
        <div className="pb-1"><button type="button" className="btn" aria-label="Save and sync monday.com" onClick={sync} disabled={busy}>Save and sync</button></div>
      </div>
      <p className="mt-1 text-xs text-muted">monday.com limits calls per day (200 on a free plan, 1,000 on Basic and Standard). A check is usually one to three calls, so 15 minutes fits every plan.</p>
    </>
  );
}

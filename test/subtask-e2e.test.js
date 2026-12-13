// test/subtask-e2e.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setSetting } from '../src/settings.js';
import { all, get, run } from '../src/db.js';
import { testApp, ended } from './helpers.js';
import { serve, reviewer } from './subtask-helpers.js';

const ITEMS = [{ title: 'Write the loader', body: 'Load it.', agent: 'Analytics Engineer', reason: 'Independent of the mart.' }, { title: 'Add the mart model', body: 'Build it.', agent: '', reason: 'Can run alongside.' }];
const ASK = `PROPOSE_SUBTASKS ${JSON.stringify(ITEMS)}`;

test('propose_subtasks end to end: a root run proposes, the ticket parks in In Review with a pending proposal, a comment and a notice', async () => {
  const { api, db, runner } = testApp();
  const notes = [];
  runner.notify = (n) => notes.push(n);
  const s = await serve({ api, runner, db, token: 'boardtok' });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Big job', area: 'work', agent_id: reviewer(db), status: 'in_progress' });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: ASK });
    await ended(runner, r.id);
    assert.match(get(db, 'SELECT result FROM runs WHERE id = ?', r.id).result, /^PROPOSED\. Proposal recorded\. End your turn with an UPDATE saying you are waiting for Chris to approve the split\./);
    const row = get(db, 'SELECT * FROM subtask_proposals WHERE ticket_id = ?', t.id);
    assert.deepEqual([row.status, row.run_id, row.agent_id], ['pending', r.id, reviewer(db)]);
    assert.deepEqual(JSON.parse(row.items).map((i) => [i.title, i.agent_id === null]), [['Write the loader', false], ['Add the mart model', true]]);
    assert.equal(get(db, 'SELECT status FROM tickets WHERE id = ?', t.id).status, 'in_review');
    const thread = await api('GET', `/api/tickets/${t.id}/thread`, {}, {});
    assert.ok(thread.comments.some((c) => c.author === 'system' && c.body.startsWith('Subtasks proposed by PR Reviewer (2):')));
    assert.deepEqual(notes.filter((n) => n.title === 'Subtask proposal').map((n) => [n.body, n.ticket_id]), [['Big job: PR Reviewer proposes 2 subtasks', t.id]]);
    // the tool is a run-token route: the board token does not open it
    const res = await fetch(`${s.base}/api/delegate/subtasks`, { method: 'POST', headers: { authorization: 'Bearer boardtok', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
  } finally { await s.close(); }
});

test('a delegated run is not offered the tool, so a manager owns the decision to split', async () => {
  const { api, db, runner } = testApp();
  const top = reviewer(db);
  run(db, "INSERT INTO agents (name, role, reports_to) VALUES ('Engineer', 'Builds it', ?)", top);
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Delegated', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `DELEGATE Engineer: ${ASK}` });
    await ended(runner, r.id);
    assert.equal(get(db, 'SELECT result FROM runs WHERE parent_run_id = ?', r.id).result, 'no propose_subtasks tool');
    assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 0);
  } finally { await s.close(); }
});

test('refused when switched off, on a subtask ticket and with a bad item; recorded once; refused while that one is pending', async () => {
  const { api, db, runner } = testApp();
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Gate', area: 'work', agent_id: reviewer(db) });
    const ask = async (id, line = ASK) => { const r = await api('POST', `/api/tickets/${id}/runs`, {}, { text: line }); await ended(runner, r.id); return get(db, 'SELECT result FROM runs WHERE id = ?', r.id).result; };
    setSetting(db, 'subtask_proposals', '0');
    assert.match(await ask(t.id), /^Could not propose\. propose_subtasks refused: Subtask proposals are switched off in Settings/);
    setSetting(db, 'subtask_proposals', '1');
    assert.match(await ask(t.id, `PROPOSE_SUBTASKS ${JSON.stringify([{ title: 'ab', reason: 'r' }])}`), /^Could not propose\. propose_subtasks refused: item 1: title must be 3 to 140/);
    assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 0);
    assert.match(await ask(t.id), /^PROPOSED\. Proposal recorded\./);
    assert.match(await ask(t.id), /^Could not propose\. propose_subtasks refused: this ticket already has a pending subtask proposal/);
    assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 1);
    const child = Number(run(db, 'INSERT INTO tickets (title, agent_id, parent_id) VALUES (?, ?, ?)', 'Child', reviewer(db), t.id).lastInsertRowid);
    assert.match(await ask(child), /^Could not propose\. propose_subtasks refused: this ticket is already a subtask/);
    assert.equal(all(db, 'SELECT id FROM subtask_proposals').length, 1);
  } finally { await s.close(); }
});

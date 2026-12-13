import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, all } from '../src/db.js';
import { parseRecap, applyRecap } from '../src/runner/recap.js';

test('parses the UPDATE / NEXT STEPS block', () => {
  const r = parseRecap('I fixed the join.\n\nUPDATE:\nPR #939 opened; CI runs the tests.\nNEXT STEPS:\n- take it out of draft\n- open the EA PR\n');
  assert.deepEqual(r, { update: 'PR #939 opened; CI runs the tests.', nextSteps: '- take it out of draft\n- open the EA PR', structured: true });
});

test('headings may be lowercase, bold or markdown headers, with or without the colon', () => {
  const r = parseRecap('**Update**:\nDone.\n**Next steps**:\nnone');
  assert.deepEqual(r, { update: 'Done.', nextSteps: '', structured: true });
});

test('missing headings: the last paragraph becomes the update, next steps are left alone', () => {
  const r = parseRecap('First paragraph.\n\nSecond paragraph, where it stands.\n');
  assert.deepEqual(r, { update: 'Second paragraph, where it stands.', nextSteps: null, structured: false });
});

test('headings in the wrong order or only one of them count as unstructured', () => {
  assert.equal(parseRecap('NEXT STEPS:\nx\nUPDATE:\ny').structured, false);
  assert.equal(parseRecap('UPDATE:\nonly this').structured, false);
});

test('empty text changes nothing', () => {
  assert.deepEqual(parseRecap('   \n'), { update: '', nextSteps: null, structured: false });
  assert.deepEqual(parseRecap(null), { update: '', nextSteps: null, structured: false });
});

test('the last-paragraph fallback is capped at 600 characters', () => {
  assert.equal(parseRecap('x'.repeat(700)).update.length, 600);
});

test('applyRecap writes the ticket and an event; unstructured keeps next_steps', () => {
  const db = new DatabaseSync(':memory:'); initDb(db);
  run(db, "INSERT INTO tickets (title, next_steps, update_source) VALUES ('t', 'keep me', 'you')");
  assert.equal(applyRecap(db, 1, 'Plain reply.').structured, false);
  let t = get(db, 'SELECT update_text, next_steps, update_source, recap_structured FROM tickets WHERE id = 1');
  assert.deepEqual({ ...t }, { update_text: 'Plain reply.', next_steps: 'keep me', update_source: 'claude', recap_structured: 0 });
  applyRecap(db, 1, 'UPDATE:\nnow\nNEXT STEPS:\nthen');
  t = get(db, 'SELECT update_text, next_steps, update_source, recap_structured, update_at FROM tickets WHERE id = 1');
  assert.deepEqual([t.update_text, t.next_steps, t.update_source, t.recap_structured], ['now', 'then', 'claude', 1]);
  assert.match(t.update_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.deepEqual(all(db, "SELECT detail FROM ticket_events WHERE kind = 'recap' ORDER BY id").map((e) => e.detail), ['claude: Plain reply.', 'claude: now']);
  assert.equal(applyRecap(db, 1, ''), null);
});

test('the last block wins when the reply contains the block twice', () => {
  const r = parseRecap('UPDATE:\nold\nNEXT STEPS:\nx\n\nUPDATE:\nnew\nNEXT STEPS:\ny');
  assert.deepEqual(r, { update: 'new', nextSteps: 'y', structured: true });
});

test('an earlier Update prose section does not capture the real block at the end', () => {
  const r = parseRecap('## Update\nsome prose about the work\n\nUPDATE:\nreal\nNEXT STEPS:\nnext');
  assert.deepEqual(r, { update: 'real', nextSteps: 'next', structured: true });
});

test('an empty structured block leaves the ticket and events alone', () => {
  const db = new DatabaseSync(':memory:'); initDb(db);
  run(db, "INSERT INTO tickets (title, update_text, next_steps, update_source) VALUES ('t', 'keep', 'keep too', 'you')");
  assert.equal(applyRecap(db, 1, 'UPDATE:\nNEXT STEPS:\nnone'), null);
  assert.deepEqual({ ...get(db, 'SELECT update_text, next_steps, update_source FROM tickets WHERE id = 1') }, { update_text: 'keep', next_steps: 'keep too', update_source: 'you' });
  assert.equal(all(db, "SELECT id FROM ticket_events WHERE kind = 'recap'").length, 0);
});

test('the fallback cut never leaves a trailing space', () => {
  const para = 'a'.repeat(599) + ' ' + 'b'.repeat(100);
  const r = parseRecap(para);
  assert.equal(r.update, 'a'.repeat(599));
});

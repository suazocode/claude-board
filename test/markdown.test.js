import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown, importMarkdown } from '../src/importers/markdown.js';
import { testApp } from './helpers.js';
import { all, get } from '../src/db.js';
import { archiveTicket } from '../src/archive.js';

const NOTE = `---
area: home
---
# Monday
- [ ] Book dentist #p1 due:2026-11-12
  call after 9
- [x] Water plants
## Shelfline
- [ ] Fix deduction CSV parser @shelfline-builder #work AC-123
TODO: read the gbrain readme
`;

test('parseMarkdown picks up todos, headings, markers and bodies', () => {
  const items = parseMarkdown(NOTE, { sourceName: 'daily.md' });
  assert.equal(items.length, 4);
  assert.deepEqual([items[0].title, items[0].priority, items[0].due_date, items[0].area, items[0].body, items[0].tags], ['Book dentist', 1, '2026-11-12', 'home', 'call after 9', ['Monday']]);
  assert.equal(items[1].status, 'done');
  assert.deepEqual([items[2].area, items[2].persona, items[2].jira_key, items[2].tags], ['work', 'shelfline-builder', 'AC-123', ['Shelfline']]);
  assert.equal(items[3].title, 'read the gbrain readme');
  assert.equal(items[3].source_ref, 'daily.md#10');
});

test('importMarkdown creates once and refreshes on re-import', () => {
  const { db } = testApp();
  const r1 = importMarkdown(db, NOTE, { sourceName: 'daily.md' });
  assert.deepEqual([r1.created, r1.updated], [4, 0]);
  const t = get(db, "SELECT t.*, a.name AS agent FROM tickets t LEFT JOIN agents a ON a.id = t.agent_id WHERE t.source_ref = 'daily.md#9'");
  assert.equal(t.agent, 'Shelfline Builder');
  const r2 = importMarkdown(db, NOTE.replace('- [ ] Book dentist', '- [x] Book dentist'), { sourceName: 'daily.md' });
  assert.deepEqual([r2.created, r2.updated], [0, 4]);
  assert.equal(get(db, "SELECT status FROM tickets WHERE source_ref = 'daily.md#5'").status, 'done');
  assert.equal(all(db, 'SELECT id FROM tickets').length, 4);
});

test('an archived Done ticket is found again by its source reference: no duplicate, and it stays archived', () => {
  const { db } = testApp();
  importMarkdown(db, NOTE, { sourceName: 'daily.md' });
  const done = get(db, "SELECT id FROM tickets WHERE title = 'Water plants'");
  archiveTicket(db, { runsOnTicket: () => [] }, done.id);
  const r = importMarkdown(db, NOTE, { sourceName: 'daily.md' });
  assert.deepEqual([r.created, r.updated], [0, 4]);
  assert.equal(all(db, 'SELECT id FROM tickets').length, 4);
  assert.notEqual(get(db, 'SELECT archived_at FROM tickets WHERE id = ?', done.id).archived_at, '');
});

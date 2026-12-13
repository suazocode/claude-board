import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as server from '../src/team/persona-template.js';
import * as web from '../web/src/lib/persona-template.js';

test('the five headings are fixed and in this order', () => {
  assert.deepEqual(server.HEADINGS, ['Mission', 'How you work', 'Hard rules', 'Done means', 'Hand-off']);
});

test('the template has each heading once, each followed by one guidance line in angle brackets', () => {
  const lines = server.TEMPLATE.trim().split('\n');
  assert.deepEqual(lines.filter((l) => l.startsWith('## ')).map((l) => l.slice(3)), server.HEADINGS);
  for (const h of server.HEADINGS) {
    const i = lines.indexOf(`## ${h}`);
    assert.match(lines[i + 1], /^<.+>$/);
  }
});

test('missingHeadings lists what the text lacks, ignores case and spacing, and wants a whole heading line', () => {
  assert.deepEqual(server.missingHeadings(''), server.HEADINGS);
  assert.deepEqual(server.missingHeadings(server.TEMPLATE), []);
  assert.deepEqual(server.missingHeadings('##   mission  \nx\n## HARD RULES\ny'), ['How you work', 'Done means', 'Hand-off']);
  assert.deepEqual(server.missingHeadings('Mission\n### Mission\nthe ## Mission here'), server.HEADINGS); // not a "## Heading" line
});

test('templateFor gives only the headings asked for', () => {
  assert.equal(server.templateFor(['Hard rules']), '## Hard rules\n<Things you never do.>\n');
  assert.equal(server.templateFor(), server.TEMPLATE);
});

test('the web copy is identical in behaviour and is a plain module (no imports)', () => {
  assert.deepEqual(web.HEADINGS, server.HEADINGS);
  assert.equal(web.TEMPLATE, server.TEMPLATE);
  assert.equal(web.templateFor(['Mission', 'Hand-off']), server.templateFor(['Mission', 'Hand-off']));
  for (const t of ['', '## Mission\nx', server.TEMPLATE, '##   hand-off']) assert.deepEqual(web.missingHeadings(t), server.missingHeadings(t));
  const src = fs.readFileSync(new URL('../web/src/lib/persona-template.js', import.meta.url), 'utf8');
  assert.ok(!/^\s*import\s/m.test(src));
});

test('a heading must sit on one line: "##" then a newline then the word does not count', () => {
  assert.deepEqual(server.missingHeadings('##\nMission\n##\nHow you work'), server.HEADINGS);
  assert.deepEqual(web.missingHeadings('##\nMission\n##\nHow you work'), server.HEADINGS);
});

test('withoutGuidance drops the angle-bracket guidance lines; an untouched template becomes blank; written text stays', () => {
  assert.equal(server.withoutGuidance(server.TEMPLATE), '');
  assert.equal(server.withoutGuidance(''), '');
  const half = `## Mission\nBuild it.\n\n${server.templateFor(['How you work', 'Hard rules'])}`;
  assert.equal(server.withoutGuidance(half), '## Mission\nBuild it.\n\n## How you work\n\n## Hard rules\n');
  assert.ok(!/[<>]/.test(server.withoutGuidance(half)));
  assert.equal(server.withoutGuidance('## Mission\n<Not a guidance line, written by hand.>'), '## Mission\n<Not a guidance line, written by hand.>');
  for (const t of ['', server.TEMPLATE, half, '  ## Mission\n<What you are for, in one or two sentences, and what you are not for.>  \n']) assert.equal(web.withoutGuidance(t), server.withoutGuidance(t));
});

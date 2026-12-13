import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToText } from '../src/jira/adf.js';

const p = (...content) => ({ type: 'paragraph', content });
const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });

test('paragraphs, marks, mentions, links and hard breaks', () => {
  const doc = { type: 'doc', version: 1, content: [
    p(t('Hello '), t('bold', [{ type: 'strong' }]), t(' '), { type: 'mention', attrs: { id: 'a1', text: '@Natalie Atkins' } }, { type: 'hardBreak' }, t('see '), t('the PR', [{ type: 'link', attrs: { href: 'https://x' } }])),
    p(t('Second.')),
  ] };
  assert.equal(adfToText(doc), 'Hello bold @Natalie Atkins\nsee the PR\n\nSecond.');
});

test('headings, lists, code blocks, quotes, rules and tables', () => {
  const doc = { type: 'doc', content: [
    { type: 'heading', attrs: { level: 2 }, content: [t('Scope')] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('one'))] }, { type: 'listItem', content: [p(t('two')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('nested'))] }] }] }] },
    { type: 'orderedList', content: [{ type: 'listItem', content: [p(t('first'))] }, { type: 'listItem', content: [p(t('second'))] }] },
    { type: 'codeBlock', attrs: { language: 'sql' }, content: [t('select 1;\nselect 2;')] },
    { type: 'blockquote', content: [p(t('quoted'))] },
    { type: 'rule' },
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [p(t('a'))] }, { type: 'tableHeader', content: [p(t('b'))] }] }, { type: 'tableRow', content: [{ type: 'tableCell', content: [p(t('1'))] }, { type: 'tableCell', content: [p(t('2'))] }] }] },
  ] };
  assert.equal(adfToText(doc), '## Scope\n\n- one\n- two\n  - nested\n\n1. first\n2. second\n\n```sql\nselect 1;\nselect 2;\n```\n\n> quoted\n\n---\n\n| a | b |\n| --- | --- |\n| 1 | 2 |');
});

test('unknown nodes fall back to their text; non-docs become strings', () => {
  assert.equal(adfToText({ type: 'doc', content: [{ type: 'panel', attrs: { panelType: 'info' }, content: [p(t('inside'))] }, { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm' } }] }] }), 'inside');
  assert.equal(adfToText(null), '');
  assert.equal(adfToText('plain string'), 'plain string');
  assert.equal(adfToText({ type: 'doc', content: [] }), '');
});

const doc = (...content) => ({ type: 'doc', content });
const li = (...content) => ({ type: 'listItem', content });

test('table cells escape pipes and an empty table emits nothing', () => {
  const cell = (...c) => ({ type: 'tableCell', content: c });
  const row = (...c) => ({ type: 'tableRow', content: c });
  assert.equal(adfToText(doc({ type: 'table', content: [row(cell(p(t('a|b'))), cell(p(t('c'))))] })), '| a\\|b | c |\n| --- | --- |');
  assert.equal(adfToText(doc({ type: 'table', content: [] })), '');
});

test('ordered lists honour their start number', () => {
  assert.equal(adfToText(doc({ type: 'orderedList', attrs: { order: 3 }, content: [li(p(t('c'))), li(p(t('d')))] })), '3. c\n4. d');
});

test('mentions always render with a leading @', () => {
  const m = (attrs) => adfToText(doc(p({ type: 'mention', attrs })));
  assert.equal(m({ id: 'a1', text: 'Natalie' }), '@Natalie');
  assert.equal(m({ id: 'a1', text: '@Natalie' }), '@Natalie');
  assert.equal(m({ id: 'a1' }), '@a1');
  assert.equal(m({}), '');
});

test('block and embed cards render their url', () => {
  assert.equal(adfToText(doc({ type: 'blockCard', attrs: { url: 'https://b' } }, { type: 'embedCard', attrs: { url: 'https://e' } })), 'https://b\n\nhttps://e');
});

test('dates render ISO and a bad timestamp never throws', () => {
  assert.equal(adfToText(doc(p({ type: 'date', attrs: { timestamp: '1700000000000' } }))), '2023-11-14');
  assert.equal(adfToText(doc(p(t('x'), { type: 'date', attrs: { timestamp: 'nope' } }, { type: 'date' }))), 'x');
});

test('the walker is total: null children and non-array content do not throw', () => {
  assert.equal(adfToText({ type: 'doc', content: [null, p(null, t('ok')), { type: 'bulletList', content: 'junk' }, { type: 'panel', content: 5 }] }), 'ok');
  assert.equal(adfToText({ type: 'doc', content: 'junk' }), '');
  assert.equal(adfToText(doc({ type: 'bulletList', content: [li(null, p(t('a')))] })), '- a');
});

test('multi-block list items indent their continuation lines', () => {
  const out = adfToText(doc({ type: 'bulletList', content: [li(p(t('one')), p(t('more')), { type: 'codeBlock', content: [t('a\nb')] }), li(), li(p(t('two')))] }));
  assert.equal(out, '- one\n  more\n  ```\n  a\n  b\n  ```\n- \n- two');
});

test('status, expand and task nodes', () => {
  assert.equal(adfToText(doc(p(t('now '), { type: 'status', attrs: { text: 'IN PROGRESS', color: 'blue' } }))), 'now IN PROGRESS');
  assert.equal(adfToText(doc({ type: 'expand', attrs: { title: 'Details' }, content: [p(t('body'))] })), '**Details**\n\nbody');
  assert.equal(adfToText(doc({ type: 'expand', content: [p(t('body'))] })), 'body');
  assert.equal(adfToText(doc({ type: 'taskList', content: [{ type: 'taskItem', attrs: { state: 'DONE' }, content: [t('done')] }, { type: 'taskItem', attrs: { state: 'TODO' }, content: [t('todo')] }] })), '[x] done\n[ ] todo');
});

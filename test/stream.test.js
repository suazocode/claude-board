import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLine, makeLineSplitter } from '../src/runner/stream.js';

test('parseLine maps the stream-json shapes we rely on and ignores the rest', () => {
  assert.deepEqual(parseLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1', model: 'claude-x' })), { kind: 'init', session_id: 's1', model: 'claude-x' });
  assert.deepEqual(parseLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } } })), { kind: 'text', text: 'Hi' });
  assert.deepEqual(parseLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Read' } } })), { kind: 'tool', name: 'Read' });
  assert.equal(parseLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{' } } })), null);
  assert.equal(parseLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'dup' }] } })), null);
  assert.equal(parseLine(JSON.stringify({ type: 'user', message: {} })), null);
  assert.deepEqual(parseLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done', total_cost_usd: 0.5, session_id: 's1' })), { kind: 'result', ok: true, text: 'done', cost_usd: 0.5, session_id: 's1', error: '' });
  assert.deepEqual(parseLine(JSON.stringify({ type: 'result', subtype: 'error_max_budget', is_error: true, result: 'over budget', session_id: 's1' })), { kind: 'result', ok: false, text: 'over budget', cost_usd: null, session_id: 's1', error: 'over budget' });
  assert.equal(parseLine('not json'), null);
  assert.equal(parseLine('42'), null);
});

test('makeLineSplitter reassembles lines across chunks', () => {
  const lines = [];
  const feed = makeLineSplitter((l) => lines.push(l));
  feed('{"a":1}\n{"b":'); feed('2}\n\n{"c":3}'); feed('\n');
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}', '{"c":3}']);
});

test('flush emits a trailing line with no newline', () => {
  const lines = [];
  const feed = makeLineSplitter((l) => lines.push(l));
  feed('{"a":1}');
  assert.deepEqual(lines, []);
  feed.flush();
  assert.deepEqual(lines, ['{"a":1}']);
});

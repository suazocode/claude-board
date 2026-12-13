// test/fable-setting.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setSetting } from '../src/settings.js';
import { testApp } from './helpers.js';

test('fable_requests defaults to on and takes only 0 or 1', async () => {
  const { api } = testApp();
  assert.equal((await api('GET', '/api/settings', {}, {})).fable_requests, '1');
  assert.equal((await api('PATCH', '/api/settings', {}, { fable_requests: '0' })).fable_requests, '0');
  assert.equal((await api('PATCH', '/api/settings', {}, { fable_requests: '1' })).fable_requests, '1');
  for (const bad of ['yes', '', '2', 'true']) await assert.rejects(api('PATCH', '/api/settings', {}, { fable_requests: bad }), /fable_requests must be 0 or 1/);
  assert.equal((await api('GET', '/api/settings', {}, {})).fable_requests, '1', 'a refused value changes nothing');
});

test('runner.fableOn needs the board listening and the setting on', () => {
  const { runner, db } = testApp();
  assert.equal(runner.fableOn(), false, 'no baseUrl yet: there is no tool to ask with');
  runner.baseUrl = 'http://127.0.0.1:1';
  assert.equal(runner.fableOn(), true);
  setSetting(db, 'fable_requests', '0');
  assert.equal(runner.fableOn(), false);
});

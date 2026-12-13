import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceFor, costOf } from '../src/usage/pricing.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

test('priceFor matches a model family exactly, with a date suffix or a [1m] tag', () => {
  assert.equal(priceFor('claude-opus-5-5').input, 4);
  assert.equal(priceFor('claude-opus-5-5-20260401').input, 4);
  assert.equal(priceFor('claude-fable-5-1').output, 50);
  assert.equal(priceFor('claude-haiku-5-5').cacheRead, 0.01);
  assert.equal(priceFor('claude-opus-5').input, 5); // not swallowed by claude-opus-5-5
  assert.equal(priceFor('claude-opus-5-5[1m]').input, 4); // the 1M context tag
  assert.equal(priceFor('claude-sonnet-4-20250514').input, 3);
  assert.equal(priceFor('claude-opus-4-9'), null); // an unknown point release is not claude-opus-4
  assert.equal(priceFor('claude-opus-5-1'), null);
  assert.equal(priceFor('claude-opus-5-5-preview'), null);
  assert.equal(priceFor('gpt-9'), null);
  assert.equal(priceFor(''), null);
});

test('costOf prices the four token kinds; cache writes at 1.25x (5m) and 2x (1h) input', () => {
  // opus 5.5: $4 in, $20 out, $0.20 cache read
  close(costOf('claude-opus-5-5', { input: 1_000_000, output: 0, cache_write_5m: 0, cache_write_1h: 0, cache_read: 0 }), 4);
  close(costOf('claude-opus-5-5', { input: 0, output: 1_000_000, cache_write_5m: 0, cache_write_1h: 0, cache_read: 0 }), 20);
  close(costOf('claude-opus-5-5', { input: 0, output: 0, cache_write_5m: 1_000_000, cache_write_1h: 0, cache_read: 0 }), 5);
  close(costOf('claude-opus-5-5', { input: 0, output: 0, cache_write_5m: 0, cache_write_1h: 1_000_000, cache_read: 0 }), 8);
  close(costOf('claude-opus-5-5', { input: 0, output: 0, cache_write_5m: 0, cache_write_1h: 0, cache_read: 1_000_000 }), 0.2);
  close(costOf('claude-fable-5-1', { input: 2, output: 838, cache_write_5m: 0, cache_write_1h: 30983, cache_read: 57350 }), 2 * 10e-6 + 838 * 50e-6 + 30983 * 20e-6 + 57350 * 1e-6);
  assert.equal(costOf('claude-unknown-9', { input: 1, output: 1, cache_write_5m: 0, cache_write_1h: 0, cache_read: 0 }), null);
});

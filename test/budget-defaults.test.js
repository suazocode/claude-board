// test/budget-defaults.test.js: a new board has no spend cap on a run or on a delegation chain, until Chris sets one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { getSettings, getSetting, setSetting } from '../src/settings.js';
import { buildArgs } from '../src/runner/args.js';
import { checkDelegation, childBudget } from '../src/runner/limits.js';
import { Runner } from '../src/runner/runner.js';

const runner = (db) => new Runner({ db, cfg: { workspaceRoot: '/tmp/x', mcpDir: '/tmp/x', delegatePollMs: 30 }, notify: () => {} });

test('the default run budget and chain budget are blank', () => {
  const db = openDb(':memory:');
  const s = getSettings(db);
  assert.equal(s.run_budget_usd, '');
  assert.equal(s.delegate_chain_budget_usd, '');
});

test('with no budget set, a run gets no cap and a chain is never refused for spend', () => {
  const db = openDb(':memory:');
  const r = runner(db);
  const cap = r.ownBudget({ budget_usd: null }, { max_budget_usd: null });
  assert.equal(cap, null);
  assert.equal(buildArgs({ model: 'sonnet', systemPrompt: '', tools: '', budgetUsd: cap, permissionMode: '', sessionId: '11111111-1111-4111-8111-111111111111' }).includes('--max-budget-usd'), false);
  const { chainBudget } = r.limits();
  assert.equal(chainBudget, 0);
  assert.equal(checkDelegation({ depth: 0, maxDepth: 3, children: 0, maxChildren: 5, chainCost: 500, chainBudget }), '');
  assert.equal(childBudget({ own: null, chainBudget, chainCost: 500 }), null);
});

test('a budget Chris sets is still used', () => {
  const db = openDb(':memory:');
  setSetting(db, 'run_budget_usd', '3');
  setSetting(db, 'delegate_chain_budget_usd', '9');
  const r = runner(db);
  assert.equal(r.ownBudget({ budget_usd: null }, { max_budget_usd: null }), 3);
  assert.equal(r.limits().chainBudget, 9);
  assert.equal(r.ownBudget({ budget_usd: 1 }, { max_budget_usd: null }), 1);
  assert.equal(getSetting(db, 'run_budget_usd'), '3');
});

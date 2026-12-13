import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDelegation, childBudget } from '../src/runner/limits.js';

const base = { depth: 0, maxDepth: 3, children: 0, maxChildren: 5, chainCost: 0, chainBudget: 10 };

test('depth: maxDepth counts levels including the root', () => {
  assert.equal(checkDelegation(base), '');
  assert.equal(checkDelegation({ ...base, depth: 1 }), '');            // grandchild would sit at depth 2 of 3 levels
  assert.match(checkDelegation({ ...base, depth: 2 }), /depth limit/);  // a 4th level
  assert.match(checkDelegation({ ...base, depth: 0, maxDepth: 1 }), /depth limit/);
});

test('children per run and delegation switched off', () => {
  assert.equal(checkDelegation({ ...base, children: 4 }), '');
  assert.match(checkDelegation({ ...base, children: 5 }), /already started 5/);
  assert.match(checkDelegation({ ...base, maxChildren: 0 }), /switched off/);
});

test('chain budget: refused once spend reaches the cap; 0 means no cap', () => {
  assert.equal(checkDelegation({ ...base, chainCost: 9.99 }), '');
  assert.match(checkDelegation({ ...base, chainCost: 10 }), /chain budget/);
  assert.equal(checkDelegation({ ...base, chainCost: 500, chainBudget: 0 }), '');
});

test('childBudget is the smaller of the child\'s own cap and what is left in the chain', () => {
  assert.equal(childBudget({ own: 2, chainBudget: 10, chainCost: 1 }), 2);
  assert.equal(childBudget({ own: 2, chainBudget: 10, chainCost: 9 }), 1);
  assert.equal(childBudget({ own: null, chainBudget: 10, chainCost: 9.5 }), 0.5);
  assert.equal(childBudget({ own: 0, chainBudget: 10, chainCost: 2 }), 8);     // own 0 = "no cap of its own"; the chain still caps it
  assert.equal(childBudget({ own: 3, chainBudget: 0, chainCost: 99 }), 3);     // no chain cap
  assert.equal(childBudget({ own: null, chainBudget: 0, chainCost: 0 }), null);
  assert.equal(childBudget({ own: 2, chainBudget: 10, chainCost: 9.995 }), 0.01); // never a zero or negative cap
});

// Pure delegation limits. `depth` is the caller's depth (root = 0); a child would sit at depth + 1.
// maxDepth counts levels including the root, so maxDepth 3 allows depths 0, 1 and 2.
export function checkDelegation({ depth, maxDepth, children, maxChildren, chainCost, chainBudget }) {
  if (!(maxChildren > 0)) return 'delegation is switched off (delegate_max_children is 0)';
  if (depth + 1 >= maxDepth) return `delegation depth limit reached (${maxDepth} level${maxDepth === 1 ? '' : 's'} including yours)`;
  if (children >= maxChildren) return `this run has already started ${maxChildren} delegated run${maxChildren === 1 ? '' : 's'}`;
  if (chainBudget > 0 && chainCost >= chainBudget) return `the chain budget of $${chainBudget} is used up ($${chainCost.toFixed(2)} so far)`;
  return '';
}

// The --max-budget-usd a child gets: its own cap (null/0 = none of its own) bounded by what the chain has left.
export function childBudget({ own, chainBudget, chainCost }) {
  const ownCap = own != null && own > 0 ? own : null;
  if (!(chainBudget > 0)) return ownCap;
  const left = Math.max(0.01, Math.round((chainBudget - chainCost) * 100) / 100);
  return ownCap == null ? left : Math.min(ownCap, left);
}

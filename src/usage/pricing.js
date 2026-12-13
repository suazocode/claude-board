// List prices per million tokens (Anthropic first-party API, 2026-11). Chris's Claude Code traffic is on a
// subscription, so the page calls the result "API-equivalent": what the same calls would cost at list price.
// Keys are model families; an id matches its family exactly, with a date suffix (claude-opus-5-5-20260401) or with
// Claude Code's context tag (claude-opus-5-5[1m]).
const PRICES = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-mythos-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-fable-5-1': { input: 10, output: 50, cacheRead: 1 },
  'claude-mythos-5-1': { input: 10, output: 50, cacheRead: 1 },
  'claude-fable-5': { input: 10, output: 50, cacheRead: 1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-7': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-6': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-1': { input: 15, output: 75, cacheRead: 1.5 },
  'claude-opus-4': { input: 15, output: 75, cacheRead: 1.5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
  'claude-sonnet-4-6': { input: 3, output: 15, cacheRead: 0.3 },
  'claude-sonnet-4-5': { input: 3, output: 15, cacheRead: 0.3 },
  'claude-sonnet-4': { input: 3, output: 15, cacheRead: 0.3 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
  'claude-haiku-4-5': { input: 1, output: 5, cacheRead: 0.1 },
};
const FAMILIES = Object.keys(PRICES);

// Strict on purpose: claude-opus-4-9 is not claude-opus-4, so an unknown release shows as unpriced, never mispriced.
const SUFFIX = /^(-\d{8})?(\[.*)?$/;
export function priceFor(model) {
  const m = String(model ?? '');
  const key = FAMILIES.find((k) => m.startsWith(k) && SUFFIX.test(m.slice(k.length)));
  return key ? PRICES[key] : null;
}

// The board's model aliases priced as the family each points at today, for the Fable approval card. Prices per million tokens.
const ALIAS_FAMILY = { fable: 'claude-fable-5-2', opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' };
export function listPrice(alias) {
  const p = PRICES[ALIAS_FAMILY[alias]];
  return p ? { model: alias, input: p.input, output: p.output } : null;
}

// Dollars for one call, or null when the model is not in the table (the page shows those tokens as unpriced).
export function costOf(model, u) {
  const p = priceFor(model);
  if (!p) return null;
  const per = (n, price) => (Number(n) || 0) * price / 1e6;
  return per(u.input, p.input) + per(u.output, p.output) + per(u.cache_write_5m, p.input * 1.25) + per(u.cache_write_1h, p.input * 2) + per(u.cache_read, p.cacheRead);
}

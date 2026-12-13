import { ago, elapsed } from './format.js';

test('ago renders a UTC sqlite timestamp relative to now', () => {
  const now = Date.parse('2026-11-11T12:00:00Z');
  expect(ago('2026-11-11 11:59:30', now)).toBe('just now');
  expect(ago('2026-11-11 11:20:00', now)).toBe('40m ago');
  expect(ago('2026-11-11 09:00:00', now)).toBe('3h ago');
  expect(ago('2026-11-09 09:00:00', now)).toBe('2d ago');
  expect(ago('', now)).toBe('');
});

test('ago floors hours and days', () => {
  const now = Date.parse('2026-11-11T12:00:00Z');
  expect(ago('2026-11-11 10:31:00', now)).toBe('1h ago'); // 89 min
  expect(ago('2026-11-10 00:00:00', now)).toBe('1d ago'); // 36 h
});

test('elapsed formats seconds and is blank for a non-number', () => {
  expect(elapsed(null)).toBe('');
  expect(elapsed(59)).toBe('59s');
  expect(elapsed(3725)).toBe('1h 2m');
});

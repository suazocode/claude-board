import { parseHash } from './router.js';

test('parses page and argument from the hash', () => {
    expect(parseHash('#board')).toEqual({ page: 'board', arg: '' });
  expect(parseHash('#board/42')).toEqual({ page: 'board', arg: '42' });
  expect(parseHash('#board/new')).toEqual({ page: 'board', arg: 'new' });
  expect(parseHash('#agents')).toEqual({ page: 'agents', arg: '' });
  expect(parseHash('#import')).toEqual({ page: 'import', arg: '' });
});

test('an empty hash is the home page', () => {
  expect(parseHash('')).toEqual({ page: 'home', arg: '' });
  expect(parseHash('#home')).toEqual({ page: 'home', arg: '' });
});

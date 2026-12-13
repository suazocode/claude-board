import { api, decideApi } from './api.js';

function ok(data) { return Promise.resolve({ ok: true, json: () => Promise.resolve(data) }); }

afterEach(() => { delete window.claudeBoard; vi.unstubAllGlobals(); });

test('adds the base url, bearer token and JSON body', async () => {
  window.claudeBoard = { baseUrl: 'http://127.0.0.1:4000', token: 'abc' };
  const fetchMock = vi.fn(() => ok({ id: 1 }));
  vi.stubGlobal('fetch', fetchMock);
  const out = await api('POST', '/api/tickets', { title: 'x' });
  expect(out).toEqual({ id: 1 });
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe('http://127.0.0.1:4000/api/tickets');
  expect(init.method).toBe('POST');
  expect(init.headers.authorization).toBe('Bearer abc');
  expect(init.headers['content-type']).toBe('application/json');
  expect(init.body).toBe('{"title":"x"}');
});

test('sends no auth header or body when there is no token or body', async () => {
  const fetchMock = vi.fn(() => ok([]));
  vi.stubGlobal('fetch', fetchMock);
  await api('GET', '/api/tickets');
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe('/api/tickets');
  expect(init.headers.authorization).toBeUndefined();
  expect(init.body).toBeUndefined();
  expect(init.headers['content-type']).toBeUndefined();
});

test('throws the server error message on a non-2xx response', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 400, statusText: 'Bad', json: () => Promise.resolve({ error: 'title is required' }) })));
  await expect(api('POST', '/api/tickets', {})).rejects.toMatchObject({ message: 'title is required', status: 400 });
});

test('falls back to statusText when the error body is not JSON', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 502, statusText: 'Bad Gateway', json: () => Promise.reject(new Error('nope')) })));
  await expect(api('GET', '/api/tickets')).rejects.toMatchObject({ message: 'Bad Gateway', status: 502 });
});

test('decideApi sends the decide secret from the app window, fetched once and kept', async () => {
  const secret = vi.fn(() => Promise.resolve('s3cret'));
  window.claudeBoard = { baseUrl: '', token: 'abc', decideSecret: secret };
  const fetchMock = vi.fn(() => ok({}));
  vi.stubGlobal('fetch', fetchMock);
  await decideApi('POST', '/api/model-requests/3/decide', { decision: 'deny' });
  await decideApi('POST', '/api/model-requests/3/decide', { decision: 'deny' });
  expect(fetchMock.mock.calls[0][1].headers['x-claude-board-decide']).toBe('s3cret');
  expect(fetchMock.mock.calls[1][1].headers['x-claude-board-decide']).toBe('s3cret');
  expect(fetchMock.mock.calls[0][1].headers.authorization).toBe('Bearer abc');
  expect(secret).toHaveBeenCalledTimes(1);
});

test('decideApi sends no decide header outside the app, and an ordinary api call never sends it', async () => {
  const fetchMock = vi.fn(() => ok({}));
  vi.stubGlobal('fetch', fetchMock);
  await decideApi('POST', '/api/model-requests/3/decide', { decision: 'deny' });
  expect(fetchMock.mock.calls[0][1].headers['x-claude-board-decide']).toBeUndefined();
  window.claudeBoard = { baseUrl: '', token: 'abc', decideSecret: () => Promise.resolve('s3cret') };
  await api('GET', '/api/tickets');
  expect(fetchMock.mock.calls[1][1].headers['x-claude-board-decide']).toBeUndefined();
});

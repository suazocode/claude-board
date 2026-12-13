import { renderHook, act } from '@testing-library/react';
import { useRunStream } from './useRunStream.js';

class FakeEventSource {
  static last = null;
  static CLOSED = 2;
  constructor(url) { this.readyState = 1; this.url = url; this.listeners = {}; this.closed = false; FakeEventSource.last = this; }
  addEventListener(kind, fn) { (this.listeners[kind] ||= []).push(fn); }
  emit(kind, data) { (this.listeners[kind] || []).forEach((fn) => fn({ data: JSON.stringify(data) })); }
  close() { this.closed = true; }
}
beforeEach(() => { vi.stubGlobal('EventSource', FakeEventSource); FakeEventSource.last = null; window.claudeBoard = { baseUrl: '', token: 'tok' }; });
afterEach(() => { vi.unstubAllGlobals(); delete window.claudeBoard; });

test('accumulates text, tools and the end state; closes on end; token goes in the query', () => {
  const { result } = renderHook(() => useRunStream(7));
  const es = FakeEventSource.last;
  expect(es.url).toBe('/api/runs/7/stream?token=tok');
  act(() => es.emit('text', { kind: 'text', text: 'Hel', replay: true }));
  act(() => es.emit('text', { kind: 'text', text: 'lo' }));
  act(() => es.emit('tool', { kind: 'tool', name: 'Read' }));
  expect(result.current).toMatchObject({ text: 'Hello', tools: ['Read'], status: 'running' });
  act(() => es.emit('end', { kind: 'end', status: 'done', cost_usd: 0.01 }));
  expect(result.current).toMatchObject({ status: 'done', cost_usd: 0.01 });
  expect(es.closed).toBe(true);
});

test('no run id means no stream', () => {
  const { result } = renderHook(() => useRunStream(null));
  expect(result.current.status).toBe(null);
  expect(FakeEventSource.last).toBe(null);
});

test('a lost stream marks the run failed', () => {
  const { result } = renderHook(() => useRunStream(7));
  const es = FakeEventSource.last;
  es.readyState = 2;
  act(() => es.onerror());
  expect(result.current).toMatchObject({ status: 'failed', error: 'stream lost' });
});

test('a replay after reconnect restates the text and resets the tool list', () => {
  const { result } = renderHook(() => useRunStream(7));
  const es = FakeEventSource.last;
  act(() => es.emit('text', { kind: 'text', text: 'Hel', replay: true }));
  act(() => es.emit('tool', { kind: 'tool', name: 'Read' }));
  act(() => es.emit('text', { kind: 'text', text: 'Hel', replay: true }));
  act(() => es.emit('tool', { kind: 'tool', name: 'Read' }));
  expect(result.current).toMatchObject({ text: 'Hel', tools: ['Read'] });
});

test('child events are kept per child id, latest status wins', () => {
  const { result } = renderHook(() => useRunStream(7));
  const es = FakeEventSource.last;
  act(() => es.emit('child', { kind: 'child', child: { id: 11, agent_name: 'Engineer', status: 'running' } }));
  act(() => es.emit('child', { kind: 'child', child: { id: 12, agent_name: 'Tester', status: 'running' } }));
  act(() => es.emit('child', { kind: 'child', child: { id: 11, agent_name: 'Engineer', status: 'done', cost_usd: 0.02 } }));
  expect(result.current.children).toEqual([{ id: 11, agent_name: 'Engineer', status: 'done', cost_usd: 0.02 }, { id: 12, agent_name: 'Tester', status: 'running' }]);
});

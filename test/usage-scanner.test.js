import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, get, all, run } from '../src/db.js';
import { UsageScanner } from '../src/usage/scanner.js';
import { usageReport } from '../src/usage/report.js';

const line = (o) => `${JSON.stringify(o)}\n`;
const call = ({ id = 'msg_1', req = 'req_1', ts = '2026-11-03T14:32:35.683Z', model = 'claude-opus-5-5', cwd = '/Users/chris/Developer/app', session = 'sess-1', usage = {} } = {}) => line({
  type: 'assistant', timestamp: ts, requestId: req, sessionId: session, cwd,
  message: { id, model, usage: { input_tokens: 2, cache_creation_input_tokens: 30, cache_read_input_tokens: 57, output_tokens: 8, cache_creation: { ephemeral_1h_input_tokens: 30, ephemeral_5m_input_tokens: 0 }, ...usage } },
});
const noise = line({ type: 'user', message: { role: 'user', content: 'hi' } }) + line({ type: 'progress' }) + 'not json at all\n' + line({ type: 'assistant', message: { id: 'msg_nousage', model: 'claude-opus-5-5' } });

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-board-usage-'));
  const proj = path.join(tmp, 'projects', '-Users-chris-Developer-app');
  fs.mkdirSync(proj, { recursive: true });
  const db = openDb(':memory:');
  return { tmp, proj, db, scanner: new UsageScanner({ db, root: tmp, log: () => {} }) };
}

test('one row per call: duplicates of a message are ignored, non-assistant and malformed lines skipped, cost priced', async () => {
  const { proj, db, scanner } = setup();
  const f = path.join(proj, 'a.jsonl');
  fs.writeFileSync(f, noise + call() + call() + call({ id: 'msg_2', req: 'req_2', model: 'claude-sonnet-5-5' }) + call({ id: 'msg_3', req: 'req_3', model: 'claude-made-up' }));
  await scanner.scan();
  const rows = all(db, 'SELECT * FROM claude_calls ORDER BY key').map((r) => ({ ...r }));
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.key), ['msg_1:req_1', 'msg_2:req_2', 'msg_3:req_3']);
  assert.equal(rows[0].input, 2); assert.equal(rows[0].cache_write_1h, 30); assert.equal(rows[0].cache_write_5m, 0); assert.equal(rows[0].cache_read, 57); assert.equal(rows[0].output, 8);
  assert.equal(rows[0].project, '/Users/chris/Developer/app'); assert.equal(rows[0].session_id, 'sess-1'); assert.equal(rows[0].file, f);
  assert.ok(rows[0].cost > 0); assert.equal(rows[2].cost, null);
  const s = scanner.summary();
  assert.equal(s.files, 1); assert.equal(s.calls, 3); assert.equal(s.scanning, false); assert.equal(s.last_error, ''); assert.match(s.last_scan_at, /^\d{4}-/);
  const uf = { ...get(db, 'SELECT * FROM usage_files WHERE path = ?', f) };
  assert.equal(uf.offset, fs.statSync(f).size);
});

test('day is the local date of the timestamp', async () => {
  const { proj, db, scanner } = setup();
  fs.writeFileSync(path.join(proj, 'a.jsonl'), call({ ts: '2026-11-03T23:30:00.000Z' }));
  await scanner.scan();
  const d = new Date('2026-11-03T23:30:00.000Z');
  const expect = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  assert.equal(get(db, 'SELECT day FROM claude_calls').day, expect);
});

test('a second scan reads only appended bytes and leaves a partial trailing line for later', async () => {
  const { proj, db, scanner } = setup();
  const f = path.join(proj, 'a.jsonl');
  fs.writeFileSync(f, call());
  await scanner.scan();
  const after1 = get(db, 'SELECT offset FROM usage_files WHERE path = ?', f).offset;
  const partial = call({ id: 'msg_9', req: 'req_9' }).slice(0, 40); // no newline yet
  fs.appendFileSync(f, call({ id: 'msg_2', req: 'req_2' }) + partial);
  await scanner.scan();
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 2);
  assert.equal(get(db, 'SELECT offset FROM usage_files WHERE path = ?', f).offset, fs.statSync(f).size - partial.length);
  assert.ok(get(db, 'SELECT offset FROM usage_files WHERE path = ?', f).offset > after1);
  fs.appendFileSync(f, call({ id: 'msg_9', req: 'req_9' }).slice(40)); // the rest of the line
  await scanner.scan();
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 3);
});

test('a file that shrank is re-read from the start and its old rows dropped', async () => {
  const { proj, db, scanner } = setup();
  const f = path.join(proj, 'a.jsonl');
  fs.writeFileSync(f, call() + call({ id: 'msg_2', req: 'req_2' }));
  await scanner.scan();
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 2);
  fs.writeFileSync(f, call({ id: 'msg_7', req: 'req_7' }));
  await scanner.scan();
  assert.deepEqual(all(db, 'SELECT key FROM claude_calls').map((r) => r.key), ['msg_7:req_7']);
  fs.writeFileSync(f, ''); // emptied
  await scanner.scan();
  assert.equal(get(db, 'SELECT COUNT(*) n FROM claude_calls').n, 0);
  assert.equal(get(db, 'SELECT offset FROM usage_files WHERE path = ?', f).offset, 0);
});

test('a deleted file keeps its rows; non-.jsonl files are ignored; a missing root is not an error', async () => {
  const { tmp, proj, db, scanner } = setup();
  const f = path.join(proj, 'a.jsonl');
  fs.writeFileSync(f, call());
  fs.writeFileSync(path.join(tmp, 'projects', 'stray.txt'), call({ id: 'msg_s', req: 'req_s' }));
  fs.writeFileSync(path.join(tmp, 'stray.jsonl'), call({ id: 'msg_o', req: 'req_o' })); // outside projects/
  fs.writeFileSync(path.join(proj, 'notes.txt'), call({ id: 'msg_t', req: 'req_t' }));
  await scanner.scan();
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 1);
  fs.unlinkSync(f); // Claude Code prunes old transcripts; the history stays
  await scanner.scan();
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 1);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM usage_files').n, 1);
  const empty = new UsageScanner({ db: openDb(':memory:'), root: path.join(tmp, 'nowhere'), log: () => {} });
  await empty.scan();
  assert.equal(empty.summary().last_error, '');
  assert.equal(empty.summary().files, 0);
});

test('every .jsonl under projects/ counts, at any depth (subagent transcripts too)', async () => {
  const { tmp, proj, db, scanner } = setup();
  const sub = path.join(proj, 'sess-1', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(proj, 'sess-1.jsonl'), call());
  fs.writeFileSync(path.join(sub, 'agent-1.jsonl'), call({ id: 'msg_a', req: 'req_a' }));
  fs.writeFileSync(path.join(tmp, 'projects', 'top.jsonl'), call({ id: 'msg_t', req: 'req_t' }));
  await scanner.scan();
  assert.deepEqual(all(db, 'SELECT key FROM claude_calls ORDER BY key').map((r) => r.key), ['msg_1:req_1', 'msg_a:req_a', 'msg_t:req_t']);
  assert.equal(scanner.summary().files, 3);
});

test('an unreadable projects dir keeps every row and reports the error', { skip: process.getuid?.() === 0 }, async () => {
  const { tmp, proj, db, scanner } = setup();
  fs.writeFileSync(path.join(proj, 'a.jsonl'), call());
  await scanner.scan();
  const dir = path.join(tmp, 'projects');
  fs.chmodSync(dir, 0o000);
  try { await scanner.scan(); } finally { fs.chmodSync(dir, 0o755); }
  assert.match(scanner.summary().last_error, /EACCES|EPERM/);
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 1);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM usage_files').n, 1);
});

test('an unreadable transcript is reported but the other files still scan', { skip: process.getuid?.() === 0 }, async () => {
  const { proj, db, scanner } = setup();
  const bad = path.join(proj, 'a.jsonl');
  fs.writeFileSync(bad, call());
  fs.writeFileSync(path.join(proj, 'b.jsonl'), call({ id: 'msg_b', req: 'req_b' }));
  fs.chmodSync(bad, 0o000);
  try { await scanner.scan(); } finally { fs.chmodSync(bad, 0o644); }
  assert.match(scanner.summary().last_error, /EACCES|EPERM/);
  assert.deepEqual(all(db, 'SELECT key FROM claude_calls').map((r) => r.key), ['msg_b:req_b']);
  await scanner.scan();
  assert.equal(scanner.summary().last_error, '');
  assert.equal(all(db, 'SELECT key FROM claude_calls').length, 2);
});

test('calls with no tokens (model <synthetic>) are skipped and never show as unpriced', async () => {
  const { proj, db, scanner } = setup();
  const zero = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0, cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 } };
  fs.writeFileSync(path.join(proj, 'a.jsonl'), call() + call({ id: 'msg_syn', req: '', model: '<synthetic>', usage: zero }));
  await scanner.scan();
  assert.deepEqual(all(db, 'SELECT key FROM claude_calls').map((r) => r.key), ['msg_1:req_1']);
  assert.deepEqual(usageReport(db, { days: 'all' }).claude.totals.unpriced_models, []);
});

test('a scan in flight holds no transaction: another writer can BEGIN/COMMIT meanwhile', async () => {
  const { proj, db, scanner } = setup();
  let big = '';
  for (let i = 0; i < 20000; i += 1) big += call({ id: `msg_${i}`, req: `req_${i}` });
  fs.writeFileSync(path.join(proj, 'a.jsonl'), big);
  const sub = path.join(proj, 's', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-1.jsonl'), big.split('msg_').join('sub_'));
  const p = scanner.scan(); // not awaited yet
  db.exec('BEGIN');
  run(db, "INSERT INTO settings (key, value) VALUES ('usage_probe', 'x')");
  db.exec('COMMIT');
  await p;
  assert.equal(scanner.summary().last_error, '');
  assert.equal(get(db, 'SELECT COUNT(*) n FROM claude_calls').n, 40000);
  assert.equal(get(db, "SELECT value FROM settings WHERE key = 'usage_probe'").value, 'x');
});

test('the offset is exact in bytes even when a line holds invalid UTF-8', async () => {
  const { proj, db, scanner } = setup();
  const f = path.join(proj, 'a.jsonl');
  const bytes = Buffer.concat([Buffer.from(call()), Buffer.from([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d, 0x0a]), Buffer.from(call({ id: 'msg_2', req: 'req_2' })), Buffer.from('{"partial')]);
  fs.writeFileSync(f, bytes);
  await scanner.scan();
  assert.equal(get(db, 'SELECT offset FROM usage_files WHERE path = ?', f).offset, bytes.length - '{"partial'.length);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM claude_calls').n, 2);
});

test('scan() while scanning returns the same promise; start() polls and stop() ends it', async () => {
  const { tmp, proj, db } = setup();
  fs.writeFileSync(path.join(proj, 'a.jsonl'), call());
  let ticks = 0;
  const scanner = new UsageScanner({ db, root: tmp, minuteMs: 5, log: () => {} });
  const orig = scanner.scan.bind(scanner);
  scanner.scan = () => { ticks += 1; return orig(); };
  const a = scanner.scan(); const b = scanner.scan();
  assert.equal(a, b);
  await a;
  scanner.start();
  await new Promise((r) => setTimeout(r, 60));
  scanner.stop();
  const seen = ticks;
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(seen >= 2, `polled ${seen}`);
  assert.equal(ticks, seen);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Share } from '../src/share.js';
import { resolveBinary } from '../src/runner/claude-bin.js';
import { initDb } from '../src/db.js';
import { seedStarter, seedOrgChart } from '../src/seed.js';
import { testApp } from './helpers.js';

const tmp = () => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cb-share-'));

test('a copy is a ditto zip of the .app in Downloads, revealed in Finder; the name carries version and chip', async () => {
  const dir = tmp(); const app = path.join(dir, 'Claude Board.app'); fs.mkdirSync(app);
  const downloads = path.join(dir, 'Downloads');
  const seen = []; let revealed = '';
  const exec = async (cmd, args) => { seen.push([cmd, args]); fs.writeFileSync(args[args.length - 1], 'zipdata'); return { stdout: '' }; };
  const s = new Share({ appPath: app, version: '1.2.3', downloads, exec, reveal: (p) => { revealed = p; }, arch: 'arm64' });
  assert.equal(s.info().packaged, true);
  const r = await s.build();
  assert.equal(r.file_name, 'Claude-Board-1.2.3-apple-silicon.zip');
  assert.equal(r.path, path.join(downloads, r.file_name));
  assert.equal(r.size_bytes, 7);
  assert.equal(revealed, r.path);
  assert.equal(seen[0][0], '/usr/bin/ditto');
  assert.deepEqual(seen[0][1].slice(0, 4), ['-c', '-k', '--sequesterRsrc', '--keepParent']);
  assert.equal(seen[0][1][4], app);
});

test('from source there is no app to copy: info says why and build is refused; two builds at once share one', async () => {
  const s = new Share({ appPath: '', version: '0.1.0' });
  assert.equal(s.info().packaged, false);
  assert.match(s.info().reason, /npm run dist/);
  await assert.rejects(s.build(), (e) => e.status === 400 && /npm run dist/.test(e.message));
  const dir = tmp(); const app = path.join(dir, 'X.app'); fs.mkdirSync(app);
  let calls = 0; let done;
  const slow = new Share({ appPath: app, version: '1', downloads: dir, reveal() {}, exec: (c, a) => new Promise((res) => { calls++; done = () => { fs.writeFileSync(a[a.length - 1], 'z'); res({}); }; }) });
  const a = slow.build(), b = slow.build();
  assert.equal(a, b);
  await new Promise((r) => setTimeout(r, 5)); done(); await a;
  assert.equal(calls, 1);
});

test('/api/share reports the state and /api/share/package maps a refusal to a 400', async () => {
  const { db, cfg, runner } = testApp();
  const { makeApi } = await import('../src/api.js');
  const api = makeApi({ db, cfg, runner, share: new Share({ appPath: '', version: '9.9.9' }) });
  assert.equal((await api('GET', '/api/share', {}, {})).version, '9.9.9');
  await assert.rejects(api('POST', '/api/share/package', {}, {}), (e) => e.status === 400 && /npm run dist/.test(e.message));
  const bare = makeApi({ db, cfg, runner });
  assert.equal((await bare('GET', '/api/share', {}, {})).packaged, false);
  await assert.rejects(bare('POST', '/api/share/package', {}, {}), /not available/);
});

test('resolveBinary keeps a saved path that exists, heals a missing or empty one with the newest bundled copy', () => {
  const dir = tmp(); const real = path.join(dir, 'claude'); fs.writeFileSync(real, '#!/bin/sh\n');
  const cands = () => [{ path: '/newest/claude' }, { path: '/older/claude' }];
  assert.equal(resolveBinary(real, cands), real);
  assert.equal(resolveBinary('/gone/2.1.1/claude', cands), '/newest/claude');
  assert.equal(resolveBinary('', cands), '/newest/claude');
  assert.equal(resolveBinary('/gone/claude', () => []), '/gone/claude'); // nothing found: report the saved path as before
});

test('the starter seed is one welcome ticket; the starter team still comes from the org chart', () => {
  const db = new DatabaseSync(':memory:'); initDb(db);
  assert.equal(seedStarter(db), 1);
  seedOrgChart(db);
  const names = db.prepare('SELECT name FROM agents ORDER BY id').all().map((r) => r.name);
  assert.deepEqual(names, ['Task Orchestrator', 'Architect', 'Engineer', 'QA', 'Reviewer']); // none of the author's own agents
  const t = db.prepare('SELECT title, status FROM tickets').all();
  assert.deepEqual(t.map((x) => x.title), ['Welcome: run your first task']);
});


import { spawn } from 'node:child_process'; import path from 'node:path';
import { testCfg, FAKE_CLAUDE } from './test/helpers.js'; import { openDb } from './src/db.js'; import { seedAgents } from './src/seed.js';
import { Runner } from './src/runner/runner.js'; import { resolveBinary } from './src/runner/claude-bin.js'; import { run, get } from './src/db.js';
const mk = (o) => { const cfg = { ...testCfg(), authRetryMs: [] }; const db = openDb(':memory:'); seedAgents(db); run(db, "INSERT INTO tickets (title) VALUES ('hello')"); return { db, r: new Runner({ db, cfg, ...o }) }; };
const end = (r, id) => new Promise((res) => r.on('event', (e) => { if (e.run_id === id && e.kind === 'end') res(e); }));
const keep = setInterval(() => {}, 1000); setTimeout(() => { console.log('TIMEOUT'); process.exit(1); }, 90000).unref();
{ const { db, r } = mk({ bin: resolveBinary('') }); const x = r.start({ ticketId: 1, agentId: 1, text: 'say hi' }); await end(r, x.id); console.log('real claude:', { ...get(db, 'SELECT status, error, exit_code FROM runs WHERE id = ?', x.id) }); }
{ const fake = (bin, a, o) => spawn(process.execPath, [FAKE_CLAUDE, ...a], o);
  const { db, r } = mk({ bin: process.execPath, spawnImpl: fake }); const x = r.start({ ticketId: 1, agentId: 1, text: 'RESULT=abc' }); await end(r, x.id); console.log('stand-in:', { ...get(db, 'SELECT status, error FROM runs WHERE id = ?', x.id) });
  process.env.FAKE_CLAUDE_MODE = 'slow'; const y = r.start({ ticketId: 1, agentId: 1, text: 'x' }); await new Promise((s) => r.on('event', (e) => e.run_id === y.id && e.kind === 'init' && s())); r.stop(y.id); await end(r, y.id); console.log('stopped:', { ...get(db, 'SELECT status, error FROM runs WHERE id = ?', y.id) }); }
clearInterval(keep); process.exit(0);

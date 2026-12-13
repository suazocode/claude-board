import fs from 'node:fs';
import path from 'node:path';
import { all, get, run, sqlNow } from '../db.js';
import { costOf } from './pricing.js';

const POLL_MIN = 5;
const pad = (n) => String(n).padStart(2, '0');
const localDay = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// One API call from a transcript line, or null. Claude Code writes an assistant message once per content block, all
// with the same message.id + requestId, so the key makes the duplicates collapse under INSERT OR IGNORE.
function callOf(obj, file) {
  if (!obj || obj.type !== 'assistant') return null;
  const m = obj.message; const u = m?.usage;
  if (!u || !m.id) return null;
  const cc = u.cache_creation || {};
  const h1 = Number(cc.ephemeral_1h_input_tokens) || 0;
  const m5 = cc.ephemeral_5m_input_tokens != null ? Number(cc.ephemeral_5m_input_tokens) || 0 : Math.max(0, (Number(u.cache_creation_input_tokens) || 0) - h1);
  const row = {
    key: `${m.id}:${obj.requestId || ''}`, file, ts: String(obj.timestamp || ''), day: localDay(obj.timestamp), model: String(m.model || ''),
    project: String(obj.cwd || ''), session_id: String(obj.sessionId || ''),
    input: Number(u.input_tokens) || 0, cache_write_5m: m5, cache_write_1h: h1, cache_read: Number(u.cache_read_input_tokens) || 0, output: Number(u.output_tokens) || 0,
  };
  // Claude Code writes "<synthetic>" assistant lines (no API call behind them) with all-zero usage: not a call.
  if (row.input + row.cache_write_5m + row.cache_write_1h + row.cache_read + row.output === 0) return null;
  row.cost = costOf(row.model, row);
  return row;
}

const INSERT = `INSERT OR IGNORE INTO claude_calls (key, file, ts, day, model, project, session_id, input, cache_write_5m, cache_write_1h, cache_read, output, cost)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

// Reads every *.jsonl under ~/.claude/projects (sessions at projects/<project>/<session>.jsonl, their subagents at
// projects/<project>/<session>/subagents/agent-<id>.jsonl) incrementally into claude_calls. Transcripts are append-only,
// so each file keeps the byte offset already parsed; a file that shrank is read again from 0. A file that disappears
// keeps its rows (Claude Code prunes old transcripts; the history should not go with them). One instance per server.
const CHUNK = 1 << 20;
const NL = 0x0a;
const yieldNow = () => new Promise((r) => setImmediate(r));

export class UsageScanner {
  constructor({ db, root, now = () => Date.now(), minuteMs = 60000, log = (...a) => console.error(...a) }) {
    this.db = db; this.root = root; this.now = now; this.minuteMs = minuteMs; this.log = log;
    this.scanning = null; this.lastScanAt = null; this.lastError = ''; this.timer = null; this.started = false; this.gen = 0;
  }

  summary() {
    return { scanning: !!this.scanning, files: get(this.db, 'SELECT COUNT(*) n FROM usage_files').n, calls: get(this.db, 'SELECT COUNT(*) n FROM claude_calls').n,
      last_scan_at: this.lastScanAt, last_error: this.lastError, root: path.join(this.root, 'projects') };
  }

  // Never rejects: errors land in last_error. A scan asked for while one runs gets the running one.
  scan() {
    if (this.scanning) return this.scanning;
    this.scanning = (async () => {
      try { await this.#scan(); this.lastError = ''; } catch (e) { this.lastError = String(e.message || e); this.log('usage scan failed', e); }
      finally { this.lastScanAt = sqlNow(this.now()); this.scanning = null; }
    })();
    return this.scanning;
  }

  start() {
    this.stop();
    this.started = true;
    const gen = ++this.gen;
    const tick = async () => {
      await this.scan();
      if (!this.started || gen !== this.gen) return;
      this.timer = setTimeout(tick, POLL_MIN * this.minuteMs);
      this.timer.unref?.();
    };
    tick();
  }
  stop() { this.started = false; if (this.timer) clearTimeout(this.timer); this.timer = null; this.gen += 1; }

  // Every .jsonl under projects/, any depth. A missing dir is no data (not an error); any other failure throws so the
  // scan reports it and nothing is touched.
  #files() {
    const dir = path.join(this.root, 'projects');
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true, recursive: true }); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    return entries.filter((d) => d.isFile() && d.name.endsWith('.jsonl')).map((d) => path.join(d.parentPath ?? d.path, d.name)).sort();
  }

  async #scan() {
    const files = this.#files();
    const known = new Map(all(this.db, 'SELECT path, size, mtime_ms, offset FROM usage_files').map((r) => [r.path, r]));
    let failed = null;
    for (const f of files) {
      await yieldNow(); // one file at a time, so the server keeps answering during the first long scan
      let st;
      try { st = fs.statSync(f); } catch { continue; }
      const k = known.get(f);
      let offset = k ? k.offset : 0;
      if (k && st.size === k.offset && Math.round(st.mtimeMs) === k.mtime_ms) continue; // nothing new
      const restart = !!k && st.size < k.offset; // rewritten or truncated: start again
      if (restart) offset = 0;
      try { offset = this.#read(f, offset, st.size, restart); } catch (e) { if (!e.code) throw e; failed ||= e; continue; } // one unreadable file must not stop the rest
      run(this.db, 'INSERT INTO usage_files (path, size, mtime_ms, offset, scanned_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, offset = excluded.offset, scanned_at = excluded.scanned_at',
        f, st.size, Math.round(st.mtimeMs), offset, sqlNow(this.now()));
    }
    if (failed) throw failed;
  }

  // Parses complete lines from `offset` up to `size` (what was stat'ed, so bytes appended mid-read wait for the next
  // scan); returns the byte offset just past the last newline, so a line still being written waits too. Synchronous on
  // purpose: the transaction never spans an await (other routes' writes cannot land inside it), and splitting the raw
  // bytes on \n keeps the offset exact whatever the encoding. Memory stays at one 1 MB buffer plus the longest line.
  // Lines are only JSON-parsed when they can be an assistant message.
  #read(f, offset, size, restart = false) {
    if (size <= offset && !restart) return offset;
    const ins = this.db.prepare(INSERT);
    const fd = fs.openSync(f, 'r');
    let consumed = offset;
    let carry = Buffer.alloc(0); // bytes of a line that runs past the current buffer
    this.db.exec('BEGIN');
    try {
      if (restart) run(this.db, 'DELETE FROM claude_calls WHERE file = ?', f);
      let pos = offset;
      const chunk = Buffer.allocUnsafe(CHUNK);
      while (pos < size) {
        const n = fs.readSync(fd, chunk, 0, Math.min(CHUNK, size - pos), pos);
        if (n <= 0) break;
        pos += n;
        const buf = carry.length ? Buffer.concat([carry, chunk.subarray(0, n)]) : chunk.subarray(0, n);
        let start = 0; let nl;
        while ((nl = buf.indexOf(NL, start)) >= 0) {
          const line = buf.toString('utf8', start, nl);
          consumed += nl - start + 1;
          start = nl + 1;
          if (!line.includes('"assistant"') || !line.includes('"usage"')) continue;
          let obj;
          try { obj = JSON.parse(line); } catch { continue; }
          const c = callOf(obj, f);
          if (c) ins.run(c.key, c.file, c.ts, c.day, c.model, c.project, c.session_id, c.input, c.cache_write_5m, c.cache_write_1h, c.cache_read, c.output, c.cost);
        }
        carry = Buffer.from(buf.subarray(start)); // copy: `chunk` is reused by the next read
      }
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; } finally { fs.closeSync(fd); }
    return consumed;
  }
}

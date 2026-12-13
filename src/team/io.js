// src/team/io.js
import fs from 'node:fs';
import path from 'node:path';

export function starterTeamText() { return fs.readFileSync(new URL('./starter.team.json', import.meta.url), 'utf8'); }

// Writes the file to `dir` as claude-board-team-YYYY-MM-DD.json (a number is added if that exists). 'wx' means it never overwrites.
export function saveTeamFile(file, { dir, reveal = () => {}, now = () => new Date() }) {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = now().toISOString().slice(0, 10);
  let dest;
  for (let n = 1; ; n++) {
    dest = path.join(dir, `claude-board-team-${stamp}${n > 1 ? ` (${n})` : ''}.json`);
    try { fs.writeFileSync(dest, `${JSON.stringify(file, null, 2)}\n`, { flag: 'wx' }); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  try { reveal(dest); } catch { /* showing it in Finder is a courtesy */ }
  return { path: dest, file_name: path.basename(dest), count: file.agents.length };
}

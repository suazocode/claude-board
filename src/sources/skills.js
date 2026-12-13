// Read-only scan of the skills Claude Code can see on this machine, so an agent's
// "allowed skills" list can be picked from real names rather than typed from memory.
import fs from 'node:fs';
import path from 'node:path';

function frontmatterDescription(file) {
  try {
    const head = fs.readFileSync(file, 'utf8').slice(0, 2000);
    const m = head.match(/^description:\s*["']?(.+?)["']?\s*$/m);
    return m ? m[1].slice(0, 200) : '';
  } catch { return ''; }
}

function walk(dir, depth, found) {
  if (depth < 0 || !fs.existsSync(dir)) return;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.name === 'SKILL.md') found.push(p);
    else if (e.isDirectory() || e.isSymbolicLink()) {
      let isDir = false;
      try { isDir = fs.statSync(p).isDirectory(); } catch { /* broken symlink */ }
      if (isDir && !e.name.startsWith('__')) walk(p, depth - 1, found);
    }
  }
}

export function scanSkills(claudeHome) {
  const skills = new Map();
  const add = (name, file) => { if (!skills.has(name)) skills.set(name, { name, description: frontmatterDescription(file), path: file, source: 'scan' }); };

  // ~/.claude/skills/<name>/SKILL.md (and symlinked skill folders)
  const found = [];
  walk(path.join(claudeHome, 'skills'), 4, found);
  for (const f of found) add(path.basename(path.dirname(f)), f);

  // ~/.claude/commands/<name>.md -> slash commands
  const cmds = path.join(claudeHome, 'commands');
  if (fs.existsSync(cmds)) for (const f of fs.readdirSync(cmds)) if (f.endsWith('.md')) add('/' + f.replace(/\.md$/, ''), path.join(cmds, f));

  // installed plugin skills: ~/.claude/plugins/cache/<marketplace>/<plugin>/**/skills/<skill>/SKILL.md
  const cache = path.join(claudeHome, 'plugins', 'cache');
  const pfound = [];
  walk(cache, 7, pfound);
  for (const f of pfound) {
    const rel = path.relative(cache, f).split(path.sep); // marketplace, plugin, ..., skills, skill, SKILL.md
    const plugin = rel[1] || rel[0];
    add(`${plugin}:${path.basename(path.dirname(f))}`, f);
  }
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function refreshSkills(db, claudeHome) {
  const list = scanSkills(claudeHome);
  const ins = db.prepare('INSERT INTO skills (name, description, path, source) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET description = excluded.description, path = excluded.path');
  for (const s of list) ins.run(s.name, s.description, s.path, s.source);
  return list.length;
}

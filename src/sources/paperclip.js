// Read-only: lifts agent definitions out of Paperclip's per-agent AGENTS.md files.
// Paperclip keeps the agent name/title in Postgres; on disk we only get the instructions,
// so the first markdown heading (or first sentence) becomes the agent name.
import fs from 'node:fs';
import path from 'node:path';

export function listPaperclipAgents(paperclipRoot) {
  const companies = path.join(paperclipRoot, 'companies');
  if (!fs.existsSync(companies)) return [];
  const out = [];
  for (const company of fs.readdirSync(companies)) {
    const agentsDir = path.join(companies, company, 'agents');
    if (!fs.existsSync(agentsDir)) continue;
    for (const agentId of fs.readdirSync(agentsDir)) {
      const file = path.join(agentsDir, agentId, 'instructions', 'AGENTS.md');
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, 'utf8');
      out.push({ company, agentId, file, ...parseAgentInstructions(text) });
    }
  }
  return out;
}

export function parseAgentInstructions(text) {
  const lines = text.split('\n');
  const heading = lines.find((l) => /^#\s+/.test(l));
  let name = heading ? heading.replace(/^#\s+/, '').trim() : '';
  if (!name) {
    const m = text.match(/You are the ([^.\n]+?)(?: for| of|\.|\n)/i);
    name = m ? m[1].replace(/\(.*?\)/g, '').trim() : 'Paperclip agent';
  }
  const roleLine = lines.find((l) => /^You are /i.test(l)) || '';
  const role = roleLine.replace(/^You are (the |an |a )?/i, '').split(/[.\n]/)[0].trim().slice(0, 140);
  return { name, role, system_prompt: text.trim() };
}

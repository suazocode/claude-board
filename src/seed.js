import { get, run, addEvent } from './db.js';
import { listPaperclipAgents } from './sources/paperclip.js';
import { refreshSkills } from './sources/skills.js';
import { syncWatcher } from './sources/watcher.js';
import { parseTeamFile, parentsFirst } from './team/file.js';
import { starterTeamText } from './team/io.js';

const SEED_AGENTS = [
  { name: 'Analytics Engineer', role: 'Builds and fixes dbt models in the data-domain repos', area: 'work', emoji: '🛠️', default_repo: 'data-domain-policy',
    skills: ['dbt:using-dbt-for-analytics-engineering', 'dbt:adding-dbt-unit-test', 'aedp-dbt-cloud:dbt', 'superpowers:test-driven-development', 'superpowers:using-git-worktrees'],
    system_prompt: 'You are the Analytics Engineer. Work in a git worktree, write or update unit tests, run SQLFluff on changed SQL, and report evidence (row counts, test results) not claims. Conventional commits with the Jira key.' },
  { name: 'PR Reviewer', role: 'Peer-reviews pull requests in the accelins repos', area: 'work', emoji: '🔍', default_repo: '',
    skills: ['aedp-peer-review:peer-review', 'modelling-review', 'superpowers:receiving-code-review'],
    system_prompt: 'You are the peer reviewer. Use the aedp-peer-review skill first. Block on missing tests, NULL fan-out and unverified evidence. Never post the review; hand it back as text for Chris to post.' },
  { name: 'Exposure SME', role: 'Answers questions about exposure data, GEN1/GEN2, EMCP and the marts', area: 'work', emoji: '📚', default_repo: 'data-domain-exposure-analytics',
    skills: ['dbt:answering-natural-language-questions-with-dbt', 'atlassian:search-company-knowledge'],
    system_prompt: 'You are the exposure data subject-matter expert. Answer from the repos, Confluence design pages and Snowflake, cite where each number came from, and say plainly when you are unsure.' },
  { name: 'Sprint Admin', role: 'Jira and sprint housekeeping, status updates, ticket writing', area: 'work', emoji: '📋', default_repo: '',
    skills: ['atlassian:generate-status-report', 'atlassian:triage-issue', 'slack:standup'],
    system_prompt: 'You keep Jira tidy. Write stories in Chris\'s template (title prefix, AC list), summarise sprint status with PR links, and never transition tickets without being asked.' },
  { name: 'EMCP App Dev', role: 'Works on the exposure control plane app (Node, Postgres, Replit)', area: 'work', emoji: '🧩', default_repo: 'exposure-control-plane-app',
    skills: ['superpowers:systematic-debugging', 'superpowers:test-driven-development', 'engineering:code-review'],
    system_prompt: 'You work on the EMCP app. Run jest with the emcp_test database URL (npm test wipes the default DB). Follow the tabbed-page pattern and the import skills in the repo.' },
  { name: 'Shelfline Builder', role: 'Builds the Shelfline Next.js side project', area: 'home', emoji: '🛒', default_repo: '',
    skills: ['superpowers:brainstorming', 'superpowers:writing-plans', 'design:ux-copy', 'superpowers:test-driven-development'],
    system_prompt: 'You build Shelfline, a Next.js app for small UK food brands reconciling retailer deductions. Keep the demo account working, seed data realistic, and ship clickable increments with a README.' },
  { name: 'Home Admin', role: 'Personal errands, research, summaries, learning notes', area: 'home', emoji: '🏠', default_repo: '',
    skills: ['anthropic-skills:docs', 'slack:summarize-channel'],
    system_prompt: 'You handle personal jobs for Chris: summarise links, draft messages, plan small projects. Plain English, lead with the answer, no business-speak.' },
  { name: 'Second Brain Librarian', role: 'Keeps notes, memory and daily logs tidy; turns repeated corrections into rules', area: 'both', emoji: '🧠', default_repo: '',
    skills: ['anthropic-skills:consolidate-memory'],
    system_prompt: 'You look after the memory folder and Obsidian vault. Merge duplicates, fix stale facts, propose new feedback notes from repeated corrections, and never delete without listing what goes.' },
];

const SEED_HOME_TICKETS = [
  { title: 'Compare kepano vault template with the Claude memory folder', body: 'From the X post on 2026-11-08. Steal conventions, do not migrate.', area: 'home', priority: 3, tags: ['second-brain'], agent: 'Second Brain Librarian' },
  { title: 'Try ai-memory for Claude Code to Codex handoff', body: 'github.com/akitaonrails/ai-memory. 30 minutes, decide keep or drop.', area: 'home', priority: 2, tags: ['second-brain', 'tooling'], agent: 'Second Brain Librarian' },
  { title: 'Shelfline: get the demo account onto a remote', body: 'Blocked until Chris is ready to go remote.', area: 'home', status: 'in_review', priority: 2, tags: ['shelfline'], agent: 'Shelfline Builder' },
];

export function seedAgents(db) {
  let n = 0;
  for (const p of SEED_AGENTS) {
    if (get(db, 'SELECT id FROM agents WHERE name = ?', p.name)) continue;
    run(db, 'INSERT INTO agents (name, role, area, system_prompt, skills, default_repo, emoji, source) VALUES (?,?,?,?,?,?,?,?)',
      p.name, p.role, p.area, p.system_prompt, JSON.stringify(p.skills), p.default_repo, p.emoji, 'seed');
    n++;
  }
  return n;
}

export function importPaperclipAgents(db, paperclipRoot) {
  let n = 0;
  for (const a of listPaperclipAgents(paperclipRoot)) {
    if (get(db, 'SELECT id FROM agents WHERE source_ref = ?', a.agentId)) continue;
    let name = `${a.name} (Paperclip)`;
    if (get(db, 'SELECT id FROM agents WHERE name = ?', name)) name = `${a.name} (Paperclip ${a.agentId.slice(0, 8)})`;
    run(db, 'INSERT INTO agents (name, role, area, system_prompt, skills, default_repo, emoji, source, source_ref, active) VALUES (?,?,?,?,?,?,?,?,?,?)',
      name, a.role, 'work', a.system_prompt, '[]', '', '📎', 'paperclip', a.agentId, 0);
    n++;
  }
  return n;
}

// What an installed copy gets on its first start, instead of the original author's own agents and tickets: just a welcome
// ticket. The starter team itself comes from seedOrgChart, which every start runs.
export function seedStarter(db) {
  run(db, "INSERT INTO tickets (title, body, area, status, priority, source, tags) VALUES (?, ?, 'home', 'backlog', 2, 'manual', ?)",
    'Welcome: run your first task',
    'This board hands work to Claude agents.\n\n- **Settings**: pick the Claude program (it is found automatically), set your git folder, and add your Jira and Slack tokens if you use them.\n- **Agents**: the Task Orchestrator directs, the Engineer, Architect, QA and Reviewer do the work. Edit them freely.\n- **This ticket**: open the Thread tab, write what you want, and press Run.', JSON.stringify(['welcome']));
  return 1;
}

// The starter org chart comes from src/team/starter.team.json (the same format a team export uses). Seeded once, gated by a settings marker,
// so renaming or deleting these is never undone.
export function seedOrgChart(db) {
  if (get(db, "SELECT 1 FROM settings WHERE key = 'org_chart_seeded'")) return 0;
  let n = 0;
  for (const a of parentsFirst(parseTeamFile(starterTeamText()).agents)) {
    if (get(db, 'SELECT id FROM agents WHERE name = ?', a.name)) continue;
    const parent = a.reports_to ? get(db, 'SELECT id FROM agents WHERE name = ?', a.reports_to) : null;
    run(db, 'INSERT INTO agents (name, role, area, system_prompt, skills, default_repo, emoji, source, default_model, reports_to, directs_only) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      a.name, a.role, a.area, a.persona, JSON.stringify(a.skills), '', a.emoji, 'seed', a.default_model, parent?.id ?? null, a.directs_only ? 1 : 0);
    n++;
  }
  run(db, "INSERT OR REPLACE INTO settings (key, value) VALUES ('org_chart_seeded', '1')");
  return n;
}

export function seedHomeTickets(db) {
  let n = 0;
  for (const t of SEED_HOME_TICKETS) {
    if (get(db, "SELECT id FROM tickets WHERE source = 'seed' AND title = ?", t.title)) continue;
    const agent = t.agent ? get(db, 'SELECT id FROM agents WHERE name = ?', t.agent) : null;
    const r = run(db, 'INSERT INTO tickets (title, body, area, status, priority, source, tags, agent_id) VALUES (?,?,?,?,?,?,?,?)',
      t.title, t.body, t.area, t.status || 'backlog', t.priority, 'seed', JSON.stringify(t.tags), agent?.id ?? null);
    addEvent(db, r.lastInsertRowid, 'created', 'seed example');
    n++;
  }
  return n;
}

export function seedAll(db, cfg) {
  return {
    agents: seedAgents(db),
    org_chart: seedOrgChart(db),
    paperclip_agents: importPaperclipAgents(db, cfg.paperclipRoot),
    skills: refreshSkills(db, cfg.claudeHome),
    watcher: syncWatcher(db, cfg.watcherState),
    home_tickets: seedHomeTickets(db),
  };
}

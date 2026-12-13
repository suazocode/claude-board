import { all, get, parseRow } from './db.js';
import { DEFAULT_MODEL } from './models.js';
import { getSetting } from './settings.js';

export function listAgents(db, { all: includeInactive = false } = {}) {
  return all(db, `SELECT a.*, (SELECT COUNT(*) FROM tickets t WHERE t.agent_id = a.id AND t.status <> 'done') AS open_tickets
    FROM agents a ${includeInactive ? '' : 'WHERE a.active = 1'} ORDER BY a.active DESC, a.name`).map(parseRow);
}

// Walks up reports_to until an agent names a model. The visited set makes a corrupt cycle finite.
export function resolveModel(db, agentId) {
  const seen = new Set();
  let id = agentId == null ? null : Number(agentId);
  while (id != null && !seen.has(id)) {
    seen.add(id);
    const a = get(db, 'SELECT default_model, reports_to FROM agents WHERE id = ?', id);
    if (!a) break;
    if (a.default_model) return a.default_model;
    id = a.reports_to;
  }
  return getSetting(db, 'default_model') || DEFAULT_MODEL;
}

// True when candidateId is ancestorId itself or sits anywhere below it. Used to refuse reports_to cycles.
export function isDescendant(db, ancestorId, candidateId) {
  ancestorId = Number(ancestorId);
  const seen = new Set();
  let id = candidateId == null ? null : Number(candidateId);
  while (id != null && !seen.has(id)) {
    if (id === ancestorId) return true;
    seen.add(id);
    id = get(db, 'SELECT reports_to FROM agents WHERE id = ?', id)?.reports_to ?? null;
  }
  return false;
}

export function agentTree(db) {
  const nodes = new Map(listAgents(db, { all: true }).map((a) => [a.id, { ...a, resolved_model: resolveModel(db, a.id), children: [] }]));
  const roots = [];
  for (const n of nodes.values()) {
    const parent = n.reports_to != null ? nodes.get(n.reports_to) : null;
    if (parent) parent.children.push(n); else roots.push(n);
  }
  // Agents in a corrupt reports_to cycle are unreachable from any root: promote one per cycle, detached from its parent so the tree stays finite.
  const reached = new Set();
  const mark = (n) => { if (reached.has(n.id)) return; reached.add(n.id); n.children.forEach(mark); };
  roots.forEach(mark);
  for (const n of nodes.values()) {
    if (reached.has(n.id)) continue;
    const parent = nodes.get(n.reports_to);
    if (parent) parent.children = parent.children.filter((c) => c !== n);
    roots.push(n);
    mark(n);
  }
  const sortTree = (list) => { list.sort((x, y) => Number(y.active) - Number(x.active) || x.name.localeCompare(y.name)); list.forEach((n) => sortTree(n.children)); };
  sortTree(roots);
  return roots;
}

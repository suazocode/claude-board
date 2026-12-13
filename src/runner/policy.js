import path from 'node:path';
import { MODELS, GATED_MODELS } from '../models.js';

// Everything that reaches the claude CLI from user-editable rows passes through here first.
export const TOOL_PATTERN = /^(mcp__)?[A-Za-z][\w-]*(\([^()\x00-\x1f\x7f]*\))?$/;
export const MAX_PROMPT_CHARS = 60000;
export const MAX_SYSTEM_PROMPT_CHARS = 20000;
export const PERMISSION_MODES = ['', 'acceptEdits', 'plan']; // bypassPermissions is deliberately not offered
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function checkTools(tools) {
  const list = tools || [];
  const bad = list.filter((t) => typeof t !== 'string' || t.startsWith('-') || !TOOL_PATTERN.test(t));
  if (bad.length) throw new Error(`allowed tool pattern not accepted: ${bad.map(String).join(', ')}`);
  return list;
}

export function checkModel(model, { allowGated = false } = {}) {
  if (!MODELS.includes(model) && !(allowGated && GATED_MODELS.includes(model))) throw new Error(`model not allowed: ${model}`);
  return model;
}

export function checkPermissionMode(mode) {
  const m = mode || '';
  if (!PERMISSION_MODES.includes(m)) throw new Error(`permission mode not allowed: ${mode}`);
  return m;
}

export function checkSessionId(id) {
  if (!UUID.test(String(id))) throw new Error('session id must be a v4 uuid');
  return id;
}

export function checkPrompt(prompt) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('prompt is empty');
  if (prompt.length > MAX_PROMPT_CHARS) throw new Error(`prompt is longer than ${MAX_PROMPT_CHARS} characters`);
  return prompt;
}

export function clampSystemPrompt(s) { return String(s || '').replace(/\0/g, '').slice(0, MAX_SYSTEM_PROMPT_CHARS); }

// True when p is root itself or sits below it (no prefix tricks: "git" vs "git-other").
function inside(p, root) {
  const rel = path.relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

// The folder a run executes in: an explicit ticket cwd (must be under the git root or the workspace root),
// else <gitRoot>/<repo>, else a per-ticket workspace folder.
export function resolveCwd({ cwd, repo, gitRoot, workspaceRoot, ticketId }) {
  if (!path.isAbsolute(gitRoot || '') || !path.isAbsolute(workspaceRoot || '')) throw new Error('git root and workspace root must be absolute paths');
  const git = path.resolve(gitRoot), ws = path.resolve(workspaceRoot);
  if (cwd) {
    const p = path.resolve(cwd);
    if (!inside(p, git) && !inside(p, ws)) throw new Error(`working directory must be under ${git} or ${ws}`);
    return p;
  }
  if (repo) {
    if (repo !== path.basename(repo) || repo.startsWith('.')) throw new Error('repo must be a folder name under the git root');
    return path.join(git, repo);
  }
  return path.join(ws, `ticket-${ticketId}`);
}

export function checkMcpConfig(file) {
  if (file == null || file === '') return '';
  if (typeof file !== 'string' || !path.isAbsolute(file) || !file.endsWith('.json')) throw new Error('mcp config must be an absolute .json path');
  return file;
}

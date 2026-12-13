import { checkTools, checkModel, checkPermissionMode, checkSessionId, clampSystemPrompt, checkMcpConfig } from './policy.js';
import { DELEGATE_TOOL, WAIT_TOOL, LINK_TOOL, FABLE_TOOL, SUBTASKS_TOOL } from './mcp-config.js';

// Builds the claude argv for one run. The prompt itself is written to stdin, never put on the command line,
// so argv has no free-text positional and --allowedTools (variadic) can safely go last.
// mcpConfig (a per-run file) attaches the board's tools: wait_for and link always, delegate when `delegate` is set.
// --strict-mcp-config is never added: every run, delegating or not, keeps the user's own connectors (Slack, Microsoft 365,
// Atlassian...) next to the board's tools. That is Chris's decision of 2026-11-25; the message rules in prompt.js cover what they may send.
// allowGated is set by the runner for one approved launch only (see runner.js); without it checkModel refuses gated models.
// fable (root runs only) also allows request_fable.
// subtasks (root runs only) also allows propose_subtasks.
export function buildArgs({ model, systemPrompt, tools, budgetUsd, permissionMode, sessionId, resume, mcpConfig = '', delegate = false, directsOnly = false, allowGated = false, fable = false, subtasks = false }) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', checkModel(model, { allowGated })];
  checkSessionId(sessionId);
  args.push(resume ? '--resume' : '--session-id', sessionId);
  if (directsOnly) args.push('--tools', ''); // no built-in tools at all (no Bash, Edit, Write, Read); MCP tools (the board's and the user's connectors) are not built-in and stay
  const persona = clampSystemPrompt(systemPrompt);
  if (persona) args.push(`--append-system-prompt=${persona}`); // "=" form: a value starting with "-" cannot be read as a flag
  if (Number.isFinite(+budgetUsd) && +budgetUsd > 0) args.push('--max-budget-usd', String(+budgetUsd));
  const pm = checkPermissionMode(permissionMode);
  if (pm) args.push('--permission-mode', pm);
  const mcp = checkMcpConfig(mcpConfig);
  if (mcp) args.push('--mcp-config', mcp);
  const t = [...checkTools(tools), ...(mcp && delegate ? [DELEGATE_TOOL] : []), ...(mcp ? [WAIT_TOOL, LINK_TOOL] : []), ...(mcp && fable ? [FABLE_TOOL] : []), ...(mcp && subtasks ? [SUBTASKS_TOOL] : [])];
  if (t.length) args.push('--allowedTools', ...t);
  return args;
}

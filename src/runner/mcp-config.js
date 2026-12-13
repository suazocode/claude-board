import fs from 'node:fs';
import path from 'node:path';

export const MCP_SERVER_NAME = 'board';
export const DELEGATE_TOOL = `mcp__${MCP_SERVER_NAME}__delegate`;
export const WAIT_TOOL = `mcp__${MCP_SERVER_NAME}__wait_for`;
export const LINK_TOOL = `mcp__${MCP_SERVER_NAME}__link`;
export const FABLE_TOOL = `mcp__${MCP_SERVER_NAME}__request_fable`;
export const SUBTASKS_TOOL = `mcp__${MCP_SERVER_NAME}__propose_subtasks`;

// One JSON file per run, read by claude through --mcp-config. The token inside lets its holder delegate as that run,
// read its children's replies, park the ticket on a watch and record links on it; the file is 0600 and removed when the run ends.
export function writeMcpConfig({ dir, name, serverScript, execPath, baseUrl, token, pollMs = 1500, maxMs }) {
  if (!/^[\w-]+$/.test(String(name))) throw new Error('mcp config name must be a plain token');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${name}.json`);
  const config = { mcpServers: { [MCP_SERVER_NAME]: {
    command: execPath, args: [serverScript],
    // ELECTRON_RUN_AS_NODE makes Electron's binary behave as plain node when the board runs inside the app; node ignores it.
    env: { ELECTRON_RUN_AS_NODE: '1', DELEGATE_URL: baseUrl, DELEGATE_TOKEN: token, DELEGATE_POLL_MS: String(pollMs), ...(maxMs ? { DELEGATE_MAX_MS: String(maxMs) } : {}),
      // A proxy-enabled Node (NODE_USE_ENV_PROXY) must never send loopback calls through a corporate proxy.
      NO_PROXY: '127.0.0.1,localhost' },
  } } };
  // Remove anything already at that path (a stale file or a planted symlink) so the mode applies to a fresh file.
  try { fs.unlinkSync(file); } catch { /* none */ }
  fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
  return file;
}

export function removeMcpConfig(file) {
  if (!file) return;
  try { fs.unlinkSync(file); } catch { /* already gone */ }
}

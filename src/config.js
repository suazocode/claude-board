import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
const readVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || ''; } catch { return ''; } };
const HOME = os.homedir();

export const config = {
  version: readVersion(),
  // Set by Electron for an installed app: the .app bundle, so Settings can zip it for a colleague.
  appPath: process.env.CLAUDE_BOARD_APP_PATH || '',
  // '1' for an installed app: a first start seeds the generic starter team, not the original author's own agents and tickets.
  starter: process.env.CLAUDE_BOARD_STARTER === '1',
  // PORT=0 means "any free port" (Electron uses this), so ?? not ||.
  port: Number(process.env.PORT ?? 3210),
  host: process.env.HOST || '127.0.0.1',
  // When set, every /api request must carry it (Authorization: Bearer <token> or ?token=). Electron sets one per launch.
  token: process.env.CLAUDE_BOARD_TOKEN || '',
  dbPath: process.env.CLAUDE_BOARD_DB || path.join(ROOT, 'data', 'board.db'),
  // Built React app. Served when the folder exists; otherwise /api only.
  webDist: process.env.CLAUDE_BOARD_WEB || path.join(ROOT, 'web', 'dist'),
  // Read-only sources. Nothing here is ever written to.
  watcherState: process.env.WATCHER_STATE || path.join(HOME, 'Developer', '.claude', 'slack-watcher', 'state.json'),
  paperclipRoot: process.env.PAPERCLIP_ROOT || path.join(HOME, '.paperclip', 'instances', 'default'),
  claudeHome: process.env.CLAUDE_HOME || path.join(HOME, '.claude'),
  gitRoot: process.env.WATCHER_GIT_ROOT || path.join(HOME, 'Developer', 'git'),
  // Runs for tickets with no repo get a folder of their own here (Electron points this at userData/workspaces).
  // Per-run MCP configs with delegation tokens; kept outside the git root and the workspaces so runs cannot read them with their file tools.
  mcpDir: process.env.CLAUDE_BOARD_MCP || path.join(ROOT, 'data', 'mcp'),
  workspaceRoot: process.env.CLAUDE_BOARD_WORKSPACES || path.join(ROOT, 'data', 'workspaces'),
};

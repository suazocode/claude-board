#!/usr/bin/env node
// The stdio MCP server that gives one claude run the board's tools: `wait_for` and `link` always, `delegate` when the run has
// reports. claude spawns it from the run's --mcp-config
// (see mcp-config.js); it talks to the board over loopback with the run's own token, never the board token.
// Transport: JSON-RPC 2.0, one JSON object per line. Zero dependencies. Exits when claude closes stdin.
import readline from 'node:readline';

const BASE = process.env.DELEGATE_URL || '';
const TOKEN = process.env.DELEGATE_TOKEN || '';
const POLL_MS = Math.max(20, Number(process.env.DELEGATE_POLL_MS) || 1500);
const MAX_MS = Number(process.env.DELEGATE_MAX_MS) || 3 * 3600 * 1000;
const MAX_POLL_FAILURES = 10;

// connection: close on every call: a kept-alive loopback socket costs ~470 ms on its next request after an idle gap (measured), a fresh one ~1 ms.
async function board(method, route, body) {
  const res = await fetch(BASE + route, { method, headers: { authorization: `Bearer ${TOKEN}`, connection: 'close', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `board answered ${res.status}`);
  if (data === null) throw new Error('board answered with a non-JSON body');
  return data;
}

let cached = null;
async function reports() { if (!cached) cached = await board('GET', '/api/delegate/reports'); return cached; }
// tools/list must not fail when the board cannot be asked: wait_for and link are listed regardless.
async function reportsOrNone() { try { return await reports(); } catch { return { reports: [] }; } }

const WAIT_DESCRIPTION = [
  'Park this ticket until something long finishes (a build, CI, a deploy) instead of waiting or polling in this session.',
  'First start the long job detached so it outlives this session, e.g. `nohup ./build.sh > build.log 2>&1 &`, and have it write a flag file or a final log line when it is done; or note the CI run or PR to watch.',
  'Then call wait_for with ONE check; the board runs it every every_seconds with no model and no tokens. When it passes (or after give_up_minutes) the board resumes this session with a message saying what finished.',
  'The check must be exactly one of these forms, nothing else is accepted: `file-exists PATH`; `file-missing PATH`; `file-contains PATH "TEXT"` (plain text in the last 1 MB, e.g. file-contains build.log "Completed successfully"); `pid-exited PID`; `gh-pr-checks 934 accelins/data-domain-policy` (done when no check is pending; the resume message says if one failed); `gh-run-done 123 accelins/data-domain-policy`. PATH must be inside the working folder or a temp folder.',
  'After calling it, END YOUR TURN at once with a short UPDATE and NEXT STEPS saying what you are waiting for. The board resumes you.',
].join(' ');

const WAIT_TOOL = {
  name: 'wait_for',
  description: WAIT_DESCRIPTION,
  inputSchema: {
    type: 'object',
    properties: {
      description: { type: 'string', description: 'What you are waiting for, in a few words (shown on the ticket)' },
      check: { type: 'string', description: 'One check, e.g. file-exists /tmp/build.done (see the tool description for the forms)' },
      every_seconds: { type: 'number', description: 'How often to run the check (default 120, 30 to 3600)' },
      give_up_minutes: { type: 'number', description: 'When to stop waiting and resume you anyway (default 480, at most 1440)' },
    },
    required: ['description', 'check'],
  },
};

const LINK_KINDS = ['pr', 'test', 'doc', 'file', 'url', 'jira'];
const LINK_TOOL = {
  name: 'link',
  description: [
    'Record a link on the ticket you are working on, so it shows on the board.',
    'Use it for a pull request you opened (kind "pr", ref the full URL) and for test results (kind "test", ref a URL or a short description such as "dbt build, 12 unit tests", label what ran, state the outcome: pass, fail or pending).',
    'Other kinds: doc (a document URL), file (an absolute path), url, jira (an issue key).',
    'state is for test links only: a pull request\'s state is read from GitHub. A link already on the ticket is returned, not duplicated.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: LINK_KINDS, description: 'What the link is' },
      ref: { type: 'string', description: 'The pull request URL, document URL, absolute file path, Jira key, or for a test a URL or short description' },
      label: { type: 'string', description: 'A short name (at most 200 characters), e.g. what the test ran' },
      state: { type: 'string', enum: ['pass', 'fail', 'pending'], description: 'Test links only: the outcome' },
    },
    required: ['kind', 'ref'],
  },
};

const FABLE_TOOL = {
  name: 'request_fable',
  description: [
    'Ask Chris to let you continue this ticket on Fable, the most capable and most expensive model (about 4 times the price of Sonnet).',
    'Use it only when your current model is not enough, and do not ask casually: say what you tried, why it will not do, and what Fable would change.',
    'Chris decides; nothing runs on Fable until he approves, and an approval covers one run only.',
    'After calling it, END YOUR TURN at once with a short UPDATE saying you are waiting for Chris to approve Fable. The board resumes this session with his answer.',
    'Only the agent running the ticket can ask; if a manager handed you a task, say in your reply that you think Fable is needed and let the manager decide.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: { reason: { type: 'string', description: 'Plain words, 20 to 1500 characters: what you tried, why your model will not do, what Fable would change' } },
    required: ['reason'],
  },
};

const SUBTASKS_TOOL = {
  name: 'propose_subtasks',
  description: [
    'Propose splitting this ticket into subtasks that other agents can work on side by side.',
    'Use it only when the ticket is big enough to be worth splitting. Chris approves the split and nothing is created until he does.',
    'Give 1 to 8 items. Each has a title (3 to 140 characters), a body (what to do and what done looks like, up to 4000 characters), optionally the name of the agent on the board who should do it, and a reason (one or two sentences on why it is its own subtask).',
    'After calling it, END YOUR TURN at once with a short UPDATE saying you are waiting for Chris to approve the split.',
    'Only the agent running the ticket can propose, and a subtask cannot be split again.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      items: {
        type: 'array', minItems: 1, maxItems: 8,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'A short title, 3 to 140 characters' },
            body: { type: 'string', description: 'What to do and what done looks like, up to 4000 characters' },
            agent: { type: 'string', description: 'The name of an agent on the board, or empty to let Chris choose' },
            reason: { type: 'string', description: 'One or two sentences, up to 400 characters' },
          },
          required: ['title', 'reason'],
        },
      },
    },
    required: ['items'],
  },
};

function toolDef({ reports: list }) {
  return {
    name: 'delegate',
    description: `Hand one task to one of your direct reports and wait for the reply. Reports: ${list.map((r) => `${r.name} (${r.role || 'no role'})`).join('; ') || 'none'}. The report cannot see this conversation, so put everything it needs in the task. The reply is returned as the tool result.`,
    inputSchema: {
      type: 'object',
      properties: { agent: { type: 'string', enum: list.map((r) => r.name), description: 'The report to hand the task to' }, task: { type: 'string', description: 'What to do, with the context the report needs' } },
      required: ['agent', 'task'],
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Unreachable extends Error {}
async function delegate({ agent, task }) {
  const started = await board('POST', '/api/delegate/runs', { agent, task }); // an error here is a refusal
  const deadline = Date.now() + MAX_MS;
  let failures = 0;
  for (;;) {
    if (Date.now() >= deadline) return { timedOut: true };
    await sleep(POLL_MS);
    try {
      const r = await board('GET', `/api/delegate/runs/${started.id}`);
      failures = 0;
      if (r.ended) return r;
    } catch (e) {
      if (++failures >= MAX_POLL_FAILURES) throw new Unreachable(e.message);
    }
  }
}

const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });
const rpcError = (code, message) => Object.assign(new Error(message), { code });

async function handle({ method, params = {} }) {
  if (method === 'initialize') return { protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'claude-board', version: '1.0.0' } };
  if (method === 'ping') return {};
  if (method === 'tools/list') { const r = await reportsOrNone(); return { tools: [...(r.reports.length ? [toolDef(r)] : []), WAIT_TOOL, LINK_TOOL, ...(r.caller?.depth === 0 ? [FABLE_TOOL, SUBTASKS_TOOL] : [])] }; } // only a root run (depth 0) may ask for Fable or propose subtasks
  if (method === 'tools/call' && params.name === 'wait_for') {
    const a = params.arguments || {};
    if (typeof a.description !== 'string' || !a.description.trim() || typeof a.check !== 'string' || !a.check.trim()) return text('wait_for needs a description and a check command', true);
    try {
      const r = await board('POST', '/api/delegate/watch', { description: a.description, check: a.check, every_seconds: a.every_seconds, give_up_minutes: a.give_up_minutes });
      return text(r.message || `Watching (watch #${r.id}). End your turn now.`);
    } catch (e) { return text(`wait_for refused: ${e.message}`, true); }
  }
  if (method === 'tools/call' && params.name === 'link') {
    const a = params.arguments || {};
    if (typeof a.ref !== 'string' || !a.ref.trim()) return text('link needs a ref: the URL, path, key or description to record', true);
    if (typeof a.kind !== 'string' || !LINK_KINDS.includes(a.kind)) return text(`link needs a kind: one of ${LINK_KINDS.join(', ')}`, true);
    try {
      const r = await board('POST', '/api/delegate/link', { kind: a.kind, ref: a.ref, label: a.label, state: a.state });
      return text(`${r.created ? 'Recorded' : 'Already on the ticket'}: ${r.kind} link ${r.ref}${r.label ? ` (${r.label})` : ''}${r.state ? `, state ${r.state}` : ''}.`);
    } catch (e) { return text(`link refused: ${e.message}`, true); }
  }
  if (method === 'tools/call' && params.name === 'request_fable') {
    const a = params.arguments || {};
    if (typeof a.reason !== 'string' || !a.reason.trim()) return text('request_fable needs a reason: what you tried, why your model will not do, and what Fable would change', true);
    try {
      const r = await board('POST', '/api/delegate/fable', { reason: a.reason });
      return text(r.message || 'Request recorded. End your turn now.');
    } catch (e) { return text(`request_fable refused: ${e.message}`, true); }
  }
  if (method === 'tools/call' && params.name === 'propose_subtasks') {
    const a = params.arguments || {};
    if (!Array.isArray(a.items) || !a.items.length) return text('propose_subtasks needs items: a list of 1 to 8 subtasks, each with a title, body, agent and reason', true);
    try {
      const r = await board('POST', '/api/delegate/subtasks', { items: a.items });
      return text(r.message || 'Proposal recorded. End your turn now.');
    } catch (e) { return text(`propose_subtasks refused: ${e.message}`, true); }
  }
  if (method === 'tools/call') {
    if (params.name !== 'delegate') throw rpcError(-32602, `unknown tool ${params.name}`);
    const { agent, task } = params.arguments || {};
    if (typeof agent !== 'string' || typeof task !== 'string' || !task.trim()) return text('delegate needs an agent name and a non-empty task', true);
    try {
      const r = await delegate({ agent, task });
      if (r.timedOut) return text(`delegation timed out waiting for ${agent}`, true);
      if (r.status === 'done') return text(r.result || '(no reply)');
      return text(`${agent} did not finish (${r.status}${r.error ? `: ${r.error}` : ''})${r.result ? `\n\nPartial output:\n${r.result}` : ''}`, true);
    } catch (e) {
      if (e instanceof Unreachable) return text(`could not reach the board to collect ${agent}'s reply (${e.message}); ${agent} may still be running`, true);
      return text(`delegation refused: ${e.message}`, true); }
  }
  throw rpcError(-32601, `method not found: ${method}`);
}

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); return; }
  if (msg.id === undefined) return; // a notification (e.g. notifications/initialized): nothing to answer
  try { out({ jsonrpc: '2.0', id: msg.id, result: await handle(msg) }); }
  catch (e) { out({ jsonrpc: '2.0', id: msg.id, error: { code: e.code || -32603, message: e.message } }); }
});
rl.on('close', () => process.exit(0));

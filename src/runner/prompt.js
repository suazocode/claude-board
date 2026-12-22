export const RECAP_INSTRUCTIONS = 'When you finish, end your reply with two sections, exactly these headings on their own lines:\nUPDATE:\n<two or three sentences on what you did and where it stands>\nNEXT STEPS:\n<a short list of what should happen next, or "none">';

const thread = (comments, resume) => (comments.length ? `${resume ? 'Added to the thread since your last run' : 'Recent thread'}:\n${comments.map((c) => `- ${c.author}: ${String(c.body).slice(0, 500)}`).join('\n')}\n` : '');
const reportsLine = (reports) => (reports?.length
  ? `You can delegate with the delegate tool to: ${reports.map((r) => (r.role ? `${r.name} (${r.role})` : r.name)).join(', ')}. Give one clear task per call with everything the report needs; its reply comes back as the tool result. Keep coordination and the final answer to yourself. If a report's reply starts with "PARKED:", do not wait or poll yourself: end your turn with an UPDATE saying the ticket is parked and on what; the board will resume you when the check passes.`
  : '');
// In first messages only: a resumed session already holds it, and the wait_for tool's own description says the same.
export const WAIT_LINE = 'If you must wait for something long (a build, CI, a deploy), do not poll in this session: start it detached and call the wait_for tool, then finish your turn.';
// First messages only, like WAIT_LINE: the link tool's own description says the same.
export const LINK_LINE = 'When you open a pull request or run tests, record it with the link tool.';
// First messages only, like LINK_LINE, and only when Settings allows Fable requests (runner.fableOn).
export const FABLE_LINE = 'If a task needs more capability than your model has, you may call request_fable with a plain reason. Chris decides; do not ask casually.';
// First messages only, like FABLE_LINE, and only when Settings allows proposals and the ticket is not itself a subtask (runner.subtasksOn).
export const SUBTASK_LINE = 'If this ticket is too big for one agent, you may call propose_subtasks to split it into parts that run side by side. Chris approves the split; do not use it for small tickets.';
const cwdLine = (cwd, scratch = false) => (!cwd ? '' : scratch
  ? `Working directory: ${cwd}. It is a scratch folder for this ticket (an empty git repository of its own): use it freely, no worktree needed.`
  : `Working directory: ${cwd}. If it is a git checkout, work in a git worktree on a branch, never in the main checkout; other tickets may be using it.`);
// What the ticket says now. Shown in full on a first message; on a resume only when Chris changed it (the session knows its own recap).
const WHO = { you: 'Chris', claude: 'Claude' }; // update_source as the agent should read it: "you" would be the agent
const lastUpdate = (t) => {
  const parts = [];
  if (t.update_text) parts.push(`Last update (${WHO[t.update_source || 'claude'] || t.update_source}${t.update_at ? `, ${String(t.update_at).slice(0, 16)}` : ''}):\n${t.update_text}`);
  if (t.next_steps) parts.push(`Next steps:\n${t.next_steps}`);
  return parts.length ? `${parts.join('\n')}\n` : '';
};
const NO_PUBLISH = 'Never push a branch, open a pull request or publish anything else from this task; prepare up to that step and report.';
// Settings > "Let agents push branches and open pull requests" (run_publish). On: the work is meant to leave the machine when the ticket
// calls for it. Messages (Slack, email, Teams) are not governed here: MESSAGE_RULES covers them whatever this setting says.
const MAY_PUBLISH = 'You may publish what the ticket calls for: push your branch and open a pull request. Never force-push, and never push to main, master or the default branch. Say what you published and give the links. If a tool or permission blocks a step, say what blocked it and give the exact command to run by hand.';
// A resumed session still holds its first message, which may carry the old ban, so say plainly that it is lifted.
const NOW_PUBLISH = `Publishing is allowed on this task now, and this replaces any earlier "never publish" rule. ${MAY_PUBLISH}`;

// The message rules go on every message the runner builds: first, resumed and delegated. A resumed session started before this rule
// existed would not hold it otherwise. "Told to send" means the ticket body or Chris's own text in the thread; an idea to send from the
// agent or from a manager agent is not an instruction. Root and resumed messages have an UPDATE section to hold the draft; a delegated
// run has none (its reply goes to the manager), so it gets its own wording.
const SIGNING_RULE = 'Never sign or tag a message as Claude or as an AI: no "— Claude", no "sent by Claude", no AI footer, no co-author lines in a message.';
export const MESSAGE_RULES = `${SIGNING_RULE} Send a Slack message, email or Teams message only when the ticket or Chris's own text tells you to send it; an idea of your own, or of a manager, to send is not an instruction. Otherwise write the draft in your UPDATE and ask Chris to confirm. If a send is blocked, put the message in your UPDATE and say what blocked it. This replaces any earlier permission to post to Slack.`;
export const CHILD_MESSAGE_RULES = (parentAgent) => `${SIGNING_RULE} Send a Slack message, email or Teams message only when your task says Chris asked for it to be sent; otherwise put the draft in your reply to ${parentAgent} and say it needs Chris's confirmation. If a send is blocked, put the message in your reply to ${parentAgent} and say what blocked it. This replaces any earlier permission to post to Slack.`;

// The first message of a session carries the whole ticket; later messages carry only what Chris typed (plus
// anything added to the thread in between), because the session already holds the context.
export function buildPrompt({ ticket, agent, text = '', resume = false, comments = [], cwd = '', reports = [], publish = false, scratch = false, fable = false, subtasks = false }) {
  const say = String(text ?? '').trim();
  const since = thread(comments, resume);
  if (resume) {
    const edited = ticket.update_source === 'you' ? lastUpdate(ticket) : '';
    return `${[edited, since, say || 'Carry on with the ticket.', reportsLine(reports), publish ? NOW_PUBLISH : '', MESSAGE_RULES].filter(Boolean).join('\n')}\n\n${RECAP_INSTRUCTIONS}`;
  }
  const skills = agent.skills?.length ? agent.skills.join(', ') : 'none listed';
  return [
    `# Ticket #${ticket.id}: ${ticket.title}`,
    ticket.body || '',
    '',
    lastUpdate(ticket),
    since,
    say ? `Chris says:\n${say}\n` : 'Implement this ticket.',
    '---',
    `Area: ${ticket.area}. Priority: ${ticket.priority}.${ticket.jira_key ? ` Jira: ${ticket.jira_key}.` : ''}${ticket.monday_url ? ` monday.com item: ${ticket.monday_url}` : ''}`,
    `You are ${agent.name}${agent.role ? ` (${agent.role})` : ''}. Skills you may use: ${skills}.`,
    cwdLine(cwd, scratch),
    reportsLine(reports),
    WAIT_LINE,
    LINK_LINE,
    fable ? FABLE_LINE : '',
    subtasks ? SUBTASK_LINE : '',
    publish ? MAY_PUBLISH : NO_PUBLISH,
    MESSAGE_RULES,
    RECAP_INSTRUCTIONS,
  ].filter((l) => l !== '').join('\n');
}

// A delegated run: one task from the parent agent, no recap sections (the reply goes back to the parent, not the ticket).
export function buildChildPrompt({ ticket, agent, parentAgent, task, cwd = '', reports = [], publish = false, scratch = false }) {
  const skills = agent.skills?.length ? agent.skills.join(', ') : 'none listed';
  return [
    `# Task from ${parentAgent} on ticket #${ticket.id}: ${ticket.title}`,
    String(task ?? '').trim(),
    '---',
    `${ticket.jira_key ? `Jira: ${ticket.jira_key}. ` : ''}${ticket.monday_url ? `monday.com item: ${ticket.monday_url} ` : ''}You are ${agent.name}${agent.role ? ` (${agent.role})` : ''}. Skills you may use: ${skills}.`,
    cwdLine(cwd, scratch),
    reportsLine(reports),
    WAIT_LINE,
    LINK_LINE,
    publish ? MAY_PUBLISH : NO_PUBLISH,
    CHILD_MESSAGE_RULES(parentAgent),
    `Reply with what you did, what you found and anything ${parentAgent} must decide. Be concrete: file paths, commands run, test output.`,
  ].filter((l) => l !== '').join('\n');
}

# Agent message rules and Slack always on — design

Date: 2026-11-25. Status: approved by Chris on 2026-11-25 (read in chat); spec waiting for review.

## What

Chris asked for three things in the app:

1. Slack is always enabled.
2. Agents never sign messages as Claude.
3. Agents always ask before sending a message unless they were told to send it.

## Rules the agent gets

One new line, `MESSAGE_RULES`, in `src/runner/prompt.js`, added to the first message, to resumed messages and to delegated-run messages (a resumed session started before this change would not hold it otherwise):

> Never sign or tag a message as Claude or as an AI: no "— Claude", no "sent by Claude", no AI footer, no co-author lines in a message. Send a Slack message, email or Teams message only when the ticket or Chris's text tells you to send it. Otherwise write the draft in your UPDATE and ask Chris to confirm.

"Instructed" means the ticket body, a thread message from Chris, or the task from a manager that quotes Chris. A manager's own idea to send is not an instruction.

## Slack always on

- **The inbox.** `slack_source` loses its `off` value. The Settings select drops the option; the API rejects `off`; a stored `off` is read as `auto` (no data migration needed, the getter normalises it). `auto`, `claude` and `token` stay.
- **Agent posting.** Today `run_publish` gates pushes, pull requests and Slack posting together, and `NO_PUBLISH` tells the agent never to post to Slack. After this change:
  - `NO_PUBLISH` covers pushing, pull requests and other publishing only.
  - `MAY_PUBLISH` drops "post to Slack".
  - Slack and other messages are governed by `MESSAGE_RULES` alone, whatever `run_publish` says.
  - The Settings label becomes "Let agents push branches and open pull requests when a ticket calls for it", with the note that messages follow the ask-first rule.
- **Delegating agents and the Slack connector (checked 2026-11-25, decided by Chris).** Runs for agents with reports start with `--strict-mcp-config`. Measured with the CLI's init event (no model call): with strict mode the run has 27 tools, no MCP servers and no Slack; without it the run has 217 tools including `claude.ai Slack` (connected, 30 tools), Microsoft 365, Atlassian and Miro. The CLI has no flag to allow one server only. **Chris chose to load all connectors for delegating runs**: `strictMcp` is dropped in `args.js` and `runner.js` (the board's own tools still arrive through `--mcp-config`). Costs to state in the README: a larger first prompt per session (a few cents), and delegating agents can now reach every connected connector, which is why the ask-before-sending rule covers email and Teams as well as Slack.

## Not in this slice

- A technical block on sending (a permission hook). The rule is in the prompt; the model follows it, the board does not enforce it.
- Rules for Jira comments or pull request descriptions (the existing commit and PR conventions already cover those).

## Testing

Node: `buildPrompt` and `buildChildPrompt` contain `MESSAGE_RULES` on first, resumed and delegated messages; `NO_PUBLISH` and `MAY_PUBLISH` no longer mention Slack; `slack_source=off` is rejected by the API and a stored `off` resolves to `auto`; the hub never returns an off source. Vitest: the Settings select has no Off option, and the publish label reads as above. `buildArgs` no longer adds `--strict-mcp-config` for delegating runs (update the existing args tests). The real check for the strict-MCP question is done (see above); no further real calls are needed for this slice.

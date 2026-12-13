# Agent message rules and Slack always on Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every agent message (first, resumed, delegated) carries one rule block: never sign as Claude, ask before sending a Slack, email or Teams message unless told to send it. Slack is always on (no Off in the inbox setting), the publish switch covers only branches and pull requests, and delegating runs stop using `--strict-mcp-config`.

**Architecture:** One new exported constant `MESSAGE_RULES` in `src/runner/prompt.js`, appended to the three prompt builders. `NO_PUBLISH` and `MAY_PUBLISH` lose their Slack wording. A stored `slack_source = 'off'` is read as `auto` in the settings getters (one place, so the API, the hub and the Settings page all agree), and the API stops accepting `off`. `strictMcp` is removed from `buildArgs` and its one caller. The Settings page and the README follow. No schema change, no data migration, no new dependency.

**Tech Stack:** Node 22 (`node:test`, `node:sqlite`), React 19 + vitest.

Spec: `docs/superpowers/specs/2026-11-25-agent-message-rules-design.md`. Build order is the task order: prompt rules, publish wording, slack_source, strict MCP drop, Settings UI, README, then the full suites.

Conventions for every task: work in a worktree (`git worktree add ../claude-board-wt-msgrules -b feat/agent-message-rules`, then `ln -s ../../claude-board/web/node_modules web/node_modules` inside it; the repo root has no `node_modules`). Write the failing test first, run it, then the code. Server tests run as `node --no-warnings --test "test/<file>.test.js"`; web tests as `rtk proxy npx vitest run --config web/vite.config.js <path>`. Use `grep` with quoted globs (`--include='*.js'`); zsh refuses an unquoted `*.js`. Never run a bare `git stash`. There is no `timeout` command on macOS. Commits are signed (`-S`) and end with the trailer `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>` (pass it as a second `-m`). Nothing in this plan starts the app or calls the model.

## File map

| File | Action | Responsibility |
|---|---|---|
| `src/runner/prompt.js` | modify | `MESSAGE_RULES`; added to first, resumed and child prompts; `NO_PUBLISH` / `MAY_PUBLISH` without Slack |
| `src/settings.js` | modify | `getSetting` / `getSettings` read a stored `slack_source` of `off` as `auto` |
| `src/slack/hub.js` | modify | `SOURCES` without `off`; no off branch in `summary()` |
| `src/api.js` | modify | `slack_source` accepts `auto`, `claude`, `token` only |
| `src/runner/args.js` | modify | `strictMcp` parameter and `--strict-mcp-config` removed |
| `src/runner/runner.js` | modify | `buildArgs` call stops passing `strictMcp` |
| `web/src/pages/Settings.jsx` | modify | no Off option; new publish label and helper text |
| `web/src/pages/home/SlackList.jsx` | modify | drop the "Slack is turned off" message (the hub can no longer return it) |
| `README.md` | modify | new "Messages" section; strict-MCP sentences corrected; no-Off note |
| tests | modify | `test/prompt.test.js`, `test/runner.test.js`, `test/settings.test.js`, `test/api.test.js`, `test/slack-claude.test.js`, `test/args.test.js`, `test/runner-policy.test.js`, `web/src/pages/Settings.test.jsx`, `web/src/pages/home/SlackList.test.jsx` |

---

### Task 1: The message rules on every prompt

**Files:**
- Modify: `src/runner/prompt.js`
- Test: `test/prompt.test.js`, `test/runner.test.js`

A resumed session was started with an older first message, so the rules go on every resumed message too (always, not only when publishing). On a resume they go after the publish notice, so the existing `^two\nPublishing is allowed` assertions in `test/runner.test.js` still hold.

- [ ] **Step 1: Write the failing tests**

In `test/prompt.test.js`, change the import on line 3 to:

```js
import { buildPrompt, buildChildPrompt, RECAP_INSTRUCTIONS, MESSAGE_RULES } from '../src/runner/prompt.js';
```

Append this test at the end of the file:

```js
const RULES_TEXT = `Never sign or tag a message as Claude or as an AI: no "— Claude", no "sent by Claude", no AI footer, no co-author lines in a message. Send a Slack message, email or Teams message only when the ticket or Chris's text tells you to send it. Otherwise write the draft in your UPDATE and ask Chris to confirm.`;

test('every message carries the message rules once: first, resumed (publish on or off) and delegated', () => {
  assert.equal(MESSAGE_RULES, RULES_TEXT);
  const count = (s) => (s.match(/Never sign or tag a message as Claude/g) || []).length;
  const first = buildPrompt({ ticket, agent, text: '', resume: false, comments: [] });
  assert.equal(count(first), 1);
  assert.ok(first.includes(`\n${MESSAGE_RULES}\n${RECAP_INSTRUCTIONS}`), 'after the publish line, before the recap');
  for (const publish of [true, false]) {
    const resumed = buildPrompt({ ticket, agent, text: 'go on', resume: true, comments: [], publish });
    assert.equal(count(resumed), 1);
    assert.ok(resumed.endsWith(`${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`));
  }
  const child = buildChildPrompt({ ticket, agent, parentAgent: 'CEO', task: 'Tell the team.', cwd: '/git/x' });
  assert.equal(count(child), 1);
  assert.ok(child.includes(`${MESSAGE_RULES}\nReply with what you did`));
  assert.equal(child.includes('UPDATE:'), false); // the rules say UPDATE without a colon, so no recap section is implied
});
```

The resume prompt now ends with the rules before the recap, so five existing assertions change. Make these replacements in `test/prompt.test.js`:

Old (in `a resumed run carries comments added since the previous run, before the new message`):

```js
  assert.equal(p, `Added to the thread since your last run:\n- you: note between runs\n\nNow add the test.\n\n${RECAP_INSTRUCTIONS}`);
```

New:

```js
  assert.equal(p, `Added to the thread since your last run:\n- you: note between runs\n\nNow add the test.\n${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`);
```

Old (in `a resumed run sends only the new message plus the recap instructions`):

```js
  assert.equal(p, `Now add the test.\n\n${RECAP_INSTRUCTIONS}`);
  assert.equal(buildPrompt({ ticket, agent, text: '', resume: true, comments: [] }), `Carry on with the ticket.\n\n${RECAP_INSTRUCTIONS}`);
```

New:

```js
  assert.equal(p, `Now add the test.\n${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`);
  assert.equal(buildPrompt({ ticket, agent, text: '', resume: true, comments: [] }), `Carry on with the ticket.\n${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`);
```

Old (in `a resumed run gets the block only when Chris edited it`):

```js
  assert.match(buildPrompt({ ticket: edited, agent, text: 'go', resume: true, comments: [] }), /^Last update \(Chris, 2026-11-11 10:00\):\nx\nNext steps:\ndo y\n\ngo\n\n/);
  const own = { ...edited, update_source: 'claude' };
  assert.equal(buildPrompt({ ticket: own, agent, text: 'go', resume: true, comments: [] }), `go\n\n${RECAP_INSTRUCTIONS}`);
```

New:

```js
  assert.ok(buildPrompt({ ticket: edited, agent, text: 'go', resume: true, comments: [] }).startsWith(`Last update (Chris, 2026-11-11 10:00):\nx\nNext steps:\ndo y\n\ngo\n${MESSAGE_RULES}\n\n`));
  const own = { ...edited, update_source: 'claude' };
  assert.equal(buildPrompt({ ticket: own, agent, text: 'go', resume: true, comments: [] }), `go\n${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`);
```

Old (in `a resumed session is told the earlier "never publish" rule is lifted...`):

```js
  assert.equal(off, `Push it.\n\n${RECAP_INSTRUCTIONS}`); // unchanged when off
```

New:

```js
  assert.equal(off, `Push it.\n${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`); // only the message rules when off
```

In `test/runner.test.js`, append this test after `agents may publish by default (run_publish), and the setting set to 0 brings the ban back`:

```js
test('the runner puts the message rules on the first message, on a resumed message and on a delegated message', async () => {
  const { MESSAGE_RULES } = await import('../src/runner/prompt.js');
  const { runner, record } = setup();
  delete process.env.FAKE_CLAUDE_MODE;
  const first = runner.start({ ticketId: 1, text: 'one' });
  await ended(runner, first.id);
  assert.ok(JSON.parse(fs.readFileSync(record, 'utf8')).prompt.includes(MESSAGE_RULES), 'first message');
  const second = runner.start({ ticketId: 1, text: 'two' });
  assert.equal(second.resume, true);
  await ended(runner, second.id);
  assert.ok(JSON.parse(fs.readFileSync(record, 'utf8')).prompt.includes(MESSAGE_RULES), 'resumed message');
});
```

And in the delegation test that asserts `/^# Task from Engineer on ticket #1: Fix the mart\nrun the suite/` (around line 449 of `test/runner.test.js`), add on the next line:

```js
    assert.ok(rec.prompt.includes((await import('../src/runner/prompt.js')).MESSAGE_RULES), 'the delegated message carries the rules');
```

- [ ] **Step 2: Run to confirm they fail**

Run: `node --no-warnings --test "test/prompt.test.js"`
Expected: FAIL for the whole file, `SyntaxError: The requested module '../src/runner/prompt.js' does not provide an export named 'MESSAGE_RULES'`.

- [ ] **Step 3: Write the code**

In `src/runner/prompt.js`, insert after the `NOW_PUBLISH` line (line 26):

```js

// One block for every message the runner builds: first, resumed and delegated. A resumed session started before this rule existed
// would not hold it otherwise. "Told to send" means the ticket body, a thread message from Chris, or a delegated task that quotes him.
export const MESSAGE_RULES = `Never sign or tag a message as Claude or as an AI: no "— Claude", no "sent by Claude", no AI footer, no co-author lines in a message. Send a Slack message, email or Teams message only when the ticket or Chris's text tells you to send it. Otherwise write the draft in your UPDATE and ask Chris to confirm.`;
```

In `buildPrompt`, replace the resume return (line 35):

```js
    return `${[edited, since, say || 'Carry on with the ticket.', reportsLine(reports), publish ? NOW_PUBLISH : ''].filter(Boolean).join('\n')}\n\n${RECAP_INSTRUCTIONS}`;
```

with:

```js
    return `${[edited, since, say || 'Carry on with the ticket.', reportsLine(reports), publish ? NOW_PUBLISH : '', MESSAGE_RULES].filter(Boolean).join('\n')}\n\n${RECAP_INSTRUCTIONS}`;
```

In the first-message array of `buildPrompt`, replace:

```js
    publish ? MAY_PUBLISH : NO_PUBLISH,
    RECAP_INSTRUCTIONS,
```

with:

```js
    publish ? MAY_PUBLISH : NO_PUBLISH,
    MESSAGE_RULES,
    RECAP_INSTRUCTIONS,
```

In `buildChildPrompt`, replace:

```js
    publish ? MAY_PUBLISH : NO_PUBLISH,
    `Reply with what you did,
```

with:

```js
    publish ? MAY_PUBLISH : NO_PUBLISH,
    MESSAGE_RULES,
    `Reply with what you did,
```

(the rest of that line is unchanged).

- [ ] **Step 4: Run to confirm they pass**

Run: `node --no-warnings --test "test/prompt.test.js" "test/runner.test.js"`
Expected: PASS, no failures. The existing `^two\nPublishing is allowed` assertions in `test/runner.test.js` still pass because the rules come after the publish notice.

- [ ] **Step 5: Commit**

```bash
git add src/runner/prompt.js test/prompt.test.js test/runner.test.js
git commit -S -m "feat(runner): message rules on every prompt" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Publish wording without Slack

**Files:**
- Modify: `src/runner/prompt.js`
- Test: `test/prompt.test.js`, `test/runner.test.js`

`NO_PUBLISH` covers pushing, pull requests and other publishing only. `MAY_PUBLISH` drops "post to Slack" and the "or message" in its last sentence (a message to hand over is a message, and messages belong to `MESSAGE_RULES`).

- [ ] **Step 1: Write the failing tests**

In `test/prompt.test.js`, replace the whole test `publish on: the brief lets the agent push, open a PR and post, with guard rails; off keeps the old ban` with:

```js
test('publish on: the brief lets the agent push and open a PR, with guard rails; off keeps the ban; neither mentions Slack', () => {
  const on = buildPrompt({ ticket, agent, text: '', resume: false, comments: [], publish: true });
  assert.match(on, /You may publish what the ticket calls for: push your branch and open a pull request\./);
  assert.match(on, /Never force-push, and never push to main, master or the default branch\./);
  assert.match(on, /give the exact command to run by hand/);
  assert.equal(on.includes('Never push a branch'), false);
  assert.ok(on.endsWith(RECAP_INSTRUCTIONS));
  const off = buildPrompt({ ticket, agent, text: '', resume: false, comments: [], publish: false });
  assert.match(off, /Never push a branch, open a pull request or publish anything else from this task; prepare up to that step and report\./);
  assert.equal(off.includes('You may publish'), false);
  // the publish line itself says nothing about Slack: messages are the message rules' business, whatever run_publish says
  const line = (p, start) => p.split('\n').find((l) => l.startsWith(start));
  assert.equal(/slack/i.test(line(on, 'You may publish')), false);
  assert.equal(/slack/i.test(line(off, 'Never push a branch')), false);
  const child = buildChildPrompt({ ticket, agent, parentAgent: 'CEO', task: 'Push it.', cwd: '/git/x', publish: true });
  assert.match(child, /You may publish what the ticket calls for/);
  assert.equal(child.includes('Never push a branch'), false);
});
```

Two other existing assertions mention the old ban text. Replace in `a first run gets the full brief and the recap instructions`:

Old:

```js
  assert.match(p, /Never post to Slack, push, open a PR/);
```

New:

```js
  assert.match(p, /Never push a branch, open a pull request or publish anything else/);
```

Replace in `a child prompt carries the task, who delegated it, ...`:

Old:

```js
  assert.equal(p.includes('Never post to Slack'), true);
```

New:

```js
  assert.equal(p.includes('Never push a branch'), true);
```

In `test/runner.test.js`, in `agents may publish by default (run_publish), and the setting set to 0 brings the ban back`, replace:

```js
  assert.equal(rec.prompt.includes('Never post to Slack'), false);
```

with:

```js
  assert.equal(rec.prompt.includes('Never push a branch'), false);
```

and replace:

```js
  assert.match(rec.prompt, /Never post to Slack, push, open a PR/);
```

with:

```js
  assert.match(rec.prompt, /Never push a branch, open a pull request or publish anything else/);
```

- [ ] **Step 2: Run to confirm they fail**

Run: `node --no-warnings --test "test/prompt.test.js" "test/runner.test.js"`
Expected: FAIL. In `test/prompt.test.js`: the publish test (`The input did not match the regular expression /You may publish what the ticket calls for: push your branch and open a pull request\./`), plus the first-run and child tests. In `test/runner.test.js`: the `run_publish` test.

- [ ] **Step 3: Write the code**

In `src/runner/prompt.js`, replace lines 22-24:

```js
const NO_PUBLISH = 'Never post to Slack, push, open a PR or publish anything from this task; prepare up to that step and report.';
// Settings > "Let agents publish" (run_publish). On: the work is meant to leave the machine when the ticket calls for it.
const MAY_PUBLISH = 'You may publish what the ticket calls for: push your branch, open a pull request, post to Slack. Never force-push, and never push to main, master or the default branch. Say what you published and give the links. If a tool or permission blocks a step, say what blocked it and give the exact command or message to run by hand.';
```

with:

```js
const NO_PUBLISH = 'Never push a branch, open a pull request or publish anything else from this task; prepare up to that step and report.';
// Settings > "Let agents push branches and open pull requests" (run_publish). On: the work is meant to leave the machine when the ticket
// calls for it. Messages (Slack, email, Teams) are not governed here: MESSAGE_RULES covers them whatever this setting says.
const MAY_PUBLISH = 'You may publish what the ticket calls for: push your branch and open a pull request. Never force-push, and never push to main, master or the default branch. Say what you published and give the links. If a tool or permission blocks a step, say what blocked it and give the exact command to run by hand.';
```

In `src/settings.js`, replace the `run_publish` line:

```js
  run_publish: '1',        // '1' lets agents push, open PRs and post to Slack when the ticket calls for it; '0' tells them to stop and report
```

with:

```js
  run_publish: '1',        // '1' lets agents push branches and open PRs when the ticket calls for it; '0' tells them to stop and report. Messages are not covered: they always ask first
```

- [ ] **Step 4: Run to confirm they pass**

Run: `node --no-warnings --test "test/prompt.test.js" "test/runner.test.js" "test/api.test.js"`
Expected: PASS (`test/api.test.js` is included because it has the `run_publish` setting test, which must still pass).

- [ ] **Step 5: Commit**

```bash
git add src/runner/prompt.js src/settings.js test/prompt.test.js test/runner.test.js
git commit -S -m "feat(runner): publish wording covers branches and pull requests only" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Slack is always on (no Off for the inbox source)

**Files:**
- Modify: `src/settings.js`, `src/slack/hub.js`, `src/api.js`, `web/src/pages/home/SlackList.jsx`
- Test: `test/settings.test.js`, `test/api.test.js`, `test/slack-claude.test.js`, `web/src/pages/home/SlackList.test.jsx`

The single place for the stored-`off` rule is `src/settings.js`: both getters go through it, so `GET /api/settings` (and with it the Settings select), the hub and anything else that reads the setting see `auto`. The hub needs no special case beyond dropping `off` from its list.

- [ ] **Step 1: Write the failing tests**

Append to `test/settings.test.js`:

```js
test('a stored slack_source of off is read as auto (Slack is always on); the other values are untouched', () => {
  const db = fresh();
  run(db, "INSERT INTO settings (key, value) VALUES ('slack_source', 'off')");
  assert.equal(getSetting(db, 'slack_source'), 'auto');
  assert.equal(getSettings(db).slack_source, 'auto');
  for (const v of ['auto', 'claude', 'token']) {
    setSetting(db, 'slack_source', v);
    assert.equal(getSetting(db, 'slack_source'), v);
    assert.equal(getSettings(db).slack_source, v);
  }
});
```

Append to `test/api.test.js`, after the `run_publish is a 0/1 setting that defaults to on` test:

```js
test('slack_source takes auto, claude or token; off is refused, and an old stored off reads back as auto', async () => {
  const { api, db } = testApp();
  for (const v of ['auto', 'claude', 'token']) {
    await api('PATCH', '/api/settings', {}, { slack_source: v });
    assert.equal((await api('GET', '/api/settings', {}, {})).slack_source, v);
  }
  await assert.rejects(api('PATCH', '/api/settings', {}, { slack_source: 'off' }), /slack_source must be auto, claude or token/);
  run(db, "UPDATE settings SET value = 'off' WHERE key = 'slack_source'");
  assert.equal((await api('GET', '/api/settings', {}, {})).slack_source, 'auto');
});
```

In `test/slack-claude.test.js`, change the hub import (line 11) to:

```js
import { SlackHub, SOURCES } from '../src/slack/hub.js';
```

and replace the whole test `the hub: auto uses the token when there is one and Claude otherwise; off is empty; each mode polls only its own source` with:

```js
test('the hub: auto uses the token when there is one and Claude otherwise; there is no off; each mode polls only its own source', async () => {
  assert.deepEqual(SOURCES, ['auto', 'claude', 'token']);
  const a = hubFor({ source: 'auto', hasToken: true });
  assert.deepEqual([a.hub.mode(), a.hub.summary().source, a.hub.summary().user.name], ['token', 'token', 'tok']);
  await a.hub.poll(); assert.deepEqual(a.seen, ['token']);
  const b = hubFor({ source: 'auto', hasToken: false });
  assert.deepEqual([b.hub.mode(), b.hub.summary().source], ['claude', 'claude']);
  await b.hub.poll(); assert.deepEqual(b.seen, ['claude']);
  const c = hubFor({ source: 'claude', hasToken: true });
  assert.equal(c.hub.mode(), 'claude');
  const d = hubFor({ source: 'token', hasToken: false });
  assert.equal(d.hub.mode(), 'token');
  // a stored "off" from an older version is read as auto: with no token it is Claude, with a token it is the token, and it is never empty
  const off = hubFor({ source: 'off', hasToken: false });
  assert.deepEqual([off.hub.mode(), off.hub.summary().source, off.hub.summary().configured], ['claude', 'claude', true]);
  await off.hub.poll(); assert.deepEqual(off.seen, ['claude']);
  const offTok = hubFor({ source: 'off', hasToken: true });
  assert.deepEqual([offTok.hub.mode(), offTok.hub.summary().source], ['token', 'token']);
  b.hub.start(); assert.deepEqual(b.seen.slice(-2), ['token.start', 'claude.start']);
  assert.deepEqual(b.hub.secretsInfo(), { slack_token: { set: false } });
});
```

In `web/src/pages/home/SlackList.test.jsx`, replace the test `turned off: says Slack is off, no Refresh button` with:

```jsx
test('a stray "off" source no longer has its own message: it reads like any unconfigured Slack', () => {
  render(<SlackList slack={{ configured: false, source: 'off', user: null, fetched_at: null, last_error: '', items: [] }} onDismiss={() => {}} onRefresh={() => {}} />);
  expect(screen.queryByText(/turned off/)).toBeNull();
  expect(screen.getByText('Connect Slack in Settings to see Slack mentions in channels waiting for a reply.')).toBeTruthy();
  expect(screen.queryByText(/DM|direct message/i)).toBeNull();
  expect(screen.queryByText('Refresh')).toBeNull();
});
```

- [ ] **Step 2: Run to confirm they fail**

Run: `node --no-warnings --test "test/settings.test.js" "test/api.test.js" "test/slack-claude.test.js"`
Expected: FAIL. `settings.test.js`: `'off' !== 'auto'`. `api.test.js`: the PATCH with `off` does not reject (`Missing expected rejection`). `slack-claude.test.js`: `SOURCES` still has `off`.

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/home/SlackList.test.jsx`
Expected: FAIL, the "turned off" text is still on the page.

- [ ] **Step 3: Write the code**

In `src/settings.js`, replace the `slack_source` default line:

```js
  slack_source: 'auto',             // auto (token if set, else Claude) | claude | token | off
```

with:

```js
  slack_source: 'auto',             // auto (token if set, else Claude) | claude | token. Slack is always on: a stored 'off' from an older version is read as 'auto'
```

and replace `getSetting` and `getSettings` (lines 30-39) with:

```js
// A value the app no longer offers is read as its replacement, so an old stored value never reaches the API, the hub or the Settings page.
const READ_AS = { slack_source: (v) => (v === 'off' ? 'auto' : v) };
const read = (key, value) => (READ_AS[key] ? READ_AS[key](value) : value);

export function getSetting(db, key) {
  const r = get(db, 'SELECT value FROM settings WHERE key = ?', key);
  return read(key, r ? r.value : (SETTING_DEFAULTS[key] ?? ''));
}

export function getSettings(db) {
  const out = { ...SETTING_DEFAULTS };
  for (const r of all(db, 'SELECT key, value FROM settings')) if (r.key in SETTING_DEFAULTS) out[r.key] = read(r.key, r.value);
  return out;
}
```

In `src/slack/hub.js`, replace lines 5-9:

```js
export const SOURCES = ['auto', 'claude', 'token', 'off'];

// Chooses where Slack data comes from. 'token' is the original path (a Slack user token in the Keychain, which needs a Slack
// app); 'claude' asks the Claude connection to read Slack, which needs no token; 'auto' means the token when one is set and
// Claude otherwise; 'off' does nothing. Both sources write the same slack_inbox table, so the Home page does not care.
```

with:

```js
export const SOURCES = ['auto', 'claude', 'token'];

// Chooses where Slack data comes from. 'token' is the original path (a Slack user token in the Keychain, which needs a Slack
// app); 'claude' asks the Claude connection to read Slack, which needs no token; 'auto' means the token when one is set and
// Claude otherwise. Slack is always on: there is no 'off' (the settings getter reads an old stored 'off' as 'auto').
// Both sources write the same slack_inbox table, so the Home page does not care.
```

and delete this line from `summary()`:

```js
    if (m === 'off') return { configured: false, source: 'off', user: null, fetched_at: null, last_error: '', items: [] };
```

In `src/api.js`, replace line 480:

```js
      if (k === 'slack_source' && !['auto', 'claude', 'token', 'off'].includes(s)) throw new HttpError(400, 'slack_source must be auto, claude, token or off');
```

with:

```js
      if (k === 'slack_source' && !['auto', 'claude', 'token'].includes(s)) throw new HttpError(400, 'slack_source must be auto, claude or token');
```

In `web/src/pages/home/SlackList.jsx`, replace the line that starts `{!slack.configured && <p className="text-sm text-muted">{slack.source === 'off' ? ...`:

```jsx
      {!slack.configured && <p className="text-sm text-muted">{slack.source === 'off' ? 'Slack is turned off. Choose a source in Settings to see Slack mentions in channels waiting for a reply.' : 'Connect Slack in Settings to see Slack mentions in channels waiting for a reply.'}</p>}
```

with:

```jsx
      {!slack.configured && <p className="text-sm text-muted">Connect Slack in Settings to see Slack mentions in channels waiting for a reply.</p>}
```

- [ ] **Step 4: Run to confirm they pass**

Run: `node --no-warnings --test "test/settings.test.js" "test/api.test.js" "test/slack-claude.test.js" "test/slack-inbox.test.js"`
Expected: PASS.

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/home`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/settings.js src/slack/hub.js src/api.js web/src/pages/home/SlackList.jsx test/settings.test.js test/api.test.js test/slack-claude.test.js web/src/pages/home/SlackList.test.jsx
git commit -S -m "feat(slack): Slack is always on, no Off source" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Stop using `--strict-mcp-config`

**Files:**
- Modify: `src/runner/args.js`, `src/runner/runner.js`
- Test: `test/args.test.js`, `test/runner-policy.test.js`, `test/runner.test.js`

Chris chose (2026-11-25) to load all connectors for delegating runs. `strictMcp` has no other caller (`grep -rn strictMcp src test` finds only `args.js`, `runner.js:199` and the three test files), so the parameter is removed rather than defaulted. The board's own tools still arrive through `--mcp-config`.

- [ ] **Step 1: Write the failing tests**

In `test/args.test.js`, replace the last two tests (from `a delegating run gets --mcp-config, --strict-mcp-config and both board tools allowed...` to the end of the file) with:

```js
test('a delegating run gets --mcp-config and both board tools allowed, with --allowedTools still last, and never --strict-mcp-config', () => {
  const sid = '0b2a1f6e-7c1d-4a3b-9e8f-1234567890ab';
  const base = { model: 'sonnet', systemPrompt: '', tools: [], budgetUsd: null, permissionMode: '', sessionId: sid, resume: false };
  const a = buildArgs({ ...base, tools: ['Read'], mcpConfig: '/tmp/x/abc.json', delegate: true });
  const i = a.indexOf('--mcp-config');
  assert.equal(a[i + 1], '/tmp/x/abc.json');
  assert.equal(a.includes('--strict-mcp-config'), false);
  assert.deepEqual(a.slice(a.indexOf('--allowedTools') + 1), ['Read', 'mcp__board__delegate', 'mcp__board__wait_for', 'mcp__board__link']);
  // a caller that still passes the old option changes nothing
  const stale = buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json', strictMcp: true, delegate: true });
  assert.equal(stale.includes('--strict-mcp-config'), false);
  const none = buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json', delegate: true });
  assert.deepEqual(none.slice(none.indexOf('--allowedTools') + 1), ['mcp__board__delegate', 'mcp__board__wait_for', 'mcp__board__link']);
  assert.equal(buildArgs(base).includes('--mcp-config'), false);
  assert.throws(() => buildArgs({ ...base, mcpConfig: 'relative.json' }), /mcp config/);
  assert.throws(() => buildArgs({ ...base, mcpConfig: '/tmp/x/abc.txt' }), /mcp config/);
});

test('a run without reports gets --mcp-config without --strict-mcp-config and only wait_for and link allowed', () => {
  const sid = '0b2a1f6e-7c1d-4a3b-9e8f-1234567890ab';
  const a = buildArgs({ model: 'sonnet', systemPrompt: '', tools: ['Read'], budgetUsd: null, permissionMode: '', sessionId: sid, resume: false, mcpConfig: '/tmp/x/abc.json' });
  const i = a.indexOf('--mcp-config');
  assert.equal(a[i + 1], '/tmp/x/abc.json');
  assert.equal(a.includes('--strict-mcp-config'), false);
  assert.deepEqual(a.slice(a.indexOf('--allowedTools') + 1), ['Read', 'mcp__board__wait_for', 'mcp__board__link']);
});
```

In `test/runner-policy.test.js`, replace the test `buildArgs: strictMcp only adds --strict-mcp-config when there is a config` with:

```js
test('buildArgs: --strict-mcp-config is never added, with or without a config, even if a caller still passes strictMcp', async () => {
  const { buildArgs } = await import('../src/runner/args.js');
  const base = { model: 'opus', systemPrompt: '', tools: [], budgetUsd: 1, permissionMode: '', sessionId: '2f1b6d3e-8a44-4c5e-9d1a-0b7e5a1c9f10', resume: false };
  assert.equal(buildArgs({ ...base, strictMcp: true }).includes('--strict-mcp-config'), false);
  assert.equal(buildArgs({ ...base, mcpConfig: '/tmp/a.json' }).includes('--strict-mcp-config'), false);
  const withConfig = buildArgs({ ...base, mcpConfig: '/tmp/a.json', strictMcp: true });
  assert.equal(withConfig.includes('--strict-mcp-config'), false);
  assert.equal(withConfig[withConfig.indexOf('--mcp-config') + 1], '/tmp/a.json');
});
```

In `test/runner.test.js`, replace the test title and the strict assertion. Old title:

```js
test('a run whose agent has reports gets both board tools and a strict config; a leaf run gets wait_for and keeps the user MCP servers', async () => {
```

New:

```js
test('a run whose agent has reports gets both board tools; neither it nor a leaf run is strict, so both keep the user MCP servers', async () => {
```

Old:

```js
    assert.ok(i > 0 && rec.argv[i + 2] === '--strict-mcp-config');
```

New:

```js
    assert.ok(i > 0 && rec.argv[i + 1].endsWith('.json'));
    assert.equal(rec.argv.includes('--strict-mcp-config'), false, 'a delegating run keeps the user-level connectors too');
```

(`rec.argv[i + 1]` is still the config file path, which the next two assertions use through `const cf = rec.argv[i + 1]`.)

- [ ] **Step 2: Run to confirm they fail**

Run: `node --no-warnings --test "test/args.test.js" "test/runner-policy.test.js" "test/runner.test.js"`
Expected: FAIL. `args.test.js`: `stale.includes('--strict-mcp-config')` is true. `runner-policy.test.js`: the `withConfig` assertion is true. `runner.test.js`: the delegating run still has `--strict-mcp-config`.

- [ ] **Step 3: Write the code**

In `src/runner/args.js`, replace lines 6-9:

```js
// mcpConfig (a per-run file) attaches the board's tools: wait_for and link always, delegate when `delegate` is set.
// strictMcp (agents with reports) adds --strict-mcp-config so a delegating run loads no user-level MCP server;
// without it the user's own servers (Atlassian, Slack...) stay available next to the board's.
export function buildArgs({ model, systemPrompt, tools, budgetUsd, permissionMode, sessionId, resume, mcpConfig = '', strictMcp = false, delegate = false, directsOnly = false }) {
```

with:

```js
// mcpConfig (a per-run file) attaches the board's tools: wait_for and link always, delegate when `delegate` is set.
// --strict-mcp-config is never added: every run, delegating or not, keeps the user's own connectors (Slack, Microsoft 365,
// Atlassian...) next to the board's tools. That is Chris's decision of 2026-11-25; MESSAGE_RULES in prompt.js covers what they may send.
export function buildArgs({ model, systemPrompt, tools, budgetUsd, permissionMode, sessionId, resume, mcpConfig = '', delegate = false, directsOnly = false }) {
```

and replace line 20:

```js
  if (mcp) args.push('--mcp-config', mcp, ...(strictMcp ? ['--strict-mcp-config'] : []));
```

with:

```js
  if (mcp) args.push('--mcp-config', mcp);
```

In `src/runner/runner.js` line 199, replace `mcpConfig, strictMcp: reports.length > 0, delegate: reports.length > 0,` with `mcpConfig, delegate: reports.length > 0,`, so the call reads:

```js
      args = refuse(() => buildArgs({ model, systemPrompt: agent.system_prompt, tools: agent.allowed_tools, budgetUsd: budget, permissionMode: agent.permission_mode, sessionId, resume, mcpConfig, delegate: reports.length > 0, directsOnly: !!agent.directs_only }));
```

- [ ] **Step 4: Run to confirm they pass**

Run: `node --no-warnings --test "test/args.test.js" "test/runner-policy.test.js" "test/runner.test.js" "test/delegate.test.js" "test/mcp-config.test.js"`
Expected: PASS.

Then confirm nothing else uses the option: `grep -rn "strictMcp" src test --include='*.js'`
Expected: only the two intentional stale-caller lines in `test/args.test.js` and `test/runner-policy.test.js`.

- [ ] **Step 5: Commit**

```bash
git add src/runner/args.js src/runner/runner.js test/args.test.js test/runner-policy.test.js test/runner.test.js
git commit -S -m "feat(runner): delegating runs keep the user's connectors (drop --strict-mcp-config)" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Settings page: no Off option, new publish label

**Files:**
- Modify: `web/src/pages/Settings.jsx`
- Test: `web/src/pages/Settings.test.jsx`

- [ ] **Step 1: Write the failing tests**

Append to `web/src/pages/Settings.test.jsx`:

```jsx
function stubSettingsPage() {
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    if (String(url) === '/api/secrets') return ok({ slack_token: NOJ, jira_token: NOJ });
    if (String(url) === '/api/health' || String(url).startsWith('/api/share') || String(url).startsWith('/api/jira')) return ok({});
    return ok(init.method === 'PATCH' ? JSON.parse(init.body) : S);
  }));
}

test('Slack source: there is no Off choice, only Automatic, Claude and token', async () => {
  stubSettingsPage();
  render(<ToastProvider><Settings /></ToastProvider>);
  const select = await screen.findByLabelText('Where Slack comes from');
  expect([...select.querySelectorAll('option')].map((o) => o.value)).toEqual(['auto', 'claude', 'token']);
  expect(screen.queryByRole('option', { name: 'Off' })).toBeNull();
});

test('the publish switch is about branches and pull requests, and says messages always ask first', async () => {
  stubSettingsPage();
  render(<ToastProvider><Settings /></ToastProvider>);
  const box = await screen.findByLabelText('Let agents push branches and open pull requests when a ticket calls for it');
  expect(box.checked).toBe(true);
  expect(screen.getByText(/Messages \(Slack, email, Teams\) always follow the ask-first rule/)).toBeTruthy();
  expect(screen.queryByText(/post to Slack/i)).toBeNull();
});
```

- [ ] **Step 2: Run to confirm they fail**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/Settings.test.jsx`
Expected: the two new tests FAIL (`['auto','claude','token','off']` does not equal `['auto','claude','token']`; and `Unable to find a label with the text of: Let agents push branches and open pull requests when a ticket calls for it`). Existing tests pass.

- [ ] **Step 3: Write the code**

In `web/src/pages/Settings.jsx`, replace the label text. Old:

```jsx
 Let agents push branches, open pull requests and post to Slack when a ticket calls for it</label>
```

New:

```jsx
 Let agents push branches and open pull requests when a ticket calls for it</label>
```

Replace the helper paragraph under it. Old:

```jsx
      <p className="mt-1 text-xs text-muted">Off: every run is told to stop before publishing and hand you the command or message. Force-pushes and pushes to main stay off either way. Posting to Slack also needs the Slack connector signed in for Claude.</p>
```

New:

```jsx
      <p className="mt-1 text-xs text-muted">Off: every run is told to stop before pushing or opening a pull request and hand you the command. Force-pushes and pushes to main stay off either way. Messages (Slack, email, Teams) always follow the ask-first rule, whatever this says: agents write the draft and ask you, unless the ticket or your text tells them to send it.</p>
```

Delete the Off option from the Slack select:

```jsx
          <option value="off">Off</option>
```

- [ ] **Step 4: Run to confirm they pass**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages`
Expected: PASS (the summary line prints the files and tests passed; the one known flaky web test, `ThreadPanel`, may fail alone: rerun it by path before judging).

- [ ] **Step 5: Commit**

```bash
git add web/src/pages/Settings.jsx web/src/pages/Settings.test.jsx
git commit -S -m "feat(web): Settings has no Slack Off and a publish label for branches and pull requests" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 6: README

**Files:**
- Modify: `README.md`

Three existing sentences are now wrong (`--strict-mcp-config`, twice, and nothing about Off). Fix them and add the "Messages" section. No test: this task is text only.

- [ ] **Step 1: Fix the delegation paragraph (line 89)**

Replace (exact text, inside the long **Delegation.** paragraph):

```
attached per run with `--mcp-config` and `--strict-mcp-config`. Calling
```

with:

```
attached per run with `--mcp-config`. Calling
```

and, in the same paragraph, replace:

```
Because of `--strict-mcp-config`, a delegating run does not see your user-level MCP servers (Atlassian, Slack); leaf runs are unchanged from before.
```

with:

```
A delegating run keeps your user-level connectors (Slack, Microsoft 365, Atlassian) next to the board's tools, like every other run; see Messages.
```

- [ ] **Step 2: Fix the "How a run is kept safe" bullet (line 194)**

Replace:

```
Only delegating agents run with `--strict-mcp-config`; other runs keep the user's own MCP servers (Atlassian, Slack...).
```

with:

```
No run uses `--strict-mcp-config`, so every run also sees the user's own MCP servers (Slack, Microsoft 365, Atlassian...); the message rules in Messages cover what they may send.
```

- [ ] **Step 3: Say there is no Off (the "Slack without a token" paragraph, line 95)**

Append to the end of that paragraph, after `with a token set, *Automatic* keeps using the token.`:

```
 There is no Off choice: Slack is always on, and an `off` stored by an older version is read as *Automatic*.
```

- [ ] **Step 4: Add the Messages section**

Insert this section immediately before the `## How a run is kept safe` heading:

```markdown
## Messages

Every prompt an agent gets (the first message, every resumed message and every delegated task) ends with the same rules (`MESSAGE_RULES` in `src/runner/prompt.js`):

- **No signature.** An agent never signs or tags a message as Claude or as an AI: no "— Claude", no "sent by Claude", no AI footer, no co-author line in a message.
- **Ask first.** An agent sends a Slack message, an email or a Teams message only when the ticket or your text tells it to send one. Otherwise it writes the draft in its UPDATE and asks you to confirm. "Told" means the ticket body, a message from you in the thread, or a delegated task that quotes you. A manager agent's own idea to send something is not an instruction.
- **Slack is always on.** The Slack inbox setting has no Off. The setting "Let agents push branches and open pull requests when a ticket calls for it" covers pushes and pull requests only; messages follow the ask-first rule whether it is on or off.

What this costs: runs for agents with reports used to start with `--strict-mcp-config`, which left them no Slack, no Microsoft 365 and no Atlassian. They no longer do, so a delegating run loads every connector you have signed in to Claude (measured on 2026-11-25: 217 tools, against 27 in strict mode). That makes the first prompt of each session bigger (a few cents), and it means a delegating agent can reach every connector, not only Slack. That is why the ask-first rule names email and Teams too. The rule lives in the prompt: the model follows it, but the board does not block a send.
```

- [ ] **Step 5: Check the README**

Run: `grep -n "strict-mcp\|## Messages\|There is no Off" README.md`
Expected: the `--strict-mcp-config` mentions are only the "No run uses `--strict-mcp-config`" bullet and the Messages cost paragraph; `## Messages` and `There is no Off choice` each appear once.

- [ ] **Step 6: Commit**

```bash
git add README.md
git commit -S -m "docs: Messages section, no Slack Off, no strict MCP" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Full suites and hand-off

**Files:** none changed unless a check fails.

- [ ] **Step 1: Leftover check**

Run: `grep -rn "Never post to Slack\|post to Slack\|'off'" src web/src README.md --include='*.js' --include='*.jsx' --include='*.md'`
Expected: no `Never post to Slack` or `post to Slack`; the only `'off'` hits are the `READ_AS` line in `src/settings.js` and its comment in `src/slack/hub.js`. (`src/seed.js` has "Never post the review" in the peer reviewer's persona; that is a persona rule, leave it.)

- [ ] **Step 2: Full suites**

Run: `node --no-warnings --test "test/*.test.js"`
Expected: all pass.

Run: `rtk proxy npx vitest run --config web/vite.config.js`
Expected: all pass (a lone `ThreadPanel` failure: rerun that file by path before judging).

- [ ] **Step 3: Independent review**

Dispatch one reviewer subagent on `git diff main...feat/agent-message-rules` with this brief: check that no prompt path (first, resume, child) can miss `MESSAGE_RULES`; that no caller of `buildArgs` still passes `strictMcp` or relies on it; that `slack_source = 'off'` cannot reach the hub, the API response or the Settings form; that no test asserts the old Slack wording; and that the README matches the code. Fix real findings in new commits.

- [ ] **Step 4: Hand off**

Leave the branch unmerged and tell Chris: the branch name, the commit list, and that after the merge the next app build changes behaviour for delegating runs (all connectors loaded). No database change and no migration, so no backup is needed. No real model call is part of this plan (the strict-MCP measurement in the spec is the real check).

# Fuller agent personas — design

Date: 2026-11-20. Status: proposed, waiting for Chris to read. Decisions marked **(chosen)** were made with Chris on 2026-11-20.

## What

The starter personas are one to three sentences (145 to 501 characters on Chris's board). A run gets the persona through `--append-system-prompt`, then a task message that already carries the ticket, the delegate, wait_for and link rules, the publish rule and the UPDATE / NEXT STEPS format. So what is missing is not platform plumbing. It is the working habits: what the agent does first, what it never does, what proof it needs before it says done, and the exact shape of what it hands back.

This design writes those down for the five starter agents first, then for Chris's seven specialists **(chosen)**.

## Shape **(chosen)**

One markdown field per agent, no schema change. Every starter persona has the same five headings, in this order:

| Heading | Holds |
|---|---|
| `## Mission` | What the agent is for, in one or two sentences, and what it is not for |
| `## How you work` | Numbered steps in the order it does them |
| `## Hard rules` | Short list of things it never does |
| `## Done means` | The evidence it needs before it says it is finished |
| `## Hand-off` | The exact shape of its reply |

Rules for the text:

- Plain English, second person, present tense ("You read the ticket", not "The agent shall").
- Nothing the board already says. The delegate tool, wait_for, link, the publish rule and UPDATE / NEXT STEPS stay in `prompt.js`. The Orchestrator is the one exception, because delegating is its whole job; it explains *how to brief* a report, not how the tool works.
- Defer to the task message on publishing: "push, open a pull request or post only if the task message allows it".
- Generic: no company names, repo names or ticket prefixes. Chris's own rules (Jira key in commits, evidence-first, signed commits) appear only as "include the ticket key in commit messages when the ticket has one" and "show evidence".
- 1,500 to 4,000 characters each. The existing 20,000-character limit stays. A persona is part of the system prompt and is cached across turns, so this costs very little against a run.

## The five starter personas

Full text is in the plan (`docs/superpowers/plans/2026-11-20-agent-personas.md`, Task 2) so it can be read and edited before anything is built. In short:

- **Task Orchestrator** (Opus, directs only): reads the ticket, picks the smallest team that does the job, delegates in order (design, build, verify, review), writes a complete brief for every delegation, reads every reply for evidence, sends work back with the exact gap (at most twice per step), and stops to ask Chris when the goal is unclear.
- **Architect** (Opus): finds the repo's existing pattern first, writes the one decision the design hangs on, names every file and interface, describes the tests, lists risks with recommendations, and never edits files.
- **Engineer** (Sonnet): works in a worktree, test first, small commits, never widens scope, never edits a test to make it pass, hands back the branch, the commits and the test output.
- **QA** (Sonnet): turns the ticket into a checklist, records a baseline before judging the change, tries to break it, never edits production code, never writes "all tests pass" without the output.
- **Reviewer** (Opus): reads the ticket and design before the diff, checks correctness, then scope, then tests, then clarity, verifies each finding before reporting it, uses `file:line`, and ends with exactly one of `ready`, `ready with fixes`, `not ready`.

## Editor changes

On the agent drawer (`AgentDrawer.jsx`):

- The persona box is taller (about 24 lines) and shows a character count against the 20,000 limit.
- An **Insert template** button puts the five headings, each with one line of guidance in angle brackets, into an empty persona box, or at the end of a filled one. New agents start with it.
- A quiet line under the box lists any of the five headings the text lacks ("Missing: Done means, Hand-off"). It is advice, not a block; Save still works.

The template lives in one list of headings in `src/team/persona-template.js` and is mirrored in `web/src/lib/persona-template.js`, as `models.js` already is; a test fails if the two lists differ.

## Getting the text onto existing boards

`seedOrgChart` runs once per board, so changing the seed text changes only fresh installs. For boards that already seeded (Chris's, and any colleague's), the fuller text arrives through **Restore starter team** from the team-file design: the starter team file now carries the new personas, the preview marks each starter agent New, Same or Different, and Chris picks Replace per agent. Nothing is overwritten without that click. Chris's board currently has no Engineer or Reviewer; they show as New.

## Chris's seven specialists (second pass)

After Chris has read the five starter personas, each specialist gets the same five headings, written from his memory notes and the repos: Analytics Engineer, PR Reviewer, Exposure SME, EMCP App Dev, Shelfline Builder, Home Admin, Second Brain Librarian. These carry Accelerant-specific rules (grain checks, NULL fan-out, signed commits, plain English, never post a review). They stay out of the starter file and are applied to his board through the normal agent editor or a private team file of his own. This pass is planned as its own short plan once the starter five are accepted, because it needs his corrections more than a design.

## Not in this slice

- Per-section fields, persona files on disk, or a versioning history for personas.
- Changing how the prompt is assembled (`prompt.js`) or the budget and turn limits.
- Automatic updates to existing boards.
- Measuring whether the fuller personas give better results. See the check below.

## Testing

Node: every starter persona has the five headings in order, is within the length range, mentions no company name, and (for the Orchestrator) never tells the agent to use a tool it does not have; the Node and web heading lists agree; the starter team file still seeds five agents with the right models and reporting lines. Vitest: Insert template, the counter, the missing-headings line.

**Does it help?** A before and after check on one real ticket: run the same small ticket twice (old personas, new personas) on a scratch board and compare the replies against a short checklist (evidence shown, scope held, recap present, number of send-backs). Cost: two small runs. The plan includes it as the last task, so the claim is tested and not assumed.

## Risks and answers

- **Longer personas make agents rigid or wordy.** Each persona has a length cap, a short hand-off format, and the "do not pad" rule for the Reviewer. The before and after check looks for this.
- **Persona text repeats or contradicts the task message.** Personas defer to the task message on publishing and the recap format; a review of each persona against `prompt.js` is a task in the plan.
- **Chris disagrees with the wording.** The text is in the plan for editing before any code is written.

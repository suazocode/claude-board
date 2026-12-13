# Fable on request — design

Date: 2026-11-25. Status: approved by Chris on 2026-11-25 (read in chat); spec waiting for review. Decisions marked **(chosen)** were made with Chris.

## What

Fable is the most capable and most expensive model (list price about 4× Sonnet). It is never a normal choice. An agent decides for itself that it needs it, gives a reason, and Chris approves or denies. Nothing runs on Fable without his click.

## Decisions

- **One approval lasts one resumed run (chosen).** The agent continues the same session on Fable until that run ends, then the ticket goes back to its normal model. A new need means a new request.
- **Only the agent running the ticket can ask (chosen).** That is the root run, usually the Orchestrator. A delegated agent that thinks Fable is needed says so in its reply and the manager decides whether to ask.

## Flow

1. **Ask.** A new board tool, `request_fable`, available to root runs only. Inputs: `reason` (required, 20 to 1,500 characters: what was tried, why Sonnet or Opus will not do, what Fable would change). The tool refuses when Fable requests are switched off, when the caller is not a root run, or when the ticket already has a pending request.
2. **Park.** The tool records the request and tells the agent: "Request recorded. End your turn now with an UPDATE saying you are waiting for Chris to approve Fable." The ticket moves to In Review. Nothing polls.
3. **Decide.** The ticket drawer shows a card: agent, reason, the model it would have used, the budget cap that applies, and list prices side by side. Buttons: **Approve for one run** and **Deny** (with an optional note). Approve is disabled while a run is still active on the ticket ("the agent is still finishing its turn"). Home shows a "Fable request" badge on the task row, and the app sends a notification when a request arrives.
4. **Resume.**
   - Approved: `runner.start` resumes the session with `modelOverride: 'fable'` for that launch only, with the text "Chris approved Fable for this run. Reason you gave: … Carry on." The next run on the ticket uses the normal model.
   - Denied: the session resumes on the normal model with "Chris denied the Fable request: <note>. Carry on without it, or stop and say what blocks you."
5. **Record.** Every request, decision and resulting run is kept: ticket events ("fable requested / approved / denied"), a system comment with the reason and the note, and the run row's `model` field shows Fable.

## Safety

- Fable is never in `MODELS`, the model dropdowns, `PATCH` bodies, team files or agent/ticket overrides. A separate `GATED_MODELS = ['fable']` list is accepted only by the runner when an approved request id is passed. `checkModel` stays strict for everything else.
- Only the UI can decide. The decide route refuses run tokens (an agent cannot approve its own request) and requires the board token, like every other UI route.
- The existing budget chain applies to the Fable run (ticket, then agent, then the setting). The approval card shows the cap; if there is none, it says "no cap".
- A pending request goes when the ticket is deleted (the row is removed with it) and is cancelled when Chris moves the ticket to Done. Stopping a run does not cancel it: Chris can still decide, though if the asking run was stopped or failed, the resume starts a fresh session. Both Approve and Deny are blocked while a run is active on the ticket (both resume the session). The decide route also refuses a live run token. After a decision the ticket moves from In Review back to In progress.
- Settings: "Let agents ask to use Fable" (default on, because every use needs a click). Off: the tool refuses with a plain message.

## Data and API

- Schema v11 (or v12 if archive lands first): table `model_requests` (`id`, `ticket_id`, `run_id`, `agent_id`, `model` fixed `fable`, `reason`, `status` pending|approved|denied|cancelled, `note`, `from_model`, `created_at`, `decided_at`, `resumed_run_id`). One pending row per ticket (partial unique index).
- Routes: `POST /api/delegate/fable` (run token, root only), `GET /api/model-requests?ticket_id=`, `POST /api/model-requests/:id/decide` (`{ decision: 'approve'|'deny', note }`, board token only).
- `src/runner/mcp-config.js` adds `FABLE_TOOL`; `args.js` allows it for root runs; `mcp-server.js` lists it and maps refusals to readable errors, like `wait_for`.
- The agent prompt gets one short line (first messages only): "If a task needs more capability than your model has, you may call request_fable with a plain reason. Chris decides; do not ask casually."
- Web: `FableCard.jsx` in the drawer, a badge on `Card.jsx`, a Home task badge, a Settings checkbox, a model pill that already shows the model per run.

## Verified 2026-11-25

A session started on `--model sonnet` and resumed with `--model fable` (claude CLI 2.1.331) reports `claude-fable-5-2` in its init event, so the alias `fable` works on a resume and `GATED_MODELS = ['fable']` holds. The check cost about $0.65, not a cent, because the CLI loaded all 217 tools of Chris's connectors into each call and both calls hit the 10-cent cap; the reply text of the Fable call was not seen. A real approved run therefore shows its own cost on the run row; no further real call is needed to build this.

## Not in this slice

Requests from delegated agents, whole-ticket grants, auto-approve rules, per-agent allow lists, a usage page tile for Fable spend (the usage page already prices Fable calls).

## Testing

Node: tool refused for non-root runs, when switched off, with a short reason, and when one is pending; decide route refuses run tokens; approve resumes with the override for one launch and the next start uses the normal model; deny resumes on the normal model with the note; approve is refused while a run is active; `checkModel` still rejects `fable` for normal paths; team import never accepts a `fable` model; request cancelled on delete, Stop and Done. Vitest: card shows reason, cap and prices; Approve disabled while running; Deny sends the note. One real-call check (with Chris's yes) for the CLI alias.

# Typed links (slice 7) — design

Date: 2026-11-17. Status: implemented, 2026-11-17. Decisions marked **(default)** were made without asking and are easy to change.

## What

A ticket gets a list of typed links: the PR that implements it, the tests that prove it, the docs that explain it, a file on disk, any other Jira issue, any URL. Today a ticket has one Jira key and free text; every PR mentioned in a recap is a sentence nobody can filter on.

The desktop spec (section "Links") asks for: Jira ticket, PR, test result, documentation, Obsidian note, file, URL; PR links showing open or merged state read with `gh`; test results as a link plus a pass/fail label that Chris or a run can set; links searchable and filterable on the board. This slice delivers that, except `note` links, which need the vault (slice 8). The `note` kind is in the schema so slice 8 adds no migration.

## Kinds

| kind | ref | label | state |
|---|---|---|---|
| `jira` | issue key, `AC-12345` | title if known | none (the Jira status stays on the ticket's own Jira section) |
| `pr` | `https://github.com/owner/repo/pull/N` | PR title from `gh` | `open`, `draft`, `merged`, `closed` (from `gh`) |
| `test` | URL or short text ("dbt build, 12 unit tests") | what ran | `pass`, `fail`, `pending` (set by Chris or a run) |
| `doc` | URL (Confluence, Google Docs, ...) | title | none |
| `file` | absolute path (`~` expanded) | name | none |
| `url` | any `http(s)` URL | host or title | none |
| `note` | reserved for slice 8 | | |

The ticket's own `jira_key` stays where it is and is shown as the first row of the Links tab, read-only. Extra `jira` links are for other issues (an epic, a blocker).

## Where links come from

1. **By hand**: a Links tab in the ticket drawer with one box. Paste a URL, a Jira key or a path; the kind is inferred (rules below) and can be changed before adding.
2. **Found in recaps (default on)**: when a root run finishes, full GitHub pull request URLs in its result are added as `pr` links with source `auto`. Only PR URLs, at most 5 per run: Jira keys and bare "PR #934" are too ambiguous to add silently. An auto link can be deleted like any other and is not added again.
3. **By agents**: a `link` tool (same MCP server as `wait_for`) lets a run record a PR it opened or a test result (`kind`, `ref`, `label`, `state`). It writes to the root run's ticket with source `claude`.

## Kind inference (one pure function, used by the UI, the API and the auto-detector)

- `https://github.com/<owner>/<repo>/pull/<N>` (query and fragment dropped) -> `pr`, ref is the canonical URL.
- `https://<site>/browse/<KEY>` where `<site>` is the configured Jira site, or a bare `^[A-Z][A-Z0-9]+-\d+$` -> `jira`, ref is the key.
- Atlassian `/wiki/`, `docs.google.com`, `drive.google.com`, `notion.so`, `*.sharepoint.com`, `miro.com` -> `doc`.
- Absolute path or `~/...` or `file://` -> `file`.
- Any other `http(s)` URL -> `url`.
- Anything else (`test` never auto-infers) -> refused with a message; the user can pick `test` by hand.
- Schemes other than http, https and file are refused (no `javascript:`), refs are capped at 500 characters, labels at 200.
- A (ticket, kind, ref) triple exists once; adding it again returns the existing link.

## PR state

- A link monitor reads state with the `gh` CLI: `gh pr view <N> --repo <owner/repo> --json state,isDraft,title,reviewDecision,statusCheckRollup`. Arguments are built by the board from a validated URL, never taken from text; it runs in its own process group with a 30 s deadline and a tiny environment (the same hardening as the watch checks), so it uses the keyring login and ignores any `GH_TOKEN` in the app's environment.
- Stored: `state` (open/draft/merged/closed), `label` (the PR title), and `detail` JSON with `review` (`APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, or empty) and `checks` (`{pass, fail, pending}`).
- When: every `links_pr_poll_min` minutes (default 10, 0 = off) for open or draft PR links on tickets that are not Done, at most 30 per pass, one at a time. A merged or closed PR is final and never polled again. A per-ticket Refresh button and a Refresh on the PR row poll at once.
- No `gh` (a colleague's Mac) or no access to the repo: the link works as a plain link, the state shows "unknown", and the error is kept in `detail.error`, never thrown.

## Data model (schema v10)

```sql
CREATE TABLE links (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                 -- jira | pr | test | doc | file | url | note
  ref TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',     -- pr: open|draft|merged|closed; test: pass|fail|pending; else ''
  detail TEXT NOT NULL DEFAULT '{}',  -- JSON: PR review and checks, last error
  source TEXT NOT NULL DEFAULT 'you', -- you | auto | claude
  checked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (ticket_id, kind, ref)
);
CREATE INDEX links_ticket ON links (ticket_id);
CREATE INDEX links_open_prs ON links (kind, state);
```

Added to the base schema and to the migration (fresh databases skip migrations). Deleting a ticket deletes its links. A link deleted by hand is remembered in `link_dismissed (ticket_id, kind, ref)` so the auto-detector does not add it back (same idea as `jira_dismissed`).

## API

- `GET /api/tickets/:id/links` -> the links, newest last.
- `POST /api/tickets/:id/links` `{ ref, kind?, label?, state? }` -> the link (200 for a new one and for a repeat). 400 with a plain message for a refused ref.
- `PATCH /api/links/:id` `{ label?, state?, kind? }`; `state` is validated against the kind (test: pass/fail/pending; pr: set only by the monitor).
- `DELETE /api/links/:id`.
- `POST /api/links/:id/refresh` (PR) and `POST /api/tickets/:id/links/refresh` (every PR of the ticket).
- `POST /api/links/:id/reveal` (file): asks Electron to show the file in Finder. Only paths that exist and sit under the home folder are revealed; nothing is opened or run.
- Run-token route `POST /api/delegate/link` for the agent tool (same auth as `/api/delegate/*`).
- `GET /api/board` and `/api/home` tasks include `links: [{kind, ref, label, state}]` for each ticket (one query for the whole response, at most 6 per ticket).
- Board filter: `?link=pr`, `?link=pr:open`, `?link=pr:merged`, `?link=test:fail`, `?link=none`; the board search `q` also matches a link's ref and label.
- Setting `links_pr_poll_min` (0 to 120, default 10).

## UI

- **Drawer**: tabs Thread, Details, **Links**. The Links tab lists links grouped by kind: icon, the label or ref (opens in the browser), a state badge, a delete button. The first row is the ticket's own Jira key. PR rows show review and check counts and "checked 4 min ago" with a Refresh button. Test rows have a pass / fail / pending selector. File rows have Reveal. One input at the top adds a link (kind shown, changeable, before Add).
- **Cards** (board and home): up to two chips, PR first (green open, grey draft, purple merged, red closed) then tests (green pass, red fail), then "+n". A chip click opens the link.
- **Board filter**: a "Links" select beside the agent filter.

## Agent behaviour

- Every run prompt gets one line: when you open a pull request or run tests, record it with the `link` tool.
- The tool refuses what the API refuses and answers with the stored link. `state` is accepted for `test` only; PR state always comes from `gh`.
- Delegated runs write to the ROOT run's ticket, like `wait_for`.

## Not in this slice

- `note` links and the Obsidian panel (slice 8).
- Writing anything to GitHub or Jira (links are read-only there).
- Fetching titles for `doc` and `url` links (the label is typed or empty).
- Reviewing PRs (slice 10).
- Importing the PR list from GitHub by author or by search.

## Testing

Node: kind inference table (every rule and every refusal), store (dedupe, dismissed, cascade), API (CRUD, validation, board payload and filters), PR reader with a fake `gh` (states, review, checks, failure kept as an error), monitor schedule (due, cap, final states, off), auto-detect (URLs only, cap, dismissed, root runs only), the `link` tool end to end with the fake claude, reveal guard. Vitest: Links tab (add, change kind, test state, delete, refresh, reveal), chips, board filter. One real check with `gh` against a public PR before merge.

## Risks and answers

- **`gh` slowness or rate limits**: one call at a time, 30 per pass, a merged PR is never polled again, errors are stored and shown, not retried in a loop.
- **Auto-added junk**: only full PR URLs, capped, deletable, remembered when deleted.
- **A link to `javascript:` or a path outside the home folder**: refused at the API; reveal is limited to existing paths under the home folder and only shows them in Finder.
- **A colleague without `gh`**: links still work, state reads "unknown".

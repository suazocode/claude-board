# Team files: export, import and restore the starter team — design

Date: 2026-11-20. Status: proposed, waiting for Chris to read. Decisions marked **(chosen)** were made with Chris on 2026-11-20; **(default)** were made without asking and are easy to change.

## What

Today a colleague who installs Claude Board gets the starter team (Orchestrator, Architect, Engineer, QA, Reviewer) and nothing else. Chris cannot hand over the agents he has tuned, and he cannot take a colleague's improvements. This adds:

1. **Export team…**: tick agents, get one `.json` file.
2. **Import team…**: pick a file, see a preview, choose what happens to each agent, then import.
3. **Restore starter team**: the same import preview, run over a team file built into the app. It adds missing starter agents and offers to refresh edited ones.

No schema change. The app copies persona text, never run history, tickets, settings or tokens.

## The file

Plain JSON, one file per team, named `claude-board-team-YYYY-MM-DD.json` (a number is added if the name exists).

```json
{
  "format": "claude-board-team",
  "version": 1,
  "exported_at": "2026-11-20T10:15:00.000Z",
  "app_version": "0.3.0",
  "agents": [
    {
      "name": "Engineer",
      "role": "Implements the agreed design with tests",
      "emoji": "🛠️",
      "area": "both",
      "persona": "## Mission\n...",
      "skills": ["superpowers:test-driven-development"],
      "default_model": "sonnet",
      "reports_to": "Task Orchestrator",
      "directs_only": false,
      "active": true,
      "permissions": { "permission_mode": "", "allowed_tools": [], "max_budget_usd": null }
    }
  ]
}
```

- `reports_to` is the manager's **name**, not an id. If the manager is not in the file the link is dropped on export.
- **Never in the file:** ids, `default_repo` (a path on one Mac), `source`, `source_ref`, tickets, runs, comments, settings, tokens.
- Agents are written parents first, so the file reads top-down.
- `version` is 1. A file with a higher version is refused with a message to update the app.

## Export

- A button on the Agents page opens a drawer listing every agent with a tick box. Default: all active agents ticked.
- Pressing Export writes the file to the Downloads folder and shows it in Finder (the same courtesy the Share button gives). The answer says the path and how many agents.
- A short reminder sits above the button: *check personas for company names or rules you do not want to share.* The persona text is the only free text in the file.
- The server builds the file from the database; the browser sends only the ids.

## Import

1. **Pick a file** (or, for Restore starter team, no file: the server uses the built-in one). The browser reads the text and sends it; the server parses and checks it. Nothing is written yet.
2. **Preview.** One row per agent: name, role, model, skill count, and a label:
   - **New**: nobody on this board has that name.
   - **Same as yours**: every imported field matches. Nothing to do.
   - **Different from yours**: lists which fields differ (persona, skills, model, reports to, permissions...). A "Show persona" toggle shows the full text side by side with the current one. **(chosen)**
3. **Choose per agent** **(chosen)**:
   - New: *Add* (default) or *Skip*.
   - Same: nothing.
   - Different: *Skip* (default), *Replace* (update the agent in place, keeping its id, tickets, default repo and active flag) or *Keep both* (the imported one is added as `Name (2)`).
4. **Permissions** **(chosen)**: the preview shows each agent's permission mode, allowed tools and spend cap, with a warning line if they are looser than the importer's defaults: *lets runs write files* (acceptEdits), *allows shell commands* (any `Bash` pattern), *allows other tools*, *no spend cap* or *higher than your default cap*. They are imported **only** if the importer ticks "Also import permissions". Otherwise new agents get the defaults (blank mode, no allowed tools, inherit the cap) and replaced agents keep their own.
5. **Import** runs in one database transaction: all or nothing. The answer lists what was added, replaced, copied and skipped, plus notes.

Reporting lines are resolved by name after the choices are made: an imported agent reports to whichever agent now carries the manager's name (the existing one, the replaced one, or the `(2)` copy when both were kept). A line that would loop is not applied and a note says so.

## Checks on the file

The file is untrusted text from outside. The server:

- accepts only the whitelisted fields above, ignores any others, and checks their types;
- refuses a file over 2 MB, with more than 50 agents, two agents with the same name, no agents, or not valid JSON, each with a plain message;
- cuts persona text at the existing 20,000-character limit, role at 300, name at 80, emoji at 16, skills at 60 entries; strips NUL characters;
- keeps `default_model` only if it is one of the board's models; keeps `permission_mode` only from the accepted list (`bypassPermissions` is never accepted); keeps each allowed-tool pattern only if it passes the same pattern the runner uses; drops budgets that are not a number of dollars >= 0;
- drops a `reports_to` that names nobody in the file, and cuts a loop;
- never trusts the preview the browser saw: Import parses the file again and recomputes every label, so a browser cannot claim an agent is "New" when it is not.

Each dropped item becomes a one-line note in the preview ("Reviewer: allowed tool 'Bash(rm -rf /)' not accepted; dropped").

Because a persona steers a tool-using agent, the preview always offers the full text before anything is imported. Skills the importer does not have installed are shown as "not installed here" and still imported as text, since skills are matched by name at run time. **(default)**

## Starter team as a team file

The five starter agents move out of `seed.js` into `src/team/starter.team.json`, in the same format. `seedOrgChart` still runs once on a fresh board (same `org_chart_seeded` marker) but reads that file through the same parser, so there is one source for the starter text. Restore starter team on the Agents page is the import preview over the same file. This is also how new persona text reaches boards that already ran the seed (see the personas design).

## Where it lives

| Piece | File |
|---|---|
| Build, parse and check a team file | `src/team/file.js` |
| Compare with the board, preview, apply | `src/team/import.js` |
| Save to Downloads, read the starter file | `src/team/io.js` |
| Starter team data | `src/team/starter.team.json` |
| Routes | `src/api.js`: `POST /api/team/export`, `/api/team/preview`, `/api/team/import` |
| UI | `web/src/pages/agents/TeamExport.jsx`, `TeamImport.jsx`, buttons in `web/src/pages/Agents.jsx` |

`/api/team/preview` and `/api/team/import` take `{ text }` or `{ starter: true }`. Import also takes `{ choices: { "<agent name>": "add|skip|replace|copy" }, with_permissions: true|false }`. A missing choice means *skip* for a different agent: nothing changes unless asked.

## Not in this slice

- Exporting tickets, run history, settings, schedules or links.
- Sharing by link, email or a shared folder. The file is sent by whatever Chris already uses.
- Signing the file or checking who wrote it. The preview is the safeguard.
- Merging skill catalogues between machines.
- A newer file format version. Version 1 only.

## Testing

Node: round trip (build then parse gives the same agents), what is left out, every refusal and every dropped item, reporting-line cycles, preview labels for new, same and different, the looser-permission reasons, apply for each choice (add, skip, replace, copy) including parent and child resolution, the permissions tick on and off, the all-or-nothing transaction, copy naming, the routes and their error statuses, the Downloads file name collision, and that the starter file parses and seeds the same five agents as before. Vitest: the export drawer, the import preview and choices, the permission warning, and Restore starter team. One real run: export from a real board, import into a fresh database, compare.

## Risks and answers

- **A colleague imports a file that widens permissions.** Permissions are off by default, shown with warnings, and `bypassPermissions` cannot be imported at all.
- **A persona tells an agent to do something harmful.** The preview shows the whole text; nothing runs on import. This does not make a hostile file safe to import without reading it, and the preview says so.
- **Replace overwrites local edits.** Replace is never the default, and the side-by-side persona view shows what will be lost.
- **Export leaks company wording.** The reminder above the button, and the drawer lets Chris leave out his Accelerant-specific agents.
- **A bad file half-imports.** One transaction, checks first.

# Markdown ticket text — design

Date: 2026-11-11. Status: approved (click-to-edit chosen for the drawer).

## What

Ticket text is markdown and is shown rendered wherever it is read. Nothing changes in how it is
stored: `tickets.body`, `tickets.update_text`, `tickets.next_steps`, `tickets.jira_comment` and
`comments.body` already hold markdown in practice (Jira bodies arrive from the ADF walker with
headings, lists, links and tables; Claude's recaps carry bullets and inline code). No schema
change, no migration, no change to the prompt builder (the agent gets the raw text, which is right).

## Rendering

One renderer, no HTML injection.

- `web/src/lib/markdown.js` parses a markdown string into a small tree (`parse`) and flattens one to
  plain text (`plain`, used for one-line previews and tooltips).
- `web/src/components/Markdown.jsx` turns the tree into React elements. No
  `dangerouslySetInnerHTML`, so text from Jira or an agent can never inject script into the app.
- Supported: ATX headings (`#`–`######`), paragraphs, single newlines inside a paragraph as line
  breaks (recaps rely on this), `**bold**`/`__bold__`, `*italic*`/`_italic_`, `` `code` ``,
  `[text](url)`, bare `http(s)://` URLs, `-`/`*`/`+` and `1.` lists with nesting by indentation,
  `[ ]`/`[x]` task items, fenced code blocks, `>` quotes, `---` rules, pipe tables (a header row
  followed by a `| --- |` separator; extra separator lines inside a table are ignored).
- Links render with `target="_blank" rel="noreferrer"`, which the Electron shell hands to the
  system browser as it already does for Jira links. Only `http:`, `https:` and `mailto:` hrefs
  become links; anything else is shown as text.
- Everything the parser does not recognise is a paragraph. Unterminated markers (`**x`) stay literal.
- Styling: a `.md` class in `web/src/styles.css` (Tailwind's preflight strips list bullets and
  heading sizes, so the class puts them back at the app's scale).

## Where it is rendered

- Ticket drawer, Details tab: Body, Update, Next steps.
- Home page task cards: Next steps and the expanded Update. The collapsed one-line preview and
  the Jira comment tooltip on board cards use `plain`.
- Thread tab: every saved comment (Chris's, Claude's, system). The live run box stays plain
  preformatted text while a run streams; the saved comment renders once it finishes.
- Drawer Jira section: the latest comment.
- Not rendered: history events, run output, Slack inbox previews, the Jira `title`.

## Drawer editing (click to edit)

Body, Update and Next steps are rendered by default. An `Edit` control beside each label, or a
click on the rendered text, swaps in the textarea the drawer has today (same ids and labels, so
Save and the field diffing are unchanged). The textarea stays until the drawer reloads after Save,
or the user clicks `Done` beside the label. A new ticket starts with all three in edit mode. An
empty field shows its placeholder in muted italics and is clickable the same way.

## Jira tables

The ADF walker emits rows as `a | b` with no edge pipes and no separator, so a table would not be
recognised. It now emits `| a | b |` rows and a `| --- | --- |` line after the first row, which the
renderer (and any other markdown viewer) reads as a table. Existing tickets keep whatever text they
were imported with; the Jira sync only fills an empty body, so old bodies are not rewritten.

## Testing

Vitest: parser fixtures for every construct above plus the literal fallbacks; renderer tests
assert elements (no raw HTML, link attributes, unsafe href shown as text, checkbox state);
drawer tests cover view → edit → save and the new-ticket default; TaskCard, ThreadPanel and Jira
section tests assert rendered elements (a `<strong>`, a list item) rather than raw text. Node test
for the ADF table shape.

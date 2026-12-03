# Configuration

All settings are under the `manuscriptMarkdown` namespace in VS Code settings.

## Comment Attribution

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `includeAuthorNameInComments` | boolean | `true` | Include author name in comment attribution |
| `authorName` | string | `""` | Author name to use in comments (leave empty to use OS username) |
| `includeTimestampInComments` | boolean | `true` | Include timestamp in comment attribution (format: `yyyy-mm-dd hh:mm`) |

## Highlights

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `defaultHighlightColor` | string | `"yellow"` | Default background color for `==highlight==` formatting when no color is specified. Options: `yellow`, `green`, `turquoise`, `pink`, `blue`, `red`, `dark-blue`, `teal`, `violet`, `dark-red`, `dark-yellow`, `gray-50`, `gray-25`, `black` |

## Citations

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `citationKeyFormat` | string | `"authorYearTitle"` | Citation key format for DOCX to Markdown conversion. `authorYearTitle` (e.g., smith2020effects), `authorYear` (e.g., smith2020), or `numeric` (e.g., 1, 2, 3) |

## Language Server

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `enableCitekeyLanguageServer` | boolean | `true` | Enable language server features: YAML frontmatter completions, hover, and diagnostics, and the link from the frontmatter bibliography to its file; `@` completions; citation go-to-definition and references; and comment hover |
| `citekeyReferencesFromMarkdown` | boolean | `false` | Include markdown usages in Find All References when invoked from a markdown file. Off by default because VS Code's built-in Markdown Language Features already reports these; enabling this may produce duplicate entries |

## Preview

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `previewMarkup` | string | `"all"` | How much of the tracked changes the Markdown preview shows, like Word's markup views. `all` (All Markup) shows additions, deletions, and substitutions as marked. `simple` (Simple Markup) shows the document as `none` does, with a bar in the margin by each block that had a change. `none` (No Markup) shows the document as though every change were accepted: deleted text and paragraphs disappear and added text reads as plain text. `original` (Original) shows it as though every change were rejected. Comments still show in every view. The preview's title bar has a button that shows the current view and opens a picker to choose another |

## DOCX Conversion

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `tableIndent` | integer | `2` | Number of spaces per indent level for HTML tables in DOCX to Markdown conversion |
| `pipeTableMaxLineWidth` | integer | `120` | Maximum line width for pipe tables in DOCX→MD conversion. Tables exceeding this width fall back to HTML. Set to `0` to always use HTML tables, but for a table whose cells hold what an HTML cell can't, such as a comment, which is a grid table |
| `blockquoteStyle` | string | `"GitHub"` | Word paragraph style for blockquotes on MD→DOCX export: `Quote`, `IntenseQuote`, or `GitHub` |
| `libreOfficePath` | string | `""` | Path to LibreOffice's `soffice` program for **Export to PDF**. Empty finds it on `PATH` or where LibreOffice installs. Read only from user (or remote machine) settings, so a workspace can't choose the program it runs |
| `exportToWordExistingFile` | string | `"ask"` | What MD→DOCX and MD→PDF export do when the `.docx` or `.pdf` already exists: `ask` shows the Replace dialog; `replace` overwrites it without asking, writing to a symlink's target; `replaceSymlink` overwrites it without asking, replacing a symlink with a regular file |

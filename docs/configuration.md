# Configuration

Open VS Code Settings (`Ctrl+,` or `Cmd+,` on Mac) and search for `@ext:jbearak.manuscript-markdown`. Choose **User** for all projects or **Workspace** for the current one. To share document choices such as fonts, line spacing and citation style with coauthors, see [YAML frontmatter](specification.md#yaml-frontmatter).

The tables omit the `manuscriptMarkdown.` prefix. In `settings.json`, use the full names. For example, these settings give new comments a byline and count the words in the proposed revision.

```json
{
  "manuscriptMarkdown.authorName": "Alex Chen",
  "manuscriptMarkdown.wordCount.acceptChanges": true
}
```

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
| `enableCitekeyLanguageServer` | boolean | `true` | Enable language server features: YAML frontmatter completions, hover, and diagnostics, and the link from the frontmatter bibliography to its file; `@` completions; citation go-to-definition and references; footnote go-to-definition, references and hover; and comment hover |
| `citekeyReferencesFromMarkdown` | boolean | `false` | Include markdown usages in Find All References when invoked from a markdown file. Off by default because VS Code's built-in Markdown Language Features already reports these; enabling this may produce duplicate entries |

## Preview

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `wordCount.acceptChanges` | boolean | `false` | Count words as if all changes were accepted, excluding comments. Click the status bar count to toggle, or hover over it for the words in each section. Either way, the count [leaves out tables, figures, captions and HTML comments](cli.md#word-counts). |
| `colors` | string | `"guttmacher"` | Alert callout colors in preview and Word. Also accepts `"github"`. |
| `previewDiagrams` | string | `"vscode"` | Use VS Code’s themed Mermaid renderer or choose `"asExported"` to check the [exported diagram](specification.md#mermaid-diagrams). |
| `previewMarkup` | string | `"all"` | How much of the tracked changes the Markdown preview shows, like Word's markup views. `all` (All Markup) shows additions, deletions, and substitutions as marked. `simple` (Simple Markup) shows the document as `none` does, with a bar in the margin by each block that had a change. `none` (No Markup) shows the document as though every change were accepted: deleted text and paragraphs disappear and added text reads as plain text. `original` (Original) shows it as though every change were rejected. Comments still show in every view. The preview's title bar has a button that shows the current view and opens a picker to choose another |

## Values

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `values.readRds` | string | `"ask"` | Whether your own R may run for the `.rds` files that need it, as those of [models](values.md#models), listed under `values:` or [embedded as tables](embedded-tables.md#r-rds). Others are read without R. `ask` asks once in each workspace, `always` doesn't ask, and `never` doesn't run R. Either way, R runs only in a workspace you trust. Only your user settings, or a remote computer's, can set it. See [From an `.rds` file](values.md#from-an-rds-file). |
| `values.rscriptPath` | string | `""` | Full path of `Rscript`. Empty, it's looked for on your `PATH`, then where R's installers put it. Only your user settings, or a remote computer's, can set it, as it names a program to run. |

## DOCX Conversion

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `alwaysUseCommentIds` | boolean | `false` | Use [ID-based comments](criticmarkup.md#overlapping-comments) on import even when ranges don’t overlap. |
| `trackedChangeAttribution` | boolean | `false` | Keep each Word tracked change's author and time on import as [attribution](criticmarkup.md#change-attribution) after the change. |
| `embedDtaMaxFileSize` | integer | `10485760` | Maximum size in bytes of an embedded Stata file (10 MiB by default). |
| `gridTableMaxLineWidth` | integer | `120` | Width limit for grid tables on import. See [format selection](specification.md#format-selection-on-docxmd-conversion) for exceptions. |
| `tableIndent` | integer | `2` | Number of spaces per indent level for HTML tables in DOCX to Markdown conversion |
| `pipeTableMaxLineWidth` | integer | `120` | Maximum line width for pipe tables in DOCX→MD conversion. Wider tables can become grid or HTML tables. See [format selection](specification.md#format-selection-on-docxmd-conversion). |
| `blockquoteStyle` | string | `"GitHub"` | Word paragraph style for blockquotes on MD→DOCX export: `Quote`, `IntenseQuote`, or `GitHub` |
| `exportToWordExistingFile` | string | `"ask"` | What MD→DOCX, MD→PDF and MD→HTML export do when the `.docx`, `.pdf` or `.html` already exists: `ask` shows the Replace dialog; `replace` overwrites regular files and writes through symlinks, asking first for targets outside both the manuscript folder and workspace; `replaceSymlink` overwrites it without asking, replacing a symlink with a regular file |

# Language Server

The language server provides IDE features for pandoc-style citations (`[@citekey]`) in markdown files paired with `.bib` files, for cross-references to figures and tables (`@fig-map`), for footnotes (`[^1]`), for [values from your analysis](values.md) (`{{< var n >}}`), and hover information for non-inline comments.

Try it with the [two-file paper](guides/research-paper.md#document-structure). In `paper.md`, type `[@` and choose `chen2024` from the suggestions. Use **Go to Definition** on the key to jump to the book in `paper.bib`. If the key doesn’t appear, check [file pairing](#bib-file-pairing) and [language server settings](#configuration).

## Capabilities

### Completion (`@` trigger)

In a markdown file, typing `[@` inside brackets triggers autocomplete from the paired `.bib` file. Completions show:
- **Label**: the citekey (e.g. `smith2020`)
- **Detail**: author and year
- **Documentation**: title

For a large bibliography, the server sends up to 1,000 matching citation keys at a time. Keep typing the start of the key to narrow the list across the whole bibliography.

A key no citation can cite, as one with a `;`, a `]` or a backtick, is left out (see [Diagnostics](#diagnostics)).

The server reads a citation key from the `@` to the item's comma or end, so `[@smith.2020]` cites `smith.2020`. In `[text [@smith2020]]` it finds the citation inside the outer brackets. In a group spread over several lines it looks for keys on each line. This also lets it find a later citation while you are editing an unfinished one.

Diagnostics, hovers and navigation skip examples in code, comments and frontmatter. In `[follow @jane](https://example.org)`, the name is part of a link. In `[see @jane]`, it is a citation.

A key that starts with `fig-` or `tbl-` is a cross-reference's, not a citation's, so the server reads no citation in brackets with one where a citation reads a key, as in `[@smith, see @fig-map]` or over lines, as export reads them (see [Cross-References](#cross-references)).

### Diagnostics

- **In markdown**: a citation key the paired `.bib` file doesn't have is reported where it's cited.
- **In a `.bib` file**: a key no citation can cite is reported on the key, as one that starts with `fig-` or `tbl-`, a cross-reference's. A `;` or `]` in a key ends the citation's item or the citation there, and a backtick with another after it makes code of the text between, where the server reads no citation. An entry that gives a field more than once is reported on its key too: BibTeX reads the first value and warns of the rest, but biber and this extension read the last.

### Go to Definition

From a `[@citekey]` in markdown, navigates to the key's declaration in the `.bib` file.

### Find References

- **From markdown**: returns the `.bib` declaration location. Markdown-to-markdown references are provided by VS Code's built-in Markdown Language Features extension.
- **From `.bib`**: finds all `[@citekey]` usages across paired markdown files.

### Go to Symbol in Workspace

**Go to Symbol in Workspace** (Cmd+T on macOS, Ctrl+T on Windows and Linux, or `#` in Quick Open) lists the citation keys of the workspace's `.bib` files, from any file, a markdown file too, with each entry's author and year. Choosing one opens its `.bib` file at the key. The keys come from every `.bib` file in the workspace that `files.exclude` doesn't hide, any `.bib` file open in an editor, and the `.bib` file each open markdown document is paired with (see [Bib file pairing](#bib-file-pairing)), which can be outside the workspace.

In a `.bib` file, **Go to Symbol in Editor** (Cmd+Shift+O, or `@` in Quick Open) lists that file's keys.

### Cross-References

The server reads a document's cross-references to its figures and tables as export does (see [Cross-References](specification.md#cross-references)), with no `.bib` file, by the preview's parse of the document, with export's notes, quotes and equations: none in the frontmatter, code, HTML, as a comment or a table's cell, an equation, a link's text or an image's alt text, and a citation's brackets over lines read as one, as export reads them. A label is a figure's or a table's where export captions one with it, as the preview does: after an image alone in its paragraph, or at the end of a table's caption. A `{#fig-…}` that labels nothing, as in a sentence or a list, is none.

- **Completion**: after an `@` that can start a cross-reference, as one not after a letter or a digit, the labels of the document's figures and tables, as `fig-map` from `{#fig-map}`, that what's typed starts, with the citation keys where a citation can start there too. After `@Fig-` or `@Tbl-`, a label comes as `Fig-map`.
- **Diagnostics**: a warning on a reference to a label no figure or table has, which Word gets as text, on a label a figure or table has after another, whose references go to the first, and on a citation's brackets with a cross-reference among other text, as `[-@fig-map]` or `[see @fig-map]`, which Word gets as text.
- **Go to Definition**: from a cross-reference, to the label of its figure or table, the first that has it.

### Footnotes

The server reads a document's notes as export does: each definition, as `[^1]: text`, by export's own reader, and each reference, as `[^1]`, by the preview's parse of the document, so none in code, HTML or an equation, and the references in notes' text too.

The server reads each note separately. A backtick in one note cannot start a code span that ends in another. A note can use its own link definitions and those in the body. A label on an image inside a note does not define a figure, just as in Word export.

- **Go to Definition** (Cmd-click, or F12): from a reference, to its note's definition. From a definition's label, VS Code shows the note's references instead.
- **Find References**: from a reference or a definition's label, the note's references, with its definition where VS Code asks for it.
- **Hover**: over a reference, the note's text, CriticMarkup tags stripped.

### Values

The server reads the files a document's frontmatter `values:` lists, as the preview and export do (see [Values from your analysis](values.md)). It finds shortcodes with the preview's parser, so it skips any in code, comments and alt text.

- **Completion** offers keys and row examples after `{{< var ` and cell addresses after `{{< cell `. Type `format=` for built-in and document formats, or `est=`, `lo=`, `hi=` or `ci=` for fields or addresses. Up to 500 suggestions appear at a time. Keep typing to narrow the list.
- **Hover** shows the result, template and source of each part, along with any warnings. Check the fields here when a model gives estimates on several scales.
- **Go to Definition** opens the source line for the key, including a row key or a column header for Stata's `r(table)`. For Excel, hover gives the sheet and cell, and for an `.rds` file, its name. Neither has a line to open.
- **Diagnostics** flag missing or ambiguous parts, conflicting labels, unknown formats, empty values, unknown and inapplicable options, and a key two places give differently at the shortcode. Text nearly a shortcode, as `{{< VAR n >}}`, is flagged even in a document that lists no files. So is a [page break](specification.md#page-breaks) or an [include](specification.md#including-markdown-files) where it reads as text, and any other shortcode, as Quarto's `{{< meta title >}}`, which isn't supported. A file older than its `from=` script is flagged at `values:` and at each of its values. A document with no `values:` reads a Quarto project's `_variables.yml`. An unreadable file or duplicate key is reported at `values:`. Invalid defaults and templates are reported on their own lines. A quick fix adds quotes around an unquoted template, or changes text nearly a shortcode to the shortcode it may have meant.

The server never runs R. It reads an `.rds` file itself, and for a model, or what else [needs R](values.md#models), it asks the extension, which runs R where you allowed it, and shows the values once it has them. Another editor's client shows the warning that R is off.

The server reads a file again when its frontmatter or the file changes. A section with no `values:` of its own uses the values of a parent that includes it, if the parent is open. If not, the server doesn't check the section's keys, since its parent may give them. A section can [name the paper](values.md#a-paper-in-sections) whose values it uses, open or not. A section whose own settings show a number otherwise than an open paper that includes it is flagged at `values:`.

### Comment Hover

When hovering over a non-inline comment body (`{#id>>...<<}`), the server displays the associated text — the content between the matching `{#id}` and `{/id}` range markers. CriticMarkup tags are stripped from the displayed text, and the result is rendered as Markdown.

## Bib file pairing

The LSP resolves which `.bib` file a markdown document is paired with using two mechanisms, in order:

1. **Frontmatter `bibliography` field** (aliases: `bib`, `bibtex`) — e.g. `bibliography: refs/library.bib`. Relative paths resolve from the `.md` file directory, then workspace root. `/`-prefixed paths resolve from workspace root, then as absolute OS paths. The `.bib` extension is added automatically if omitted.
2. **Same-basename fallback** — `paper.md` pairs with `paper.bib` in the same directory.

Find References checks the same-named manuscript on disk and paired manuscripts open in the editor. It uses the current editor text, including unsaved changes. If `paper.md` names an existing `library.bib`, its citations are excluded from the results for `paper.bib`, even when both bibliographies contain the same key.

No workspace directory tree scanning is performed. (Go to Symbol in Workspace gets the workspace's `.bib` files from VS Code's file search, not by scanning.)

## Frontmatter Intelligence

The language server provides autocomplete, hover, and diagnostics inside YAML frontmatter blocks. See [Frontmatter reference](specification.md#yaml-frontmatter) for the full list of recognized keys.

### Key Autocomplete

Starting a new line or typing in a frontmatter block automatically offers all recognized keys, filtering out keys already declared in the block. Suggestions are available while the block is still being written, before its closing `---` delimiter is added.

### Value Autocomplete

Known keys offer contextual value completions:

- **Booleans** — `true` / `false`
- **Enums** — accepted values for the key (e.g., `single`, `1.5`, `double` for `line-spacing`)
- **Fonts** — platform-appropriate font suggestions (monospace fonts for `code-font`)
- **CSL styles** — bundled style names plus any previously downloaded styles
- **Font styles** — combinable parts like `bold`, `italic`, `smallcaps`

Typing `:` after a known key automatically opens its value choices, and the list keeps filtering as you type the value. Accepting a key completion also opens the same choices when the key has generated suggestions. You can still invoke completions manually with **Ctrl+Space**.

For comma-separated and inline-array font fields, accepting a suggestion replaces only the item under the cursor.

An item of a YAML block list, as `  - Georgia` after `header-font:`, gets the same hover and checks as a value written after its key, and the value completions an item of the key's inline array gets: fonts and font styles for `header-font`, `header-font-style`, `title-font` and `title-font-style`, and none under a key that takes one value, or under `table-col-widths`, whose `equal` and `auto` export reads only alone.

An item that goes on past its line gets no value completions, and a value completed after a bare `-` gets a space before it. Suggestions open while you type the items of a list with its `-` unindented, as `- Arial` after `header-font:`, before the block's closing `---` is added, as they do for the keys after it.

### Hover

Hovering on a recognized key shows its description, accepted values, and aliases.

### Bibliography Link

The path after `bibliography:` (or `bib:` or `bibtex:`) is a link to the file: Cmd-click it (Ctrl-click on Windows and Linux) to open it. The link goes to the file the server pairs with the document, found as in [Bib file pairing](#bib-file-pairing), and only where that file exists. Under a block list, the link is on the item export reads. The same-basename fallback gets no link, as nothing in the frontmatter names it.

### Diagnostics

| Severity | Condition |
|----------|-----------|
| Error | Invalid value for a known key (e.g., `line-spacing: triple`) |
| Warning | Duplicate key (except `title`, which allows repeats) |
| Warning | An item past the first in a block list under a key that takes one value (`author:` then `- A` and `- B`), of which export uses only one |
| Warning | An item of a block list that's a mapping (`- name: Jane`), which export doesn't read |
| Warning | An item of a block list that goes on past its line, or opens a quote it doesn't close there, of which export reads only the line |
| Warning | A known key indented under another key (`author:` then `  title: Prof`), which YAML reads as part of that key's value, so export doesn't read it. Lines of a value that starts on its key's line, as `abstract: \|`, and keys under `styles:` and `crossref:` aren't flagged |
| Warning | CSL style not found locally (the converter will download it automatically) |
| Warning | Bibliography file not found |
| Information | Unknown key closely resembling a known one ("Did you mean `font-size`?") |
| Information | Case mismatch (`Title` → "Frontmatter keys are case-sensitive. Did you mean `title`?") |

Unrecognized keys that do not closely resemble a known key are silently accepted — Manuscript Markdown does not flag unknown frontmatter keys, since YAML frontmatter is shared by many tools.

### `styles:` Block

Completions, hover, and diagnostics also work inside the `styles:` nested block for sub-properties: `font`, `font-size`, `font-style`, `line-spacing`, `spacing-before`, `spacing-after`, `paragraph-indent`.

### CSL Auto-Download

Non-bundled CSL styles are downloaded automatically by the converter when you run it. Once downloaded, the style appears in the autocomplete list alongside bundled ones.

### Case Sensitivity

Frontmatter keys are case-sensitive — `Title` is not the same as `title`. The language server flags case mismatches as informational diagnostics.

## Configuration

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `manuscriptMarkdown.enableCitekeyLanguageServer` | boolean | `true` | Enable/disable all language server features |
| `manuscriptMarkdown.citekeyReferencesFromMarkdown` | boolean | `false` | Include markdown usages in Find All References when invoked from a markdown file. Off by default because VS Code's built-in Markdown Language Features already reports these |

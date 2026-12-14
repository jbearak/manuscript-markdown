# CLI Tool

Standalone command-line tool for converting between Manuscript Markdown and DOCX, and for exporting Markdown to PDF.

## Installation

### Via setup.sh (recommended)

```sh
./setup.sh
```

This builds the CLI binary and installs it to `~/bin/manuscript-markdown`. Ensure `~/bin` is on your PATH.

### Via bun

```sh
bun run src/cli.ts <input> [options]
```
### Via npx (not currently supported)

`npx manuscript-markdown` is not currently available from npm because this repository/package is private and does not publish a CLI `bin` entry.

## Usage

Conversion direction is auto-detected from the input file extension.

### DOCX to Markdown

```sh
manuscript-markdown paper.docx
```

Produces `paper.md` and `paper.bib` (if citations are present).

For a [multi-file paper](guides/research-paper.md#writing-a-paper-in-separate-files), run the CLI on the parent Markdown file to export the whole paper. Import restores the directives and prints the path of each section it writes. Use `--output` to choose the parent file in an empty folder to keep the original section names. Even with `--force`, import protects existing sections by choosing names such as `intro.imported.md` and updating the new parent to match.

Each warning goes to stderr, as for the tracked formatting changes import accepts, which Markdown has no syntax for (see [DOCX Converter](converter.md)).

### Markdown to DOCX

```sh
manuscript-markdown paper.md
```

Produces `paper.docx`. Automatically loads `paper.bib` if present.

### Markdown to PDF

```sh
manuscript-markdown paper.md --to pdf
manuscript-markdown paper.md --output out/paper.pdf
```

Produces `paper.pdf`: the `paper.docx` that Markdown to DOCX would produce, with the same options (`--bib`, `--template`, `--author`, …, and an existing `paper.docx` reused as the template), laid out as pages as Word lays it out. `paper.docx` isn't written. The PDF has about as many pages as the document has in Word; see [Export to PDF](converter.md#export-to-pdf). A warning goes to stderr for each font the PDF sets in another font.

## Options

| Flag | Applies to | Description | Default |
|------|-----------|-------------|---------|
| `--help` | both | Show help message | — |
| `--version` | both | Show version number | — |
| `--licenses` | — | Show the licenses of the fonts PDF export bundles (the binary embeds them) | — |
| `--output <path>` | both | DOCX→MD: output **base path** (derives `.md` + `.bib`); MD→DOCX: literal output `.docx` path, or `.pdf` path, which exports to PDF | derived from input |
| `--to <format>` | MD→DOCX | `docx`, or `pdf` to export to PDF | `docx`, or `pdf` for a `.pdf` `--output` |
| `--force` | both | Overwrite the main output and companion bibliography. Section files are protected. | `false` |
| `--citation-key-format <fmt>` | DOCX→MD | Citation key format: `authorYearTitle`, `authorYear`, `numeric` | `authorYearTitle` |
| `--bib <path>` | MD→DOCX | BibTeX file path | auto-detect |
| `--template <path>` | MD→DOCX | Template DOCX for styling | auto-reuse existing `.docx` |
| `--no-template` | MD→DOCX | Disable auto-reuse of existing DOCX styles | `false` |
| `--author <name>` | MD→DOCX | Author name | OS username |
| `--blockquote-style <style>` | MD→DOCX | Blockquote paragraph style: `Quote`, `IntenseQuote` | `Quote` |
| `--csl-cache-dir <path>` | MD→DOCX | CSL style cache directory | `~/.manuscript-markdown/csl-cache` |

With `--force`, DOCX→MD keeps the entries of the `.bib` file it overwrites, and the fields of an entry that the converted entry lacks, each written as BibTeX reads it, wherever it was in the entry: a macro, as `month = jan`, stays a macro, and a concatenation, as `"a" # b`, stays whole. The file's `@string` declarations stay too, as they were written, each where it was among the entries, so a field copied with a macro, as `note = extra`, reads as it did.

## Examples

```sh
# Convert DOCX with numeric citation keys
manuscript-markdown paper.docx --citation-key-format numeric

# Convert to DOCX with a template and specific author
manuscript-markdown paper.md --template styles.docx --author "Jane Doe"

# Force overwrite and specify output path
manuscript-markdown paper.docx --output /tmp/draft --force

# Use a specific BibTeX file
manuscript-markdown paper.md --bib references.bib

# Export to PDF, overwriting paper.pdf
manuscript-markdown paper.md --to pdf --force
```

## Zotero

`manuscript-markdown zotero` pushes a bibliography to a Zotero collection, as the extension's **Push Bibliography to Zotero** command does (see [Pushing a Bibliography to Zotero](zotero-roundtrip.md#pushing-a-bibliography-to-zotero)). Zotero 10 or later must be running on the same machine.

```sh
# Once, by a person: Zotero shows a dialog; choose "Always Allow"
manuscript-markdown zotero authorize

# List collections with their keys and paths
manuscript-markdown zotero collections

# See what a push would do, then do it
manuscript-markdown zotero push refs.bib --collection "Planned Births" --update --dry-run
manuscript-markdown zotero push refs.bib --collection "Planned Births" --update
```

| Option | Description |
|--------|-------------|
| `--collection <collection>` | The collection's key, its path (`"Parent / Child"`), or a name only one collection has. A top-level collection's path is its name, so when a collection inside another has the same name, give the top-level one's key. Required. |
| `--library <library>` | `user` for My Library (the default), or a group library's id or name. |
| `--update` | Also replace matched items' field values that differ from the bibliography's. Without it, push only adds entries to the collection, creating those Zotero lacks. |
| `--dry-run` | Print the plan and write nothing. Needs no key. |

`authorize` saves the key, per Zotero instance, in `~/.manuscript-markdown/zotero-keys.json`, readable only by you. A key allowed with **Allow** rather than **Always Allow** is good for one write and isn't saved. When the environment variable `ZOTERO_LOCAL_API_KEY` is set, push uses it instead. A push that needs a key and has none stops before writing and says to run `authorize`, rather than waiting on a dialog nobody may be watching.

Exit codes: 0 when everything planned was written (or with `--dry-run`), 1 when Zotero couldn't be reached, refused a write, didn't say whether it made one, or the library changed during the push, and 2 for a usage error.

# CLI Tool

Standalone command-line tool for converting between Manuscript Markdown and DOCX, and for exporting Markdown to PDF or HTML.

## Installation

Download the executable for your computer from [GitHub Releases](https://github.com/jbearak/manuscript-markdown/releases/latest). Choose the binary, not the `.sha256` checksum or the `.vsix` editor extension.

| Computer | File |
| --- | --- |
| Mac with Apple silicon | `manuscript-markdown-darwin-arm64` |
| Intel Mac | `manuscript-markdown-darwin-x64` |
| Linux x64 | `manuscript-markdown-linux-x64` |
| Linux ARM64 | `manuscript-markdown-linux-arm64` |
| Windows x64 | `manuscript-markdown-windows-x64.exe` |

On macOS or Linux, rename the download to `manuscript-markdown`. In its folder, run `chmod +x manuscript-markdown` and then `./manuscript-markdown --version`. On Windows, rename it to `manuscript-markdown.exe` and run `.\manuscript-markdown.exe --version` in PowerShell.

The examples below assume the executable is on your `PATH`. Otherwise use its full path or `./` (macOS or Linux) or `.\` (PowerShell) from its folder.

### Try it from a source checkout

With [Bun](https://bun.sh) installed, run these commands from the repository root. The sample bibliography is already beside the manuscript.

```sh
bun install
bun run src/cli.ts sample.md --output trial.docx
bun run src/cli.ts trial.docx --output returned
bun run src/cli.ts sample.md --output trial.pdf
```

Look for `trial.docx`, `returned.md`, `returned.bib` and `trial.pdf`. Compare the citation keys in `returned.md` with the entries in `returned.bib`. To build your own executable in `bin/`, run `bun run build:binary`, which needs Bun 1.5 or later.

## Usage

The input extension determines the direction. By default the output goes beside the input. If it exists, choose another name with `--output`. **Both `--force` and `--replace-target` can discard a coauthor’s Word edits.** Import their copy first.

```sh
manuscript-markdown paper-reviewed.docx --output review
manuscript-markdown paper.md --output next-draft.docx
```

The first command creates `review.md` and, for a document with citation data, `review.bib`. [Reconcile the drafts](guides/review.md#bring-back-a-reviewers-copy) before running the second command.

### DOCX to Markdown

```sh
manuscript-markdown paper.docx
```

Produces `paper.md` and `paper.bib` (if citation data is present). If the paper has a `bibliography:` field that names a file in the same folder or one below it, and neither that file nor `paper.bib` exists, the bibliography goes by that name instead. To bring a coauthor's edits into the paper you exported, pass `--force`. Its files come back [as you wrote them](converter.md#what-a-round-trip-changes), apart from what was changed in Word. If the document stores a [shared bibliography path](guides/review.md#shared-bibliographies), check the imported `bibliography:` field before previewing. It can still point to the original file.

For a [multi-file paper](guides/research-paper.md#writing-a-paper-in-separate-files), run the CLI on the parent Markdown file to export the whole paper. Import restores the directives, writes each section to the file it came from, and prints its path. With `--force`, it replaces sections that are already there. Without it, they stay, and import chooses names such as `intro.imported.md` and points the new parent there.

Each warning goes to stderr, as for the tracked formatting changes import accepts, which Markdown has no syntax for (see [DOCX Converter](converter.md)).

### Markdown to DOCX

```sh
manuscript-markdown paper.md
```

Produces `paper.docx`. Automatically loads `paper.bib` if present.

If `paper.docx` is a symbolic link to a [shared Word document](guides/onedrive-sharepoint.md), check where it points before updating it in place.

```sh
ls -l paper.docx
manuscript-markdown paper.md --replace-target
```

In Command Prompt on Windows, use `dir paper.docx` instead of `ls -l paper.docx`.

`--replace-target` keeps the link and overwrites its destination without prompting. The link must lead to an existing regular file with the export format’s extension (`.docx`, `.pdf` or `.html`). If the target changes during export, check for new edits before retrying. Use `--force` only if you want to replace the link itself with a local file. The two flags are mutually exclusive.

Before writing, the CLI saves the original in a temporary folder. If that fails, it leaves the target untouched. If writing or the final link check fails, look for **Recovery copy** in the error message. Move that file somewhere permanent before your system clears temporary files. Compare it with the shared file and version history before restoring anything.

The final check verifies that the link still points to the file just written. Sync can still replace it afterward. Wait for sync to finish and open the shared copy to verify the result.

### Markdown to PDF

```sh
manuscript-markdown paper.md --to pdf
manuscript-markdown paper.md --output out/paper.pdf
```

Produces `paper.pdf`: the `paper.docx` that Markdown to DOCX would produce, with the same options (`--bib`, `--template`, `--author`, …), laid out as pages as Word lays it out. `paper.docx` isn't written, nor read unless `--template` names it. The PDF has about as many pages as the document has in Word; see [Export to PDF](converter.md#export-to-pdf). A warning goes to stderr for each font the PDF sets in another font.

### Markdown to HTML

```bash
manuscript-markdown paper.md --to html
manuscript-markdown paper.md --output out/paper.html
```

Produces `paper.html`, one web page with its images in it and no comments. See [Export to HTML](converter.md#export-to-html).

To show the paper without its markup, as it reads once every tracked change is accepted, add `--accept-changes` to either export. See [Export with changes accepted](converter.md#export-with-changes-accepted).

### Word counts

```sh
manuscript-markdown paper.md --word-count
```

Prints the number of words in the whole paper, then in each section, and writes no files.

```text
4210  Total
 250  (before the first heading)
1460  Methods
 620    Data
 790    Analysis
2500  Results
```

The count accepts every [tracked change](criticmarkup.md) and leaves out reviewers' comments (`{>>like this<<}`) and frontmatter. A section's number includes its heading and its subsections. Sections in [included files](guides/research-paper.md#writing-a-paper-in-separate-files) count where the paper includes them.

It also leaves out

- **Tables**, whether pipe, grid, HTML or [embedded](embedded-tables.md).
- **Figures**, with their captions. An image's alt text doesn't count, even without a figure label. Nor does a [Mermaid diagram](specification.md#diagram-captions)'s code.
- **Table captions**, as in `: Rates by region {#tbl-rates}`, and [captions you number yourself](specification.md#figure-and-table-captions-in-a-working-draft) in a `figure-caption` or `table-caption` style block.
- **HTML comments**, `<!-- like this -->`.
- **Included files you mark** with `word-count=false`, as in `<!-- include: appendix.md word-count=false -->`.

A shortcode, such as `{{< var age.estimate digits=1 >}}`, counts as one word. Everything else counts as written, including footnotes and code. Word's own count can differ.

In VS Code, hover over the word count in the status bar to see the same list. The numbers match the command's when the status bar counts [accepted changes](configuration.md). Otherwise the list counts the text as written, with deleted text and comments in.

With a `.docx`, the command counts the Markdown that import would create, so you can check a coauthor's copy without converting it. Import puts footnotes at the end, so they count in the last section.

### Files outside the project

A paper can use images, tables, sections and values files from its own folder, the Git, Quarto or RStudio project it's in, and the folder you run the CLI in. Export leaves out any other and warns (see [Files a paper can use](specification.md#files-a-paper-can-use)). To allow another folder, add `--root`, once for each.

```sh
manuscript-markdown paper.md --root ../shared
```

### Citation styles

The [23 bundled styles](zotero-roundtrip.md#bundled-styles) work offline on the first run. For AMA, set `csl: american-medical-association` in the Markdown frontmatter. You can use the CLI without installing the VS Code extension.

For other styles, use the short name, for example `csl: the-lancet`. DOCX, PDF and HTML export automatically download missing styles from the [CSL styles repository](https://github.com/citation-style-language/styles-distribution) and cache them for later use. A value ending in `.csl` tells the CLI to look for a local file first. If a bare filename such as `american-medical-association.csl` is missing, export warns about the missing file and can still use the cached or bundled style.

To install a style before going offline or retry a failed download, run

```sh
manuscript-markdown --install-csl the-lancet
```

The CLI keeps its own cache separate from VS Code’s. If you use `--csl-cache-dir`, pass the same directory when installing and exporting.

If a download fails, export finishes without CSL formatting. Check the short name in `csl`, then run the install command shown in the warning. Once the style is installed, export again with a new output name, for example `manuscript-markdown paper.md --output styled.docx`.

## Options

Export options apply to Word and PDF. HTML takes them too, but for the Word template, author and blockquote style. For the table width limits, see [format selection](specification.md#format-selection-on-docxmd-conversion).

| Flag | Applies to | Description | Default |
|------|-----------|-------------|---------|
| `--table-indent <n>` | DOCX→MD | Spaces per HTML table indent level | `2` |
| `--pipe-table-max-line-width <n>` | DOCX→MD | Width limit for pipe tables | `120` |
| `--grid-table-max-line-width <n>` | DOCX→MD | Width limit for grid tables | `120` |
| `--always-use-comment-ids` | DOCX→MD | Give even non-overlapping comments IDs | `false` |
| `--tracked-change-attribution` | DOCX→MD | Keep each tracked change's author and time as [attribution](criticmarkup.md#change-attribution) after it | `false` |
| `--colors <scheme>` | Export | Alert colors, `GitHub` or `Guttmacher` | `Guttmacher` |
| `--to md` | Export | Write `name.resolved.md` with each [value](values.md#quarto-and-other-tools), included section and included table filled in, for other tools. It's written even with value warnings: a value with a warning is still filled in where it has text, and only one that can't be read stays as its shortcode; add `--strict` to write nothing then | — |
| `--accept-changes` | PDF, HTML | Show the paper with its [tracked changes accepted](converter.md#export-with-changes-accepted) | `false` |
| `--check <docx>` | Export | List the values in a .docx that differ from what the values files give now, each with [the sentence it's in](values.md#staying-current), and fail if any does | — |
| `--word-count` | both | Print the [number of words](#word-counts), overall and by section, with tracked changes accepted. Converts nothing | `false` |
| `--strict` | Export | Stop, writing nothing, while any [value](values.md#typos) has a warning, as `value-strict: true` does. Each value's warning names its place, as `paper.md:12:5:`, or `sections/methods.md:3:10:` for one in an included section | `false` |
| `--read-rds` | both | Read models, and what else [needs R](values.md#models), from `.rds` [values files](values.md#from-an-rds-file) and [embedded tables](embedded-tables.md#r-rds) by running your own `Rscript`, from your `PATH` or where R's installers put it. Other `.rds` files are read without it. Needs R 4.4.0 or later, or an older one with its fix for .rds files. Only for files you trust, as opening one can run code it holds | `false` |
| `--help` | both | Show help message | — |
| `--version` | both | Show the version, as `2.1.0`. An executable built from a git checkout between releases adds its commit, as `2.1.0 (92d7249a)`, so a project can say which build it needs | — |
| `--licenses` | — | Show the licenses of the fonts PDF export bundles (the binary embeds them) | — |
| `--output <path>` | both | DOCX→MD: output **base path** (derives `.md` + `.bib`); MD→DOCX: literal output `.docx` path, or `.pdf` or `.html` path, which exports to that | derived from input |
| `--to <format>` | Export | `docx`, `pdf` or `html` | `docx`, or `pdf` or `html` for an `--output` with that extension |
| `--force` | both | Overwrite the main output and companion bibliography. On import, that includes the [sections](guides/research-paper.md#bringing-word-edits-back) of a multi-file paper. Symlinks to the output become regular files. | `false` |
| `--replace-target` | Export | Write through an existing symlink to a Word, PDF or HTML file. | `false` |
| `--citation-key-format <fmt>` | DOCX→MD | Citation key format: `authorYearTitle`, `authorYear`, `numeric` | `authorYearTitle` |
| `--bib <path>` | Export | BibTeX file path | auto-detect |
| `--root <folder>` | both | Also let the paper use files in this folder, [outside its project](#files-outside-the-project). Can be repeated | — |
| `--template <path>` | Export | Word file to take [styles, page setup, headers and footers](converter.md#template-support) from. It can be the file export replaces | default styles |
| `--author <name>` | Export | Author name | OS username |
| `--blockquote-style <style>` | Export | Blockquote paragraph style: `Quote`, `IntenseQuote`, `GitHub` | `GitHub` |
| `--install-csl <name>` | standalone | Install a CSL style by short name without converting a document | — |
| `--csl-cache-dir <path>` | Export, `--install-csl` | CSL style cache directory | `~/.manuscript-markdown/csl-cache` |

With `--force`, DOCX→MD changes only what the Word file adds to or changes in the `.bib` file there, and leaves the rest of its text as it is: comments, notes, `@string` declarations, line ends and entries that say the same, whatever their order, spacing and delimiters. An entry that reads otherwise in the Word file is replaced where it stands, with the fields only yours has kept as written, as a macro in `month = jan`. Import takes the Word file's value of a field even where you've edited yours since the export, and adds back an entry you've deleted since. New entries go at the end. Each comes with the `@string` declarations it uses that your file lacks, or with the text of one your file declares otherwise. If a key is repeated, only its last entry can change, as that's the one the preview and export read.

If an entry's braces or quotes don't pair, import can't tell where it ends. It then warns you, changes no entry and puts the new ones after the last entry before that place.

Import stops before it writes anything if the `.bib` file isn't UTF-8. Save it as UTF-8 and import again.

## Examples

```sh
# Convert DOCX with numeric citation keys
manuscript-markdown paper.docx --citation-key-format numeric

# Convert to DOCX with a template and specific author
manuscript-markdown paper.md --template styles.docx --author "Jane Doe"

# Replace paper.docx, keeping the styles, headers and footers set in it
manuscript-markdown paper.md --template paper.docx --force

# Force overwrite and specify output path
manuscript-markdown paper.docx --output /tmp/draft --force

# Use a specific BibTeX file
manuscript-markdown paper.md --bib references.bib

# Export to PDF, overwriting paper.pdf
manuscript-markdown paper.md --to pdf --force

# Export to one web page
manuscript-markdown paper.md --to html

# Export a clean PDF, with tracked changes accepted
manuscript-markdown paper.md --to pdf --accept-changes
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

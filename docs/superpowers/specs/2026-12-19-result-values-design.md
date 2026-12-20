# Values from analysis output in sentences

## Summary

Results sentences hard-code numbers today, so a rerun of the analysis means finding and retyping each estimate. This feature lets a sentence name a value that an R pipeline (or any program) wrote to a file:

```markdown
---
values:
  - results/values.json
  - results/model1.csv prefix=m1
---

We surveyed {{< var n_women >}} women. Each year of age raised the odds by
{{< var m1.age.estimate digits=2 >}} (95% CI {{< var m1.age.conf.low digits=2 >}}
to {{< var m1.age.conf.high digits=2 >}}).
```

The preview and Word show the numbers. The Word file keeps which key each number came from, so a coauthor's edits come back on import, and a changed number comes back as a substitution to accept or reject.

Quarto has the same shortcode (`{{< var key >}}`, read from `_variables.yml`) but no formatting and no way back from Word. We borrow the syntax so Quarto users recognize it.

## Decisions

| Question | Decision |
| --- | --- |
| Inline syntax | Quarto's shortcode, `{{< var key [options] >}}` |
| Where values come from | Files listed in frontmatter `values:`, one or a list |
| File formats, first version | JSON, YAML (nested), CSV and TSV |
| File formats, later | Excel and Stata, through the lazy readers |
| Who formats | Strings as written. Numbers as written unless document or per-use digit settings say otherwise. Templates later. |
| A coauthor changed a number in Word | Import writes `{~~{{< var key >}}~>new text~~}` |

## Syntax

```
{{< var KEY [digits=N] >}}
```

- The opener is `{{<` followed by spaces, `var`, and spaces. The closer is spaces then `>}}`. Spaces inside may be one or more, as in Quarto.
- `KEY` is a run of letters, digits, `_`, `-` and `.`, not starting or ending with `.`. None of these is syntax anywhere a shortcode can be. A file's names with other characters give them as `_`: broom's `(Intercept)` row is `_Intercept_`, and `age 18-24` is `age_18-24`. (An earlier draft allowed quoted keys; review found their characters could act as syntax in tables and tracked changes, so they were dropped.)
- Options follow the key as `name=value`, the embed directive's form. The first version reads `digits`. Unknown options are a warning and are ignored.
- `\{{< var x >}}` is literal text, as other syntax is escaped.
- `{{` starts no other syntax in the codebase (checked against `criticSpanAt`, `citation-syntax.ts` and the grammar), and `{{<` can't open a CriticMarkup span, whose second character is one of `+ - = ~ > # /`.

### Where a value is read

| Context | Read as a value |
| --- | --- |
| Paragraphs, headings, list items, blockquotes | Yes |
| Footnotes | Yes |
| Figure and table captions | Yes |
| Pipe, grid and HTML table cells written in the document | Yes |
| Cells of an embedded table (`<!-- embed: … -->`) | No, as with other Manuscript syntax in embeds |
| Link text | Yes. Link destinations and titles: no |
| Image alt text | No, as written, like citations |
| Code spans, code blocks, math | No |
| Inside CriticMarkup, including a highlight (`=={{< var x >}}==`) | Yes, the change holds the value. The highlight grammar excludes `}` inside a span today, so this case needs a grammar change and a parity test. |

### One reader, one resolver

The recognizer goes only in `src/inline-syntax.ts` (see `CLAUDE.md`, "One reader for inline syntax"), with a token rule on the preview side and on the export side, coverage in `src/syntax-parity.test.ts`, and a matching pattern in `syntaxes/manuscript-markdown.json`.

What a value shows (reading the listed files, looking up the key, formatting, missing keys) is decided in one module, `src/values.ts`, which the preview, export and the language server all call. This follows the citation engine's rule in `CLAUDE.md`. Each side only wraps the result in its own markup.

## Frontmatter

```yaml
values: results/values.json
```

or

```yaml
values:
  - results/values.json
  - results/model1.csv prefix=m1
  - results/model2.csv prefix=m2
```

- `values` takes a scalar, a block list or an inline list (`parseInlineArray`). Each item is a path, relative to the Markdown file, then embed-style options. Paths with spaces are quoted, as in embed directives.
- `prefix=NAME` puts `NAME.` before every key the file gives. Without it, two model tables from `broom::tidy()` would both give `age.estimate`.
- Keys from all files merge into one map. Where two files, or two rows, give the same key, the first wins and the editor warns on the later one.
- A key is a flat string once read. A name that already holds a dot (`conf.low`) and a nested path (`conf` then `low`) both give `conf.low`, which is a duplicate under the rule above.
- `values` is not a Pandoc or Quarto key (Quarto uses `params` and `variables`), so it can't collide with keys kept for other tools.
- Export keeps the `values` list in the Word file's custom properties, as it keeps embed directives (`MANUSCRIPT_EMBED_DIRECTIVES_*`), so import writes it back.

## File formats

Every reader produces a flat map from key to value, where a value is a string or a number.

### JSON

- Nested objects give dotted keys: `{"m1": {"age": {"est": 1.23}}}` gives `m1.age.est`.
- A one-element array is its element, since `jsonlite::write_json` without `auto_unbox = TRUE` writes `1.23` as `[1.23]`. Longer arrays give index keys: `x.0`, `x.1`.
- Numbers are numbers, kept with their text as written in the file, so `1.50` shows as `1.50` and `1e-5` as `1e-5`. `JSON.parse` alone loses that text, so the reader takes it from the source (the reviver's source access where the runtime has it, or a small tokenizer). Strings are strings. `true` and `false` are the strings `true` and `false`. `null` is a missing value: the key exists, and a use of it warns.

### YAML

- Read with the `yaml` package (ISC), all of YAML 1.2, in a bundle of its own (`out/yaml.js`) that loads the first time a document lists a YAML file. Nesting gives dotted keys, as in JSON. Anchors, flow collections and block scalars are read.
- It reads with the failsafe schema and types values as the other readers do: a plain scalar that matches JSON's number grammar is a number, `null`, `Null`, `NULL`, `~` or none is missing, and anything else, or anything quoted or in a block, is a string. This avoids YAML 1.1 surprises (`no` as false, `007` as 7).
- A key that's a list or a mapping is skipped with a warning. Text that isn't YAML is an error naming its line. Aliases that stand for more than a million values, or nesting deeper than 256, stop the read with an error.
- An earlier version used a hand-written subset reader; review kept finding valid YAML it misread, so it was replaced.

### CSV and TSV

- Read with the embed reader (RFC 4180).
- The first row names the fields. The first column holds each row's key. Each other cell gives `rowkey.field`. So `broom::tidy()` output saved as CSV:

  ```csv
  term,estimate,conf.low,conf.high
  age,1.23,1.01,1.50
  ```

  gives `age.estimate`, `age.conf.low` and `age.conf.high`.
- With exactly one value column, the bare row key is also defined: a `name,value` table gives `n_women`.
- A cell, its spaces at either end trimmed, is a number where JSON would read its text as one, as in the other formats. Otherwise it's a string, as written. So `1,25` is text: write numbers with a point and set `value-decimal-mark`.
- An empty cell is a missing value.

### Excel and Stata (later)

Same layout as CSV, with the `sheet=` and `range=` options of embed directives. Cells use their displayed value, as embedded tables do. They load through `xlsxParser()` and `dtaParser()` at the point of use, so nothing loads at startup.

## Formatting

- A string is shown as written.
- A number is shown as written in the file (for JSON, see above), unless digit settings apply:

  | Frontmatter | Per use | Meaning |
  | --- | --- | --- |
  | `value-digits` | `digits=` | Round or pad to N decimals, or `source` |
  | `value-decimal-mark` | | `source`, `point`, `comma`, `midpoint` |
  | `value-digit-grouping` | | `source`, `none`, `comma`, `period`, `space`, `thin-space` |

  These mirror `table-digits`, `table-decimal-mark` and `table-digit-grouping`, and reuse their formatting code. The default is `source`.
- R's side matters too. `jsonlite::toJSON` and `write_json` round numbers to 4 decimal places by default (`digits = 4`), and R prints `1.50` as `1.5`. The docs should recommend `write_json(x, path, auto_unbox = TRUE, digits = NA)`, and strings from R (`sprintf`, `format`) where trailing zeros matter. Check this against jsonlite's current docs before writing ours.
- `digits=` on a string value is a warning and the string is shown as written.

### Templates (later, after feedback)

A sketch, not part of the first version: a single-line frontmatter key per template, such as `value-format-ci: "{est} (95% CI {lo} to {hi})"`, applied with `{{< var m1.age format=ci >}}`, where each `{name}` is a field under the key. Whether R users want this, or prefer to format in R, is the question for feedback.

## Preview

- A value shows its formatted text, marked so a hover shows the key and file.
- A missing key shows the shortcode as written, marked as missing, as a missing citation is.
- The preview refreshes when a listed file changes on disk, as when `targets` rewrites it.
- The markup modes treat a value like any other text in a change.

## Word export

- Each value is a field whose result is the formatted text:

  ```
  ADDIN MANUSCRIPT_VALUE {"src":"{{< var m1.age.est digits=2 >}}","shown":"1.23"}
  ```

  `src` is the shortcode as written, so import restores its options and spacing. `shown` is the text export wrote, so import can tell whether someone changed it.
- The result takes the formatting, comments and tracked changes around the shortcode, as a citation's does.
- A missing key goes to Word as the same field, with the shortcode's text as its result and as `shown`, and a warning. Import then restores it as the shortcode, as it would any value.
- In deleted text (`{--…--}`, or the old side of a substitution), the field is written with its instruction as `w:delInstrText`, as export already does for `REF` and `NOTEREF` fields. Export writes deleted citations as plain text instead, because Zotero may refresh deleted fields. Nothing refreshes this field, so the `REF` precedent applies. Phase 0 confirms it.
- PDF export lays out the `.docx`, so it gets the same text.
- To verify before building the rest (phase 0): that this field doesn't set Word's unsaved-changes flag (the 12 invariants in the `md-to-docx.ts` header, which list Zotero fields as a known case where Word recalculates on open and marks the file changed); that Word's F9 and "Update field" leave an `ADDIN` field's result alone, as they do for Zotero's; how LibreOffice shows and saves it; and how Word for the web and OneDrive co-authoring treat it. If any of these fail, the carrier changes (a content control with a tag is the alternative) and this section is rewritten.

## Word import

| What the Word file has | Import writes |
| --- | --- |
| The field, its text equal to `shown` | `src` |
| The field, its text changed without tracking | `{~~src~>new text~~}`, with a warning |
| The field, its text changed with tracked changes | `{~~src~>new text~~}`, credited to the change's author and date |
| The field deleted with tracking | `{--src--}` |
| The field inserted with tracking (copied from elsewhere) | `{++src++}` |
| A comment whose range starts or ends inside the field | The range moved to the field's edges |
| The field unlinked in Word (Ctrl+Shift+F9) | Plain text. Nothing can tell it was a value. |
| Plain text shaped like a shortcode, outside any field (typed by a coauthor, or escaped in the Markdown) | Escaped, `\{{< var x >}}`, so it stays text, as import escapes text shaped like a citation |

These rows are what the design wants, not what import does today. Before building them, phase 0 checks the importer's precedents in `src/converter.ts`: what it does with a Zotero field whose displayed text a coauthor changed, how it handles a tracked change or comment that cuts through a field, and how it reads `MANUSCRIPT_EMBED_DIRECTIVES_*` back.

Import compares with `shown`, not with the current file, so rerunning the analysis between export and import doesn't make every value look edited.

## Editor

- Completion of keys after `{{< var `, with each key's value and file.
- Hover on a value shows its formatted text, raw value, and file.
- Go to definition opens the file at the key's line (JSON, YAML) or row (CSV).
- Diagnostics: missing key, unreadable or unsupported file, YAML outside the subset (with its line), duplicate keys, `null` or empty values, `digits=` on a string, unknown options.
- The language server watches listed files, as it watches the `.bib`.

## Phases

0. **Word field spike.** Write a `.docx` with `MANUSCRIPT_VALUE` fields by hand from the export code. Check the unsaved-changes flag, F9, LibreOffice, Word for the web, and editing a value with and without tracked changes. Decide the carrier.
1. **First version.** Syntax, `values:` frontmatter, JSON, YAML subset, CSV and TSV readers, digit settings, preview, export, import, editor features, docs. Then ask r/rstats about formatting and file layout.
2. **After feedback.** Templates, Excel and Stata sources, default formatting changes.

## Phase 0 findings (2026-12-19)

Six hand-built `.docx` files, each with an `ADDIN MANUSCRIPT_VALUE` field showing `1.23`, run through today's importer and through a LibreOffice re-save. Word isn't installed on the test machine, so the Word checks are still open.

What import does today: it keeps the field's text and drops its code. Tracked changes inside the field already come back as CriticMarkup.

| Case | Import today | After a LibreOffice save |
| --- | --- | --- |
| Plain | `1.23` | Field kept |
| Text changed, untracked | `1.25` | Field kept |
| Text changed, tracked | `{~~1.23~>1.25~~}` | Field kept, change inside it |
| Field deleted, tracked (`w:delInstrText`) | `{--1.23--}` | Field code moved out of the deletion. Only the text is deleted. |
| Field inserted, tracked | `{++1.23++}` | Field code moved out of the insertion. Only the text is inserted. |
| Comment starting inside the field | Range kept inside: `1.{==23 per==}` | LibreOffice moved the range's start past the field's end |

What this changes in the design:

- LibreOffice keeps the instruction, `ADDIN MANUSCRIPT_VALUE {…}`, dropping only its leading space and writing the JSON's quotes as `&quot;`. Import reads the instruction after trimming spaces.
- LibreOffice moves a deleted or inserted field's code out of the change. Import has to read "every character of the field's text deleted" as a deleted value, and "every character inserted" as an inserted value, whether or not the code is inside the change.
- The rest of the import table holds. The importer already turns tracked changes inside a field into CriticMarkup, so the new work is to recognize `MANUSCRIPT_VALUE`, compare the text with `shown`, and write `src` in place of the text.

Still to check in Word, before release (the owner chose to build phase 1 on these results first): the unsaved-changes flag on open, F9 and Update Field on an `ADDIN` field, editing a value with and without track changes, and Word for the web with OneDrive co-authoring.

## Build status (2026-12-19)

The JSON slice is built: `valueSpanAt` in `src/inline-syntax.ts`, the resolver and JSON reader in `src/values.ts`, the preview rule, the export field, import (`markValueResult`, `resolveValueFields` in `src/converter.ts`), the grammar pattern, the parity fuzzer, and `src/values.test.ts`. How it differs from the design above:

- `values:` isn't a key `parseFrontmatter` reads. `values.ts` reads it from the frontmatter's lines, and export keeps it among the keys for other tools, so it comes back from Word as written, the block list and `prefix=` too.
- `digits=` rounds JSON's number text itself (`roundedNumber`), half up, as JSON's `.` is always the decimal mark. The table-number parser reads `1.234` as ambiguous, so it isn't used.
- Where values work, as built:

  | Context | As built |
  | --- | --- |
  | Paragraphs, headings, list items, blockquotes, notes, pipe and grid table cells, links, highlights, inside CriticMarkup | A field, back as the shortcode |
  | Figure and table captions | The number as text, with a warning. Import reads a caption only with its number and citation fields, so the number comes back, not the shortcode. A follow-up can teach the caption reader value fields. |
  | HTML table cells written in Markdown, comment bodies, image alt text | The shortcode as text, as citations are there |
  | A table import writes as HTML (Word merged its cells) | The value's number, as an HTML cell holds no value |

- Import warns wherever it keeps a value's field as text: a comment, link or formatting on part of it. A comment that starts or ends inside the field is one such case; LibreOffice moves that range out of the field when it saves.
- A value whose text a coauthor deleted without tracking comes back as `{--…--}`, with a warning.
- Import writes each value through a placeholder: its braces around the shortcode's other characters as private-use characters (U+E209, U+E220 to U+E27E), each shifted by a random key new for each import, so the placeholder is as long as the shortcode, which the Markdown writer's escaping leaves alone, restored to the shortcode at the end, as cross-references are. Only placeholders this import wrote are restored, so a document's own private-use text stays as it is. The placeholders stay (owner's decision, 2026-12-19). The writer escapes text items after joining them, and escapeMarkdownChars, the HTML block and tag checks, HTML cells, the brace after an image and grid tables' widths each read the joined text, so a value can't be marked to write as it is. Removing them would mean carrying protected ranges through each of those passes, the same layer in another form, or rewriting the writer to emit segments that carry their own escaping. Checking that work found that cross-references in a note with a picture were read before the note was read again with its images, and so lost; they're now read after, as values are.
- A values file on another machine (a Windows network share the document isn't on) isn't read, as an embed's isn't.
- The YAML, CSV and TSV readers and the frontmatter number settings (`value-digits`, `value-decimal-mark`, `value-digit-grouping`) are built too: YAML in `src/yaml-values.ts` with the `yaml` package as a lazy bundle, the rest in `src/values.ts`, tested in `src/value-readers.test.ts`. A file of an extension none reads is warned of without being read.
- The editor's features are built: `src/lsp/value-language.ts`, with shortcodes found by `scanValues` (`src/lsp/crossref-language.ts`) through the preview's parser, so none in code, comments or alt text. The server keeps each document's values until its frontmatter or a listed file changes, which the client's watcher reports. Completion lists at most 500 keys starting with what's typed and asks again as more is typed. Diagnostics give export's own messages. A file's problems (not found, not read, a key given twice) and a number setting's show at the `values:` key; a decimal mark or grouping not known shows at its value, from the frontmatter schema. A section with no `values:` of its own uses the values of a parent open in the editor that includes it; with none open, its keys aren't checked, as its parent may give them. The preview refreshes when a JSON or YAML file it read changes, as it does for an embedded CSV or TSV.
- The user docs are `docs/values.md`, linked from the user guide's index, the README, the frontmatter table in `docs/specification.md` and `docs/language-server.md#values`.
- Not built yet: values in captions (they export as text).

## Tests

- Each reader: keys produced, types, missing values, duplicates, diagnostics. Property tests for JSON and YAML flattening (nested input to dotted keys and back).
- `syntax-parity.test.ts`: the new span read the same by preview and export.
- Round trip: Markdown to Word and back gives the same Markdown, for values in each context above, inside changes and comments, and with options.
- Import: each row of the import table, from `.docx` fixtures edited in Word.
- Dirty flag: the export passes the existing invariant checks.

## Settled questions

- Values stay editable in Word. A coauthor's edit comes back for review on import, so the carrier is a field, not a locked content control (unless phase 0 rules the field out).
- No automatic pairing. A values file is read only when `values:` lists it.
- With no digit settings, numbers show as written in the file.

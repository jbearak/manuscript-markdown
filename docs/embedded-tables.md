# Embedded Tables

Tables can be written directly in your document as [pipe tables](specification.md#pipe-tables), [grid tables](specification.md#grid-tables), or [HTML tables](specification.md#html-tables). When your data lives in an external file — a [spreadsheet](#xlsx), a [CSV or TSV](#csv-and-tsv) export, a [Stata dataset](#stata-dataset-dta), an [R object](#r-rds), or a shared [markdown file](#markdown) — you can embed it instead using a single directive. The embedded table behaves identically to an inline table for formatting, preview, and Word export.

To quote one number from a table in a sentence, see [Put numbers from an Excel table in your paper](guides/values-excel.md).

Need a numbered caption and a cross-reference? [Use a Markdown table or include a complete Markdown section](guides/journals/figures-and-tables.md#bring-in-results-from-another-file). External data embeds can have a styled title paragraph, but they don’t create a numbered caption.

## Try a CSV table

Save this as `visits.csv` beside `paper.md`.

```csv
Garden,Visits
North,18
South,24
```

On a line by itself in `paper.md`, add the following directive.

```markdown
<!-- embed: visits.csv -->
```

Preview the manuscript. Look for two columns and two gardens. Change `24` in the CSV, save it and export again to see the new count. If someone edits the table in Word, [update the CSV yourself](#round-trip-behavior) before the next export.

[Excel sheets and ranges](#xlsx) · [Markdown tables](#markdown) · [Number formats](#numeric-formatting) · [Landscape pages](#landscape-pages-for-wide-tables) · [Errors](#errors-and-diagnostics)

## Syntax

`include:`, `embed:` and Quarto's `{{< include visits.csv >}}` are interchangeable, with the same options. For a Markdown file, add `tables-only=true` to extract its tables. Each spelling otherwise [includes the whole section](specification.md#including-markdown-files).

```markdown
<!-- embed: <path> [sheet=<name>] [range=<ref>] [headers=<n>] [text-formatting=false] [tables-only=true] [word-count=false] -->
```

File paths are resolved relative to the markdown file containing the directive, and name files in [the paper's project](specification.md#files-a-paper-can-use). All values (including the file path) support optional single or double quotes to allow spaces:

```markdown
<!-- embed: "my data/results.xlsx" sheet='Sheet One' range=A1:F20 headers=2 -->
```

Bare paths can also contain spaces, as in `<!-- embed: my data/results.csv headers=1 -->`. The path ends at the first `key=value` option. Quote the path if a filename contains text that looks like an option, such as `headers=1`.

### Parameters

| Param | Applies to | Default | Description |
|-------|-----------|---------|-------------|
| `sheet` | .xlsx, .rds | First sheet or table | Sheet name or 1-based index. For .rds files, a table's name or place in its list. |
| `range` | .xlsx | Auto-detect bounding rectangle | Cell range (e.g. `A1:F20`) or named range |
| `headers` | .csv, .tsv, .xlsx, .dta, .rds | `1` (.csv/.tsv/.xlsx), variable names (.dta) or column names (.rds) | Number of header rows. For .dta and .rds files, replaces the names. |
| `text-formatting` | .xlsx | `true` | Keep bold, italics and other text formatting from Excel. `false` embeds plain text. |
| `tables-only` | .md, .qmd | `false` | Extract just the tables and their formatting directives. |
| `word-count` | .md, .qmd | `true` | `false` leaves the file, and any files it includes, out of the [word count](cli.md#word-counts). Preview and export still show it. |

## File Types

| Format | What is embedded |
|--------|------------------|
| `.xlsx` | A worksheet, cell range, or named range; merged cells and text formatting are preserved |
| `.csv` | Comma-separated rows, with configurable header rows |
| `.tsv` | Tab-separated rows, with configurable header rows |
| `.md` or `.qmd` with `tables-only=true` | Pipe, Pandoc grid, and HTML tables from another Markdown file |
| `.dta` | A Stata dataset with variable names, value labels, display formats, and missing values |
| `.rds` | An R data frame, matrix, `table()` or model, or one from a list of them |

### CSV and TSV

Embed a comma-separated or tab-separated file:

```markdown
<!-- embed: data/results.csv -->
<!-- embed: data/results.tsv headers=2 -->
```

CSV/TSV parsing follows [RFC 4180](https://www.rfc-editor.org/rfc/rfc4180): quoted fields may contain embedded newlines and the delimiter character, and `""` within a quoted field produces a literal `"`. The `headers` parameter controls how many rows are treated as header rows (default: 1).

### XLSX

Embed a sheet (or part of a sheet) from an Excel workbook:

```markdown
<!-- embed: data/budget.xlsx -->
<!-- embed: data/budget.xlsx sheet=Summary range=A1:D10 -->
<!-- embed: data/budget.xlsx sheet=2 range=Q1Results -->
```

- Select a **sheet** by name or 1-based index. A positive integer written in digits selects by position, so `sheet=1` selects the first sheet and `sheet=1.0` selects the sheet named `1.0`. Sheet and range names are case-insensitive. Omitting `sheet` selects the first sheet.
- **Range** accepts a cell reference like `A1:D10` or a named range. A name defined on the selected sheet takes precedence over a workbook-wide name. Names local to other sheets do not apply. Column letters can be lowercase, and either corner can come first. For example, `d10:a1` selects the same cells as `A1:D10`. If omitted, the bounding rectangle of all non-empty cells is used.
- **Merged cells** keep their `colspan` and `rowspan` within the selected range. If the top-left cell of a merge falls outside the range, the selected part stays blank so the remaining columns line up.
- **Number formats**: displayed values and Excel number-format semantics are preserved.
- **Text formatting**: bold, italics, underline, strikethrough, superscript and subscript are kept, for a whole cell or for part of its text, as an italic *p* in a heading. Fonts, sizes, colors and formatting that comes from an Excel table style or conditional formatting are not. Add `text-formatting=false` to embed the text without any of it. Header rows are bold either way.
- A workbook can be up to 96 MB once decompressed. One with a password, or in Excel’s older `.xls` format or another under an `.xlsx` name, isn’t read; save it as `.xlsx` in Excel.
- All of a document’s embeds can read 128 MB together. A workbook counts at its decompressed size, once, however many of its ranges you embed. Each further range adds only a little, for the cells and text it shows. The workbook counts in full again if it has to be read again: for each range if it’s over 64 MB decompressed, or if the document goes back to it after other workbooks have taken its place in memory, which holds up to 8 of them and 64 MB. Embedding a workbook’s ranges one after another avoids that.

### Markdown

Use the following form for a shared table file, including in manuscripts written before whole Markdown sections were supported.

```markdown
<!-- embed: shared/standard-table.md tables-only=true -->
```

With `tables-only=true`, only table content (pipe tables, Pandoc grid tables, HTML tables) and table directives (`table-font-size`, `table-font`, `table-orientation`, `table-col-widths`, `table-digits`, `table-decimal-mark`, `table-digit-grouping`) are included from the embedded file. An HTML table there can have blank lines, which are kept only in a `<pre>`. Grid tables support multi-line cells but not merged cells; use an HTML table with `colspan` or `rowspan` for spans. A link in a pipe or grid cell can use a reference definition anywhere in the embedded file ([CommonMark §4.7](https://spec.commonmark.org/0.31.2/#link-reference-definitions)). Only the tables appear in the document. The editor reports other content, including reference definitions, as information.

Cell content is rendered as plain Markdown only — Manuscript-specific syntax such as CriticMarkup, citations, and math is not processed within embedded `.md` tables, but for a [tracked paragraph mark in an HTML cell](specification.md#html-tables). If a pipe or grid cell contains a Markdown image, the preview and Word export show the cell’s Markdown, including the alt text and image path. Word export cannot place images in embedded HTML tables.

Each use of a Markdown link in an embedded table counts its destination and title toward the document’s limit of 64 million characters of embedded text.

### Stata dataset (.dta)

Embed a Stata dataset:

```markdown
<!-- embed: data/auto.dta -->
```

By default, **variable names** become the header row. Value labels and display formats are always applied — if a variable has an associated value label table, labels are shown instead of raw numeric codes.

To use data rows as headers instead of variable names, set `headers`:

```markdown
<!-- embed: data/auto.dta headers=1 -->
```

This replaces the variable name header with the first data row (or first N rows when `headers=N`).

**Missing values** (`.`, `.a`–`.z`) are displayed using their value label if one exists, or the raw missing code otherwise. In the VS Code preview, missing values are colorized using the editor's error color (typically red) to make them visually distinct. In Word export, missing values appear as plain text.

**File size limit:** To prevent accidentally embedding very large datasets, files larger than 10 MB are rejected by default. Adjust this limit with the `manuscriptMarkdown.embedDtaMaxFileSize` setting (value in bytes).

Supported Stata formats: file formats 104–119.

### R (.rds)

Embed a table saved with `saveRDS`:

```r
saveRDS(summary_table, "data/summary.rds")
saveRDS(list(baseline = baseline, outcomes = outcomes), "data/tables.rds")
```

```markdown
<!-- embed: data/summary.rds -->
<!-- embed: data/tables.rds sheet=outcomes -->
<!-- embed: data/tables.rds sheet=2 -->
```

You don’t need R installed to embed a data frame, a matrix or a `table()`. A model does need it, as does a column whose package shows it in a way of its own, as `zoo`’s months. For those the extension runs your own R, once you allow it, and on the command line you add `--read-rds`. Its setup is that of [values from a model](values.md#models).

- **Choose a table from a list** with `sheet`, as you would a worksheet: by its name, or by its place in the list, as in R’s `[[2]]`. A name comes first, so `sheet=2020` finds a table named `2020` in a list split by year. For a list within the list, join the names with a dot, as in `sheet=appendix.outcomes`. Omitting `sheet` embeds the first table.
- **Column names** become the header row. `headers=1` uses the first row of data instead.
- **Row names** become the first column, unless they’re only R’s row numbers. To leave them out, run `rownames(x) <- NULL` before you save.
- **Numbers** show up to 7 significant digits, as R prints them, but every digit before the decimal point is kept. `table-digits` rounds the full number, not the one shown.
- **Labelled numbers** that `haven` read from Stata or SPSS show their labels. `NA` shows as `NA`, in the editor’s error color in the preview.
- **Text** shows as you saved it, and the number directives leave it alone. Format numbers in R, or with the directives, but not both.
- **Models and tests**, as from `lm` or `t.test`, show the table `broom::tidy()` gives, and need R and its `broom` package. A table beside a model in a list doesn’t.

A `gt` table, a `flextable` or a plot can’t be embedded. Save the data frame it’s made from. A table can have up to 100,000 cells.

## Example

Suppose you have a CSV file `data/survey-results.csv`:

```csv
Question,Agree,Neutral,Disagree
The interface is intuitive,72%,18%,10%
Documentation is sufficient,65%,20%,15%
Response time is acceptable,80%,12%,8%
I would recommend the product,74%,16%,10%
```

To embed it in your document with a smaller font:

```markdown
<!-- table-font-size: 9 -->
<!-- embed: data/survey-results.csv -->
```

This renders as a normal table in both the preview and Word output. If you update the CSV file, the table updates automatically the next time you preview or export.

## Formatting Embedded Tables

Embedded tables use the same table settings as inline tables. Place per-table directives immediately before the embed comment to override formatting for that embedded table:

```markdown
<!-- table-font-size: 9 -->
<!-- table-font: Helvetica -->
<!-- table-col-widths: 2 1 1 1 -->
<!-- table-digits: 2 -->
<!-- table-decimal-mark: midpoint -->
<!-- embed: data/results.csv -->
```

Available per-table directives for embeds are `table-font-size`, `table-font`, `table-orientation`, `table-col-widths`, `table-digits`, `table-decimal-mark`, and `table-digit-grouping`. See the [Table Formatting](specification.md#table-formatting) section of the Specification for the full directive reference.

### Column widths

Use `table-col-widths` to set widths for an embedded table:

```markdown
<!-- table-col-widths: 3 1 1 1 -->
<!-- embed: data/results.csv -->
```

The values are ratios, not fixed measurements. In the example above, the first column gets three times as much width as each other column. Use `equal` to force equal-width columns, or `auto` to restore Word's default automatic sizing for a table that would otherwise inherit a document-wide default:

```markdown
<!-- table-col-widths: equal -->
<!-- embed: data/results.csv -->
```

If there are fewer width values than columns, the last value repeats. For example, `3 1` on a four-column table is treated as `3 1 1 1`.

### Numeric formatting

Use the three numeric directives independently or together:

```markdown
<!-- table-digits: 2 -->
<!-- table-decimal-mark: comma -->
<!-- table-digit-grouping: thin-space -->
<!-- embed: data/results.dta -->
```

| Directive | Accepted values | Effect |
|-----------|-----------------|--------|
| `table-digits` | `source` or an integer from 0 to 1000 | Rounds or pads numbers to exactly that many digits after the decimal mark |
| `table-decimal-mark` | `source`, `point`, `comma`, `midpoint` | Chooses the decimal character |
| `table-digit-grouping` | `source`, `none`, `comma`, `period`, `space`, `thin-space` | Chooses the separator between three-digit groups |

An omitted directive inherits its document-wide frontmatter value. Setting a per-table directive to `source` cancels that inherited setting and preserves the source display for that property. Decimal and grouping settings cannot use the same character.

Excel cells use their displayed value and number format. If the active Excel format includes literal digits, the cell keeps its original display. This preserves labels such as `<5` and scores such as `12/100`. Stata cells use their display format. Percent, currency, and scientific notation are retained. R cells are described [above](#r-rds). Value labels, missing values, dates, Booleans, and identifiers are not reformatted as ordinary numbers. CSV, TSV, and Markdown cells are reformatted only when the entire cell is unambiguously numeric or statistical.

### Document-wide defaults

Document-wide table defaults set in [frontmatter](specification.md#yaml-frontmatter) apply to embedded tables automatically, with no per-table directive needed:

```yaml
---
table-font: Helvetica
table-font-size: 9
table-col-widths: 2 1 1 1
table-borders: horizontal
table-digits: source
table-decimal-mark: midpoint
table-digit-grouping: thin-space
---
```

Per-table directives placed before the embed comment override frontmatter defaults. `table-borders` is frontmatter-only; the other settings shown above can be overridden per table.

## Page Orientation and Isolation

When a table needs more horizontal space than a portrait page allows, or when you want a table (with its title and notes) on its own page, use orientation fences.

### Landscape pages for wide tables

Wrap the table and any surrounding text (title, notes) in `<!-- landscape -->` / `<!-- /landscape -->` fences. Everything between the fences is rendered on landscape-oriented pages in the Word output:

```markdown
<!-- landscape -->

Table 3. Full Regression Results

<!-- table-font-size: 9 -->
<!-- embed: data/regression.csv -->

Note: Standard errors in parentheses. * p < 0.05, ** p < 0.01.

<!-- /landscape -->
```

### Isolating tables on their own pages

Use `<!-- portrait -->` / `<!-- /portrait -->` fences to place a table on its own portrait page with explicit section breaks before and after:

```markdown
<!-- portrait -->

Table 2. Survey Demographics

<!-- embed: data/demographics.xlsx sheet=Summary -->

<!-- /portrait -->
```

This is useful when you want a table to start on a fresh page without affecting the flow of surrounding text, or when grouping several related tables together:

```markdown
<!-- portrait -->

Table 4. Treatment Group A

<!-- embed: data/results.xlsx sheet=GroupA -->

Table 5. Treatment Group B

<!-- embed: data/results.xlsx sheet=GroupB -->

<!-- /portrait -->
```

See [Specification: Page Orientation Sections](specification.md#page-orientation-sections) for full details on orientation fences.

## Custom Styles for Table Titles and Notes

If your document defines [custom styles](specification.md#custom-styles) in [YAML frontmatter](specification.md#yaml-frontmatter), you can apply them to table titles and notes using `<!-- style: name -->` / `<!-- /style -->` fencing. [Style directives](specification.md#block-directive-syntax) are independent of orientation fences: use them inside a `portrait` or `landscape` fence when a table is isolated, or directly in the normal document flow as shown below:

```markdown
<!-- style: table-title -->
Table 6. Descriptive Statistics by Region
<!-- /style -->

<!-- embed: data/descriptive-stats.csv -->

<!-- style: table-note -->
Note: All values are population-weighted. Source: 2024 Census Bureau estimates.
<!-- /style -->
```

See [Specification: Custom Styles](specification.md#custom-styles) for the frontmatter syntax and available properties.

## Round-Trip Behavior

When you export to Word, embed directives are expanded into full tables — the resulting DOCX contains the actual table data, not a reference to an external file. The original directive is preserved internally so that re-importing the DOCX recovers the embed reference rather than inlining the table as Markdown.

If the external file changes between export and re-import, the next export picks up the updated data. For these table embeds the external file remains the source of truth. [Whole Markdown sections](guides/research-paper.md#bringing-word-edits-back) instead return with their Word edits.

## Errors and Diagnostics

If something goes wrong with an embed, you'll see feedback in two places: an error message rendered in the preview (in place of the table) and a diagnostic in the editor's Problems panel.

| Condition | Severity | Message |
|-----------|----------|---------|
| File not found | Error | `could not embed <path> — file not found` |
| File [outside the project](specification.md#files-a-paper-can-use) | Error | `could not embed <path> — it is outside the project` |
| Malformed CSV or corrupt XLSX | Error | `could not embed <path> — parse error` |
| Sheet not found (XLSX) | Error | `sheet '<name>' not found in <path>` |
| Named range not found (XLSX) | Error | `range '<name>' not found in <path>` |
| Invalid parameter syntax | Error | `invalid embed parameter: <detail>` |
| File produces no table rows | Warning | `<path> produced an empty table` |
| A Markdown file included with `tables-only=true` has other content | Info | `This tables-only embed omits non-table content. Remove tables-only=true to include the whole file.` |
| The document's embeds read more than 128 MB in all | Error in the preview | `could not embed <path> — the document’s embeds would read more than 128 MB` |
| An embed past those 128 MB that the editor doesn't check | Information | `Not checked: the document’s embeds would read more than 128 MB` |
| .dta file exceeds size limit | Error | `.dta file exceeds maximum size (<limit>)` |
| Unsupported .dta format version | Error | `unsupported .dta format` |
| Table not found (.rds) | Error | `it has no table "<name>"`, with the names it has |
| The .rds file can’t be read, or its table needs R, which isn’t allowed to run or can’t read it | Error | Why, and what to do |
| R is still reading the .rds file | Info | `Reading <file> with R…` |
| The document's embeds exceed 200,000 cells and line breaks in all | Error | `could not embed <path> — the document’s embeds would hold more than 200000 cells and line breaks` |

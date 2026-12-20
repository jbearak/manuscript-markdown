# Values from your analysis

Write the numbers in your text as shortcodes, and let your analysis write the numbers to a file. When you rerun the analysis, the preview and the next Word export show the new numbers. You don't copy anything by hand.

```markdown
Mean age was {{< var age.estimate >}} years (95% CI {{< var age.low >}} to {{< var age.high >}}).
```

The shortcode is Quarto's `{{< var >}}`. Quarto takes its values from a project's `_variables.yml`, not from `values:`, so a Quarto project needs that file as well. To show one cell of a table, as Excel names it, write `{{< cell B2 >}}` (see [Excel workbooks](#excel-workbooks)); Quarto doesn't have that shortcode.

## Try it

Save this as `results.json` beside `paper.md`.

```json
{ "age": { "estimate": 41.237, "low": 39.8, "high": 42.61 }, "n": 1250 }
```

List the file in the frontmatter of `paper.md` and use two of its values.

```markdown
---
values: results.json
---

We surveyed {{< var n >}} adults. Mean age was {{< var age.estimate digits=1 >}} years.
```

The preview shows "We surveyed 1250 adults. Mean age was 41.2 years." Change `41.237` in the file and save it. The preview updates.

## Writing the file

Any of these works. Write one file per analysis, or one for the whole paper. In R:

```r
# JSON: nested lists become dotted keys, as age.estimate
jsonlite::write_json(list(age = list(estimate = 41.237, low = 39.8, high = 42.61), n = 1250),
                     "results.json", digits = NA, auto_unbox = TRUE)

# YAML. write_yaml writes 1250 as 1250.0, so write a whole number as 1250L
yaml::write_yaml(list(age = list(estimate = 41.237), n = 1250L), "results.yaml")

# CSV from a model: each row's first column and each other column make a key
readr::write_csv(broom::tidy(model), "model.csv")

# Excel: each sheet is a table, as in a CSV file
writexl::write_xlsx(list(Model = broom::tidy(model)), "results.xlsx")
```

In Python:

```python
import json
json.dump({"age": {"estimate": 41.237}, "n": 1250}, open("results.json", "w"))
```

With `broom::tidy()` output, `{{< var age.estimate >}}` is the `estimate` column of the row whose `term` is `age`. `digits = NA` keeps every digit R has, so the manuscript decides how many to show.

## Listing files

`values:` takes one path, a list, or an inline list. Paths are relative to the Markdown file.

```yaml
---
values:
  - results/descriptives.json
  - results/model.csv prefix=m1
  - results/model2.csv prefix=m2
---
```

`prefix=m1` puts `m1.` before each key of that file, so two models with the same column names don't collide: `{{< var m1.age.estimate >}}` and `{{< var m2.age.estimate >}}`. Put a path with spaces in quotes, as `"my results.json"`.

When two files, or two places in one file, give the same key, the first one is used and the editor warns about the second.

## Keys

A key is letters, digits, `_`, `.` and `-`, and doesn't start or end with a dot.

| File | What gives a key | Example |
| --- | --- | --- |
| JSON or YAML | Each nested name, joined with dots. A list's items are numbered from 0, and a list of one item stands for the item itself. | `{"m1": {"age": [1.2, 3.4]}}` gives `m1.age.0` and `m1.age.1` |
| CSV or TSV (`.tsv` or `.tab`) | The row's first cell, a dot and the column name. With just two columns, the row's first cell alone gives the value too. | A `term,estimate` table gives `age` and `age.estimate` |
| Excel (`.xlsx`) | As in a CSV file, for each sheet, after the sheet's name and a dot. The first sheet's keys also work without its name. | A `Model` sheet gives `Model.age.estimate`, and `age.estimate` too if it's the first sheet |

A name with other characters gets `_` in their place, so broom's `(Intercept)` row is `_Intercept_`, and a sheet named `Table 2` is `Table_2`.

A table's first row names its columns. A title above the table is passed over: a row with just one cell filled, in the table's first column, as `Table 2: Results`, and blank rows. In a CSV file, a first row of one name and empty fields after it, as `estimate,`, names its columns, unless the row after it is all names and a row below holds numbers, as under a title Excel saved as `Table 1,,`. The rows above the names don't give keys. To name the columns from another row, add `header-row=` with the row's number.

```yaml
values: results/model.csv header-row=2
```

`header-row=1` reads the first row as the names even where it looks like a title. In a workbook, each sheet's title is passed over on its own, and `header-row=` applies to every sheet.

### Cells

`{{< cell >}}` shows one cell of a CSV, TSV or Excel file by its address, as Excel writes it: the column's letter and the row's number, counting from 1. In a workbook, put the sheet's name and a dot before it. The first sheet's cells also work without a name.

```markdown
N = {{< cell B2 >}}, and in the second sheet {{< cell Table_2.C5 >}}.
```

Letters can be upper or lower case, so `b2` and `B2` are the same cell, and so are `results.b2` and `Results.B2`. A file's `prefix=` goes first, as `{{< cell m1.B2 >}}`. Every cell has an address, including those in rows above `header-row=`. Without a prefix, if two files have a cell at the same address, the first file's cell is used, with a warning.

Write `\{{< var n >}}` to show the shortcode itself. In a code span or code block it's always shown as written.

## How numbers look

A value shows as the file writes it: `1.50` stays `1.50`, and text stays text. In YAML, a plain value that looks like a JSON number is a number. `null` (or `Null`, `NULL`), `~` and an empty value are missing, and anything else, such as `yes`, `no` or `0x10`, is text. Quote a number to keep it as text. A missing value, or JSON's `null`, shows the shortcode, with a warning.

To round, add `digits=` to the shortcode, or set a default for the whole document in the frontmatter.

```yaml
---
values: results.json
value-digits: 2
value-decimal-mark: comma
value-digit-grouping: thin-space
---
```

| Setting | Values | What it does |
| --- | --- | --- |
| `digits=` in a shortcode | `source` or 0 to 99 | Digits after the decimal mark for this value, rounded half up. `source` keeps the file's digits even with `value-digits` set. The decimal mark and grouping still apply. |
| `value-digits` | `source` or 0 to 99 | The same for every number in the document. Whole numbers get decimals too, so `1250` shows as `1250.00` with 2. |
| `value-decimal-mark` | `source`, `point`, `comma`, `midpoint` | The decimal mark. |
| `value-digit-grouping` | `source`, `none`, `comma`, `period`, `space`, `thin-space` | The mark between groups of three digits. |

These settings change only numbers. `digits=` on a text value is ignored, with a warning.

## Excel workbooks

A `.xlsx` file's numbers show as Excel shows them, in each cell's number format. A cell that shows `41.2%` shows `41.2%` in the text, and one that shows `1,234.50` shows `1,234.50`.

To show more or fewer digits, add `digits=`, or set `value-digits` for the whole document. The number is rounded again from the cell's full value, not from what Excel shows, and stays in its format, so `41.2%` with `digits=2` is `41.24%`. Text the format adds, as `Fig.` or ` kg`, stays. A fraction, as `1/2`, can't show digits, so it shows as Excel shows it, with a warning, and a zero the format shows as a dash stays a dash. `digits=source` keeps the digits Excel shows, even with `value-digits` set. `value-decimal-mark` and `value-digit-grouping` apply too, so with `comma` and `period`, `1,234.50` shows as `1.234,50`.

A date, a yes/no (TRUE or FALSE) or an error such as `#N/A` shows as Excel shows it, as text. A formula shows the value Excel saved with the file, so save the workbook in Excel (or the program that wrote it) after it recalculates. A cell in General format shows as Excel does in a column of the standard width, so 1/3 shows as `0.333333333`.

Each sheet is read from its first column with something in it, at or below the row that names its columns, which holds each row's key, and the first row past any title, or `header-row=`, which names its columns.

## In Word

Export writes each value as its number, so Word, a PDF and your coauthors see `41.2`. Behind the number Word keeps a field that remembers the shortcode. Coauthors can edit the number like any other text.

When you import their copy:

- An unchanged value comes back as its shortcode.
- A changed number comes back as a suggested replacement, `{~~{{< var age.estimate >}}~>41.5~~}`, so you can check it against your analysis. Import compares with what export showed, not with today's file, so rerunning the analysis in between doesn't mark every value as changed.
- A tracked edit comes back the same way, credited to whoever made it. If one person deleted the old number and another typed the new one, each keeps their part. If two people's insertions, or two people's deletions, are in one value, it keeps its text with their tracked changes, with a warning.
- A deleted value comes back as a deletion, `{--{{< var n >}}--}`.
- In a table that import writes as HTML, because someone merged its cells in Word, a value comes back as its number.

Values work in paragraphs, headings, lists, quotes, notes, pipe and grid table cells, links and inside tracked changes. In a figure or table caption, export writes the number as text, with a warning, and import brings back the number. A value in an HTML table, a comment or image alt text stays a shortcode.

## In the editor

- Type `{{< var ` to see the keys, each with what it shows and where it comes from, or `{{< cell ` to see the cells' addresses.
- Hover over a value to see what it shows, or why it shows its shortcode.
- **Go to Definition** opens the file at the key's line. For an Excel cell, hover shows its sheet and cell instead.
- The editor warns about a key no file gives, an empty value, a file it can't find or read, and a key given twice.

A section included from another file uses the `values:` of the parent that includes it, when the parent is open. See [the language server](language-server.md#values).

## Limits

- A values file can be up to 16 MB.
- Stata files aren't read yet. Excel's older `.xls` format isn't read; save the workbook as `.xlsx`.
- A CSV or TSV file is read up to 100,000 cells. A workbook is read up to 1,000,000 cells, and gives up to 1,000,000 values by row and column.
- On Windows, a file on another computer's network share isn't read, as with [embedded tables](embedded-tables.md).
- The editor's warnings for a file outside the workspace update on your next edit. Hover and completion always read the file as it is.

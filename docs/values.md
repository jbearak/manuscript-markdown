# Values from your analysis

Write the numbers in your text as shortcodes, and let your analysis write the numbers to a file. When you rerun the analysis, the preview and the next Word export show the new numbers. You don't copy anything by hand.

This page is the reference. If you're new to this, start with the guide for [R](guides/values-r.md), [Stata](guides/values-stata.md) or [a table you've formatted in Excel](guides/values-excel.md). If you know Quarto, see [what carries over](guides/quarto.md).

**On this page** · [Try it](#try-it) · [Writing the file](#writing-the-file) · [Listing files](#listing-files) · [Keys and cells](#keys) · [Typos](#typos) · [Options](#shortcode-options) · [Estimates and intervals](#estimates-and-intervals) · [How numbers look](#how-numbers-look) · [Staying current](#staying-current) · [Quarto](#quarto-and-other-tools) · [In Word](#in-word) · [Limits](#limits)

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

The text between `{{<` and `>}}` is a *shortcode*. `var` takes a name, and `cell` takes an address such as `B2` (see [Cells](#cells)).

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


# Stata: Stata's names can't have dots, so std.error becomes std_error
tidy <- broom::tidy(model, conf.int = TRUE)
names(tidy) <- gsub(".", "_", names(tidy), fixed = TRUE)
haven::write_dta(tidy, "model.dta")
```

### From an `.rds` file

List a file saved with `saveRDS` as it is, as `values: results.rds`. You don't need R installed, and nothing in the file is run:

```r
saveRDS(list(age = list(estimate = 41.237, low = 39.8, high = 42.61), n = 1250), "results.rds")
```

Then `{{< var age.estimate >}}` shows the first number. To show a whole table from the file, [embed it](embedded-tables.md#r-rds). The keys are those of the JSON that `jsonlite::write_json(readRDS("results.rds"), "results.json", digits = NA, auto_unbox = TRUE)` writes, with these differences.

| In R | Keys |
| --- | --- |
| A named vector, as `coef(m)` | Its names, as `wt`. In a list, `list(b = coef(m))` gives `b.wt`, and `list(slope = coef(m)["wt"])` gives `slope.wt`. Write `coef(m)[["wt"]]` for a plain `slope`. |
| A `table()` | Its categories, as `female`, or `female.yes` for a table of two variables |
| A model or test, as from `lm`, `glm`, `coxph` or `t.test`, alone or in a list | Those of `broom::tidy(model, conf.int = TRUE)`, so `list(m1 = m)` gives `m1.wt.estimate` |
| `NA` | The key, as missing, so its shortcode shows, with a warning |
| `Inf`, as a one-sided test's bound | The text `Inf` or `-Inf` |
| A function, environment, call or formula | None |

#### Models

A model's numbers come from `broom::tidy()`, so the extension runs your own R for a file that holds one, alone or in a list with other values. It also does for complex numbers, for other packages' objects, and for a file that holds more than 64 MB, or 8 MB where it's compressed with bzip2 or xz. Without R, save the numbers instead of the model, as `saveRDS(broom::tidy(model, conf.int = TRUE), "model.rds")`.

Opening an `.rds` file in R can run code it holds, so VS Code asks you first, once in each workspace. Allow it only if you trust the files.

1. Use R 4.4.0 or later. An older R can run code hidden in an `.rds` file [just by opening it](https://nvd.nist.gov/vuln/detail/CVE-2024-27322), so it isn't used, unless your system's own version has that fixed. The one that Debian 12, Ubuntu 22.04 and Ubuntu 24.04 install doesn't.
2. In R, run `install.packages(c("jsonlite", "broom"))`.
3. In VS Code, choose **Allow in This Workspace** when it asks. To change your answer, run the command **Choose Whether R Reads .rds Files**. To be asked nowhere, set `manuscriptMarkdown.values.readRds` to `always` or `never` in your user settings. On the command line, add `--read-rds`, which asks nothing more, so give it only for files you trust.

In VS Code, R runs in the background, and only in a [workspace you trust](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust). Until it's done, a shortcode shows as written, and hovering over it says "Reading model.rds with R…". Export waits for R, and you can cancel it. Each file is read again only when it changes, so the preview stays as fast as with JSON.

A model from another package needs that package installed too, as its own methods give its standard errors. Mixed and Bayesian models, as from `lme4` or `brms`, also need `broom.mixed`. An object `broom` has no method for, as a plot, gives a warning that names it, and none of the file's values are read, so save the list without it. An interval's level isn't in `broom`'s columns. A model's are 95%, and a test's are of the level it was run with, as `t.test(conf.level = 0.9)`.

If R isn't found, set `manuscriptMarkdown.values.rscriptPath` to the full path of `Rscript`, as `/usr/local/bin/Rscript`. The command line doesn't read that setting, so put `Rscript` on your `PATH`. R uses your own library, not a project's `renv` library, as no `.Rprofile` runs, yours, the project's or your computer's `Rprofile.site`. Your `~/.Renviron` is still read, so a library set there is found. R is stopped after 60 seconds. If it can't read a file, the warning says why, and it tries again when the file or a setting changes. After you install R or a package, run **Developer: Reload Window**.

### In Stata

Save a data set with one row per term, as `parmest` or `regsave` does:

```stata
regress price mpg weight
parmest, saving(model.dta, replace)
```

For single results, as `e(N)`, `e(r2_a)` or `r(mean)`, write a line per key, and add `header-row=none`, as `values: results.csv header-row=none`, as the file has no row of names:

```stata
regress price mpg weight
local n = e(N)
local r2 = e(r2_a)
summarize price
file open h using results.csv, write replace
file write h "n,`n'" _n "r2_adj,`r2'" _n "mean_price," %9.0g (r(mean)) _n
file close h
```

`{{< var n >}}` then shows 74 and `{{< var mean_price digits=0 >}}` 6165. Without `header-row=none`, the first line names the columns, and a shortcode for its key says so.

### In Python

```python
import json
json.dump({"age": {"estimate": 41.237}, "n": 1250}, open("results.json", "w"))
```

With `broom::tidy()` output, `{{< var age.estimate >}}` is the `estimate` column of the row whose `term` is `age`. `digits = NA` keeps every digit R has, so the manuscript decides how many to show.

## Listing files

`values:` takes one path, a list, or an inline list. Paths are relative to the Markdown file, and name files in [the paper's project](specification.md#files-a-paper-can-use).

```yaml
---
values:
  - results/descriptives.json
  - results/model.csv prefix=m1
  - results/model2.csv prefix=m2
---
```

`prefix=m1` puts `m1.` before each key of that file, so two models with the same column names don't collide: `{{< var m1.age.estimate >}}` and `{{< var m2.age.estimate >}}`. Put a path with spaces in quotes, as `"my results.json"`.

`digits=1` after a path shows that file's numbers with one decimal (see [Digits for one file](#digits-for-one-file)).

With the [targets](https://docs.ropensci.org/targets/) package, write the file in a target, so `tar_make()` rewrites it whenever the results change:

```r
tar_target(results_json, {
  jsonlite::write_json(results, "results.json", digits = NA, auto_unbox = TRUE)
  "results.json"
}, format = "file")
```

### A paper in sections

In a paper made of [included sections](specification.md#including-markdown-files), every value shows by the settings of the paper, not of its section. To preview or export a section alone with the same settings, name the paper in the section's `values:`.

```yaml
---
values: ../paper.md
---
```

The section then uses the files `paper.md` lists and all its `value-*` settings and formats. The paths in `paper.md` still start from its own folder. The paper must be the only entry. A `value-*` setting beside it is ignored, with a warning, except `value-strict`. If `paper.md` names another Markdown file in turn, that one isn't followed.

A section can instead list files of its own. If its settings would show a number otherwise than the paper does, exporting the paper warns, as with `digits=2` in a section of a paper with `digits=1`, and `--strict` stops:

```text
sections/results.md:2:1: 1 value here shows otherwise in paper.md, whose settings are used: {{< var rates.y2020 >}} (line 9) shows 0.2, and 0.21 with this file's own. Write values: ../paper.md to use the paper's.
```

The editor shows the same warning in the section while the paper is open.

### The same key twice

When two files, or two places in one file, give the same key the same value, the first one is used and the editor warns about the second. When they give it different values, neither is surely the one you meant, so the key shows its shortcode, with a warning naming both. Give one file a `prefix=`, or remove the extra row.

## Keys

A key is letters, digits, `_`, `.` and `-`, and doesn't start or end with a dot.

| File | What gives a key | Example |
| --- | --- | --- |
| JSON or YAML | Each nested name, joined with dots. A list's items are numbered from 0, and a list of one item stands for the item itself. A list of records, as `jsonlite::write_json(broom::tidy(model))` writes, also gives each record by its `term` (or `variable`, `parm`, `var`, `parameter` or `_row`), as a table's row, where each record's term is its own and none is a number; else, as for a grouped model's repeated terms, only by its place. A list of one record gives its fields as they are, and also by its place and its term, unless the term is one of its fields' names. | `{"m1": {"age": [1.2, 3.4]}}` gives `m1.age.0` and `m1.age.1`; `[{"term": "wt", "estimate": -5.3}, …]` gives `wt.estimate` and `0.estimate` |
| CSV or TSV (`.tsv` or `.tab`) | The row's first cell, a dot and the column name. With just two columns, the row's first cell alone gives the value too. | A `term,estimate` table gives `age` and `age.estimate` |
| Excel (`.xlsx`) | As in a CSV file, for each sheet, after the sheet's name and a dot. The first sheet's keys also work without its name. | A `Model` sheet gives `Model.age.estimate`, and `age.estimate` too if it's the first sheet |
| R (`.rds`) | As in the JSON R writes of it, with a named vector's and a table's names, and [a model's](#models) rows by term | `saveRDS(list(m1 = lm(mpg ~ wt, mtcars)), "models.rds")` gives `m1.wt.estimate` |
| Stata (`.dta`) | As in a CSV file whose first row holds the variables' names: the first variable's value, a dot and the variable's name. | `parmest` output gives `mpg.estimate` and `mpg.min95` |

A name with other characters gets `_` in their place, so broom's `(Intercept)` row is `_Intercept_`, and a sheet named `Table 2` is `Table_2`.

A table's first row names its columns. A title above the table is passed over: a row with just one cell filled, in the table's first column or left of it, as `Table 2: Results`, and blank rows. In a CSV file, a title Excel saved with empty fields after it, as `Table 1,,`, can't be told from a header of one name, as `estimate,`, so it's read as the header; add `header-row=` there. The rows above the names don't give keys. To name the columns from another row, add `header-row=` with the row's number.

```yaml
values: results/model.csv header-row=2
```

`header-row=1` reads the first row as the names even where it looks like a title. `header-row=none` reads every row as values, for a `key,value` file with no row of names: each row's first cell is its key and its second its value, and the columns are numbered from 1 in a CSV file, as `n.1`, and lettered in a workbook, as `n.B`. In a workbook, each sheet's title is passed over on its own, and `header-row=` applies to every sheet.

A Stata data set's variables' names name its columns, and nothing is passed over as a title. `header-row=` counts observations, so `header-row=1` names the columns from the first observation's values, as `import excel` without `firstrow` leaves a sheet's names.

### Cells

`{{< cell >}}` shows one cell of a CSV, TSV, Excel or Stata file by its address, as Excel writes it: the column's letter and the row's number, counting from 1. In a workbook, put the sheet's name and a dot before it. The first sheet's cells also work without a name. In a Stata data set, a column is a variable, in order, and a row is an observation, so `B1` is the second variable's first value; the variables' names have no address.

```markdown
N = {{< cell B2 >}}, and in the second sheet {{< cell Table_2.C5 >}}.
```

Letters can be upper or lower case, so `b2` and `B2` are the same cell, and so are `results.b2` and `Results.B2`. A file's `prefix=` goes first, as `{{< cell m1.B2 >}}`. Every cell has an address, including those in rows above `header-row=`. Two files without a prefix can have cells at the same address. A `{{< cell >}}` that names one shows the first file's, with a warning. Files whose cells you don't name by address need no prefix for this.

Write `\{{< var n >}}` to show the shortcode itself. In a code span or code block it's always shown as written.

### Typos

A key that isn't in your files never shows a number. A typo that happens to name another key or cell shows that one's number, so check each number against its source.

- A key no file gives shows its shortcode, with a warning. If one of the files couldn't be read, its keys aren't listed one by one: you get the file's warning, and one with the number of values that may be in it.
- An option the shortcode doesn't know, as `digts=2`, is warned of, with the option you may have meant. The value still shows.
- A `digits=` it can't read, as `digits=x`, shows the shortcode.
- A shortcode other than `var`, `cell`, `include` and `pagebreak` stays as text, with a warning.
- Text that is nearly a shortcode stays as text, marked in the preview, with a warning that says why and a quick fix to the shortcode you may have meant: an upper-case name, as `{{< VAR n >}}`, a key with other characters, as broom's `{{< var (Intercept).estimate >}}` (write `_Intercept_.estimate`), or a value in quotes, as `digits="2"`.

`{{<var n>}}`, without spaces, works, as in Quarto.

To stop export when anything is wrong, set `value-strict: true` in the frontmatter, or run the command line with `--strict`. Export then writes nothing while any value has a warning, and lists the warnings. On the command line, each says where it is, as `paper.md:12:5:`, or `sections/methods.md:3:10:` for one in a section `paper.md` includes. It stops for a file it can't read, a key no file gives, a key two places give differently, an option it can't read, and a shortcode that shows as text.

```yaml
---
values: results.json
value-strict: true
---
```

## Shortcode options

| Option | Example | What it does |
| --- | --- | --- |
| `digits=` | `{{< var age.estimate digits=2 >}}` | Digits after the decimal mark, or `source` for the file's (see [How numbers look](#how-numbers-look)) |
| `style=` | `{{< var age.p.value style=p >}}` | `p`, `p2` or `gtsummary` for a p-value, `percent` for a proportion as a percent, `sci` for 2.6 × 10⁻²⁰ |
| `sig=` | `{{< var n sig=2 >}}` | Significant digits |
| `leading-zero=` | `{{< var r leading-zero=no >}}` | `no` writes `.05` |
| `format=` | `{{< var age format=est-ci >}}` | An estimate, its interval or both, or your own template (see [Estimates and intervals](#estimates-and-intervals)) |
| `est=`, `lo=`, `hi=`, `ci=`, `p=` | `{{< var age format=ci lo=min hi=max >}}` | The fields a format uses |
| `level=` | `{{< var age format=apa level=90 >}}` | The confidence level `{level}` shows, as 90 or 0.9 |

An option it doesn't know, as `digts=`, is warned of, and an option given twice keeps the shortcode from being read, with a warning (see [Typos](#typos)).

## Estimates and intervals

Use a row key with `format=` to show an estimate, its interval, or both. For example, write a model from R with its confidence limits.

```r
readr::write_csv(broom::tidy(model, conf.int = TRUE), "model.csv")
```

If the `age` row has `estimate` 1.2, `conf.low` 0.9 and `conf.high` 1.5, this shows “The coefficient was 1.20 (95% CI 0.90–1.50).”

```markdown
---
values: model.csv
value-format-result: "{est} (95% CI {lo}–{hi})"
---

The coefficient was {{< var age format=result digits=2 >}}.
```

Five formats work without a template in the frontmatter.

| Format | Example with the same row |
| --- | --- |
| `{{< var age format=est >}}` | 1.2 |
| `{{< var age format=lo >}}` | 0.9 |
| `{{< var age format=hi >}}` | 1.5 |
| `{{< var age format=ci >}}` | 0.9 to 1.5 |
| `{{< var age format=est-ci >}}` | 1.2 (0.9 to 1.5) |

Use `format=ci` with `confint()` output even when the file has no estimate. If you already have `{{< var age.estimate >}}`, adding `format=est-ci` lets it find the bounds beside `estimate`. A JSON or YAML row can also give a list of two bounds, as in `{"age": {"est": 1.2, "ci": [0.9, 1.5]}}`. Use `{{< var age.ci format=ci >}}` for the list itself.

### Journal formats

Define a format or replace a built-in one in the frontmatter. Use a quoted, single-line template. The name is case-sensitive and can contain letters, digits, underscores and hyphens.

```yaml
value-format-ci: "{lo}–{hi}"
value-format-with-p: "{est} ({lo} to {hi}), p = {p.value}"
```

`{est}`, `{lo}` and `{hi}` stand for the selected parts. Other placeholders name fields in the same row. The text is plain text. Write `{{` and `}}` for literal braces.

With `format=with-p digits=2`, the estimate and bounds take two decimal places. The `p.value` field keeps the document's number settings, so a p-value of `0.003` keeps its digits unless you set `value-digits`, or `digits=` on its file's line. Write `{p.value:p}` to show it as a p-value, which neither changes. Quarto ignores `format=` and `digits=`.

A placeholder can take its own number format after a colon: digits, as `{est:2}`, `p` or `p2` for a p-value, `percent`, `sci`, `sig=3` for significant digits, `leading-zero=no` and `source`, separated by commas, as `{p.value:p,leading-zero=no}`. Its format wins over the shortcode's `digits=` and the document's settings, except in the built-in journal formats below, whose two digits for the estimate and bounds are a default that `digits=` or `sig=` changes. Where a p-value shows as `< 0.001` or `> 0.999`, an `=` right before it in the template becomes `<` or `>`, so `p = {p.value:p}` reads `p < 0.001`.

`{p}` is the row's p-value, wherever a row has no field named `p`: the field `p=` names, or else the one field named as a p-value, as broom's `p.value`, Stata's `pvalue` or `p`, regsave's `pval`, or `summary()`'s `Pr(>|t|)`. On a key that is itself a p-value, as `age.p.value`, it's that value.

Five journal formats are built in.

| Format | Template | `{{< var age format=… >}}` |
| --- | --- | --- |
| `apa` | `{est:2}, {level}% CI [{lo:2}, {hi:2}], p = {p:p,leading-zero=no}` | 0.21, 95% CI [0.11, 0.31], p < .001 |
| `apa-ci` | `{est:2}, {level}% CI [{lo:2}, {hi:2}]` | 0.21, 95% CI [0.11, 0.31] |
| `nejm` | `{est:2} ({level}% CI, {lo:2} to {hi:2}); P={p:p2}` | 0.21 (95% CI, 0.11 to 0.31); P<0.001 |
| `nejm-ci` | `{est:2} ({level}% CI, {lo:2} to {hi:2})` | 0.21 (95% CI, 0.11 to 0.31) |
| `p` | `p = {p:p}` | p < 0.001 |

`{level}` is the interval's confidence level: the shortcode's `level=`, else the row's `conf.level` field, else `level=` on the file's line in `values:`, else the level the interval itself says, as Stata's `min90` and `max90`, else 95. `broom::tidy(model, conf.int = TRUE, conf.level = 0.9)` writes no level in its columns, so say it, as `values: model.json level=90`, or add the column before writing, as `dplyr::mutate(conf.level = 0.9)`. Where a level said differs from one the interval says, the format warns. Redefine one in the frontmatter to change it, as any other. For a p-value standing alone, write `{{< var age format=p >}}`, which writes its `p =` or `p <` itself.

### Choosing the columns

Hover over the shortcode to check which fields supplied the numbers. The reader looks for named limits such as `conf.low` and `conf.high` first, then percentiles such as `2.5 %` and `97.5 %`, then bare names such as `lo` and `hi`. With no pair, it looks for an interval field such as `95% CI` or `IQR`. It can also read a single cell containing `1.2 (0.9 to 1.5)`.

If the file gives several estimates, a name like `mean_ci_lower` points to `mean`. Otherwise, a single estimate inside the bounds can settle the choice. When both are inside, the reader prefers the mean for a CI and the median for an IQR or range. It prefers SPSS's `B` to `Beta`. If a choice remains ambiguous, the shortcode stays visible with a warning. A warning also flags a lone estimate outside its bounds, a CI label on an IQR or range, or a known level that differs from the template's. Check the level before writing it in a template.

Name the fields explicitly to choose a scale or use less common column names. Put defaults after a file's path, or override them for one shortcode.

```markdown
---
values:
  - emm.csv prefix=m1 est=emmean lo=lower.CL hi=upper.CL
  - odds.csv prefix=m2 est=OR ci=adjusted_ci
---

{{< var m1.age format=est-ci >}}
{{< var m2.age format=est-ci est=aOR ci=95__CI >}}
```

Use the exact field keys, so `95% CI` becomes `95__CI`. Use `lo=` and `hi=` together, or `ci=` for one interval field. A shortcode replaces the file's choice of bounds as a unit. A missing default lets that row use automatic detection. A missing field named on the shortcode leaves the shortcode visible. To show a minimum and maximum on purpose, write `{{< var age format=ci lo=min hi=max >}}`.

### Recipes

- **R**. The same `format=est-ci` works with `parameters` (`Coefficient`, `CI_low`, `CI_high`), `emmeans` (`emmean`, `lower.CL`, `upper.CL`), `marginaleffects` and `brms`. Use the first column for row keys. For `modelsummary::modelsummary(model, output = "x.csv", statistic = "conf.int")`, use `age` for one model, or `age._1_` for model (1). Without `format=`, these keys give the estimate. Use `{{< var Num.Obs_ >}}` or `{{< var Num.Obs_._1_ >}}` for the observation count. An existing ordinary key takes precedence over a modelsummary key. Separate `statistic = c("conf.low", "conf.high")` rows work too. In this layout alone, a statistic such as `(0.030)` supplies `0.030` for `{std.error}`.
- **Stata**. After estimation, `putexcel set results.xlsx, replace` followed by `putexcel A1 = matrix(r(table)), names` gives `{{< var age format=est-ci >}}` even though the statistics run down the rows. Use `Model2.age` on a later sheet. For repeated variable names, qualify by equation, as in `foreign.mpg`. A unique variable can use `mpg` alone. The `/` equation gives `cut1` or `_.cut1`. Factor and interaction keys include `2.rep78` and `1.foreign_c.mpg`. A transposed matrix also works.
- **Stata data sets**. `parmest, saving(model.dta)` (`estimate`, `min95`, `max95`) and `regsave using model, ci` (`coef`, `ci_lower`, `ci_upper`) give `{{< var mpg format=est-ci >}}`, keyed by `parm` or `var`. So does R's `broom::tidy(model, conf.int = TRUE)` written with `haven::write_dta()` (see [Writing the file](#writing-the-file)).
- **Stata tables**. Use `esttab using x.csv, ci` with the default quoting and model labels. Write `{{< var age._1_ format=est-ci >}}` for model (1). The reader looks down the same column through blank-key rows for one interval, skipping a standard error. This also works with `etable`. In CSV and TSV values files, `="…"` keeps commas inside the cell and supplies the text between the quotes.
- **Excel**. For the Analysis ToolPak regression output, set `header-row=17` if row 17 names the coefficient columns. Or use `{{< cell Table_2.B2 format=est-ci lo=C2 hi=D2 >}}`. A bare address uses the same sheet. `hi=Table_3.D2` uses another sheet in the same file. The file's prefix applies to both. Cell shortcodes use their own mappings and only the three part placeholders.

### An interval beside the estimate

If the estimate and its confidence interval occupy neighbouring cells, point to the estimate and add `format=est-ci`. For example, suppose the first sheet of `tables.xlsx` looks like this.

|   | A | B | C |
| --- | --- | ---: | --- |
| 1 | Measure | Autumn | Limits |
| 2 | Weekend visits | 41.4% | 37.2% to 45.8% |

With `values: tables.xlsx`, either shortcode gives **41.4% (37.2% to 45.8%)**.

```markdown
{{< cell B2 format=est-ci >}}
{{< var Weekend_visits.Autumn format=est-ci >}}
```

To choose a side yourself, use `{{< cell B2 format=est-ci ci=right >}}` for this table. If you swap columns B and C, the estimate moves to C2. The named key stays the same and the limits are now on its left, so you can write `{{< var Weekend_visits.Autumn format=est-ci ci=left >}}`.

The reader checks the cells immediately to the left and right when it has no interval from the estimate, named fields or the rows below. It skips labels in the table’s first column, such as the age group `18–24`, even under a blank heading. It also skips results that include their own estimates.

If both sides give intervals, the reader looks for just one that contains the estimate. If both or neither contain it, or the same interval also fits another estimate on its far side, the shortcode stays visible with a warning. A number under `ID` or `Subject ID` in the first column identifies the row. Under a blank heading it could be another estimate. Check which result the limits belong to and choose `ci=left` or `ci=right`.

Use `ci=left` if the first column holds limits under a heading the reader takes for a row label. Where `ci=` already names a field called `left` or `right`, it keeps that meaning.

### Intervals in text

`0.9 to 1.5`, `0.9–1.5`, `(0.9, 1.5)`, `[0.9,1.5]`, `1.2 (95% CI 0.9–1.5)` and `41 (35–50)` all work. Without `format=`, a packed cell shows as written. With a format, each number is rounded separately and keeps its sign, percent sign and significance stars. Stars after a closing bracket go with the estimate. A date or time in Excel cannot supply a part.

Use a decimal point in the source and `value-decimal-mark: comma` for decimal commas in the document. For integer bounds, put a space after a comma. A single space in `5 250` groups thousands, so use `[5  250]` with two spaces or `5 to 250` for an interval. Put `%` on both bounds or neither. A lone parenthesized number such as `(0.03)` gives no interval.

## How numbers look

A value shows as the file writes it: `1.50` stays `1.50`, and text stays text. In YAML, a plain value that looks like a JSON number is a number. `null` (or `Null`, `NULL`), `~` and an empty value are missing, and anything else, such as `yes`, `no` or `0x10`, is text. Quote a number to keep it as text. A missing value, or JSON's `null`, shows the shortcode, with a warning.

To round, add `digits=` to the shortcode, or set a default for the whole document in the frontmatter. You can also set one [for each file](#digits-for-one-file).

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
| `digits=` after a file in `values:` | `source` or 0 to 99 | The same for every number from that file, except one shown as a p-value, in place of `value-digits`. |
| `value-digits` | `source` or 0 to 99 | The same for every number in the document, except one shown as a p-value. Whole numbers get decimals too, so `1250` shows as `1250.00` with 2. |
| `value-decimal-mark` | `source`, `point`, `comma`, `midpoint` | The decimal mark. |
| `value-digit-grouping` | `source`, `none`, `comma`, `period`, `space`, `thin-space` | The mark between groups of three digits. |
| `style=p` in a shortcode | | A p-value, to 3 digits or the shortcode's `digits=`: `0.035`, `< 0.001` below the smallest those show, and `> 0.999` where it rounds to 1, never `0.000`. A number outside 0 to 1 shows the shortcode. |
| `style=p2` in a shortcode | | A p-value as NEJM writes one: two decimals, three below 0.01, and `< 0.001` below that: `0.51`, `0.03`, `0.004`. |
| `style=gtsummary` in a shortcode | | A p-value as `gtsummary::style_pvalue(digits = 2)` writes one, with a space after `<` and `>` as the other styles have, so prose matches a gtsummary table: three decimals until it rounds to 0.10, two from there, `< 0.001` and `> 0.99`: `0.51`, `0.034`, `0.004`. |
| `style=percent` in a shortcode | | A proportion times 100, with `%`, rounded after it's scaled: `0.4123` with `digits=1` is `41.2%`. |
| `style=sci` in a shortcode | | Scientific notation, as `2.6 × 10⁻²⁰`, its first part to `sig=` significant digits or `digits=` decimals, or as written. |
| `sig=` in a shortcode | 1 to 15 | Significant digits, in place of `digits=`: `0.012345` with 3 is `0.0123`. |
| `leading-zero=` in a shortcode | `yes`, `no` | `no` writes `.05`, as APA does for values that can't exceed 1. |
| `value-leading-zero` | `true`, `false` | The same for every number in the document. |
| `value-minus-sign` | `source`, `hyphen`, `minus` | `minus` writes negative numbers with a true minus sign (−), as journals typeset them. |
| `value-rounding` | `half-up`, `half-even` | How `digits=` rounds a tie in a JSON, YAML, CSV or TSV number. `half-up`, the default, rounds `1.005` to `1.01` and `0.125` to `0.13`; `half-even` rounds a tie to an even digit, `0.125` to `0.12`. The number is rounded as the file writes it, not as the computer stores it, so `1.005` and `0.15` always have a tie. R's `round()` rounds the stored binary number, so it can differ: it gives `0.1` for `0.15` and `2.67` for `2.675`, where `half-even` gives `0.2` and `2.68`. Excel and Stata numbers round as Excel does. |

### Digits for one file

Estimates often take a decimal where counts take none. Put `digits=` on the file's line in `values:` to set the digits its numbers show.

```yaml
values:
  - estimates.csv digits=1
  - counts.csv prefix=n
```

With `estimate` 41.237 for `age` in the first file, `{{< var age.estimate >}}` shows 41.2, and `format=ci`, `format=est-ci` and your own templates round the estimate and limits to one decimal too. A count of 1472 in the second file still shows as 1472.

A shortcode's own `digits=` wins, and rounds the file's number again, so `digits=2` shows 41.24. The file's `digits=` wins over `value-digits`, and `digits=source` keeps that file's digits as written. If it isn't `source` or a number from 0 to 99, it's ignored, with a warning.

Write the files with every digit, and leave the rounding to `digits=`. A number your analysis has rounded to zero gets no warning here, as the file holds only the zero, and a shortcode's `digits=` would round a rounded number again. Split files by the digits they need, as `digits=1` applies to whole numbers too, so a count of 189 shows as 189.0. It can't skip them: R's `write.csv()` writes a share of exactly 57 as `57`, just like a count.

A file's `digits=` works as `value-digits` does everywhere else. Text doesn't change, and the journal formats keep their two decimals for the estimate and limits.

Neither default changes a number shown as a p-value, with `style=p`, `p2` or `gtsummary`, or by `format=p`, `format=apa` or `format=nejm`. With `digits=1`, `style=p` still shows 0.034 as `0.034` and 0.0004 as `< 0.001`. To change the digits `style=p` shows, write `{{< var age.p.value style=p digits=2 >}}`, or `{p.value:p,2}` in a template. With `format=`, a shortcode's `digits=` changes only the estimate and limits.

Without a style, a p-value rounds like any other number. With `digits=1`, `{{< var age.p.value >}}` and `{p.value}` show 0.034 as `0.0`, with a warning, but 0.06 as `0.1` with none. Always give a p-value a style.

### Small numbers and text

Where `digits=` rounds a number that isn't zero to zero, as `2.6e-20` to `0.00`, it shows, with a warning; use `style=sci`, or `style=p` for a p-value. `sig=` and `digits=` can't be given together, nor `sig=` with a p-value style.

Without `format=`, these settings change only numbers. `digits=` or a style on a text value is ignored, with a warning. A number the file writes in scientific notation, as R writes a tiny p-value (`2.6e-20`), shows as written, with a warning; add `digits=`, or `style=p` for a p-value, to write it as a decimal.

## Excel workbooks

A `.xlsx` file's numbers show as Excel shows them, in each cell's number format. A cell that shows `41.2%` shows `41.2%` in the text, and one that shows `1,234.50` shows `1,234.50`.

To show more or fewer digits, add `digits=`, or set `value-digits` for the whole document. The number is rounded again from the cell's full value, not from what Excel shows, and stays in its format, so `41.2%` with `digits=2` is `41.24%`. Text the format adds, as `Fig.` or ` kg`, stays. A fraction, as `1/2`, can't show digits, so it shows as Excel shows it, with a warning, and a zero the format shows as a dash stays a dash. `digits=source` keeps the digits Excel shows, even with `value-digits` set. `value-decimal-mark` and `value-digit-grouping` apply too, so with `comma` and `period`, `1,234.50` shows as `1.234,50`.

A date, a yes/no (TRUE or FALSE) or an error such as `#N/A` shows as Excel shows it, as text. A formula shows the value Excel saved with the file, so save the workbook in Excel (or the program that wrote it) after it recalculates. A cell in General format shows as Excel does in a column of the standard width, so 1/3 shows as `0.333333333`.

In each sheet, the row that names the columns is the first past any title, or `header-row=`. The first column with something in it, in that row or below, holds each row's key.

## Stata data sets

A `.dta` file's numbers show as Stata shows them, in each variable's display format, so `0.21349` in `%9.3f` shows `0.213`, and `12000.5` in `%9.2fc` shows `12,000.50`. As in a workbook, `digits=` rounds again from the full value, not from what Stata shows, and `value-decimal-mark` and `value-digit-grouping` apply. A value with a value label shows its label, and a date shows as an embedded table shows it. A missing value is empty, unless it has a label, as `.d` labelled `Refused`.

## Staying current

When the analysis writes its file again, the preview and the editor show the new numbers as soon as the file is saved. Three things tell you when a number may be out of date.

- **`from=`.** Name the script that writes a file after its path, and the editor warns, at `values:` and at each value from that file, whenever the script was changed after the file was written. It compares the files' times; where git has committed both unchanged, as in a fresh clone, whose times are the checkout's, it compares their commits instead. Export warns too, and `value-strict` stops it. Separate more than one with commas, as `values: results/model.csv from=analysis.R,clean.R`. Name the data the analysis reads too, as `from=analysis.R,data/survey.csv`, and a changed data file warns as a changed script does. The editor sees a change to a file of a script's or a data file's kind (`.R`, `.do`, `.py`, `.csv`, `.dta`, `.rds`, `.parquet` and others) as soon as it's saved, and any other file the next time the document is read.

- **Importing from Word.** Each value in a Word file remembers what it showed. When you import a coauthor's copy, import warns about every value whose number differs from what your files give now, so you know the copy was made before the analysis changed. If the values files can't be read from where the Markdown is written, import says so instead.
- **`--check`.** `manuscript-markdown paper.md --check paper.docx` lists those values without importing, and fails if any differs, as a check before you send a draft.

Under each value, `--check` prints its sentence, or its table row, with the new numbers. Look there for words such as "rose" or "either way" that may no longer hold:

```text
paper.md:7:46: {{< var y2020.rate >}} shows 41.2 in paper.docx, and the files give 38.9 now
    The rate rose from 40.1 to 38.9, so either way it's above the target.
```

`from=` sees only the files it names. A [targets](https://docs.ropensci.org/targets/) pipeline knows every input, so check it before a strict export:

```sh
Rscript -e 'stopifnot(length(targets::tar_outdated()) == 0)' && manuscript-markdown paper.md --strict
```

## Quarto and other tools

A Quarto project's `_variables.yml` is read without listing it, as Quarto reads it: where frontmatter has no `values:` key, the `_variables.yml` beside the project's `_quarto.yml`, in the document's folder or a folder above it, gives the keys. Outside a Quarto project none is read, as in Quarto. To use it with other files, list it under `values:` too.

Quarto reads only `{{< var key >}}`, from `_variables.yml`, and shows a number as YAML reads it, so `1.50` shows as `1.5`, where this extension keeps `1.50`. It ignores the options here: `digits=1` shows the unrounded number, a `format=` on a row shows nothing, and `{{< cell >}}` stays as written, with a warning. To give Quarto, pandoc or any other tool the same numbers this extension shows, export one Markdown file with the values and included files filled in:

```sh
manuscript-markdown paper.md --to md
```

This writes `paper.resolved.md` beside it, with each value as its text, escaped for Markdown. Each [included section](specification.md#including-markdown-files) takes the place of its include, with its values as Word gets them. An [included table](embedded-tables.md) becomes a pipe or grid table with the numbers Word shows. These can't merge cells, so a merged cell's text goes in the first of its cells and the others are empty. A table with an image in it stays HTML. Links and image paths, and the frontmatter's `bibliography` and `csl` files, are rewritten to work from the folder of the new file. An include whose file can't be read stays, with a warning.

Everything else is as written. Numbers you typed in a table stay as typed, even with `table-digits`. Code keeps its shortcodes. In a grid table, a value keeps its cell's width; one wider than its cell has room for keeps its shortcode, with a warning. With `--strict`, it writes nothing while any value has a warning.

## In Word

Export writes each value as its number, so Word, a PDF and your coauthors see `41.2`. Behind the number Word keeps a field that remembers the shortcode. Coauthors can edit the number like any other text.

When you import their copy:

- An unchanged value comes back as its shortcode.
- A changed number comes back as a suggested replacement, `{~~{{< var age.estimate >}}~>41.5~~}`, so you can check it against your analysis. Import compares with what export showed, not with today's file, so rerunning the analysis in between doesn't mark every value as changed.
- A tracked edit comes back the same way, credited to whoever made it. If one person deleted the old number and another typed the new one, each keeps their part. If two people's insertions, or two people's deletions, are in one value, it keeps its text with their tracked changes, with a warning.
- A deleted value comes back as a deletion, `{--{{< var n >}}--}`.
- In a figure or table caption, a value comes back the same ways. If someone tracked a change to other text in a caption, import writes all the captions numbered with it as paragraphs, as it does without values, and their values still come back as shortcodes. A comment on a caption does the same. The picture's alt text then keeps the numbers as text, with a warning, as it does in a `fig-alt` when someone changes a caption's words with tracking off.
- In a table that import writes as HTML, because someone merged its cells in Word, a value comes back as its number. Import warns how many values came back as text.

Values work in paragraphs, headings, lists, quotes, notes, pipe and grid table cells, figure and table captions, links and inside tracked changes. The alt text Word gets from a figure's caption shows the numbers too. A value in an HTML table, a comment or other image alt text stays a shortcode. In a `fig-alt`, write the number itself.

Accept or reject a suggested replacement in a caption before you export again. Word gets a tracked change in a caption as its Markdown, with a warning.

## In the editor

- Type `{{< var ` to see the keys, each with what it shows and where it comes from, or `{{< cell ` to see the cells' addresses.
- Hover over a value to see what it shows, or why it shows its shortcode.
- A value from a file older than its `from=` script is marked out of date.
- **Go to Definition** opens the file at the key's line. For an Excel cell, hover shows its sheet and cell instead, for a Stata data set's, its cell, and for an `.rds` file's, the file's name.
- The editor warns about a key no file gives, an empty value, a file it can't find or read, a key given twice, an option it doesn't know, and text nearly a shortcode, with a quick fix (see [Typos](#typos)).

A section with no `values:` uses those of the parent that includes it, when the parent is open. To use them always, [name the parent](#a-paper-in-sections). See [the language server](language-server.md#values).

## Limits

- A values file can be up to 16 MB, as can the values of an `.rds` file, as JSON, or 32 MB for a CSV, TSV or Stata (.dta) table, as R's `write.csv` of 1,000,000 cells at 15 digits is some 18 MB. A table gives at most 1,000,000 cells.
- Excel's older `.xls` format isn't read; save the workbook as `.xlsx`. Nor is a workbook with a password, or a file in another format named `.xlsx`. A workbook can be up to 96 MB once decompressed, as can an [embedded table](embedded-tables.md)'s.
- A CSV, TSV or Stata file is read up to 1,000,000 cells, and a workbook up to 1,000,000 cells in all. Past that, the rows that fit are read, with a warning, and the rest aren't. Each table gives up to 1,000,000 values by row and column.
- A large values file is read only where a shortcode, a completion or a check asks: a CSV, TSV or Stata (.dta) table, its header any row, found past a title or `header-row=none`, its keys repeated, blank, with dots or a statistic's name as they may be, its headings repeated, `equation:variable` or an interval's spanning two columns; an Excel (.xlsx) workbook's sheets, read so too, a sheet's keys in any column, under a title or not, two of its sheets' keys the same or not, and its values past 1,000,000 or not; a table of modelsummary's layout or putexcel's two header rows; a JSON file, a key given twice or not, as names `<65` and `>65`, both `_65`; and a YAML file of data as R, Python and Quarto write it, block text, flow lists and mappings, anchors, aliases, merge keys, tags, escapes and long lines among them. A 1,000,000-cell table or a 16 MB JSON or YAML file takes about as much memory as R's own reader (`read.csv`, `haven::read_dta`, `readxl::read_excel`, `jsonlite::fromJSON`, `yaml::read_yaml`). `bun scripts/values-memory-bench.ts` measures each. Other files are read in full: a workbook with a sheet of modelsummary's layout, or a table of it two of whose terms may give one key; a table two of whose cells give one key where one is a format alias's; JSON or YAML hundreds of whose members have one name and each its own names given twice; and YAML with a `?` key, a tab outside quotes and comments, or an alias to a mapping that merges another.
- Of the values a file gives twice alike, or that two files give alike, the first 20 are warned of each and the rest counted in one warning.
- On Windows, a file on another computer's network share isn't read, as with [embedded tables](embedded-tables.md).
- The editor's warnings for a file outside the workspace update on your next edit. Hover and completion always read the file as it is.

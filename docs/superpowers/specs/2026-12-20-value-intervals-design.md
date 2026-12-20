# Estimates and confidence intervals in values: design

Status: approved, revision 11, 2026-12-20, after eleven rounds of review by GPT-6.3 Astra and Claude Opus 5.5.

## Goal

A manuscript should show a confidence interval from a values file, with its estimate or without it, however the analysis wrote the interval:

- its bounds in their own cells or fields, as broom's `conf.low` and `conf.high`;
- its bounds in one cell, as `0.9 to 1.5`, `0.9-1.5`, `0.9 - 1.5`, `(0.9 to 1.5)`, `(0.9-1.5)`, `(0.9 - 1.5)`, `(0.9, 1.5)` or `[0.9, 1.5]`;
- packed into one cell with the estimate, as `1.2 (0.9 to 1.5)`.

Number formats come from the document, so one template works whichever of these the file has. This is the "templates" phase the values design (`2026-12-19-result-values-design.md`) sketched as `value-format-ci: "{est} (95% CI {lo} to {hi})"` used with `{{< var m1.age format=ci >}}`, and keeps that sketch.

A guiding rule: where the finder can't be sure, it shows the shortcode with a warning that says how to choose. It never shows a plausible wrong number.

Priorities: R first, Stata second. Where a rule helps one tool and hurts another, it favors what R writes (broom, gtsummary, `confint()`, parameters, emmeans, marginaleffects, modelsummary, brms), then what Stata writes (`r(table)` through `putexcel`, esttab/estout, parmest, `export delimited`). Stata's own layouts are read as Stata writes them, not after reshaping.

Today the docs spell an interval with three shortcodes:

```markdown
Mean age was {{< var age.estimate digits=1 >}} years (95% CI {{< var age.low digits=1 >}} to {{< var age.high digits=1 >}}).
```

With this design:

```markdown
---
values: results.json
value-digits: 1
---

Mean age was {{< var age format=est >}} years (95% CI {{< var age format=ci >}}).
```

or with the journal's own format:

```markdown
---
values: model.csv
value-format-or: "{est} (95% CI {lo}–{hi})"
---

Each year of age raised the odds by {{< var age format=or digits=2 >}}.
```

## Syntax

`format=NAME` on `{{< var >}}` and `{{< cell >}}`. There's no new shortcode and no grammar change, since a format's name is made of the option characters the shortcode already reads. A template can't be written inline, because spaces and braces aren't option characters, so templates live in the frontmatter. Quarto ignores `format=`, as it ignores `digits=`.

### Templates

A frontmatter line `value-format-NAME: "TEMPLATE"` defines format `NAME`.
- `NAME` is letters, digits, `_` and `-`, and is case-sensitive.
- The template must be quoted, with `"` or `'`, and is read as a YAML scalar, as the other `value-*` settings are. Unquoted, as `value-format-ci: {lo} to {hi}`, it's a YAML error to Pandoc and Quarto. That's a diagnostic, with a quick fix that adds the quotes, and the format isn't defined.
- A template is plain text, not Markdown.

In a template, `{…}` is a placeholder and everything else is text. `{{` and `}}` write one literal brace. A placeholder is one of:

- `{est}`, `{lo}` or `{hi}`: the estimate, lower bound and upper bound, found as "Finding the parts" says. These always mean the parts found, never a field that happens to be named `lo`.
- `{name}`, any other name of key characters: the field `name` of the row the parts came from, as `{conf.low}` or `{p.value}` (see "Keys with fields").

`{name:…}`, with a colon, is reserved (as for a later `{p.value:3}`). It's a diagnostic now.

Diagnostics on the frontmatter line, each of which leaves the format undefined:
- an unquoted template;
- an empty template;
- an unmatched `{` or `}`;
- an empty or reserved placeholder;
- a second definition of the same name. The first is used.

### Built-in formats

| Name | Template |
| --- | --- |
| `est` | `{est}` |
| `lo` | `{lo}` |
| `hi` | `{hi}` |
| `ci` | `{lo} to {hi}` |
| `est-ci` | `{est} ({lo} to {hi})` |

A `value-format-NAME` line with one of these names replaces it, so `value-format-ci: "{lo}–{hi}"` changes every `format=ci` in the document. The default joins the bounds with ` to `, because a dash between two numbers that may be negative reads badly (`-0.5–-0.1`).

### Digits

- The shortcode's `digits=` rounds `{est}`, `{lo}` and `{hi}` only.
- A `{name}` field shows as it would alone as a value: with `value-digits`, the decimal mark and the grouping, but not the shortcode's `digits=`. So `digits=2` doesn't turn a `{p.value}` of `0.003` into `0.00`.
- `value-decimal-mark` and `value-digit-grouping` apply to every number.

### Mapping a file's columns

When a file's columns aren't found, or are found wrongly, name them. The same options work in two places:

- **On the file's `values:` line**, next to `prefix=` and `header-row=`. This is a default for every row of that file:
  ```yaml
  values:
    - results/emm.csv est=emmean lo=lower.CL hi=upper.CL
    - results/table2.csv ci=adjusted_ci
  ```
- **On one shortcode:**
  ```markdown
  {{< var age format=est-ci est=OR ci=95__CI >}}
  {{< cell Table_2.B2 format=est-ci lo=C2 hi=D2 >}}
  ```

The options:
- `est=` names the estimate.
- `lo=` and `hi=` name the bounds, and go together. One without the other is a warning, and it's ignored.
- `ci=` names a field or cell whose text holds the interval, or the estimate and interval.

How a mapping combines with the rest:
- **Each part separately.** A part that isn't mapped is still found as "Finding the parts" says, so `est=OR` alone still finds the bounds.
- **Shortcode over file.** The shortcode's options win over the file's. Its bounds (`lo=`/`hi=` or `ci=`) replace the file's bounds as a unit, so a shortcode's `ci=` replaces a file's `lo=`/`hi=`, and the reverse.
- **A missing field.** A field a shortcode maps but the row doesn't have is a warning, and the shortcode shows. A file-level mapping is a default, so a row without the field falls back to finding the part. A file-level mapping that no row of the file has, as a typo `est=emmaen`, is a diagnostic on its `values:` line.
- **Key form.** Mapped names are fields as keys write them, after the file's names become keys, and are matched exactly. So `95% CI` is `ci=95__CI`, since option values hold only key characters.
- **Relative to the row.** Mapped names, and `{name}` placeholders, are relative to the row the parts came from. Under step 5 below, `{{< var age.estimate format=x lo=low hi=high >}}` means `age.low` and `age.high`.
- **Cells.**
  - With `cell`, the options name cells.
  - An address without a sheet is in the sheet and file, with the prefix, of the shortcode's own cell: `lo=C2` on `{{< cell m1.Table_2.B2 >}}` means `m1.Table_2.C2`. An address with a sheet takes the shortcode's prefix: `lo=Table_3.C2` there means `m1.Table_3.C2`. It's case-insensitive, as cells are.
  - File-level mappings don't apply to `cell`, and a `{name}` placeholder with `cell` is a warning.
- **Completion.** After `est=`, `lo=`, `hi=` and `ci=`, completion offers the key's fields.

### When nothing changes

- A value without `format=` shows exactly as today, including a cell such as `1.2 (0.9 to 1.5)`, which shows as written.
- Parts are looked for only when a format asks for `{est}`, `{lo}` or `{hi}`.
- `{{< var age >}}`, where `age` is a row with no value of its own, is still a missing value. Its warning now says that `age` is a row, and suggests `format=est-ci`.

## Keys with fields

A **row key** is a key that has fields: a table row's key (`age` in a `term,estimate,...` table), or a JSON or YAML object (`age` in `{"age": {"est": 1.2}}`).
- A row key exists for `format=` even when it has no value of its own.
- It takes the source of its row (the row's line, or its first cell in a workbook), so hover and Go to Definition work.
- Completion after `{{< var ` offers a row key whose parts are found, with an example of what `format=est-ci` shows.
- Completion after `format=` offers the built-in formats and the document's own.

Readers build an index of each row's fields as they read: a table row's columns, or an object's members. An object member that is a list of two values is one field, holding both. A name that appears more than once in a row after the file's names become keys, as pandas writes `0, 0, 1` for a coefficient beside `conf_int()`, is stored as unusable, not first-wins, and is never used by the finder. A row that would use it warns, suggesting `cell` or renaming the columns, since a mapping can't name one of two fields with one name.
- The finder looks up fields in this index, not by scanning keys. So it doesn't take row `age.group`'s `age.group.estimate` as a field of row `age`.
- A key's fields always come from the one file and row that gives the key, never from two files that share a row key.

## Finding the parts

Only the parts the template uses are found. `format=ci` needs no estimate, so a row with `mean` and `median` and one bound pair works. `format=est` needs no bounds, so a row with two bound pairs and one estimate works. A mapping wins for the parts it names.

For `{{< var KEY format=... >}}`:

1. **Bound fields.** KEY's pairs of number fields found by the pair rules (below), in their ranking. The highest-ranked pair is the bounds. Ties at the top are broken as the pair rules say, or it's ambiguous.
2. **An interval field.** If step 1 found no pair, KEY's one interval field is used: a field whose name is an interval name (below) and that is either text that reads as an interval or as an estimate with an interval (see "Reading one cell"), or a list of two numbers.
   - Text gives the bounds, and its estimate, if it has one.
   - A two-number list gives its numbers as the bounds, as `{"age": {"est": 1.2, "ci": [0.9, 1.5]}}` does.
   - Fields with an interval name that don't read so, as a text `CI` of `95%`, aren't candidates. Two candidates are ambiguous.
3. **The estimate.** In this order:
   1. A mapped `est=`.
   2. The estimate inside the step 2 field's text, if it has one: `OR (95% CI)` = `1.22 (1.03 to 1.45)` gives `1.22`, even where an `estimate` field holds `0.20`.
   3. The field named by the bounds' names: what's left of the bound pair's names, or of the step 2 interval field's name, after removing the low/high word, interval words (including `confidence`, `interval` and `bound`), level numbers and the words `for` and `of`. For example, `mean_ci_lower` gives `mean`, SPSS linear's `95.0__Confidence_Interval_for_B_Lower_Bound` gives `B`, SPSS's `95__C.I.for_EXP_B__Lower` gives `exp b`, the `Exp(B)` column, and `aOR (95% CI)` gives `aOR`, so `aOR` is the estimate even beside an `OR` field. It's used only when a field has that name, compared with words joined, and it isn't an interval name.
   4. KEY's estimate-list fields (below). A field whose text doesn't read as a number, as broom.mixed's `effect` column (`fixed`), isn't a candidate when another candidate reads as one; fields with equal values count as one. With one, it's the estimate. With several whose values differ, see "Choosing among estimates". But where what's left of the bounds' names (step 3.3) is an estimate-list name that KEY doesn't have, as `aOR (95% CI)` on a row with `OR` and no `aOR`, this step is skipped. Qualifiers that aren't estimate-list names, as emmeans' `asymp` (`asymp.LCL`), posterior's `q` (`q5`) or SAS's `Wald` (`LowerWaldCL`), don't skip it. Synonyms count as one name here and in step 3.3: `or` = `oddsratio` = `oddsratioest`, `hr` = `hazardratio` = `hazratio`, `rr` = `riskratio`, and `adjusted` before one of these is `a` (`Adjusted OR` = `aOR`), so SAS PHREG's `HRLowerCL` finds `HazardRatio`, and `Adjusted OR (95% CI)` on a row with only `OR` skips this step. When the step is skipped, the template needs `est=`, with a warning saying so, unless the interval's own text has an estimate. `format=ci` still works.
   5. KEY's own value, as a two-column table's row or a JSON value has one.

   A text estimate that reads as an estimate with an interval (`estimate` = `1.2 (0.9 to 1.5)`) gives its estimate part, and gives the bounds where steps 1 and 2 found none. So `estimate = "1.2 (0.9 to 1.5)", conf.low = 0.87, conf.high = 1.52` gives `1.2 (0.87 to 1.52)`.
4. **KEY's own value read as one cell.** If there are still no bounds and KEY has a text value of its own, it's read as one cell. A value that is a list of two numbers, as `{{< var age.ci format=ci >}}` on `"ci": [0.9, 1.5]`, gives its bounds.
5. **An estimate's siblings.** If KEY's last name is in the estimate list (`age.estimate`) and its own value gives no bounds, steps 1 and 2 run on its parent row (`age`), with KEY's value as the estimate. The same check as step 3.4 applies: if the bounds' names name a different estimate-list name (`age.OR` beside `aOR (95% CI)`), it's the shortcode, with a warning that suggests `est=` on the row. So `{{< var age.estimate format=est-ci >}}` works on today's `age.estimate`, `age.low` and `age.high`, and on `age.ci` as a list.

### Choosing among estimates

A row can hold an estimate on two scales, as R's `cbind(Estimate = coef(m), OR = exp(coef(m)), exp(confint(m)))` writes `Estimate, OR, 2.5 %, 97.5 %`, and no order of names is right for every program. So, where step 3.4 finds several estimate-list fields whose values differ:
- The bounds are found, even for `format=est`, so `format=est` picks the estimate `format=est-ci` would.
- If exactly one lies within the bounds, it's the estimate.
- If none does, if more than one does, or if there are no bounds, it's the shortcode, with a warning that names the candidates and suggests `est=`. Lying within the bounds can't tell scales apart: in the R example, a log-odds of 1.0 lies within the odds ratio's interval 0.84 to 8.81, and a crude OR usually lies within the adjusted OR's interval.
- Two conventions settle the commonest pairs that both lie within: `mean` comes before `median` for a CI, as `posterior::summarise_draws()` writes both, and `median` before `mean` for an IQR or range (its field's name says so). The hover shows which field each part came from, and the docs say to check it there. SPSS's `B` comes before `Beta`, its standardized coefficient, since SPSS's interval is for `B`.

An estimate that is the only candidate, or is mapped, and lies outside its bounds shows, with a warning.

An estimate whose text doesn't read as a number, as gtsummary's reference rows' `—` or `Ref.`, shows the shortcode, with a warning that quotes the text.

6. **Stata's `r(table)`, statistics as rows.** `putexcel A1 = matrix(r(table)), names` writes a table whose rows are `b`, `se`, `z`, `pvalue`, `ll`, `ul`, ... and whose columns are the variables, so its keys are `b.age`, `ll.age` and `ul.age`.
   - If KEY isn't a row key, and a table of the file has a column named KEY whose rows include a Stata statistic (`b`, `se`, `z`, `t`, `pvalue`, `ll`, `ul`, `df`, `crit` or `eform`) or an estimate-list name, that column is KEY's row: its fields are the table's row keys, with the column's cells. So `{{< var age format=est-ci >}}` gives `b` with `ll` and `ul`. A row key named KEY wins over a column.
   - As other keys, an unprefixed KEY reads the first sheet; `Model2.age` reads sheet `Model2`, as `putexcel set ..., sheet(Model2) modify` writes one model per sheet.
   - Such a column key takes its header cell as its source, for hover and Go to Definition, and completion offers it. A missing-value warning on `b.age` points to `age` with `format=`.
   - **Equation names.** After `logit`, `logistic` and other models with equations, `r(table)`'s columns are `foreign:mpg`. `putexcel` may write `foreign:mpg` in one cell or the equation names in a row above the variable names; a header row in which some name repeats (`rep78, rep78, /` after `nbreg`), followed by a row with a blank first cell and names under them, is read as these two levels. esttab's `(1), (2)` header never repeats, so it isn't. A colon splits the equation from the variable only when every named column has one, so an R table's `age:sex` interaction isn't split.
     - The bare variable (`mpg`) is a key wherever it's unique across the table's columns. `eq.var` (`foreign.mpg`) always works, and is needed only for a variable that repeats, as each one after `mlogit`, or `_cons` after `mixed` with its ancillary equations.
     - Stata's `/` equation (`/:cut1` after `ologit`, `/:lnalpha` after `nbreg`) has no name, so its column's key is `cut1` (and `_.cut1`).
   - Factor variables keep Stata's names as keys: `2.rep78`, and `1.foreign#c.mpg` as `1.foreign_c.mpg`. The docs show them.
   - Fixtures follow what Stata's manuals say `putexcel` writes for `regress`, `logit`, `logistic`, `mlogit`, `ologit`, `nbreg` and a factor interaction. Stata isn't available on the test machine, so a real run should check them when one is.
7. **The interval on a row below.** esttab (with `ci`) and Stata's `etable` write a coefficient's interval, standard error or both on the rows below it, each with a blank cell in the key column, as `age,="0.21***"` then `,="[0.10,0.32]"`.
   - Where KEY is a table cell's value (`age._1_`, the `(1)` column of row `age`, or `age` itself with one model) and its own text gives no bounds, the cells directly below it in that run of blank-key rows are read. If exactly one reads as an interval, it gives the bounds (so a standard error row and then an interval row, as esttab writes with `se ci`, works). A standard error, as `(0.03)`, doesn't read.
   - The reader keeps rows with a blank key cell, in order, beside the row above them, for this step. Today it drops them, and they still give no keys of their own.
8. **modelsummary's data frame.** modelsummary writes `output = "x.csv"` and `"x.xlsx"` as a data frame: columns `part`, `term`, `statistic`, then one per model (`(1)` as `_1_`, or the model's name). A table whose first three column names are `part`, `term` and `statistic` is read as that shape, not as an ordinary table:
   - For rows whose `part` is `estimates`, the key is the `term`, and `term.M` is the cell of model column M in the row whose `statistic` is `estimate`. With one model column, `term` alone works too.
   - That term's other `statistic` rows, in the same column, are its fields: `conf.low`/`conf.high` as a pair, `conf.int` as an interval field, and `std.error`, `p.value` and the rest for `{name}` placeholders. So `{{< var age._1_ format=est-ci >}}` works with `statistic = "conf.int"` or with `conf.low` and `conf.high`.
   - Rows whose `part` is `gof` are keyed by `term` (`Num.Obs.` as `Num.Obs_`) with the model columns, as an ordinary row.
   - modelsummary writes each statistic in parentheses by default, as `(0.900)`. On these statistic rows, text that is one number in one pair of parentheses reads as that number, and shows as the number without them: `{std.error}` in `(SE {std.error})` shows `(SE 0.030)`. So `conf.low`/`conf.high` rows written as `(0.10)`/`(0.32)` still pair. Elsewhere a number in parentheses alone still isn't read. Fixtures cover `statistic = "conf.int"` and `c("conf.low", "conf.high")`.
   - One blank-named column before `part`, as base R's `write.csv()` writes row names, is allowed.
   - The implementation checks this against real modelsummary output, with modelsummary installed.

For `{{< cell ADDRESS format=... >}}`, a cell has no fields. Its text is read as one cell, and a plain number is the estimate. If that gives no bounds, the cell directly below, in a row whose first cell is blank, is read for them, as step 7 does. `lo=`, `hi=`, `est=` and `ci=` name other cells.

### Numbers and text

- A number value (JSON, YAML, CSV, or an Excel number cell) is a part as it is, and is never read as text. An Excel number keeps its number format and is rounded again with `digits=` as `{{< var >}}` rounds one now. So an accounting `(0.50)` or `$1.20` is an estimate, never an interval.
- The workbook reader marks a cell shown as a date or time. It's text to `{{< var >}}` as now, but it's never read as a part.
- Only a text value goes through "Reading one cell". That includes text fields such as `0.21***` in an `estimate` column, or `41.2%` in a CSV.
- For pairs and estimates, a text field that reads wholly as one `number`, without stars, counts as a number field. So Stata's `export delimited` output `.21`, `-.05`, a CSV's `39.8%`, a JSON string from `sprintf` and numbers stored as text in Excel all pair. It's shown as a part read from text.
- The CSV and TSV values reader reads Excel's text-forcing `="…"`, as esttab writes by default, while it splits the line: a field that starts with `="` runs to its closing `"` (with `""` for a quote), whatever delimiters are inside, and its text is what's inside. So `age,="[-344.7,-133.0]",="0.03"` is three fields: `age`, `[-344.7,-133.0]` and `0.03`. This changes today's text of such cells, which kept the `=` and quotes and split at the commas inside. It's an option to the CSV parser that only the values reader turns on, so embedded tables, which share the parser, aren't changed.

### Pair rules

To compare names, each field's key is split into words, in this order:
1. A number, a run of digits with at most one point inside or before it (`2.5`, `.95`, `0.025`, `95.0`), is one word.
2. The rest is split at `_`, `.`, `-` and spaces; between a lower-case letter and an upper-case one (`LowerCL` is `Lower`, `CL`); before the last capital of a run of capitals followed by a lower-case letter (`HRLowerCL` is `HR`, `Lower`, `CL`); and between letters and digits (`min95` is `min`, `95`; `Q2.5` is `Q`, `2.5`).
3. Words are case-folded, and adjacent single letters join (`C.I.` is `ci`). Where a test looks for an interval word, it also tries two adjacent words joined, so `CrI` (`cr`, `i`) is `cri`.

A **level number** is a number from 50 to 99.9 (`80`, `89`, `95`, `95.0`, `99.9`), or a decimal from .5 to .999 (`.95`). The interval's level is that number (times 100 for a decimal). For a percentile pair it's 100 − 2 × its lower number, with a pair summing to 1 first multiplied by 100, so `0.025`/`0.975` is 95. statsmodels' `0`/`1` pair has no known level.

A pair is two number fields that are the same, word for word, except in one place. The kind of difference sets its rank:

| Rank | Kind | Words that differ | Examples |
| --- | --- | --- | --- |
| 1 | Interval bounds | a low/high word, where the names also have an interval word (`conf`, `ci`, `cl`, `cri`, `hdi`, `eti`) or a level number; or `lcl`/`ucl`, `lci`/`uci`, `llci`/`ulci` | `conf.low`/`conf.high`, `CI_low`/`CI_high`, `lower.CL`/`upper.CL`, `asymp.LCL`/`asymp.UCL`, `LowerCL`/`UpperCL`, `ci.lb`/`ci.ub`, `mean_ci_lower`/`mean_ci_upper`, `lower_.95`/`upper_.95`, `Lower_95_`/`Upper_95_`, `l-95__CI`/`u-95__CI`, `min95`/`max95`, `eti89_lb`/`eti89_ub`, `coef_lower_95_`/`coef_upper_95_`, `CrI_low`/`CrI_high`, `HRLowerCL`/`HRUpperCL`, `LLCI`/`ULCI`, `BootLLCI`/`BootULCI` |
| 2 | Percentiles | two numbers, the lower under 25 and summing to 100, or under 0.25 and summing to 1, compared as decimals. The lower number is the lower bound. | `2.5__`/`97.5__`, `2.5_`/`97.5_`, `Q2.5`/`Q97.5`, `q5`/`q95`, `10_`/`90_`, `_0.025`/`0.975_`, `5__`/`95__` |
| 2 | statsmodels | the whole names `0` and `1`, as `conf_int()` writes to CSV | `0`/`1` |
| 3 | Bare bounds | a low/high word, with no interval word or level | `lower`/`upper`, `lo`/`hi`, `low`/`high`, `ll`/`ul`, `lb`/`ub`, `lwr`/`upr`, `Lower_Bound`/`Upper_Bound` |

- Low/high words: `lo`/`hi`, `low`/`high`, `lower`/`upper`, `l`/`u`, `ll`/`ul`, `lb`/`ub`, `lwr`/`upr`. `min`/`max` counts only with a level number (`min95`), so a `mean, sd, min, max` row has no pair.
- Percentiles exclude 25/75 (an interquartile range) and suffixes such as `mean0`/`mean1`.
- Within the top rank, ties are broken, in order:
  1. Two pairs with equal values are one. Excel's regression tool writes both `Lower 95%`/`Upper 95%` and `Lower 95.0%`/`Upper 95.0%`.
  2. A pair whose remaining name is the estimate wins. Here the estimate is one found without the bounds: mapped with `est=`, or KEY's only estimate-list field. So lifelines' `coef lower 95%`/`exp(coef) lower 95%` pairs are settled by `est=exp_coef_`.
  3. A pair whose remaining name is a field wins (statsmodels' `mean_ci_*` over `obs_ci_*`).
  4. Otherwise it's ambiguous, and the warning suggests `est=` first.
- A rank-3 pair whose remaining name is empty, as `lower`/`upper` or tidybayes' `.lower`/`.upper`, is used. One whose remaining name isn't empty is used only when that name is the estimate found without the bounds (mapped with `est=`, or KEY's only estimate-list field), as a hand-built `or, or_lo, or_hi` in R or `gen or_lb` in Stata. marginaleffects' `predicted_lo`/`predicted_hi` (predictions at the low and high value of x, not bounds) never form a pair without a mapping, on any row, since that's what those names always mean there.
- An interval-named number column, or one whose last word is `conf` (`[95% Conf.`), followed directly by a number column with a blank name, or by one whose name ends the label the first began (`Interval]`), as Stata's displayed table spans two cells, is a rank-1 pair, left then right. The reader names that blank header cell, as `_` plus its column's letter, even where it's the table's last column.

**Estimate list.** Its order only orders the candidates a warning names. A name is compared with its words joined, so `Exp_B_` is `expb`, `Coef_` is `coef` and `Odds_Ratio` is `oddsratio`:
- regression coefficients: `estimate`, `est`, `coefficient`, `coefficients`, `coef`, `expcoef`, `expb`;
- ratios: `or`, `aor`, `hr`, `ahr`, `rr`, `arr`, `irr`, `oddsratio`, `oddsratioest`, `hazardratio`, `riskratio`, `ratio`, `rate`;
- `emmean`, `lsmean`, `response`, `prob`, `fit`, `pred`, `predicted`, `surv` (`summary(survfit)`), `margin`, `dydx` (`dy/dx`), `difference`, `effect`, `value` (tidybayes' `.value`), `b`, `beta`; and a name whose last word is `trend`, as emtrends' `x.trend`;
- standardized coefficients and effect sizes: `stdcoefficient` (parameters' `Std_Coefficient`), `stdmedian`, `cohensd`, `cohensw`, `hedgesg`, `glassdelta`, `eta2`, `eta2partial`, `eta2generalized`, `omega2`, `omega2partial`, `epsilon2`, `cramersv`, `phi`, `r`, `rho`, each also with `adjusted` after it, as effectsize writes `Glass_delta_adjusted`;
- `predicted` counts only on a row with no `estimate` field, since marginaleffects' `comparisons()` writes `predicted`, `predicted_lo` and `predicted_hi` beside its `estimate` (ggeffects' `predicted` still works). `contrast` isn't in the list: marginaleffects writes a label such as `+1` there, which reads as a number. Stata's `Contrast` column takes `est=contrast`.
- ratios also include `rrr` and `hazratio` (Stata's `RRR` and `Haz. ratio`).
- A name with a `-` right before a word inside it, as `summary(coxph)`'s `exp(-coef)` (`exp_-coef_`), isn't an estimate-list name, so `exp(coef)` is the only candidate there.
- `mean`, `median`.

Where several of these differ in value, "Choosing among estimates" picks one by the bounds.

**Interval names.** After its words are split and level numbers dropped, a name counts if:
- its last word is `ci`, `cri`, `hdi`, `iqr`, `interval` or `range`;
- its words joined are `confint` or `confidenceinterval`;
- or its last word is `ui` or `pi` and it has a level number (`95_UI`).

Examples: `95% CI`, `CI (95%)`, `CI 95%`, `**95% CI**`, `95% Confidence Interval`, `OR (95% CI)`, `aOR (95% CI)`, `Adjusted OR (95% CI)`, `HR_95_CI`, `IQR`. An `iqr` or `range` name makes the interval an IQR or range, not a CI. Median (IQR) columns such as `41 (35–50)` therefore work with `format=est-ci`, with `median` as the estimate.

### Layouts to document

- **Stata's `r(table)`** works as `putexcel` writes it (step 6): `{{< var age format=est-ci >}}`, or `{{< var Results.age format=est-ci >}}` in a later sheet. Transposed (`matrix T = r(table)'`), it's an ordinary table.
- **esttab** works through the row below (step 7): `esttab using x.csv, ci` (not `plain`, which drops the brackets and model numbers), then `{{< var age._1_ format=est-ci >}}` for model (1). The `="…"` reading above handles esttab's default quoting.
- **modelsummary** works through its data frame (step 8): `modelsummary(m, output = "x.csv", statistic = "conf.int")`, then `{{< var age format=est-ci >}}`.
- **Excel's regression tool** puts its coefficients table below a block of statistics, so the header row isn't found. Use `header-row=` or `cell`.
- **A range on purpose.** To show a minimum and maximum, map them: `{{< var age format=ci lo=min hi=max >}}`.

### When parts can't be found

A template that asks for a part or field the key doesn't give shows the shortcode, with a warning naming what's missing and where it looked. For example: "`age` has no bounds: no pair of bound fields, and no interval field. Map them with `lo=` and `hi=`, or `ci=`."
- **Ambiguous:** the shortcode, with a warning naming the candidates and the option that chooses (`lo=`/`hi=`, `ci=` or `est=`).
- **Bounds out of order:** bounds from fields, mapped or found, with lo > hi show the shortcode, with a warning.
- **Unknown format name:** the shortcode, with a warning, never the plain value.
- **The wrong kind of interval:** a template whose text has a CI word (`CI`, `confidence`), used on an IQR or range, warns. So does a template that writes a level before a CI word (`95% CI`) used on an interval whose level differs, whether the level came from a cell's label (`90% CI`), from the field names (`q5`/`q95`, `l-90__CI`), or from a level field in the row (tidybayes' `.width`, the `CI` column of parameters, as `0.9`).
- **Several warnings:** one template can raise several (no `lo` and no `hi`, a bad `digits=`). They join into one message, in template order.

## Reading one cell

Spaces are written ` ` below. A space is any of: space, tab, a line break inside a cell (Excel's Alt+Enter), U+00A0, U+2009, U+202F. Wherever a space is allowed, one or more may appear, and the whole cell is trimmed first.

```
number   := sign? core exponent? percent?
sign     := "-" | "+" | U+2212 | "–" (en dash, only where a number starts: the cell's start, after "(" or "[", after a label, or after a separator)
core     := int ("." digits)? | "." digits
int      := digits | [0-9]{1,3} ("," [0-9]{3})+ | spacegrouped   (grouping only in the integer part; spacegrouped as the notes say)
exponent := [eE] ("-" | "+" | U+2212)? [0-9]+
percent  := " "? "%"
stars    := ("*" | "†" | "‡")+
sep      := " " "to" " " | " "? "," " " | "," | " "? ";" " "? | " " dash " " | dash | blank
dash     := "-" | "–" | "—"
blank    := (" " | tab)+     (ASCII space or tab only)
            (a "," with no space after it only as the notes say; blank only as the notes say)
label    := (level " "?)? word " "? (":" | ",")? " "?
level    := [0-9]{1,2}("." [0-9]+)? " "? "%"
word     := "CI" | "CrI" | "UI" | "HDI" | "PI" | "IQR"
interval := number sep number
bracketed:= "(" " "? interval " "? ")" | "[" " "? interval " "? "]"
labelled := label (interval | bracketed) | "(" " "? label interval " "? ")" | "[" " "? label interval " "? "]"
cell     := interval | bracketed | labelled
          | number stars? " "? (bracketed | labelled) stars?
          | number stars? " "? "," " "? labelled
          | number stars?
```

Notes:

- Words, `to` and labels match without regard to case. `to` needs a space on each side.
- A label needs one of the words. A level is part of a label only before a word, and a `%` number before a word is always its level, never an estimate. A number without `%` before a label is an estimate: `1.2 CI 0.9 to 1.5` reads as 1.2 with 0.9 to 1.5. So `95% CI 0.9 to 1.5` and `95% CI [0.90, 1.50]` have no estimate, `41.2% (39.8–42.6)` has the estimate `41.2%`, and `(12 0.9 to 1.5)` and `1.2, 95 0.9 to 1.5` don't read. `CI ` alone is a label.
- Brackets must match: `(` with `)`, `[` with `]`.
- A comma with no space after it separates only inside brackets, and only when one of the two numbers has a point: `(0.9,1.5)` and `[-344.7,-133.0]` are intervals. `0,95`, `(1,50)`, `(35,50)` and `1,2–1,5` don't read, with one warning: a comma with no space after it isn't read here, as it may be a decimal comma; add a space after it, or map the bounds with `lo=`/`hi=` or `ci=`. Where the whole bracket's content reads as one number with grouping, as `(1,234,567)` or `(1,234.50)`, it's one number, and the cell isn't an interval.
- A dash (`-`, `–` or `—`) separates only with a space on both sides or on neither. With none, the first number takes its sign greedily, then the dash separates, then the second number may have its own sign. An exponent's sign belongs to the exponent.
- Blanks alone (ASCII spaces or tabs, not U+00A0, U+2009, U+202F or a line break, which group digits or join an estimate to its standard error) separate two numbers in a bare interval, as R's `paste(conf.low, conf.high)` writes, and inside brackets that hold exactly two numbers, as Stata's `etable` writes `[-344.68  -133.03]`, with or without an estimate before them. So `-0.52 -0.08` and `–0.52 –0.08` are −0.52 to −0.08, and `0.9 1.5` is 0.9 to 1.5. `0.9 -1.5` is 0.9 and −1.5, which fails lo ≤ hi.
- **Space grouping.** A single character, an ASCII space, U+00A0, U+2009 or U+202F (never a tab or line break), between digit groups, with a first group that isn't `0`, as `scales::number()` writes `12 345`, `1 234.5` and `-1 234.5` (an optional sign, one to three digits, then groups of exactly three digits, before any point), is grouping, and the text is one `number` wherever text is read as one (an estimate, a pair's field, a part). Two or more blanks always separate, so Stata `etable`'s `[5  250]` is an interval, while `[5 250]` is one number in brackets and isn't read. Its warning says it reads as one grouped number, and to write the bounds with two spaces or a separator, or map `lo=`/`hi=` to cells that hold them. An interval field or `ci=` field that reads as one space-grouped number, as R's `paste()` writes integer bounds `100 200`, gets the same warning instead of the general "no bounds". How many spaces `etable` writes between its bounds is checked at implementation.
- Stars belong to the estimate, wherever they're written. A cell has at most one run of stars, either after the estimate or after the closing bracket. So `format=est` shows `0.21***`.
- The bounds must have lo ≤ hi, compared as numbers after sign characters, `%` and grouping are read. Otherwise the cell doesn't read.
- Percent:
  - Each part keeps the `%` it was written with.
  - The two bounds must both have `%` or both not. `1.2 (0.9 to 1.5%)` and `(39.8–42.6%)` don't read, with a warning that a `%` written once applies to one bound only.
  - The estimate may differ from its bounds, as in `41.2% (39.8–42.6)` and `41.2 (39.8% to 42.6%)`.
- A label's level (`90% CI`) is kept. If a template's text writes a different level before a CI word (`95% CI` in the template, `90% CI` in the cell), it's a warning.

| Cell | est | lo | hi | Why |
| --- | --- | --- | --- | --- |
| `0.9 to 1.5`, `0.9 TO 1.5`, `0.9-1.5`, `0.9 - 1.5`, `0.9–1.5` | | 0.9 | 1.5 | |
| `(0.9 to 1.5)`, `(0.9-1.5)`, `(0.9 - 1.5)`, `[0.9–1.5]` | | 0.9 | 1.5 | |
| `(0.9, 1.5)`, `[0.9, 1.5]`, `(0.9; 1.5)`, `(0.9,1.5)` | | 0.9 | 1.5 | |
| `[-344.7,-133.0]` | | -344.7 | -133.0 | esttab |
| `95% CI 0.9 to 1.5`, `95% CI: 0.9–1.5`, `95%CI:0.9-1.5`, `95 % CI 0.9-1.5`, `95% CI [0.90, 1.50]` | | 0.9 | 1.5 | label without an estimate |
| `0.9 1.5`, `-0.52 -0.08`, `–0.52 –0.08` | | 0.9, −0.52 | 1.5, −0.08 | blanks alone, as R's `paste()` writes |
| `[-344.68  -133.03]`, `1.2 [0.9  1.5]` | (1.2) | −344.68, 0.9 | −133.03, 1.5 | Stata `etable` |
| `0.9 -1.5`, `0.9 –1.5` | | | | blanks, then −1.5: lo > hi |
| `12 345`, `1 234.5`, `-1 234.5` | 12 345 | | | one number grouped with a single space: an estimate |
| `(12 345)` | | | | one number in parentheses: accounting negative, not read |
| `[5 250]` | | | | one number in brackets: not read, with a warning that it reads as one grouped number |
| `0 100`, `[0 100]` | | 0 | 100 | a first group of `0` isn't grouping |
| `[5  250]` | | 5 | 250 | two blanks separate |
| `0.9, 1.5` | | 0.9 | 1.5 | gtsummary's `ci` column |
| `1.2, 0.9 to 1.5` | | | | no label after the comma, not read |
| `–0.5 – –0.1` | | -0.5 | -0.1 | en dash as a sign after a dash separator |
| `95% (0.9–1.5)` | 95% | 0.9 | 1.5 | no CI word, so `95%` is an estimate (outside its bounds, with a warning) |
| `1.2 (0.9 to 1.5)`, `1.2 (0.9–1.5)`, `1.2 [0.9, 1.5]`, `1.2 [0.9,1.5]` | 1.2 | 0.9 | 1.5 | |
| `1.2 (95% CI 0.9 to 1.5)`, `1.2 (95% CI: 0.9-1.5)`, `1.2 (CI 0.9 to 1.5)` | 1.2 | 0.9 | 1.5 | label inside |
| `1.20 (95% CI, 0.90-1.50)`, `1.2 (95% CI, 0.9 to 1.5)` | 1.20 | 0.90 | 1.50 | AMA and NEJM |
| `1.2, 95% CI 0.9 to 1.5`, `1.20, 95% CI [0.90, 1.50]`, `1.2 95% CI (0.9–1.5)` | 1.2 | 0.9 | 1.5 | APA; a label is required after a comma |
| `1.20⏎(0.90–1.50)`, `1.2` NBSP `(0.9–1.5)` | 1.20 | 0.90 | 1.50 | line break or NBSP as a space |
| `-0.5--0.1`, `−0.5–−0.1` | | -0.5 | -0.1 | U+2212 as minus |
| `-0.5-0.1` | | -0.5 | 0.1 | |
| `-0.3 (-0.5 to -0.1)`, `–0.30 (–0.52 to –0.08)` | -0.3 | -0.5 | -0.1 | en dash as a sign where a number starts |
| `−.3 (−.5 to −.1)` | −.3 | −.5 | −.1 | no leading zero; U+2212 kept |
| `41.2% (39.8% to 42.6%)` | 41.2% | 39.8% | 42.6% | percent on each |
| `41.2% (39.8–42.6)` | 41.2% | 39.8 | 42.6 | percent on the estimate only |
| `0.21*** (0.10, 0.32)`, `0.21 (0.10, 0.32)***` | 0.21*** | 0.10 | 0.32 | stars go with the estimate |
| `(1,234, 2,345)` | | 1,234 | 2,345 | grouping, then comma-space |
| `1.2e-3 (1.0e-4 to 2.0e-3)`, `1.2e−3 (1e−4–2e−3)` | 1.2e-3 | 1.0e-4 | 2.0e-3 | |
| `41 (35–50)` | 41 | 35 | 50 | median (IQR) |
| `0.21***` (text) | 0.21*** | | | a plain number is an estimate only |
| `0.21 (0.03)` | | | | one number in brackets: a standard error (modelsummary's form), not read, so `format=est` shows the shortcode, with a warning |
| `(0.03)` | | | | accounting negative, not read |
| `1,234` | 1,234 | | | grouping: one number, an estimate |
| `(1,234,567)`, `(1,234.50)` | | | | one grouped number in parentheses, not read |
| `0,95`, `(1,50)`, `(1,2; 1,5)`, `1,2–1,5` | | | | decimal commas, not read, with a warning |
| `1.5-0.9` | | | | lo > hi |
| `1.2 (0.9 to 1.5%)` | | | | bounds' units differ, with a warning |
| `(12 0.9 to 1.5)`, `1.2, 95 0.9 to 1.5` | | | | not a label |
| `0.21*** (0.10, 0.32)***` | | | | two runs of stars |
| `(0.9 to 1.5]` | | | | brackets don't match |
| `n/a`, `NA`, `` | | | | not read |

### Showing a part read from text

Each part is read to a plain number, rounded and formatted, and then its decoration is put back.

- The decoration is its sign character, `%` and stars. U+2212 stays U+2212. An en dash used as a sign is shown as U+2212.
- `digits=source` shows the part as written.
- A part that rounds to zero loses its minus sign, as the number formatter does now (`-0.004` to 2 digits is `0.00`).
- Grouping is applied again, not copied: `9,999.6` with `digits=0` is `10,000`. With `value-digit-grouping` set, the document's grouping is used. With it at `source`, the default, a part is regrouped with the character it was written with, or, written without grouping, with the character of the other parts of the same cell or row (the parts' fields, and step 7's row below) when they have one, the estimate's first, else the lower bound's (so `999.6 (950.2 to 1 040.8)` with `digits=0` is `1 000 (950 to 1 041)`): commas, or the space, U+00A0, U+2009 or U+202F of `scales::number()` and others, after rounding, so `9 999.6` with `digits=0` is `10 000`. Where that character would be the decimal mark, as source commas with `value-decimal-mark: comma`, the groups take periods instead, as the Excel formatter does, so `1,234.50 (1,100.20 to 1,400.80)` shows as `1.234,50 (1.100,20 to 1.400,80)`; a fixture covers the estimate and its bounds.
- A part with no leading zero keeps none (`.05`, `−.3`).
- `+` stays.

## Word, the preview and the editor

- **Word.** One shortcode is one `MANUSCRIPT_VALUE` field. Its payload is the shortcode as written plus the text shown. Import is unchanged: an unchanged field comes back as the shortcode, and a changed one as a substitution.
- **One resolver.** It returns the text, all warnings, and each part's source. Export, the preview, hover, diagnostics and Go to Definition all use it.
  - Export drops its separate "isn't in any file" check for a key the resolver found.
  - The preview shows the resolver's warning in its hover, as export does.
- **Hover** shows the format's template and where each part came from (file and line, or cell).
- **Frontmatter.**
  - `value-format-*` is a known key prefix, so it gets no "Did you mean" suggestion.
  - Template diagnostics are placed on its line.
  - It rides the same unused-keys round trip through Word that `value-digits` does. A test checks that.
- **Tests** cover formatted output, a coauthor's edit to a formatted value, and missing parts. The parse table, the pair-rule examples, the estimate-choice examples and the layouts above each become fixtures, including an end-to-end esttab CSV with `="…"` fields checking that both the interval and the next column read.

## Not in this version

- Decimal commas inside a cell.
- Per-placeholder digits (`{est:2}`). The colon form is reserved for it.
- Reading the interval's level as a part. Templates write it as text, and a mismatch warns.
- Stata `.dta` values (still parked).

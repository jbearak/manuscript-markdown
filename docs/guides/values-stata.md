# Put numbers from Stata in your paper

Your do-file saves its results to a workbook, and your paper names the ones it wants. Rerun the do-file and the paper shows the new numbers, so you never retype them.

Before you start, [install VS Code and the extension](../intro.md#installing-vs-code). You need Stata 14 or later. You don't need Excel.

## 1. Save your results

This do-file uses one of Stata's example data sets. Save it as `analysis.do` in a new folder and run it from there.

```stata
webuse lbw, clear

putexcel set results.xlsx, replace
regress bwt smoke age
putexcel A1 = matrix(r(table)), names
```

The last line saves the regression table Stata has just shown you. `results.xlsx` has a column for each variable. These are the rows we'll use, rounded:

| | smoke | age | _cons |
| --- | ---: | ---: | ---: |
| b | -277.3 | 11.2 | 2793.1 |
| ll | -488.3 | -8.3 | 2317.8 |
| ul | -66.2 | 30.7 | 3268.4 |

`b` is the coefficient. `ll` and `ul` are the lower and upper confidence limits. The other rows include `se`, `t` and `pvalue`.

## 2. Name them in a sentence

Save this as `paper.md` in the same folder.

```markdown
---
values: results.xlsx
---

After adjustment for age, smoking during pregnancy was associated with a
difference in birth weight of {{< var smoke format=est digits=0 >}} g
(95% CI {{< var smoke format=ci digits=0 >}}).
```

Each `{{< ... >}}` is a *shortcode*, and a number takes its place. `smoke` is the column. `format=est` gives the coefficient and `format=ci` gives both limits. `digits=0` rounds to whole grams.

## 3. Look, then export

Open `paper.md` in VS Code and press `Ctrl+K V` (`Cmd+K V` on Mac). The preview reads:

> After adjustment for age, smoking during pregnancy was associated with a difference in birth weight of -277 g (95% CI -488 to -66).

Check the three numbers against the `smoke` row of Stata's output. To export, click the document icon in the editor toolbar and choose **Export to Word**. From a terminal, use [`manuscript-markdown paper.md`](../cli.md).

That's all of it. For your own paper, put the first `putexcel` line before your regression and the second one straight after it. If another command runs in between, it can replace the table you meant to save.

## Other ways to write a result

| In your paper | You get |
| --- | --- |
| `{{< var se.smoke digits=1 >}}` | 107.0 |
| `{{< var smoke format=p >}}` | p = 0.010 |
| `{{< var smoke format=est-ci digits=0 >}}` | -277 (-488 to -66) |
| `{{< var smoke format=apa digits=0 >}}` | -277, 95% CI [-488, -66], p = .010 |

Type `{{< var` and a space to pick from everything in your file. A factor variable such as `i.smoke` has a column for each level, such as `1.smoke`.

**Your own wording.** Describe it once at the top of the paper, then use it for any variable.

```yaml
values: results.xlsx
value-format-grams: "{est:0} g (95% CI {lo:0} to {hi:0})"
```

`{{< var smoke format=grams >}}` gives -277 g (95% CI -488 to -66). You can use `{est}`, `{lo}`, `{hi}`, `{p}` and any row of the table by name, such as `{se}` or `{t}`. `:0` sets the decimals, and `{p:p}` writes a p-value. [More about formats](../values.md#journal-formats)

If you ran the regression with `level(90)`, write 90% in the sentence and add `level=90` to `format=apa`.

## Other results to save

**Counts and means.** Put them on a second sheet, with a name in column A and the number in column B.

```stata
putexcel set results.xlsx, sheet(Numbers) modify
summarize age
putexcel A1 = ("name") B1 = ("value") A2 = ("births") B2 = (r(N)) A3 = ("mean_age") B3 = (r(mean))
```

Then `{{< var Numbers.births >}}` gives 189 and `{{< var Numbers.mean_age digits=1 >}}` gives 23.2.

**Rounding.** Don't use `round()` in Stata. Save every digit and let the paper round, so it can warn you when a small number rounds to zero. To set the decimals once for many numbers, save shares and counts in separate workbooks, each with [a `prefix=`](../values.md#listing-files) and [its own `digits=`](../values.md#digits-for-one-file).

**A second model.** Save it on its own sheet with `putexcel set results.xlsx, sheet(Model2) modify`, then write `{{< var Model2.smoke format=est >}}`.

**Odds ratios.** Use `logistic` with a 0/1 outcome, in a workbook of its own.

```stata
putexcel set odds.xlsx, replace
logistic low smoke age
putexcel A1 = matrix(r(table)), names
```

```yaml
values:
  - results.xlsx
  - odds.xlsx prefix=odds
```

Then `{{< var odds.smoke format=est-ci digits=1 >}}` gives 2.0 (1.1 to 3.8). If you see braces, or a warning that values are given twice, the outcome's name is in a row above the variables' names. Write `odds.xlsx header-row=2 prefix=odds` to skip it.

**A table from `esttab`**, which comes with `ssc install estout`. Save it with `esttab using table.csv, ci nostar` and set `values: table.csv`. For model (1), write `{{< var smoke._1_ format=est-ci digits=0 >}}`. [`parmest` and `regsave` work too.](../values.md#recipes)

## When your results change

Close the workbook if it's open in Excel and rerun the do-file. The preview updates by itself. Export again for a new Word file. One you've already sent keeps its old numbers, and when it comes back, import lists the ones that have changed since.

To be warned when you've changed the do-file but not rerun it, name it too: `values: results.xlsx from=analysis.do`.

## When a coauthor edits the Word file

1. When you send a draft, keep a copy of the Word file as `sent.docx`.
2. Save the file that comes back as `returned.docx`. In VS Code's Explorer, right-click each one and choose **Export to Markdown**. If it asks to replace your `.bib` file, cancel and [use a separate folder](review.md#shared-bibliographies).
3. Select `sent.md` and `returned.md` in the Explorer, right-click and choose **Compare Selected**. Copy the changes you accept into `paper.md`. Import doesn't touch that file, so what you've written since is safe.

Numbers your coauthor left alone come back as shortcodes. If they typed over one, you see both:

```markdown
{~~{{< var smoke format=est digits=0 >}}~>-300~~}
```

Check it against Stata. If the old number is right, there's nothing to change. If theirs is, fix the do-file and rerun it.

## If you see braces instead of a number

Hover over the shortcode in `paper.md` to read why. Usually the workbook isn't in the folder `values:` points to, or a name is spelled differently in it. Run `pwd` in Stata to see where it saved the file. If hovering shows nothing, update the extension.

# Manuscript Markdown for Quarto users

Manuscript Markdown is for papers whose coauthors work in Word. You write in Markdown much as you do in Quarto, export a `.docx`, and bring your coauthors' tracked changes and comments back into the Markdown.

The big difference is that it doesn't run code. Your analysis is an R script that saves its results to a file. Your paper is a plain `.md` file that reads them.

Before you start, [install VS Code and the extension](../intro.md#installing-vs-code).

## Your first number

Save this as `analysis.R` in a new folder and run it from there. It uses birth weight data that comes with R. The last lines save what the paper needs.

```r
fit <- lm(bwt ~ smoke + age, data = MASS::birthwt)
ci <- confint(fit)["smoke", ]
difference <- sprintf("%.0f g (95%% CI %.0f to %.0f)",
                      coef(fit)["smoke"], ci[1], ci[2])

yaml::write_yaml(list(
  births = nobs(fit),
  smoked = mean(MASS::birthwt$smoke),
  difference = difference
), "results.yml")
```

Save this as `paper.md` in the same folder.

```markdown
---
values: results.yml
---

We studied {{< var births >}} births. Of the mothers,
{{< var smoked style=percent digits=1 >}} smoked during pregnancy. After
adjustment for age, this was associated with a difference in birth weight
of {{< var difference >}}.
```

Press `Ctrl+K V` (`Cmd+K V` on Mac). The preview reads:

> We studied 189 births. Of the mothers, 39.2% smoked during pregnancy. After adjustment for age, this was associated with a difference in birth weight of -278 g (95% CI -489 to -67).

Check it against `coef(fit)` and `confint(fit)` in R. In `paper.md`, hover over a shortcode to see which file and name it read.

There's no render step. The preview updates when you edit the text or rerun the script. For Word, click the document icon in the editor toolbar and choose **Export to Word**. From a terminal, use [`manuscript-markdown paper.md`](../cli.md).

You can format a result in R, like `difference`, or in the paper, like `smoked`. Quarto's `var` takes no options, but here `style=percent digits=1` turns the saved 0.3915 into 39.2%. The [R guide](values-r.md) formats estimates, intervals and p-values straight from a `broom::tidy()` table.

## What you already know

- `{{< var key >}}`. In a Quarto project, `_variables.yml` works too, without `values:`.
- `[@smith2020]` citations from a `.bib` file.
- `@fig-trend` and `@tbl-results`, with `![Caption](trend.png){#fig-trend}` for a figure and `: Caption {#tbl-results}` under a table.
- Pipe tables, `$x$` math and `[^1]` footnotes.
- `{{< pagebreak >}}` for a new page.
- `{{< include methods.md >}}` on a line of its own. It takes a `.qmd` file too, and a table's file, as `{{< include results.xlsx sheet=2 >}}`.

## What's different

| In Quarto | In Manuscript Markdown |
| --- | --- |
| Code runs inside the `.qmd` | Your R script runs separately. A code chunk in the paper is shown as code. |
| `` `{r} x` `` | Save `x` from the script, then write `{{< var x >}}`. |
| Figures from chunks | `ggsave("trend.png")` in the script, then `![Caption](trend.png){#fig-trend}` in the paper. |
| Tables from chunks | [Save them from the script](#tables-from-r) and include the file. |
| Paths in an included file start from the main document's folder | They start from the included file's own folder. |
| Other shortcodes, as `{{< meta title >}}` and `{{< embed notebook.ipynb >}}` | Not supported. They show as typed, with a warning. |
| `::: {.callout-note}` | `> [!NOTE]` on one line and `> Your text` on the next. Other `:::` blocks appear as typed. |
| `@sec-methods` and `@eq-model` | Not supported. Write "see Methods" and delete `{#sec-methods}` from the heading. |
| `^[An inline footnote]` | `[^1]`, with `[^1]: The note` on a line of its own. |
| `author:`, `date:` and `abstract:` | Not shown in Word. Write them in the text. |
| Settings in `_quarto.yml` | Put `bibliography:` and `csl:` at the top of the paper. |
| `format:` and `reference-doc:` | Not applied. Use [Export to Word with Template](../ui.md#export-to-word-with-template). |

## Tables from R

Have the script write the table to a file, with its caption and label.

```r
means <- aggregate(bwt ~ smoke, MASS::birthwt, mean)
rows <- knitr::kable(means, format = "pipe", digits = 0)
writeLines(c(rows, "", ": Mean birth weight {#tbl-means}"), "means.md")
```

In the paper, put `{{< include means.md >}}` on a line of its own and refer to it as `@tbl-means`. Word numbers it like any other table. For a gtsummary table, use `gtsummary::as_kable(tab, format = "pipe")` as the rows.

## Move a paper over

1. Copy `paper.qmd` to `paper.md`.
2. Pull the code into a new script with `knitr::purl("paper.qmd", "paper-code.R")`, then delete the chunks from `paper.md`. `purl` overwrites without asking, so pick a name that isn't taken.
3. Where a chunk made a figure or table, put the image or the include there instead. Keep its label: `#| label: fig-trend` becomes `{#fig-trend}`.
4. `purl` leaves out inline code. For each `` `{r} ...` `` or `` `r ...` ``, add the result to the list the script saves with `yaml::write_yaml()`, and write `{{< var name >}}` in its place. Name the file under `values:` at the top of the paper.
5. Preview the paper and look for leftover `:::`, `@sec-` and `@eq-`. The Problems panel lists shortcodes that aren't supported.

## When a coauthor edits the Word file

This is what's new. A returned Word file becomes Markdown again, so you can see what changed.

1. When you send a draft, keep a copy of the Word file as `sent.docx`.
2. Save the file that comes back as `returned.docx`. In VS Code's Explorer, right-click each one and choose **Export to Markdown**. If it asks to replace your `.bib` file, cancel and [use a separate folder](review.md#shared-bibliographies).
3. Select `sent.md` and `returned.md` in the Explorer, right-click and choose **Compare Selected**. Copy the changes you accept into `paper.md`. Import doesn't touch that file, so what you've written since is safe. If you've both changed a sentence, combine the two by hand.
4. If the paper includes other files, such as a table from R, each import writes its own copy of them: `means.imported.md`, then `means.imported-2.md`. Compare those too. Copy the changes you accept into the original file, or into the script if that writes it, and keep the include line in `paper.md` as it is.

Tracked changes and comments arrive as markup in the text: `{++added++}`, `{--deleted--}`, `{~~old~>new~~}` and `{>>a comment<<}`. Numbers your coauthor left alone come back as shortcodes. If they typed over one, you see both:

```markdown
{~~{{< var difference >}}~>-300 g (95% CI -489 to -67)~~}
```

Check it against R. If the old number is right, there's nothing to change. If theirs is, fix the script and rerun it.

[Review a draft with a Word coauthor](review.md) covers replies, shared bibliographies and papers split into several files.

## If you see braces instead of a number

Hover over the shortcode in `paper.md` to read why. Usually the file isn't in the folder `values:` points to, or a name is spelled differently in it. Once you add `values:`, `_variables.yml` is no longer read by itself, so [list it too](../values.md#listing-files). If hovering shows nothing, update the extension.

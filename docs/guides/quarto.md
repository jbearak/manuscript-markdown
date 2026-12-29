# Manuscript Markdown for Quarto users

Manuscript Markdown is for papers whose coauthors work in Word. You write in Markdown much as you do in Quarto, export a `.docx`, and bring your coauthors' tracked changes and comments back into the Markdown.

The big difference is that it doesn't run code. Your analysis is an R script that saves its results to a file. Your paper is a plain `.md` file that reads them.

Before you start, [install VS Code and the extension](../intro.md#installing-vs-code) and run `install.packages("yaml")` in R.

## Your first number

Save this as `analysis.R` in a new folder and run it from there. It counts the births in a data set that comes with R.

```r
yaml::write_yaml(list(births = nrow(MASS::birthwt)), "results.yml")
```

Save this as `paper.md` in the same folder.

```markdown
---
values: results.yml
---

We studied {{< var births >}} births.
```

Press `Ctrl+K V` (`Cmd+K V` on Mac). The preview reads:

> We studied 189 births.

There's no render step. The preview updates when you edit the text or rerun the script. For Word, click the document icon in the editor toolbar and choose **Export to Word**. From a terminal, use [`manuscript-markdown paper.md`](../cli.md).

## Add a result from a model

Each number is another entry in the list. This version of the script saves a coefficient too.

```r
fit <- lm(bwt ~ smoke + age, data = MASS::birthwt)

yaml::write_yaml(list(
  births = nobs(fit),
  difference = coef(fit)[["smoke"]]
), "results.yml")
```

Use both in the paper.

```markdown
---
values: results.yml
---

We studied {{< var births >}} births. After adjustment for age, smoking
during pregnancy was associated with a difference in birth weight of
{{< var difference digits=0 >}} g.
```

> We studied 189 births. After adjustment for age, smoking during pregnancy was associated with a difference in birth weight of -278 g.

Check them against `nobs(fit)` and `coef(fit)` in R. In `paper.md`, hover over a shortcode to see which file and name it read.

Quarto's `var` takes no options, but here `digits=0` rounds the saved -278.356, and [others](../values.md#shortcode-options) write percentages and p-values. For confidence intervals, save a `broom::tidy()` table as in the [R guide](values-r.md), or save the finished phrase from R and use it as it is.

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
| `format:` and `reference-doc:` | Not applied. Use [Export to Word with Template](../ui.md#export-to-word-with-template), or `--template` on the [command line](../cli.md#options). |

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
2. Save the file that comes back as `returned.docx`. In VS Code's Explorer, right-click each one and choose **Export to Markdown**. If it asks to replace your `.bib` file, cancel and [use a separate folder](review.md#shared-bibliographies). Delete `sent.md` and `returned.md` from an earlier round first, as replacing one also replaces the files it includes.
3. Select `sent.md` and `returned.md` in the Explorer, right-click and choose **Compare Selected**. Copy the changes you accept into `paper.md`. Import doesn't touch that file, so what you've written since is safe. If you've both changed a sentence, combine the two by hand.
4. If the paper includes other files, such as a table from R, each import writes its own copy of them: `means.imported.md`, then `means.imported-2.md`. Compare those too. Copy the changes you accept into the original file, or into the script if that writes it, and keep the include line in `paper.md` as it is.

Tracked changes and comments arrive as markup in the text: `{++added++}`, `{--deleted--}`, `{~~old~>new~~}` and `{>>a comment<<}`. Numbers your coauthor left alone come back as shortcodes. If they typed over one, you see both:

```markdown
{~~{{< var difference digits=0 >}}~>-300~~}
```

Check it against R. If the old number is right, there's nothing to change. If theirs is, fix the script and rerun it.

Suppose they changed "associated with" to "linked to", and you've rerun the script since sending the draft. Make the same change to the words in `paper.md` and leave the shortcode alone. The paper then has their wording and your new number.

[Review a draft with a Word coauthor](review.md) covers replies, shared bibliographies and papers split into several files.

## If you see braces instead of a number

Hover over the shortcode in `paper.md` to read why. Usually the file isn't in the folder `values:` points to, or a name is spelled differently in it. Once you add `values:`, `_variables.yml` is no longer read by itself, so [list it too](../values.md#listing-files). If hovering shows nothing, update the extension.

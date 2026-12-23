# Put numbers from R in your paper

Your R script saves its results to a file, and your paper names the ones it wants. Rerun the script and the paper shows the new numbers, so you never retype them.

Before you start, [install VS Code and the extension](../intro.md#installing-vs-code) and run `install.packages("broom")` in R.

## 1. Save your results

This script uses birth weight data that comes with R. Save it as `analysis.R` in a new folder and run it from there.

```r
fit <- lm(bwt ~ smoke + age, data = MASS::birthwt)

results <- broom::tidy(fit, conf.int = TRUE)
write.csv(results, "results.csv", row.names = FALSE)
```

`results.csv` has a row for each term in the model. These are the columns we'll use, rounded:

| term | estimate | conf.low | conf.high |
| --- | ---: | ---: | ---: |
| (Intercept) | 2791.2 | 2315.9 | 3266.6 |
| smoke | -278.4 | -489.4 | -67.3 |
| age | 11.3 | -8.2 | 30.8 |

It also has `std.error`, `statistic` and `p.value`.

## 2. Name them in a sentence

Save this as `paper.md` in the same folder.

```markdown
---
values: results.csv
---

After adjustment for age, smoking during pregnancy was associated with a
difference in birth weight of {{< var smoke.estimate digits=0 >}} g
(95% CI {{< var smoke format=ci digits=0 >}}).
```

Each `{{< ... >}}` is a *shortcode*, and a number takes its place. `smoke.estimate` is the row, a dot and the column. `format=ci` finds both confidence limits in the `smoke` row. `digits=0` rounds to whole grams.

## 3. Look, then export

Open `paper.md` in VS Code and press `Ctrl+K V` (`Cmd+K V` on Mac). The preview reads:

> After adjustment for age, smoking during pregnancy was associated with a difference in birth weight of -278 g (95% CI -489 to -67).

Back in `paper.md`, hover over a shortcode to see which row and column it read. Check the numbers against `coef(fit)` and `confint(fit)`. To export, click the document icon in the editor toolbar and choose **Export to Word**. From a terminal, use [`manuscript-markdown paper.md`](../cli.md).

That's all of it. For your own paper, put the last two lines of the script after your own model.

## Other ways to write a result

| In your paper | You get |
| --- | --- |
| `{{< var smoke.std.error digits=1 >}}` | 107.0 |
| `{{< var smoke format=p >}}` | p = 0.010 |
| `{{< var smoke format=est-ci digits=0 >}}` | -278 (-489 to -67) |
| `{{< var smoke format=apa digits=0 >}}` | -278, 95% CI [-489, -67], p = .010 |

Type `{{< var` and a space to pick from everything in your file. Names keep letters, digits, dots, `-` and `_`, and anything else becomes `_`. Each level of a factor except the reference has its own row, so with `factor(race)` in the model, level 2 is `factor_race_2`.

**Your own wording.** Describe it once at the top of the paper, then use it for any row.

```yaml
values: results.csv
value-format-grams: "{est:0} g (95% CI {lo:0} to {hi:0})"
```

`{{< var smoke format=grams >}}` gives -278 g (95% CI -489 to -67). You can use `{est}`, `{lo}`, `{hi}`, `{p}` and any column by name, such as `{std.error}` or `{statistic}`. `:0` sets the decimals, and `{p:p}` writes a p-value. [More about formats](../values.md#journal-formats)

## Other results to save

**Counts, means and percentages.** Put them in a list. This needs the `yaml` package.

```r
births <- MASS::birthwt
numbers <- list(births = nrow(births), smoked = mean(births$smoke))
yaml::write_yaml(numbers, "numbers.yml")
```

Name both files at the top of the paper. Then `{{< var births >}}` gives 189 and `{{< var smoked style=percent digits=1 >}}` gives 39.2%.

```yaml
values:
  - results.csv
  - numbers.yml
```

**Rounding.** Don't round numbers in R. Save every digit and let the paper round. If R rounds 0.04 to 0.0, the zero is all the file holds, and nothing can warn you. If R rounds and then a shortcode does too, 2.45 can become 2.5 and then 3.

Shares often take a decimal where counts take none. Save them in separate files, so you can set the digits of all the shares at once:

```r
births <- MASS::birthwt
write.csv(data.frame(name = "smoked", percent = 100 * mean(births$smoke)), "shares.csv", row.names = FALSE)
write.csv(data.frame(name = "births", n = nrow(births)), "counts.csv", row.names = FALSE)
```

Add both to your list. `prefix=share` puts `share.` before each name in that file, so its names don't clash with another file's.

```yaml
  - shares.csv prefix=share digits=1
  - counts.csv prefix=count
```

`{{< var share.smoked >}}%` gives 39.2% and `{{< var count.births >}}` gives 189. In one file, `digits=1` would show the count as 189.0. It can't skip whole numbers, because `write.csv()` writes a share of exactly 57 as `57`, just like a count. [More about digits](../values.md#digits-for-one-file)

**Odds ratios.** `exponentiate = TRUE` converts the estimate and both limits of a logistic model.

```r
odds_fit <- glm(low ~ smoke + age, data = MASS::birthwt, family = binomial)
odds <- broom::tidy(odds_fit, conf.int = TRUE, exponentiate = TRUE)
write.csv(odds, "odds.csv", row.names = FALSE)
```

This file has a `smoke` row too, so list it as `odds.csv prefix=odds`. Then `{{< var odds.smoke format=est-ci digits=1 >}}` gives 2.0 (1.1 to 3.8). Do the same for any second model.

**A gtsummary table.** Save the phrase it writes for you. With `table.yml` in your list of files, `{{< var smoking >}}` gives -278 (95% CI -489, -67; p=0.010).

```r
tab <- gtsummary::tbl_regression(fit)
smoking <- gtsummary::inline_text(tab, variable = smoke)
yaml::write_yaml(list(smoking = smoking), "table.yml")
```

**Any other data frame**, such as survey-weighted estimates. Put a unique name for each row in the first column and use `write.csv()` as above.

## When your results change

Rerun the script. The preview updates by itself. Export again for a new Word file. One you've already sent keeps its old numbers, and when it comes back, import lists the ones that have changed since.

To be warned when you've changed the script but not rerun it, name the script too: `values: results.csv from=analysis.R`.

## When a coauthor edits the Word file

1. When you send a draft, keep a copy of the Word file as `sent.docx`.
2. Save the file that comes back as `returned.docx`. In VS Code's Explorer, right-click each one and choose **Export to Markdown**. If it asks to replace your `.bib` file, cancel and [use a separate folder](review.md#shared-bibliographies).
3. Select `sent.md` and `returned.md` in the Explorer, right-click and choose **Compare Selected**. Copy the changes you accept into `paper.md`. Import doesn't touch that file, so what you've written since is safe.

Numbers your coauthor left alone come back as shortcodes. If they typed over one, you see both:

```markdown
{~~{{< var smoke.estimate digits=0 >}}~>-300~~}
```

Check it against R. If the old number is right, there's nothing to change. If theirs is, fix the script and rerun it.

## If you see braces instead of a number

Hover over the shortcode in `paper.md` to read why. Usually the file isn't in the folder `values:` points to, or a name is spelled differently in it. Run `getwd()` in R to see where it saved the file. If hovering shows nothing, update the extension.

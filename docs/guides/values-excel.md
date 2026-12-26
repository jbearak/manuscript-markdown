# Put numbers from an Excel table in your paper

If you've already formatted your tables in Excel, your sentences can read numbers from their cells. They look the way Excel shows them, so you don't round or add percent signs again. It doesn't matter which program made the table.

Before you start, [install VS Code and the extension](../intro.md#installing-vs-code). To follow along, [download `tables.xlsx`](../examples/excel/tables.xlsx?raw=1) into a new folder.

## 1. Find the cell

|   | A | B | C |
| --- | --- | ---: | ---: |
| **1** | **Table 1. Birth outcomes by smoking during pregnancy** | | |
| **2** | **Outcome** | **Did not smoke** | **Smoked** |
| **3** | Births | 115 | 74 |
| **4** | Low birth weight | 25.2% | 40.5% |
| **5** | Mean birth weight, g | 3,056 | 2,772 |
| **6** | Adjusted difference, g (95% CI) | Reference | -278 (-489 to -67) |

Low birth weight among babies whose mothers smoked is 40.5%, in cell C4.

## 2. Name it in a sentence

Save this as `paper.md` in the same folder as the workbook.

```markdown
---
values: tables.xlsx
---

Low birth weight was more common among babies whose mothers smoked during
pregnancy ({{< cell C4 >}}) than among those whose mothers didn't
({{< cell B4 >}}).
```

Each `{{< ... >}}` is a *shortcode*, and the cell's number takes its place.

If you might insert or sort rows later, name the cell by its row and column labels instead: `{{< var Low_birth_weight.Smoked >}}`. It finds the same cell even after its row or column moves. Type `{{< var` and a space to pick from a list.

## 3. Look, then export

Open `paper.md` in VS Code and press `Ctrl+K V` (`Cmd+K V` on Mac). The preview reads:

> Low birth weight was more common among babies whose mothers smoked during pregnancy (40.5%) than among those whose mothers didn't (25.2%).

Check the numbers against the table. To export, click the document icon in the editor toolbar and choose **Export to Word**. From a terminal, use [`manuscript-markdown paper.md`](../cli.md).

That's all of it. For your own paper, change the filename and the cells.

## Estimates with confidence intervals

**In one cell.** C6 holds both. Take all of it or either part.

| In your paper | You get |
| --- | --- |
| `{{< cell C6 >}}` | -278 (-489 to -67) |
| `{{< cell C6 format=est >}}` | -278 |
| `{{< cell C6 format=ci >}}` | -489 to -67 |

To put the units in between, write `{{< cell C6 format=est >}} g (95% CI {{< cell C6 format=ci >}})`.

**In two cells.** The second sheet, `Table 2`, has the estimate in B3 and its interval beside it in C3. Put the sheet's name and a dot before the cell, with `_` for each space, and say where the interval is.

| In your paper | You get |
| --- | --- |
| `{{< cell Table_2.B3 format=est-ci ci=C3 >}}` | -278 (-489 to -67) |

If the lower and upper limits have a cell each, use `lo=C3 hi=D3` in place of `ci=C3`.

## Other cells

- **With fewer decimals than the table.** `{{< cell C4 digits=0 >}}` gives 41%.
- **In another workbook.** [List both and give each a prefix.](../values.md#listing-files)

To put the whole table in the paper as well, add this on a line of its own. It [keeps the numbers and merged cells](../embedded-tables.md#xlsx), but not colours or borders.

```markdown
<!-- embed: tables.xlsx headers=2 -->
```

## When your table changes

Save the workbook. The preview updates by itself. Export again for a new Word file. One you've already sent keeps its old numbers, and when it comes back, import lists the ones that have changed since.

Check for two things:

- **Moved rows.** If you insert a row above row 4, C4 is a different number, with no warning. Use labels, or check your sentences.
- **Out-of-date formulas.** The paper shows the answers saved in the file. If a script wrote the formulas, they may be 0, or missing, which leaves braces. Let Excel recalculate and save before you export.

## When a coauthor edits the Word file

1. When you send a draft, keep a copy of the Word file as `sent.docx`.
2. Save the file that comes back as `returned.docx`. In VS Code's Explorer, right-click each one and choose **Export to Markdown**. If it asks to replace your `.bib` file, cancel and [use a separate folder](review.md#shared-bibliographies).
3. Select `sent.md` and `returned.md` in the Explorer, right-click and choose **Compare Selected**. Copy the changes you accept into `paper.md`. Import doesn't touch that file, so what you've written since is safe.

Numbers your coauthor left alone come back as shortcodes. If they typed over one, you see both:

```markdown
{~~{{< cell C4 >}}~>42.0%~~}
```

Check it against the table. If the old number is right, there's nothing to change. If theirs is, fix the workbook.

If you embedded a whole table, compare it with the one you sent, because edits inside it don't come back.

## If you see braces instead of a number

Hover over the shortcode in `paper.md` to read why. Usually the workbook isn't in the folder `values:` points to, or the cell is empty. Save an older `.xls` file as `.xlsx` first. If hovering shows nothing, update the extension.

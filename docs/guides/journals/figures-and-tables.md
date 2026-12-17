# Figures and tables for a journal submission

[Journal guides and limits](README.md) · [Caption settings](../../specification.md#styles-for-numbered-captions) · [External data](../../embedded-tables.md)

Check your journal’s limits before you lay out the results. A limit of four tables and figures combined allows, for example, three tables and one figure.

Use a labeled image and a Markdown table when you want Word to number them and update references as you move them. If your analysis produces a spreadsheet, first decide whether you need [a live data source or an automatic table number](#bring-in-results-from-another-file).

## Try a figure and a table

Download [comparison.svg](comparison.svg) using **Download raw file** on GitHub. Save it beside a new `paper.md` and paste this entire example into the Markdown file. The chart and counts are fictional.

```markdown
---
font-size: 12
line-spacing: double
table-font-size: 10
table-borders: horizontal
fig-cap-location: bottom
tbl-cap-location: top
styles:
  figure-caption:
    font-size: 10
    line-spacing: single
    paragraph-indent: none
    spacing-before: 3
  table-caption:
    font-size: 12
    font-style: bold
    line-spacing: double
    paragraph-indent: none
    spacing-after: 3
---

The wait was six days longer at clinic B (@fig-wait), even though
the two clinics saw similar numbers of patients (@tbl-clinics).

![**Median wait for an appointment.** Bars show days by clinic.](comparison.svg){#fig-wait width=4in fig-alt="Median waits were 12 days at clinic A and 18 at clinic B."}

| Clinic | Patients | Appointments |
| --- | ---: | ---: |
| A | 150 | 210 |
| B | 154 | 198 |

: Clinic activity in May {#tbl-clinics}

Note: A patient can have more than one appointment.
```

Preview the file and click **Figure 1** and **Table 1** in the opening sentence. Each link should take you to its own display. Export to Word and check for a small, single-spaced legend below the chart and a larger bold title above the editable table. The note below the table is a separate paragraph.

## Replace the figure

- Replace `comparison.svg` with your own image path, relative to the manuscript. Keep the figure alone in its paragraph. Use a width such as `4in` or `10cm` and check the labels at that size.
- Write the visible caption inside `![…]`. Use `**` around just the introductory title. Put a description of the result in `fig-alt` for readers who cannot see the image. Replace the sample values in **both** places.
- Keep `#fig-wait` and `@fig-wait` paired. The first labels the figure and the second refers to it. Give each display a unique label across the manuscript. Leave the number out of your caption.

## Replace the table

Keep the header, separator and data rows together. A colon at the right end of a separator cell (`---:`) aligns that column to the right. Leave a blank line, then put the caption and `{#tbl-clinics}` together on one line **after** the table, even when the title will appear above it. Refer to it as `@tbl-clinics`.

For a wide table, try [column width ratios](../../embedded-tables.md#column-widths) or [a landscape page](../../embedded-tables.md#landscape-pages-for-wide-tables). Preserve enough precision for the comparison. For example, `<!-- table-digits: 2 -->` immediately before a table rounds its numeric values for display. Check small estimates, identifiers and percentages before applying a rule to the whole table.

## Number an appendix

Add `number=A#` inside the label on each appendix display, as in `{#fig-wait-detail number=A#}` and `: Monthly counts {#tbl-monthly number=A#}`. Each kind starts at A1. Keep using `@fig-wait-detail` and `@tbl-monthly` in the text.

If a supplement shows Figure A2 before Figure A1, use `number=A2` and `number=A1`. A continued table can repeat a number with a new ID so references lead to the right part. See [Caption numbering](../../specification.md#caption-numbering) for a complete example with a separate diagram series.

## Bring in results from another file

| Your priority | How to prepare the table |
| --- | --- |
| Keep automatic numbering and work in separate files | Save the pipe table **and its caption** in `results.md`. Include the whole file with `<!-- include: results.md -->` in the parent. Keep the styles in the parent. |
| Refresh the data on each export | Embed a CSV, TSV, Excel or Stata file. Use a separate title paragraph if needed. |

For the second option, save this as `clinics.csv` beside the manuscript.

```csv
Clinic,Patients,Appointments
A,150,210
B,154,198
```

In a new draft, put the title, directive and note in separate paragraphs. If you replace the numbered example above, also replace `@tbl-clinics` in the prose with a description such as “the clinic activity table”.

```markdown
**Clinic activity in May**

<!-- embed: clinics.csv -->

Note: A patient can have more than one appointment.
```

For [Excel](../../embedded-tables.md#xlsx), substitute `<!-- embed: clinics.xlsx sheet="May" range=A1:C3 -->`. For [Stata](../../embedded-tables.md#stata-dataset-dta), use `<!-- embed: clinics.dta -->` with a dataset prepared for display. Update the external file when a reviewer corrects a value.

**An embedded data table doesn’t take an automatic caption.** Appending `: Title {#tbl-clinics}` to the directive leaves the caption text unnumbered and produces a warning on Word export. The same applies to a Markdown embed with `tables-only=true`. To keep styling on a manual title or source note, use [a named paragraph style](../../embedded-tables.md#custom-styles-for-table-titles-and-notes).

## Adjust the captions independently

The names `figure-caption` and `table-caption` under `styles:` apply automatically to numbered captions. Change one definition to restyle all captions of that kind, including the generated label and number. The example uses different sizes to make the difference easy to see. Follow your journal’s instructions when choosing the final values.

- To reuse an existing style called `legend`, add `fig-cap-style: legend` at the top level. Use `tbl-cap-style` for the table equivalent. Leave the display outside manual style fences.
- To change “Figure 1:” to “Fig. 1.”, use the [Science starter](science.md). The delimiter after the number applies to both tables and figures.
- Put a [citation](../../specification.md#citations) inside the figure brackets or before the table label, as in `: Clinic activity in May [@rivera2025] {#tbl-clinics}`. Keep footnotes and cross-references in the surrounding prose. Use a separate paragraph for a long source note.

## Check the delivery files

1. Check page breaks at the final margins. Export keeps an above-table title with the table and an image with its caption below. If they still split, reduce the image size or move the break before the display in the delivery copy. Check long tables across pages.
2. If you reorder displays in Word, update the fields before reviewing the final numbers. Import a copy and check that the labels and references return. Preserve the original artwork and external datasets.
3. Follow the journal’s rules for separate artwork, legend pages, resolution and file formats. The sample SVG is for practice. Resizing an embedded image doesn’t improve the resolution of its source. Inspect the portal’s compiled proof, including any files uploaded separately.

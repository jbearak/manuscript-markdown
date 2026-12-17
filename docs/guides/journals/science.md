# Science

[All journals and sample bibliography](README.md) · [Science article types and limits](https://www.science.org/content/page/science-information-authors) · [Science initial manuscript instructions](https://www.science.org/content/page/instructions-preparing-initial-manuscript)

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Research Article | Up to 3,000 words of main text | Up to 125 words | 3–5 combined |
| Research Article, extended online format | Up to 6,000 words of main text | Up to 125 words | Up to 6 combined, including videos |

Science allows the extended format for only a few articles. Explain in the cover letter why you need the extra space. For either format, put Materials and Methods in the supplementary material.

## Build the main file

Prepare one main DOCX containing the figures and tables. Keep supplementary material separate for upload. Use US Letter pages. Keep the title within 96 characters including spaces. Write a single abstract paragraph without citations or abbreviations. The starter uses the bundled `science` style. Type the author list in the body so that it appears on the first page.

Science recommends Times New Roman and specifies single spacing throughout, including captions, tables and references. The first three heading levels use bold, bold italic and italic. Start main sections with `#`. The 12 pt sizes and horizontal row separators are draft choices. The opening title is a bold paragraph, so it uses the body size. [Adjust text and display styles](README.md#format-the-text-tables-and-figures).

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
csl: science
font: Times New Roman
font-size: 12
line-spacing: single
header-font-size: 12
header-font-style: bold, bold-italic, italic
table-font: Times New Roman
table-font-size: 12
table-borders: horizontal
tbl-cap-location: top
fig-cap-location: bottom
styles:
  figure-caption:
    font-size: 12
    line-spacing: single
    paragraph-indent: none
  table-caption:
    font-size: 12
    line-spacing: single
    paragraph-indent: none
crossref:
  fig-title: Fig.
  title-delim: "."
---

**Title:** A common pattern across measurement sites

**Authors:** Replace with the author list in one paragraph.

**Affiliations:** Match each institution to its authors.

**Abstract:** Introduce the problem, explain the approach, report the finding and say why it matters.

**Main Text:**

Earlier comparisons used a single site [@rivera2025].

# Results

The sites had different mean readings (@fig-means) despite similar sampling conditions (@tbl-samples).

# Discussion

Explain its reach and limits.

# References and Notes

<!-- references -->

# Acknowledgments

Supply funding, contributions, competing interests and data availability.

# List of Supplementary Materials

List the actual files, methods and display ranges.

![**Mean readings by site.** Bars show the mean of 30 independent measurements per site in millimeters.](comparison.svg){#fig-means width=4in fig-alt="Site A averages 12 mm and site B averages 18 mm."}

| Site | Duration (s) | Temperature (°C) |
| --- | ---: | ---: |
| A | 60 | 21 |
| B | 60 | 22 |

: Sampling conditions by site {#tbl-samples}
```

## Keep citation numbers continuous

Science uses one numbered list across the article and supplement. Independently exporting two Markdown files gives each its own numbering. For a shared sequence, [include the supplement](../research-paper.md#writing-a-paper-in-separate-files) at the end of a working copy, after the figures and tables. Export once. Check the order against the journal’s rules for text, boxes, legends, notes and supplementary citations.

Make separate delivery copies in Word from that combined export. Keep the complete reference list in the main paper and follow the journal’s instructions for the supplementary PDF. Recheck the numbers after splitting, especially if you refreshed Zotero fields. A source first cited in the supplement should follow the last new source in the main paper.

## Format displays separately

- **Tables.** Place them after the references in citation order. Start each caption with a short title. Put units in parentheses in column headings and keep them constant down the column. Use symbols for table notes, starting with an asterisk, dagger and double dagger.
- **Figure legends.** Keep each within 200 words, single-spaced, with a bold title on the first line. The YAML produces labels such as “Fig. 1.” before the caption text. The asterisks inside the image brackets bold just the introductory title. Check the first line in Word. Describe panels in order.
- **Artwork.** Use sans-serif lettering, preferably Helvetica. Aim for about 7 pt at final size, with a 5 pt minimum. Use bold 10 pt uppercase panel letters. Changing the manuscript font won’t resize text inside a graphic.

## Check the Word file

Use the journal’s template as a visual check. Confirm the opening labels, paragraph breaks and author–affiliation numbers. Check for italic citation numbers in parentheses. Place figures and tables with their legends in the requested order and check labels such as “Fig. 1” against the instructions.

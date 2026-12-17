# Proceedings of the National Academy of Sciences (PNAS)

[All journals and sample bibliography](README.md) · [PNAS submission instructions and templates](https://www.pnas.org/author-center/submitting-your-manuscript)

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Research Report, direct submission | 6 journal pages preferred, 12 maximum | Up to 250 words | About 4 medium-sized displays in 6 pages |

PNAS estimates that six journal pages can hold **4,000 words** and 50 references alongside those four tables or figures. The word and display counts are examples. Larger figures leave less room for text, and six pages in Word can typeset quite differently.

## Write for two audiences

In the abstract, explain what you measured and found. In a separate significance statement of up to **120 words**, explain what someone outside the field can now understand or do. Choose at least three keywords.

PNAS accepts flexible formatting at first submission. The font, sizes, weights, spacing and rules below are draft choices. Put a short title above each editable table and notes below it. Avoid splitting a table into lettered parts. [Adjust text and display styles](README.md#format-the-text-tables-and-figures).

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
title: A common measure for comparing sites
csl: pnas
font: Times New Roman
font-size: 12
line-spacing: 1.5
title-font-size: 12
title-font-style: bold
header-font-size: 12
header-font-style: bold, bold, italic
table-font: Times New Roman
table-font-size: 10
table-borders: horizontal
tbl-cap-location: top
fig-cap-location: bottom
styles:
  figure-caption:
    font-size: 10
    line-spacing: single
    paragraph-indent: none
    spacing-before: 3
  table-caption:
    font-size: 10
    font-style: bold
    line-spacing: single
    paragraph-indent: none
    spacing-after: 3
---

Authors and affiliations go here.

**Classification:** Select the appropriate field.

**Keywords:** measurement, replication, uncertainty

# Abstract

Describe the question, approach and main result.

# Significance Statement

Explain what changes for scientists outside the field.

# Introduction

Identify the gap in previous comparisons [@rivera2025].

# Results

The sites differed in their mean readings (@fig-measure) and the variability of those readings (@tbl-precision).

| Site | Replicates | Standard deviation (mm) |
| --- | ---: | ---: |
| A | 30 | 1.8 |
| B | 30 | 2.4 |

: Measurement precision by site {#tbl-precision}

Values describe variation across replicates.

![**Mean readings at two sites.** Bars show means in millimeters from 30 independent observations per site.](comparison.svg){#fig-measure width=4in fig-alt="The mean reading is 12 mm at site A and 18 mm at site B."}

# Discussion

Explain what the test changes.

# Materials and Methods

Describe the steps needed to reproduce the analysis.

# Data, Materials, and Software Availability

Give access details and any restrictions.

# Acknowledgments

Name the funders and acknowledge contributions.

# References

<!-- references -->
```

## Prepare the submission

- Download the [PNAS CSL style](https://raw.githubusercontent.com/citation-style-language/styles-distribution/master/pnas.csl) if prompted. Check the numbered citations and page numbering from the title page.
- Check the classification, author details and competing interests. Prepare funding and data-sharing information, including code and documentation.
- For direct submission, prepare suggestions for at least three Editorial Board members, three NAS members and three qualified reviewers. Check conflicts before entering the names.
- Check the artwork at its final size. Keep letters, numerals and symbols between 6 and 12 pt after reduction. In each figure legend identify the panels, sample size and meaning of any error bars. If you have supporting information, use the journal’s SI Appendix template and verify every reference to it. For revision, keep a marked copy and a point-by-point response alongside the clean file.

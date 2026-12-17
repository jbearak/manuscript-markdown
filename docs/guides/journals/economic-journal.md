# The Economic Journal

[All journals and sample bibliography](README.md) · [Instructions to authors](https://academic.oup.com/EJ/pages/General_Instructions)

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Regular article | No word limit stated | Up to 100 words at acceptance | No separate limit stated |
| Short paper | Under 6,000 words | Up to 100 words at acceptance | Up to 5 exhibits combined |

The [Guide for Accepted Authors](https://ejdataeditor.github.io/Guide-for-Accepted-Authors.pdf#page=3) gives the abstract limit. The initial submission instructions give no separate abstract limit. If you choose the short format, identify the submission as a short, self-contained paper.

Assemble one PDF with the main text and all appendices for referees. Keep the cover letter and any prior reports outside it. Include the authors’ names and identify one corresponding author in the paper.

Submitting to [American Economic Review](aer.md) instead? Its review copy is anonymous and its in-paper appendices go before the references.

## Build a single referee copy

The starter uses bundled Chicago author–date for drafting. Check the journal’s reference examples before finalising the paper. Put the appendices after the reference marker so the list stays with the main text.

The typeface, heading weights, 12 pt body, 1.5 spacing and 10 pt tables below are draft choices. Keep column labels, uncertainty measures and table notes legible in the combined PDF, including the appendix. [Adjust text and display styles](README.md#format-the-text-tables-and-figures).

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
title: Transport costs and access to local services
csl: chicago-author-date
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

Author names and affiliations

**Corresponding author:** Name and contact details

# Abstract

State the question, design, main estimate and economic interpretation.

**Keywords:** transport costs, access

**JEL codes:** Replace with the relevant classifications.

# Introduction

Explain what previous work leaves unresolved [@rivera2025].

# Data and empirical strategy

Define the sample, identifying variation and assumptions.

# Results

Travel took longer in area B (@tbl-access), where median weekly spending was also £6 higher (@fig-fare).

| Area | Households | Mean minutes |
| --- | ---: | ---: |
| A | 320 | 22.4 |
| B | 410 | 29.1 |

: Travel time to local services {#tbl-access}

Source: Illustrative household survey.

![**Weekly transport costs.** Bars show median spending in pounds for two areas.](comparison.svg){#fig-fare width=4in fig-alt="Median weekly spending is £12 in area A and £18 in area B."}

# Conclusion

Explain the scope of the result.

# References

<!-- references -->

# Appendix A. Robustness checks

Proposed for online publication.

Compare the main specification with the alternatives.
```

## Check the PDF and supporting material

1. If you keep the appendix in `appendix.md`, move the appendix heading and text there. Replace them in the parent with `<!-- include: appendix.md -->` on its own line. [Export the parent](../research-paper.md#writing-a-paper-in-separate-files) to PDF. Check that the appendix appears once and that its citations resolve.
2. Label appendices for online or print publication and clearly mark referee-only material. If you used experimental data, check section 4.2 of the instructions. Include the design, original and translated participant instructions, eligibility and selection details, and the applicable ethics approval or exemption information in the combined file.
3. Prepare a replication folder for empirical, experimental or numerical work. Trace a table, a figure and a number in the prose back to the code. If you need an exemption from the data policy, request it at submission.
4. Have the relevant JEL classifications and disclosures ready for Editorial Express. If including decision letters or reports from a previous submission, first establish that they aren’t confidential.

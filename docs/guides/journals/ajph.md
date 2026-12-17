# American Journal of Public Health (AJPH)

[All journals and sample bibliography](README.md) · [AJPH article formats and limits](https://ajph.aphapublications.org/authorinstructions/formats) · [AJPH instructions for authors](https://ajph.aphapublications.org/authorinstructions) · [Published research example](https://pubmed.ncbi.nlm.nih.gov/43165845/)

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Research Article | Up to 3,500 words of main text | Up to 180 words, including headings | Up to 4 combined |

Count the structured abstract separately from the main text. The starter’s one table and one figure leave room for two more tables or figures in the paper.

## Draft the public health argument

Name the population, place and dates in the abstract. A reader should be able to tell what changed, by how much and who could act on the result. The outline follows a published AJPH example.

Use the bundled AMA style, the [parent of the AJPH citation style](https://github.com/citation-style-language/styles-distribution/blob/master/dependent/american-journal-of-public-health.csl). Check for a superscript number at the first citation.

The typography and table settings below are drafting choices. Check AJPH’s current instructions for your category before keeping the 12 pt body, double spacing or smaller tables. Inspect any required separate title and figure files as well as the main document. [Adjust text and display styles](README.md#format-the-text-tables-and-figures).

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
title: Access to community services in three cities
csl: american-medical-association
font: Times New Roman
font-size: 12
line-spacing: double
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
    font-size: 12
    line-spacing: double
    paragraph-indent: none
    spacing-before: 3
  table-caption:
    font-size: 12
    font-style: bold
    line-spacing: double
    paragraph-indent: none
    spacing-after: 3
---

# Abstract

**Objectives.** Name the population and question.

**Methods.** Give the design, place, dates and data source.

**Results.** Report the main estimate and its uncertainty.

**Conclusions.** Interpret that estimate within the design’s limits.

**Public Health Implications.** Identify who could act and how.

Explain the public health problem and the gap in prior work.[@rivera2025]

# Methods

Describe sampling, measures, analysis and oversight.

# Results

Service coverage ranged from 70% to 80% across cities (@tbl-coverage). In Central, waits differed by district (@fig-wait).

# Discussion

Address limitations and alternative explanations.

## Public Health Implications

Connect the finding to a specific decision.

# References

<!-- references -->

| City | Eligible residents | Residents served |
| --- | ---: | ---: |
| East | 250 | 175 |
| West | 300 | 210 |
| Central | 200 | 160 |

: Service coverage by city {#tbl-coverage}

Note: Each resident counts once during the study period.

![**Waiting times.** Bars show median days to an appointment in two districts.](comparison.svg){#fig-wait width=4in fig-alt="District A has a median wait of 12 days and district B has 18 days."}
```

## Check the handoff

- Keep the abstract’s last two statements distinct. “Coverage varied by district” interprets the result. “City planners could compare appointment hours across districts” identifies a next step.
- In Word, check the boundary between the abstract and opening paragraph. Check citation order after moving any display. Confirm that repeated citations retain their numbers.
- Prepare the title page, contributor roles, disclosures, funding and human-participant protection details applicable to your study. Use the journal’s current instructions to decide which belong in the review file, separate files or portal fields.

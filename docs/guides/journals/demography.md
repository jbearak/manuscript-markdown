# Demography

[All journals and sample bibliography](README.md) · [Preparing manuscripts](https://www.populationassociation.org/demography/for-authors/preparing-manuscripts) · [Review process](https://www.populationassociation.org/demography/for-authors/review-process)

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Research Article | Up to 8,000 words of main text | Up to 200 words | Up to 8 combined |
| Research Note | Up to 4,000 words of main text | Up to 200 words | Up to 4 combined |

Exclude the abstract, keywords, footnotes and acknowledgments from the main text count. The journal recommends at most 75 references for an article and 15 for a note.

## Start with the result

Write three to five highlights as complete sentences, each at most 85 characters including spaces. Use the abstract to explain the result and its importance. Save detailed methods for the paper unless the method or source is the contribution. The starter uses bundled APA as a starting point for the journal’s own author–date style.

The journal specifies 12 pt text, double spacing and three heading levels. The YAML sets those headings to 14 pt bold, 12 pt bold and 12 pt italic. Setting the table size explicitly keeps it at 12 pt. Times New Roman and the bold document title are draft choices. [Adjust text and display styles](README.md#format-the-text-tables-and-figures).

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
title: Population change across regions
csl: apa
font: Times New Roman
font-size: 12
line-spacing: double
title-font-size: 12
title-font-style: bold
header-font-size: 14, 12, 12
header-font-style: bold, bold, italic
table-font: Times New Roman
table-font-size: 12
table-borders: none
tbl-cap-location: top
fig-cap-location: bottom
styles:
  figure-caption:
    font-size: 12
    line-spacing: double
    paragraph-indent: none
  table-caption:
    font-size: 12
    line-spacing: double
    paragraph-indent: none
bibliography-hanging-indent: true
---

# Highlights

- State the main finding.
- Say which populations differ.
- Explain what the comparison adds.

# Abstract

Summarize the contribution without citations.

**Keywords:** population change, migration, regions

# Introduction

Explain what earlier estimates missed [@rivera2025].

# Data and Methods

Define the population at risk and the observation period.

# Results

The population at risk differs by region (@tbl-regions). Migration rates are higher in the South (@fig-migration).

Set @tbl-regions about here.

Set @fig-migration about here.

# Discussion

Explain which demographic process could account for the difference.

# References

<!-- references -->

| Region | Residents | Migrants |
| --- | ---: | ---: |
| North | 2000 | 24 |
| South | 3000 | 54 |

: Residents and migrants by region {#tbl-regions}

Note: Rates use the population at the start of the year.

![Migration rates. A denotes the North and B the South. Rates are per 1,000 residents.](comparison.svg){#fig-migration width=4in fig-alt="The migration rate is 12 per 1,000 in the North and 18 in the South."}
```

## Finish the tables and figures

- **Tables.** Put each on its own page at the end. Add a placement callout near the first discussion. In Word, select the table and add top and bottom borders, then add a bottom border to the header row. A spanning heading gets a rule only across its columns. Keep the body free of separators. Use title case for column heads and put explanatory notes below the bottom rule.
- **Figures.** Put the title and notes below the image. In the artwork use a consistent sans-serif face, at least 6 pt after reduction. Make panel and axis labels bold, keep tick values upright and black, and use strokes from 0.5 to 2 pt.
- **Word styles.** The two caption styles set 12 pt text and double spacing automatically. Set **Bibliography** to double spacing with zero space before and after each entry. Keep its hanging indent. Check the final file after any Zotero refresh.

## Prepare the files

- Replace the illustrative table values. Preview the paper and check that “Table 1” points past the references. Use unnumbered, title-case headings and up to five keywords.
- Prepare an [anonymous manuscript](README.md#make-an-anonymous-copy) for double-blind review. Verify double spacing throughout, 12-point text, one-inch margins, left alignment and consecutive page numbers starting on the title page. Check table and reference formatting separately.
- Export appendix material as a **separate PDF**. For a Research Article, the [online appendix](https://www.populationassociation.org/demography/for-authors/editorial-policy) can contain up to 2,500 additional words and 15 additional tables and figures combined.
- Have your highlights, author attestation and a separate statement for the editors ready for ScholarOne. In the statement, explain why the result matters to population research.

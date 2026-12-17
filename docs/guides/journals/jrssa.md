# Journal of the Royal Statistical Society Series A: Statistics in Society

[All journals and sample bibliography](README.md) · [Series A general instructions](https://academic.oup.com/jrsssa/pages/general-instructions)

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Ordinary research paper | Aim for 24 journal pages or fewer | Up to 200 words | No separate limit stated |

Allow space for tables and figures within those pages. Series A gives no main text word limit. Outside the discussion-paper route, papers longer than 24 typeset pages are unlikely to be accepted. A page in Word can hold a different amount of text.

## Write a reproducible comparison

Start with the societal question and explain which statistical decision changes the answer. Include a running head of up to 50 characters, a citation-free abstract without abbreviations, and five or six keywords in alphabetical order. The table below is illustrative.

The starter uses 12 pt Times New Roman and 10 pt tables for drafting. Series A calls for no vertical rules or horizontal lines between data rows, so the starter turns borders off. Use brief column headings and align numbers at the right or on their decimal points. [Adjust text and display styles](README.md#format-the-text-tables-and-figures).

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
title: Estimating local service access from incomplete surveys
csl: journal-of-the-royal-statistical-society
locale: en-GB
font: Times New Roman
font-size: 12
line-spacing: 1.5
title-font-size: 12
title-font-style: bold
header-font-size: 12
header-font-style: bold, bold, italic
table-font: Times New Roman
table-font-size: 10
table-borders: none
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

Corresponding author, postal address and email

**Running head:** Estimating local access

# Abstract

Describe the social question, method and practical consequence.

**Keywords:** access, estimation, missing data, sampling, surveys

# Introduction

Explain which decision depends on the estimate [@rivera2025].

# Data and methods

Define the target quantity and assumptions.

# Results

The weighted estimate is lower in @tbl-sensitivity. Missing responses were more common in district B (@fig-missing).

| Analysis | Estimate | Standard error |
| --- | ---: | ---: |
| Complete cases | 0.61 | 0.04 |
| Weighted | 0.57 | 0.05 |

: Sensitivity to missing responses {#tbl-sensitivity}

![**Missing responses by district.** Bars show percentages of survey responses.](comparison.svg){#fig-missing width=4in fig-alt="Missing responses account for 12 percent in district A and 18 percent in district B."}

Alt text: Missing responses account for 12 percent in district A and 18 percent in district B.

# Discussion

Explain when the difference would alter a decision.

# Data availability statement

Identify the data and code, versions, access route and restrictions.

# Acknowledgements

Credit contributors and funders.

# References

<!-- references -->
```

## Prepare the files

- The journal accepts readable references at submission. Try the [JRSS author–date style](https://raw.githubusercontent.com/citation-style-language/styles-distribution/master/journal-of-the-royal-statistical-society.csl). Use UK spelling and check the output against the journal’s current style.
- In Word, confirm Table 1 is editable and the cross-reference points to it. Cite tables and figures in order. For results that change, [include a Markdown table with its caption](figures-and-tables.md#bring-in-results-from-another-file) to retain the automatic number.
- Supply a separate file for each figure, with all its panels together. Keep the title and legend in the manuscript, followed by a description starting with **Alt text:**. Check the journal’s file types and resolution rules. It excludes Word and JPEG as figure files.
- Prepare the data availability statement before acknowledgements. Cite persistent identifiers for data and code in the text and reference list. Deposit the specialist code needed to reproduce results in a public repository or upload it as supplementary material. Explain access restrictions.
- Recreate one row from the supplied code and data. Verify the estimate, uncertainty and rounding in the exported table before submitting through ScholarOne.

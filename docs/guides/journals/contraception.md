# Contraception

[All journals and sample bibliography](README.md) · [Guide for authors](https://www.sciencedirect.com/journal/contraception/publish/guide-for-authors) · [Published original research example](https://www.contraceptionjournal.org/article/S0010-7824%2825%2900433-0/pdf)

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Original Research Article, quantitative | Up to 2,500 words of main text | Up to 250 words, structured | Up to 7 combined |
| Original Research Article, qualitative | Up to 3,500 words of main text | Up to 250 words, structured | Up to 7 combined |

Exclude the title, title page, abstract, acknowledgments, references, tables and figures from the text count. Both study types allow up to 35 references. Instructions for clinical guidance or for *Contraception: X* may differ.

## Distinguish the conclusion from the implication

End the abstract with **Conclusions**. Follow it with a separate **Implications** statement of at most **50 words**. The conclusion answers the study question. The implication explains what that answer changes for a reader. For example, if two measures give different estimates, the implication might be to report both measures when comparing programs.

The font, sizes, weights, double spacing and table rules below are draft choices. Check the journal’s current preparation instructions before submission. Keep units in the column headings and explain abbreviations beneath each table. [Adjust text and display styles](README.md#format-the-text-tables-and-figures).

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
title: Comparing two measures of contraceptive access
csl: elsevier-vancouver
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

# Abstract

**Objective:** State the comparison.

**Study design:** Identify the setting, dates, sample and outcome.

**Results:** Give the denominators, estimates and uncertainty.

**Conclusions:** Answer the question within the limits of the design.

**Implications:** Say what the result means for practice, policy or measurement.

**Keywords:** access, measurement, survey

# Introduction

Explain the problem with the existing measure [@rivera2025].

# Materials and methods

Define the eligible population and how missing responses were handled.

# Results

Follow-up was more complete in area A (@tbl-followup), where the median distance to services was shorter (@fig-distance).

| Area | Enrolled | Reached |
| --- | ---: | ---: |
| A | 125 | 112 |
| B | 140 | 120 |

: Follow-up by area {#tbl-followup}

Note: Reached denotes a completed follow-up interview.

![**Distance to services.** Bars show median travel distance in kilometers for two areas.](comparison.svg){#fig-distance width=4in fig-alt="Median travel distance is 12 km in area A and 18 km in area B."}

# Discussion

Interpret the difference and address potential bias.

# References

<!-- references -->
```

## Check the files

- Use [Elsevier Vancouver](https://raw.githubusercontent.com/citation-style-language/styles-distribution/master/elsevier-vancouver.csl), the [parent CSL style for Contraception](https://github.com/citation-style-language/styles-distribution/blob/master/dependent/contraception.csl). Check for bracketed numbers in citation order. Follow the [download instructions](README.md#citation-styles) if needed.
- Check the abstract against the tables. If the denominator changes between recruitment and follow-up, name the population at each step.
- Have the author information, funding, interests, ethics and registration details relevant to your design ready. Check the submission form for highlights and reporting checklists. Keep editable tables and original figure files available alongside the Word copy.

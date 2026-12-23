# Perspectives on Sexual and Reproductive Health

[All journals and sample bibliography](README.md) · [Wiley author guidelines](https://onlinelibrary.wiley.com/page/journal/19312393/homepage/forauthors.html) · [Submit to Perspectives](https://authors.wiley.com/journal/PSRH)

[Perspectives](https://onlinelibrary.wiley.com/journal/19312393) accepts only submissions directly related to abortion, including policy, law and program evaluation.

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Article | Over 6,000 words discouraged | Up to 250 words, structured | Up to 8 combined, including boxes |
| Research in Brief | Up to 2,000 words | No separate limit stated | Up to 8 combined, including boxes |

For an Article, report the word count including the abstract. Exclude references and footnotes for both article types. Research in Brief follows the same general structure as an Article.

## Make the setting explicit

Name the geography in the title, abstract and introduction. For a descriptive study, say what varied across groups without implying a causal effect. Check the journal’s latest issue for the abstract labels.

The journal specifies double spacing. The typeface, sizes, heading weights and table rules below are draft choices. The example keeps tables at 12 pt. The starter double-spaces both caption styles. Check bibliography spacing separately in Word. [Adjust text and display styles](README.md#format-the-text-tables-and-figures).

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
title: Access to abortion services in rural and urban Oregon
csl: perspectives-on-sexual-and-reproductive-health
font: Times New Roman
font-size: 12
line-spacing: double
title-font-size: 12
title-font-style: bold
header-font-size: 12
header-font-style: bold, bold, italic
table-font: Times New Roman
table-font-size: 12
table-borders: horizontal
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
---

# Abstract

**Context:** Describe the question about abortion access in Oregon.

**Methods:** Identify the survey years, sample and measures.

**Results:** Quantify the differences.

**Conclusions:** Explain what the differences mean for services.

# Introduction

Describe abortion access in Oregon and the gap in earlier work.[@rivera2025]

# Methods

Explain the analysis in language a service provider can follow.

# Results

More respondents lived in urban areas (@tbl-access). Rural respondents reported longer journeys (@fig-travel).

# Discussion

Discuss applications, limits and the next research question.

# References

<!-- references -->

| Area | Respondents |
| --- | ---: |
| Rural | 120 |
| Urban | 180 |

: Survey respondents by area {#tbl-access}

![**Median travel time to abortion services in minutes.** A denotes urban respondents and B rural respondents.](comparison.svg){#fig-travel width=4in fig-alt="Median travel time is 12 minutes for urban respondents and 18 for rural respondents."}
```

## Package the submission

- The starter uses the CSL repository’s style for this journal. It numbers references alphabetically by author, so your first citation may not be 1. If the journal asks for order of first citation, set `csl: american-medical-association`, which also uses superscript numbers, and check the reference format. If a published article appears as “Epub” without its journal or pages, check the BibTeX `number` field. This style uses the issue number to decide how to format the entry. Only add a verified issue number. Keep explanatory notes separate from references and check the journal’s symbol convention.
- Replace the example counts. Put each table, figure or box on a separate page at the end. In Word, check double spacing, page and line numbers and the break before each display. Keep figure data available.
- Prepare a title page with author names, professional titles and affiliations. Include funding and potential conflicts in acknowledgments. Keep identifying materials out of the reviewer copy.
- Include at least three potential reviewers in the cover letter. Upload author biographies in the supplementary category specified by Wiley. Photos are optional. Check the reviewer proof for excluded author material.

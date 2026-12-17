# Studies in Family Planning (Studies)

[All journals and sample bibliography](README.md) · [Wiley author guidelines](https://onlinelibrary.wiley.com/page/journal/17284465/homepage/forauthors.html) · [Submit to Studies](https://authors.wiley.com/journal/SIFP)

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Original Research Article | Typically 5,000–9,000 words | No word limit stated | No separate limit stated |
| Report | Typically up to 5,000 words | No word limit stated | No separate limit stated |

Choose an Original Research Article for a full research question and analysis. A Report can focus on a single finding, program implication or methodological problem. Wiley’s free-format guidelines require an abstract and a legend for every table and figure. Data Articles have their own instructions.

## Write the anonymous draft first

The journal uses double-anonymized review. Put author details on a separate title page and keep them out of the manuscript sent to reviewers. This starter uses bundled Chicago author–date for drafting. Check the final references against the journal’s current guidance.

The 12 pt body, double spacing, heading weights and 10 pt tables are draft choices. Check readability at the size reviewers will see. [Adjust text and display styles](README.md#format-the-text-tables-and-figures).

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
title: Measuring continuity of care across survey rounds
csl: chicago-author-date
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

State the research question, main finding and contribution.

# Background

Explain why the choice of measure matters [@rivera2025].

# Methods

Define the population, survey rounds, outcome and comparison.
Describe the relevant approvals and consent procedures.

# Results

Participation was similar in the two rounds (@tbl-rounds), but the share reporting a gap in care rose by six percentage points (@fig-gaps).

| Round | Eligible | Interviewed |
| --- | ---: | ---: |
| A | 540 | 500 |
| B | 520 | 480 |

: Survey participation by round {#tbl-rounds}

Note: Eligibility was assessed at the start of each round.

![**Gaps in care.** A and B denote successive survey rounds. Bars show percentages of participants reporting a gap.](comparison.svg){#fig-gaps width=4in fig-alt="The share reporting a gap rose from 12 percent in round A to 18 percent in round B."}

# Conclusions

Answer the question in one paragraph.

# Discussion

Explain the limits of the comparison and its implications for programs.

# References

<!-- references -->
```

## Prepare the review copy

1. Read the first and last paragraphs together. The conclusion should answer the question you posed. For a Report, cut background that doesn’t help interpret the central finding.
2. Check applicable disclosures. The journal distinguishes AI assistance with writing (acknowledgments), research (methods) and visuals (figure captions). Follow Wiley’s instructions for the use you actually made.
3. Follow the [anonymous-copy checklist](README.md#make-an-anonymous-copy). Check repository links, acknowledgments, organization names in templates and author information in supplemental files. Retain the information needed to evaluate the research.
4. Upload a separate title page with the authors’ details and the required ethics and integrity statements. Cover data availability, funding, conflicts, ethics approval, consent and reproduction permissions as applicable. Check the portal’s required files and have coauthor affiliations, email addresses and your ORCID ready.
5. Open the reviewer-facing proof in Research Exchange. Confirm that the file describes the study without identifying the authors. Keep the full author version for later stages.

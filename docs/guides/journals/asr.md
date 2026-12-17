# American Sociological Review (ASR)

[All journals and sample bibliography](README.md) · [ASR submission guidelines](https://journals.sagepub.com/author-instructions/ASR)

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Article | Up to 15,000 words, including references and footnotes | 150–200 words | No separate limit stated |

Exclude tables and figures from the word count. Save the abstract separately and use it to describe the purpose, methods and main findings.

## Draft the anonymous manuscript

ASR specifies 12 pt Times New Roman, double spacing throughout and margins of at least one inch. Remove page numbers because the submission system adds them. The starter uses the bundled ASA style. Heading weights and horizontal table rules are drafting choices.

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
title: Neighborhood networks and access to services
csl: american-sociological-association
font: Times New Roman
font-size: 12
line-spacing: double
title-font-size: 12
title-font-style: bold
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

Explain what a comparison across neighborhoods can reveal about social ties [@rivera2025].

# Theory and Expectations

State the mechanism and a competing explanation.

# Data and Methods

Define the unit of analysis and how ties were measured.

# Results

The northern neighborhood has more ties per household (@tbl-ties) but fewer monthly contacts (@fig-ties).

Insert @tbl-ties here.

Insert @fig-ties here.

# Discussion

Explain which interpretation the evidence supports.

# REFERENCES

<!-- references -->

| Neighborhood | Households | Median ties |
| --- | ---: | ---: |
| North | 120 | 4 |
| South | 180 | 3 |

: Household networks by neighborhood {#tbl-ties}

Note: Replace the example counts and define a tie.

![**Median monthly contacts.** A and B represent the northern and southern neighborhoods.](comparison.svg){#fig-ties width=4in fig-alt="Median monthly contacts are 12 in the north and 18 in the south."}
```

## Finish in Word

- Check both placement markers in the text and the numbered table and figure after the references. Give rows and columns descriptive headings. Use a general note under the table and lowercase letters for notes tied to cells. Give each figure a caption. Keep displays in order of first mention.
- If using notes, prepare the separate **NOTES** section before **REFERENCES** and keep each note within 100 words. Ordinary Markdown footnotes export as Word notes. Check their placement in the submission copy.
- The [caption styles](README.md#choose-how-to-style-captions) use double-spaced 12 pt Times New Roman. Match the **Bibliography** style to them in Word. Check notes too. Letter and title any appendices after the displays.

## Upload separately

Prepare a cover letter, the anonymous abstract, a title page and the [anonymous manuscript](README.md#make-an-anonymous-copy). The manuscript can omit the separately uploaded abstract. On the title page include the title, authors and affiliations, corresponding author’s contact details, acknowledgments, funding, four or five keywords and the word count. Keep identifying language out of self-citations.

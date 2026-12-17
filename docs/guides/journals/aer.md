# American Economic Review (AER)

[All journals and sample bibliography](README.md) · [AER submission guidelines](https://www.aeaweb.org/journals/aer/submissions) · [AER style guide](https://www.aeaweb.org/journals/aer/style-guide)

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Article | Recommended maximum of 45 pages at 12 pt or 40 pages at 11 pt | Up to 100 words | No separate limit stated |

For an initial submission, prepare an **anonymous manuscript PDF** and a **separate title-page PDF**. If you are adapting a draft for [The Economic Journal](economic-journal.md), check the byline first. The Economic Journal wants the names in the paper. AER currently asks you to remove them.

## Choose a page budget

Include tables, figures, references and in-paper appendices in the page count. Both recommendations assume 1.5 spacing and one-inch margins. Check the actual page settings in the exported file. AER gives no word limit for the main text.

This starter takes the 12 pt option. The font family, heading weights and 10 pt table text are drafting choices. It follows the optional AER house style with an unheaded introduction, Roman-numbered sections and lettered subsections. Type the numbers in the headings yourself. Use bundled Chicago author–date for citations.

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
title: Transport costs and retail prices for apples and carrots
csl: chicago-author-date
font: Times New Roman
font-size: 12
line-spacing: 1.5
title-font-size: 12
title-font-style: bold
header-font-size: 12
header-font-style: bold, italic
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

**Abstract.** How much of a change in shipping costs reaches shoppers? We compare weekly prices for apples and carrots in two markets supplied by the same farms. A six-cent difference in shipping costs per kilogram coincides with a five-cent price gap for apples and a three-cent gap for carrots.

Comparing prices across markets requires a common unit of measurement [@rivera2025]. We convert every price to cents per kilogram.

# I. Data and Design

## A. Matching Produce Across Markets

We compare prices for the same farm, variety, grade and week. For each matched pair, we subtract the price in market A from the price in market B.

# II. Results

Shipping a kilogram to market B cost six cents more than shipping it to market A (@fig-freight). The retail price gap was larger for apples than for carrots (@tbl-prices).

![**Shipping costs by market.** Bars show mean freight charges in cents per kilogram.](comparison.svg){#fig-freight width=4in fig-alt="Shipping costs averaged 12 cents per kilogram to market A and 18 to market B."}

| Produce | Mean price gap | Standard error |
| --- | ---: | ---: |
| Apples | 5.00 | (1.10) |
| Carrots | 3.00 | (0.80) |

: Retail price differences between markets, in cents per kilogram {#tbl-prices}

Note: Positive values indicate higher prices in market B.

# III. Conclusion

Both price gaps were smaller than the shipping cost difference. Local demand and retail margins could also explain part of each gap.

# Appendix A. Converting package prices

For a 500-gram bag of carrots, we double the bag price to obtain the price per kilogram.

# References

<!-- references -->
```

## Check the files

1. Replace the sample values. The style guide uses horizontal rules, no shading and at most nine columns including row labels. Spell out column headings. Report standard errors in parentheses and omit significance stars. Put sources after other table or figure notes.
2. Start the in-paper appendix on a new page before the references. Keep essential methods, definitions and proofs in the paper. Put optional robustness checks in an anonymous supplemental appendix. Check the [exported layout](README.md#format-the-text-tables-and-figures) and aim for a manuscript PDF under 10 MB where practical.
3. Put the title and abstract at the top of page one. Follow the [anonymous-copy checklist](README.md#make-an-anonymous-copy). Cite your work in the third person. Check identifying study sites, ethics approvals and personal or institutional links. For field experiments, follow the registration instructions in the submission guidelines and keep the identifying registry entry out of the anonymous references.
4. Put names, affiliations, contact details and the acknowledgment footnote in the separate title-page PDF. Prepare a disclosure PDF for **each** author, including anyone with nothing to disclose.

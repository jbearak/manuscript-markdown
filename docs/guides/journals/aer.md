# American Economic Review (AER)

[All journals and sample bibliography](README.md) · [AER submission guidelines](https://www.aeaweb.org/journals/aer/submissions) · [AER style guide](https://www.aeaweb.org/journals/aer/style-guide)

For an initial submission, prepare an **anonymous manuscript PDF** and a **separate title-page PDF**. If you are adapting a draft for [The Economic Journal](economic-journal.md), check the byline first. The Economic Journal wants the names in the paper. AER currently asks you to remove them.

## Choose a page budget

AER recommends up to 45 pages with 12 pt text or 40 pages with 11 pt text. Both estimates assume 1.5 spacing and one-inch margins. Count figures, tables, references and in-paper appendices. Check the actual page settings in the exported file.

This starter takes the 12 pt option. The font family, heading weights and 10 pt table text are drafting choices. It follows the optional AER house style with an unheaded introduction, Roman-numbered sections and lettered subsections. Type the numbers in the headings yourself. Use bundled Chicago author–date for citations.

```markdown
---
title: Commuting costs and job search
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
---

**Abstract.** State the question, identification strategy and main estimate in at most 100 words.

Explain why the comparison changes the economic interpretation of earlier estimates [@rivera2025].

# I. Data and Design

## A. Identifying Variation

Define the treatment, comparison group and identifying assumption.

# II. Results

Report the units of the estimates in @tbl-search.

| Outcome | Estimate | Standard error |
| --- | ---: | ---: |
| Applications per week | 0.42 | (0.11) |
| Interviews per week | 0.08 | (0.03) |

: Changes in job search activity {#tbl-search}

# III. Conclusion

Describe the economic magnitude and the limits of the inference.

# Appendix A. Construction of the outcome

Give the definitions a reader needs to evaluate the estimates.

# References

<!-- references -->
```

## Check the files

1. Replace the sample values. The style guide uses horizontal rules, no shading and at most nine columns including row labels. Spell out column headings. Report standard errors in parentheses and omit significance stars. Put sources after other table or figure notes.
2. Start the in-paper appendix on a new page before the references. Keep essential methods, definitions and proofs in the paper. Put optional robustness checks in an anonymous supplemental appendix. Check the [exported layout](README.md#format-the-text-tables-and-figures) and aim for a manuscript PDF under 10 MB where practical.
3. Put the title and abstract at the top of page one. Follow the [anonymous-copy checklist](README.md#make-an-anonymous-copy). Cite your work in the third person. Check identifying study sites, ethics approvals and personal or institutional links. For field experiments, follow the registration instructions in the submission guidelines and keep the identifying registry entry out of the anonymous references.
4. Put names, affiliations, contact details and the acknowledgment footnote in the separate title-page PDF. Prepare a disclosure PDF for **each** author, including anyone with nothing to disclose.

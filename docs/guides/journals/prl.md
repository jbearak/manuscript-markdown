# Physical Review Letters

[All journals and sample bibliography](README.md) · [PRL author information](https://journals.aps.org/prl/authors) · [APS length guide](https://journals.aps.org/authors/length-guide) · [Abstract length](https://americanphysicalsociety.zendesk.com/hc/en-us/articles/43324125244443-Manuscript-Length-Limits)

| Article type | Manuscript length | Abstract | Tables and figures |
| --- | --- | --- | --- |
| Letter | Up to 3,750 words by the APS count | Aim for 600 characters or fewer | No separate limit stated |

The limit covers the core paper, roughly four journal pages. Count captions, footnotes and endnotes. Exclude the abstract, acknowledgments and references. Up to two additional pages of End Matter can hold specialist detail.

Use the APS length guide to convert displayed equations, tables and figures to words. A square, single-column figure, for example, uses 170 words of the allowance before you count its caption.

## Start with the central result

Build a short argument around one finding. This example uses a display equation so you can test how it exports. Replace the illustrative model and the writing prompts.

The single-spaced 12 pt draft with 10 pt tables is for editing. It won’t reproduce the journal’s two-column layout or determine the APS length count. Check labels in the artwork at the intended column width. [Adjust text and display styles](README.md#format-the-text-tables-and-figures).

Save [the sample chart](comparison.svg) beside `paper.md` as `comparison.svg`. [Replace the example displays](figures-and-tables.md) with your own before submission.

```markdown
---
title: Scaling of a relaxation time near a transition
csl: american-physics-society
font: Times New Roman
font-size: 12
line-spacing: single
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

# Abstract

Name the physical system, state the result and explain its general interest.

Previous measurements suggest a scaling law[@rivera2025].
We test how the relaxation time varies with system size.

$$
\tau(L) = A L^z
$$

Here $L$ is the system size and $z$ is the dynamic exponent.

The two sizes in @tbl-sizes have equal numbers of runs. Relaxation takes 50% longer in the larger system (@fig-relax).

| System | Length (nm) | Runs |
| --- | ---: | ---: |
| A | 20 | 100 |
| B | 30 | 100 |

: System sizes and sampling {#tbl-sizes}

![**Relaxation times.** A and B denote the 20 nm and 30 nm systems, respectively. Times are in milliseconds.](comparison.svg){#fig-relax width=4in fig-alt="Relaxation takes 12 ms for system A and 18 ms for system B."}

Explain what the observation implies beyond this system.

# Acknowledgments

Provide applicable funding and acknowledgments.

# References

<!-- references -->
```

## Check the physics and the pitch

- The starter uses the APS style, `american-physics-society`, linked by [PRL’s CSL record](https://github.com/citation-style-language/styles-distribution/blob/master/dependent/physical-review-letters.csl). Check for bracketed citation numbers. This style adds the space before the bracket, so leave none before the citation in Markdown. Put the space back if you change to another style.
- Check that the abstract ends after its first paragraph. In the example, “Previous measurements” begins the body of the Letter. Make that break clear in the exported file.
- Export to Word and click the [equation](../../latex-equations.md). Check the Greek letter, exponent and parentheses. Inspect equation numbering, line wrapping and the smallest axis labels in the PDF. Apply the APS length guide to the final displays.
- Prepare a separate 100-word justification for the editors. Explain the advance, why it belongs in a Letter and which scientists outside the immediate specialty will care.
- APS can review a PDF. Retain an editable source for production. If you use the APS Word template, verify the final layout in Word. Manuscript Markdown doesn’t produce REVTeX source.

# The Economic Journal

[All journals and sample bibliography](README.md) · [Instructions to authors](https://academic.oup.com/EJ/pages/General_Instructions)

For an **original article**, assemble one PDF with the main text and all appendices for referees. Keep the cover letter and any prior reports outside it. Include the authors’ names and identify one corresponding author in the paper.

## Build a single referee copy

The starter uses bundled Chicago author–date for drafting. Check the journal’s reference examples before finalising the paper. Put the appendices after the reference marker so the list stays with the main text.

```markdown
---
title: Transport costs and access to local services
csl: chicago-author-date
---

Author names and affiliations

**Corresponding author:** Name and contact details

# Abstract

State the question, design, main estimate and economic interpretation.

**Keywords:** transport costs, access

**JEL codes:** Replace with the relevant classifications.

# Introduction

Explain what previous work leaves unresolved [@rivera2025].

# Data and empirical strategy

Define the sample, identifying variation and assumptions.

# Results

Report the main estimate in economically meaningful units.

# Conclusion

Explain the scope of the result.

# References

<!-- references -->

# Appendix A. Robustness checks

Proposed for online publication.

Compare the main specification with the alternatives.
```

## Check the PDF and supporting material

1. If you keep the appendix in `appendix.md`, move the appendix heading and text there. Replace them in the parent with `<!-- include: appendix.md -->` on its own line. [Export the parent](../research-paper.md#writing-a-paper-in-separate-files) to PDF. Check that the appendix appears once and that its citations resolve.
2. Label appendices for online or print publication and clearly mark referee-only material. If you used experimental data, check section 4.2 of the instructions. Include the design, original and translated participant instructions, eligibility and selection details, and the applicable ethics approval or exemption information in the combined file.
3. Prepare a replication folder for empirical, experimental or numerical work. Trace a table, a figure and a number in the prose back to the code. If you need an exemption from the data policy, request it at submission.
4. Have the relevant JEL classifications and disclosures ready for Editorial Express. If including decision letters or reports from a previous submission, first establish that they aren’t confidential.

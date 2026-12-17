# Prepare a journal submission

Choose your **article type** before you format the paper. These guides cover initial research submissions. Each has a starter you can paste into a new manuscript, a citation style to try and checks for the files you’ll send. Follow the linked journal instructions if they differ from a starter.

| Journal | Start here if you need to… |
| --- | --- |
| [Demography](demography.md) | Write highlights, move displays behind the references and separate the appendix |
| [American Journal of Public Health (AJPH)](ajph.md) | Turn a research abstract into a public health argument |
| [Science](science.md) | Assemble one main Word file and keep supplementary citations in sequence |
| [Proceedings of the National Academy of Sciences (PNAS)](pnas.md) | Write a significance statement for scientists outside your field |
| [Studies in Family Planning (Studies)](studies.md) | Choose between an article and a report and prepare an anonymous copy |
| [Contraception](contraception.md) | Separate the main finding from its practical implications |
| [Perspectives on Sexual and Reproductive Health](perspectives.md) | Prepare a structured abstract, author materials and end displays |
| [Physical Review Letters (physics)](prl.md) | Budget for equations and defend the case for a Letter |
| [Journal of the Royal Statistical Society Series A (statistics)](jrssa.md) | Describe a statistical contribution and document reproducibility |
| [The Economic Journal (economics)](economic-journal.md) | Combine the paper and referee appendices in one PDF |

## Try a starter

1. Create an empty folder. Save the Markdown block from one guide as `paper.md` and the fictional entry below as `paper.bib` beside it. Each starter includes `[@rivera2025]` so you can check the style before writing.
2. Open `paper.md` and choose **Markdown: Open Preview to the Side** from the Command Palette. Check the citation and look for Rivera in the reference list. Follow [citation styles](#citation-styles) if the key stays visible.
3. Replace the prompts, title, keywords, sample citation and reference with your own material. For an existing draft, merge the settings into its **one** opening YAML block. Keep its [bibliography path](../bibliographies.md#start-with-a-zotero-collection).
4. Choose **Export → Export to Word** for an editable copy or **Export → Export to PDF** for a page proof. Read the output beside the journal’s instructions. Headings, counts, disclosures and submission fields need your attention.

```bibtex
@article{rivera2025,
  author = {Rivera, Alex},
  title = {Comparing measurements across sites},
  journal = {Journal of Example Studies},
  year = {2025},
  volume = {12},
  number = {2},
  pages = {41--49}
}
```

## Citation styles

Each `csl:` setting controls citations and the reference list. It won’t apply a journal’s page layout or validate your submission. Some journals share a style and some starters use an approximation for drafting. Check punctuation, author lists and journal abbreviations against a recent article.

| First citation in the example | Starter | Style source |
| --- | --- | --- |
| (Rivera, 2025) | Demography | Bundled APA |
| (Rivera 2025) | Studies, The Economic Journal | Bundled Chicago author–date |
| Superscript 1 | AJPH | Bundled AMA |
| (1) with an italic numeral | Science | Bundled Science |
| (1) | PNAS | Download |
| [1] | Contraception, Physical Review Letters | Download |
| Superscript 1 | Perspectives | Download |
| (Rivera, 2025) | JRSS Series A | Download |

- **Bundled** styles work offline. For a **download** style, type the identifier as shown. If the preview lacks the style, choose **Export → Export to Word**, accept the download prompt and reopen the preview. The **Set Citation Style** menu only lists bundled options.
- To work offline with a download style, save the linked CSL file as `journal.csl` beside the manuscript and set `csl: journal.csl`. Use the raw XML file. If the download fails, check the [style and bibliography](../../zotero-roundtrip.md#troubleshooting) before sending.
- Put `<!-- references -->` on a line by itself where the list belongs. Otherwise it goes at the end. Add your own heading if needed. The list contains cited works, so check references that appear only in tables, captions or supplements.

## Check the submission copy

- **Count the right text.** Use the journal’s exclusions. Select the abstract and body separately in the exported document. A status-bar count or the number of pages in a Word proof can differ from the journal’s calculation.
- **Resolve edits in a copy.** [Accept or reject changes and remove comments](../review.md#accept-reject-or-reply-in-markdown). **No Markup** only changes the preview. [PDF export](../../converter.md#export-to-pdf) still shows tracked edits.
- **Inspect the layout.** A [Word template](../../converter.md#template-support) can supply styles, margins, headers and footers. Export replaces the body, including any template prompts or forms. Add required bylines, line numbers, page breaks and declarations in the final copy if they’re missing. YAML `author:` sets a document property. It doesn’t print a byline.
- **Check every file.** Open the actual uploads and the portal’s combined proof. Check figure resolution, caption order, equations, table widths, references, supplements and all author details. Keep the submitted files and the source version together.

## Make an anonymous copy

Work in a fresh folder. Leave out `author:`, visible bylines, acknowledgments and identifying links where the journal requires it. Check self-citations according to the journal’s policy. Inspect headers, footers, file names, tracked changes, comments, document properties and supplements. A previously exported Word file can supply identifying headers and footers.

**A DOCX can carry the entire BibTeX file**, including uncited entries, attachment paths and Zotero identities, in custom properties. Hidden comments can also survive export. Use a separate submission bibliography with only the necessary entries and fields. Inspect the exported copy for hidden content and metadata, including field codes. Keep an untouched master for later edits. If the journal accepts PDF, inspect the PDF’s text, links and properties too.

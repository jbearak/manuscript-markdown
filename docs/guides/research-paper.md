# Writing Research Papers

Make a two-file paper, check a citation, then refer to a table by name. You can do the exercise without Zotero. If you already have a Word draft with live citations, [import it with its Zotero data](../zotero-roundtrip.md).

Already collecting sources in Zotero? [Export your collection and keep the bibliography up to date](bibliographies.md).

See [your journal’s submission guide](journals/README.md) for length limits, a manuscript starter, citation settings and a checklist of files to prepare.

## Document Structure

In an empty folder, save this as `paper.md`. The lines between the `---` markers set the title and citation style.

```markdown
---
title: Pollinator counts
csl: apa
---

# Methods

We followed the garden survey protocol [@chen2024, p. 6].

# Results

We recorded 42 visits across two gardens (see @tbl-visits).

| Garden | Visits |
| --- | ---: |
| North | 18 |
| South | 24 |

: Visits by garden {#tbl-visits}
```

Save this fictional source as `paper.bib` in the same folder. The key after the opening brace, `chen2024`, matches the one after `@` in the manuscript.

```bibtex
@book{chen2024,
  author = {Chen, Alex},
  title = {Garden survey protocol},
  publisher = {Field Station Press},
  year = {2024}
}
```

Preview `paper.md`. Look for “(Chen, 2024, p. 6)”, a link to Table 1 and a bibliography entry at the end. Hover over the citation for a link to its source. If the key is missing, [check the file pairing](../README.md#a-citation-is-missing-or-unformatted).

Run **Set Citation Style** from the Command Palette and choose IEEE. The citation becomes numeric without changing `[@chen2024, p. 6]`. Change back to APA for the rest of the example.

### Metadata Fields

- `title`: The title of your paper.
- `csl`: The citation style to use (e.g., `apa`, `ieee`, `nature`). You can use any style from the [CSL repository](https://github.com/citation-style-language/styles).
- `line-spacing`: Line spacing (`single`, `1.5`, `double`). Any non-`single` value other than the default 1.15 causes paragraphs to be automatically indented instead of separated by space — the standard academic manuscript format. Related keys: `paragraph-indent` (override the indent size in inches) and `bibliography-hanging-indent` (hanging indent for bibliography entries). See [Specification](../specification.md#line-spacing-and-paragraph-indent) for details.
- Text style customization: see [document settings](../specification.md#yaml-frontmatter) for fonts and spacing.

### Writing a paper in separate files

Replace the contents of `paper.md` with the parent below and keep `paper.bib` beside it. The parent sets the citation style and the order of the sections.

```markdown
---
title: Pollinator counts
bibliography: paper.bib
csl: apa
---

<!-- include: intro.md -->

<!-- include: parts/results.md -->
```

Write the headings and text in the section files. In `intro.md`, you can refer to a table that appears later in the paper.

```markdown
# Introduction

We followed the garden survey protocol [@chen2024, p. 6]. See @tbl-visits.
```

In `parts/results.md`, give that table a label.

```markdown
# Results

| Garden | Visits |
| --- | --- |
| North | 18 |
| South | 24 |

: Visits by garden {#tbl-visits}
```

Preview or export **the parent** to see the whole paper. The sections share one bibliography, footnote numbering, and figure and table numbering. Use unique note and caption labels across the paper. Only the parent’s YAML applies. A section can have its own YAML for use when you open it alone. If the paper takes [numbers from your analysis](../values.md), put `values: paper.md` in `intro.md` and `values: ../paper.md` in `parts/results.md`, and each section shows them as the paper does.

In VS Code, keep the parent open to get figure and table label suggestions and reference checks across sections. Lock the preview to the parent while you edit a section. Preview and export both pick up unsaved edits.

To count the whole paper, open `paper.md` and clear any selection. The status bar counts each included Markdown section where it appears, including nested sections and unsaved edits. It skips each file’s YAML. Hover over the count to see the words in each section. Click it to see the total with changes accepted and comments left out. When you select text, the count covers just that selection.

`<!-- embed: intro.md -->` and Quarto's `{{< include intro.md >}}` do the same thing as `<!-- include: intro.md -->`. To take just the tables from a Markdown file, use `<!-- embed: parts/results.md tables-only=true -->`.

### Bringing Word edits back

Export the parent to Word and send the resulting document to your coauthors. They can edit the sections in place.

To put their edits in your files, save the document that comes back over the one you sent, as `paper.docx` beside `paper.md`. In VS Code's Explorer, right-click it, choose **Export to Markdown**, then **Update Paper**. With the CLI, the document can have any name.

```sh
manuscript-markdown returned.docx --output paper.md --force
```

Each edit goes in the file it belongs to. Files your coauthor didn't change stay as they are, and in the others only the edited words change. Each section keeps its own YAML. Commit your files first, then look through what changed in the Source Control view.

You can go on writing while the document is away. If you committed the version you sent, their edits are added beside your newer ones. A section you both changed in the same paragraph is left as it is. So is one that changed since you exported it, if the version you sent isn't in the repository, and one where import can't put their edits without changing more. Their version of it goes in a file of its own, such as `intro.imported.md`, and a warning names it. Copy over what you want and delete that file.

Figures you've made anew since the export stay as they are. If you've moved or renamed one, import puts the old file back and says so, and you can delete it again. A figure your coauthor replaced is saved in a folder named after the paper, and the paper shows that one. Works they cited are added to the `.bib` file your paper cites from, which otherwise doesn't change.

If two coauthors each return a copy, commit after you import the first. Import the second the same way, and its edits go beside the first one’s.

A document exported by version 2.2 or earlier doesn't say which text it came from. Import then writes the paper anew. In a folder that already has `intro.md`, it puts the reviewed introduction in `intro.imported.md` and points the imported parent there. The section files it writes hold the body only, without the YAML.

If you move the paper to a new folder, keep linked files such as figures and spreadsheets at the same relative paths. Import recreates the section Markdown and preserves its links.

## Citations and Bibliography

Citations use standard [BibTeX](https://www.bibtex.org/) format, so you don't need to use Zotero at all. If you do use Zotero, the converter translates between BibTeX and Zotero field codes when importing and exporting Word documents.

### Inserting Citations

Try these forms with the example bibliography in APA style.

| Manuscript | Formatted citation |
| --- | --- |
| `[@chen2024]` | (Chen, 2024) |
| `[@chen2024, p. 6]` | (Chen, 2024, p. 6) |
| `Chen [-@chen2024]` | Chen (2024) |

To cite several works together, separate their keys with semicolons. For example, `[@chen2024; @jones2021]` also requires a `jones2021` entry. See [grouped citations, prefixes and page ranges](../zotero-roundtrip.md#editing-citations-in-markdown).

### Managing the Bibliography

[Add a new reference](bibliographies.md#add-one-new-source), [sync corrections from Zotero](bibliographies.md#sync-corrections-from-zotero) or [push your bibliography to a collection](bibliographies.md#push-a-bibliography-to-zotero).

Importing live Zotero fields creates a companion `.bib` file. A list of references typed as ordinary text stays text. If you prefer to manage your bibliography separately, specify the path in your frontmatter:

```markdown
---
bibliography: sources/references.bib
---
```

## Figures and tables

[Add a chart and a numbered table](journals/figures-and-tables.md), give each its own caption style and check both references in Word.

## Equations

You can write LaTeX equations directly in your markdown:

- Inline: `$E = mc^2$`
- Display:
  ```latex
  $$
  \int_{0}^{\infty} x^2 dx
  $$
  ```

These are converted to native Word equations upon export.

## Collaboration

You can track changes using Git (commit history shows what changed between drafts) or using **CriticMarkup** annotations in the document itself — or both.

- Add: `{++added text++}`
- Delete: `{--deleted text--}`
- Substitute: `{~~old text~>new text~~}`
- Comment: `{>>comment<<}`

[Compare a reviewer’s changes](review.md) or look up [CriticMarkup syntax](../criticmarkup.md).


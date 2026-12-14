# Writing Research Papers

Manuscript Markdown lets you write and revise papers in plain text while collaborating with colleagues who expect to use Word to comment on or suggest edits — and keep your work tracked in a Git repository.

## Document Structure

You can optionally include a YAML frontmatter block at the top of your document to set metadata:

```markdown
---
title: My Research Paper
csl: apa
---

# Abstract

...

# Introduction

...
```

### Metadata Fields

- `title`: The title of your paper.
- `csl`: The citation style to use (e.g., `apa`, `ieee`, `nature`). You can use any style from the [CSL repository](https://github.com/citation-style-language/styles).
- `line-spacing`: Line spacing (`single`, `1.5`, `double`). Any non-`single` value other than the default 1.15 causes paragraphs to be automatically indented instead of separated by space — the standard academic manuscript format. Related keys: `paragraph-indent` (override the indent size in inches) and `bibliography-hanging-indent` (hanging indent for bibliography entries). See [Specification](../specification.md#line-spacing-and-paragraph-indent) for details.
- Text style customization: see [Configuration](../configuration.md) for options like fonts and spacing.

### Writing a paper in separate files

Keep the paper’s settings in `paper.md` and put each section in its own file. For example, this parent includes an introduction and results in that order.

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

We counted visits to two gardens. See @tbl-visits.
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

Preview or export **the parent** to see the whole paper. The sections share one bibliography, footnote numbering, and figure and table numbering. Use unique note and caption labels across the paper. Only the parent’s YAML applies. A section can have its own YAML for use when you open it alone.

In VS Code, keep the parent open to get figure and table label suggestions and reference checks across sections. Lock the preview to the parent while you edit a section. Preview and export both pick up unsaved edits.

`<!-- embed: intro.md -->` does the same thing as `<!-- include: intro.md -->`. To take just the tables from a Markdown file, use `<!-- embed: parts/results.md tables-only=true -->`.

### Bringing Word edits back

Export the parent to Word and send the resulting document to your coauthors. They can edit the sections in place. When you import the reviewed document, Manuscript Markdown restores the directives in the parent and puts the edited text in separate Markdown files. The section files contain the body only. The original section YAML stays in the original files.

Import into an empty folder to recover the original relative filenames. When the folder already contains `intro.md`, import keeps it, saves the reviewed introduction as `intro.imported.md`, and updates the imported parent to point there. This also applies when you choose **Replace** for the parent or pass `--force` to the CLI.

If you move the paper to a new folder, keep linked files such as figures and spreadsheets at the same relative paths. Import recreates the section Markdown and preserves its links.

## Citations and Bibliography

Citations use standard [BibTeX](https://www.bibtex.org/) format, so you don't need to use Zotero at all. If you do use Zotero, the converter translates between BibTeX and Zotero field codes when importing and exporting Word documents.

### Inserting Citations

You can insert citations using the standard Pandoc syntax:

- `[@smith2020]` -> (Smith, 2020)
- `[@smith2020; @jones2021]` -> (Smith, 2020; Jones, 2021)
- `[-@smith2020]` -> (2020)
- `[e.g., @smith2020; @jones2021]` -> (e.g., Smith, 2020; Jones, 2021)

When you export to Word, these are converted to active Zotero citations.

### Managing the Bibliography

When you import a Word document that contains a bibliography, the converter automatically creates a companion `.bib` file alongside your `.md` file. If you prefer to manage your bibliography separately, specify the path in your frontmatter:

```markdown
---
bibliography: /path/to/my/references.bib
---
```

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

See the [CriticMarkup Guide](../criticmarkup.md) for more details.


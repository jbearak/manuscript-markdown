# Manuscript Markdown

A specification, converter, and VS Code extension for roundtrip research paper and documentation editing between [Markdown](https://daringfireball.net/projects/markdown/) and Microsoft Word. Preserves change tracking, comments, tables, [LaTeX](https://www.latex-project.org/) equations, and citations in both directions, including [Zotero](https://www.zotero.org/) bibliographic data.

> **Upgrading to 2.0?** You can now [write a manuscript in separate files](docs/guides/research-paper.md#writing-a-paper-in-separate-files). An existing `<!-- embed: results.md -->` now includes the file’s prose along with its tables. To keep just the tables, use `<!-- embed: results.md tables-only=true -->`. Importing a 1.x Word export adds this option automatically for Markdown table embeds.

## Background

- Wanted plain-text editing for research papers
- Found [CriticMarkup](https://github.com/CriticMarkup/CriticMarkup-toolkit) and a [VS Code extension](https://github.com/jloow/vscode-criticmarkup) for it, which were used as starting points
- Needed a more comprehensive spec, and a converter, to collaborate with people who use Word and Zotero

## What It Is

1. A **specification** extending Markdown + CriticMarkup + Pandoc
2. A **converter** (DOCX ↔ Markdown)
3. A **VS Code extension**

**New to VS Code or Markdown?** The [Getting Started guide](docs/intro.md) walks you through everything from installation to your first document — no prior experience with code editors or plain-text tools required.

## Quick Start

### Installation

Install from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=jbearak.manuscript-markdown) or [OpenVSX Registry](https://open-vsx.org/extension/jbearak/manuscript-markdown). Alternatively, download the `.vsix` package from the [releases page](https://github.com/jbearak/manuscript-markdown/releases), or [build from source](https://github.com/jbearak/manuscript-markdown/blob/main/docs/development.md).

The extension works with both `markdown` and `python-markdown` (used by Zensical Studio).

### Usage

- **Annotations**: Click **Markdown Annotations** in the toolbar or right-click menu for comment, highlight, addition, deletion, and substitution marks
- **Formatting**: Click **Markdown Formatting** for bold, italic, lists, headings, links, code, and table reflow
- **DOCX Conversion**: Right-click a `.docx` file and select **Export to Markdown**, or use the **Export** submenu to convert Markdown back to DOCX
- **PDF Export**: **Export to PDF**, in the same submenu, lays out the exported DOCX as Word would, so the PDF has about as many pages as the document has in Word. Nothing else needs to be installed
- **Navigation**: Use `Alt+Shift+J` / `Alt+Shift+K` to jump between changes

The [sample file](sample.md) demonstrates citations, math, callouts, code blocks, comments, and track changes.

![left: a VS Code window with an editor and preview tab showing side-by-side; right: same document in Word](https://raw.githubusercontent.com/jbearak/manuscript-markdown/v1.0.1/sample.png)

### CLI

A standalone CLI tool is also available for terminal-based conversion. See [CLI Tool](docs/cli.md) for details.

```sh
manuscript-markdown paper.docx    # DOCX → Markdown
manuscript-markdown paper.md      # Markdown → DOCX
```

## Features

### Collaboration & Review

- **CriticMarkup annotations**: Track changes with comment attribution and timestamps
- **Colored highlights**: Highlight colors match Word's color palette
- **Word count**: Live word count in the status bar; click it to count the words as they'd be with every change accepted and comments left out (`manuscriptMarkdown.wordCount.acceptChanges`)
- **AI-friendly**: Plain text in a git repository gives AI coding assistants full context — manuscript, bibliography, and revision history

### Academic Writing

- **Citations**: Full Zotero roundtrip with BibTeX export and field code reconstruction
- **Bibliographies**: Format citations according to any [CSL style](https://citationstyles.org/) (APA, Chicago, BMJ, IEEE, etc.); bundles 18 common styles for offline use and downloads others as needed
- **Citations in the preview**: The preview formats citations and the bibliography as Word export does; hover over a citation for its entry and a link to it in the `.bib` file
- **Footnotes in the preview**: The preview numbers footnotes in the order of their first references, as Word does unless a note's first reference is a tracked change and a later one isn't, and lists them at the end; hover over a reference to read its note, click it to go to the note, and click the note's number or its ↩ to go back (with a choice of references when the note has several)
- **Equations**: LaTeX equation support (inline and display math), automatically converted to/from Word OMML
- **Figure captions**: Quarto's `![Caption](map.png){#fig-map}` becomes a numbered Word caption, and Word's figure captions come back as figures
- **Table captions**: Quarto's `: Caption {#tbl-rates}` after a table becomes a numbered Word caption above it, and Word's table captions come back so
- **Cross-references**: Quarto's `@fig-map` and `@tbl-rates` become Word cross-references that show `Figure 1` and `Table 1` and update with the captions, and come back as `@fig-map`; the preview shows and links them, and the editor completes and checks their labels
- **Mermaid diagrams**: ```` ```mermaid ```` diagrams show in the preview, drawn by VS Code in the color theme, or as exported with a setting. Flowcharts, sequence diagrams, state diagrams, pie charts, class diagrams, Gantt charts, entity relationship diagrams, timelines, XY charts, requirement diagrams, quadrant charts, mind maps, Sankey diagrams, user journeys, Venn diagrams, Git graphs, radar charts, Ishikawa diagrams, treemaps, packet diagrams, block diagrams and Kanban boards export to Word and PDF as diagrams, which the extension draws itself. Quarto's `%%| label:` and `%%| fig-cap:` make one a numbered figure. Converting from Word restores the source (see [Mermaid Diagrams](docs/specification.md#mermaid-diagrams))

### Formatting & Authoring

- **Rich Text Support**: Markdown formatting toolbar for bold, italic, lists, headings, code, links, and tables
- **Preview**: Real-time syntax highlighting and Markdown preview rendering, with Word's markup views: All Markup, Simple Markup, No Markup (every change accepted) and Original (every change rejected)
- **Multi-file papers** — [Include Markdown sections](docs/guides/research-paper.md#writing-a-paper-in-separate-files) with `<!-- include: intro.md -->`. Preview and export use only the parent’s YAML. Word import saves edited sections in separate files without overwriting existing ones.
- **Embedded Tables**: Embed tables from external .csv, .tsv, .xlsx, .dta, and .md files with a [single directive](docs/embedded-tables.md)

### Document Conversion

- **Import**: DOCX to Markdown conversion preserving formatting, comments, change tracking, and citations
- **Export**: Markdown to DOCX export with template support

## Known Limitations

- No marking comments as resolved (only delete)
- Multi-line patterns only render in the Markdown preview when starting at the beginning of a line (Word import/export and navigation are unaffected)

## Documentation

- [Getting Started](docs/intro.md)
- **Guides**:
  - [Research Papers](docs/guides/research-paper.md) — Citations, math, metadata
  - [Technical Documentation](docs/guides/documentation.md) — Code, tables, review
- [Specification Overview](docs/specification.md)
- [CriticMarkup Syntax](docs/criticmarkup.md)
- [Language Server](docs/language-server.md)
- [DOCX Converter](docs/converter.md)
- [Embedded Tables](docs/embedded-tables.md)
- [LaTeX Equations](docs/latex-equations.md)
- [Zotero Citation Roundtrip](docs/zotero-roundtrip.md)
- [Configuration](docs/configuration.md)
- [User Interface](docs/ui.md)
- [CLI Tool](docs/cli.md)
- [Development Guide](docs/development.md)

## License

This project is free and open-source software, licensed under [GPLv3](LICENSE.txt).
Contributions welcome!

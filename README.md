# Manuscript Markdown

Write your paper in Markdown, spend less time formatting it, and review it with coauthors in Microsoft Word.

**Trade drafts with coauthors in Word.** Send a `.docx` with tracked changes, comments, editable equations and Zotero citations. When they send it back, convert it to Markdown and keep their tracked changes and comments. A git diff shows their edits, and the text they left alone stays as it was. The first trip through Word may tidy your Markdown, for example by joining hard-wrapped lines. [See the exceptions](#known-limitations).

![A Word file back from coauthors beside the Markdown it imports to. The number is still linked to its results file, the citation is a citation key, the equation is LaTeX, the comment and tracked change are kept, and the table is one line that names its data file](https://raw.githubusercontent.com/jbearak/manuscript-markdown/main/docs/images/word-round-trip.png)

**Spend less time on formatting.** Quarto and LaTeX can give you the document you want, but getting there can take a lot of fiddling. Here most changes take a line or two of text. Set the [fonts](docs/specification.md#font-customization-example) and [line spacing](docs/specification.md#line-spacing-and-paragraph-indent) at the top of the file, [turn a page landscape](docs/specification.md#page-orientation-sections), or give a table its [column widths](docs/specification.md#table-column-widths). Those settings stay in place as your text and numbers change, so you don’t have to redo them for the next draft.

[Install for VS Code](https://marketplace.visualstudio.com/items?itemName=jbearak.manuscript-markdown) · [Open VSX](https://open-vsx.org/extension/jbearak/manuscript-markdown) · [Standalone CLI](docs/cli.md) · [User guide](docs/README.md) · [Troubleshooting](docs/README.md#troubleshooting)

## Try a tracked change

Install **Manuscript Markdown**. In VS Code, save this as `paper.md` in an empty folder.

```markdown
# Results

We counted {~~18~>24~~} visits to the {==south garden==}{>>Check the site name.<<}
```

1. Open **Markdown: Open Preview to the Side** from the Command Palette (`Ctrl+Shift+P` or `Cmd+Shift+P` on Mac).
2. Click the markup button in the preview’s title bar (initially **Markup: All Markup**). Switch between **Original** (18 visits) and **No Markup** (24 visits). The comment stays visible. Switching views leaves your file unchanged.
3. In the editor, choose **Export → Export to Word**. Find `paper.docx` beside your Markdown file and open it in Word. In **Review → All Markup**, look for the deletion of 18, the insertion of 24 and a comment on “south garden”.

![The example three ways: its markup in the VS Code editor, then the preview and Word, which both show 18 deleted, 24 inserted and the comment on “south garden”](https://raw.githubusercontent.com/jbearak/manuscript-markdown/main/docs/images/tracked-change-views.png)

For a full paper, save [sample.md](sample.md) and [sample.bib](sample.bib) together. Open `sample.md` to see formatted citations, math, code and review comments in the preview.

## Start from Word

Right-click a copy of your `.docx` in VS Code’s Explorer and choose **Export to Markdown**. Open the resulting `.md` tab to edit the text. If a `.bib` tab opens too, it contains the bibliography. Check the imported tables, images, equations and comments against the original, and read any conversion warnings.

**Import a reviewer’s copy before exporting again.** Export can reuse a Word file’s styles, headers and footers, but replacing it discards any edits made in Word. [Compare drafts and bring back comments and references](docs/guides/review.md).

## Documentation

| I want to… | Start here |
| --- | --- |
| Learn VS Code and Markdown | [Getting started](docs/intro.md) · [Install from a VSIX](docs/intro.md#installing-the-extension) |
| Review a draft | [Track changes and reply](docs/guides/review.md) · [Share a Word file through OneDrive or SharePoint](docs/guides/onedrive-sharepoint.md) · [CriticMarkup syntax](docs/criticmarkup.md) |
| Write a paper | [Try a citation](docs/guides/research-paper.md) · [Split chapters into files](docs/guides/research-paper.md#writing-a-paper-in-separate-files) |
| Manage references | [Start with Zotero](docs/guides/bibliographies.md) · [Add a source](docs/guides/bibliographies.md#add-one-new-source) · [Sync corrections](docs/guides/bibliographies.md#sync-corrections-from-zotero) · [Word citation fields](docs/zotero-roundtrip.md) |
| Put numbers in the text | [From R](docs/guides/values-r.md) · [From Stata](docs/guides/values-stata.md) · [From an Excel table](docs/guides/values-excel.md) · [All options](docs/values.md) |
| Switch from Quarto | [What carries over and what's different](docs/guides/quarto.md) |
| Show results | [Equations](docs/latex-equations.md) · [Figures](docs/specification.md#figures) · [Tables](docs/specification.md#tables) · [Cross-references](docs/specification.md#cross-references) |
| Write technical docs | [Code and callouts](docs/guides/documentation.md) · [Mermaid diagrams](docs/specification.md#mermaid-diagrams) · [Tables from CSV, Excel, Stata or R](docs/embedded-tables.md) |
| Prepare a submission | [Journal examples](docs/guides/journals/README.md) · [Word templates](docs/converter.md#template-support) · [PDF export](docs/converter.md#export-to-pdf) · [HTML export](docs/converter.md#export-to-html) · [Command line](docs/cli.md) |
| Find a command or setting | [Shortcuts](docs/ui.md#keyboard-shortcuts) · [Settings](docs/configuration.md) · [Completions](docs/language-server.md) · [Syntax reference](docs/specification.md) |

## Known limitations

- Export drops code blocks, tables and horizontal rules inside list items, with a warning. [Put them outside the list](docs/specification.md#list-item-block-content).
- Import drops a coauthor’s edits to a table linked to a data file, usually without a warning. [Make those changes in the data file](docs/embedded-tables.md#round-trip-behavior).
- Word’s tracked formatting changes are accepted on import with a warning. [Check what survives conversion](docs/converter.md#known-limitations).
- Multi-line annotations in the preview need to start at the beginning of a line. Word conversion and navigation work independently of this restriction.

## License

Manuscript Markdown builds on [CriticMarkup](https://github.com/CriticMarkup/CriticMarkup-toolkit). It is free software under [GPLv3](LICENSE.txt). [Build or contribute](docs/development.md).

# Manuscript Markdown

Write in Markdown and review in Microsoft Word. Send a coauthor a `.docx` with tracked changes, comments, editable equations and Zotero citations. When they send it back, bring their revisions into plain text.

[Install for VS Code](https://marketplace.visualstudio.com/items?itemName=jbearak.manuscript-markdown) · [Open VSX](https://open-vsx.org/extension/jbearak/manuscript-markdown) · [Standalone CLI](docs/cli.md) · [User guide](docs/README.md) · [Troubleshooting](docs/README.md#troubleshooting)

## Try a tracked change

Install **Manuscript Markdown** by **jbearak**. In VS Code, save this as `paper.md` in an empty folder.

```markdown
# Results

We counted {~~18~>24~~} visits to the {==south garden==}{>>Check the site name.<<}
```

1. Open **Markdown: Open Preview to the Side** from the Command Palette (`Ctrl+Shift+P` or `Cmd+Shift+P` on Mac).
2. Click the markup button in the preview’s title bar (initially **Markup: All Markup**). Switch between **Original** (18 visits) and **No Markup** (24 visits). The comment stays visible. Switching views leaves your file unchanged.
3. In the editor, choose **Export → Export to Word**. Find `paper.docx` beside your Markdown file and open it in Word. In **Review → All Markup**, look for the deletion of 18, the insertion of 24 and a comment on “south garden”.

For a full paper, save [sample.md](sample.md) and [sample.bib](sample.bib) together. Open `sample.md` to see formatted citations, math, code and review comments in the preview.

![The pistachio ice cream sample in the VS Code editor, Markdown preview and Word](https://raw.githubusercontent.com/jbearak/manuscript-markdown/main/sample.png)

## Start from Word

Right-click a copy of your `.docx` in VS Code’s Explorer and choose **Export to Markdown**. Open the resulting `.md` tab to edit the text. If a `.bib` tab opens too, it contains the bibliography. Check the imported tables, images, equations and comments against the original, and read any conversion warnings.

**Import a reviewer’s copy before exporting again.** Export can reuse a Word file’s styles, headers and footers, but replacing it discards any edits made in Word. [Compare drafts and bring back comments and references](docs/guides/review.md).

## Documentation

| I want to… | Start here |
| --- | --- |
| Learn VS Code and Markdown | [Getting started](docs/intro.md) · [Install from a VSIX](docs/intro.md#installing-the-extension) |
| Review a draft | [Track changes and reply](docs/guides/review.md) · [CriticMarkup syntax](docs/criticmarkup.md) |
| Write a paper | [Try a citation](docs/guides/research-paper.md) · [Split chapters into files](docs/guides/research-paper.md#writing-a-paper-in-separate-files) |
| Manage references | [Start with Zotero](docs/guides/bibliographies.md) · [Add a source](docs/guides/bibliographies.md#add-one-new-source) · [Sync corrections](docs/guides/bibliographies.md#sync-corrections-from-zotero) · [Word citation fields](docs/zotero-roundtrip.md) |
| Show results | [Equations](docs/latex-equations.md) · [Figures](docs/specification.md#figures) · [Table captions](docs/specification.md#table-captions) · [Cross-references](docs/specification.md#cross-references) |
| Write technical docs | [Code and callouts](docs/guides/documentation.md) · [Mermaid diagrams](docs/specification.md#mermaid-diagrams) · [Tables from CSV, Excel or Stata](docs/embedded-tables.md) |
| Prepare a submission | [Choose a journal and try a starter](docs/guides/journals/README.md) · [Word templates](docs/converter.md#template-support) · [PDF output and limits](docs/converter.md#export-to-pdf) · [Command line](docs/cli.md) |
| Find a command or setting | [Shortcuts](docs/ui.md#keyboard-shortcuts) · [Settings](docs/configuration.md) · [Completions](docs/language-server.md) · [Syntax reference](docs/specification.md) |

**Upgrading to 2.0?** `<!-- embed: results.md -->` now includes prose as well as tables. Use `<!-- embed: results.md tables-only=true -->` to keep just the tables. Importing a 1.x Word export adds that option automatically for Markdown table embeds.

## Known limitations

- Word’s tracked formatting changes are accepted on import with a warning. [Check what survives conversion](docs/converter.md#known-limitations).
- You can delete a comment in Markdown, but you can’t mark it resolved.
- Multi-line annotations in the preview need to start at the beginning of a line. Word conversion and navigation work independently of this restriction.

## License

Manuscript Markdown builds on [CriticMarkup](https://github.com/CriticMarkup/CriticMarkup-toolkit) and the [VS Code CriticMarkup extension](https://github.com/jloow/vscode-criticmarkup). It is free software under [GPLv3](LICENSE.txt). [Build or contribute](docs/development.md).

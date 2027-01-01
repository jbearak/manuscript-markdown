# Manuscript Markdown user guide

[Install the extension](intro.md#installing-the-extension) · [Try a tracked change](../README.md#try-a-tracked-change) · [Use the CLI](cli.md) · [Troubleshooting](#troubleshooting)

## Choose a workflow

- **I usually write in Word.** [Open a project folder and import a copy](intro.md#setting-up-a-project-folder). Learn [Markdown basics](intro.md#writing-in-markdown) and [send a revised draft](intro.md#sending-a-word-document).
- **My team edits one shared Word file.** Link a OneDrive or SharePoint document on [Mac](guides/onedrive-sharepoint-mac.md) or [Windows](guides/onedrive-sharepoint-windows.md) and keep using the same sharing link.
- **I received comments.** [Compare the two drafts](guides/review.md#bring-back-a-reviewers-copy), then [accept, reject or reply](guides/review.md#accept-reject-or-reply-in-markdown).
- **I’m writing a paper.** [Create a manuscript and bibliography](guides/research-paper.md), [change citation style](ui.md#set-citation-style) or [split a paper into sections](guides/research-paper.md#writing-a-paper-in-separate-files).
- **I want the numbers in my text to come from my analysis.** Start with [R](guides/values-r.md), [Stata](guides/values-stata.md) or [a table you've formatted in Excel](guides/values-excel.md).
- **I use Quarto.** [See what carries over and what's different](guides/quarto.md).
- **I maintain a bibliography.** [Start with a Zotero collection](guides/bibliographies.md), [add one new reference](guides/bibliographies.md#add-one-new-source) or [choose between Sync and Push](guides/bibliographies.md#choose-where-to-make-corrections).
- **I’m writing a manual.** [Combine code, callouts and tables](guides/documentation.md), [draw a Mermaid diagram](specification.md#mermaid-diagrams) or [include spreadsheet data](embedded-tables.md).
- **I need a submission copy.** [Start from a journal example](guides/journals/README.md), [add numbered figures and tables](guides/journals/figures-and-tables.md), [apply a Word template](converter.md#template-support), [check conversion limits](converter.md#known-limitations), [export a PDF](converter.md#export-to-pdf) or [export a web page](converter.md#export-to-html).

## Quick reference

| Task | In the editor | More help |
| --- | --- | --- |
| Preview beside the source | `Ctrl+K V` or `Cmd+K V` on Mac | [Preview](intro.md#previewing-markdown) |
| Jump to the next or previous annotation | `Alt+Shift+J` or `Alt+Shift+K` | [All extension shortcuts](ui.md#keyboard-shortcuts) |
| Suggest a replacement | `{~~before~>after~~}` | [CriticMarkup](criticmarkup.md) |
| Cite a source | `[@smith2020, p. 6]` | [Key completion](language-server.md) |
| Add a note | `[^site]` with `[^site]: Note text.` in its own paragraph | [Footnotes](specification.md#footnotes) |
| Write an equation | `$E = mc^2$` | [LaTeX commands](latex-equations.md) |
| Refer to a numbered table | `@tbl-visits` for a table captioned `: Visits {#tbl-visits}` | [Cross-references](specification.md#cross-references) |
| Include a CSV file | `<!-- embed: visits.csv -->` on its own line | [Try a two-row CSV](embedded-tables.md#try-a-csv-table) |
| Show a number from your analysis | `{{< var n >}}` with `values: results.json` in the initial YAML block | [Values from your analysis](values.md) |
| Count words after revisions | Click the word count in the status bar | [Extension settings](configuration.md#preview) |
| Count words in each section | Hover over the word count in the status bar, or run `manuscript-markdown paper.md --word-count` | [CLI word counts](cli.md#word-counts) |
| Double-space a manuscript | Set `line-spacing: double` in the initial YAML block | [Document settings](specification.md#yaml-frontmatter) |

## Troubleshooting

### I can’t see the toolbar

Save the file with an `.md` extension and click its editor tab. Check the language mode at the bottom right of VS Code. The extension supports Markdown and `python-markdown`. A preview, a file comparison and a bibliography each have different controls. The markup picker appears in the preview’s title bar. You can also open the Command Palette (`Ctrl+Shift+P` or `Cmd+Shift+P` on Mac) and search for a command by name, such as **Export to Word**. See [toolbar menus](ui.md).

### My edits went into the bibliography

Import may open `paper.bib` beside `paper.md` and put the cursor in the bibliography. Undo any accidental typing in that tab, then select `paper.md`. Keep both files together.

### A citation is missing or unformatted

If you just added the item to Zotero, [add it to your bibliography](guides/bibliographies.md#add-one-new-source) too. Sync updates existing entries.

1. Check that the text uses brackets, as in `[@smith2020]`. Find the exact key after the opening brace of an entry such as `@article{smith2020,`.
2. Save the bibliography. Check [which file the manuscript uses](language-server.md#bib-file-pairing), especially after renaming a draft or setting `bibliography:`.
3. Type `[@` in the manuscript to see suggested keys. If the key is present but the format is wrong, [check the citation style](zotero-roundtrip.md#wrong-citation-format). For a connection error, check the [Zotero requirements](ui.md#sync-bibliography-from-zotero).

### Import warned about formatting changes

Word can track a change such as making a word bold. Markdown can store the bold text but has no pending revision for that formatting. Import accepts it. Keep the original Word file if you need to review the formatting decision. [Other conversion limits](converter.md#known-limitations)

### Export wants to replace a file

Choose **New Name** to keep the old file. On import, cancel if the dialog still names your [working bibliography](guides/review.md#shared-bibliographies). If someone edited the Word copy, [bring their changes back](guides/review.md#bring-back-a-reviewers-copy) first. If there’s no prompt, check [`exportToWordExistingFile`](configuration.md#docx-conversion).

### The PDF shows deletions or has different page breaks

Preview markup views only change what you see in VS Code. PDF shows tracked changes and omits comments. For clean output, choose [**Export to PDF with Changes Accepted**](converter.md#export-with-changes-accepted). Check font substitution warnings if lines wrap differently. [PDF layout differences](converter.md#export-to-pdf)

### I see braces instead of a number

Hover over the shortcode in the editor to read why. Usually `values:` points to a file that isn't there, or the name is spelled differently in the file. If hovering shows nothing, update the extension.

### A table is missing or shows old values

Check the path relative to the manuscript and the sheet or range name. Read the [embed error](embedded-tables.md#errors-and-diagnostics) in the preview or Problems panel. After a Word review, transfer any corrections to the source spreadsheet before exporting again.

[Syntax specification](specification.md) · [Conversion reference](converter.md) · [Development guide](development.md)

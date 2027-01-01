# User Interface

[Markdown toolbar](#editor-toolbar--markdown-files) · [Word files](#editor-toolbar--word-documents) · [Bibliography files](#editor-toolbar--bibliography-files) · [Explorer](#explorer-context-menu) · [Shortcuts](#keyboard-shortcuts) · [Messages](#messages--dialogs)

To find a command by name, open the Command Palette (`Ctrl+Shift+P` or `Cmd+Shift+P` on Mac). To look up a button, start with the type of file in the active tab.

> **Editor toolbar** — the row of small icons at the top-right corner of an open editor tab. The extension adds icons here that open dropdown menus. The icons only appear when the active file matches the relevant type (Markdown or Word).

## Editor Toolbar — Markdown Files

When a `.md` file is open, four dropdown menus appear in the editor toolbar (three in an untitled file, which has no Bibliography menu). Each menu is a small icon; click it to open the dropdown.

> **Submenus** — some menu items have a small arrow (▸) on the right edge. Hover over them to reveal a nested list of choices.
>
> **Command IDs** — the tables below list the internal command ID for each item. You can use these IDs in the [Command Palette](https://code.visualstudio.com/docs/getstarted/userinterface#_command-palette) or to assign [custom keyboard shortcuts](https://code.visualstudio.com/docs/getstarted/keybindings).

---

### Markdown Formatting

> Look for the **pencil icon** (codicon `edit`) in the editor toolbar.

Text formatting, lists, and structure commands for Markdown editing.

| Group | Item | Command |
|-------|------|---------|
| Text formatting | **Bold** | `manuscript-markdown.formatBold` |
| | **Italic** | `manuscript-markdown.formatItalic` |
| | **Bold Italic** | `manuscript-markdown.formatBoldItalic` |
| | **Strikethrough** | `manuscript-markdown.formatStrikethrough` |
| | **Underline** | `manuscript-markdown.formatUnderline` |
| Highlight | **Highlight** ▸ | submenu — see below |
| Code | **Inline Code** | `manuscript-markdown.formatInlineCode` |
| | **Code Block** | `manuscript-markdown.formatCodeBlock` |
| Link | **Link** | `manuscript-markdown.formatLink` |
| Lists | **List** ▸ | submenu — see below |
| Block Quote | **Block Quote** | `manuscript-markdown.formatQuoteBlock` |
| Tables | **Reflow Table** ▸ | submenu — see below |
| Heading | **Heading** ▸ | submenu — see below |

#### Highlight submenu

The submenu has four groups separated by divider lines: a default-color Highlight command at the top, then Standard, Dark, and Neutral color choices. The group labels are used here for reference only — they don't appear as visible text in the VS Code menu.

| Group | Item | Command |
|-------|------|---------|
| Default | **Highlight** | `manuscript-markdown.formatHighlight` |
| Standard | **Yellow** | `manuscript-markdown.formatHighlight_yellow` |
| | **Green** | `manuscript-markdown.formatHighlight_green` |
| | **Turquoise** | `manuscript-markdown.formatHighlight_turquoise` |
| | **Pink** | `manuscript-markdown.formatHighlight_pink` |
| | **Blue** | `manuscript-markdown.formatHighlight_blue` |
| | **Red** | `manuscript-markdown.formatHighlight_red` |
| Dark | **Dark Blue** | `manuscript-markdown.formatHighlight_dark-blue` |
| | **Teal** | `manuscript-markdown.formatHighlight_teal` |
| | **Violet** | `manuscript-markdown.formatHighlight_violet` |
| | **Dark Red** | `manuscript-markdown.formatHighlight_dark-red` |
| | **Dark Yellow** | `manuscript-markdown.formatHighlight_dark-yellow` |
| Neutral | **Gray 50%** | `manuscript-markdown.formatHighlight_gray-50` |
| | **Gray 25%** | `manuscript-markdown.formatHighlight_gray-25` |
| | **Black** | `manuscript-markdown.formatHighlight_black` |

> The plain **Highlight** command uses the color set in `manuscript-markdown.defaultHighlightColor` (default: yellow). The **Highlight** submenu lets you pick a specific color. See [Configuration](configuration.md) for details.

#### List submenu

| Item | Command |
|------|---------|
| **Bulleted List** | `manuscript-markdown.formatBulletedList` |
| **Numbered List** | `manuscript-markdown.formatNumberedList` |
| **Task List** | `manuscript-markdown.formatTaskList` |

#### Reflow Table submenu

| Item | Command |
|------|---------|
| **Expand Table** | `manuscript-markdown.reflowTable` |
| **Compact Table** | `manuscript-markdown.compactTable` |

> **Expand Table** re-aligns a Markdown pipe table — the kind you build with `|` and `-` characters — so that the `|` column separators line up neatly. Place your cursor anywhere in the table and run the command.
>
> **Compact Table** is the inverse of Expand Table: it strips padding whitespace from each cell and reduces the separator row to minimal `---` dashes (preserving alignment colons). Place your cursor anywhere in the table and run the command. Useful for keeping tables narrow in version-controlled files.

If a data row has more cells than the header, both commands add empty headings for those cells when formatting the whole table. If your selection starts at the separator, the separator keeps the same number of columns as the header above it. The extra cells stay in the source. [GFM §4.10](https://github.github.com/gfm/#tables-extension-) explains which cells are displayed.

#### Heading submenu

| Item | Command |
|------|---------|
| **Heading 1** | `manuscript-markdown.formatHeading1` |
| **Heading 2** | `manuscript-markdown.formatHeading2` |
| **Heading 3** | `manuscript-markdown.formatHeading3` |
| **Heading 4** | `manuscript-markdown.formatHeading4` |
| **Heading 5** | `manuscript-markdown.formatHeading5` |
| **Heading 6** | `manuscript-markdown.formatHeading6` |

---

### Markdown Annotations

> Look for the **speech-bubble icon** (codicon `comment-discussion`) in the editor toolbar.

Annotation and change-tracking commands — the Markdown equivalent of tracked changes and comments in MS Word. See [CriticMarkup](criticmarkup.md) for the underlying syntax.

| Group | Item | Command |
|-------|------|---------|
| Comments | **Comment** | `manuscript-markdown.comment` |
| | **Comment and Mark as Addition** | `manuscript-markdown.additionAndComment` |
| | **Comment and Mark as Deletion** | `manuscript-markdown.deletionAndComment` |
| | **Comment and Substitution** | `manuscript-markdown.substituteAndComment` |
| | **Resolve or Reopen Comment** | `manuscript-markdown.toggleCommentResolved` |
| Markup | **Mark as Addition** | `manuscript-markdown.markAddition` |
| | **Mark as Deletion** | `manuscript-markdown.markDeletion` |
| | **Substitution** | `manuscript-markdown.markSubstitution` |
| Navigation | **Previous Change** | `manuscript-markdown.prevChange` |
| | **Next Change** | `manuscript-markdown.nextChange` |

---

### Bibliography

> Look for the **book icon** (codicon `book`) in the editor toolbar.

The same items as the `.bib` file's [Bibliography](#bibliography-1) menu. They act on the file's bibliography, the `.bib` file that export would use: its frontmatter `bibliography:` entry, or `<name>.bib` beside it. Each **Add** item opens that file and appends the entry there. In a remote or web window the menu leaves out the Zotero items, which need Zotero on the same machine. An untitled file, which has no bibliography yet, doesn't show the menu.

---

### Export

> Look for the **text-file icon** (codicon `file-text`) in the editor toolbar.

Export and document-setting commands. See [Converter](converter.md) for details on the conversion process.

| Group | Item |
|-------|------|
| Export | **Export to Word** |
| | **Export to PDF** |
| | **Export to HTML** |
| | **More Export Options** — **Export to Word with Template**, **Export to PDF with Template**, **Export to PDF with Changes Accepted** and **Export to HTML with Changes Accepted** |
| Settings | **Document** — title, author, timezone, hard line breaks, and caption titles, locations and [style names](specification.md#styles-for-numbered-captions) |
| | **Typography** — body, heading, and title typography; paragraph layout; blockquotes; callout labels; colors; and custom styles |
| | **Tables** — fonts, widths, borders, number formatting, and source line-width limits |
| | **Citations & Notes** — bibliography, CSL style, locale, citation placement, notes, bibliography indentation, and Zotero sync and push |
| | **Code Blocks** — font, size, colors, and inset |

> **Export to Word** converts the Markdown file to `.docx`, with the default styles and what the frontmatter sets. It takes nothing from a `.docx` that's already there.
>
> **Export to PDF** writes a `.pdf`: the `.docx` that **Export to Word** would write, laid out as pages as Word would. See [Export to PDF](#export-to-pdf-md--pdf).
>
> **Export to HTML** writes a `.html`: what the preview shows, as one web page. See [Export to HTML](#export-to-html-md--html).
>
> The Markdown preview's title bar has the same icon. Its menu has **Export to Word**, **Export to PDF**, **Export to HTML** and **More Export Options**, which export the previewed file; the settings submenus edit the file's text, so only the editor's menu has them. A preview opened with **Open With → Markdown Preview** knows its file and exports it directly. The usual preview, from **Open Preview** or **Open Preview to the Side**, asks VS Code to show its source to learn which file it is, so focus moves to that file's editor; a preview that fills its editor group stays in view. With more than one such preview showing, it can't tell which one you mean, so it asks you to close the others or export from the Markdown file's editor. While a preview opened with **Open With** is open anywhere, VS Code's answer can't be trusted, so it asks you to close that one or export from the Markdown file's editor.
>
> **Export to Word with Template** and **Export to PDF with Template** first open a file picker so you can choose any `.docx` file whose paragraph formatting styles (fonts, sizes, spacing, colors), page setup, and headers and footers will be applied to the exported document. To keep the fonts, colors or page numbers you set in the `.docx` you're replacing, choose that file.
>
> **Export to PDF with Changes Accepted** and **Export to HTML with Changes Accepted** show the paper as it reads once every tracked change is accepted. See [Export with Changes Accepted](#export-with-changes-accepted).
>
> Each settings submenu contains one item per supported YAML frontmatter field. Choosing an item inserts that field if it is missing, or selects its current value if it already exists. Available values are shown automatically when the field has predefined choices. If no frontmatter exists, a block is created automatically. **Typography → Callout Labels** inserts or selects `callout-labels`; labels default to `true`, and setting the field to `false` hides callout type labels in preview and DOCX output while preserving callout styling.

---

## Editor Toolbar — Word Documents

When a `.docx` file is open in the editor, one dropdown menu appears in the toolbar.

### Word Document

> Look for the **text-file icon** (codicon `file-text`) in the editor toolbar.

| Item | Condition | Command |
|------|-----------|---------|
| **Export to Markdown** | always | `manuscript-markdown.convertDocx` |
| **Open in Word** | local files only | `manuscript-markdown.openInWord` |

> **Open in Word** is hidden for remote workspaces (e.g., SSH, Codespaces) because it relies on launching a local application.

---

## Editor Toolbar — Bibliography Files

When a `.bib` file is open in the editor, one dropdown menu appears in the toolbar.

### Bibliography

> Look for the **text-file icon** (codicon `file-text`) in the editor toolbar — the same icon as the Export to Word menu on Markdown files.

| Item | Command |
|------|---------|
| **Sync Bibliography from Zotero** | `manuscript-markdown.syncBibliographyFromZotero` |
| **Push Bibliography to Zotero** | `manuscript-markdown.pushBibliographyToZotero` |
| **Add Journal Article (@article)** | `manuscript-markdown.addBibtexEntry.article` |
| **Add Book (@book)** | `manuscript-markdown.addBibtexEntry.book` |
| **Add Book Chapter (@incollection)** | `manuscript-markdown.addBibtexEntry.incollection` |
| **Add Conference Paper (@inproceedings)** | `manuscript-markdown.addBibtexEntry.inproceedings` |
| **Add Report (@techreport)** | `manuscript-markdown.addBibtexEntry.techreport` |
| **Add Miscellaneous Entry (@misc)** | `manuscript-markdown.addBibtexEntry.misc` |

The Zotero commands sit in their own section at the top; see [Sync Bibliography from Zotero](#sync-bibliography-from-zotero) and [Push Bibliography to Zotero](#push-bibliography-to-zotero).

Each **Add** item appends a skeleton entry of that type at the end of the file, with a placeholder citation key and empty values for the type's standard fields. The cursor lands on the key so you can type it immediately, and `Tab` steps through the field values.

The Markdown file's editor toolbar (see [Bibliography](#bibliography) above) and its preview's title bar have the same menu, under a **book icon** (codicon `book`) beside the Export icon. The preview's items act on the previewed file's bibliography (in a remote or web window it leaves out the Zotero items, which need Zotero on the same machine), the `.bib` file that export would use; each **Add** item opens that file and appends the entry there. The preview finds its file as Export to Word does (see [Export to Word](#export-to-word-md--docx)), and refuses in the same cases.

---

## Explorer Context Menu

> **Explorer pane** — the file-tree sidebar, usually on the left side of the VS Code window. **Context menu** means the menu that appears when you right-click a file.

Right-click a file in the Explorer to see these items:

| File type | Item | Command |
|-----------|------|---------|
| `.docx` | **Export to Markdown** | `manuscript-markdown.convertDocx` |
| `.docx` (local only) | **Open in Word** | `manuscript-markdown.openInWord` |
| `.md` | **Export to Word** | `manuscript-markdown.exportToWord` |
| `.md` | **Export to PDF** | `manuscript-markdown.exportToPdf` |
| `.md` | **Export to HTML** | `manuscript-markdown.exportToHtml` |
| `.md` | **More Export Options → Export to Word with Template** | `manuscript-markdown.exportToWordWithTemplate` |
| `.md` | **More Export Options → Export to PDF with Template** | `manuscript-markdown.exportToPdfWithTemplate` |
| `.md` | **More Export Options → Export to PDF with Changes Accepted** | `manuscript-markdown.exportToPdfWithChangesAccepted` |
| `.md` | **More Export Options → Export to HTML with Changes Accepted** | `manuscript-markdown.exportToHtmlWithChangesAccepted` |

---

## Editor Context Menu

> **Editor context menu** — the menu that appears when you right-click inside the text of an open file.

Right-clicking inside a Markdown editor shows two submenus at the bottom of the context menu:

| Submenu | Contents |
|---------|----------|
| **Markdown Annotations** | Same items as the [Markdown Annotations](#markdown-annotations) toolbar menu |
| **Markdown Formatting** | Same items as the [Markdown Formatting](#markdown-formatting) toolbar menu |

---

## Keyboard Shortcuts

> Keyboard shortcuts appear next to their menu items. You can customize them in VS Code via **File → Preferences → Keyboard Shortcuts** (or `Ctrl+K Ctrl+S` / `Cmd+K Cmd+S` on macOS).

| Shortcut | Command | Description |
|----------|---------|-------------|
| `Alt+Shift+J` | `manuscript-markdown.nextChange` | Jump to the next annotation |
| `Alt+Shift+K` | `manuscript-markdown.prevChange` | Jump to the previous annotation |

These shortcuts are active when a Markdown file has focus. The extension doesn’t assign default keys to formatting commands. To add your own, open **Keyboard Shortcuts**, search for a command ID such as `manuscript-markdown.formatBold` and select the plus sign beside it.

---

## Messages & Dialogs

> **Modal dialog** — a popup window that blocks the editor until you click one of its buttons. Non-modal messages appear briefly in the bottom-right corner.

### Export to Markdown (DOCX → MD)

The output is saved with the same base name as the source file (e.g., `report.docx` → `report.md`). If the document contains bibliographic data, a `.bib` file is also generated alongside it.

**Output file conflict** — if the target `.md` (or `.bib`) file already exists, a modal dialog asks what to do:

| Scenario | Message |
|----------|---------|
| `.md` exists | `"<name>.md" already exists in this folder. Replace it or save with a new name?` |
| `.bib` exists | `"<name>.bib" already exists in this folder. Replace it or save with a new name?` |
| Both exist | `"<name>.md" and "<name>.bib" already exist in this folder. Replace them or save with a new name?` |

For a [paper in several files](guides/research-paper.md#bringing-word-edits-back), the dialog also names the sections that **Replace** overwrites. **New Name** leaves them as they are.

Buttons: **Replace** · **New Name** · **Cancel**

Choosing **New Name** opens a save-as dialog. A [shared bibliography path](guides/review.md#shared-bibliographies) can still point to an existing file. Check the destination before replacing it.

**Replace** merges into the `.bib` file it writes to, also one only the Word file names, and keeps your comments, notes and other entries [as they are](cli.md#options). The file must be UTF-8, or import stops before it writes anything.

Once complete, the Markdown file opens in the editor. If a `.bib` file was generated, it opens in a side-by-side tab.

**Success** — `"Exported to Markdown successfully"`

**Success with warnings** — `Exported to Markdown with warnings: <warnings>`, as when import accepts the document's tracked formatting changes, which Markdown has no syntax for.

**Error** — `"DOCX conversion failed: <error>"`

---

### Export to Word (MD → DOCX)

The output is saved with the same base name as the source file (e.g., `report.md` → `report.docx`). Export takes nothing from a `.docx` that's already there. To keep the fonts, spacing, colors or page numbers you set in it, use [Export to Word with Template](#export-to-word-with-template).

**No active file** — if no Markdown file is open: `"No active Markdown file"`

**Bibliography not found** — when the frontmatter specifies a `bibliography` path that can't be resolved:

| Scenario | Message |
|----------|---------|
| Fallback `.bib` found | `Bibliography "<path>" not found; using <name>.bib` |
| No `.bib` at all | `Bibliography "<path>" not found and no default .bib file exists` |

> These warnings only appear when the Markdown file contains citations (i.e., `@citekey` references).

**CSL style not bundled** — if the frontmatter specifies a `csl` style that isn't included with the extension:

`CSL style "<name>" is not bundled. Download it from the CSL repository? Without it, citations will use plain-text fallback formatting.`

Buttons: **Download** · **Skip**

**Output file conflict** — if the target `.docx` already exists:

`"<name>.docx" already exists. Replace it or save with a new name?`

Buttons: **Replace** · **New Name** · **Cancel**

If the `.docx` is a symlink:

`"<name>.docx" already exists and is a symlink. Replace the symlink target, replace the symlink with a regular file, or save with a new name?`

Buttons: **Replace Target** · **Replace Symlink** · **New Name** · **Cancel**

Choosing **New Name** opens a save-as dialog.

For a [Word file synced by OneDrive or SharePoint](guides/onedrive-sharepoint.md), choose **Replace Target** to keep the link. **Replace Symlink** creates a local file in its place.

With `manuscriptMarkdown.exportToWordExistingFile` set to `replace`, export writes through a symlink but still asks if the target is outside both the manuscript folder and the workspace. The `replaceSymlink` setting replaces the link itself without asking. Both settings overwrite regular files without asking.

When the export finishes, a notification appears in the bottom-right corner. In a local workspace it has an **Open in Word** button. In a remote workspace (such as SSH, Codespaces, or a dev container), it has a **Show in Explorer** button when the generated DOCX is inside an open workspace folder. For other remote locations, the button is **Copy Path**.

**Success** — `Exported to "<filename>"` with the appropriate post-export action.

**Success with warnings** — `Exported to "<filename>" with warnings: <warnings>` with the appropriate post-export action.

**Error** — `"Export to Word failed: <error>"`

---

### Export to Word with Template

Behaves the same as [Export to Word](#export-to-word-md--docx), but first shows a file-picker dialog to choose a `.docx` template file. "Choosing a template" means selecting an existing `.docx` file whose paragraph formatting styles — fonts, sizes, spacing, colors — page setup, and headers and footers will be applied to the exported document. It can be the file you're about to replace. See [Template Support](converter.md#template-support).

---

### Export to PDF (MD → PDF)

Builds the `.docx` that [Export to Word](#export-to-word-md--docx) would write and lays it out as a PDF with the same base name (e.g., `report.md` → `report.pdf`). The `.docx` isn't read or written. See [Export to PDF](converter.md#export-to-pdf) for what the PDF shows.

Its bibliography and CSL messages are Export to Word's. An existing `.pdf` gets the same dialog as an existing `.docx` (`"<name>.pdf" already exists. Replace it or save with a new name?`), with the same [symlink and overwrite choices](#export-to-word-md--docx). The finished notification's local button is **Open PDF**, which opens the PDF in the system's PDF viewer.

**Font not found** — a font the document asks for that the PDF sets in another is listed among the notification's warnings: `Font "<name>" not found; the PDF uses <font> in its place`.

**Error** — `"Export to PDF failed: <error>"`

### Export to PDF with Template

Behaves the same as [Export to PDF](#export-to-pdf-md--pdf), but first asks for a `.docx` template, as [Export to Word with Template](#export-to-word-with-template) does.

### Export to HTML (MD → HTML)

Writes what the preview shows as a web page with the same base name (e.g., `report.md` → `report.html`), without comments. See [Export to HTML](converter.md#export-to-html) for what the page shows.

Its bibliography and CSL messages are Export to Word's, and an existing `.html` gets the same dialog and [choices](#export-to-word-md--docx) as an existing `.docx`. The finished notification's local button is **Open in Browser**.

**Error** — `"Export to HTML failed: <error>"`

### Export with Changes Accepted

**Export to PDF with Changes Accepted** and **Export to HTML with Changes Accepted** behave the same as [Export to PDF](#export-to-pdf-md--pdf) and [Export to HTML](#export-to-html-md--html), and write the same file, but show the paper as it reads once every tracked change is accepted. The Markdown keeps its changes. See [Export with changes accepted](converter.md#export-with-changes-accepted).

---

### Post-Export Action

| Scenario | Message |
|----------|---------|
| Local OS could not open the DOCX | `"Failed to open file in external application."` |
| Other local open error | `"Failed to open file: <error>"` |
| Remote Explorer reveal error | `"Failed to show exported file in Explorer: <error>. The file path was copied instead."` |
| Remote reveal and path-copy error | `"Failed to show exported file in Explorer: <error>. Failed to copy its path: <clipboard error>"` |

---

### Set Citation Style

> **Quick Pick** — VS Code's searchable dropdown list. Start typing to filter the options.

Available from the Command Palette. Shows a Quick Pick list of bundled CSL citation styles. Selecting a style inserts or updates the `csl:` field in the document's YAML frontmatter. If no frontmatter exists, one is created automatically.

If no Markdown file is open: `"No active Markdown file"`

---

### Sync Bibliography from Zotero

Available from the Command Palette, from the toolbar's **Citations & Notes** submenu on Markdown files, and from the [**Bibliography** toolbar menu](#editor-toolbar--bibliography-files) on `.bib` files and in the Markdown preview. Links BibTeX entries to their records in a Zotero library (adding `zotero-key` / `zotero-uri` fields) and pulls each linked entry's current metadata down from Zotero, over Zotero's local API — so that citations exported to Word refresh live under Zotero's control (see [Zotero Citation Roundtrip](zotero-roundtrip.md), which also explains when this command is and is not needed — a bibliography converted from a Zotero-managed DOCX already has the links).

**Requirements shown to the user:**

- Zotero must be running on the same machine as the VS Code window.
- Zotero's local API must be on: in Zotero, *Settings → Advanced → Miscellaneous*, check *"Allow other applications on this computer to communicate with Zotero"*. If it is off, the command reports exactly this setting.
- The bibliography must be plain UTF-8 without a byte-order mark. Other encodings and UTF-8 BOMs are refused before planning or writing because re-encoding them could change unrelated bytes.
- In remote workspaces (Remote SSH, WSL, containers) the command is unavailable, because the extension host's `localhost` is the remote machine, not the desktop running Zotero.

**Flow:**

1. Resolves the bibliography: the active `.bib` file, or the frontmatter `bibliography:` entry of the active Markdown file or the previewed one (falling back to `<name>.bib` beside the Markdown file). Refuses to run while the `.bib` file has unsaved changes.
2. Fetches the available libraries with cancellable progress, then shows a Quick Pick: group libraries first (sorted by name, with item counts), My Library last with a note that its links only work for your own Zotero account.
3. Fetches the selected library's catalog, then the matched items' BibTeX, with a cancellable progress notification.
4. Matches each entry in confidence order: existing Zotero identity, Better BibTeX citation key, DOI, ISBN/PMID, normalized URL, then descriptive metadata. The metadata fallback compares the first normalized word of the title, first author's family or organization name, journal/book title, and year after removing TeX syntax, braces, case, accents, and punctuation. At least three of those four signals must agree, and exactly one Zotero item may qualify; multiple qualifying items are reported as ambiguous rather than guessed.
5. Plans the metadata updates for every matched entry (newly linked and already linked alike): fields whose Zotero value differs are rewritten in place, fields Zotero has that the entry lacks are added, and fields only the `.bib` has are preserved. `file` is never written; `abstract`/`keywords` are updated when present but never added. A value Zotero exports as a bare macro (`month = aug`), a field the entry repeats, or a value whose unmatched escaped braces would become ambiguous when wrapped is skipped and reported.

   An entry whose fields the command would read otherwise than BibTeX, as one with `\{` in a quoted value, which BibTeX counts as a brace, so the value runs on past its `"`, or one with text BibTeX reads as an error and reads none of the entry after, as a field with no comma before it, a word that is no field's, a field with no value, or a no-break space between fields, is not edited, and is reported as a conflict.
6. Shows a confirmation modal stating only the planned writes: how many entries will be linked and how many get metadata updates (and how many fields). Unchanged counts are omitted there as redundant; the no-change notification and per-entry report explain entries that are already in sync, could not be checked, matched more than one item, conflicted, or were not found. Selecting My Library adds a warning that personal links stop refreshing for collaborators — a property of Zotero's personal libraries, not of this extension — and suggests a group library for shared manuscripts.
7. On confirmation, rewrites only the added fields and genuinely changed values; every other byte of the file is unchanged, and a second run plans no further changes. If the file changed on disk while the modal was open, nothing is written.
8. Exports any entries not found in Zotero to `<name>-unmatched.bib` beside the bibliography, each prefixed with a `%` comment naming why it did not match, so they can be imported into Zotero (*File → Import*) for a second round trip.

   Generated exports carry a SHA-256 checksum of their exact content. The command regenerates or deletes an existing export only when that checksum still verifies and the file has no unsaved edits; edited, hand-authored, and older marker-only files are left untouched, and the completion message says so when a new export was needed. The completion message offers **Open Unmatched** when the export was written. Ambiguous and conflicted entries are not exported — their items are already in the library, so importing them again would create duplicates.

A per-entry report (new links, already linked, metadata updates, metadata fields not applied, ambiguous, conflicts, unmatched — each with its reason) is written to the **Manuscript Markdown: Zotero** output channel; the completion message offers **Show Details** to open it.

| Scenario | Message |
|----------|---------|
| Remote workspace | `"Sync Bibliography from Zotero needs Zotero running on the same machine as this window. …"` |
| No manuscript or .bib open | `"Open the Markdown manuscript or its .bib file, then run this command again."` |
| Several previews showing (from a preview) | `"Several Markdown previews are showing: close all but the one whose bibliography to use, or run this command from the Markdown file's editor"` |
| Preview's file unknown (from a preview) | `"Could not tell which file this preview shows. Close any preview opened with Open With, or run this command from the Markdown file's editor"` |
| .bib has unsaved changes | `"<name>.bib" has unsaved changes. Save it, then run this command again.` |
| Unsupported bibliography encoding | `"<name>.bib" is not plain UTF-8 (it has a byte-order mark or bytes in another encoding), so this command cannot edit it without changing unrelated bytes. Nothing was changed.` |
| Zotero not running | `"Could not connect to Zotero. Start Zotero on this computer, then run this command again."` |
| Local API off | `"Zotero is running, but other applications are not allowed to talk to it. In Zotero, open Settings → Advanced → Miscellaneous, …"` |
| Bibliography unparsable | `"Could not safely parse "<name>.bib", so nothing was changed. …"` |
| File changed during confirmation | `"<name>.bib" changed while the command was running, so nothing was written. Run it again.` |

### Push Bibliography to Zotero

Available from the Command Palette, from the toolbar's **Citations & Notes** submenu on Markdown files, and from the [**Bibliography** toolbar menu](#editor-toolbar--bibliography-files) on `.bib` files and in the Markdown preview. Puts the bibliography's entries in a Zotero collection and, in **Add and Update** mode, makes matched items' fields say what the entries say. See [Pushing a Bibliography to Zotero](zotero-roundtrip.md#pushing-a-bibliography-to-zotero) for what is compared and what is never written.

Push changes an existing item only when the entry is tied to it exactly: a stored Zotero link, a citation key stored in Zotero, a DOI, an ISBN or a PMID. An item with no citation key in Zotero and no DOI is found only by title, author and year, and its entry is reported and left alone; give such items a citation key in Zotero (in its Citation Key field: a `Citation Key:` line of Extra alone isn't enough for push), or keep their DOIs.

An entry matched by its citation key, DOI, PMID or ISBN is left alone too, with both items named, when another item with no citation key stored has its title and names, since either may be its item. See [Pushing a Bibliography to Zotero](zotero-roundtrip.md#pushing-a-bibliography-to-zotero).

**Requirements:** Zotero 10 or later, running on the same machine as the VS Code window, with its local API on (as for the sync command). My Library works without a Zotero account. Unavailable in remote workspaces.

**Flow:**

1. Resolves the bibliography as the sync command does, and refuses to run while it has unsaved changes.
2. Asks for the mode: **Add** (the default) or **Add and Update**.
3. Asks for the library, then for the collection, listed by path ("Parent / Child") with its key.
4. Reads the library and plans the push, with a cancellable progress notification.
5. With nothing to push, says so. Otherwise shows a confirmation modal with the counts (to create, to add to the collection, to update, unchanged, skipped) and each planned change, field by field.
6. On **Push**, gets a write key: the one kept in VS Code's secret storage for this Zotero, or a new one, which Zotero asks you to allow in a dialog. A key allowed with **Always Allow** is kept; one allowed with **Allow** is good for one write and isn't kept.
7. Writes in batches of up to 50 items. Each batch is made against the library version the last one left, so a change made in Zotero meanwhile stops the push.

The per-entry report, with each write's outcome, goes to the **Manuscript Markdown: Zotero** output channel; the completion message offers **Show Details**. A write whose answer never came, or that Zotero's answer doesn't mention, is reported as `outcome unknown`; running the push again is safe, since an item it creates is named by its citation key, in a key no other item has, and Zotero refuses a second copy (see [Pushing a Bibliography to Zotero](zotero-roundtrip.md#pushing-a-bibliography-to-zotero)).

| Scenario | Message |
|----------|---------|
| Remote workspace | `"Push Bibliography to Zotero needs Zotero running on the same machine as this window. …"` |
| Library has no collections | `""<library>" has no collections. Create one in Zotero, then run this command again."` |
| Nothing to push | `"Nothing to push. "<collection>": N entries, …"` |
| Access denied in Zotero | `"Some changes were not pushed to Zotero. Access was denied in Zotero, so nothing was written."` |
| Library changed during the push | `"Some changes were not pushed to Zotero. The Zotero library changed while the command was running. Run it again."` |
| Read-only group library | `"Some changes were not pushed to Zotero. Zotero does not let you edit this library. …"` |

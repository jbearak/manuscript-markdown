# Getting Started

Start with a copy of a Word document or a blank file. By the end of Part 1 you’ll have a Word draft with a change your coauthor can accept or reject. You can do this without Git or a terminal.

1. [The essentials](#part-1-the-essentials) · [Install](#installing-the-extension) · [Import or start fresh](#setting-up-a-project-folder) · [Preview](#previewing-markdown) · [Send a draft](#sending-a-word-document)
2. [Make it your own](#part-2-making-it-your-own) · [Fonts](#customizing-fonts) · [Word wrap](#word-wrap) · [Import and export options](#importing-and-exporting)
3. [Go deeper](#part-3-going-deeper) · [Version history](#keeping-a-version-history-with-git) · [Annotation syntax](#annotation-syntax)

Already have a returned draft? [Compare it with the draft you sent](guides/review.md#bring-back-a-reviewers-copy).

---

## Part 1: The Essentials

### Installing VS Code

VS Code is a free text editor from Microsoft. Download it from [code.visualstudio.com](https://code.visualstudio.com) and run the installer.

> Several VS Code forks — such as [Cursor](https://www.cursor.com/), [Google Antigravity](https://antigravity.google/), and [Amazon Kiro](https://kiro.dev/) — also work with this extension. If you already use one of those, you can skip this step.

### Installing the Extension

1. In VS Code, open the Extensions sidebar — click the icon of four squares on the left side, or press `Ctrl+Shift+X` (`Cmd+Shift+X` on Mac)
2. Search for **Manuscript Markdown**
3. Select the result published by **jbearak** and click **Install**

Forks such as Cursor install it the same way, from the [OpenVSX Registry](https://open-vsx.org/extension/jbearak/manuscript-markdown).

If you can't reach either store, download the latest `.vsix` file from the [releases page](https://github.com/jbearak/manuscript-markdown/releases), click the `...` menu at the top of the Extensions sidebar, select **Install from VSIX...**, and choose the file. A `.vsix` install doesn't update itself; repeat these steps for a newer release.

### Setting Up a Project Folder

VS Code can open individual files, but it's designed to work with folders — opening a folder gives you a file explorer and a workspace for your project. Create a folder on your computer for your project, then open it in VS Code: **File > Open Folder**.

There are two ways to start working:

- **From scratch**: In the Explorer sidebar (the file icon at the top-left), click the new-file icon and name your file with a `.md` extension (e.g., `paper.md`).

- **From a Word document**: Copy a `.docx` file into the folder — via Finder on Mac, File Explorer on Windows, or by dragging it into VS Code's Explorer pane. Work from a copy while you learn, and keep the original where it is. Then right-click the `.docx` file in the Explorer sidebar and select **Export to Markdown**. ("Export to Markdown" is how you import a Word document: it writes a `.md` file from the `.docx`.)

  The new `.md` file opens. If the document has Zotero citations, a `.bib` file with the same name opens beside it and takes the focus. **Click the `.md` file's tab before you start typing**, or your edits will go into the bibliography.

  If the import has anything to warn you about, such as tracked formatting changes it had to accept, a notification appears in the bottom-right corner. Read it before you send a revised draft back.

To confirm the extension is working, open your `.md` file: four small icons appear in the top-right corner of the editor, the first of them a pencil.

### Writing in Markdown

Markdown is a way of formatting text using plain characters. Here are the essentials:

#### Headings

```markdown
# Chapter Title
## Section
### Subsection
#### Sub-subsection
```

#### Text formatting

```markdown
**bold text**
_italic text_
*synonym for italic text*
***bold-italic text***
```

#### Paragraphs

Separate paragraphs with a blank line. A single line break within text does not start a new paragraph.

#### Citations

If your sources are already in Zotero, [start with your collection](guides/bibliographies.md#start-with-a-zotero-collection). For a first draft you can [skip ahead to the example](#putting-it-all-together). To try a citation with a ready-made source, use the [paper and bibliography example](guides/research-paper.md#document-structure).

```markdown
[@smith2020]
[@smith2020, p. 20]
[@smith2020; @jones2021]
[e.g., @smith2020; @jones2021]
```

The text after `@` is a *cite key*: the name of an entry in a companion `.bib` file, a standard format for bibliographic data. A citation shows up formatted only when its key is in that file. There are two ways to get one:

- **From an imported Word document**: citations that were live Zotero citations in Word come in as `[@key]` citations, and the `.bib` file created alongside holds their entries. Find a key in the `.md` file and you'll find the matching entry in the `.bib` file. A reference that was typed as ordinary text in Word stays ordinary text.
- **From scratch**: create an empty file named after your manuscript, `paper.bib`, in the same folder. Then, with `paper.md` open, click the book icon in the editor toolbar (the **Bibliography** menu) and choose **Add Journal Article (@article)**. This opens `paper.bib`, adds an empty entry, and puts the cursor on its key. Type a key such as `smith2020`, press `Tab` to move through the fields and fill them in, then cite it in your text as `[@smith2020]`. Save `paper.bib` (`Ctrl+S` / `Cmd+S`); the preview and export read the saved file. To update those entries from your library, see [Sync corrections from Zotero](guides/bibliographies.md#sync-corrections-from-zotero).

#### Putting it all together

If you started with a blank `paper.md`, paste this example. The optional block between the `---` lines is called *frontmatter*. It sets the document title.

```markdown
---
title: Garden survey
---

# Results

We counted **24 visits** to the south garden.

The north garden received *fewer* visits.
```

If you imported a Word file, keep its text and try making one phrase bold. You can [add a working citation](guides/research-paper.md#document-structure) later.

### Saving

Save with **File > Save**, or `Ctrl+S` (`Cmd+S` on Mac). A dot on a file's tab means it has unsaved changes.

### Previewing Markdown

To see your formatted document beside the text you're editing:

1. Click your `.md` file's tab
2. Type `## Methods`, leave a blank line, add a sentence, and save
3. Click the **Open Preview to the Side** icon in the top-right of the editor (it looks like a split pane with a magnifying glass), or press `Ctrl+K V` (`Cmd+K V` on Mac)

The text you typed, `## Methods`, stays in the editor on the left; the preview on the right shows a formatted **Methods** heading. The preview updates as you type, and shows highlights, comments, and tracked changes rendered visually.

- To open the preview as a tab in the same pane instead, `Alt`-click (`Option`-click on Mac) the same preview button, or press `Ctrl+Shift+V` (`Cmd+Shift+V` on Mac)
- Double-click anywhere in the preview to switch back to the editor

### The Editor Toolbar

When a saved `.md` file is open in the normal editor (not a preview or a file comparison), four dropdown menus appear as small icons in the top-right corner of the editor:

1. **Pencil icon** — **Markdown Formatting**: bold, italic, headings, lists, highlight colors, code, links, and table reflow.
2. **Speech-bubble icon** — **Markdown Annotations**: comments, tracked changes (additions, deletions, substitutions), and navigation between changes.
3. **Book icon** — **Bibliography**: sync with Zotero and add entries to the file's `.bib` bibliography.
4. **Document icon** — **Export**: export to Word, export with a template, export to PDF or HTML, and document settings such as the citation style.

The formatting and annotation commands act on the text you've selected: for example, select a phrase, then choose **Markdown Formatting > Bold**. Export and Bibliography commands act on the whole file.

See the [UI reference](ui.md) for the full menu reference.

### Marking Edits for Coauthors

Typing in the editor changes your manuscript directly, as editing in Word with Track Changes off does. To propose an edit your coauthor can accept or reject, mark it:

1. Select a phrase
2. Choose **Markdown Annotations > Substitution** (the speech-bubble icon)
3. Type the replacement text where the cursor lands, before the closing `~~}`

The phrase becomes `{~~old text~>new text~~}`. When you export to Word, it appears as a tracked change: the old text deleted and the new text inserted. **Comment**, **Mark as Addition**, and **Mark as Deletion** in the same menu work the same way, and Word comments and tracked changes in an imported document come in as this markup. See [Annotation Syntax](#annotation-syntax) for what it looks like typed by hand.

### Sending a Word Document

To produce a Word file for a coauthor, click the document icon in the editor toolbar and choose **Export to Word**. It writes a `.docx` with the same name as your `.md` file, beside it. If you started from scratch, open that file, `paper.docx`, in Word and find the sentence you typed.

If a regular `.docx` with that name already exists, the default [export setting](configuration.md#docx-conversion) asks whether to **Replace** it or save under a **New Name**. For a [OneDrive or SharePoint symlink](guides/onedrive-sharepoint.md), the choices are different. Choose **New Name** and call it something like `paper-revised.docx`. Then open the new file in Word and find the sentence you changed.

Export builds the document from the Markdown file. By itself, **Export to Word** takes nothing from an existing `.docx` with the same name. To keep fonts, page numbers or other styling set in Word, choose [**Export to Word with Template**](converter.md#template-support) and pick that file; its text still isn't kept. **If a coauthor has edited the Word file, replacing it discards their edits.** Import their version first (right-click it > **Export to Markdown**). When asked about the existing `.md` file, choose **New Name** and check the [bibliography destination](guides/review.md#shared-bibliographies), and copy their changes into your draft before you export again. If they added citations, also copy the new entries from the `.bib` file the import wrote into your draft's `.bib` file, creating it (as `paper.bib` beside `paper.md`) if your draft has none.

When the draft comes back, follow [Review a draft with a Word coauthor](guides/review.md). If something looks wrong, try [Troubleshooting](README.md#troubleshooting).

---

## Part 2: Making It Your Own

### Customizing Fonts

#### Editor font and size

1. Open Settings: `Ctrl+,` (`Cmd+,` on Mac), or **File > Preferences > Settings** (**Code > Settings > Settings** on Mac)
2. Search for **font family** — set **Editor: Font Family**
3. Search for **font size** — set **Editor: Font Size**

#### Markdown preview font and size

1. In the same Settings screen, search for **markdown preview font**
2. Set **Markdown > Preview: Font Family** and **Markdown > Preview: Font Size**

#### Recommended open-source fonts

Download and install a font on your system first, then type its name directly into the settings field (e.g., type `JetBrains Mono` into the **Editor: Font Family** field, or `Source Serif` into the **Markdown > Preview: Font Family** field).

**For the editor** (monospace):

| Font | Description |
|------|-------------|
| [JetBrains Mono](https://www.jetbrains.com/lp/mono/) | Clean, tall lowercase, excellent readability; optional coding ligatures |
| [IBM Plex Mono](https://github.com/IBM/plex) | Neutral and professional; part of a matched family (Serif, Sans, Mono) |
| [Source Code Pro](https://github.com/adobe-fonts/source-code-pro) | Adobe's workhorse monospace; understated and reliable |

**For the preview** (proportional — serif or sans-serif):

| Font | Description |
|------|-------------|
| [Source Serif](https://github.com/adobe-fonts/source-serif) | Pairs naturally with Source Code Pro; comfortable for long reads |
| [Literata](https://github.com/googlefonts/literata) | Designed for long-form reading (originally for Google Play Books) |
| [IBM Plex Serif](https://github.com/IBM/plex) | Pairs with IBM Plex Mono; polished and contemporary |
| [Inter](https://github.com/rsms/inter) | Sans-serif; very clean on screen, good for UI-like preview feel |

### Word Wrap

The extension enables word wrap for Markdown and BibTeX files by default, so long lines of prose stay visible without horizontal scrolling. To change this globally, open **Settings** (`Ctrl+,` / `Cmd+,`) and search for `editor.wordWrap` — but note that this affects every file type. To change wrapping for Markdown or BibTeX only, type `@lang:markdown editor.wordWrap` (or `@lang:bibtex`) in the Settings search bar, or add a language-specific block to your `settings.json`:

```jsonc
"[markdown]": {
  "editor.wordWrap": "off"
}
```

### Splitting the Editor

You can view two parts of a document (or two different files) side by side:

- Click the **Split Editor** button in the top-right of the editor to split right
- `Alt`-click (`Option`-click on Mac) the same button to split down instead
- Or drag a tab to the side or bottom of the editor area

This is useful when you want to edit the Introduction in one pane and the Discussion in another.

### Jumping Between Headings

The breadcrumb bar at the top of the editor shows your current location in the document. Click any segment to see a list of headings — click one to jump there.

For a list of all headings that stays open, expand **Outline** at the bottom of the Explorer sidebar.

### Importing and Exporting

The converter carries text formatting, headings, citations, equations, tables, highlights, comments, and tracked insertions and deletions between Markdown and Word in both directions. Some things don't survive the trip. For example, Markdown has no syntax for Word's tracked *formatting* changes, such as bold a reviewer added with Track Changes on, so import accepts them and warns you. See [Known Limitations](converter.md#known-limitations).

#### Exporting to Word (Markdown to DOCX)

Three ways:

1. **Editor toolbar**: click the document icon, then choose **Export to Word**
2. **Markdown preview**: click the document icon in the preview's title bar, then choose **Export to Word**
3. **Explorer sidebar**: right-click the `.md` file > **Export to Word**

If a `.docx` with the same name already exists, you choose whether to replace it or save under a new name. Replacing it keeps neither its text nor its styles; see [Sending a Word Document](#sending-a-word-document).

**More Export Options → Export to Word with Template** lets you pick any `.docx` file to take the styles, page setup, headers and footers from, including the one you're replacing.

**Export to PDF**, in the same menus, writes a `.pdf` of the document **Export to Word** would write, laid out as Word would lay it out, so it has about as many pages. **More Export Options → Export to PDF with Template** asks for a template first. See [Export to PDF](converter.md#export-to-pdf).

**Export to HTML** writes the paper as one web page, without comments, to share with readers. See [Export to HTML](converter.md#export-to-html).

A PDF or web page shows tracked changes in color. For a clean copy, choose **More Export Options → Export to PDF with Changes Accepted** or **Export to HTML with Changes Accepted**. See [Export with changes accepted](converter.md#export-with-changes-accepted).

#### Exporting to Markdown (DOCX to Markdown)

Two ways:

1. **Explorer sidebar**: right-click the `.docx` file > **Export to Markdown**
2. **Editor toolbar**: when a `.docx` file is open, click the document icon, then choose **Export to Markdown**

The converted `.md` file opens automatically. If the document contains citations, a companion `.bib` file is also generated and opens in a side-by-side tab. If a `.md` (or `.bib`) file with the same name already exists, you will be prompted to replace, rename, or cancel before any file is written.

Tables come in as pipe tables when they're simple, as grid tables when a pipe table won't do and a grid table fits, and otherwise as HTML tables, the only form that holds merged cells or more than one paragraph in a cell. See [Tables](specification.md#tables) in the Specification.

See the [Converter documentation](converter.md) for full details.

---

## Part 3: Going Deeper

### Keeping a Version History with Git

Git keeps snapshots of your project, called *commits*, so you can see what changed between drafts and get back earlier text. It's optional: everything in Parts 1 and 2 works without it.

#### Installing git

Open the **Source Control** sidebar — click the icon that looks like a branch, or press `Ctrl+Shift+G` (`Control+Shift+G` on Mac). If it says git isn't installed, install it from [git-scm.com](https://git-scm.com/downloads) (on a Mac, accepting the offer to install Apple's command-line developer tools also works), then restart VS Code.

#### Starting a history

1. In the Source Control sidebar, click **Initialize Repository**
2. Optionally, keep Word files out of the history: click the new-file icon in the Explorer sidebar, name the file `.gitignore`, type `*.docx` on the first line, and save

Git compares text files line by line but can't show what changed inside a `.docx`, and committing each revision of a Word file makes the history grow. Ignoring `*.docx` keeps the history small. The cost is that your Word files aren't in it: keep a copy of the original document you imported, and of any `.docx` whose appearance you've set up as a template, somewhere safe.

The folder now has a history, but it holds nothing until your first commit.

#### Committing

1. Save your files
2. In the Source Control sidebar, changed files appear under **Changes** — click the **+** icon next to a file to **stage** it (choose it for the snapshot)
3. Type a short message describing what you changed (e.g., "Draft introduction")
4. Click the **Commit** button (or press `Ctrl+Enter` / `Cmd+Enter`)

**Staging** means choosing which changes to include. **Committing** means saving the snapshot. You can commit as often as you like — each commit is a point you can return to later.

The first time you commit, git may ask who you are. Open a terminal (**Terminal > New Terminal**) and run these two commands with your own name and email, then commit again:

```sh
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
```

Commits are stored in your project folder, on this computer. They are not a backup: if the computer is lost, so is the history. Keep the folder in a backed-up location, or push it to a service such as GitHub.

#### Getting back earlier text

Expand **Timeline** at the bottom of the Explorer sidebar while a file is open. It lists the file's commits; click one to see what that commit changed, and copy back the text you need.

### Understanding the Git Diff View

After making changes, the Source Control sidebar shows modified files. Click a file there to see the **diff view**: the old version on the left and the new version on the right, with changes highlighted.

A few things to know about the diff view:

- To return to the normal editor, click the button whose tooltip reads **Open File** in the top-right of the editor, or simply open the file from the Explorer sidebar. (To switch back to the diff view later, click the **Open Changes** button in the same position.)
- You **can** edit directly in the diff view if you're looking at **unstaged** changes — the right side is editable.
- If the diff view won't let you type, you're looking at a **staged** change. Unstage it first (click the **−** icon in Source Control) or switch to the normal editor.
- The editor toolbar's menus don't appear in the diff view. Return to the normal editor to use them.

The diff view compares two saved versions of a file. It is separate from the tracked changes you mark with the annotation commands, which travel with the text into Word.

### More Markdown Syntax

Beyond the essentials in Part 1, Markdown supports:

```markdown
~~strikethrough~~
<u>underline</u>
[link text](https://example.com)
- bulleted list item
1. numbered list item
> blockquote
`inline code`
```

Fenced code blocks:

````markdown
```
code goes here
```
````

Footnotes:

```markdown
This sentence has a footnote[^1].

[^1]: The footnote text goes here.
```

Tables use pipes and dashes:

```markdown
| Column A | Column B |
|----------|----------|
| cell     | cell     |
```

For more complex tables — multi-paragraph cells, merged rows or columns — use HTML table syntax:

```html
<table>
<tr>
  <td>Column A</td>
  <td>Column B</td>
</tr>
<tr>
  <td>cell</td>
  <td>cell</td>
</tr>
</table>
```

When importing from Word, the converter writes each table as a pipe table where it can, otherwise as a grid table where one fits (see [Grid Tables](specification.md#grid-tables)), and otherwise as HTML, the only form for merged cells and multi-paragraph cells. See the [MDN `<table>` reference](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/table) for the full set of table elements.

See the [Specification](specification.md) for the full reference.

### Annotation Syntax

The annotation commands insert CriticMarkup — here's what the raw syntax looks like:

| Annotation | Syntax |
|------------|--------|
| Addition | `{++new text++}` |
| Deletion | `{--removed text--}` |
| Substitution | `{~~old text~>new text~~}` |
| Comment | `{>>comment text<<}` |
| Highlight | `{==highlighted text==}` |

A comment right after highlighted text, as `{==this phrase==}{>>comment text<<}`, is a comment on that text, as a Word comment on a selection is.

You can type these directly instead of using the toolbar menus. See the [CriticMarkup documentation](criticmarkup.md) for full details.

### Right-Click Menus

Right-click inside the editor to see **Markdown Formatting** and **Markdown Annotations** submenus — these contain the same commands as the toolbar.

Right-click files in the Explorer sidebar for import/export commands (**Export to Markdown** for `.docx` files, **Export to Word** for `.md` files).

### AI-Assisted Editing

Because your manuscript lives in plain text, AI coding assistants — such as [Claude Code](https://claude.ai/code), [Codex](https://openai.com/codex), [GitHub Copilot](https://github.com/features/copilot), or similar tools — can read everything in your project folder: the manuscript text, the `.bib` file, and, if you use git, the revision history. You can ask one to check that every cite key has an entry in the `.bib` file, to write a BibTeX entry from a reference you paste in or a screenshot of a reference page, or to suggest edits as tracked changes in CriticMarkup so you can accept or reject each one.

---

## Next Steps

Now that you know the basics, explore our specific guides:

- [Writing Research Papers](guides/research-paper.md): Learn about citations, bibliographies, equations, and metadata.
- [Writing Technical Documentation](guides/documentation.md): Learn about code blocks, tables, and team review workflows.

# DOCX Converter

## Usage

| To do this | In VS Code | Result |
| --- | --- | --- |
| Import a Word file | Right-click `paper.docx` in Explorer → **Export to Markdown** | `paper.md` and, if the file contains bibliography data, `paper.bib` |
| Send an editable draft | Open `paper.md` → **Export → Export to Word** | `paper.docx` with Word comments and revisions |
| Use a journal’s layout, or keep one set in Word | **Export → More Export Options → Export to Word with Template** → choose a `.docx` | Your manuscript with the [template’s styles and page setup](#template-support) |
| Check pagination | **Export → Export to PDF** | `paper.pdf` without writing a Word file |
| Share a clean copy | **Export → More Export Options → Export to PDF with Changes Accepted**, or to HTML | `paper.pdf` or `paper.html`, [without the markup](#export-with-changes-accepted) |
| Share a web page | **Export → Export to HTML** | `paper.html`, [one file](#export-to-html) that opens in any browser |

The [CLI](cli.md) offers the same conversion directions. For a paper in sections, export [the parent file](guides/research-paper.md#writing-a-paper-in-separate-files).

**Keep the reviewer’s file.** Export builds the Word document from the Markdown, and never keeps edits made in a Word file it replaces. That file's styles, headers and footers go too, unless you [choose it as the template](#template-support), which keeps those but not its edits. Choose **New Name** when prompted, or [import and compare the reviewer’s copy](guides/review.md#bring-back-a-reviewers-copy) first.

## What to check after conversion

| In the original | What to look for |
| --- | --- |
| Tracked insertions and deletions | [CriticMarkup](criticmarkup.md) in Markdown and revisions in Word. Formatting revisions are accepted on import with a warning. |
| Comments on part of a code span | The [whole span](#comment-boundary-expansion-in-code-runs) may be marked. |
| Live Zotero citations | Check the [keys and identity fields](zotero-roundtrip.md#bibtex-and-zotero-identity) in the companion bibliography. Typed citations stay ordinary text. |
| Tables linked to external data | Import restores the [directive](embedded-tables.md#round-trip-behavior). Transfer corrections to the source file before exporting again. |
| A PDF proof | [Tracked edits are visible](#export-to-pdf) unless you [accept them](#export-with-changes-accepted), and comments are omitted. Check font warnings and page breaks. |

[Known limitations](#known-limitations) · [Equations](#latex-equations) · [Images](#images) · [Cross-references](#cross-references) · [Citation keys](#citation-key-formats) · [Word settings](#yaml-frontmatter)

## What a round trip changes

Export a paper to Word and import that file with nothing changed in it, and every file comes back exactly as it was: the paper, its sections and its bibliography. Git shows no change. That holds however often someone opens and saves it in Word, under its own name or another.

If a coauthor edits the Word file, Git shows their edits. A paragraph where they changed one word keeps its line breaks and the rest of its Markdown. That includes what Word has no place for, such as where your lines end, `*` or `-` for a bullet, `_` or `*` for italics, the spacing of a table's columns, and `\widehat` rather than `\hat`.

To do this, export puts a hidden bookmark in the Word file, as `_MdLayout0_1`, beside each equation, and each paragraph, table row, link or citation that import would otherwise write another way, and says what each means in a custom property, `MANUSCRIPT_LAYOUT`. Word doesn't show either, and a bookmark goes wherever its text does. They say how your Markdown is written, and don't repeat your sentences. They do hold what Word gets nothing of, such as a note that nothing refers to, so someone who looks inside the file can find it.

Some Word files come back in import's own style, which can make a large difference in Git:

- One exported by an earlier version, which has no such bookmarks.
- One saved by a program that drops them.

A few rare forms change even where nobody edited the file. The spaces that center text in a grid table's cell don't come back. Neither does a file whose line ends are a mix of Windows' and others', or a control character, which a Word file can't hold. In a few places import adds a backslash that Markdown doesn't need, as in `> [!NOTE] \- text`. A tag left open, as `<sub>` with no `</sub>`, comes back closed, and a tracked change inside another change or a `==highlight==` can come back beside it.

### Files saved in Word

Word rewrites much of a file when it saves one, even with no edits: it writes links to files from the disk's root, makes equations in headings bold, drops left alignment, and joins two tracked changes with nothing between them. Word for the web also drops the spaces in equations. Import puts these back where nobody edited them. But an equation with a [credited change](criticmarkup.md#change-attribution) in it stays without the spaces.

**Papers exported by 2.3.1 or earlier**: once someone edits certain captions or notes in Word for the web, or since 2.3.0 also certain paragraphs, headings, list items or table cells, it saves their text twice, the edited before the old, though it shows it once: `34` edited to `345` comes back as `34534`. Check such a paper, its numbers above all, and export it again with a later version before you send it out.

Some things Word can't keep:

- **Comments in notes**: Word can't hold a comment in a footnote or an endnote. Export warns, and keeps it hidden in the Word file, so your coauthors don't see it but import brings it back, where its text now is. To show it to them, put it on the text that has the note.
- **Notes in notes**: Word can't hold a note in a note either. Export warns, and where only other notes refer to a note, your coauthors see the reference as text, as `[^2]`, and not the note. Import brings both back, unless they change that text.
- **Links to files**: Word writes the whole path of a linked file, and import puts back yours. It tells yours from one someone changed by the folder most of them are in. So in a paper with only one such link, it keeps yours where someone points that at a file of the same name in another folder. Where as many links are in another folder as in yours, as when someone changes one of two, both come back with the whole path.
- **Comments on deleted text**: when someone deletes all the text a comment is on, Word deletes the comment too.
- **Two comments on the same words**: they can come back in the other order, as `{#2}{#1}rates{/1}{/2}` for `{#1}{#2}rates{/1}{/2}`.
- **Lists that start at 0, with a template**: once someone has saved the file in Word twice, they start at 1, in Word too.
- **Equations in a link in a note**: once someone has saved the file in Word twice, their letters are upright, so `$x$` comes back as `$\mathrm{x}$`.
- **A first paragraph that starts with a comment on nothing**: once someone has saved the file in Word twice, import no longer knows how you wrote its line breaks, so two spaces at a line's end come back as a `\`.

### Files saved in LibreOffice

LibreOffice rewrites much of a Word file when it saves one, even with no edits: it renumbers comments, drops the bold, spacing and alignment of equations, changes how links are written and leaves citations out of the tracked changes they're in. Import puts these back where nobody edited them, so a paper that someone opens and saves in LibreOffice comes back as it was, and one they edit comes back with their edits.

Some things it loses for good:

- **Notes after the first**: a table that ends one comes back without its label, and one that starts one as the text of its first cell.
- **Notes after the first, in some languages**: LibreOffice renames the bookmarks in these notes each time it opens a file. In Italian, Catalan, Galician, Occitan and Slovenian, the names no longer say what they did once someone has opened and saved the file several times, and in Greek once they have at all. Import then can't tell how the paper wrote some of what's in the notes, as the spaces in `$x  +  y$` or the label in `[a link][label]`, or, where someone also added, copied or moved a note, which note is which.
- **Copied notes**: a copy of a note that someone pastes right before the note itself can take its label, and what refers to it, once someone has opened and saved the file there several times.
- **Comments that end a note**: text someone types right after one comes back in the comment's range.
- **Comments that end in or right before a deletion**: when LibreOffice opens a file it saved before, it shows all the text of such a comment as deleted, and saves it so.
- **A rule or a display equation right before a change of page orientation**: when LibreOffice opens a file it saved before, it drops the rule, and joins the equation to the paragraph after it.
- **Paragraphs that start with a comment on nothing**: it drops the bookmark that says how many blank lines are above one, so it comes back with one.
- **Inserted paragraphs**: two in a row, each a change of its own by the same person at the same time, come back as one change. One that ends the paper, or is right before a table, comes back as text inserted in a paragraph, as `# {++New++}` for `{++# New++}`.
- **Equations**: LibreOffice can't hold a few, as `\underset{x}{\max}` or `<x>`, and they come back as it shows them. So does one someone edits there, without its bold, spacing and alignment. An edit of those alone, of how letters are styled, as in `\mathcal{F}`, of a `\bigcup` or `\bigcap`, or of a box, a strike or a phantom, isn't seen, and neither a highlight on an equation nor a tracked change in one comes back. A new equation that looks like one deleted before it in its paragraph can come back with that one's bold. A table column that holds only equations comes back as left-aligned, `:---`, once LibreOffice has saved the file twice, and aligning left a single cell that holds only an equation isn't seen.
- **Equations in tracked changes**: LibreOffice doesn't track equations. One beside other text of its change comes back in the change. One alone in it, or in a paragraph of its own, comes back outside it.
- **Links**: one to an address that starts with `/`, as `/docs/data.md`, or to the paper's own folder, as `./`, comes back written from the Word file's folder where the file has moved since LibreOffice saved it, and one that starts with `//` comes back without its site. One someone cuts and pastes elsewhere comes back without its title. When someone deletes all of a link's text, or types other text over it, LibreOffice makes a link of what's after it. Import takes that out of the link, but not once someone has opened and saved the file in LibreOffice again. Deleting a link that touches the next one, with no space between them, can give that one its address.
- **Comments in the middle of a link's text**: once someone has opened and saved the file three times, the words after the comment aren't in the link any more.
- **Comments with IDs on the same words**: LibreOffice always puts one inside the other, so `{#1}{#2}text{/1}{/2}` comes back as `{#2}{#1}text{/1}{/2}`.
- **Line ends in comments**: one in a comment's text comes back as a blank line.
- **Comments by one person in one minute**, or with no name or date: where someone deletes one, and edits another or leaves one with the same words, that one can come back without its ID, or written as the deleted one was, as with that one's.
- **Pictures used more than once**: when someone deletes the first of them, the others come back with a file name of their own and their size in pixels.

## Round-Trip Features

The converter supports DOCX → Markdown → DOCX round-tripping. The following features are preserved in both directions:

- **[Markdown sections](specification.md#including-markdown-files)** — Export inserts each section as editable content. Hidden bookmarks mark its start and end, and `MANUSCRIPT_MARKDOWN_EMBEDS` custom properties preserve each directive and its note labels. Import restores the directives and saves the edited section bodies separately. If a section file exists, import chooses a new filename and updates the corresponding directive. Missing or mismatched markers leave the text inline with a warning. Versions up to 2.3.1 marked them with hidden text, `<!-- mm-section-… -->`, which Word for the web shows. Import still reads it, and exporting the paper again leaves it out.
- **Title**: `title:` frontmatter ↔ Word `Title`-styled paragraphs (multiple entries supported).

  A title line's additions, deletions and substitutions, as `title: A {++new++} {~~draft~>final~~} title`, are Word's tracked changes in its paragraph, and import writes a Title paragraph's tracked changes back so. The title takes no other markup, so its other text, and an opener with no closer, stay text as they are.

  A comment on the title's text can't go in the frontmatter, so import writes it, with its replies, as a comment on nothing in a paragraph of its own right after the frontmatter, as `{>>@Ann (2024-01-01 10:00) | Which journal?<<}`. Export writes a first paragraph of comments on nothing alone, right after a title, at the end of the title's last paragraph, so the comments go back on the title, though on its end rather than the words they were on.

  Import treats a comment in an empty paragraph before the title, as on a reviewed cover sheet, as one of the title's comments, first among them, rather than reading the title as body text. After such a comment, a Title paragraph that holds more than text, as an equation, a note's reference or a picture, stays in the body whole with the comment before it, as a title line holds text alone.
- **Author**: `author:` frontmatter ↔ `dc:creator` in Document Properties (omitted if blank)
- **Text formatting**: Markdown syntax ↔ Word run formatting (bold, italic, underline, strikethrough, superscript, subscript, inline code)
- **Headings**: `#`–`######` Markdown headings ↔ Word heading styles (H1 through H6).

  Import knows a heading style, and the Title, Quote and Intense Quote styles, by the name styles.xml gives it, which Word keeps in English, where its ID is another: Word in another language gives a built-in style an ID from the name it shows, as `berschrift1` for German's Überschrift 1. It finds the Normal, heading and Title styles whose fonts it reads by name too, as Normal is `Standard` in German, and by an ID that differs only in case, as `heading1`, as Word matches style IDs.

  Only paragraph styles count, as a paragraph takes no other: a character style whose ID is a built-in style's, as `Normal`, is neither that style nor keeps import from finding it by name, and the same holds for the table paragraph and code block styles whose fonts import reads. A custom style's font is read from the style of its ID whatever its type, as a custom style can be a character style. A paragraph's alignment and list numbering still come from its style under the document's own ID, as Word reads them.
- **Lists**: Markdown list syntax ↔ Word numbering (bulleted and numbered with nesting).

  Import reads a paragraph's list from its `w:numPr` or its paragraph style's, as Word's List Bullet and List Number styles give theirs. Where neither gives a `w:ilvl`, the paragraph is at the level linked to its style (a level's `w:pStyle`), or else at level 0. The paragraph's own `w:numId` and `w:ilvl` come before its style's, each by itself, and a `w:numId` of 0 takes the style's list away.

  A paragraph with no style has the default paragraph style's, which can be a style with no `w:type`, as that's a paragraph style, and Word numbers no paragraph its style puts at a level linked to another style (a level's `w:pStyle`). A list that links to a list style (`w:numStyleLink`), as Word's multilevel lists do, has the levels of the style's definition, and counts apart from the style's other lists. An instance's level override (`w:lvlOverride`) can make its level bullets or numbers, or link it to another paragraph style, for that instance alone.

  A paragraph at a level Word shows no number for (`w:numFmt` none) is a paragraph of the list item above it, or a plain paragraph where no item is above it. It ends the items under that one even when it's empty, or every item where none is above it, and import writes nothing for it. The lists of the items it doesn't end go on, numbered as Word numbers them. Of empty paragraphs in a row, the one at the shallowest such level ends the most.

  Import drops the level's `w:lvlText`, as for any level. Word still counts the paragraph, so the levels under it start over after it.

  Import writes the number Word shows for each numbered item. Word counts the numbering instances (`w:num`) of one abstract numbering as one list. An instance's start override starts that list over at the instance's first paragraph only, and a level override with nothing in it starts its level at 0, as Word reads one. A level starts over after a higher one, or as its `w:lvlRestart` says, and a level a list starts under counts as used. Where Word starts a list over and Markdown would go on, import writes `<!-- -->` between them.

  Export gives each numbered list after the first an instance of its own, which starts over only its own level. The first list uses the instance numbers take (see the numbering part below), and the first sublist of a numbered item stays in its parent's instance, only where Word would number them as the Markdown does: from the template's `w:start` for the level (0 where it has none) or that instance's start override, and starting over after the parent as the level's `w:lvlRestart` has it, and where the template's styles number no paragraphs in the same count.

  A `w:start` or `w:lvlRestart` in an instance's level override, in a `w:lvl` there, counts on neither side, as Word ignores both ([MS-OI29500] 2.1.292 b and 2.1.282 b), though ECMA-376 has the `w:lvl` replace the level. A numbered list after bullets in the same count, where a template's bullets take an instance of the numbers' abstract numbering, gets its own start too, as the bullets moved the count on.

  A blank line before an item, between items or before a sublist, makes a Markdown list loose, its items' text paragraphs, and Word has nothing for it, so export records the items that had one (`MANUSCRIPT_LIST_BLANK_LINES`), by their place among the items of their top-level list, and import writes one blank line before each. More than one blank line there makes the list loose as one does, and comes back as one.

  A blank line before a list that starts right after another at its level or deeper, as at another bullet or delimiter, makes neither loose. At the top level, export doesn't record it, as Word can have the two as one list. In an item, it makes the item's list loose, and export records it where import writes the two lists apart, as lists of two types, or of numbers, which Word starts over. Two lists of bullets in an item are one list in Word, so the item's list comes back tight.

  Both sides count lists as import reads them from Word: lists with only a style fence between them are one, as export writes no paragraph for the fence, and the empty paragraphs export writes after a quote in a list item, where the list doesn't go on, end one. Import counts as items neither a heading, code block or title Word numbers, which it writes as that, nor a paragraph that only its style numbers, as export gives each item numbering of its own, and either ends a list.

  Where a template's styles number paragraphs, or put them at a list level Word shows no number for, Word's numbering decides the lists import reads: a paragraph or quote in an item that the template numbers ends one, a bulleted task item, which takes no numbering of its own, is an item of the list the default style numbers paragraphs in, at that list's level and of its type, and where Word starts that numbering over, as at the first paragraph of an instance with a start override, import reads a list of its own.

  Export can't tell all of that from the paragraphs it has written so far, so with such a template, it marks each item's paragraph with a `w14:paraId`, as it gives every paragraph one, reads the finished document back with import's reading of it, from the same inputs as import (its citations, comments, numbering, relationships, custom styles, the records of its sections and of its quotes' places in lists, any of which can make an item or decide what one is), records each item by the list and place import finds it in, and then writes the custom properties again with those records. The list indent overrides (`MANUSCRIPT_LIST_INDENT_OVERRIDES`) count lists the same way.

  A directive right after a list ends it in Markdown, but export writes nothing for one, so where the list after it is of the same type, as with two lists of bullets, Word has one. A style block's fences, which Word gets no paragraph for either, can go between the list and the directive or between the directive and the next item, at the top level or in the last item, and import writes the directive after a fence.

  Export records such a directive in `MANUSCRIPT_LIST_ITEM_INDENT_OVERRIDES`, by the block and the place in it of the item after it, and import writes it back before that item, after a blank line where the source had one before or after the directive. Where Word starts numbers over after one, the directive keeps the lists apart, and import writes no `<!-- -->` there.

  Where Word has that item in a sublist, as a template's style can number a task item at a lower level, import writes no directive, as one before a nested item would go in the item above it, where export drops it as a directive in an item. The same goes for a list block whose first item is nested.
- **Horizontal rules**: `---`, `***` or `___` ↔ an empty paragraph with a bottom border. Import writes every rule as `---`
- **Task lists**: `- [ ]` / `- [x]` parsed as semantic task items in Markdown and exported to deterministic DOCX list output with checkbox prefixes (`☐`/`☒`)
- **Comments**: non-overlapping comments use CriticMarkup `{==highlighted text==}{>>@author | comment<<}` format; overlapping comments use non-inline ID-based syntax (`{#1}highlighted text{/1}{#1>>@alice | comment<<}`) — see [Specification](specification.md#overlapping-comments)
- **Track changes**: CriticMarkup `{++...++}` and `{--...--}` ↔ Word revisions (`w:ins`/`w:del`).

  A table row whose cells' text is all in insertions, or all in deletions, as `| {++c++} | {++d++} |`, is a row Word tracks as inserted or deleted, so accepting or rejecting the change takes or keeps the whole row, not just its text; import writes a row Word tracks so with each cell's text in the change, whether or not Word tracked the text's runs too.

  A comment on the text, as `{=={++c++}==}{>>note<<}`, leaves it in the change, and a change in a deletion, as `{--{++c++}--}`, is deleted text, as export writes it and import reads it back, `{--c--}`. Export goes by what Word shows of the row's cells as it writes them: text but whitespace, images, symbols, notes' references, and an equation's text or the characters its structure draws, each in the innermost change it's in.

  A row with something it shows outside the change, or in both kinds, as `{++a {--c--}++}`, whose `c` Word shows deleted, or where nothing in the change shows, as `{++++}`, a comment alone, an empty equation, as `$ $` or `$\left.\right.$`, or an image export can't embed, which it hides in the text, is changes to its cells' text alone, and an inserted or deleted row with no text, which Markdown has nothing to mark, comes back as a plain row, as does one of a table import writes as HTML, as one with merged cells or a font no directive can hold, with its text untracked, as an HTML table's cells hold CriticMarkup only for a paragraph's tracked mark.

  A paragraph break Word tracks, as a paragraph mark's revision, is a blank line inside the span. In a table's cell, whose paragraphs only an HTML table holds, the span's opener ends the paragraph's `<p>` and its closer starts the next one's, as `<p>a{++</p><p>++}b</p>`.

  Where the block after it can't take the text before it, as a list item, a heading, a thematic break, a table, a section's fence, as `<!-- landscape -->`, or a paragraph out of the quote or custom style block, or there's none, as after the last paragraph of the document or a note, import writes it as a span of the blank line alone at the end of its paragraph, which export reads back as that paragraph's tracked mark.

  An empty paragraph's tracked mark is a span of the blank line alone at the start of the next paragraph's text, or, before a block that can't take text, alone in a paragraph of its own, and the marks of empty paragraphs after it that the same revision tracks are more blank lines in that span. That span stays apart from a span with text before it, even in the same revision, as `{++A\n\n++}{++\n\n++}B`. Export ends a paragraph at each blank line of a span of blank lines alone, with the span's mark, an empty one where no text comes before it, but none at a blank line at the edge of a span with text in it.

  A heading's tracked mark is a blank line in a span after its text, with the text of a body paragraph after it on the line after, or, for a heading all in the change, the heading's marker in the span, as `{++# Heading++}`. A change of one author and time over text and images is one span on import, as `{++see ![a](a.png)++}`.

  Word's tracked formatting changes, as bold a reviewer added with Track Changes on or a paragraph they centered, have no CriticMarkup syntax. Import accepts them, so the Markdown shows the new formatting, and warns with their count, as `Accepted 3 tracked formatting changes by Alice; Markdown has no syntax for them, so the text shows their new formatting.`, naming up to three authors. It counts each change Word records in the body, the notes and the comments, one in a deleted or inserted run once, but not one in a text box, which import doesn't read, nor one to the last section's properties or to a style, which export keeps when the document is its template.
- **Citations**: Zotero field codes ↔ Pandoc `[@key]` syntax with BibTeX export.

  On import, `ZOTERO_BIBL` field codes are detected and omitted (bibliography is regenerated on export), and a field before the end of the document's body becomes a `<!-- references -->` marker.

  On export, bibliography is automatically generated as a `ZOTERO_BIBL` field for cited entries, at the marker (`<!-- references -->` or `<!-- bibliography -->`) or else appended at the end. A marker with no entries to list, as without a `.bib` file, still gets the field, empty and in a hidden paragraph, so it comes back on import, unless it ends the document, or only footnote or endnote definitions follow it, where the bibliography goes anyway (see [Specification](specification.md#bibliography-placement)). If no `csl` style is specified, a nonempty bibliography uses bundled APA formatting.

  A [grouped citation](zotero-roundtrip.md#editing-citations-in-markdown) can combine entries with and without Zotero identities. The citation style formats them together. Missing keys appear inline as `@citekey` with a post-bibliography note.
- **Zotero document preferences**: CSL style, locale, and note type round-tripped between YAML frontmatter (`csl`, `locale`, `zotero-notes`) and `docProps/custom.xml` (`ZOTERO_PREF_*` properties)
- **Math**: OMML equations ↔ LaTeX (`$inline$`, `$$display$$`, and bare `\begin{env}...\end{env}`)
- **Hyperlinks**: Markdown links ↔ Word hyperlinks (with proper escaping). Import reads a `HYPERLINK` field, which some documents hold for a link, as a link too, and a hyperlink's location in its target, a `w:anchor` or the field's `\l`, as its URL's fragment, as in `https://example.com/page#part-2`. It reads the field's address as Word writes it, quoted or not, with each `\\` a backslash, as in `C:\\Docs\\a.docx`. A link to a bookmark in the document alone imports as its text.
- **Autolink literals**: bare URLs (e.g., `https://example.com`) are linkified during Markdown parsing and exported as hyperlinks. A URL that is plain text in Word imports as `https\://example.com`, which stays plain text.

  A Word hyperlink whose text is its URL or email address imports bare where linkify reads it back as that link, and as `[https\://example.com](https://example.com)` where the text next to it would join it, as in `https://example.com/a**b**`, or next to whitespace written as a reference, as at a paragraph's edge, in `https://example.com/a&nbsp;`, or before a line break in a grid table's cell, or before spaces or tabs that end a line, as at a tracked paragraph break, or where it ends in a backslash with anything but a space or a tab after, or where linkify would show it otherwise, as it decodes `%20`
- **Link targets**: import escapes a backslash in a link's target before punctuation or at its end, and an `&` that starts a character reference, as Markdown would read them as an escape and a reference, so a UNC path's `\\server` comes back as `\\\server`. A target that starts with `<` goes in `<>`, with its own `<` and `>` escaped. Export encodes the characters a URL can't hold, as `%5C` for a backslash and `%20` for a space, as it does in any link
- **Text that reads as Markdown**: import puts a backslash before each character of Word's text that Markdown would take for syntax, and only there, so the text exports as it was. That covers emphasis (`\_a\_`), code, math, links, notes, highlights, strikethrough, CriticMarkup, HTML comments, character references (`\&amp;`), a backslash before punctuation, and, at the start of a line, headings, lists, quotes, thematic breaks, task boxes and alert markers (`\# Note`, `1\. Item`, `\[ ] a`).

  Brackets around a citation key, as in `[see @key]`, stay a citation where export knows the key: one the document cites, one in its bibliography, or one whose missing citation data export noted at the document's end. Export writes a citation it can't write as a field as that text, as for a missing key or a deleted citation. Brackets around any other key are escaped, as `\[@key]`, so they stay text, with no note of a missing key, but not in a note or a deletion, where export notes no missing key, so brackets around any key stay a citation
- **Highlights**: colored highlights ↔ `==text=={color}` syntax
- **Blockquotes**: `> quoted text` ↔ Word GitHub Blockquote, Quote or Intense Quote paragraph style (with nesting). `blockquote-style` picks the style, and import sets it from the style of a Word document's quotes (see [YAML Frontmatter](#yaml-frontmatter)). A quote in a list item is indented by the item's indent and a step for each level, and import reads a quote in the deepest open item its indent fits.

  A quote right after a sublist, in the item above it or in no list, has the indent of one with fewer levels in the sublist, so export records where it is (`MANUSCRIPT_BLOCKQUOTE_LIST_LEVELS`), with a hash of the start of its text, past an alert's label, from its first paragraph with any, its number of paragraphs, the number of quotes with both, and its place among them, and import finds the quote by those, not by its place among all quotes, and puts it there unless Word moved it, changed the start of its text or its number of paragraphs, or added or removed a quote with the same start and number of paragraphs, and reads it by its indent then.

  Export records the blank lines before and after each quote, and between two quotes, in the source, where each step that preprocesses the Markdown, taking out the frontmatter, notes' definitions and the notes of missing citations, trimming the blank lines at the end, writing grid tables, embeds and LaTeX environments, formatting tables' numbers, which can write a cell on fewer lines, putting a blank line in after a quote with none, or joining a CriticMarkup span's lines, says it wrote each quote's lines from, so no other block's text, as a code block's or a LaTeX environment's, can stand for a quote's, and a quote keeps its lines where a step took out the lines before it or wrote the line end after it.

  A line a step took out right after a quote, as a note's definition, stands there as a line of text, as in the source. The source's lines give only how a quote is laid out, its blank lines and markers: whether an alert's marker's line holds text is read from the text export parses, where a comment's body over lines is on one. Import writes them back, with an alert's marker on its line with text or alone as it was (`MANUSCRIPT_BLOCKQUOTE_ALERT_STYLE`).

  It finds each quote's records by the quote's kind, its number of paragraphs and the hash of its start, which export records too (`MANUSCRIPT_BLOCKQUOTE_IDENTITIES`), not by its place among all quotes, so they stay with it where Word added, took out or moved a quote before it.

  Between two quotes Word put side by side that export didn't, and around a quote Word added, it writes the blank lines Word's empty paragraphs give, with at least one before a quote after other text. Where something it doesn't write stood between two quotes, as a style block of quotes alone, whose quotes keep their own style, or a block a list item drops, it writes the blank lines that were before the second quote, or, with none, the quotes as two with nothing between them.

  The blank lines after a quote right before a fence are the fence's, and not those of the paragraph or item after the fence, and the first paragraph after a quote in a list item takes them. A paragraph after the list goes at least a blank line after such a quote, which it would go on otherwise.
- **Style blocks**: `<!-- style: name -->` ... `<!-- /style -->` ↔ the paragraphs and list items between the fences in the style's Word paragraph style (`MsCustom` and the name).

  A heading, a quote, a code block, a table or a thematic break in a block at the top level keeps its own style, so import can't tell it from one outside the block by its style. Export records (`MANUSCRIPT_STYLE_BLOCK_EDGES`), for each block Word has a paragraph of, how many such blocks it starts with before its first paragraph in its style, and ends with after its last, and whether it has such blocks between its paragraphs.

  Import keeps a run of such blocks between two of a block's paragraphs in the block where the block has them, and places the rest of a run by those counts: the block before the run keeps as many as it ended with, the block after the run starts with as many as it started with, and the rest are in no block. Where export recorded nothing, a run ends the block it's in, and is in no block, as before.

  Export records nothing more past a place where import would count the blocks apart from it: a block of only such blocks, which Word has no paragraph of and which so loses its fences, a section break in a block, as at a section's fence or around a table in a section of its own, or the bibliography's place in a block, which import closes the block at, an alert whose lead paragraph export leaves out with its label, and a block with such blocks between its paragraphs that ends where another of its style starts after only such blocks, whose runs import can't tell apart.

  Export writes an empty paragraph between two code blocks with only fences between them, as between two in a row, which Word would join. Where a template's default style numbers paragraphs, that empty paragraph has no numbering of its own, as the one after a code block or a quote and the one between two tables have, so Word doesn't number it and import doesn't read it as an empty list item.
- **Alert callout labels**: GitHub-style alert callouts show their type label by default in preview and DOCX output. Set `callout-labels: false` in YAML frontmatter to omit the visible label row while preserving the callout body, type, colors, border, and other styling. Explicit `true` and `false` values round-trip through the `MANUSCRIPT_CALLOUT_LABELS` custom property in `docProps/custom.xml`. With the label hidden, Word has no paragraph for a marker that's a paragraph of its own, as in `> [!NOTE]`, then `>` and the alert's text, where it shows the label's paragraph. Export records those alerts in the `MANUSCRIPT_BLOCKQUOTE_ALERT_MARKER_ALONE_*` custom properties, and import writes the line of `>` back after the marker.
- **Tables**: DOCX→Markdown import uses a fallback cascade: pipe tables → grid tables → HTML tables. Pipe tables are preferred for simple single-paragraph cells within `pipeTableMaxLineWidth`, where the first row is the table's one header row. A Word table's header rows are those Word repeats at the top of each page, and, with Header Row on, its first row, unless the table's style has no formatting for a header row and nothing in the row is bold.

  Word turns Header Row on for each table it inserts, whose Table Grid has none, so such a table with a plain first row comes in as a grid table without a header row; grid tables handle wider content within `gridTableMaxLineWidth`, with each line break in a cell as a line of it, and the spaces and tabs a line starts with, which would be its padding, as character references, `&#32;b`, before a comment too, as a cell's line starts no HTML block, but not the whitespace a comment's hidden run holds outside the comment, which Word hides, and which import leaves out on a line after a break, as in a pipe table's cell, though a line in a comment, which can't hold references, keeps its own spaces and tabs after the padding, and the backslash it may end in, which isn't a line break's; HTML tables are the final fallback and the only format supporting `colspan`/`rowspan` and cells of more than one paragraph, which a grid table would write as lines that export reads as one paragraph with line breaks.

  When a stored format exists (from a previous round-trip via `MANUSCRIPT_TABLE_FORMATS` custom property, found, as each table's other settings are, by the table export wrote that it is, from each one's first row and text in `MANUSCRIPT_TABLE_IDENTITIES`, so a table Word adds takes none), that format is used directly without width limits to preserve fidelity (`'pipe'` → pipe → HTML; `'grid'` → grid → HTML; `'html'` → HTML).

  A table stored as HTML whose cells now hold what an HTML cell can't, such as a comment, a tracked change or a citation, falls back as if it had no stored format, unless it has merged cells. Such a table, whose cells HTML can't hold, is a grid table of any width before it is HTML, even with a line width of 0, so its cells keep their content, though not a cell's own alignment, unless a cell holds more than one paragraph.

  Import writes an HTML table's cells as HTML: formatting as tags, whitespace HTML would collapse or drop as character references, as a space at the end of a paragraph, `<p>a&#32;</p>`, and each paragraph as a `<p>`.

  Alignment, from `:` in a pipe or grid table's separator or a cell's `align`, goes to Word as its paragraphs' alignment, and back as the column's, where its cells share one, or in an HTML table the cell's. Both `pipeTableMaxLineWidth` and `gridTableMaxLineWidth` are configurable via frontmatter, CLI, VS Code settings, and DOCX custom properties (default: 120; set to 0 to skip that format).

  Markdown→DOCX export accepts pipe tables, grid tables, and HTML tables (with `colspan` and `rowspan` support). It writes an empty paragraph between two tables with nothing else between them, as two tables after a blank line or in one HTML block, which Word would join into one table, in the body and in a note, and import reads an empty paragraph alone between two tables as nothing, so two tables of one HTML block stay in it.

  Table directives such as `<!-- embed: data.csv -->` and `<!-- include: table.md tables-only=true -->` expand into full tables on export; the original directive is stored as a `MANUSCRIPT_EMBED_DIRECTIVES` custom property so that re-importing the DOCX recovers the embed reference. See [Embedded Tables](embedded-tables.md)
- **Code blocks**: fenced code blocks (`` ``` ``) ↔ Word "Code Block" paragraph style. Language annotations (e.g., `` ```stata ``) preserved via `MANUSCRIPT_CODE_BLOCK_LANGS` custom property, and a note's by `MANUSCRIPT_NOTE_CODE_BLOCKS`, which gives the index of each note's first code block. Inline code (`` `text` ``) uses the `CodeChar` character style (Consolas font, same as code blocks).
- **Footnotes/endnotes**: `[^label]` references and `[^label]: text` definitions ↔ Word footnotes/endnotes. Named labels preserved via `MANUSCRIPT_FOOTNOTE_IDS` custom property. See [Specification](specification.md#footnotes).
- **HTML comments**: `<!-- ... -->` comments (both inline and block-level) are preserved as invisible runs in the DOCX and restored on re-import. See [HTML Comments](#html-comments) below.
- **HTML blocks**: an HTML block that isn't a comment alone, an image, line breaks or a table exports as its text, which Word shows. Import writes a paragraph of such text back as the block it was wherever export would show it as that text again: `<div>a</div>`, a block that starts with a comment and goes on, as `<!-- c --><pre>a</pre>`, and one whose first line is a formatting tag alone, as `<b>`, `bold text` and `</b>` on three lines.

  Word's text that export would read as more than text, as a comment alone, a whole `<table>` or an `<img>` tag, imports escaped, so it stays text. So does the text of a block where the Markdown before it on its line, or the whitespace at its edges, would keep it from reading as that text: after a task's box or an alert's marker with no label, on the marker's line or the next, where Markdown reads HTML inline, as in `- [ ] &lt;b&gt;`, and next to whitespace import writes as a reference, as in `&lt;b&gt;&nbsp;`, where the tag would be inline or the reference would be text in the block.

  So does a paragraph with more than the block's text in it, as a comment on it, which the block would show as text, as in `&lt;b&gt;{>>c<<}`. Escaped, the line ends of a block over lines, which Word holds in its text, are `&#10;`, as in `\<div>&#10;# heading&#10;</div>{>>c<<}`, so the lines after the first stay text, which Markdown would read as syntax at a line's start, and stay lines in Word.

  So does the text of a block a blank line ends, as `<b>`'s, where a line goes right after it, as a comment, directive, quote or equation in the paragraph does, at the top level or in the block's quote or list item, which the block would take in as its text, as in `&lt;b&gt;` with `<!-- c -->` on the next line, or `- &lt;b&gt;` with `  > q`. The next item of a list ends the block, so there it stays as it was.

  Before an equation in its paragraph, or comment bodies, on the lines after its text, any block's text stays escaped, as one that ends at its marker, as `<pre>a</pre>` or `<!-- c -->text`, would leave the equation a block of its own, which splits Word's paragraph.

  Export stores the HTML around a table in its block, such as a caption or source, with the table. If a line break added in Word would end the block early, import can write a comment from the table's first line separately and start the table after a blank line. Import warns about [surrounding HTML](specification.md#html-tables) it can't match to a table or write back safely, including any directive that would bring a file into the paper.
- **Images**: `![alt](path){width=W height=H}` and `<img>` syntax ↔ Word `<w:drawing>` inline images. Dimensions accept bare pixel values plus `px`, `in`, `cm`, `mm`, `pt`, and `pc`, and are preserved through EMU↔pixel conversion. Alt text is preserved via `<wp:docPr descr="...">`. Syntax format (Markdown vs HTML) is preserved via `MANUSCRIPT_IMAGE_FORMATS` custom property. Image binaries are extracted to/from `word/media/`.
- **Figure captions**: `![Caption](map.png){#fig-map}` ↔ an image and Word's caption below it, `Figure`, a `SEQ` field and the caption's text in the [selected caption style](specification.md#styles-for-numbered-captions), with the label as a bookmark. `crossref:` and `fig-cap-location` give the caption's title, delimiter and place. See [Figure and Table Captions](#figure-and-table-captions)
- **Table captions**: a table and `: Caption {#tbl-rates}` after it ↔ the table and Word's caption above it, `Table`, a `SEQ` field and the caption's text in the [selected caption style](specification.md#styles-for-numbered-captions), with the label as a bookmark. `crossref:` and `tbl-cap-location` give the caption's title, delimiter and place. See [Figure and Table Captions](#figure-and-table-captions)
- **Cross-references**: `@fig-map` and `@tbl-rates` ↔ Word's cross-references to the captions, `REF` fields showing their titles and numbers, as `Figure 1`. See [Cross-References](#cross-references)
- **Line breaks**: Word line breaks (`<w:br/>`, Shift+Enter) are imported as `\` + newline. A line feed or carriage return in Word's text (`<w:t>`), which Word never writes there but other tools do, is imported as the space Word shows for it. The line ends of raw HTML Markdown keeps as it is, an HTML block or a tag, export as line breaks in the hidden Manuscript HTML character style, which import reads as the HTML's line ends again. On export, a trailing `\` at the end of a line produces `<w:br/>`. Bare newlines are soft breaks (spaces) unless `breaks: true` is set in frontmatter. See [Specification](specification.md#line-breaks).
- **Line spacing and indent**: `line-spacing`, `paragraph-indent`, and `bibliography-hanging-indent` frontmatter settings round-trip via `MANUSCRIPT_LINE_SPACING`, `MANUSCRIPT_PARAGRAPH_INDENT`, and `MANUSCRIPT_BIBLIOGRAPHY_HANGING_INDENT` custom properties in `docProps/custom.xml`. Per-paragraph `<!-- indent -->` / `<!-- no-indent -->` overrides round-trip via `MANUSCRIPT_INDENT_OVERRIDES` custom properties. Export gives one to the next paragraph Word shows, the next it counts among the paragraphs whose overrides it keeps: past comments and style fences, which are comments when it reads directives, and past a style block on one line of comments alone, but not one with text, which is that paragraph, which it gives the override once it reads the block. Import writes the directive right before the paragraph, so after a block's opening fence.

## LaTeX Equations

The converter translates between LaTeX math notation in Markdown and Microsoft Word's OMML (Office Math Markup Language) equation format. Conversion is bidirectional: DOCX import translates OMML to LaTeX, and Markdown export translates LaTeX back to OMML. Bare `\begin{env}...\end{env}` blocks (without `$$` wrappers) are preprocessed into `$$\begin{env}...\end{env}$$` before parsing, so the existing math pipeline handles them transparently. See [LaTeX Equations](latex-equations.md) for the full syntax reference.

### DOCX to Markdown (OMML to LaTeX)

When importing a Word document, the converter reads `m:oMath` and `m:oMathPara` XML elements from the DOCX and translates each OMML construct into the corresponding LaTeX command. Inline equations become `$...$` and display (paragraph-level) equations become `$$...$$`.

The OMML-to-LaTeX translator (`src/omml.ts`) walks the parsed XML tree and dispatches each element type to a specialized translator function — fractions become `\frac{}{}`, superscripts become `^{}`, matrices become `\begin{matrix}...\end{matrix}`, and so on.

### Markdown to DOCX (LaTeX to OMML)

When exporting to Word, the converter tokenizes the LaTeX string, parses it into a sequence of atoms with proper operator precedence (script binding, grouping, n-ary operators), and emits the corresponding OMML XML.

The LaTeX-to-OMML translator (`src/latex-to-omml.ts`) uses a recursive-descent parser that handles:

- **Script binding**: `^` and `_` attach to the nearest preceding atom, not the whole expression
- **Multi-character splitting**: consecutive letters like `abc` are split into individual math runs (`a`, `b`, `c`) to match Word's italicized-variable convention
- **Delimiter parsing**: `\left...\right` pairs with proper handling of invisible delimiters (`.`)
- **Environment parsing**: `\begin{...}...\end{...}` blocks for matrices, alignment, and cases

### Round-Trip Behavior

An equation that nobody changed in Word [comes back as you wrote it](#what-a-round-trip-changes). One that someone edits there stays displayed, or in the line, and on one line or over several, as you had it. For one that was changed or written in Word, the converter aims for **semantic fidelity**: import keeps the equation's meaning and appearance, but its LaTeX may differ from what you would write by hand:

- **Multi-letter variables**: OMML renders each letter as a separate italic run. On import, consecutive single-letter runs produce individual variables (e.g., `abc` stays as three separate italic letters `a`, `b`, `c`). Multi-letter runs with upright styling import as `\mathrm{...}`.
- **Fraction variants**: `\dfrac`, `\tfrac`, and `\cfrac` all produce the same OMML fraction element. On re-import, they all become `\frac`.
- **Binomial variants**: `\dbinom` and `\tbinom` produce the same OMML as `\binom`. On re-import, they become `\binom`.
- **Environment selection**: Equation arrays with `&` markers become `aligned` environments; those without become `gathered`. The original environment name (`align*`, `multline`, etc.) is not preserved since OMML does not store it.
- **Unsupported elements**: OMML constructs with no LaTeX equivalent produce a visible `\text{[UNSUPPORTED: element] content}` placeholder, as does a script that lacks a part, or a fraction that lacks both. An empty part, as Word keeps for `x^{}`, comes back as `{}`.
- **Bare environments**: `\begin{env}...\end{env}` (without `$$` wrappers) becomes `$$\begin{env}...\end{env}$$`.

### Comment Handling

LaTeX `%` comments are preserved through the export/import round trip. During Markdown-to-DOCX export, the converter strips comment text from the visible OMML output so it does not appear in the Word equation. Each comment is embedded as a non-visible element within the OMML structure at the position where the comment occurred, storing both the comment text and the preceding whitespace. On DOCX-to-Markdown re-import, the converter detects these hidden elements and restores them as LaTeX `%` comments with their original whitespace, so vertically aligned comments remain aligned after a round trip.

Line-continuation `%` (a `%` at end-of-line used to suppress newline whitespace) is handled the same way: stripped from visible output, embedded as a hidden marker, and restored on re-import. Escaped `\%` is unaffected and continues to render as a literal `%` symbol.

### Architecture

The converter is implemented in two modules:

| File | Direction | Entry point |
|------|-----------|-------------|
| `src/latex-to-omml.ts` | LaTeX → OMML | `latexToOmml(latex: string): string` |
| `src/omml.ts` | OMML → LaTeX | `ommlToLatex(children: any[]): string` |

Both modules use their own mapping tables (Unicode ↔ LaTeX, accent characters, n-ary operators) that are kept in sync. The LaTeX-to-OMML direction uses a tokenizer and recursive-descent parser; the OMML-to-LaTeX direction walks the parsed XML tree using fast-xml-parser.

Import reads an equation's on/off properties as Word does, so a radical's `m:degHide` and an n-ary operator's `m:subHide` and `m:supHide` hide the degree or limit where they're present with no `m:val`, or with one that's `1`, `on` or `true`, not only `1`.

## HTML Comments

HTML comments (`<!-- ... -->`) are preserved through the DOCX round trip. Both inline comments (e.g., `text <!-- note --> more text`) and block-level comments (standalone `<!-- TODO -->` on their own line) are supported.

### Markdown to DOCX

During export, HTML comments are encoded as invisible runs in the Word document XML:

```xml
<w:r><w:rPr><w:noProof/><w:vanish/><w:color w:val="FFFFFF"/></w:rPr><w:t>&#x2064;</w:t></w:r>
<w:r><w:rPr><w:vanish/><w:color w:val="FFFFFF"/></w:rPr><w:t>&#x200B;&#x200B;&lt;!-- comment --&gt;</w:t></w:r>
```

The `<w:vanish/>` run property makes the text invisible in Word's UI, and zero-width spaces (`U+200B`) before it mark the run as a comment carrier. The character in the run before it (`U+2064`) tells its spaces from those left of a comment someone deleted right before it, as Word shows neither. Earlier versions skip that run. There are two spaces for a comment that is a paragraph of its own, so that import can tell which of the stored blank lines are its own after an edit in Word joins it to other text, three for any other block of comments, as in a note, four for one in a paragraph's text, five for one that is all of a paragraph's text, as in `**<!-- note -->**`, which has stored blank lines too, and six for a block in a quote or a list item, where a directive does nothing, so that none starts to once an edit in Word takes it out. A file exported by an earlier version has one before each, and no such run. A zero-width space of the author's in a comment goes as U+F20B, so that import takes none of them for a mark, and comes back as it was. A `U+2064` of the author's, which no zero-width space comes after, stays as it is. The comment text (including `<!-- -->` delimiters) is preserved exactly, with special characters XML-escaped. That includes CriticMarkup in a comment over a line break, as `z <!-- {++x` then `y++} -->`, whose line breaks the comment keeps; the preview writes them too.

A comment on lines of its own is a hidden paragraph, and export records the blank lines before and after it in the source, as it does a style block's fences, which import writes back. Where it records any, it records a hash of each such comment's text too, by which import finds a comment's blank lines after an edit in Word moves, copies or deletes one, or joins it to text. Display math right after such a comment or a fence, with no blank line between them, comes back on the next line, as the source had it.

It takes the comment's lines in the source from where each step that preprocesses the Markdown says it wrote them from, as it does a quote's (see Blockquotes above), so the same line in a block before it, as a code block or an HTML block, doesn't stand for the comment's. A comment that export splits from the block of its line, as one after a revised equation, `{--$$x$$--}<!-- c -->`, or after a paragraph break in a revision, shares the block's lines and has no blank lines of its own, so export records none for it, and import writes it as it would with none recorded.

### DOCX to Markdown

During import, the converter detects vanish-styled runs whose text has a `U+200B` followed by `<!--`, after any other `U+200B` or hidden text. If a Word user annotated the region containing the hidden comment, the associated Word comment is preserved using CriticMarkup or ID-based syntax.

If a hidden run contains more than whitespace outside its HTML comments, import writes the whole run as one comment unless it remains a block in a paragraph of its own. In older files without block markers, the run must start and end with a comment, with the first `-->` on the last line. A heading, a table cell or a leading space that becomes `&#32;` in a list item prevents the block from forming. In a note, import drops up to three spaces of indent from the hidden run so the block stays intact. For example, if someone moves `<!-- old --> ![Old](old.png) <!-- /old -->` into a table cell or joins it to other text in Word, it comes back as `<!-- old ![Old](old.png) /old -->` so the figure stays hidden. A block with a Word comment on it comes back so too, as `{#1}<!-- old ![Old](old.png) /old -->{/1}`, since the Word comment's text after it would have export show the whole line.

Word hides these comments, so an edit can join one's paragraph to another without showing it, as Backspace at a paragraph's start does. Import keeps the comment hidden from then on: it reads each such paragraph back as export would, and where export would show a comment as the paragraph has it, writes it in a form that stays hidden. After other text a comment stays on that line, without its blank lines, which would end the paragraph. Where a line of it would start a block, each of its lines is indented by four spaces, and in a heading it goes on one line. A line break before it is `<br>`. One that ends in `--->` gets a space before its `-->`, as Markdown reads on past `--->` in a paragraph. Before other text it goes back in a paragraph of its own, as Markdown reads a line that starts with a comment as an HTML block, which shows both, or, at the start of a list item, an alert or a note, where a paragraph can't go before the text, after the text. Joined to a line of a code block, which holds no comment, it goes in a paragraph before the block where the block starts with it, and after the block otherwise.

Outside a table, a Word comment on the hidden comment takes ID-based syntax, `{#1}<!-- note -->{/1}` with its body on the next line, which keeps the HTML comment hidden and the Word comment's range, and a range Word started or ended inside the hidden run covers all of it. It does so only where the paragraph, as written, reads back as a paragraph with each of its HTML comments inline; otherwise the HTML block stays as it was, with the Word comment after it, on its last line, or, where the Word comment has a line break, whose line end would end the block there, in a paragraph of its own after it.

The indent export put in the hidden run of a comment of its own goes, as the line is a paragraph, not an HTML block, and the indent would be text Word shows. After text Word shows on the same line of a paragraph, or of a table's cell, the spaces and tabs a hidden run holds outside its comments go too, as Word hid them and the paragraph would show them: Word's `mid `, a hidden ` <!-- b --> ` and ` rest` come back as `mid <!-- b --> rest`.

Where the comments sit between text that dropping them all would join, one space stays, which keeps the words apart, as a space typed next to a hidden run can take its hidden formatting: Word's `mid`, ` <!-- b --> ` and `rest` come back as `mid <!-- b -->rest`. At a line's start, after a line break or at a paragraph's, they stay, as without them the comment would start an HTML block there.

At the start of a heading's text, a table cell's, or an alert's, on its marker's line or the line after it, they go, as Word hid them and that line reads its comments inline: Word's hidden ` <!-- a -->` before `z` in a heading comes back as `# <!-- a -->z`, where it came back as `# &#32;<!-- a -->z`, whose space the next export showed. A heading's or a cell's line goes without them before comments alone too.

A comment that starts a line after a line break with none before it, which would start one, goes after the break written as `<br>` instead, and the whitespace of the comments' runs at the line's start goes then too (see [Line Breaks](specification.md#line-breaks)). So does that of the runs at the start of an alert's text, on the line after its marker, where import indents that line four spaces (see [GitHub Flavored Markdown Extension Notes](specification.md#github-flavored-markdown-extension-notes)).

Export reads math, a highlight, a code span and a citation's key across a comment, as it does across text: `$a<!-- x$ -->` is math. So the text before a comment is escaped as it would be before the comment's text: Word's `cost $` before a comment `<!-- x$ -->` comes back as `cost \$<!-- x$ -->`, and `==a` before `<!-- x== -->` as `\==a<!-- x== -->`. Emphasis doesn't pair across a comment. A link's text reads past one, as markdown-it reads a link's label past inline HTML, so a `]` in a comment closes no link: `[a<!-- ] -->](b)` is a link to `b`, and Word's `[a` before that comment and `](b)` comes back as `\[a<!-- ] -->](b)`.

Line breaks in a hidden run become line ends inside the comment. When a hidden comment continues in the next paragraph, import treats Enter like Shift+Enter and keeps the text after the comment in the same paragraph. If only whitespace falls outside the comments, breaks in that whitespace between visible parts of a plain paragraph become [line breaks](specification.md#line-breaks) of their own.

A line of a comment in a paragraph that would start a block, such as one starting with `<!--`, `#`, `>`, `-`, a code fence or `===`, would end the paragraph and leave the rest of the comment as text, so import indents that line four spaces, which Markdown reads as the paragraph's text. In a list item, such a line also takes the item's indent, and so does one that starts with a space or tab, which the item's indent would otherwise take from the comment; export strips the item's indent again.

A comment Word split from the one before it goes on that one's last line, and is indented only where that line, with any ID syntax written before the comment, would start a block with it. The comment in Word takes the four spaces on the next export, and comes back the same after that.

A comment that starts its paragraph, but not a heading's, starts an HTML block instead, which runs to the end of the line with its first `-->` whatever its lines start with, so they keep their text. The lines after that are a paragraph again, whose comments are indented as above. A blank line in a comment in a paragraph would end the paragraph and show the rest of the comment in Word, so import leaves it out.

After a line break at the end of a plain paragraph, such a comment goes in an HTML block of its own after the paragraph, which the break, as `<br>`, ends, where export reads the paragraph back that way and no comment starts as a directive does (see [Line Breaks](specification.md#line-breaks)).

### Inert Zones

HTML comment delimiters inside code spans, fenced code blocks, LaTeX math, or CriticMarkup regions are treated as literal text by the Markdown parser and are not affected by this mechanism.

## Images

The converter handles image extraction from DOCX and embedding into DOCX, with full roundtrip support for dimensions, alt text, and syntax format.

### DOCX to Markdown

When importing a Word document, the converter:

1. Parses image relationships from `word/_rels/document.xml.rels`
2. Reads image binaries from `word/media/`, and each image's path from `<wp:docPr name="...">`, where export wrote it
3. Keeps that path if it is in [the paper's project](specification.md#files-a-paper-can-use) and the file there holds the same bytes. This includes paths outside the paper's folder, such as `../output/map.png`. Otherwise it saves the picture as described below
4. Converts dimensions from EMUs to pixels (1 pixel = 9,525 EMUs)
5. Reads alt text from `<wp:docPr descr="...">`
6. Emits Markdown image references using the syntax recorded in `MANUSCRIPT_IMAGE_FORMATS` metadata (defaulting to attribute syntax for DOCX files authored in Word)

A picture whose file is missing goes back to its path if that is in the paper's folder. Any other goes in a folder named after the Markdown file, as `paper/map.png` for `paper.md`, and the Markdown names it there. That includes a picture whose path is outside the project, one a coauthor added or replaced, one Word compressed again, and one whose file you have changed since you exported. Import warns of each. If you prefer your version of a picture that changed, change the path back. Import never replaces a picture or writes one outside the paper's folder.

If you pasted a picture into the Markdown as data, as in `![Map](data:image/png;base64,...)` or an `<img>` tag, import saves it in the same folder as other new pictures. It replaces the data with the file's path, keeping the alt text, title and attributes, so the next export embeds the picture. This works for complete PNG, JPEG, GIF and SVG pictures in base64, an SVG only in an `<img>` tag, as Markdown doesn't read one in `![..](..)` as an image. Other data and pictures inside HTML comments stay as written.

Anchored/floating images (`<wp:anchor>`) are treated as inline — wrapping and positioning metadata is discarded.

### Markdown to DOCX

When exporting to Word, the converter:

1. Reads image files from disk, resolved relative to the Markdown file's directory, in [the paper's project](specification.md#files-a-paper-can-use)
2. Stores image binaries in `word/media/` with deduplication (multiple references to the same file share one media entry)
3. Generates `<w:drawing><wp:inline>` OOXML with `<wp:extent>` (dimensions in EMUs), `<wp:docPr>` (alt text and filename), and `<a:blip>` (image reference)
4. Falls back to intrinsic image dimensions when explicit dimensions are not specified
5. Records each image's original syntax format in the `MANUSCRIPT_IMAGE_FORMATS` custom property for roundtrip fidelity

An image it can't embed (a URL or data URI, an unsupported format, or a file it can't read or that is outside the project) gets a warning, and its Markdown or `<img>` tag goes in the document as hidden text. Word doesn't show it. Import writes it back as it was unless it can save a pasted picture as a file, as described above. An image in a deletion exports as a deleted image, or as deleted hidden text.

### Figure and Table Captions

Export writes a figure's caption and a table's as Word's Insert Caption does (see [Figures](specification.md#figures) and [Table Captions](specification.md#table-captions)). Import reads such a caption back, with the image right above it, or right below it, alone in its paragraph, as a figure: the caption's text goes in the image's brackets and the label after it, as `![Rates by region](media/image1.png){#fig-rates-by-region width=100 height=100}`.

A caption uses Word’s Caption style or the [named caption style](specification.md#styles-for-numbered-captions) recorded by export. It starts with the title, a space and a `SEQ` field, simple or not, then the delimiter and the text.

The delimiter is the one export wrote, whatever its characters, as `)` or `::`: the `title-delim` it stored, or `:` where it wrote the figures without one. Otherwise it's one of the marks Word's captions use, `.`, `:`, `;`, `,`, `|`, `-`, `–` or `—`, with the whitespace before it and one space or tab after it; more whitespace is the caption text's, which starts with it.

Each literal `[`, `]` and `\` of the caption's text comes in escaped, as `\[`, so the image's label holds it. A caption of whitespace alone, with no delimiter, reads as one with no text, as `![]`.

Import reads a table's caption, right above the table, or right below it, alone in its paragraph, so too, and writes it after the table, as `: Rates by region {#tbl-rates-by-region}`, its text as a paragraph's. A table an embed gave, which import writes back as its directive, takes none, nor does a table import writes in a style block, as export recorded the block, as export gives neither one.

A [citation](specification.md#citations) in the caption text gets the same Zotero field as in prose. It follows the `SEQ` field and sits outside the bookmark for the label and number. Import restores its citation brackets, including the inner pair in `![Estimates.[@smith2020]](chart.svg){#fig-trend}`. A figure's default alt text omits the citation. If export can't embed the image, it skips the caption and its citations, even when the preview can display them.

- **Labels**: a caption keeps the label it was exported with, from its bookmark's name, as `fig_map` for `fig-map` or `tbl_rates` for `tbl-rates`, or from the `MANUSCRIPT_CAPTION_LABELS_*` custom properties. Another gets a label from its first words, as `fig-rates-by-region`, or its number where it has none, as `fig-1` or `tbl-1`, and `-2`, `-3` where that's taken.
- **Numbers** follow document order within each series. A [local `number` option](specification.md#caption-numbering) can change the title, add letters before the number or set a fixed value. Export gives each series its own `SEQ` identifier and puts the letters inside the bookmark before the field. For `number=A6` the field uses `\r 6`, so the next automatic number in that series is A7. The `MANUSCRIPT_CAPTION_NUMBERS_*` custom properties record the options by bookmark. Import checks the identifier, title, prefix and any fixed value against the caption. Keep the custom properties and add new appendix captions in Markdown. A caption inserted directly in Word can lack the saved option, in which case import keeps that series as text to preserve its numbers.
- **Frontmatter**: a title other than `Figure` comes back as `crossref:`'s `fig-title`, one other than `Table` as its `tbl-title`, a delimiter other than `:` as its `title-delim`, captions above their images as `fig-cap-location: top`, and captions below their tables as `tbl-cap-location: bottom`. Export stores these settings too, in the `MANUSCRIPT_FRONTMATTER_SETTINGS_*` custom properties, for a document whose figures and tables don't show them.
- **Diagrams**: a Mermaid diagram's caption goes in its fence's `label` and `fig-cap` options, which stay as written where Word's caption is the same (see [Diagram Captions](specification.md#diagram-captions)).
- **Alt text**: import writes `fig-alt` when the description differs from the caption text, before its tracked changes, with citations omitted. An exported figure with a cited caption keeps an explicitly empty `fig-alt=""`. A picture created in Word without a description takes its caption text on export.
- **Place**: export records where it put the captions, in the `MANUSCRIPT_FIG_CAP_LOCATION` custom property, for a document with figures, and `MANUSCRIPT_TBL_CAP_LOCATION`, for one with captioned tables. Import needs it where each caption has a picture on both sides, as a plain picture right before the first of captions above their pictures, where either place would pair each caption with a picture, or a table on both sides. Without it, as in a document from Word, those captions stay text, so none goes with another figure's picture or another table.
- **Figure or table**: a caption between a picture and a table, as one below a picture and above a table, could be either's. Its series goes with the kind its title names, `Figure` or `Table`, or the `fig-title` or `tbl-title` export stored, and stays text where the title names neither, or both.

The captions of a `SEQ` identifier, which number together, are read all together or not at all, as reading some of them would number the others from 1 again. They're read where every field of that identifier, in the body, notes, headers and footers, whatever the parts' names, is a caption next to an image, all with the same title and delimiter, all above their images or all below, each of whose text reads back from Markdown as it is in Word, or all so with tables.

Text and formatting are compared as Word shows them, so what Markdown writes its own way still reads back: whitespace in bold or italics, which Markdown moves outside, as `**A *B***` reads back as `**A** ***B***`, an escaped character, `_` for `*`, `<b>` for `**`, and a highlight's color, by its name, as `{dark-yellow}`.

For documents without local numbering, import takes the eligible series with the most captions for each kind. Figures and tables share `title-delim`, so where the figures' delimiter isn't the tables', the kind with fewer captions stays text, the tables on a tie. Figures and tables of one title, as `Fig.` and `Fig`, are both read, as export numbers them apart (see [Table Captions](specification.md#table-captions)).

The rest stay text, as Word last showed them, so a caption with a tracked change of its title, number or delimiter, a field other than its number or a readable Zotero citation, a note or a line break, an equation in its label, a chapter's number, as `Figure 2-1`, a title formatted apart from the text, as APA's bold `Figure 1`, a paragraph between it and its image or table, or a field of its identifier in a table or a note, keeps all its identifier's captions as text. So does a tracked change that would leave no space after the delimiter.

A tracked change in a caption's text comes back in it, as `![Rates by {++sub++}region](map.png){#fig-map}` or `: {~~Counts~>Rates~~} by region {#tbl-rates}`, and the other captions stay as they are. Where someone tracked a new paragraph after a caption, or before a figure or a table's caption, or deleted one there, the change goes with that paragraph.

An image whose caption stays text, or was deleted in Word, comes back without its label, so that the next export doesn't write the caption again.

A comment on a caption comes back in its text by ID, as `![Rates {#1}by{/1} region](map.png){#fig-map}`, with the comment's text in a paragraph after the figure or table. Export puts it back on the same words. Markdown has no place for one on the caption's label or on the picture, so it comes back at the start of the caption's text.

### Round-Trip Behavior

- **Dimensions**: Pixel values are converted to EMUs on export and back to pixels on import. Sub-pixel precision is lost due to integer rounding.
- **Alt text**: Preserved exactly through `<wp:docPr descr="...">`.

  Export reads alt text as Markdown and keeps its text, so import escapes each character of Word's alt text that Markdown would read as syntax, such as a bracket, `*` or `$`, and every `<`, so a tag in it stays text, as `\<b>`, and writes a line break as `&#10;`. It escapes a `$` or `==` that the text after the image could close, which export would read as math or a highlight from inside the brackets past the `]`.

  Export's hidden text for a reference image it can't embed has its alt text escaped the same way, as though such text came after. Text before the image whose `$`, `==` or open tag the alt text could close is escaped too, as `a \$b ![c$](image.png)`, since export reads math, a highlight or a tag past the image's `![`.

  Export joins alt text that the Markdown wraps across lines with a space, as in a paragraph, and gives Word a hard break as a line break.
- **Syntax format**: The original Markdown syntax (attribute syntax or HTML `<img>`) is restored on re-import via the `MANUSCRIPT_IMAGE_FORMATS` metadata.
- **Deduplication**: Multiple references to the same image file produce a single `word/media/` entry in the DOCX.
- **Links**: An image in a link, alone as in `[![alt](a.png)](https://example.com)` or with text as in `[see ![alt](a.png) here](https://example.com)`, exports inside the link's `<w:hyperlink>`, and its `<wp:docPr>` holds an `<a:hlinkClick>` to the same place, as Word writes a linked picture. Import reads the link from either.

## Cross-References

Export writes a cross-reference, as `@fig-map` or `[@fig-map]`, as Word's Cross-reference dialog writes one to a caption's "Only label and number": a `REF` field to the caption's bookmark, as `REF fig_map \h`, showing its title and number, as `Figure 1`, with `\* FirstCap` for `@Fig-map` (see [Cross-References](specification.md#cross-references)). The field's runs take the reference's formatting, comments and tracked change, in the body, a note or a table's cell, though not in an HTML table's cell, where export reads text alone.

Import reads a `REF` field back as `@fig-map` where it goes to a caption it reads as a figure's or a table's (see [Figure and Table Captions](#figure-and-table-captions)), by a bookmark in the caption's paragraph: export's, as `fig_map`, or Word's own, as the `_Ref` one Word's dialog adds over the title and number. Its switches are none but `\h`, `\* MERGEFORMAT` and `\* FirstCap`, which gives `@Fig-map`, and what it shows is the caption's title and number exactly, as Word shows the caption, all in one formatting, with the same comments and revision, and not in code or a link.

It comes back as `[@fig-map]` where `@fig-map` would go on into what's after it, as into the text of `Figure 1a` or a tag, as `<u>`, or where the text before it would take its `@`, as a letter or code would, or where it's in brackets of Word's text, as in `[see [@fig-map] above]`, which export would read as a citation's with a bare one in them, and so as text. Its brackets are its own, so a bracket of Word's text beside it is escaped only where it would be without it, and two side by side stay `[@fig-map][@tbl-rates]`.

A table with one in a cell is a pipe or grid table, which holds it, where it would otherwise be HTML, as for a comment, and in a table only HTML holds, as one with merged cells, where `@fig-map` would be text, it stays the text it shows.

A `REF` field that isn't one, as one that shows the caption's whole text, its page or an old number, Word's field not updated since, comes back as the text it shows, as before.

Word's text that export would read as a reference to a figure or a table the document has, as a typed `@fig-map`, or `[@fig-map]`, has its `@` escaped, as `\@fig-map`, so it stays text. That's of the key export reads in the Markdown written, whose escapes end it, so `@fig-map_` comes back as `\@fig-map\_`, and of any caption import reads, with a bookmark or none. Text with a label no figure or table has, as `@fig-other`, stays as it is.

## Citation Key Formats

Configurable via `manuscriptMarkdown.citationKeyFormat`:

| Format | Example | Description |
|--------|---------|-------------|
| `authorYearTitle` (default) | `smith2020effects` | Author surname + year + first title word |
| `authorYear` | `smith2020` | Author surname + year |
| `numeric` | `1`, `2`, `3` | Sequential numbers |

Each cited item gets one key, wherever it's cited. Import tells Zotero items apart by their URI, or by their ID where a field has no URI, as Zotero does. Fields that share any URI cite one item, as after a sync or a merge, where Zotero lists an item's earlier URIs after its own. Citations of one item share its key and its `.bib` entry, which takes the data of the field that has the most, as a field can have less or none. When two items would get the same key, as with the same author, year and title, the second gets a number after it, as in `smith2020effects2`.

Import reserves keys in the embedded bibliography, including keys of uncited works. A new citation added in Word gets the next free key, even in numeric mode. In the two author formats, an explicit key takes priority over a generated one regardless of citation order. If `authorYear` would leave an undated work with an empty key, import uses `unknown`, then `unknown2`, and so on.

## Known Limitations

- **Tracked formatting** — Import accepts formatting revisions and warns you. Review them in Word first if you need to choose whether to keep them.
- **Complex nested tables**: nested `<table>` elements inside cells are not supported
- **Task lists**: task list items are exported with deterministic checkbox prefixes in DOCX output. Import reads a `☐` or `☒` at the start of a list item, or of a paragraph indented the way export indents a bulleted task item, back as a task item, `[ ]` or `[x]`
- **Empty paragraphs**: Markdown reads any number of blank lines between two blocks as one, so import writes Word's empty paragraphs there as the blank line between them, and the next export has none. Before a quote, import writes a blank line for each, which export keeps in a custom property, and in a table cell written as HTML each is a `<p></p>`.

  A list item with no text stays an item, as `2. `, and a quote's paragraph with no text, or spaces and tabs alone, stays a paragraph, as `> &#32;`, a space Word shows nothing for: `>` alone would be a blank line in the quote, or a quote of nothing, which export writes no paragraph for.
- **Spaces and tabs at a paragraph's end**: Word shows nothing for them, and Markdown drops them, so import leaves out those typed in Word, in the body and in notes. An HTML table cell's paragraph is the exception: import writes a space at its end as `&#32;`, which keeps it (see Tables). Other whitespace there, as a no-break space, comes back as a character reference, `end&nbsp;`, and the spaces and tabs of a paragraph a tracked paragraph mark leaves alone stay too, as references.

  Before a display equation in the paragraph, which Word shows after them, spaces stay too, as references, `text&#32;&#32;` on the line before `$$`, as raw ones there would be dropped, one, or read as a line break, two. The line end before `$$` stands for the last of them, which export writes back.

  Where nothing else is on that line, at the paragraph's start or after a line break, that space goes, as Word shows nothing for it at the end of the line before the equation and an empty line would end the paragraph: a space alone before an equation comes back as `$$` on the paragraph's line, as `- $$` in a list item, and `Model`, a line break and a space before one as `Model\` with `$$` on the next line.

  Where text starts with an HTML comment, which Markdown reads as an HTML block that ends on the comment's line, spaces and tabs alone after a line break that ends that line go too, and the break is `<br>`, as at any paragraph's end: the line after it would be a paragraph of its own, which the next import would drop.
- **Disallowed raw HTML handling**: disallowed tags from the GitHub Flavored Markdown extension set (`title`, `textarea`, `style`, `xmp`, `iframe`, `noembed`, `noframes`, `script`, `plaintext`) are treated as literal text rather than executable/rendered HTML in parsing/preview paths

### Comment Boundary Expansion in Code Runs

CriticMarkup syntax cannot appear inside code regions (inline code spans or fenced code blocks) — code content is always literal text. When a DOCX document contains a comment anchored to text inside a code-styled run, the converter expands the comment boundaries so that the CriticMarkup annotation falls outside the code span. This is an intentional lossy transformation: the comment's precise anchoring within the code text is lost, but the comment itself is preserved.

Three cases are handled:

**Comment fully inside a code run**

The comment boundaries are expanded to surround the entire code span.

DOCX: code run `calculateTotal` with comment "rename this" anchored to `Total`

```markdown
{==`calculateTotal`==}{>>rename this<<}
```

**Comment ending inside a code run**

The comment end marker is moved to after the closing backtick.

DOCX: comment starts before the code run and ends inside it

```markdown
{==some text `calculateTotal`==}{>>review this section<<}
```

**Comment starting inside a code run**

The comment start marker is moved to before the opening backtick.

DOCX: comment starts inside the code run and ends after it

```markdown
{==`calculateTotal` and related logic==}{>>needs refactoring<<}
```

**Comment on a citation's or cross-reference's text**

A citation, or a reference to a note that Word holds as a cross-reference to it, is one item in Markdown, with no text of its own a comment could start or end in. A comment Word anchors inside the text it shows for one, as on the citation's text or the note's number alone, takes in the whole citation or reference.

DOCX: comment on `Smith 2020` inside the citation `(Smith 2020)`

```markdown
{==[@smith2020]==}{>>check the year<<}
```

## Export to PDF

**Export to PDF** (in the **Export** submenu, or `manuscript-markdown paper.md --to pdf` on the [command line](cli.md)) writes `paper.pdf`. It builds the `.docx` that **Export to Word** would write, with the same bibliography and frontmatter settings, and lays that out as pages itself; no other program is needed. It doesn't write or change `paper.docx`, nor read it unless you choose it as the template. **Export to PDF with Template**, or `--template` on the command line, lays out the `.docx` that **Export to Word with Template** would write.

Because the PDF is the Word document laid out as Word lays it out, it has the same page size, margins, columns, styles, spacing, numbering, footnotes, headers and footers, and about as many pages as the document has in Word.

Text flows down a template's columns as it does in Word, and a footnote sits at the foot of the column that refers to it, continuing at the next column's foot where it doesn't fit, or across the page where the template sets footnotes in columns of their own: in one, or in that many equal columns, as far apart as the template's `w:cols` says (`w:space`, not a `w:col`'s own; half an inch by default), filled evenly (or across the page in one, where those would be narrower than half an inch, as Word allows). A table's header rows show again at the top of each page and each column the table goes on in.

Its text is set in fonts with the metrics of Word's, which the extension ships, so lines break where they break in Word: Calibri (the default) in Carlito, Times New Roman and Cambria in Liberation Serif, and Consolas (code) in Liberation Mono, which is monospaced like Consolas and a little wider.

Any other font is set from its file on your computer, where there is one, whatever the file is called and whether or not it holds other fonts too (as Helvetica.ttc does on macOS); otherwise in the bundled font nearest its kind, and export warns that it did. Fonts with TrueType or PostScript outlines (`.ttf` and `.otf` files) are both used, but not a variable font with PostScript outlines (CFF2), a font whose license forbids embedding, or a symbol font in an SVG; for those, export warns that the font can't be embedded.

Chinese, Japanese and Korean text, which none of the bundled fonts has, is set in a font installed on your computer that has it: the document's East Asian font where that's installed, otherwise another, as Microsoft YaHei, SimSun or Malgun Gothic on Windows, Songti or Arial Unicode on macOS, or WenQuanYi on Linux. Fonts with PostScript outlines, as Hiragino and Noto Sans CJK, qualify too. Only part of the font goes in the PDF, the characters it uses. With no such font the text shows as boxes, and export warns that it does.

What the PDF shows differs from Word's printout in a few places:

- Tracked changes show as markup: insertions underlined and deletions struck through, in color. To leave the markup out, [export with changes accepted](#export-with-changes-accepted).
- Comments aren't printed.
- Equations are set by the extension, close to Word's but not glyph for glyph.
- Images: PNG and JPEG are drawn as they are, a GIF as its first frame, and an SVG as vector graphics: shapes, paths, fills and strokes, markers (as arrowheads), transforms, clipping and text.

  SVG text is set in the first font of its `font-family` list that is installed on the computer (or that has a bundled face with its metrics, as Calibri and Times New Roman do); a generic family (`serif`, `sans-serif`, `monospace`) is the bundled font of that kind; where none of the fonts is found, export uses the bundled font nearest the first one's kind and warns. Gradients are filled with their mean color; filters, masks and images inside an SVG aren't drawn, and export warns about them, unless the Word document also holds a PNG of the SVG (as Word keeps one), which is drawn instead.
- The line above a page's footnotes takes about 9pt with the space around it, as in LibreOffice. Word gives it a line of text, so a page with footnotes can hold a line more here than in Word.
- A line with inline code is as tall as the code font's metrics make it, as in Word. LibreOffice sets such lines about 1pt taller, so a document with a lot of inline code takes a little less room here than LibreOffice gives it.

The page counts are checked against LibreOffice's for the same `.docx` (see [Development](development.md#pdf-page-counts)).

## Export to HTML

**Export to HTML** (in the **Export** submenu, or `manuscript-markdown paper.md --to html` on the [command line](cli.md)) writes `paper.html`, a web page that opens in any browser. It is one file: the paper's own images, styles and diagrams are inside it, so you can email it or put it on a website as it is.

The page shows what the preview shows, with the frontmatter's title at the top: numbered figures and tables, formatted citations and the bibliography, notes, values and embedded tables. Cross-references, notes and links to headings, as `[Methods](#methods)`, are links. After you follow a link to a figure, table or note, a **Back** link in the corner of the window returns you to the link you clicked. A note with more than one reference also ends with a ↩ for each. Hover over a citation, or tap it, to see its bibliography entries, with each DOI and URL as a link. Click a citation to keep its entries open until you click elsewhere. It fits screens of any width, and prints without the screen's margins.

- **Tracked changes** show as insertions and deletions, in color, whichever markup view the preview is in. To leave the markup out, [export with changes accepted](#export-with-changes-accepted).
- **Comments** are left out of the file, both reviewers' comments and HTML comments (`<!-- ... -->`), so nobody finds them in the page's source. A `{>>comment<<}` typed where Word shows it as text, as in the title or a raw HTML table, is text here too. The highlight on the text a comment is about is left out too. The bibliography lists what Word's does, so a work cited only in a comment that has a blank line in it, inside raw HTML, stays there.
- **Equations** are MathML, which current browsers draw themselves, and are the ones Word gets.
- **Images** in the paper's project are embedded where they are PNG, JPEG, GIF or SVG files. An image on the web stays a link to it. A local image that can't be embedded has a warning.
- **Fonts, sizes, font styles and code colors** are the ones the [frontmatter](specification.md#yaml-frontmatter) sets, such as `font`, `font-size`, `header-font`, `title-font-style`, `table-font-size` and `code-background-color`, and a [table's own font and size](specification.md#table-font-configuration). What you don't set keeps the page's own look, with sizes in proportion to the text's. Code in a line is always a little smaller than the text around it, where Word has the two the same size. The page names its fonts but doesn't contain them, so a reader without one sees a similar font.
- **Word templates, line spacing, paragraph indents, column widths and page setup** are for Word and PDF. The page does have the [custom styles](specification.md#custom-styles) and table borders the preview shows.
- **Raw HTML** in the paper is kept, but the page runs no scripts and loads no frames.

## Export with changes accepted

**Export to PDF with Changes Accepted** and **Export to HTML with Changes Accepted** (in **Export → More Export Options**, or `--accept-changes` with `--to pdf` or `--to html` on the [command line](cli.md)) show the paper as it reads once every tracked change is accepted: added text reads as plain text, and deleted text goes, along with any paragraph, heading, list item or table row that held only deleted text. Notes, lists and citations are numbered without what was deleted. The Markdown file keeps its changes.

The file has the same name as without the option, `paper.pdf` or `paper.html`, so export asks before it replaces one with the other. The command line stops instead: add `--force` to replace the file, or `--output` to name another.

To use a Word template too, which the menu has no item for, add `--template` on the command line:

```sh
manuscript-markdown paper.md --to pdf --accept-changes --template journal.docx
```

To keep some changes and reject others, [resolve them in a copy](guides/review.md#accept-reject-or-reply-in-markdown) instead.

## Export to Word

The converter also supports exporting Markdown back to DOCX, completing the round-trip workflow: DOCX → Markdown (edit) → DOCX (submit).

### Usage

1. Open a Markdown file in VS Code
2. Click the **Export** submenu in the editor title bar
3. Choose **Export to Word** for default styling, or **More Export Options → Export to Word with Template** to use a template DOCX for fonts, sizes, spacing, page setup, headers and footers

If a companion `.bib` file exists with the same base name, it is automatically loaded for citation resolution. You can also specify a custom bibliography path in the YAML frontmatter using the `bibliography` field (see [Specification](specification.md#bibtex-companion-file)).

### YAML Frontmatter

When the Markdown file includes YAML frontmatter with a `csl` field, the converter uses [citeproc-js](https://github.com/zotero/citeproc-js) to format citations and bibliography according to the specified CSL style. This frontmatter is generated automatically when converting from DOCX (if the source document has Zotero preferences), but you can also add or change it manually:

```yaml
---
csl: apa
locale: en-US
zotero-notes: in-text
bibliography: shared/references
---
```

| Field | Description |
|-------|-------------|
| `title` | Document title. Multiple `title:` entries create multi-paragraph titles. Additions, deletions and substitutions (`{++…++}`, `{--…--}`, `{~~…~>…~~}`) become tracked changes. |
| `author` | Document author. Written as `dc:creator` in Document Properties on export. |
| `csl` | CSL style short name (e.g., `apa`, `chicago-author-date`, `bmj`) or absolute path to a `.csl` file. Defaults to `apa`. Non-bundled styles are downloaded automatically by the converter on first use. |
| `locale` | Optional locale override (e.g., `en-US`, `en-GB`). Defaults to the style's own locale. |
| `zotero-notes` | Optional Zotero note type: `in-text` (default), `footnotes`, or `endnotes`. Legacy alias: `note-type`. Legacy numeric values (0, 1, 2) are still accepted. |
| `notes` | Controls footnote/endnote generation: `footnotes` (default) or `endnotes`. Auto-detected on DOCX import. |
| `timezone` | Local timezone offset (e.g., `+05:00`, `-05:00`) for comment and revision dates. Kept through a DOCX round trip, with comment dates written in it; import doesn't add it. |
| `bibliography` | Path to a `.bib` file (`.bib` extension optional). Aliases: `bib`, `bibtex`. See [Specification](specification.md#bibtex-companion-file). |
| `line-spacing` | Line spacing for body text: `single`, `1.5`, `double`, or a numeric multiplier. See [Specification](specification.md#line-spacing-and-paragraph-indent). |
| `paragraph-indent` | First-line paragraph indentation in inches (e.g., `0.5`). Set to `none` to disable. See [Specification](specification.md#line-spacing-and-paragraph-indent). |
| `bibliography-hanging-indent` | When `true` (default), bibliography entries use a hanging indent. Set to `false` to disable. |
| `crossref` | Caption words: `fig-title` (default `Figure`), `tbl-title` (default `Table`) and `title-delim` (default `:`), indented under it. See [Figure and Table Captions](#figure-and-table-captions). |
| `fig-cap-location` | Where a figure's caption goes: `bottom` (default) or `top`. |
| `tbl-cap-location` | Where a table's caption goes: `top` (default) or `bottom`. |

Keys the converter doesn't read, such as Pandoc's `date` or Quarto's `format`, go in the `MANUSCRIPT_FRONTMATTER_UNUSED_KEYS_*` custom properties. The record is JSON, in pieces of at most 240 characters each, short enough for Word's properties dialog to show, and holds each such key's YAML text as written, with the names of the keys the converter reads in their order.

A key the converter reads whose value is the lines under it, such as `author:` with `  name: Jane` under it, which give no setting, is held as written too, with its name (`{"text": …, "key": "author"}`), and import writes it in place of the value it reads from the document. Where another entry gives that key a setting, as `bibliography: refs` beside `bib:` with a mapping, the entry is held without its name, and import writes the setting from the document as well. Its JSON writes the YAML's line ends as `\n`, so no property value has a line break.

Import writes those keys back as written, in their places among the keys it writes from the document (see [Keys for Other Tools](specification.md#keys-for-other-tools)). Frontmatter with only keys the converter reads gets no record.

Some settings leave no trace in the Word document: `locale` and `zotero-notes` without Zotero citations, `notes` without notes, `timezone`, `blockquote-style`, `colors`, `breaks`, `crossref` without figures or captioned tables, `fig-cap-location` without figures, and `tbl-cap-location` without captioned tables. Export stores them in the `MANUSCRIPT_FRONTMATTER_SETTINGS_*` custom properties, and import restores each one unless the document itself says otherwise (Zotero's preferences, or the kind of notes it has). Where Zotero's preferences agree with a stored `locale` or `zotero-notes`, it comes back as written, even `locale: en-US` or `zotero-notes: in-text`, Zotero's defaults, which import otherwise leaves out.

Without a stored `blockquote-style`, as in a document from Word, import writes the style most of the body's quote paragraphs are in, so that the fewest change style, and on a tie the one that comes first. Alerts don't count. Quotes in GitHub's style, the default, need no setting.

Import reads `code-font` and `code-font-size` from the Code Block style, as it reads the other fonts from theirs. An explicit setting equal to the default, such as `code-font: Consolas`, isn't written back.

> **`zotero-notes` vs `notes`:** These fields are independent. `zotero-notes` controls how Zotero citations render (in-text, footnotes, or endnotes) and is stored in `ZOTERO_PREF_*` document properties for Zotero to read. `notes` controls whether the document's own footnote/endnote references are placed at the bottom of each page (footnotes) or collected at the end (endnotes). For example, a document can use `zotero-notes: in-text` for citations while using `notes: endnotes` for its own notes.

#### Bundled CSL styles

The following 23 styles are bundled and available without downloading:

`apa`, `bmj`, `chicago-author-date`, `chicago-notes-bibliography`, `chicago-shortened-notes-bibliography`, `modern-language-association`, `ieee`, `nature`, `cell`, `science`, `american-medical-association`, `american-chemical-society`, `american-political-science-association`, `american-sociological-association`, `vancouver`, `nlm`, `nlm-brackets`, `harvard-cite-them-right`, `american-physics-society`, `elsevier-vancouver`, `journal-of-the-royal-statistical-society`, `perspectives-on-sexual-and-reproductive-health`, `pnas`

The Chicago note styles use the Chicago Manual of Style 18th-edition identifiers. Existing documents may continue to use `chicago-fullnote-bibliography` (mapped to `chicago-notes-bibliography`) or `chicago-note-bibliography` (mapped to `chicago-shortened-notes-bibliography`). These legacy identifiers remain accepted but are hidden from selectors and completions, and a DOCX roundtrip normalizes them to the corresponding Chicago 18 identifier.

If a style is not bundled, you will be prompted to download it from the [CSL styles repository](https://github.com/citation-style-language/styles-distribution). Downloaded styles are cached in VS Code's global storage for reuse across workspaces.

### Template Support

Export takes styling from a Word file only when you name it: with **Export to Word with Template** or **Export to PDF with Template**, or with `--template` on the [command line](cli.md#options). To keep what you set in `paper.docx` itself, such as its fonts or page numbers, choose that file as the template each time you export; you can then replace it. What export takes from a template:

- `word/styles.xml` — heading fonts, body text formatting, spacing. A template from Word in another language gives its built-in styles IDs from the names it shows, as `berschrift1` for German's Überschrift 1 and `Standard` for Normal, and keeps their English names, as `heading 1`. Export finds those styles by name and refers to them by the template's IDs, for the headings, title, quotes, notes, comments and bibliography, and applies the font and spacing settings to them.

  Where the template has a style with the English ID, or one that differs from it only in case, export uses that style. Either way it looks only at the template's styles of the built-in style's type: character styles for the note and comment reference marks, and paragraph styles for the rest. The template's own references to another style of an English ID, as a character style's base `Normal` where that's a character style, stay as they are.

  Where a template's style, or its document defaults, hold the record of a tracked change of their formatting (`w:rPrChange`, `w:pPrChange`), export reads and changes only what they are now, as Word shows them, and the record stays as it was, last in its `w:rPr` or `w:pPr`. That holds for the fonts, sizes and font styles of the frontmatter, the line spacing, the bibliography's hanging indent, the alerts' colors, and the font and table size export takes from the template's Normal. A `w:rPr` or `w:pPr` that's left with only its record stays, as the record needs it.

  Import reads a style as it is now too, so formatting a record holds doesn't come back in the frontmatter for the next export to apply.
- the theme, its colors and fonts: the part the document's relationship of the theme type names, as `word/theme/theme1.xml`, whatever its name. Export writes it as `word/theme/theme1.xml`.
- `word/numbering.xml` — list definitions, with the images of its picture bullets. Bullets take the template's numId 1 and numbers its numId 2 where those are a bullet and a number. Where they aren't, export adds its own definitions and leaves the template's in place for its headers, footers and styles.
- the page setup of its last section, such as its page size, margins and page number format. Where that section has no columns, or no revision ID (`w:rsidR`), export gives it one column and its own ID, as it gives the sections it adds, since Word would add them on open and mark the document changed. What else the section has stays as it is, in its order.
- its headers and footers, with their images, their fields such as a page number, and their lists' numbering. A DOCPROPERTY field keeps the custom property it shows. A field that shows a built-in property, such as Title or Author, shows the exported document's.

The template controls appearance while the Markdown controls content. Export reads the template's parts in the encoding their byte-order mark or XML declaration names, as UTF-16, and writes a part it changes, as `word/styles.xml`, in UTF-8, which its declaration then says. A part it takes as it is stays in its encoding.

It reads the template's styles and numbering as an XML parser does, whatever their spelling: whitespace inside a tag, an attribute's value in either quotes, with a `>` or the other quote in it, a tab or line break in a value, which XML reads as a space, a character as a reference, as `&#49;` for `1`, a comment between elements, or a number written as import reads it, by its value, as a size of `+24` or `12pt`, or a list's numId of ` 03 `. Its styles and numbering give the same document however their XML is spelled, and its style IDs and names can hold any character XML allows, as `O'Reilly & "Co"`.

Export takes the headers and footers that the template's last section shows, its first-page and even-page ones included. The first page gets its own header and footer if the template's first section has a different first page, and even pages get theirs if the template turns even-page headers on.

The headers and footers start on the document's first page, the only one treated as a first page, and continue through the sections that orientation directives add. Those sections take the page number format too, and their pages count on from the document's first page, which takes the page number start of the template's first section, or else of its last.

Import doesn't put headers and footers in the Markdown, so a document keeps them through Word → Markdown → Word only when the export's template has them. Choose the original `.docx` as the template to keep them.

## XML encodings and measurements

Import reads each XML part of a `.docx` in the encoding its byte-order mark or XML declaration names, as UTF-16, which some tools write, and in UTF-8 where neither names one.

Import reads a number in an attribute by its value, as Word does, so one written with leading zeros, a plus sign or whitespace around it, as `07`, `+7` or ` 7 `, is the number it would be without them: a list's `w:numId` and `w:ilvl` match its numbering's, a note's or comment's `w:id` matches its reference's and its range's, and the measures export writes, as a task item's hanging indent or a quote's spacer paragraph's line height, still read as export's.

A measure, as a page's size, an indent, a paragraph's spacing or a font's size, may be written in a unit too, as `11in`, `18pt` or `0.635cm`, and reads as the twips or half-points it is, as Word reads it: a length in inches, points, picas, centimeters or millimeters, rounded to the nearest twip from centimeters and millimeters and down from the others, and a size in points, rounded down to a half-point, but not in another unit, which Word ignores or isn't known to read. So a section whose page is `11in` wide and `8.5in` high is landscape, as Word shows it, though it has no `w:orient`.

A comment's `w14:paraId` and `w15:paraId`, hex numbers, match in either case. Export reads a template's font sizes the same way, so a heading keeps its own size where the style it's based on shows another, however that's written, and the numIds its styles number their paragraphs with, so a numbering style keeps the list it gives.

# CriticMarkup Syntax

[CriticMarkup](https://github.com/CriticMarkup/CriticMarkup-toolkit) provides five operations for annotating text changes in Markdown documents.

To try the commands in VS Code, [review a draft](guides/review.md). To type a change by hand, use this example to check what a reader will see.

| Markdown | Original | After accepting |
| --- | --- | --- |
| `{++weekly++}` | No text | weekly |
| `{--daily--}` | daily | No text |
| `{~~18~>24~~}` | 18 | 24 |
| `{==south garden==}{>>Check name<<}` | south garden with a comment | The same text and comment |

Choosing a [preview view](configuration.md#preview) leaves the markup in the file. [Accept or reject the edit](guides/review.md#accept-reject-or-reply-in-markdown) to change the text.

## Operations

### Addition `{++text++}`

Marks text as newly added.

```markdown
This is {++newly added++} text.
```

### Deletion `{--text--}`

Marks text as deleted.

```markdown
This is {--removed--} text.
```

### Substitution `{~~old~>new~~}`

Marks text as replaced. The `~>` separates old text from new text.

```markdown
This is {~~old text~>new text~~}.
```

With one side empty, a substitution is a deletion or an insertion: `{~~old~>~~}` deletes `old`, and `{~~~>new~~}` inserts `new`.

Import from DOCX writes a change this way when its text holds the change's own closer where a backslash can't escape it, as in code: `` {~~`--}`~>~~} ``. Where that side can't hold the code either, as the old side can't hold a `~>`, nor either side a `~~}`, the code goes in pieces split inside each closer, each in a change of its own: `` {--`a -`--}{--`-} b ~> c`--} ``, which export writes as the same deleted code.

A change of all of a link that no change around the link can hold goes inside it, a change for each of the link's runs, or each piece of its code: `` [{~~`--}`~>~~}{--*~>*--}](https://example.com) ``.

### Change attribution

With the `trackedChangeAttribution` [setting](configuration.md#docx-conversion) on, import from Word writes who made each insertion, deletion or substitution, and when, right after it. The format matches a comment's attribution: `{@Name (yyyy-mm-dd hh:mm)}`. The setting is off by default; the CLI turns it on with `--tracked-change-attribution`. A paper that has attribution when you export it keeps it either way, and changes made in Word get it too. Export reads attribution either way. The editor dims it, and the preview hides it.

```markdown
We counted {~~18~>24~~}{@Alex Kim (2025-04-01 09:08)} visits.
We met {++weekly++}{@Jo}{--daily--}.
```

Attribution goes right after the closing marker, with no space. Keep it with the change when you move a suggestion. One attribution covers both sides of a substitution. Changes by different people, or made in different minutes, stay separate. To accept the first example by hand, replace the substitution and its attribution with `24`. To keep the suggestion without its attribution, delete `{@…}`.

The date is optional and, as in comments, is in the document's `timezone` (see [frontmatter](specification.md#yaml-frontmatter)). Export writes it to Word to the minute. Import percent-encodes characters that could end the attribution or interfere with Markdown, such as `%7C` for a pipe and `%7D` for a closing brace. A name can contain a parenthesized group that isn't a date, as in `{@Kim (Editor)}`. To write the literal text `{@Jo}` right after a change, escape the opening brace: `{++weekly++}\{@Jo}`.

For a change with no attribution, export uses the configured author or `Unknown` and adds no date. The document’s custom properties identify the revisions that used this default, so importing the exported document leaves these changes plain. A new Word change by the same author keeps its name.

Some edits to an equation’s structure require replacing the whole equation in Word. Each side of that replacement can have only one author and time. If a side combines changes with different details, export warns you and uses the export author with no date for that side.

### Comment `{>>text<<}`

Adds a comment annotation. With author attribution enabled, comments support `@Author | text` (author only) and `@Author (Date) | text` (author + timestamp). Brackets that don’t hold a date, as in `@Kim Lee (CDC) | text`, are part of the name.

```markdown
This needs review.{>>Consider rephrasing this section<<}
```

With attribution:
```markdown
{>>@alice (2024-01-15 14:30) | Consider rephrasing this section<<}
```

The `@` prefix and `|` separator make attribution unambiguous — comments like `{>>Note: this is important<<}` are never misparsed as having an author, since they don't start with `@`.

A reply goes inside the comment it replies to, or right after a comment on text. Both are Word replies to the comment (see [Replies](specification.md#replies)):

```markdown
{==this section==}{>>@alice | Consider rephrasing
  {>>@bob | Done<<}
<<}

{==this section==}{>>@alice | Consider rephrasing<<}{>>@bob | Done<<}
```

Comments on no text one after another, as `{>>a<<}{>>b<<}`, are comments of their own, so a reply to one goes inside it: `{>>a {>>b<<}<<}`.

Put `{x}` right before a comment to mark it resolved, with its replies: `{==this section==}{x}{>>Consider rephrasing<<}`. See [Resolved comments](specification.md#resolved-comments).

In Preview, hover over the commented text or the 💬 indicator to read the comment and its replies. For a long thread, move the pointer into the popup and scroll there. The document stays in place.

### Highlight `{==text==}`

Highlights text for attention.

```markdown
This is {==important==} text.
```

## Multi-line Support

All CriticMarkup patterns support multi-line content, including content with empty lines:

```markdown
{++This addition
spans multiple lines

including empty lines.++}
```

Blank lines inside additions, deletions and either side of a substitution separate paragraphs in the preview and Word export, which tracks each such paragraph break as part of its change. No Markup and Original join the two paragraphs where they drop that change, as Word does, but keep a heading apart from the paragraph after it. Inline formatting continues across those paragraph boundaries. A single newline stays within the same paragraph.

The preview has Word's four markup views. The button in the preview's title bar shows the current view; click it to choose another, or set `manuscriptMarkdown.previewMarkup`:

- **All Markup** (`all`) shows every change as marked.
- **Simple Markup** (`simple`) shows the document as No Markup does, with a bar in the left margin by each paragraph, heading, list item or table cell that had a change. The bar only marks the change; clicking it does nothing.
- **No Markup** (`none`) shows the document as though every change were accepted. Deleted text disappears, along with any paragraph, heading or list item that held only deleted text. Added and substituted text reads as plain text. Comments still show: one on an addition or substitution as a comment range over the added text, and one whose text was all deleted, as one on a deletion, as a 💬 indicator where that text was.
- **Original** (`original`) shows the document as though every change were rejected, the reverse of No Markup: added text disappears, along with any paragraph, heading or list item that held only added text, and deleted and replaced text reads as plain text. A comment on a deletion or substitution is a comment range over the restored text, and one whose text was all added is a 💬 indicator.

A paragraph that Simple Markup drops, because all its text was deleted, has no bar.

A pipe table's cell holds one line, so a change over a line end can't start in one. Its opener there is text, and the table stays a table: in `| a {++ | b |`, the `{++` is text.

An opener at the start of a table's first line, before its first cell's text, starts the change before the table, which then takes the table's lines as its text: `{>>a | b`, with `--- | ---` and `c | d<<}` on the lines after, is a comment. So is one in a table whose lines a change before it already takes.

Lines in an equation that only look like a table, as between two `$$` lines, are the equation's, and a change over them works as anywhere in an equation.

An opener in raw HTML in a paragraph's or a heading's text, as in a comment or a tag's attribute, is the HTML's, so it starts no change: in `z <!-- {++ -->`, the `{++` is the comment's, and `{++real++}` on the next line is a change of its own. Where the HTML could be in an equation, which reads CriticMarkup in it, with a dollar sign before it and another after it anywhere in the document, the opener is read as before.

A change that opens in an equation ends in it, as `$a{++b++}$` does. An opener whose closer is past the end of its equation is the equation's text: in `$x^{++}$`, then a blank line and `C ++} D.`, the `{++` is the superscript's, and the two paragraphs stay apart.

This holds for an equation that ends in its paragraph, where nothing before it in the paragraph is a link, a citation, a tag, code, a highlight, an escape, a URL, a quote or other markup that is read before the equation. Elsewhere, an opener is read as before. So a change between dollar signs over a blank line, as `$x {++a`, a blank line and `b++}$`, keeps the lines together.

## Nesting Rules

- CriticMarkup patterns **cannot be nested** within the same type
- Comments are the exception: a comment can hold its replies, `{>>note {>>reply<<}<<}`, and its `<<}` is the one after theirs (see [Comment](#comment-text))
- When patterns appear nested, only the first complete pattern is recognized
- Different CriticMarkup types can appear adjacent to each other (e.g., highlight followed by comment)

## Combined Operations

The extension provides combined commands that pair annotations with comments:

- **Comment and highlight**: `{==text==}{>>comment<<}`
- **Comment and mark as addition**: `{++text++}{>>comment<<}`
- **Comment and mark as deletion**: `{--text--}{>>comment<<}`
- **Comment and substitution**: `{~~old~>new~~}{>>comment<<}`

## Overlapping Comments

Standard CriticMarkup comments cannot overlap. Manuscript Markdown extends the syntax with ID-based comment ranges that support overlapping, nesting, and shared boundaries. See [Manuscript Extensions — Overlapping Comments](specification.md#overlapping-comments) for the full syntax reference.

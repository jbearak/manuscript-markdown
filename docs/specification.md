# Manuscript Markdown Specification

Manuscript Markdown extends standard Markdown with CriticMarkup annotations, citations, footnotes, and custom extensions for manuscript editing.

For a first draft, start with the [paper example](guides/research-paper.md) or [technical manual](guides/documentation.md). Use this reference to look up a particular construct.

| Task | Syntax |
| --- | --- |
| Set up a document | [YAML](#yaml-frontmatter) · [Fonts](#heading-and-title-font-configuration) · [Spacing](#line-spacing-and-paragraph-indent) · [Custom styles](#custom-styles) · [Page breaks](#page-breaks) · [Page orientation](#page-orientation-sections) |
| Structure a paper | [Include sections](#including-markdown-files) · [Line breaks](#line-breaks) · [Footnotes](#footnotes) · [Bibliography placement](#bibliography-placement) |
| Cite and refer | [Citations](#citations) · [BibTeX](#bibtex-companion-file) · [Figures](#figures) · [Table captions](#table-captions) · [Cross-references](#cross-references) |
| Present data | [Table formats](#tables) · [Table settings](#table-formatting) · [Equations](#latex-equations) · [Images](#images) · [Mermaid](#mermaid-diagrams) |
| Review text | [CriticMarkup](#criticmarkup) · [Highlights](#color-highlights) · [Comment attribution](#comment-attribution) · [Overlapping comments](#overlapping-comments) |

See also [syntax limitations](#known-limitations) and [Word conversion limits](converter.md#known-limitations).

## YAML Frontmatter

Manuscript Markdown files may begin with a [YAML](https://yaml.org) frontmatter block delimited by `---`. The `title` field stores the document title:

```yaml
---
title: My Document Title
author: Jane Smith
csl: apa
locale: en-US
zotero-notes: in-text
timezone: -05:00
bibliography: shared/references
---
```

Export reads only the keys at the start of a line. YAML reads a key indented under another as part of that key's value, so export ignores it, and warns when it's a key export would otherwise read, as the editor does. For example, Pandoc's `author:` with `  name: Jane` and `  title: Prof` under it sets no title. The keys under `styles:` and `crossref:` are read as described below.

Multi-paragraph titles use multiple `title` entries:

```yaml
---
title: First Paragraph of Title
title: Second Paragraph of Title
---
```

Import writes a line break in a Word title paragraph the same way, each line of the paragraph in a `title` entry of its own, which export writes as a Title paragraph. So does a page or column break between the paragraph's text. It writes no entry for a break at the paragraph's start or end, or for the spaces beside one.

The frontmatter may also include citation-related fields (`csl`, `locale`, `zotero-notes`) and metadata (`author`, `timezone`). See [converter](converter.md) for details on how these fields are handled during conversion.

| Field | Description |
|-------|-------------|
| `title` | Document title. Multiple `title:` entries create multi-paragraph titles. |
| `author` | Document author. Written as `dc:creator` in Document Properties on DOCX export. |
| `csl` | CSL style short name (e.g., `apa`, `chicago-author-date`) or absolute path to a `.csl` file. Controls citation and bibliography formatting. Defaults to `apa`. Non-bundled styles are downloaded automatically by the converter on first use. |
| `locale` | Locale override for citation formatting (e.g., `en-US`, `en-GB`). Defaults to the style's own locale. |
| `zotero-notes` | Zotero note type: `in-text` (default), `footnotes`, or `endnotes`. Legacy alias: `note-type`. |
| `notes` | Controls footnote/endnote OOXML generation: `footnotes` (default) or `endnotes`. See [Footnotes](#footnotes). |
| `timezone` | Local timezone offset (e.g., `+05:00`, `-05:00`) for comment and revision dates. Kept through a DOCX round trip, with comment dates written in it; import doesn't add it. |
| `bibliography` | Path to a `.bib` file for citation resolution. Aliases: `bib`, `bibtex`. The `.bib` extension is optional. Relative paths resolve from the `.md` file directory, then workspace root. `/`-prefixed paths resolve from workspace root, then as absolute OS paths. Falls back to `{basename}.bib` if not found. |
| `font` | Body font family for non-code styles. No default (uses rendering application's default). Export gives it to the body's styles, quotes, alerts and notes among them. On import, it's given only where export with the document as its template would leave the fonts each style shows Latin text in as they were, for ASCII text and for the rest, as accented letters (`w:ascii` and `w:hAnsi`). So a document whose quotes or notes show a font of their own, or whose accented letters are in another font, reads back without it, and export with the document as its template keeps their fonts. The title, tables and custom styles then get the font they show from Normal as their own `title-font`, `table-font` or style `font`, as export without a template gives them Calibri without one, a custom style the document records without a font (`MANUSCRIPT_CUSTOM_STYLES`) too, and the same goes for the headings' `header-font`. What the other font keys change doesn't count: `font` is left out only where export with it gives some style other fonts than export without it. A recorded custom style without a font gets the font it shows as its own unless import gives that font as `font`: where import gives another, as a theme font's typeface beside the font named in Normal, which the style names, and where it gives none. |
| `code-font` | Monospace font family for code styles. Default: Consolas. |
| `font-size` | Body font size in points. Default: 11. |
| `code-font-size` | Code font size in points. Default: 10. When `font-size` is specified without `code-font-size`, the code font size is automatically set to 1pt less than the body font size, preserving the default size difference. |
| `table-font` | Table font family. Falls back to `font` if not set. |
| `table-font-size` | Table font size in points. When `font-size` is specified without `table-font-size`, the table font size is automatically set to 2pt less than the body font size. |
| `table-col-widths` | Column width ratios for tables. Accepts space-separated (`2 1 1`), comma-separated (`2,1,1`), array (`[2, 1, 1]`), `equal`, or `auto`. Last value repeats for tables with more columns. Default: `auto` (Word auto-sizing). |
| `table-borders` | Table border style: `horizontal` (gray row separators, default), `solid` (all borders), or `none`. |
| `table-digits` | Digits after the decimal mark in table numbers: `source` or an integer from 0 to 1000. The safety limit bounds generated document size and prevents a precision setting from exhausting memory. |
| `table-decimal-mark` | Table decimal mark: `source`, `point`, `comma`, or `midpoint`. |
| `table-digit-grouping` | Table digit grouping: `source`, `none`, `comma`, `period`, `space`, or `thin-space`. |
| `values` | Files whose values `{{< var key >}}` and `{{< cell B2 >}}` show: a `.json`, `.yaml`, `.yml`, `.csv`, `.tsv`, `.tab`, `.xlsx`, `.dta` or `.rds` path ([models need R](values.md#models)), or a list of them, or in a section the [paper whose settings it uses](values.md#a-paper-in-sections), as `../paper.md`. Each file takes an optional `prefix=name`, an optional `digits=N` (or `digits=source`) that replaces `value-digits` for that file's numbers (not those shown as p-values), an optional `from=analysis.R` that warns when the script is newer than the file, optional `est=`, `lo=` and `hi=` or `ci=` field mappings, and for a table an optional `header-row=N`. See [Values from your analysis](values.md). |
| `value-format-NAME` | Quoted plain-text template for `{{< var key format=NAME >}}` and `{{< cell B2 format=NAME >}}`. Built-ins are `est`, `lo`, `hi`, `ci`, `est-ci`, `apa`, `apa-ci`, `nejm`, `nejm-ci` and `p`. Use `{est}`, `{lo}`, `{hi}` and, for rows, field names such as `{p.value}`. Shortcode mappings override file defaults. Shortcode `digits=` rounds only the three parts. A placeholder can take its own number format after a colon, as `{est:2}` or `{p.value:p}`. See [Estimates and intervals](values.md#estimates-and-intervals). |
| `value-digits` | Digits after the decimal mark in numbers that `{{< var >}}` and `{{< cell >}}` show, an Excel cell's in place of the digits Excel shows: `source` or an integer from 0 to 99. A shortcode's own `digits=` wins, then `digits=` on the file's line in `values:`. Neither default changes a number shown as a p-value, as with `style=p` or `format=apa` (see [Digits for one file](values.md#digits-for-one-file)). |
| `value-decimal-mark` | Decimal mark for those numbers: `source`, `point`, `comma`, or `midpoint`. |
| `value-digit-grouping` | Digit grouping for those numbers: `source`, `none`, `comma`, `period`, `space`, or `thin-space`. |
| `value-leading-zero` | `false` to drop the zero before the decimal mark (`.05`) in those numbers, `true` to write it. Unset, a number keeps one, except that a zero a cell's text leaves off, as `.05 (.01 to .09)`, stays off. A shortcode's `leading-zero=` wins. |
| `value-minus-sign` | The sign of negative numbers: `minus` for a true minus sign (−), `hyphen` for a hyphen (-), even where the file has −, or `source` (default) for the file's own. |
| `value-rounding` | `half-up` (default) or `half-even`, how `digits=` rounds a tie in a JSON, YAML, CSV or TSV number. |
| `value-strict` | `true` to stop export, writing nothing, while any value has a warning. Default `false`. The CLI's `--strict` does the same. |
| `header-font` | Heading font family. Accepts a single value or a comma-separated list for per-level control (H1–H6). Falls back to `font` if not set. With a template, export sets a font as a style's `w:ascii` and `w:hAnsi`, in place of a theme font there, and keeps what the style names for other scripts, as `w:eastAsia`, for this and the other font keys. |
| `header-font-size` | Heading font sizes in points. Accepts a single value or a list separated by commas or spaces (`14pt 12pt`). Overrides proportional scaling from `font-size`. |
| `header-font-style` | Heading font styles. Default: `bold`. See [valid font style values](#heading-and-title-font-configuration) below. |
| `title-font` | Title paragraph font family. Accepts a single value or a comma-separated list (one per title paragraph). Falls back to `font` if not set. |
| `title-font-size` | Title paragraph font sizes in points. Accepts a single value or a list separated by commas or spaces. |
| `title-font-style` | Title paragraph font styles. Same values as `header-font-style`. No default style. |
| `code-background-color` | Code block and inline code background color. A 6-digit hex value (e.g., `E8E8E8`) enables shading mode; `none` or `transparent` falls back to indentation-based inset mode. Default: `E8E8E8` (shading mode). Alias: `code-background`. |
| `code-font-color` | Code block and inline code text color. A 6-digit hex value (e.g., `2E2E2E`). Default: `2E2E2E`. Alias: `code-color`. |
| `code-block-inset` | Border width for code blocks in shading mode, in eighths of a point (`w:sz`). A positive integer. Default: `48`. Does not affect inline code. |
| `blockquote-style` | Word paragraph style for blockquotes: `Quote`, `IntenseQuote`, or `GitHub` (gray left border bar). Case-insensitive. Default: `GitHub`. Overrides the VS Code setting. Kept through a DOCX round trip. Without one stored by export, as in a document from Word, import sets it from the style most of the document's quote paragraphs are in, not counting alerts. |
| `callout-labels` | Whether alert callouts show their type label (for example, **Note** or **Warning**) in preview and DOCX output. Accepts only `true` or `false`. Default: `true`. When `false`, the label row is hidden while the callout body, type, colors, border, and other styling are preserved. |
| `colors` | Named color scheme for alert callouts: `github` or `guttmacher`. |
| `pipe-table-max-line-width` | Maximum line width for pipe tables in DOCX→MD conversion. Tables wider than this fall back to HTML. `0` disables pipe tables entirely. Default: `120`. Overrides the VS Code `pipeTableMaxLineWidth` setting but is itself overridden by the CLI `--pipe-table-max-line-width` flag. |
| `grid-table-max-line-width` | Maximum source line width for grid tables. Tables wider than this fall back to HTML, unless their cells hold what an HTML cell can't (see [Format Selection on DOCX→MD Conversion](#format-selection-on-docxmd-conversion)). Default: inherited from `pipe-table-max-line-width`. |
| `breaks` | When `true`, bare newlines within a paragraph are treated as hard line breaks (`<w:br/>`) in DOCX output. When `false` (default), bare newlines are soft breaks rendered as spaces — use a trailing `\` for an explicit hard line break. See [Line Breaks](#line-breaks). |
| `line-spacing` | Line spacing for body text: `single`, `1.5`, `double`, or a numeric multiplier (e.g., `1.8`). When set to a non-single value (other than the default 1.15), inter-paragraph spacing is removed and first-line paragraph indentation is automatically enabled (see [Line Spacing and Paragraph Indent](#line-spacing-and-paragraph-indent)). |
| `paragraph-indent` | First-line paragraph indentation in inches (e.g., `0.5`, `0.3`). Auto-enabled at 0.5 inches when `line-spacing` is non-single. Set to `none` to disable auto-indent while keeping line spacing. |
| `bibliography-hanging-indent` | When `true` (default), bibliography entries use a hanging indent (0.5 inch) with single-line spacing regardless of document line spacing. Set to `false` to disable. |
| `styles` | Custom paragraph style definitions. A YAML map of style names to property objects. See [Custom Styles](#custom-styles). |
| `crossref` | The words of captions, as Quarto's keys indented under it: `fig-title`, the word before a figure's number (default `Figure`), `tbl-title`, a table's (default `Table`), and `title-delim`, what goes between the number and the caption's text (default `:`). Export reads no other key of Quarto's there. See [Figures](#figures) and [Table Captions](#table-captions). |
| `fig-cap-style` | Name of a [custom style for numbered figures](#styles-for-numbered-captions). Defaults to `figure-caption` if defined, then `figured-caption`. |
| `tbl-cap-style` | Name of a [custom style for numbered tables](#styles-for-numbered-captions). Defaults to `table-caption` if defined. |
| `fig-cap-location` | Where a figure's caption goes: `bottom` (default) or `top`. See [Figures](#figures). |
| `tbl-cap-location` | Where a table's caption goes: `top` (default) or `bottom`. See [Table Captions](#table-captions). |
| `diagram-font` | The font of Mermaid diagrams' text in Word and PDF export, and in a preview that draws them as exported. Default: Calibri. See [Mermaid Diagrams](#mermaid-diagrams). |

### Keys for Other Tools

Frontmatter can hold keys that Manuscript Markdown doesn't read, such as Pandoc's `date`, `subtitle`, `abstract`, `keywords` and `lang`, or Quarto's `format` and `execute`, and a `crossref` with none of the keys export reads (see [Figures](#figures)). Export doesn't show them in the Word document. It keeps them in the document's custom properties (`MANUSCRIPT_FRONTMATTER_UNUSED_KEYS_*`, see [converter](converter.md#yaml-frontmatter)), and import writes them back as you wrote them, with their quotes, literal and folded values, mappings, lists and comments:

```yaml
---
title: A Study of Things
date: 2024-05-01
# Quarto
format:
  docx:
    toc: true # a table of contents
abstract: |
  First paragraph.

  Second paragraph.
author: Jane Smith
---
```

After a trip through Word, `title` and `author` come from the document, so an edit made in Word wins, and the other keys come back as written, in their places among them. If a co-author deletes the title in Word, `date` becomes the first key and the others keep their order. A key the Word document adds, such as a title typed in Word where the Markdown had none, goes after the others, as it does without them. A comment goes with the key after it, and a blank line with the kept key next to it. Comments before the keys import writes, and blank lines between two of them, are dropped, as before.

A Word document without those properties, such as one created in Word or exported by an earlier version, imports as before, without those keys.

Export doesn't read a key indented under another (see above), so a key with one under it, such as `format` with `font: Arial` in its mapping, comes back as written. So does a key export reads whose value is the lines under it, such as Pandoc's `author:` with `name: Jane` under it: import writes it as written in place of the document's author, which can't hold those lines. A key in quotes that names a setting, such as `"title"`, isn't kept.

Kept keys come back with their lines exactly as written, including spaces at line ends and the blank lines a `|+` or `>+` value keeps at the end of the frontmatter.

Nothing is kept, and import writes the frontmatter as before, where the frontmatter isn't a plain block mapping with each key at the start of its line: a flow mapping in `{` and `}`, frontmatter indented as a whole, a `?` key, a `...` line, or a plain value that goes on at the start of the next line.

Nothing is kept either where a value in quotes, or a flow list or mapping in `[` and `]` or `{` and `}`, goes on past its line, as `abstract: "First line` with the rest on the next lines, or where a key in quotes holds an escape, as `"\x74itle"` or `'it''s'`. A literal or folded value (`|` or `>`) can run over as many lines as it needs. Nothing is kept either where a key that isn't kept defines an anchor, such as `title: &t Title`, since a kept key could refer to it.

### Heading and Title Font Configuration

The `header-font`, `header-font-size`, and `header-font-style` fields control heading typography independently of body text. Each field accepts a single value (applied to all heading levels) or a comma-separated list of up to six values (one per heading level H1–H6).

The `title-font`, `title-font-size`, and `title-font-style` fields provide the same per-element control over title paragraphs, where each array element maps to a successive title paragraph.

Two equivalent syntaxes are available for specifying multiple values:

**Bare comma-separated** (simpler, more casual):
```yaml
---
header-font: Georgia, Palatino, Helvetica
header-font-size: 24, 20, 16
header-font-style: bold-italic, bold, normal
---
```

**YAML inline array** (more formal):
```yaml
---
header-font: [Georgia, Palatino, Helvetica]
header-font-size: [24, 20, 16]
header-font-style: [bold-italic, bold, normal]
---
```

Both syntaxes are equivalent and produce identical results. Sizes can also be separated by spaces, as in `header-font-size: 14pt 12pt`, which means the same as `[14pt, 12pt]`. Separate fonts and styles with commas: a font's name can contain spaces, and a style combines its parts with `-`, as in `bold-italic`. In a bracketed list, you can quote individual items, as in `header-font: ["Times New Roman", 'Arial']`.

When an array has fewer than six elements, deeper heading levels inherit the last specified value. For example, `header-font: Georgia, Palatino` sets H1 to Georgia and H2–H6 to Palatino.

Title font fields work the same way, with array elements mapping to title paragraphs by position:

```yaml
---
title: Main Title
title: Subtitle
title-font: Georgia, Palatino
title-font-size: 28, 20
title-font-style: bold, italic
---
```

The `title` field also supports inline array syntax as a secondary alternative to repeated keys:

```yaml
---
title: [Main Title, Subtitle]
---
```

Quote a title that contains a comma inside the list, as in `title: ["One, two", Subtitle]`. To keep the brackets in a single title, quote the whole value, as in `title: "[Draft, revised]"`.

A YAML block list works too, for `title` and for the keys that take an inline array:

```yaml
---
title:
  - Main Title
  - "Subtitle: With a Colon"
header-font:
  - Georgia
  - Palatino
---
```

Export reads each item as it reads a value written after the key, in quotes or not: a `title` list as `title` repeated, an item with no value as an empty title paragraph, and a list of `header-font`, `header-font-size`, `header-font-style`, `title-font`, `title-font-size`, `title-font-style` or `table-col-widths` as its inline array. Blank lines and comments can go between the items. An item is one line. Where one goes on past its line, or opens a quote it doesn't close there, export reads the line alone, as it reads a value after a key that goes on, and warns.

A list under a key that takes one value, as `author:` then `- Jane Doe`, gives that key the value it would get written as the key repeated, one item per key: the last for `author`, the first for `bibliography`. With more than one item, export warns that it used only one.

An item with `: ` in it, as `- Main Title: A Subtitle`, is a mapping, as YAML reads it, not text: export leaves it out and warns, so put such an item in quotes. Import writes a title as repeated `title` keys and the other keys as before, which export reads the same way.

Valid font style values: `bold`, `italic`, `underline`, `smallcaps`, `allcaps`, `center`, `normal`, or hyphenated combinations (e.g., `bold-italic`, `bold-center`, `bold-smallcaps`). `smallcaps` and `allcaps` are mutually exclusive. `normal` means no bold, no italic, no underline — useful for headings, which default to bold. `normal` may only appear alone (not in hyphenated combinations). Hyphenated combinations are order-independent.

On import, `header-font-style` and `title-font-style` give the font style each heading and title style shows in Word, including what a style inherits from the style it's based on, or else from the document defaults, where it doesn't set bold, italic, underline, caps or alignment itself. A style that turns on small caps and inherits all caps, or the reverse, reads as `allcaps`.

Export also writes each title's font style on its runs and its centering on its paragraph, which Word shows over the Title style's, so `title-font-style` gives each title what it sets itself first: a toggle all its runs set alike, and the alignment of its paragraph.

On export with a template, a heading or title style keeps its own explicit off, such as `<w:i w:val="0"/>` or a `<w:jc>` that doesn't center, for what its font style leaves out. Where it has none, and its font style leaves out something the style it's based on, or the document defaults, turn on, it gets that property turned off explicitly, so Word shows the font style the frontmatter gives.

Export finds the style it's based on as import does: by the template's ID for a built-in style, as `berschrift1` for Heading 1 in a template from German Word, or by an ID that differs only in case, and with a style written as `<w:style .../>`, which has no content, as its tag alone.

A title paragraph can override the shared Title style. When all its text runs specify the same font or the same size, import keeps that setting for the paragraph. For example, a 26-point title and a 17-point subtitle give `title-font-size: [26, 17]`. If the runs disagree, import uses the style for that setting.

Likewise, `header-font`, `header-font-size`, `title-font` and `title-font-size` give the font and size each heading and title style shows in Word, inherited the same way where the style doesn't set them, and Word's 10pt where nothing does. A size appears only where some heading, or the title, shows one other than export would give it without that key: its default, scaled by `font-size` if there is one. A theme font alone adds no `font`, `header-font` or `title-font`, so a document in Word's own theme fonts reads back without them.

A font named beside a theme font, as an older Word writes it, reads as the theme font's typeface, which Word shows, for `font` and `code-font` as for a heading. Export gives `code-font` to inline code too, so where that typeface isn't the font named, Code Block's theme font gives `code-font` only where Code Char shows it as well.

`table-font` gives the font tables show, as `title-font` does the title's: one named in the Table Paragraph style or the styles it's based on, and with a `font`, which export gives tables without a `table-font`, a theme font too, by its typeface.

Where some heading has a named font, or there is a `font`, which export gives a heading or the title without one, `header-font` and `title-font` give the font each shows: a theme font by its typeface in the document's theme, the part its relationship names, and a heading with no font at all the one export gives a heading without one, `font` or else Calibri, so the headings keep their places.

A font key sets a style's font for ASCII text and for the rest of Latin text alike (`w:ascii` and `w:hAnsi`), so where a heading, the title, Table Paragraph or Code Block shows the two in different fonts, as in two theme fonts, import gives no `header-font`, `title-font`, `table-font` or `code-font`, and export with the document as its template keeps both.

### Font Customization Example

```yaml
---
font: Georgia
code-font: Fira Code
font-size: 12
code-font-size: 10
---
```

### Table Formatting

Manuscript Markdown provides per-table directives and document defaults for controlling table appearance and numeric display.

| Setting | Frontmatter | Comment directive | `data-` attribute | Notes |
|---------|:-----------:|:-----------------:|:-----------------:|-------|
| `table-font` | ✓ | ✓ | `data-font` | Falls back to `font` |
| `table-font-size` | ✓ | ✓ | `data-font-size` | Auto-shrink: body size − 2pt |
| `table-col-widths` | ✓ | ✓ | `data-col-widths` | `auto`, `equal`, or ratios |
| `table-orientation` | — | ✓ | `data-orientation` | Per-table only; see [Page Orientation Sections](#page-orientation-sections) |
| `table-borders` | ✓ | — | — | Frontmatter only |
| `table-digits` | ✓ | ✓ | `data-digits` | Digits after the decimal mark |
| `table-decimal-mark` | ✓ | ✓ | `data-decimal-mark` | `source`, point, comma, or midpoint |
| `table-digit-grouping` | ✓ | ✓ | `data-digit-grouping` | Three-digit groups; spaces are nonbreaking |

Per-table directives override frontmatter defaults for that table only. For pipe and grid tables, place an HTML comment before the table (`<!-- table-font-size: 9 -->`). For HTML tables, use `data-` attributes on the `<table>` element (`data-font-size="9"`). Multiple directives can precede the same table. A table keeps its own directive or attribute through a DOCX round trip even where its value is the document's, such as `<!-- table-font-size: 9 -->` with the automatic 9pt, so it still holds if the document's changes.

Priority (highest to lowest): per-table override → frontmatter default → built-in default.

A table's settings, and its format as a pipe, grid or HTML table, go to Word and back with the table, not its place in the document's order of tables: export stores each table's first row and text, and import gives each table the settings of the one export wrote that it is. So where Word adds or deletes a table before it, a table keeps its own, and one Word adds takes none. Import matches the tables alike in all their text in order, then, between them, one whose cells were edited in Word by its first row, and then the rest by their order, where as many are left on each side.

#### Numeric Table Formatting

The three numeric settings inherit independently. An omitted per-table property inherits the document value; an explicit `source` cancels that inherited property and preserves the source display. `table-digits: N` rounds or pads numeric values to exactly N decimal places. Separator-only changes preserve source precision and trailing zeroes, so `12.30%` becomes `12·30%`, not `12·3%`.

```markdown
<!-- table-digits: 2 -->
<!-- table-decimal-mark: midpoint -->
<!-- table-digit-grouping: thin-space -->
```

Known limit: number formatting reads a `<!--` with no `-->` after it in its paragraph, as in `a <!-- b`, as a comment that runs to the next `-->` in the document, even in a later paragraph. A number directive it covers doesn't apply, and a table it covers keeps its source format. The same holds for `a \<!-- b`, which is how import writes Word's own `<!--`. Write the text as `a &lt;!-- b` or put it in a code span, and the directive applies again.

Excel cells use Excel's displayed value and number format by default; Stata cells use their display format. Percent, currency, and scientific semantics are retained. Value labels, missing values, dates, Booleans, and identifiers are not treated as ordinary numbers. Markdown and CSV/TSV cells are formatted only when the whole cell matches a strict numeric or statistical grammar; ambiguous punctuation is left unchanged. A pipe or grid cell containing dollar-delimited math keeps the equation as written, even when the expression contains only numbers and arithmetic signs. Decimal and grouping settings that use the same character are invalid.

#### Table Font Configuration

The `table-font` and `table-font-size` frontmatter fields control table typography independently of body text.

**Auto-shrink behavior**: When `font-size` is specified without an explicit `table-font-size`, tables automatically use a font size 2pt smaller than the body font size. For example, `font-size: 12` produces 10pt table text. Setting `table-font-size` explicitly disables auto-shrink. Setting `table-font` alone does not affect the 2pt reduction — it only changes the font family while auto-shrink still applies to the size.

**Per-table overrides** allow individual tables to use different font settings. Two mechanisms are supported:

**HTML comment directive** — place a comment immediately before the table. Supported directives: `table-font-size` and `table-font`.

```markdown
<!-- table-font-size: 8 -->
| Column A | Column B |
|----------|----------|
| data     | data     |
```

**HTML `<table>` data attributes** — for HTML tables, use `data-font-size` and `data-font` attributes:

```html
<table data-font-size="8" data-font="Arial Narrow">
  <tr><td>data</td><td>data</td></tr>
</table>
```

**Priority** (highest to lowest): per-table override → document-level frontmatter → auto-shrink default.

A table's font is for its text, not its inline code, which shows in the code font (`code-font`, or Consolas) in a table as it does outside one, whatever the table's font, its own or the document's. The table's size is for its inline code too.

Per-table overrides are preserved through DOCX round-trips: comment directives and data attributes are re-emitted on conversion back to Markdown.

A table's size is the one Word shows: where Word sets a size on all of a table's text, as when the table is selected and resized, import writes it as the table's `table-font-size` directive or `data-font-size`, whether or not it had one, the document's size for tables too, which Word's setting keeps if the document's changes.

Text in the table paragraph style with no size of its own takes that style's size, or its base's, and where that's the document's size for tables, the one the frontmatter import writes gives a table, its `table-font-size` or else two points under its `font-size`, the table has no directive, unless its directive was for that size, but where any of the text has that size of its own, the table has it as its own too.

Import changes or drops a table's directive only where it can tell the size Word shows all of the table's text in: it applies the styles in the order Word does, each over the last: the document's defaults, the default paragraph style where a paragraph has no style of its own, the table's style, the paragraph's style, the run's character style, and the run's own properties, so in a paragraph with no style of its own, a table style that marks a run right-to-left goes over a mark in Normal, though not in one of the table paragraph style, which takes Normal's mark through its base.

It follows each style's base, matches a style's ID whatever its case, reads a style with no `w:type` as a paragraph style, which can be the default one, takes nothing from `DefaultParagraphFont`, `TableNormal` or `NoList`, whose properties and base Word ignores, and takes the complex script size of a run that it or its style marks right-to-left or complex script, and the size for the rest of any other, as Word does whatever the run's characters, so Arabic or Hebrew that nothing marks shows in the size for the rest.

A table whose text takes its size from another paragraph or character style, or from the table's style, or that a style hides, keeps the size it had, as the style may be what gives it that size. A style hides text where it turns its hidden property on, not where it turns it off, as `<w:vanish w:val="0"/>`.

Each size is read as Word reads it: as a number of half-points, so `14`, `014`, `+14` and ` 14 ` are one size, 7 points, or as a measure in points, as `7pt`, rounded down to a half-point, so `7.4pt` is 7 points too. Word ignores a size in inches, centimeters or millimeters, and isn't known to read one in picas, so import reads none of them, and the table keeps the size it had.

Where Word shows more than one size in a table, which Markdown has no setting for, the table keeps the size it had: its symbols, tabs, hyphens, line breaks and notes' reference marks count, but not a picture, which Word shows in no size, nor a field's code, a comment's reference or a bookmark, which show nothing.

An embedded table's directive, before its embed directive, is read the same way, from the embed's first table where it has more than one, as export gives the directive to that table only.

A table keeps the size it had, too, where it has anything import doesn't read all of. Import reads a table's rows, cells and paragraphs, and the runs in a paragraph, a link, a tracked change, a content control, a smart tag, a simple field or a custom XML element. A table with anything else keeps its size: an equation, whose parts, as a radical or a delimiter, show in sizes of their own; a table in a cell, whose text takes its own table's style; a phonetic guide; alternate content, of which Word shows one choice; a text box; or an element import doesn't know.

So it goes for a table's font, as its `table-font` directive or `data-font`: the one Word sets on all of its text, by its name, as `Arial`, each character in the font Word picks for it from a run's: its complex script font for all of a run that it or its style marks right-to-left or complex script, or else the one Word gives the character's range of Unicode, by the table in [MS-OI29500](https://learn.microsoft.com/en-us/openspecs/office_standards/ms-oi29500/aef3c9a6-5d6c-434b-90b7-85e761fd8e62): its ASCII font for ASCII and for Hebrew and Arabic, its East Asian font for East Asian text, as Chinese, Japanese and Korean and their punctuation and forms, and its font for the rest otherwise, as for Latin letters, Greek or Thai, but its East Asian font for some of those, as Greek, Cyrillic, symbols and punctuation, where the run's hint is East Asian, and its ASCII font for East Asian text too where the East Asian one is Times New Roman and its ASCII font and its font for the rest are one.

Text in the table paragraph style with no font of its own takes that style's, or its base's, and where that's the document's font for tables, the one the frontmatter import writes gives a table, its `table-font` or else its `font`, or else Calibri, export's default, which import writes no `font` for, for ASCII and the rest, the table has no directive, unless its directive was for that font, but where any of the text has that font of its own, or shows in the style's East Asian or complex script font, as Greek in a run whose hint is East Asian or Hebrew in runs marked right-to-left, which the frontmatter has no font for, the table has it as its own too.

The table keeps the font it had where Word shows more than one, as one for its ASCII characters and another for the rest, or a theme's body or heading font, which Word sets by the theme, with no name to write, or a symbol's font of its own, and where its text takes its font from another paragraph or character style or from the table's style, or has a note's reference mark, whose characters may be in any of a run's fonts, unless they're all one, or some Latin letters with accents, as é or ā, in a run whose hint is East Asian, which Word shows in its font for the rest or its East Asian font by the run's language or the East Asian font's character set, unless they're one.

Export sets a table's font only as the font for ASCII and the rest, and marks no run right-to-left or complex script and gives none a hint, so it shows East Asian text, as Chinese, Japanese or Korean, in the document's East Asian font, whatever the table's font: a table with any East Asian text keeps the font it had, whatever font Word shows it in, as a directive for that font wouldn't show the text in it.

Text Word shows in its East Asian or complex script font only by its run's hint or marks, as that Greek or Hebrew, export shows in the table's font, so Word's font for it comes back. Its inline code doesn't count, as a table's font isn't for it: the table's font is the one Word shows the rest of its text in, whatever font Word shows the code in.

#### Table Column Widths

The `table-col-widths` frontmatter field controls column width ratios for all tables in the document.

**Accepted formats**: space-separated (`2 1 1`), comma-separated (`2,1,1`), array (`[2, 1, 1]`), the keyword `equal` (all columns same width), or `auto` (explicit no-op — uses Word's default auto-sizing).

**Repeat-last-value**: when a table has more columns than specified ratios, the last ratio is repeated. For example, `2 1` applied to a 4-column table produces ratios `2 1 1 1`.

**Per-table overrides** allow individual tables to use different column widths:

**HTML comment directive** — place a comment immediately before the table:

```markdown
<!-- table-col-widths: 2 1 1 -->
| Wide Column | A | B |
|-------------|---|---|
| data        | 1 | 2 |
```

**HTML `<table>` data attribute** — for HTML tables, use `data-col-widths`:

```html
<table data-col-widths="2,1,1">
  <tr><td>Wide</td><td>A</td><td>B</td></tr>
</table>
```

**`auto` keyword**: use `auto` in a per-table directive (`<!-- table-col-widths: auto -->` or `data-col-widths="auto"`) to override a frontmatter default and restore Word's default auto-sizing for that specific table. In frontmatter (`table-col-widths: auto`), it acts as an explicit no-op that round-trips through DOCX.

**Priority** (highest to lowest): per-table override → frontmatter default → auto (Word default).

A table with set widths spans its column: the width of its section's text, between its margins and any binding gutter, or the narrowest of the template's columns, which each section takes, fitted to that text, or, in a footnote, one of the footnotes' own columns, where the template gives them some. Without set widths, the table's grid, which Word Online sizes it by, divides that same width, while Word itself sizes the table to its content.

Per-table overrides and frontmatter defaults are preserved through DOCX round-trips, a per-table override even where it's the frontmatter's.

### Page Breaks

`{{< pagebreak >}}` on a line of its own, with a blank line before and after it, starts a new page, as in Quarto:

```markdown
The last paragraph of the paper.

{{< pagebreak >}}

# Appendix
```

Word gets a page break in a paragraph of its own, as `Ctrl+Enter` makes one. The preview shows a dashed line. Import writes `{{< pagebreak >}}` for a page break alone in its paragraph in Word, with any tracked change or comment on it.

Among other text, or in a list, quote, table, heading or footnote, the shortcode is text, and the editor, preview and export warn of it. A page break beside text in Word comes back as [a line break or nothing](#line-breaks).

Don't put one right before a landscape or portrait fence, which starts a new page itself. The two together leave a blank page.

### Page Orientation Sections

Orientation fences (`<!-- landscape -->` / `<!-- portrait -->`) isolate content on its own page with page breaks before and after. Two common use cases: fitting a wide table on a landscape page, or isolating a table or figure on its own portrait page with explicit section breaks.

#### Landscape

Use `<!-- landscape -->` / `<!-- /landscape -->` fencing to place content on landscape-oriented pages. All content between the fences — including table titles, notes, and the table itself — is rendered on landscape pages in the DOCX output.

```markdown
<!-- landscape -->

Table 1. Regression Results

| Variable | Model 1 | Model 2 | Model 3 | Model 4 | Model 5 |
|----------|---------|---------|---------|---------|---------|
| X1       | 0.42    | 0.38    | 0.41    | 0.39    | 0.40    |

Note: Standard errors in parentheses.

<!-- /landscape -->
```

For a single table without title or notes, use the `data-orientation` attribute on the `<table>` tag or a comment directive:

```html
<table data-orientation="landscape">
  <tr><td>wide content</td></tr>
</table>
```

```markdown
<!-- table-orientation: landscape -->

| A | B | C | D | E |
|---|---|---|---|---|
| 1 | 2 | 3 | 4 | 5 |
```

#### Portrait

Use `<!-- portrait -->` / `<!-- /portrait -->` fencing to explicitly place content on portrait-oriented pages. This is useful for isolating a table or figure on its own page, or creating explicit section breaks between portrait content.

```markdown
<!-- portrait -->

Content on a portrait-oriented page.

<!-- /portrait -->
```

For a single table, use the `data-orientation` attribute or a comment directive:

```html
<table data-orientation="portrait">
  <tr><td>content</td></tr>
</table>
```

```markdown
<!-- table-orientation: portrait -->

| A | B |
|---|---|
| 1 | 2 |
```

#### Shared behavior

- Orientation sections produce OOXML section breaks. The page size and margins are derived from the template document's own section properties if available, not a tracked change's old ones, defaulting to US Letter with one-inch margins. The page size and margins are read as Word reads them, the section's own and not an extension's that Word ignores, whatever prefix the template gives them, and the margins keep the declarations they use, with the namespaces the template makes ignorable ignorable on them, as an extension's attribute.

  The template's headers, footers and page number format continue through them, and the page numbers count on through them. Export reads the template's header and footer references, title page and page numbering as Word reads them, by their namespace, whatever prefix the template gives it, and with the declarations they use, also where markup compatibility's alternatives hold them, from the choice Word reads or else the fallback, or where an extension's wrapper that `mc:ProcessContent` names holds them.

  It reads them only from the sections Word reads: not from a section in a branch of markup compatibility's alternatives that Word doesn't read, or in an extension's element that Word ignores. Where a section's properties break Namespaces in XML where they are, as with a prefix that nothing binds, which makes Word refuse the template, export reads none of them.

  The document's last section keeps the template's own section properties as Word reads them, which Word writes when it saves: the choice or fallback Word reads in place of markup compatibility's alternatives, and a wrapper's content in place of the wrapper. Wherever export takes the template's section properties as Word reads them, a namespace that `mc:MustUnderstand` names among them and Word doesn't understand, which makes Word refuse to open the template, is left out of that list, so Word opens the document. It has each of the references, title page and page numbering once, as export gives it, among its properties in CT_SectPr's order.

  Each section also takes the template's own section properties, as Word gives a section it inserts those of the section it splits: margins, columns, line numbering, document grid, footnote and endnote settings, vertical alignment and the like, with the page turned to the section's orientation.

  Where markup compatibility's alternatives hold some of them, each section export adds, or whose page it turns, has in their place what Word reads of them: the first choice that needs only namespaces Word understands, or else the fallback, and so on for alternatives within those, or within a property, as a choice of columns within the columns. So does an extension's wrapper that `mc:ProcessContent` names, in an ignorable namespace Word doesn't understand: Word reads its content as its parent's, and so does export, in the wrapper's place. Each property taken out of them keeps the namespaces they declare, and those they make ignorable stay ignorable on it.

  Export knows each of the template's section properties, and markup compatibility's elements and attributes, by its namespace, whatever prefix the template gives it there. Each section, the last too, has them under export's prefixes, and a namespace the template binds to one of those has a prefix of its own.

  Where the template's columns of their own widths add up to more than a section's turned page has, they are scaled down to fit it, and where its columns would be narrower than half an inch, Word's narrowest, as equal ones spaced for a landscape page can be on an upright one, the section has one column.

  Export reads the template's page size, margins and columns in twips or in any unit OOXML allows for them, as `210mm` or `0.5in`, as import and Word read them: one in centimetres or millimetres to the nearest twip, one in another unit down to a whole twip, and a number with a plus sign as that number. A table's own section takes the template's columns too.

  Each break starts a new page, and only the first section has the template's headers, footers, title page and page number start, which the sections after it continue. A tracked change to the template's section properties, and its printer settings, stay with the last section.
- Sections are preserved through DOCX round-trips. DOCX import reads the last section's orientation from the body's own section properties, where Word keeps it, so a Word document that ends with a landscape section after another section gets fences around that section. A document of one section has its orientation as its page setup, as a template's, and gets no fences. Nor does a last section that export gave a landscape template's page, which no fence set, as a custom property records; a section after a break added in Word is still read as its page is.

  DOCX export writes a section that ends the document after another the same way, with no section break after its last paragraph, which would leave an empty last section, a blank last page, and with the template's page turned to the section's orientation where it isn't already.

  The last section after a fence or a table's own section, whether it ends in a fence or not, starts on a new page, as each section a break starts does, where the template's last section starts on the same page or on an odd or even one, in its own properties, in any of markup compatibility's alternatives among them, or in an extension's wrapper among them whose content Word reads, but not in an extension's element that Word ignores, which stays as it is. A document of one section keeps the template's.

  Where export changes the template's own last section this way, its break type, its page turned for a final fence, or its columns fitted to that page, a custom property records the template's own. An export that takes such a document as its template reads the template's own back, so its sections are laid out as the first export's were, unless that last section's page, columns or break type has changed since, as in Word, whether export changed it or not, whose layout it then takes as it is.

  They count as unchanged where they say what export wrote, in any order of attributes, under any prefix, in any unit, or by leaving out what says the default or giving it, as a break type of a new page, no line between columns, or no space after a column, or in what Word ignores of them, as the number of columns of their own widths, the space after the last of them, or the widths of columns of equal width.
- **Nested fences**: An opening fence inside an already-open block of the same type is treated as a close followed by an open (a section break) and produces a warning. DOCX import writes that close as a closing fence, with the blank lines the opening fence had before it, then the opening fence, and the blank lines the opening fence had after it go after each.
- **Unclosed fences**: An opening fence with no closing fence after it produces a warning, and its section runs to the end of the document. Export reads the document as if a closing fence ended it, after a blank line, so Word gets what it gets for that document: the section has its own orientation, not the template's, and the blocks it ends with are spaced as before such a fence. DOCX import writes the section back with that closing fence.

  Where the fence there would be part of the last block, as in code or an HTML comment with no end, or where the document has a `<!--` with no `-->` after it, even in code, which the fence's `-->` would end, the section ends after the last block.
- **Fences in list items and notes**: A list item can't hold a fence after its text, so export drops one there, and a note has no sections, so export ignores one in a note; each gives a warning, and pairs with no fence outside it. The language server flags them as export does, along with unclosed, orphaned, nested, and crossed fences, reading the blocks export reads after its preprocessing: a grid table indented in a list item ends the list, so a fence after it is the document's.

  A fence that is a list item's first block, or its first after blocks the item can't hold and export drops, as code or an HTML table, is the item's text, one in a quote is a comment, and one on a line of its own in a CriticMarkup span of more than one paragraph is the span's text, which neither flags.
- **Consecutive fences**: Transitions between orientation sections (or consecutive sections of the same type) do not produce blank intermediate pages. For example, a `<!-- /landscape -->` with a `<!-- portrait -->` on the next line, or after a blank line, transitions directly without an empty page in between. Each directive is a comment on a line of its own: two on one line, as `<!-- /landscape --><!-- portrait -->`, are one comment, which export keeps, hidden, and reads as neither, as the language server does.

  A table with its own orientation, from `data-orientation` or a `table-orientation` directive, is a section here too, so one right after a fence, before one, or after another such table starts or ends its section with no empty page either. A section that opens the document, before any other content or a title, starts on the first page, with no section break and so no empty page before it.
- **Hidden comments between sections**: Comments alone in their paragraphs, which export writes hidden, as `<!-- a note -->`, a directive that applies to nothing, as `<!-- indent -->` before a fence, or an orphaned fence, get no section of their own between two sections, before the first or after the last, which would show nothing, an empty page. They start the section after them, or, after the last, end it, where it ends the document after another, as above. DOCX import puts them back before its opening fence, or after its closing one, as a custom property records. Ones in a style block keep a section of their own.

#### Embedded Tables

Embed tables from external files using an HTML comment directive:

```markdown
<!-- embed: <path> [sheet=<name>] [range=<ref>] [headers=<n>] [text-formatting=false] [tables-only=true] [word-count=false] -->
```

File paths are resolved relative to the markdown file. Values support optional single or double quotes for paths with spaces.

| Param | Applies to | Default | Description |
|-------|-----------|---------|-------------|
| `sheet` | .xlsx, .rds | First sheet or table | Sheet name or 1-based index. For .rds files, a table's name or place in its list |
| `range` | .xlsx | Auto-detect bounding rectangle | Cell range (e.g. `A1:F20`) or named range |
| `headers` | .csv, .tsv, .xlsx, .dta, .rds | `1`, or the names of a .dta or .rds file's columns | Number of header rows |
| `text-formatting` | .xlsx | `true` | Keep bold, italics and other text formatting from Excel |
| `tables-only` | .md | `false` | Include only the tables and their formatting directives |
| `word-count` | .md, .qmd | `true` | `false` leaves the file, and any files it includes, out of the [word count](cli.md#word-counts). Preview and export still show it. |

Table embeds support `.csv`, `.tsv`, `.xlsx`, `.dta`, `.rds`, and `.md`. Table directives (`table-font-size`, `table-font`, `table-orientation`, `table-col-widths`) placed before the embed comment apply to the resulting table, just as with inline tables.

See [Embedded Tables](embedded-tables.md) for file-type details, a worked example, error diagnostics, and round-trip behavior.

### Code Block Styling Example

```yaml
---
code-background-color: E8E8E8
code-font-color: 2E2E2E
code-block-inset: 48
---
```

To disable the colored background and use indentation-based inset mode:

```yaml
---
code-background-color: none
---
```

### Custom Styles

The `styles` frontmatter field defines custom paragraph styles that can be applied to blocks of content using HTML comment directives. Each style is a named map of typographic properties:

```yaml
---
styles:
  epigraph:
    font: Palatino
    font-size: 10
    font-style: italic
    spacing-before: 12
    spacing-after: 12
    paragraph-indent: none
  block-title:
    font-style: bold-smallcaps-center
    spacing-before: 6
    spacing-after: 3
---
```

#### Style Properties

| Property | Description |
|----------|-------------|
| `font` | Font family. |
| `font-size` | Font size in points. |
| `font-style` | Same [font style values](#heading-and-title-font-configuration) as `header-font-style`. Since custom styles inherit from Normal, the default is already non-bold — `normal` is rarely needed here. A font style is the whole of the style's: where a template's Normal is bold, italic or centered, a custom style with a font style that leaves that out turns it off. Without a font style, a custom style shows what Normal does. |
| `line-spacing` | Use `single`, `1.5`, `double`, or a positive multiplier such as `1.25`. Omit it to inherit Normal’s line spacing, even when setting space before or after. |
| `spacing-before` | Spacing before the paragraph in points. |
| `spacing-after` | Spacing after the paragraph in points. |
| `paragraph-indent` | First-line paragraph indentation in inches (for example `0.5`) or `none` to explicitly suppress inherited indent. |

All properties are optional. Unspecified properties inherit from the Normal style.

#### Styles for numbered captions

Define `figure-caption` and `table-caption` under `styles:` to style automatically numbered captions in the preview, Word and PDF. Each is optional. A caption without a matching style uses the usual formatting, including Word’s **Caption** style on export. For figures, `figured-caption` also works if `figure-caption` is absent.

```markdown
---
styles:
  figure-caption:
    font-size: 10
    line-spacing: single
    spacing-before: 3
  table-caption:
    font-size: 12
    font-style: bold
    spacing-after: 3
---

See @fig-sites and @tbl-sites.

![**Sites surveyed.** Each point marks one site.](sites.png){#fig-sites}

| Site | Visits |
| --- | ---: |
| North | 18 |
| South | 24 |

: Visits by site {#tbl-sites}
```

Use your own image path. Custom captions inherit from Word’s **Normal** style. Set `line-spacing` and `paragraph-indent: none` in the style to override body spacing and indentation. The style applies to the whole caption, including the generated label and number. Use inline formatting for just part of the text, as in the figure title above. Leave the figure and table outside style fences so the exporter can recognize them.

To use another name, set `fig-cap-style` or `tbl-cap-style` at the top level. For example, add `tbl-cap-style: figure-caption` to the YAML above to use the same style for both. An explicit name takes precedence. If you name an undefined style, Word export warns and uses **Caption** for that kind. Import preserves explicit settings and leaves inferred settings implicit.

#### Figure and table captions in a working draft

For manually numbered, multi-paragraph legends, use ordinary style blocks. This example sets the manuscript in 12 pt at 1.15 spacing. Smaller, single-spaced captions stand apart from the body. The 3 pt gap keeps each caption close to its image or table, while 12 pt separates it from the surrounding text. These are draft choices, not journal requirements.

Define the styles once in the parent manuscript (`paper.md`). The image gets its own style so the body’s space after a paragraph won’t push the caption away. Put the table title above the table and close the style fence before the header row.

```markdown
---
font-size: 12
line-spacing: 1.15
styles:
  figure-image:
    spacing-after: 0
  figure-caption:
    font-size: 11
    line-spacing: single
    paragraph-indent: none
    spacing-before: 3
    spacing-after: 12
  table-title:
    font-size: 11
    line-spacing: single
    paragraph-indent: none
    spacing-before: 12
    spacing-after: 3
---

The orchard and garden yielded more apples and carrots in the second week.

<!-- include: figure-1.md -->

<!-- style: table-title -->

**Table 1. Weekly harvest.** Weights are in kilograms.

<!-- /style -->

| Produce | Week 1 | Week 2 |
|---------|-------:|-------:|
| Apples  |     18 |     24 |
| Carrots |     20 |     23 |
```

In `figure-1.md`, put the caption below the image. Replace the image path with your own. When you export `paper.md`, the included file uses the parent’s styles without repeating the YAML.

```markdown
<!-- style: figure-image -->

![Apple and carrot harvests by week](harvest.png)

<!-- /style -->

<!-- style: figure-caption -->

**Figure 1. Apples and carrots harvested each week.** Each bar shows the total weight of one crop.

We weighed the apples after removing the stems and the carrots after trimming the tops.

<!-- /style -->
```

Bold only the title with `**`. Keep additional paragraphs inside the same fence. The spacing before and after applies to **each paragraph**. For 12 pt captions at submission, remove both nested `font-size: 11` lines in `paper.md` to inherit the 12 pt body size. The included files need no edits.

#### Block Directive Syntax

Apply a custom style to a range of paragraphs using `<!-- style: name -->` / `<!-- /style -->` fencing, analogous to orientation fences:

```markdown
<!-- style: epigraph -->

The mind is not a vessel to be filled, but a fire to be kindled.

— Plutarch

<!-- /style -->
```

All paragraphs between the opening and closing directives receive the named style. So do list items, under their numbering, and import writes them back in the block. A paragraph or quote in a list item keeps the style export gives it there, and comes back in the block with its item.

A style block can go in a list item too, as `- a`, a blank line, then `  <!-- style: box -->`, `  styled` and `  <!-- /style -->`, indented as the item's text. Its paragraphs take the style with the item's indent, and import writes the fences back around them in the item. A quote or list in such a block keeps its own style, with a warning.

Opened in an item that's in a style block at the top level, such a block closes that one, as a block that opens in another does, with the same warning, so the items after it take no style. So does a block that opens in an item before the block already open in that item closes, and the item's paragraphs after it take only the new block's style, and one that opens in an item of a sublist while a block is open in an item above it, whose paragraphs after the sublist then take no style. Word gets nothing for such a close, so it ends no list or quote there.

A paragraph in an item in a custom style comes back in a block in the item, even in the style of a block the item is in, as export gives a paragraph in an item only the block in the item's style. Where the block at the top level closes so at an item of a sublist, import writes the close as a block in an item, as a closing fence at the top level would end the list there: before the sublist, in the item it's in, where the item is the sublist's first, or else at the end of the item before it at its level.

Elsewhere, as where the block in the item has no paragraph in its style, as one of only a quote, import writes a closing fence at the top level after the item, where the block's paragraphs end. Before a paragraph or a list item, or before a heading, quote, code block, table or thematic break where the block has none of those between its paragraphs, that fence has a blank line on each side, and the fences after it keep the blank lines around their own.

Before the sublist, the block goes on past it to the item's paragraph right after it, in that paragraph's style, and where there's none, or elsewhere, it's empty, of the closed block's style.

A style block on one line, as `<!-- style: box -->styled<!-- /style -->`, can't go in a list item, and is dropped there with a warning, as a directive is. So are the fences of a style block in an item of a list in a quote, whose items are the quote's paragraphs, in its style, so such a block closes no block open around the quote. A style's name can't hold `-->`, which ends its comment.

A heading, a quote, a code block, a table or a thematic break keeps its own style in a block at the top level, and export records how many of them a block starts and ends with, and whether it has them between its paragraphs, so import writes them back in the block, between its paragraphs or at its start or end, and those outside it outside. A block of only such blocks still loses its fences, as Word has no paragraph of it, as does an empty one.

A quote right before or after such a fence comes back as many blank lines from the block on the fence's other side as the side of the fence with more had. The blocks after it keep the blank lines around their own fences, as do those after a block that a second fence of its style opens again, which import writes once. So do those after two blocks of a style with nothing between their paragraphs in Word, as a closing fence and an opening fence of the style, an empty block of another style, or a block in a list item of only a quote, which import reads as one block, with no fences between.

At a section's fence in a block, as `<!-- landscape -->`, or the bibliography's place in one, import closes the block before it and opens it again before its next paragraph or list item after it, each such fence with a blank line on each side.

A section's fence right after a block's opening fence, or right before its closing fence, comes back on the other side of it, as Word's section break comes before the block's first paragraph or after its last, and the blank lines before, between and after the two fences stay where they were, as at the document's start, where none go before the first. So does the bibliography's place right after such a section's fence, which import writes before the block's fence too, and the blank lines before, between and after the three fences stay where they were.

They stay so up to where import writes style fences export has no place for, or none where export has one, as at a section's fence or the bibliography's place in a block with a heading, quote, code block, table or thematic break, at a block of only such blocks, and, past a section's fence in a block, at such blocks between a block's paragraphs or two blocks of a style import reads as one. From there on, they go as before.

The fences after keep the blank lines around their own where the block holds only paragraphs, lists, comments, sections that close and the bibliography's place, up to its closing fence or the document's end, and no block of another style opens in it or in a list item in it. With the bibliography's place in the block, they do only where import reads no two blocks of a style in the document as one, and elsewhere take the blank lines they did before.

Past such a block, a section break in a block, as at a section's fence or around a table in a section of its own, or the bibliography's place in a block, an alert whose label and lead paragraph export leaves out, or a block with such blocks between its paragraphs that ends where another of its style starts after only such blocks, import reads such blocks as ending the block they're in, as before. Where those blocks come right after the block's last paragraph, the closing fence import writes between them has a blank line after it, and where a section's fence came right before the block's closing fence, that fence, which import writes after them, takes the blank lines after the block's.

Display math, an HTML block and a list take the block's style. A quote at the end of a list item in a block keeps the block open past the empty paragraph export writes after it, before an item that starts another list or a paragraph after the list, or closes it at the item after it, so the list doesn't end there.

Nested style directives are not supported — opening a new style implicitly closes the previous one (with a warning). Where the new block has a paragraph in its style, import writes a closing fence for the previous one before it, after a blank line, and the fences after it keep the blank lines around their own.

#### Round-Trip

Custom styles are preserved through DOCX round-trips. On export, each style is created as a Word paragraph style (basedOn Normal) with a `MsCustomXxx` style ID. The style definitions are stored in the `MANUSCRIPT_CUSTOM_STYLES` custom property in `docProps/custom.xml`. On import, the custom property is read back and the style definitions are emitted in the frontmatter `styles` block, with `<!-- style: name -->` / `<!-- /style -->` directives re-emitted around the styled paragraphs.

Without the custom property, import reads each style's definition from its Word style, named `Custom: ` and the style's name, and the frontmatter and the directives both take that name, as `R&D`, but for a name that a directive or the frontmatter wouldn't give back as it is, as one that holds a `-->`, which would end the directive's comment, or a `:`, which would end the frontmatter's key, whose directives take a name from the style's ID, as before.

An HTML comment on lines of its own in the block, which Word hides with its paragraph, keeps the block's style too, so it comes back inside the block. The blank lines before and after each directive, and each such comment, come back as they were, even where a code block or HTML block before it holds the same line.

### Line Spacing and Paragraph Indent

The `line-spacing` frontmatter field controls the line spacing for body text in the DOCX output. Accepted values are `single`, `1.5`, `double`, or any positive numeric multiplier (e.g., `1.8`). When omitted, the default is 1.15 (Word's standard).

```yaml
---
line-spacing: double
---
```

When line spacing is set to a non-single value (anything other than `single` or the default 1.15), the converter automatically:

1. Removes inter-paragraph spacing (`w:after="0"` on the Normal style)
2. Applies a 0.5-inch first-line indent to body paragraphs

This matches the academic manuscript convention of double-spaced text with paragraph indentation instead of inter-paragraph gaps.

**First paragraph after a heading**: The first-line indent is automatically suppressed on the first paragraph following a heading or title, following standard typographic convention.

**Overriding the default indent**: Use `paragraph-indent` to customize:

```yaml
---
line-spacing: double
paragraph-indent: 0.3
---
```

**Disabling auto-indent**: Set `paragraph-indent: none` to keep the line spacing without paragraph indentation:

```yaml
---
line-spacing: double
paragraph-indent: none
---
```

**Explicit indent without line spacing**: `paragraph-indent` can be set independently of `line-spacing` to add first-line indentation at any line spacing:

```yaml
---
paragraph-indent: 0.5
---
```

#### Per-Paragraph Indent Overrides

Use `<!-- no-indent -->` and `<!-- indent -->` HTML comment directives to override the indentation of individual paragraphs or lists. Each directive applies to the immediately following paragraph or list block:

```markdown
---
line-spacing: double
---

# Introduction

First paragraph (auto-suppressed indent after heading).

Second paragraph (indented by default).

<!-- no-indent -->
Third paragraph (indent explicitly suppressed).

<!-- indent -->
Fourth paragraph (indent explicitly forced).

<!-- no-indent -->
1. First item
2. Second item
```

- `<!-- no-indent -->` suppresses the first-line indent on the next paragraph, even when document-level indent mode is active. When placed before a list, it applies to all items in the list.
- `<!-- indent -->` forces a first-line indent on the next paragraph, even after a heading or without document-level indent mode. Uses the document's `paragraph-indent` value (default 0.5 inches). Also applies to lists.
- A directive applies to the next paragraph Word shows. Comments, a style block's fences and a block on one line of comments alone, which Word shows nothing of, don't count, so a directive before `<!-- style: box -->` applies to the block's first paragraph. So does one before a block on one line, as `<!-- style: box -->Text<!-- /style -->`, whose text is the paragraph. Import writes the directive right before its paragraph, after the block's opening fence.

Both directives are consumed during parsing (they do not appear in the DOCX) and are preserved through round-trips via `MANUSCRIPT_INDENT_OVERRIDES` and `MANUSCRIPT_LIST_INDENT_OVERRIDES` custom properties, and `MANUSCRIPT_LIST_ITEM_INDENT_OVERRIDES` for one between two lists of the same type, as of bullets, which Word has as one list.

#### Bibliography

The `bibliography-hanging-indent` field controls whether bibliography entries use a hanging indent. When `true` (default), bibliography entries are formatted with a 0.5-inch hanging indent and single-line spacing, regardless of the document's line spacing setting.

Export writes each entry's text as a browser shows the HTML citeproc formats it as: whitespace runs together into one space, and there is none at the entry's edges. In a style that puts each entry's number in the margin (one with `second-field-align`, such as `ieee` or `vancouver`), a tab follows the number, as Zotero writes it in Word, so the text starts at the hanging indent. A part of an entry that a style puts on a line of its own starts after a line break.

```yaml
---
bibliography-hanging-indent: false
---
```

All three settings are preserved through DOCX round-trips via custom properties in `docProps/custom.xml`.

## Files a paper can use

A paper shows images, tables, included sections and values files only from

- its own folder
- the Git, Quarto or RStudio project it's in, the outermost if there are several
- in VS Code, the folders of the workspace
- in the [CLI](cli.md#files-outside-the-project), the folder you run it in, and any you give with `--root`

So `![Map](../output/map.png)` works anywhere in a project. Your home folder never counts as a project, nor as the folder you run the CLI in.

Export leaves out any other file and warns, and the preview shows an error for a table or section, as for a missing file. A Word document someone sends you can name any file on your computer, which would otherwise go in the document you send back. To use the file, add its folder to the workspace (**File > Add Folder to Workspace…**), or give the CLI its folder with `--root`.

A link in the project, as `data` to a folder on another disk, counts as part of it. A bibliography and a `.csl` file can be anywhere.

## Including Markdown files

Place a directive on its own line where the section belongs. `include:` and `embed:` are synonyms for all supported formats. So is Quarto's shortcode, `{{< include intro.md >}}`, which takes the same options.

```markdown
<!-- include: intro.md -->

<!-- embed: "parts/study results.md" -->
```

A `.md` or `.qmd` directive inserts the file’s body as Markdown. Quarto's code chunks show as code. Preview, Word export and PDF export read the assembled document using only the parent’s YAML frontmatter. Headings keep their levels. Citations, notes, captions, cross-references, comments and tracked changes work across the assembled paper.

Use distinct note labels, caption labels and comment IDs across files. Export warns when two files define the same note label or use one ID for different comments. Only the last note definition is used. A comment spanning several paragraphs can repeat its body with the same ID.

Paths are relative to the file containing the directive. Sections may include other Markdown files and data tables. A directive in frontmatter, a code example or a literal HTML block stays inactive. The preview reports missing files and circular includes at the directive. Export warns and keeps the unresolved directive for import, a shortcode as `<!-- include: -->`. Nesting is limited to 32 levels and a manuscript may include up to 4,096 Markdown sections.

All included files share the document’s limits of 64 million characters and 200,000 table cells and line breaks combined. A line break in a Markdown section counts toward the latter limit.

Word import restores the parent directives and writes the edited sections separately, keeping existing files. Import warns and keeps the manuscript together in one file if the section markers are incomplete, a path leads outside the output folder, or a file or directory name starts with a dot. See [Writing a paper in separate files](guides/research-paper.md#writing-a-paper-in-separate-files) for an example.

When a tracked change spans an include, each file receives the change to its own prose. Tables, code blocks and note definitions keep their structure outside the inline change. A comment can cover the entire selection.

A tracked insertion or deletion over an [embedded table](embedded-tables.md) goes on the paragraphs around the table, not on the table itself, where they're all plain text, with emphasis, citations and marks of notes at most, and its `{++` and `++}` are on the text's own lines. Where it also holds anything else, as a list, a heading, a link, an equation or a comment, or has a mark on a line of its own right above or below its text, Word shows the embedded table's HTML as text, as it does under a replacement or a highlight, and export warns. End the change before the table and start another after it instead.

If you move an embedded table to another section in Word, import adjusts its path to keep the same data source. It does the same when recovering sections inline. If the Word file lacks the original path information needed for inline recovery, import warns and keeps the table’s Word contents.

**Migrating existing table embeds.** Older releases extracted only the tables from `.md` files. To keep that behavior in an existing Markdown manuscript, add `tables-only=true` to those directives. Import adds the option automatically for old Word table embeds.

## Standard Markdown

Manuscript Markdown supports CommonMark plus the implemented [GitHub Flavored Markdown](https://github.github.com/gfm/) extension set.

- **Formatting**: bold (`**text**`), italic (`_text_`), strikethrough (`~~text~~`), underline (`<u>text</u>`), superscript (`<sup>text</sup>`), subscript (`<sub>text</sub>`), inline code (`` `code` ``). The HTML tags `<b>` and `<strong>` are bold too, `<i>` and `<em>` italic, and `<s>`, `<del>` and `<strike>` strikethrough.

  DOCX→MD conversion writes `<b>`, `<i>` or `<s>` where Word's formatting starts or ends at a point Markdown's delimiters can't: `a**.b**` isn't bold, since `**` after a letter can't open before punctuation, so a bold `.b` after an `a` is `a<b>.b</b>`. The same goes for formatting that would run into the delimiter of a neighbour, as italic `a` before bold `b` would in `*a***b**`.

  Struck text with whitespace or a line break at its edges, or whitespace alone, goes in `<s>`, which holds the whitespace, as `<s>a </s>b` and `<s>a\` + newline + `</s>b`: Word shows the strike on it, and `~~` can't close after a space or at a line's start. A line break of its own that Word underlines or strikes goes in `<u>` or `<s>`, as `a<u>\` + newline + `</u>b`.

  Formatting around inline code, as `` **`code`** ``, is the code's in Word, and DOCX→MD conversion writes Word's formatting of code around its backticks, where Markdown reads it. A line break in Word's code, which a code span can't hold, goes between spans of the code on each side of it, inside the formatting around them, as ``==`a`\`` + newline + `` `b`==``, or in the highlight of a span that an `==` in highlighted code splits it into, so Word shows a highlight, an underline or a strikethrough on it again, though not code's own style.

  DOCX→MD conversion writes a CriticMarkup comment between two pieces of bold, italic or struck text inside one pair of delimiters around both, as `*a {>>note<<} b*`, so the spaces next to the comment keep the formatting in Word. A comment at the start or end of such text goes inside the delimiters only where a space is next to it, as `*a {>>note<<}* b`. Elsewhere it goes outside them, which Word reads the same.
- **Headings**: `# H1` through `###### H6`
- **Lists**: bulleted (`- item`), numbered (`1. item`), task lists (`- [ ] item`, `- [x] item`). Blockquote continuation blocks and HTML blocks inside list items are preserved; see [List item limitations](#list-item-block-content) for the remaining unsupported block content.
- **Links**: `[text](url)` plus autolink literals (bare URLs/emails)
- **Code blocks**: fenced with triple backticks. Optional language annotation (e.g., `` ```stata ``) is preserved on round-trip via the `MANUSCRIPT_CODE_BLOCK_LANGS` custom property in the DOCX, and for a note's code blocks, the index of the note's first in `MANUSCRIPT_NOTE_CODE_BLOCKS`, by the note's ID, so each note keeps its own languages wherever Word shows it, and a code block Word adds to a note gets none.

  In Word, code blocks use the "Code Block" paragraph style (Consolas, shaded background). Consecutive code blocks are separated by an empty paragraph to prevent merging, which import drops, as it does the one export writes between a code block and a quote. An empty list item, heading or quote paragraph right after a code block isn't such a paragraph, and comes back.

  Outside a style block (in one, import can write the block's fence between them), a paragraph, list, heading, table, rule or display math right after a code block's closing fence comes back a blank line after it, and Word gets the empty paragraph a blank line there gives, so each trip gives Word the same paragraphs.

  A style block right after a code block that holds only headings, tables, rules, quotes or code, none of which Word can give its style, comes back without its fences, and Word gets the empty paragraph what it holds gets right after the code. Not where the code ends a style block of another style that holds a paragraph, whose closing fence import writes right after the code.

  Right after a section's or style block's fence, or a comment of its own, a code block comes back after the blank lines it had there, or on the next line, as other blocks do. A code block in a footnote or endnote takes the same style, and the note's mark goes in a paragraph of its own when the note starts with one.

  A Word comment on a code block's text alone, which a fence can't hold, comes back after the block's closing fence, on no text, in a paragraph of its own, written as any comment on no text is, and import warns that it moved. One that goes on into the text before or after the block keeps its range on that text.
- **Blockquotes**: `> quoted text`. A quote holds paragraphs, nested quotes, alerts, HTML blocks and display math; see [Blockquote limitations](#blockquote-block-content) for the rest. Two quotes with a blank line between them stay two in Word, with an empty paragraph for each blank line, as two alerts do, where the paragraphs of one quote, which a line of `>` alone separates, have none between them.

  On DOCX import, two quotes at the same level with nothing between them come back a blank line apart, or, nested, with a line of the `>` of the quote around them between. So do two quotes that had something between them that import doesn't write, as a style block of quotes alone or a block a list item drops, where it had no blank line after it. A paragraph after a list comes back at least a blank line after a quote at the end of its last item, which it would go on otherwise.

  A list, a heading, code or a table right after a quote's line, which ends the quote, comes back a blank line after it, and Word gets the empty paragraph a blank line there gives, so each trip gives Word the same paragraphs. So does a paragraph, a rule or HTML right after the line of a quote in a list item, out of the list, but for a comment or a fence, which comes back on the next line.

  So does each of these at the start of a style block right after the quote's line that holds only blocks Word can't give its style, whose fences import drops, and a quote there of no alert, where both quotes are at the top level and out of any list item. Not where the quote ends a style block of another style that holds a paragraph, whose closing fence import writes right after the quote.

  Two or more blank lines between a quote and a list, a heading or code come back as they were, as before a paragraph, with an empty paragraph in Word for each. What follows such a table comes back a blank line after the table, as after any table, which a paragraph there needs so as not to be read as a row of the table.

  A line without a `>` right after a quote's line ends the quote on export, but for a line of plain text after a quote's line that ends in a line break, a `\` or two spaces, which goes on the quote's paragraph after the break, as markdown-it reads it.

  A quote's line can start on a top-level bullet item's marker line, as `- > a` with one space after the marker, and the next line without a `>` ends that quote too. A quote on an ordered item's marker line, on a nested item's, or after more spaces keeps the line, for now. Import writes such a quote on the line after the marker, as `- ` and then `  > a`. So do the lines of plain text after it, where a blank line or the document's end follows them.

  Such a line may hold emphasis, or an equation, a citation or a note's reference that ends on the line, or start with one, as may the quote's lines, and the quote may be an alert. Import writes those lines with the quote's `>`. Display math right after a quote's line, which ends the quote, comes back right after it, as the source had it, so each trip gives Word the same paragraphs.
- **Tables**: pipe tables, grid tables, and HTML tables. See [Tables](#tables) for syntax, examples, and comparison.

### Line Breaks

Manuscript Markdown follows CommonMark line break semantics by default:

- **Soft break** (bare newline): A plain newline within a paragraph is treated as a space. It does not produce a line break in DOCX output.
- **Hard break** (trailing `\` or two trailing spaces): A backslash or two spaces at the end of a line followed by a newline produces a hard line break (`<w:br/>` in DOCX). The trailing `\` form is preferred because trailing spaces are invisible and easily stripped by editors.

```
This line has a backslash\
and this continues on a new line.

This line has nothing special
and this flows into the same paragraph (no line break).
```

The `breaks: true` frontmatter setting changes the default behavior so that bare newlines within a paragraph are treated as hard line breaks, matching the behavior of some other Markdown tools.

**Grid tables**: Within grid table cells, bare newlines are always treated as hard line breaks regardless of the `breaks` setting, since the grid structure makes every line placement deliberate.

**DOCX→MD**: When converting from Word, line breaks (`<w:br/>`) are emitted as `\` + newline in the Markdown output, making the hard break intent explicit. So is a page or column break (`<w:br w:type="page"/>`) between a paragraph's text, as the line break it shows there, which keeps the words on either side apart. Export writes it back as a line break, not a page break. A page break alone in its paragraph is a [page break](#page-breaks).

Where it shows no line, at the start or end of a paragraph, import writes nothing for it. Nor does it in a paragraph that holds an HTML tag, even one split between runs, as an HTML block, where a line break would be the HTML's line end or end the block, in a citation's or a cross-reference's text, which import writes as the citation or the reference, or between the runs of a hidden HTML comment Word split around it, which import joins.

Markdown can't hold that form at the end of a paragraph, where the `\` would be text, or in a heading, which would end at it, so there a line break is emitted as `<br>`. So is one at the end of a table cell, which a pipe table can't hold as a line end, and where a grid table's blank lines pad the cell.

So is one before an HTML comment that would start the next line, where the comment would start an HTML block, which ends the paragraph and leaves the `\` as text. Not where the comment's hidden run starts with spaces or tabs, which import keeps at a line's start and writes there as character references, `&#32;<!-- c -->`, after which no block starts, but for those before a comment over lines, which is a block's.

The comment then goes after the `<br>` with the rest of its line, and the comments on that line before anything it shows go without the whitespace their hidden runs hold outside them, such as the block's indent before the first, which Word hides and the paragraph would show. The comments after text on that line go as they do after text on any line.

This happens only where export reads the line after a `<br>` as part of the paragraph or heading it's in, with each comment whole. A comment with a blank line in it, or one over lines in a heading, stays in its HTML block, which keeps it hidden.

Where such comments end a plain paragraph after the break, with nothing Word shows after the break, not even a space or tab, and only spaces and tabs around them in their hidden runs, the break goes as `<br>`, as at any paragraph's end, and each comment goes in an HTML block of its own after a blank line, as `Source<br>`, a blank line, then `<!-- a`, a blank line and `b -->`. Word then has the comments in a paragraph of their own, which it hides, and the `\` no longer shows.

Import keeps that form only where export, reading the paragraph alone, reads each comment back hidden, none as a directive, and all the text Word shows as shown, with each line break where Word has it, and where no comment starts as a directive does, such as `<!-- table-font: X -->`, `<!-- /landscape -->` or `<!-- embed: x -->`, which export may read as one in a block of its own, by the table or section after the paragraph.

A plain paragraph is one in the body that isn't a heading, title, list item, quote, alert or code, and holds only text, bold or italic or neither, and hidden comments, with no Word comment's range, tracked change or link. Elsewhere the comment stays in its block after the `\`, which shows.

In a plain paragraph, a Word line break in a comment's hidden run outside the comment, as after its `-->`, is emitted as a line break of its own, a `\` + newline, or a `<br>` before a comment that would start the next line, by the same rules, where text Word shows goes before the comment in the paragraph and after it: Word's `a`, then a hidden `<!-- x -->` and line break, then `b`, comes back as `a<!-- x -->\`, then `b` on the next line.

In the comment's text, the line end would read as a space, and before another comment it would start an HTML block, which the paragraph indents four spaces, as a space too. The break then shows in Word, where it was hidden, and the hidden spaces and tabs around it go.

That happens only where each such line break in the paragraph can go so: where the hidden run holds only whitespace outside its comments, and no line end but Word's line breaks, as a line feed in Word's text reads as a space, and where export, reading the paragraph alone, reads it as Word has it. Elsewhere, and at a paragraph's start or end, the line end stays in the comment's text.

A Word line break that Word shows, right after the hidden comments a plain paragraph starts with, with more than line breaks and whitespace after it, goes before them, as a `<br>`: Word's hidden `<!-- a -->`, then a line break, then `after`, comes back as `<br><!-- a -->after`.

After the comment, its `\` would go in the HTML block the comment starts, which runs to the end of its line, so Word would show the `\` and the comment, and the next line would be a paragraph of its own. Word shows the same text and break, with the hidden comment after the break. That happens only where export, reading the paragraph alone, reads it as Word has it, and not where the first comment's run starts with spaces or tabs, which go as references, after which no block starts.

So do the comments on a line whose hidden runs hold other text outside them, as the `x` of `<!-- a -->x<!-- b -->`, which the paragraph would show but a block that starts and ends with a comment hides. So does a line break on a line of an HTML block that a comment at the paragraph's start began. A line of a comment that would start a block is indented four spaces instead, as in any paragraph (see [converter](converter.md)), which keeps it in the paragraph.

In a table's cell, which starts no block, a line break before a comment stays as the cell writes one, but the comments at its line's start, before anything it shows, still go without the whitespace their hidden runs hold outside them, which the cell would show after the break.

Export reads `<br>`, `<br/>`, and `<br />` as a line break in a paragraph's text, and on lines of their own, which markdown-it reads as an HTML block, where such tags are all the block holds. A `<br>` that is text in Word is escaped as `&lt;br&gt;`.

A line feed or carriage return inside Word's text (`<w:t>`) is not a line break. Word writes its line breaks as `<w:br/>` or `<w:cr/>`, never in the text, and shows one that another tool writes there as a space, so import writes a space for it, not a line's end. A carriage return and the line feed after it are one line end, as other tools write one, even where Word's runs split them, but not where a tracked change or a comment holds one and not the other.

Raw HTML that Markdown keeps as it is, an HTML block that Word shows as text or a tag, keeps its line ends through Word. Export writes each one as a line break in the raw HTML's runs, which take the hidden character style Manuscript HTML, and import reads such a line break, or a carriage return of Word's (`<w:cr/>`) in its place, as the HTML's line end again, so a `<pre>` keeps its lines and `<custom>` on a line of its own stays a block.

That holds where the paragraph is still the HTML block, or the runs are still whole tags, with no formatting, tracked change or comment starting inside one, but for bold or italic alone on a line break or whitespace, which import writes with no delimiters; where an edit in Word makes them something else, the line breaks read as the line breaks Word shows.

So do those of a tag that import writes as text, as one export would read as formatting but keeps as text for its attributes, as `<b class="k">`, or a processing instruction or declaration, as `<?php ?>`: `<b` and a line end before `class="k">` come back as `<b\` and a line end, a line break in text.

In a heading, which ends at a line's end, a tag's line ends come back as spaces, the same whitespace to HTML, so `A <span` and a line end before `title="a">x</span>` in a setext heading come back as `## A <span title="a">x</span>`. In a list item, a tag's line ends come back with the item's indent after them, which Markdown leaves out of the tag, so the tag's own whitespace after them stays.

That is a tag as Markdown reads one, not one in a comment's body, which stays as it is, nor one whose `<` a `\` escapes, though one after `\\` is a tag. Nor is it one in a CriticMarkup span's text, as `{++<span` and a line end before `title="a">x</span>++}`, whose line ends export keeps with the indent after them. In a table cell that import writes as HTML, as one with two paragraphs, where the tag is text, its line ends come back as `<br>`, the line breaks Word shows.

A backslash just before one of the HTML's line ends, in a tag or a block, as `<span title="a\` with `b">` on the next line, or `a\` on a line of a `<pre>`, is the HTML's and stays, there and in a grid table's cell, which writes a line break as a bare line end without its backslash.

A line break of Word's in a tag's text, not one export wrote, comes back as a line break with the tag's `<` escaped, so the tag is text, as `\<span title="a\` and a line end before `b">x</span>`, which Markdown would otherwise read as a tag with the line break's `\` in it.

A paragraph whose text is an HTML block of its own, with its line ends as line feeds in the text, as export wrote one before, keeps them too, all but one at the end of its text, which ends the block's last line as the paragraph's end does.

So does one a comment's point comes after, which import writes as text, as the comment would go in the block, with its line ends as `&#10;`, as in `\<div>&#10;# heading&#10;</div>{>>c<<}`, one at its end too, and a backslash before one escaped, as in `a\\&#10;`, which would escape the reference. A reference is no line's end, and Markdown shows it as a space, as Word does.

Where anything else keeps the paragraph from being the block, as a comment's range on it or a note's mark after it, its line feeds are spaces, and a block whose line ends are line breaks in the Manuscript HTML style, with a comment's point after it, reads them as the line breaks Word shows. So does a tag import writes as HTML with a line feed in its text, as export wrote one before, in shown or deleted text, in a paragraph that can hold lines: not in a heading, a table's cell or code.

The tag is read over the runs import writes as one text, as runs alike, or a run's text on each side of a tab, or whitespace in bold or italic alone between them, which import writes with no delimiters, but not runs formatted apart otherwise, which it writes in parts.

Whether a paragraph is a block, and whether runs are whole tags, is read from the text import writes for the paragraph, so what shows nothing, as an empty run or a content control around runs, doesn't count, nor does a note's mark and the space after it, and formatting a paragraph mark has that its runs turn off is none. A heading or title can't hold a block, but a note's paragraph in a heading's style, which a note doesn't read, can.

### GitHub Flavored Markdown Extension Notes

- **Autolink literals** are enabled in parser and preview (for example, `https://example.com` is linkified without explicit `[]()` markup). One ends before a note's reference, as in `https://example.com/a.[^1]`, and the punctuation at its end is text, and so are the marks that close emphasis around it: `*See https://example.com/a.*` is a link to `https://example.com/a` in italics. The `_` of `https://example.com/ann_` is the address's. A URL that is text in Word, not a link, comes back from DOCX with its colon escaped, `https\://example.com`, so it stays text, also where its formatting changes inside it, as a plain `https://` before a struck `example.com` does: `https\://~~example.com~~`.
- **Strikethrough** uses standard GitHub `~~text~~` behavior.
- **Task list items** are parsed semantically as checkbox list items, not only plain text prefixes. As in GFM, the box must be plain text at the very start of the item: `` - `[ ] a` ``, `- **[ ] a**`, `- [[ ] a](url)` and `- \[ ] a` are ordinary list items.

  The box takes the whitespace written after it, but not whitespace written as character references after that, which is the item's text: `- [ ] &#32;a` goes to Word as `☐  a`, as import writes a task item whose text starts with a space.

  An alert's marker, likewise, must be plain text at the start of a quote's line: `` > `[!NOTE]` `` and `> \[!NOTE]` are ordinary quotes.
- **Disallowed raw HTML** follows the GitHub extension set (`title`, `textarea`, `style`, `xmp`, `iframe`, `noembed`, `noframes`, `script`, `plaintext`) and is treated as literal text in preview/conversion paths.
- **Intentional HTML exceptions**: HTML comments (`<!-- ... -->`) and supported inline HTML formatting tags used by this project (for example `<u>`, `<sup>`, `<sub>`, `<b>`, `<i>`, `<s>`) remain supported.
- **Alerts** use GitHub's blockquote-based syntax with `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, and `> [!CAUTION]` markers at the start of a line. Alert content follows on subsequent `>` lines, and a marker at the start of a later line starts another alert. That's a line of the source, after a line end or a `\` and one, not after a `<br>`, after which a marker is text. Content can also follow the marker on its line.

  The marker takes the whitespace written after it, but not whitespace written as character references after that, which is the alert's text: `> [!NOTE] &#32;a` goes to Word as ` a` after the label, as import writes an alert whose text on the marker's line starts with a space.

  Alerts are displayed with colored left borders and type-specific header icons in preview and are preserved through DOCX round-trip. Whether text follows the marker on its line, and the blank lines around each quote, which export records, import finds by the quote's kind, its number of paragraphs and the start of its text, past an alert's label, so they stay with the quote where Word added, took out or moved a quote before it.

  A quote Word added has its marker on a line of its own, and the blank lines Word's empty paragraphs give, as do two quotes Word put side by side that export didn't. Where Word changed a quote's text, it's the quote export wrote at its place, among those between two it can tell.

  Where Word added or took out one of two quotes of the same kind, text and number of paragraphs, import can't tell which, and reads them by their places, as before. So it does with an alert whose text starts with bold text like its label, with the labels hidden, and the quotes it can't tell between the same two.

  Type labels are shown by default; set `callout-labels: false` in frontmatter to hide the label row in both preview and DOCX output without removing the callout's body, type, colors, border, or other styling. An explicit `true` or `false` value round-trips through DOCX via the `MANUSCRIPT_CALLOUT_LABELS` custom property.

  A comment at the start of the line after the marker starts an HTML block, which ends the marker's paragraph: alone, the comment is a paragraph of its own in Word, and with text after it, the block is text, as at the top level. So where Word's alert text starts with a hidden comment on the line after the marker, import indents that line four spaces, which keeps it in the marker's paragraph: `> [!NOTE]` and then `>     <!-- c --> rest`.

  It doesn't where the paragraph couldn't hold the comment as it is, as one with a blank line or a line that starts a block in it, or one that ends in `--->`, which only the block keeps hidden. Nor does it where the alert's text is hidden runs of comments alone, one of which holds text outside its comments, as `<!-- a -->secret<!-- b -->`, which a paragraph would show.

  Whitespace the hidden runs before the line's first text hold outside their comments, which Word hides too, is dropped from the indented line, as `<!-- a --><!-- b -->` for a run of `<!-- a --> <!-- b -->`, since the paragraph would show it. Runs side by side are read together for that, as a comment that ends in `--->` goes on to the next run's `-->`, so the space of runs of `<!-- a --->` and ` <!-- b -->` is in that comment and stays. A hidden run after text on the line is as in any paragraph, with one space where it goes between two words.

  On DOCX import, a comment Word put on an alert's label and on its text, as on the whole paragraph, starts after the label, which the marker stands for, as `> [!NOTE]` + newline + `> {==text==}{>>c<<}`. A comment on the label alone, or a tracked change to it, keeps the label as text after the marker, as one on a task item's box keeps the box. So does a link on the label, which import keeps, and a comment on the line break or space after the label alone, which keeps that as its text.

  Where import writes another comment's range as starting before the label, as one from a code block before the alert, which holds no markers, the label stays as text too, with the line break after it. So does a label whose line break or space has formatting or a link, as a highlight, which import keeps, or where a comment of no width is, or a comment starts. Import moves a comment only where it starts on the label and goes on in the text.

## Tables

Manuscript Markdown supports three inline table formats, plus embedding from external files. The DOCX converter chooses the simplest inline format that can represent each table's content.

### Pipe Tables

The most common format — simple, compact tables using pipe delimiters with optional column alignment:

```markdown
| Left | Center | Right |
|:-----|:------:|------:|
| a    |   b    |     c |
| d    |   e    |     f |
```

Pipe tables support column alignment via `:` in the separator row, which sets the alignment of the column's paragraphs in Word, but do not support multi-line cells, colspan, or rowspan. Tables support per-table font and column-width overrides via comment directives (`<!-- table-font-size: N -->`) and HTML data attributes (`data-font-size`, `data-font`); see [Table Font Configuration](#table-font-configuration).

To type a pipe inside a cell, escape it as `\|` ([GFM §4.10](https://github.github.com/gfm/#example-200)). The comment commands do this for the author separator, as in `{==apple==}{>>@Sam \| Check the count<<}`.

The line-width threshold for pipe tables is controlled by the `pipe-table-max-line-width` frontmatter field, the VS Code `pipeTableMaxLineWidth` setting, or the CLI `--pipe-table-max-line-width` flag.

### Grid Tables

Grid tables use [Pandoc grid table syntax](https://pandoc.org/MANUAL.html#extension-grid_tables) and support multi-line cells that pipe tables cannot represent:

```
+----------+----------+
| Header 1 | Header 2 |
+==========+==========+
| Cell 1   | Cell 2   |
|          | line 2   |
+----------+----------+
| Cell 3   | Cell 4   |
+----------+----------+
```

- Column boundaries are defined by `+` positions in the separator line, counted in display columns as Pandoc counts them: a wide character, such as a CJK one or an emoji, takes two, and a combining mark none. An emoji sequence takes what Pandoc pads it to: a skin tone or a variation selector-16 makes the emoji before it wide, and emoji joined by joiners count as the last of them, so 🏳‍🌈 takes two.

  A table whose `|` signs line up with the `+` signs by character count instead, as Expand Table pads one, is read that way, and a line that lines up neither way is cut at its edges and at the `|` nearest each `+` between. When adding a comment shifts the dividers, the reader ignores pipes inside complete comments if the remaining pipes give exactly the expected number of columns
- The `=` separator distinguishes header rows from body rows, so a table's header rows lead it, and a table without one has no header row. Export gives a table without one no header row in Word, and writes its first row like the rest. On DOCX import, a Word table with no header row, as one Word inserts, whose first row looks like the rest, is a grid table without a `=` separator (see [Format Selection on DOCX→MD Conversion](#format-selection-on-docxmd-conversion)), and a Word table with a header row after a body row is HTML, which keeps that row's header
- A `:` at either end of a column's `=` in the header's separator sets its alignment, as in `+:===+===:+` (left, then right); a table without a header takes them in its top line
- Multiple content lines between separators form a single logical row with multi-line cells. Blank lines at a cell's end pad it to its row's height, as Pandoc reads them, and aren't line breaks, though a `\` before them ends its line in one
- A cell's padding is the spaces and tabs at each line's end, the space or tab at its start, as Pandoc reads it, and all of them at the cell's start. A line after the first reads as a paragraph's line does: its text drops the spaces and tabs it starts with, but a comment over lines, or other text Markdown keeps as it is, as code, keeps them
- A grid with far fewer cells than its border defines stays as text when its column count times its number of content lines exceeds 1,000,000 plus four times the length of those lines in UTF-16 code units. A Markdown embed reports an error for such a grid.
- Grid tables do not support colspan or rowspan (use HTML tables for spans)
- A grid table's lines in an HTML block, as on the lines after a `<div>` or a `</table>` before a blank line, or in a comment, are the block's text, as markdown-it reads them and a pipe table's there, and not a table, in the preview or in Word. A blank line before the table ends the block, so `<div>`, a blank line and then the table make a table
- On round-trip, grid tables are stored with `sourceFormat: 'grid'` metadata so the format is preserved

The line-width threshold for grid tables is controlled by the `grid-table-max-line-width` frontmatter field (defaults to `pipe-table-max-line-width`).

### HTML Tables

HTML tables support the full range of table features including colspan, rowspan, and multi-paragraph cells:

```html
<table>
  <tr>
    <th colspan="2">Merged Header</th>
  </tr>
  <tr>
    <td>Cell 1</td>
    <td rowspan="2">Tall cell</td>
  </tr>
  <tr>
    <td>Cell 3</td>
  </tr>
</table>
```

Use HTML tags for formatting inside a cell. A [footnote or endnote](#footnotes) reference in cell text, such as `<td>Value[^source]</td>`, is numbered with references in the surrounding paragraphs. Put the definition outside the table. References in `<code>`, `<pre>`, attributes and HTML comments stay literal. To show `[^source]` as text, write `&#91;^source]`. A backslash before the bracket also prevents a reference and stays visible in HTML.

Other Markdown, CriticMarkup, comments, citations and math in a cell export as literal text, with one exception for a tracked paragraph mark. A span of CriticMarkup that holds only the break between two of a cell's paragraphs, its opener ending one `<p>`'s text and its closer starting the next one's, as `<p>a{++</p><p>++}b</p>`, tracks the first one's mark, as `{++` and `++}` around a blank line do outside a table. Its delimiters are those characters as the HTML writes them: with a character reference in one, as `a&#123;++`, they're text, and so are they in `<code>` or a `<pre>`.

DOCX import writes a cell's tracked mark so, but for its last paragraph's, which it drops, and writes a cell's text that ends one paragraph as such a span opens and starts the next as it closes, past the whitespace a paragraph's edges lose, with `&#123;` for its `{`.

Each `<p>` in a cell exports as a paragraph of the Word cell, and `<br>` as a line break, in the formatting around it, as text is, which Word shows on it, as the underline of `<u>a<br>b</u>`, and in the hyperlink of the `<a>` it's in, if any. Each `<a>` is a hyperlink of its own, though the one next to it goes to the same place, and import writes each of Word's hyperlinks as an `<a>` of its own, ending it before a comment in it, as export ends the hyperlink there.

A `<pre>` exports as a paragraph that keeps its spaces and tabs, with each line end as a line break, as HTML shows it: not the line end right after `<pre>`, which HTML drops, nor its last line end or `<br>`, which starts no line with anything on it.

A carriage return by reference, as `&#13;`, or without its `;`, as `&#13` before a character that isn't a digit, shows nothing in a browser, so it exports as nothing, and `&#13;&#10;` as one line end. The text on either side of it stays apart, as in the browser, so `&&#13;#10;` exports as the text `&#10;`, not a line end. Import writes it as a `<p>`, with `<br>` between its lines.

A cell's `align="left"`, `"center"` or `"right"`, or a `text-align` style, sets its alignment. A row with a `<th>` is a header row in Word. Word repeats a header row on each page only when it leads the table, but one after a `<td>` row stays a header row through export and import, and the rows before it stay body rows.

A table, row or cell commented out, as `<!-- <table>...</table> -->`, is none, as in the preview, and a comment in a cell is hidden in Word, as one in a paragraph is. One with no end, which runs to the end of the cell, imports with one, and one the browser ends at a `--!>` imports with a `-->` where the table can't stay HTML, as inline Markdown reads a comment on past a `--!>`. One with a blank line, which a grid table's cell holds, imports without it where the table can only be HTML, as the blank line would end the table's HTML block.

A blank line ends an HTML table in the paper's own Markdown ([CommonMark §4.6](https://spec.commonmark.org/0.31.2/#html-blocks)), so Word shows its tags as text, though the preview shows a table. Export warns.

An HTML table's `<caption>` isn't shown in Word, and import drops it. Export warns. Write a [table caption](#table-captions) after the table instead.

Word's table can't hold a comment between its rows or cells, so DOCX export drops one, with a warning, and writes a table whose rows are all commented out as HTML around another table in its block, or else the block as text, as other HTML, with a warning. Expand Table and Compact Table leave a table with such a comment as it is, as they do one with a comment in a cell that holds a line end or a `|`, or that inline Markdown doesn't read as a comment, as one with no end.

The rest of a table's HTML block, such as a `<div>` around the table, a caption in a `<p>` on the line before it, or text on the lines after it, isn't shown in Word, with a warning, but goes with the table, so import writes it back around the table, on the table's lines as it was, and a table after another in its block on in it, where Word put nothing between them. A block that starts and ends with a comment but holds a table outside it is a table, not a comment.

Import finds the table by its first row and all its text, and the count of tables alike in both before it, so neither one Word adds or deletes before it nor one alike without HTML takes the HTML. A table whose text was edited in Word gets the HTML export wrote with the table it matches, as its settings do (see [Tables](#tables)), if its first row is the same and the table the HTML was written with isn't still there. If import can't match the table, as when someone rewrote its first row, it warns with an excerpt of the HTML it left out.

Import checks that the saved HTML and the table still form one HTML block around that same table. A blank line in the saved HTML can end the block early, for example, and a comment in a cell can end a `<pre>` around the table. If the check fails, import keeps the table and warns about the HTML it left out. It also leaves out an embed or include that the next export would read from the saved HTML, with a warning naming the directive.

Where a tracked change makes the table a pipe or grid table, import writes the surrounding HTML separately as text and comments. It warns and leaves out anything that would become an image, a table or a directive such as `<!-- table-font-size: 11 -->`, or that it can't safely write apart from the table. It ends comments where the browser does, writing `-->` for `--!>`, and escapes text so that `# Source` stays text. The lines of a paragraph go on one line, as the browser shows them and Word holds them.

A paragraph of that text is written as import writes the Word paragraph export makes of it, with a tag that formats text, as `<b>b</b>`, as Markdown's `**b**`, where that reads as it, a character reference, as `&amp;`, as its character, and a `<br>` as a line break, but with a citation's brackets escaped, as `\[@key]`, as the HTML held them as text, though the next import reads Word's text of a citation whose key the document cites as a citation (see [Round-Trip Features](converter.md#round-trip-features)), and as it was where a reference, as `&#13;`, is a line end's, and a blank line goes between each of its paragraphs and HTML blocks and the next, as between Word's paragraphs, but next to a comment, so the next round trip leaves them as they are.

On DOCX import, a column whose cells share an alignment takes it in a pipe or grid table, and an HTML table's cell takes its own. A line break that Word underlines or strikes in an HTML table's cell imports inside the `<u>` or `<s>`, as `<u>a<br></u>b`. A cell's alignment is its paragraphs', set on them, or else by their style, the table's style for where the cell is, or the default paragraph style where they have no other, in the order Word applies them.

Expand Table and Compact Table write an HTML table as import writes Word's: as a pipe table, or a grid table where it starts with more than one `<th>` row or a cell has a line break before its last text. A cell with two line breaks in a row before its last text, as a `<pre>` with a blank line, makes a pipe table, as `a<br><br>b`, so both breaks are explicit, and a table that also starts with more than one `<th>` row stays HTML.

A cell's text stays the text it is in HTML, so it takes an escape wherever the pipe or grid cell would read it as Markdown, as `\*a\*` for `*a*` or `\[@key]` for `[@key]`. A table neither can hold as it is, as one with merged cells, a cell of paragraphs, or a control character, which Word can't hold either, stays HTML. A pipe table's header is its first row, so a table that doesn't start with a `<th>` row gets one there.

Both commands keep a column’s shared alignment in the separator. They leave the table in HTML if alignments differ within a column or if conversion would lose a `<caption>`, an `<img>`, table settings, or source values for number formatting. They also leave separate pipe tables in a single selection unchanged. To avoid generating huge edits, the commands use the same padding limits as Word import. They skip alignment if the padded table would exceed 64 million characters and skip filling short rows if the resulting cell count would exceed one million plus four times the original count.

Per-table overrides use `data-` attributes directly on the `<table>` element (`data-font-size`, `data-font`, `data-col-widths`, `data-orientation`):

```html
<table data-font-size="9" data-col-widths="2,1,1">
  <tr><th>Wide Column</th><th>A</th><th>B</th></tr>
  <tr><td>data</td><td>1</td><td>2</td></tr>
</table>
```

A character reference in an HTML table, in a cell's text, a link's URL or an attribute, or in an `<img>`'s `src` or `alt`, reads as the browser reads it, so Word shows what the preview does: a named one by any of HTML's names, as `&copy;` for ©, with its `;`, or by one of about a hundred older names without it, as `&copy b` for © b, though not in an attribute before a letter, a digit or an `=`, as in `href="?a=1&copy=2"`, and a numeric one from `&#128;` to `&#159;` as the Windows-1252 character HTML takes it for, as `&#128;` for €, but for the five Windows-1252 has none for, one without its `;`, as `&#128`, or with an `X`, as `&#X80;`, too, and one to no character, as `&#0;`, a surrogate or one past U+10FFFF, as U+FFFD.

A numeric one's leading zeros don't count, so `&#00065;` is A, however many there are, and a number of hundreds of digits past U+10FFFF is U+FFFD too. Markdown's own text, outside HTML, reads one as markdown-it does, by CommonMark's rules, so `&#128;` there is U+FFFD and `&copy b` stays as it is, in the preview and in Word.

### Format Selection on DOCX→MD Conversion

When converting from DOCX to Markdown, the converter selects the simplest format that preserves the table's content:

1. **Pipe table** — used when all cells are single-line, the first row is the table's one header row, and the table fits within the configured line width
2. **Grid table** — used when the original table was grid format and cells require multi-line content, or when a pipe table can't hold the table's header, as a table without a header row, which a grid table without a `=` separator holds
3. **HTML table** — fallback for tables with colspan, rowspan, multi-paragraph cells, or that exceed the configured line width

A row Word repeats at the top of each page, with Repeat Header Rows, is a header row on DOCX import. With Header Row on in Table Style Options, so is the first row, unless the table's style has no formatting for a header row and nothing in the row is bold.

Word turns Header Row on for every table it inserts, and Table Grid, the style it gives them, has no formatting for a header row, so its first row looks like the rest. Such a table with a plain first row has no header row. It comes in as a grid table without a `=` separator, or as an HTML table without a `<th>` row where it would be HTML anyway:

```
+------+-----+
| Name | Age |
+------+-----+
| Ann  | 30  |
+------+-----+
```

Export writes that table with no header row, its first row like the rest, so it comes back the same. A table style has formatting for a header row where it, or a style it's based on, has any formatting for the first row, whatever it sets. A table without a style of its own takes the document's default table style.

Text counts as bold where bold, or bold for complex scripts such as Arabic, is on in its own formatting, its paragraph mark's or any style it takes, and an equation where its math style is bold. Text of spaces alone doesn't count. A picture, a symbol in an equation, or anything else whose bold import can't tell, keeps the first row a header. So does a first row that skips columns of the table's grid before or after its cells, or whose cells don't fill the grid, as import can't be sure which of them the style's column formatting reaches.

With Header Row off, only a row Word repeats is a header row. Import doesn't write a header row's bold as `**`, since export makes every header row bold.

A table whose cells hold what an HTML cell can't, such as a comment, a tracked change or a highlight, is a grid table of any width where it would otherwise be HTML, even with a line width of 0. That keeps its cells' content, but not a cell's own alignment, which a grid table holds only for a column.

It stays HTML if it has merged cells, which only HTML holds, a cell of more than one paragraph, which a grid table's cell holds as lines, a header row after a body row, which a grid table's header can't hold, or a font or column widths with `-->`, which no directive's comment can hold. There, a cell's comment, tracked change, highlight, equation, citation or image exports as literal text, an equation as its Markdown with a line break for each of its line ends.

Import writes a comment, a citation or an image there as that text reads back from Word, with its `<`, `>` and `&` as character references, but for the `>` and `<` of CriticMarkup's `{>>`, `<<}` and `~>`, which export reads as text as they are, so the editor still shows a comment and a substitution's sides there: a comment on `b` whose body is `x<b>y` comes in as `{==b==}{>>x&lt;b&gt;y<<}`, whose tag stays text.

### Table Captions

A paragraph right after a table, of any format, that starts with a colon and whitespace and ends with a label is the table's caption, as in Quarto:

```markdown
| Region | Rate |
|--------|------|
| North  | 12   |

: Rates by region, 2010 to 2020 {#tbl-rates}
```

A label is `tbl-` and the characters of a comment's ID, `[A-Za-z0-9_-]`, in braces of its own, with whitespace or nothing before it, and nothing after it. The caption's text is what's between the colon's whitespace and the label, formatted as any paragraph's, without the whitespace and line ends before the label. A space written as `&#32;` right after the colon's whitespace is the text's.

The table and its caption are at the top level, not in a list, a quote, a note or a style block, and nothing is between them but blank lines, not even a directive, as `<!-- no-indent -->`, which then goes with the paragraph. In an HTML block of more than one table, the caption is the last table's, which it goes above, after the others.

The preview shows the caption above the table, numbered in document order, apart from the figures, as `Table 1: Rates by region, 2010 to 2020`. Export writes Word the caption above the table, kept with it, as Word's Insert Caption writes one: a paragraph in the [selected caption style](#styles-for-numbered-captions), with `Table `, a `SEQ Table` field for the number, then `: ` and the caption's text. The title and number are in a bookmark named for the label, as `tbl_rates`, as a figure's are (see [Figures](#figures)).

`crossref:`'s `tbl-title` changes the title, and its `title-delim` the delimiter, which figures and tables share. Word numbers the fields of a `SEQ` identifier as one series, so where the figures' title and the tables' give one identifier, as `Exhibit` and `Exhibit`, the tables' fields are `SEQ Table`, or `SEQ Tbl` where the figures' are `SEQ Table`, and each shows its title still. `tbl-cap-location: bottom` puts each caption below its table, in the preview and in Word, though the Markdown keeps it after the table either way.

```yaml
---
crossref:
  tbl-title: Exhibit
  title-delim: "."
tbl-cap-location: bottom
---
```

A caption can cite a source directly, as in `: **Visits.** Counts.[@smith2020] {#tbl-visits}`. With a numeric [citation style](#citations), a caption above the table cites before its cells. Set `tbl-cap-location: bottom` and the cells cite first.

Table captions support the same content as [figure captions](#figures). A caption with no text, as in `: {#tbl-rates}`, or whitespace alone takes no delimiter. A table an embed gives takes no caption. A `{#tbl-…}` anywhere else labels nothing, and export warns of it (see [Figures](#figures)).

For appendix tables and continuations, add [`number` to the label](#caption-numbering). [DOCX import](converter.md#figure-and-table-captions) puts the caption back below the table in Markdown.

### Embedded Tables

Use `<!-- embed: data.csv -->` for data files and `<!-- embed: table.md tables-only=true -->` to select just the tables in a Markdown file. The spellings `include:` and `{{< include data.csv >}}` work too. Embedded tables support the same formatting directives as inline tables and are expanded into full tables on Word export. See [Embedded Tables](embedded-tables.md) for syntax, parameters, and examples.

## Citations

Manuscript Markdown uses [Pandoc citation syntax](https://pandoc.org/MANUAL.html#citations) with BibTeX keys:

- Single citation: `[@smith2020]`
- With locator: `[@smith2020, p. 20]`, or another term: `[@smith2020, chap. 3]`
- With a suffix after the locator: `[@smith2020, p. 20, emphasis added]`
- Multiple citations: `[@smith2020; @jones2021]`
- Suppress author: `[-@smith2020]`
- With prefix: `[e.g., @smith2020; @jones2021]`, or per item: `[@smith2020; see also @jones2021]`

You can cite two passages from the same work in one group, as in `[see @smith2020, p. 1; compare -@smith2020, p. 8]`. Each citation keeps its own prefix, locator, suffix and author setting. Both refer to the same bibliography entry.

Separate keys with semicolons even after a prefix. Write `[e.g., @smith2020; @jones2021]`, not `[e.g., @smith2020 and @jones2021]`. A citation with a prefix keeps its keys in the order written, even when the style would otherwise sort them, so a leading "e.g.," stays first.

A prefix is plain text. Punctuation such as `=` or `<` is fine, but if the text before the first key contains Markdown formatting, such as code, emphasis, or CriticMarkup, the brackets stay ordinary text. So do brackets whose text before the first key starts an equation or code that runs past the `]` and on in a link's text: `[$a @smith2020]$](url)` is a link around the equation, as Pandoc reads it. To keep a character literal, escape it with a backslash, as in `[see \*also\* @smith2020]`.

A paragraph can start with a citation and a colon, as `[@smith2020]: text` or `[see @smith2020]: https://example.com`. As in Pandoc, brackets with a citation's key in them never define a [reference link](https://spec.commonmark.org/0.31.2/#reference-link), even before a URL. To name someone in such a link's label, escape the `@` wherever you write the label, as in `[follow \@jane]: https://example.com`.

A citation with a prefix can be right before a footnote, as in `[see @smith2020][^1]`, or another citation, as in `[see @smith2020][@jones2021]`. Before any other `[`, or a `(`, its brackets are read as a link's text. In a link's own text, `[see @smith2020][^1]` stays text before the footnote, so that the link stays whole.

Keys, locators and suffixes are read as written, not as Markdown. In Word, a suffix shows as written, a tag such as `<b>` or a straight quote too. Zotero's citation processor formats a prefix's tags and quotes, as `<i>see</i>` in italics, and a tag around a locator's word, as `<sup>2</sup>`, which is part of the locator.

On DOCX import, Word's text in parentheses or brackets right after a citation with a prefix has its `(` or `[` escaped, as in `[see @smith2020]\(2019)`, since export reads such a citation right before a `(` or most `[` as a link's text. If a link follows the citation in Word and its `[` would make the citation read as text, import adds one space between them, as in `[see @smith2020] [data](https://example.com)`.

On DOCX import, Word's text that reads as a citation stays one only where it is all one run of formatting. Where formatting, a tracked change or a comment changes inside it, export would take the delimiters for the key's, locator's or prefix's text, so its `[` is escaped: plain `[@smith2020, p. ` before a bold `2` and a plain `]` comes back as `\[@smith2020, p. **2**]`.

Text with a key right after its `[` and no `]`, before a citation or a footnote reference, has its `[` escaped too, as export would read from it to the citation's or reference's `]` and take that for its key: Word's `see [@a ` before a Zotero citation comes back as `see \[@a [@smith2020]`.

The text after a key's comma is read as Pandoc reads it: an English locator term, as `p.`, `chap.` or `§`, the locator, and the rest as the suffix. Text with no term or number first is all suffix. For documents written for earlier versions, a few texts Pandoc reads as a suffix are read as a label and a locator, as `ch. 2` and `sec. A` (see the table). See [Zotero Round-Trip](zotero-roundtrip.md#editing-citations-in-markdown) for the terms. The Zotero field holds the locator, its label and the suffix, and import writes them back the same way.

A key is the text after the `@` to the item's comma, as written, so `[@smith.2020]` cites `smith.2020`, and the editor colors all of it.

A key with a `;`, a `]` or a backtick can't be cited: a `;` or `]` ends the item or the citation there, and a backtick with another after it makes code of the text between, which the language server reads no citation in. The language server reports such a key in the `.bib` file and leaves it out of completions. So too a key that starts with `fig-` or `tbl-`, or `Fig-` or `Tbl-`, and goes on past its `-`, which is a cross-reference's (see [Cross-References](#cross-references)): brackets with one in them are no citation.

Citations reference entries in a companion `.bib` file (see [BibTeX Companion File](#bibtex-companion-file) below).

[Figure](#figures) and [table captions](#table-captions) use the same citation syntax as prose. The preview, Word and PDF use the same CSL style and bibliography throughout the document. A source cited only in a caption gets a bibliography entry. In a numbered style such as AMA, later citations of that source reuse its number. Word stores each resolved citation in a Zotero field.

### Citations in the Preview

The preview shows each citation as Word shows it after DOCX export: formatted in the document's CSL style, with the same `.bib` file, the same numbering for a numeric style, and the same text for a key the `.bib` file lacks, as `[@key]`. Its bibliography goes where export puts it (see [Bibliography Placement](#bibliography-placement)), with the same entries and notes of missing keys, and a hanging indent unless `bibliography-hanging-indent` is `false`. Citations in deleted text and ordinary image alt text stay as written.

The preview reads the `.bib` file from disk. A saved change to it shows at once where it is in the workspace, and otherwise at the next edit or refresh. A saved change to a `.csl` file in the workspace, or to a downloaded style, shows at once; one elsewhere shows once VS Code reloads. It doesn't download a style: a style that isn't bundled shows in the preview once export has downloaded it, and until then citations show as export writes them without one.

Hovering over a citation shows each of its keys' bibliography entries, with a link that opens the `.bib` file at the key's entry.

Under each entry, the hover gives the links the editor's hover of its key gives: its DOI, ISBN, ISSN and URL, and each file its `file` field attaches (as JabRef and Zotero's Better BibTeX write it), with **Open file**, which opens it in VS Code, and **Show in Finder** (**Show in Explorer** on Windows, **Show in File Manager** on Linux), which shows that file, not the `.bib` file. A file that isn't there says so, with neither. The preview looks for the files after it shows the page, so attachments on a slow drive don't hold up your typing. Until a file has been looked for, the hover offers both, and while a drive doesn't answer, its files stay as last shown. A file added or removed since shows within about half a minute, at the next edit or refresh.

Preview puts short links such as **DOI** and **URL** on the last file row with **Open file**. If no file can be opened, the links keep their own row and full labels such as **Access via DOI**. Neither hover offers Zotero's sync or push, which act on the whole `.bib` file: the **Bibliography** menu has them.

In a remote window (SSH, WSL, a container) or VS Code in the browser, neither the preview's hover nor the editor's offers **Show in Finder**, as the files are not on the desktop you're using. VS Code may ask before the extension opens the bibliography, opens an attachment or shows it in Finder. Tick **Do not ask me again for this extension** to stop it asking.

### Bibliography Placement

DOCX export puts the bibliography at the end of the document, followed by a note for each cited key the `.bib` file lacks, as `Citation data for @key was not found in the bibliography file.` A `<!-- references -->` comment in a paragraph of its own, or `<!-- bibliography -->`, puts them there instead. Only the first marker counts.

```markdown
Main text [@smith2020].

<!-- references -->

## Appendix
```

In Word, the marker is the bibliography's `ZOTERO_BIBL` field. When there are no entries to list, as without a `.bib` file or when it has none of the cited keys, the field is empty, in a hidden paragraph that takes no space, so Word shows nothing at the marker. DOCX import writes the field back as `<!-- references -->`, before the notes, which export drops and writes again from the citations.

The marker comes back with the blank lines it had before and after it, as a fence does, which a custom property records with the fences', after any block, and on the next line right after a fence, as `<!-- /landscape -->` or `<!-- landscape -->`, or a comment of its own, where it was.

A marker at the end of the document, where the bibliography goes anyway, gets no empty field, and import leaves out a marker there. That includes a marker that only footnote or endnote definitions follow, as they come after the body in Markdown but in their own part in Word. Word has the bibliography at the end of the body either way, so a marker put right before the notes on purpose comes back without it, and the next round trip changes nothing.

A marker between two orientation sections, as after `<!-- /landscape -->` and before `<!-- landscape -->`, puts the bibliography on a page of its own between them, in the document's orientation, as other content there goes. Where there's nothing to list, that page would be blank, so the empty field goes at the start of the next section instead, and import puts the marker back before the section's opening fence. A marker right after `<!-- landscape -->` puts the bibliography at the start of that landscape section.

### BibTeX Companion File

By default, citations reference a companion `.bib` file with the same base name as the Markdown file (e.g., `paper.md` uses `paper.bib`). You can override this by specifying a `bibliography` field in the YAML frontmatter:

```yaml
---
bibliography: shared/references.bib
---
```

The `.bib` extension is optional (`bibliography: shared/references` also works). Relative paths resolve from the `.md` file directory first, then the workspace root. Paths starting with `/` resolve from the workspace root first, then as absolute OS paths. In VS Code, Cmd-click the path (Ctrl-click on Windows and Linux) to open the file, where it exists.

An entry's type is what BibTeX reads as one: after the `@` and any white space, a run of characters that doesn't start with a digit and has no white space and none of `"#%'(),={}`, so `@my-type{k,` and `@ article{k,` are entries `k`.

An entry's key is what BibTeX and biber both read as one: after the entry's `{` or `(`, the text to a space, a comma or the entry's closing delimiter, with no `@` in it. BibTeX reads an `@` in a key, but biber reads none, so `@article{` with no key, followed by `@book{b,` on the next line, is an entry `b`, not one keyed `@book{b`. An entry with no fields, as `@article{k}`, is an entry `k`.

Each entry contains standard BibTeX fields:

- `author`, `title`, `journal`/`booktitle`, `year`, `volume`, `number`, `pages`
- `doi`, `url`, `publisher`, `edition`, `abstract`

An entry's `pubstate`, BibLaTeX's publication state, is the source's status in the style, as pandoc reads it, so `pubstate = {forthcoming}` shows a forthcoming article in chicago-author-date as `American Economic Journal: Applied Economics, Forthcoming.`, where the style would otherwise show `ahead of print`.

Each of biblatex's keys, `inpreparation`, `submitted`, `forthcoming`, `inpress` and `prepublished`, written in lowercase as a word of its own, reads as the state it names, `in preparation`, `submitted`, `forthcoming`, `in press` and `pre-published`, in the case the style gives a status, as chicago-author-date's `In press`. Other text reads as written, as `under review`, which chicago-author-date shows as `Under review`.

So does a key that isn't a word of its own as the `.bib` file writes it, outside every group and math, as pandoc reads it: one with punctuation, as `inpress,`, one in a group, as in `{inpress} now`, or in the group around the whole value, as `pubstate = {{inpress}}`, a command's argument, as `\url{inpress}`, and a word right after a command's name, which TeX joins to it, as in `\emph inpress`. An empty group is nothing, so `inpress{}` reads as `in press`.

The states are biblatex's English ones, in any locale, where pandoc gives some languages their own, as French's `Sous presse`. An entry with no `pubstate` takes a `status` field's text as written, which pandoc doesn't read. DOCX import writes a citation's status back as `pubstate`, where it writes the `.bib` file from the citations' data, in a group around the whole value where it holds a key as a word of its own, so a status of `inpress` is written as `pubstate = {{inpress}}`, which export reads back as `inpress`, not `in press`.

A field's name is what BibTeX reads as one: everything up to a space, `=`, a comma, a brace, a parenthesis, `"`, `#`, `%` or `'`, so `:doi` and `x:doi` are names of their own, not `doi`, and `été` and `a+b` are names too. A name that starts with a digit is none, as BibTeX reads none, so `1doi = {…}` is no field, and nothing in its value is either.

A bare value is a number, its digits, as `year = 2020`, or a macro's name, read as a name is, as `month = jan` or `month = x-y`; after a number, the rest of its run, as `.1/a` in `10.1/a`, is no field's. A space other than ASCII's, as a no-break space, reads as a space, where BibTeX reads it in a name.

A field's LaTeX reads as LaTeX prints it, in part. An accent, as `{\"o}` or `\'e`, is its letter, though braces a command could take as its argument, as below, keep their braces, so `\textit{\b{x}}` reads as `\textit{x̱}`.

A letter's or symbol's command is the character LaTeX prints, as `\ss` is `ß`, `\o` `ø`, `\aa` `å`, `\l` `ł`, `\i` `ı`, `\textregistered` `®`, `\copyright` `©`, `\dag` `†`, `\S` `§` and `\textendash` `–`, alone, with an empty group, as `\ss{}`, or in braces, as `{\ss}`, though braces a command could take as its argument keep their braces, after a command's name or any group, with or without spaces between, as in `\textsc{\O}`, `\textsc {\O}`, `\textcolor{red} {\O}` and `\texorpdfstring{\ss}{\o}`, which read as `\textsc{Ø}`, `\textsc {Ø}`, `\textcolor{red} {Ø}` and `\texorpdfstring{ß}{ø}`.

Whether a command comes before is read in the value as read so far, so a letter's or symbol's command read as its character takes no argument: `{\l}{\L}` is `łŁ`, `\ss{\O}` is `ßØ`, and `Stra\ss {}e` is `Straße`. The spaces and tabs after one end its command, as TeX reads them, so `Stra\ss e` is `Straße`, but not a note's line end or a no-break space, which TeX reads as characters. `\textbraceleft`, `\textbraceright` and `\textdollar` are `{`, `}` and `$`, as `\{`, `\}` and `\$` are, so `\textdollar{}5` is `$5`.

An author's or editor's names keep these commands as written, for now: BibTeX splits names, and reads a word's case, before TeX reads a command, so a name needs them read once it's split, and the `.bib` file written back as it was read.

`\SS`, which pandoc drops, and the commands this doesn't know stay as written, and so, for now, do the commands of the other characters that are BibTeX's or TeX's syntax, `\textbackslash`, whose escape, `\\`, LaTeX reads as a line break, `\textasciitilde`, `\textasciicircum`, `\textquotesingle` and `\textasciigrave`, and of characters that complete markup citeproc reads in a field, `\textless`, `\textgreater` and `\textquotedbl`, and a control space, `\ `, which as a space would complete a tag, as in `<span\ class="nocase">`.

Outside an author's or editor's names, a tie, `~`, is a no-break space, so `a~b` reads as `a b` with a space that doesn't break, and an empty group, `{}`, is nothing, so `a {} b` is `a b`, but one a command could take as its argument stays, after a command's name or any group, with or without spaces between, as in `\foo{}`, `\foo {}` and `\textcolor{red}{}`. `\~{}` and `\^{}` are `~` and `^`.

`\url{...}` is its argument, a URL, as written, with no tie or other LaTeX read in it, but with its escaped characters, as `\_`, `\%` and `\^`, unescaped, as pandoc reads it, so `\url{https://e.com/a_b~c}` is `https://e.com/a_b~c`. A `\url` whose argument's braces, counting the escaped ones, don't pair, as `\url{\}x\{}`, is read as math is, as written but for its accents, symbols and escapes, since the `.bib` file written back would hold its argument's braces escaped, which BibTeX counts.

Math, from a `$` to the next, or from a pair of them to the next pair, keeps its ties, empty groups, `\url`, `\~{}` and `\^{}`, as math isn't read yet; a `$` that ends no math, as in `$5`, is text, and `\$` is a dollar sign. The `url`, `doi`, `isbn`, `issn` and `file` fields are read as written.

A `doi` that holds a link, as `https://doi.org/10.1000/a_b` or `http://dx.doi.org/10.1000/a_b`, starts with `doi:`, or escapes its punctuation, as `10.1000/a\_b` or Mendeley's `10.1000/a{\_}b`, is the DOI `10.1000/a_b` to citeproc and in Word's citation data, since a style puts `https://doi.org/` or `doi:` before it. A link's query and fragment, as `?utm_source=x` and `#page=2`, aren't part of its DOI. The hover links to `https://doi.org/10.1000/a_b` for each of them, and the `.bib` file keeps the field as written.

A `url` in `\url{}`, or that escapes its punctuation, as `https://e.org/a\_b` or Mendeley's `https://e.org/a{\_}b` and `https://e.org/{~}b`, is that URL alone to citeproc, in Word's citation data and in the hover's link too.

TeX's ligatures, outside math and a `\url`'s argument, read as the characters LaTeX prints: `---` is an em dash, `--` an en dash, as in `pages = {1--10}`, two backticks are `“` and two apostrophes `”`. An empty group keeps them apart, so `-{}-` is two hyphens, and DOCX import and a `.bib` file written back put one between two hyphens, backticks or apostrophes, as `-{}-`, so a value reads back as it was.

An author's or editor's names keep their ties, empty groups, dashes, quotes, `\~{}`, `\^{}` and `\url` as written, and are written back without those empty groups, for now: BibTeX splits a name's words at a tie once it has split the names, so a name needs them read once it's split, and the `.bib` file written back as it was read.

A field's value is read twice over: as text, as citeproc reads it, and as TeX, where its escaped braces, backslashes and dollar signs stay escaped, as `\{`, so they're told from a group's braces, a command's backslash and math's `$`. The language server shows a title, journal and institution as plain text from the TeX, with groups' braces taken off and escaped characters as themselves, so `The {RNA} of \{x\}` shows as `The RNA of {x}`. A name, or a value whose text has changed since it was read, shows without its braces, as before.

Export gives citeproc a field's TeX as text too, with each group's braces taken off, so `The {RNA} of {iPhone} users` shows as `The RNA of iPhone users`. A group is citeproc's nocase, so a style that changes the case, as chicago-author-date does a title's words and a publisher's first letter, leaves the group's as BibTeX does, and `{the iPhone} Press` shows as `the iPhone Press`. In a name, or a field citeproc reads as a number, as volume, pages, number and edition, a group is its text.

A group TeX reads otherwise stays as written, for now: a command's argument, as in `\foo{B}` or `\textcolor{red}{x}`, after its star or an argument in brackets too, as in `\enquote*{x}` or `\textcolor[rgb]{1,0,0}{x}`, a group with a command in it, as `{\em x}`, and a group in math. So does a group whose tags don't pair in it, as in `{<i>RNA} study</i>`, since a span around it would cross them, which citeproc shows as text, and a note with citeproc's own field in braces, as `{:original-date: 1850}`, which citeproc reads in a note. A value whose text has changed since it was read goes to citeproc as before.

A `.bib` file written back from the parsed values, as DOCX import's merge does for a field it can't copy as written, still holds the text escaped, so `The {RNA} of \textsc{Smith}` is written as `The \{RNA\} of \\textsc\{Smith\}`. Outside names, a brace that pairs with no other is written as its command, as `\textbraceleft{}`, by DOCX import too, since BibTeX counts an escaped brace. So `A \textbraceleft{} B` is written back as it was, where its `\{` would have read on past the entry's end.

Where a .docx has no .bib file embedded, DOCX import writes one from its citations' data, with citeproc's nocase span, as Zotero stores one, as a group, so `The <span class="nocase">RNA</span> of iPhone users` is written as `title = {{The {RNA} of iPhone users}}`, which export shows as Zotero did. Other markup is written as it is, and so is a span in a note with citeproc's own field in braces, which citeproc would end at the group's `}`.

A field's value in braces goes to the brace that pairs with its first, as BibTeX reads it, however deep the groups in it nest and however long it is, and every brace counts, an escaped one, as `\{`, too. A value in quotes goes to the next `"` outside its groups, as BibTeX reads it, so `"a {"} b"` is `a {"} b`, with one difference: this extension reads on past a `"` that a backslash escapes, so `"a \" b"` is `a \" b`, where BibTeX ends the value at that `"`. A `"` in a group, as `{"}`, reads the same in both.

A field's whitespace reads as BibTeX reads it: each run of spaces, tabs and line ends is one space, with none at either end, so a value wrapped across lines reads as one line. A `note` keeps its line ends, as Zotero keeps its Extra field there, which citeproc reads a line at a time (`original-date: 1850`). `doi`, `url`, `isbn`, `issn` and `file` stay as written.

A field an entry gives more than once, in any case, as `title` and `Title`, reads as biber reads it, the last value; BibTeX reads the first and warns of the rest, so the language server reports such an entry on its key.

An `author` or `editor` field's names are split, as BibTeX splits them, at `and` between spaces in any case (`and`, `AND`, `And`) outside groups, so `Barnes AND Noble` is two names and `{Barnes AND Noble}` and `Barnes {AND} Noble` are one each. A name is split as BibTeX splits it, outside its groups, so a group in braces is one word: at commas, and into words at white space, ties and hyphens.

A tie, `~` with no backslash before it, is a space once the names are split, so `Knuth, Donald~E.` has the given name `Donald E.` and `Doe~and~Smith` is one name; in a group it is a space too, so `{Barnes~Noble}` is the one name `Barnes Noble`. `\~{n}` and `\~n` are the tilde accent, as in `Mu\~{n}oz`, which is Muñoz, and `\textasciitilde{}` is a tilde.

A list ending `and others`, as `Doe, Jane and others`, has more authors than it gives. Only the name `others` and nothing else ends a list so, as in BibTeX: `{others}`, `van others` and `others, Jr., Sam` are names. Where the style cuts a long list short with its et-al term, as Chicago, IEEE and Vancouver do, the names given are followed by that term, and none is called others: Chicago author-date's citation is `(Doe et al. 2020)` and its bibliography `Doe, Jane et al.`, and IEEE's bibliography `J. Doe et al.`. A list of `others` alone is then cited as a work with no author.

A style that cuts a long list short with an ellipsis before the last author instead (`et-al-use-last`), as APA's bibliography does, still prints `others` as a name, as it always has: APA cites `Doe, Jane and Smith, John and others` as `(Doe et al., 2020)` and lists it as `Doe, J., Smith, J., & others.`, and `Doe, Jane and others` as `(Doe & others, 2020)` and `Doe, J., & others.` The processor, citeproc-js, can only print et al. there by joining the names with that ellipsis, as `Doe, J. … Smith, J.`, which makes Smith the last author, and leaving `others` out would cite fewer authors than the work has. The citation field a Zotero document holds keeps `others` as the list's last name, as BibTeX wrote it.

Its parts are BibTeX's: First von Last, von Last, First, or von Last, Jr, First. So `Ludwig {van Beethoven}` has the given name `Ludwig` and the family name `van Beethoven`, and `{Smith, Jones} Associates` the family name `Associates`.

The von part is the words from the first that starts with a lowercase letter (or from the start, in a name with a comma) to the last such word before the last word, as `van` in `Ludwig van Beethoven` and `de la` in `Charles de la Vall{\'e}e Poussin`. A group has no case, so `Ludwig {van} Beethoven` has the given name `Ludwig van`, but one that starts with a command, as `{\ss}`, has its letter's. With no von part, the family name is the last word.

Words a hyphen joins count as one word here, where BibTeX splits them, so a von part starts and ends only at white space: `Ali al-Hassan` has the family name `al-Hassan`, where BibTeX reads `al` as a von part, `John Smith-Jones` the family name `Smith-Jones`, and `Jean-Paul de la Fontaine` the given name `Jean-Paul`, the von part `de la` and the family name `Fontaine`. Between two words a name keeps the first space or hyphen, so `John Smith -Jones` has the family name `Jones`.

As pandoc reads a name, the von part is citeproc's dropping particle, so apa shows `Beethoven, L. van`, the Jr part is the suffix, as in `King, Jr., Martin Luther`, and the parts after a third comma are dropped. citeproc doesn't read a name with a von or Jr part for particles again, so `de Smith, John paul` keeps `de` as its particle, as pandoc shows it, `Smith, J. paul de` in apa, where citeproc would take `paul` for one. It still reads a name with neither, so a family name a group keeps whole, as `{van Gogh}, Vincent`, has its particle, `van`.

DOCX import writes a name from a citation's data back in the same form, so it reads back the same: a dropping particle as the von part, as `van Beethoven, Ludwig`, and a suffix as the Jr part. A non-dropping particle, as Zotero's data can hold, goes with the family name, joined with no space after an apostrophe or a hyphen, as `d'Artagnan`, and in a group where it would read back as a von part, as `{van Gogh}, Vincent`, which citeproc and pandoc show as `van Gogh, V.` in apa.

A part with a command, as `\textsc{Gogh}`, is written as it reads and gets no group, for a comma, an `and` or a particle, since a part with a command keeps its braces and the group would show. So a non-dropping particle before one reads back as a dropping one.

A family name goes in a group where BibTeX would read some of its words as a particle, as `{García y Vega}, Juan`, and gets a comma after it where there's no given name and BibTeX would read its first word as one, as `García García,`. Like BibTeX, this counts every brace, an escaped one too.

A name that is one group, as `{World Health Organization}`, is an organization's. A group's braces don't show in a given or family name, but one that holds a command, a `\` anywhere, as `\textsc{Smith}` or `{\sc Doe}`, keeps every brace as written.

When exported from Zotero via DOCX import, entries also include identity fields for roundtrip reconstruction:

- `zotero-key` — the Zotero item key
- `zotero-uri` — the Zotero item URI

These fields allow the Markdown-to-DOCX exporter to reconstruct Zotero field codes in the output document. See [Zotero Citation Roundtrip](zotero-roundtrip.md) for details.

## Cross-References

A cross-reference to a figure or a table is an `@` and its label, as in Quarto:

```markdown
As @fig-rates shows, the rates rose in the north (@tbl-rates).
```

The preview shows each as its figure's or table's title and number, as `Figure 1`, a link to it. Export writes Word the cross-reference Word's Cross-reference dialog writes to a caption's "Only label and number": a `REF` field to the caption's bookmark, as `REF fig_rates \h`, showing `Figure 1`, which Word renumbers with the caption when fields update, and which links to it. `@Fig-rates` or `@Tbl-rates` gives the title a capital, as `Figure` for a `fig-title` of `figure`, with the field's `\* FirstCap` switch. A reference takes the formatting, comments and tracked changes around it, as `**@fig-rates**` is bold, in the body and in a note.

The label is read as Pandoc reads a citation's key after a bare `@`: letters, digits and `_`, and the punctuation `:.#$%&-+?<>~/` between two of them, so `@fig-rates.` ends before its period. A label has only ASCII letters, digits, `_` and `-`, so a key with any other character, as `@fig-a.b`, `@fig-café`, or the `@fig-map<sup>2` of `@fig-map<sup>2</sup>`, refers to nothing and is text, read as any paragraph's is, with no warning, and in a citation's brackets alone, as `[@fig-a.b]`, it's text with the brackets, with a warning.

The `@` follows none of a letter, a digit, `_`, `.`, `-`, `/`, `@`, a backtick or a backslash, so an email address, as `me@fig-rates.org`, stays text, and so does `\@fig-rates`. A label alone in a citation's brackets, as `[@fig-rates]`, is a cross-reference too, which reads where a bare one would go on, as in `[@fig-rates]a`.

In a citation's brackets with anything else, as Quarto's `[-@fig-rates]`, a prefix, as `[see @fig-rates]`, or another key, as `[@fig-a; @fig-b]`, a cross-reference is text, all the brackets with it, and export warns of it. Code, HTML, an equation and a link's text hold none, and an image's alt text holds one as written, as `![See @fig-rates](map.png)` has the alt text `See @fig-rates`, in Word and in the preview.

A reference whose label no figure or table has goes to Word as its text, as `@fig-rates`, with a warning, its escapes read, as `[@fig-a\_b]` gives `[@fig-a_b]`, and the preview shows it marked as missing. Where more than one figure or table has a label, its references go to the first, with a warning. A cross-reference inside a caption goes to Word as literal Markdown with a warning (see [Figures](#figures)).

DOCX import reads Word's cross-references to captions back (see [Cross-References](converter.md#cross-references)).

### Caption numbering

By default, images and Mermaid diagrams share one figure counter, and tables have their own. A heading such as **Appendix A** and a label such as `#fig-A2` have no effect on the numbers.

Add `number` to each caption that needs a different series. Write `#` for the next number. This example gives **Figure 1**, **Diagram 1**, **Figure A1** and **Table A1** in both the captions and the opening sentence.

````markdown
See @fig-trend, @fig-route, @fig-check and @tbl-sites.

![Trend](trend.png){#fig-trend}

```mermaid
%%| label: fig-route
%%| fig-cap: "Routing plan"
%%| number: "Diagram #"
flowchart LR
  A[Sample] --> B[Interview]
```

# Appendix A

![**Check** by site](check.png){#fig-check number=A#}

| Site | Count |
| --- | ---: |
| East | 12 |

: Site counts {#tbl-sites number=A#}
````

Use your own image paths. `number=A#` keeps the document’s figure or table title. To replace it locally, put the title and a space before the number, as in `number="Diagram #"` or `number="Supplementary Fig. A#"`. Use quotes around a Mermaid value with a space before `#` so YAML keeps the `#`. Each combination of display kind, title and letter prefix counts independently. The next ordinary figure here will be **Figure 2**.

**Fix a publication number** by replacing `#` with digits. This works in a standalone draft and when you [include the file](#including-markdown-files) in a longer paper.

| When you need… | What to write |
| --- | --- |
| Figure A2 before Figure A1 | Use `{#fig-detail number=A2}` on the first image and `{#fig-overview number=A1}` on the next. |
| Two parts of Table A2 | Use `: Rates {#tbl-rates number=A2}` and `: Rates *(continued)* {#tbl-rest number=A2}`. Both references show **Table A2**. Each links to its own part. |
| Table A5 in a separate workbook | Put `number=A6` on the next table. The following `number=A#` gives **Table A7**. |

A fixed value sets that series’ counter. After A2 then A1, set A3 explicitly if you want to avoid another A2. Use `number=6` to set a number in the ordinary series. Use letters for the prefix and a positive integer of up to nine digits without leading zeros. The whole option value can have up to 64 characters. An invalid value uses ordinary numbering and triggers an export warning.

Preview, Word and PDF use the same labels. Word keeps a [`SEQ` field](https://support.microsoft.com/en-gb/word/field-codes-seq-sequence-field) for each number and a `REF` field for each reference. After moving displays in Word, update the fields. Fixed numbers stay in place. [Import](converter.md#figure-and-table-captions) restores the local options.

## Footnotes

Manuscript Markdown uses [Pandoc footnote syntax](https://pandoc.org/MANUAL.html#footnotes):

- **Reference** (inline): `[^1]` or `[^my-note]` (named labels supported)
- **Definition** (block, at end of document): `[^1]: Footnote text.`
- **Multi-paragraph**: continuation lines indented 4 spaces. Blank lines before one don't end the note, however many there are, as in Pandoc

```markdown
This has a footnote[^1] and a named one[^my-note].

[^1]: This is a simple footnote.

[^my-note]: This is a named footnote.

    Second paragraph of the named footnote.
```

In Word, a note's text follows its mark and a space, as Word writes a note. Import takes off the space or tab right after the mark, and no other whitespace the note's text starts with, so a note that starts with spaces keeps them, as `[^1]: &#32;&#32;a`. It takes it off in the range of a comment that goes on over the note's text, as a comment Word puts on the whole note, mark and all, which then starts at the text, and after a comment on the mark alone, which comes before the text: `[^1]: {>>c<<}a`.

A note holds paragraphs, display equations, tables and code blocks. Export warns of each block a note can't hold: a list, quote or heading exports as the note's paragraphs, a horizontal rule or empty code block is dropped, and an orientation directive is ignored, as a note has no sections. An alert's text goes without its marker, and an empty list item, heading or alert is no paragraph.

In the preview and on export, a [reference link](https://spec.commonmark.org/0.31.2/#reference-link) in a note uses the note's own definition first, then the document's. For example, two notes can each define `[source]` with a different URL. Neither definition applies to the main text or other notes.

The `notes` frontmatter field controls whether footnotes or endnotes are generated in the DOCX output. Default is `footnotes`. Only `endnotes` needs to be specified explicitly:

```yaml
---
notes: endnotes
---
```

On DOCX import, the `notes` field is auto-detected from whether `word/footnotes.xml` or `word/endnotes.xml` exists. It is only emitted in frontmatter when endnotes are detected (since footnotes is the default).

In the preview, each reference shows its note's number, as in Word: the notes the text refers to are numbered in the order of their first references (Word numbers a note whose first reference is a tracked change by its first untracked one instead), in lowercase roman numerals with `notes: endnotes`, as Word numbers endnotes by default, and listed at the end.

A note nothing refers to isn't listed, as Word doesn't get it, and a reference with no definition shows as written, marked as missing. A markup view numbers the references it shows, so a note referred to only in deleted text drops out under **No Markup**.

Hovering over a reference shows its note's text. Clicking it goes to the note, and clicking the note's number, or the ↩ after its text, goes back to the reference; where a note has several references, it lists each, with the text around it, to choose from, starting on the one you came from.

When a reference has no definition, export warns once per missing label. Word and PDF show the reference as written, such as `[^draft]`, without giving it a number. Import escapes the opening bracket of this text, so it stays literal on the next export.

Named labels (e.g., `[^my-note]`) are preserved through DOCX round-trips via a `MANUSCRIPT_FOOTNOTE_IDS` mapping stored in `docProps/custom.xml`.

DOCX import writes the notes in the order of their labels, numbered labels by value and then named ones, whatever order they were defined in. Labels of one number, as `1a` and `1b`, keep the order of their references. A table in a note keeps its own settings, as its font size, either way.

A note can refer to another, as `[^1]: See also[^2].` Word has no note in a note, so where the text refers to that note too, export writes the reference in the note as a cross-reference to it, which Word shows as the note's number. Word can't hold a note only other notes refer to: export warns, writes the reference as the text `[^label]`, and keeps the note in the file's properties, from which import brings both back. PDF and HTML export show such a note. Import reads one in another program's Word file, and writes it after the notes the text refers to, in the order the notes before it reach it.

Each note's tables and code blocks keep their settings and languages whatever turn import writes the note in, as where Word hides the text's references to a note another note shows, which then goes after the others.

A reference inside a highlight, `==as reported.[^1]==`, keeps its note too, and comes back from Word inside the highlight. See [Markdown in a highlight](#markdown-in-a-highlight).

A reference can be in a link's text, as in `[as reported[^1]](https://example.com)`, as Pandoc reads it. Export writes the note's reference inside the link's `<w:hyperlink>`, and import writes the hyperlink back as one link around it.

A reference can sit inside a tracked change. `{++as reported.[^1]++}` exports as a note inserted with its text, and `{--as reported.[^1]--}` as one deleted with it.

When a label has more than one reference, Word's note belongs to one of them and the others cross-reference it. A cross-reference shows the number Word gives the note until Word updates it, as the template's note settings, which every section takes, number the notes: in their format, from their start, and from it again in each section where they restart in each section or on each page, since export can't know where a page ends. Without such settings, footnotes are numbered 1, 2, 3 and endnotes i, ii, iii, as Word numbers them. When someone deletes the note in Word, the other references come back with their label and no definition, and the next export warns of them.

A reference outside any tracked change gets the note when there is one, so accepting or rejecting a change never takes the note from a reference that stays.

On DOCX import, a cross-reference stands for the number Word shows for it: one whose number Word tracked as an insertion or a deletion comes back in that change, as `{++[^1]++}`, and one whose number is hidden, which Word shows nothing of, is left out. A number Word updated with tracking on, the old one deleted and the new one inserted, is the same reference, and comes back as it was.

## LaTeX Equations

Manuscript Markdown supports LaTeX math notation, which is converted to and from Word's OMML equation format during roundtrip conversion.

- **Inline math**: `$...$` — renders within the text flow
- **Display math**: `$$...$$` — renders as a centered block equation
- **Bare environments**: `\begin{align}...\end{align}` — treated as `$$\begin{align}...\end{align}$$`

Bare environments are recognized for all supported amsmath display-math environments (`equation`, `align`, `gather`, `cases`, matrices, etc.). A bare environment comes back from Word as it was, or between `$$` where someone edited it there.

Inline math can be in a link's text, as in `[the case $n = 1$](https://example.com)`. Export writes the equation inside the link's `<w:hyperlink>`, and import writes the hyperlink back as one link around it. Display math in a link's text stays out of the hyperlink. The link's text before it, if any, is one hyperlink, and its text after it, if any, is another, so a link whose whole text is display math exports with no hyperlink. The equation comes back on lines of its own, between those links.

Supported LaTeX elements include fractions, roots, Greek letters, operators, matrices, accents, subscripts, superscripts, delimiters, and amsmath environments. See [LaTeX Equations](latex-equations.md) for the full syntax reference and [DOCX Converter](converter.md#latex-equations) for converter details.

## Images

Image paths can contain spaces: `![alt text](my figures/some image.png)`. Angle brackets and percent-encoded spaces also work: `![alt text](<my figures/some image.png>)` and `![alt text](my%20figures/some%20image.png)`.

Manuscript Markdown supports two syntaxes for images with optional dimension attributes.

An image can be a link's text, or part of it, as in `[![alt text](image.png)](https://example.com)`. In Word it's a linked picture.

### Attribute Syntax

```markdown
![alt text](folder/image.png){width=640 height=480}
```

The curly-brace block after the image reference specifies dimensions. Bare numbers and `px` are pixels; absolute units `in`, `cm`, `mm`, `pt`, and `pc` are converted at 96 px per inch. Both `width` and `height` are optional — when only one is provided, the other is computed from the image's intrinsic aspect ratio.

A brace escaped as `\{`, or written as `&#123;`, right after the image is text, not its block: `![alt text](image.png)\{x}`. DOCX import escapes one so after an image with no size.

Export scales an image wider than its column down to fit it, keeping its aspect ratio: the width of its section's text, between its margins and any binding gutter, or of the narrowest of the template's columns, which each section takes, fitted to that text. A footnote's image fits one of the footnotes' own columns instead, where the template gives footnotes columns of their own, `w15:footnoteColumns`, as far apart as the section's columns, as Word lays them out.

### Figures

An image alone in its paragraph, with a label first in the attribute block after it, is a figure, as in Quarto. So is a Mermaid diagram with a label and a caption in its options (see [Diagram Captions](#diagram-captions)). An image's alt text is its caption:

```markdown
![Rates by region, 2010 to 2020](rates.png){#fig-rates width=4in}
```

A label is `fig-` and the characters of a comment's ID, `[A-Za-z0-9_-]`. The block may also hold `width`, `height`, and `fig-alt="..."`, the image's alt text where the caption shouldn't be, as `fig-alt=""` for none. A figure's block ends at its first `}`, on its line, with no `{` before it, so a value in quotes writes a `}` as `&#125;` and a line end as `&#10;`; a `\"` in quotes is a `"`.

The preview shows each figure with its caption, numbered in document order, as `Figure 1: Rates by region, 2010 to 2020`. Export writes Word the image's paragraph, kept with the next, and below it the caption Word's Insert Caption writes: a paragraph in the [selected caption style](#styles-for-numbered-captions), with `Figure `, a `SEQ Figure` field for the number, which Word renumbers when fields update, then `: ` and the caption's text, formatted as in the brackets.

The title and number are in a bookmark named for the label, as `fig_rates`, which a cross-reference in Word, as `@fig-rates`, points at (see [Cross-References](#cross-references)). Export adds Word's Caption style where the template has none, and keeps the template's where it has one. Where a label's bookmark name doesn't give the label back, as for `fig-a_b`, whose name `fig_a_b` reads as `fig-a-b`, the `MANUSCRIPT_CAPTION_LABELS_*` custom properties keep it.

`crossref:` changes the title and the delimiter, and `fig-cap-location: top` puts each caption above its image, kept with it. A delimiter that ends in a space or tab, as `" — "`, takes no space after it, and a caption with no text, or whitespace alone, takes no delimiter, in the preview too.

```yaml
---
crossref:
  fig-title: Fig.
  title-delim: "."
fig-cap-location: top
---
```

Put the [citation](#citations) inside the caption brackets. The first closing bracket ends the citation and the second ends the caption.

```markdown
![**Annual visits.** Estimates.[@smith2020]](chart.svg){#fig-trend}
```

The image description defaults to the caption text with citations omitted. Use `fig-alt` to supply a separate description.

A comment in a caption is a comment in Word. As the caption is one line, a comment of more than one goes by [its ID](#comment-body-with-id), with its text in a paragraph after the figure:

```markdown
![Annual {#1}visits{/1}](chart.svg){#fig-trend}

{#1>>@Ana | All visits, or first visits only?<<}
```

A tracked change in a caption, a figure's or a table's, is one in Word:

```markdown
![Rates by {++sub++}region](chart.svg){#fig-trend}
```

The image description then has the caption's text as it was before the change.

Cross-references, notes, line breaks and images trigger a warning. Word gets their Markdown as text, with a space for a line break.

An image with a label that isn't alone in its paragraph, or is in a list, a quote, a table, a note, a link, a style block or a tracked change, gets no caption, with a warning. A `{#fig-…}` or `{#tbl-…}` that labels nothing, as in a sentence, starts no comment range (see [ID Format](#id-format)): export writes nothing for it, with a warning, and the preview shows nothing.

Use [`number`](#caption-numbering) to give particular figures their own series or fixed numbers. DOCX import reads Word's figure captions back as figures (see [Figure and Table Captions](converter.md#figure-and-table-captions)).

### HTML Image Syntax

```html
<img src="folder/image.png" alt="alt text" width="640" height="480">
```

Standard HTML `<img>` tags are also supported, with `width` and `height` attributes using the same units as attribute syntax. Word export decodes `src` like a Markdown image path, so `my%20plot.png` refers to `my plot.png` and `%25` represents a literal percent sign.

For Word round trips, avoid `#`, `%` and `&` in image filenames. Export treats `#` as the start of a URL fragment. Import may use Word’s media filename when the original name contains `%` or `&`.

### Supported Formats

PNG, JPG/JPEG, GIF, and SVG.

### Image Folder

When converting from DOCX, an image keeps the path it had, such as `../output/map.png`, if the path is in [the paper's project](#files-a-paper-can-use) and the file there is the picture in the Word document. Import saves any other picture at its original path if that is in the paper's folder and no file is there. Otherwise it uses a folder named after the Markdown file's basename. For example, `paper.docx` produces `paper.md` with images in `paper/`. Import says where it saved each picture. It never replaces a file or writes outside the paper's folder. See [Images](converter.md#docx-to-markdown).

## Mermaid Diagrams

A fenced code block whose info string starts with `mermaid` (or Quarto's `{mermaid}`) is a [Mermaid](https://mermaid.js.org/) diagram:

````markdown
```mermaid
flowchart TD
  A[Screened] --> B{Eligible?}
  B -->|Yes| C[Randomized]
  B -->|No| D[Excluded]
```
````

For Word and PDF export, and in the CLI, the extension draws diagrams itself, with no browser and no network. In the preview, VS Code draws them with its own Mermaid renderer (VS Code 1.121 and later), in the color theme, and with every kind of diagram Mermaid has. Its layout and font differ from export's.

To see in the preview what export will draw, set `manuscriptMarkdown.previewDiagrams` to **As Exported**. The preview then draws each diagram as export does, on a white background, as it will on the page, and shows a diagram export can't draw as its code, with why. This is also how the preview draws diagrams where VS Code has no renderer of its own, before 1.121 or with its Mermaid extension disabled.

To see one larger, right-click it and choose **Open Diagram**, or click the button in its corner: it opens in a tab of its own, as export draws it, with zoom (the toolbar, or Ctrl or Cmd with the mouse wheel) and dragging to pan. The button is a link to the extension, which VS Code asks you to allow the first time.

Exported, a diagram's text is in Calibri, or in the frontmatter's `diagram-font`:

```yaml
---
diagram-font: Times New Roman
---
```

The extension measures each label's width without looking at the fonts installed, so a diagram is laid out the same everywhere. Calibri, Arial, Helvetica, Times New Roman and Courier New, and the Liberation fonts and Carlito that share their metrics, are measured exactly. Consolas is measured as Courier New, which is a little wider, so its boxes may be a little roomy. Any other font is measured as the widest common fonts of its kind are, so for ordinary text its boxes and spacing may be a little roomy but not too tight.

The SVG names the font first, then a font with the same metrics, then the generic family. PDF export draws the first of these it has, or its bundled stand-in, as for document text (see [Export to PDF](converter.md#export-to-pdf)); browsers draw the first they have; LibreOffice draws the font, or its own stand-in for it. The PNG copy for older Word versions draws Carlito, Liberation Serif or Liberation Mono, a line narrowed where its face draws it wider than the font was measured, so it fits its box.

Word export embeds the diagram as an SVG picture with a PNG copy for Word versions that can't show SVG, at its `fig-width` or `fig-height`, scaled down to fit the page if needed (see [Diagram Captions](#diagram-captions)). PDF export draws the SVG.

The picture carries its source. Converting the `.docx` back to Markdown writes the fence again, as long as the picture is still alone in its paragraph. A picture that was replaced or moved into a paragraph's text in Word comes back as an image.

### Diagram Captions

A diagram is a figure, as in Quarto, where `%%|` lines at the top of its code give it a figure's label and a caption:

````markdown
```{mermaid}
%%| label: fig-flow
%%| fig-cap: "Patient flow, by *arm*"
flowchart LR
  A[Screened] --> B[Randomized]
```
````

It's captioned and numbered as an image's figure is, in one series with them, and `@fig-flow` refers to it (see [Figures](#figures) and [Cross-References](#cross-references)). Its caption is Markdown, read as an image's alt text is, and its value is YAML on its line: in double quotes, single quotes or none. `%%| fig-alt:` gives the picture's alt text, figure or not; without it, the alt text is the diagram's kind, as `Flowchart`. Mermaid reads the lines as comments. A diagram's front matter (a Gantt chart's `displayMode: compact`, say) goes after them, as in Quarto, which drops the lines before Mermaid reads the code; the preview does the same for VS Code's renderer.

For a separate **Diagram 1**, **Diagram 2** series, add `%%| number: "Diagram #"` to each diagram’s options. See [Caption numbering](#caption-numbering).

`%%| fig-width:` and `%%| fig-height:` give the diagram's size in inches, as in Quarto, figure or not:

````markdown
```{mermaid}
%%| label: fig-flow
%%| fig-cap: "Patient flow"
%%| fig-height: 5
flowchart TB
  A[Screened] --> B[Randomized]
```
````

With one, the other follows from the diagram's shape. With both, the diagram is as large as fits in both, its shape kept. A diagram may be larger than drawn. Without either, it's as large as drawn. Either way, Word export and PDF export make it smaller where it has to be to fit the page's text: its width, and the page's height, or most of it without a size, leaving room for a caption. The preview, which has no page, shows it at the same size, narrower where the preview is. Export warns where a size is larger than that, or where a value isn't a number of inches above 0, which it ignores.

A diagram shrunk to fit the page keeps its text in proportion. Where that makes the text most of it is in smaller than 6 pt, export warns that it's too small to read. A diagram that runs from left to right with long labels, as `flowchart LR`, is often several page widths wide: drawing it top to bottom (`flowchart TB`), shortening its labels or putting it in a landscape section (`<!-- landscape -->`) gives its text room. Export doesn't keep the text larger and let the diagram run off the page.

A diagram is a picture in its paragraph, as Word places a picture in line with text, so one taller than the room left on its page goes to the next page with its caption, and the text after it stays after it, leaving the rest of the page blank. Word and LibreOffice lay out the `.docx` this way too. A `fig-height` that fits the room left keeps it on the page.

A diagram with `fig-cap` but no `fig-` label, or whose caption has a line break or a `]` alone, gets no caption, with a warning. One that export doesn't draw is code, with no caption; drawn by VS Code's renderer in the preview, it's captioned and numbered there.

Converting the `.docx` back writes Word's caption into the options: the lines stay as written where the label and caption are the same, change where they were edited in Word, and are added at the top where Word added a caption. Where the caption was deleted in Word, the `label` and `fig-cap` lines go too.

**Flowcharts** (`graph` / `flowchart`), in every direction (`TB`/`TD`, `BT`, `LR`, `RL`):

- Node shapes: `[ ]`, `( )`, `([ ])`, `[[ ]]`, `[( )]`, `(( ))`, `((( )))`, `{ }`, `{{ }}`, `>]`, `[/ /]`, `[\ \]`, `[/ \]`, `[\ /]`
- Node metadata, `A@{ shape: doc, label: "Report" }`, on one line or over several, on a node already named or in a chain: every shape name and alias in Mermaid's shape table (`doc`, `docs`, `cyl`, `lin-cyl`, `das`, `delay`, `tri`, `flip-tri`, `fork`, `hourglass`, `comment`, `braces`, `bolt`, `folder`, `cloud`, `person` and the rest), drawn with Mermaid's outlines. As in Mermaid, the small, framed, filled and crossed circles, the fork, the hourglass and the bolt show no label.

  An icon (`icon: "fa:user"`) is drawn as a box with a "?" in it, on the background `form` names, and an image (`img:`) as a dashed frame of its `w` and `h`; neither can be fetched. `pos` puts their label above or below. Other keys, such as `constraint`, are ignored.
- Edge ids, `A e1@--> B`, and an edge's metadata: `e1@{ curve: linear }` draws it straight from point to point, and `step`, `stepBefore` and `stepAfter` in horizontal and vertical runs, self-loops too; the smooth curves (`basis`, `natural`, `monotoneX`, `cardinal` and the like) are drawn as the default one, which is close to them. `animate: true` or `animation: fast` / `slow` dashes it, as Mermaid's animation does (the motion isn't drawn); `step` is ignored. `class e1 name` gives it a `classDef`'s stroke, width and dashes.
- Edges: `-->`, `---`, `-.->`, `==>`, `~~~`, `--o`, `--x` and `<-->`, with longer forms like `--->`. Labels can be written `-- text -->` or `-->|text|`. Edges can be chained (`A --> B --> C`) or fanned out (`A & B --> C`).
- Subgraphs, including nested ones, with titles. Edges can point to a subgraph.
- `classDef`, `class`, `:::`, `style` and `linkStyle`, for fill, stroke, stroke width, dashes and text color, a box's corners (`rx:8px`, or `ry`), and for a label's `font-size`, `font-weight`, `font-style` and `line-height` (in `px`): on a node, its label; on a subgraph, its title; with `linkStyle`, an edge's label. The label is measured at its size and in its bold and italic faces, so its box fits it, and its line height grows with its size. A size may be in `px`, `pt`, `em` or `%`, or a CSS keyword such as `large`; a number without a unit is ignored, as a browser ignores it.
- Bold and italic words in a label, as Mermaid draws them: a markdown string's (`` "`**bold** and *italic*`" ``) `**bold**`, `__bold__`, `*italic*`, `_italic_` and `***both***`, with line breaks inside the string, and in any label the tags `<b>`, `<strong>`, `<i>` and `<em>`. Some words at a size of their own: `<small>` and `<big>` (a sixth smaller or a fifth larger, as a browser draws them), and `<span style="font-size:20px">`, which may also set `font-weight`, `font-style` and `color`.

  In a node's label, `<hr>` draws a rule across it on a line of its own, in the node's stroke color or its style's `border-color` (`<hr style='border-color:#b9b7b0'>`). In a quoted label, whose `"` would end it, write the style in single quotes or with `#quot;`, as in Mermaid: `A["a <span style='font-size:20px'>b</span>"]`.

  Tags nest, and work in a markdown string too. A line with larger words in it is taller, as in a browser. Each word is measured in its own face and size, so the label fits its box. Other tags, such as `<u>`, are shown as written, and a `_` inside a word, as in `snake_case`, is no emphasis. This applies to node labels, edge labels and subgraph titles.
- Quoted labels, `<br>` line breaks and entity codes like `#quot;`. A label wraps at about 200 px, a diamond's at 130 px. A label with `<br>` breaks keeps its own lines, in a diamond too, each as wide as it's written up to about 300 px; a line longer than that wraps into lines as even as they can be, rather than leaving a short last line. Edge labels, here and in state and block diagrams, wrap the same way.

Directives (`%%{init}%%`), front matter, `click` lines and a subgraph's own `direction` are ignored.

#### Placing a flowchart by hand

A flowchart can say where each of its nodes and edges goes, for a figure that has to look exactly as designed. The layout is a block of Mermaid comments, which Mermaid and every other renderer skip, so on GitHub the same flowchart is laid out automatically. Its words are [Wermaid](https://github.com/LandoCole/Wermaid)'s, with what exact placement needs added:

````markdown
```mermaid
flowchart TB
  used["`**Had she used a method
before this pregnancy?**`"]:::question
  stopped["<b>Had she stopped?</b><hr><span style='font-size:14px;color:#52514e'>A note</span>"]:::question
  planned("Planned")
  used -->|Yes| stopped
  used -->|No| planned
  classDef question fill:#f4f3ef,stroke:#716f69,rx:8px,font-size:17px
  linkStyle default font-size:15px,line-height:18px

  %% @layout v1
  %% @canvas 640x280
  %% @heads 11x11
  %% used     at 230,56 ; size 380x72 ; align left 16 ; baselines 30 53
  %% stopped  at 230,200 ; size 380x110 ; align left 16 ; baselines 30 45 67
  %% planned  at 540,200 ; size 150x52 ; align center ; baselines 33
  %% used->stopped  from 230,92 ; to 230,141 ; label at 240,120
  %% used->planned  from 420,56 ; via 540,56 ; to 540,170 ; label at 548,110
  %% @end
```
````

- `@canvas WxH` gives the drawing's size in px and turns the block on. Coordinates are the canvas's, in px, down from its top left, and may have decimals. Without `@canvas` the block changes nothing.
- `@heads LxW` gives every arrowhead's length and width. Such a head is drawn without an outline, over its line, which runs to its tip.
- A node's or subgraph's line starts with its id. `at X,Y` is its box's center and `size WxH` its size; every node and subgraph needs both. A stadium, circle or diamond is stretched to fill its box.

  For a node's label (a subgraph's title stays at its top left), `align left INSET` starts its lines INSET px in from the box's left, and `align center` centers them. `baselines B1 B2 …` gives each line's baseline, down from the box's top. An `<hr>` counts as a line at its own y, and runs from the inset to the box's width less the inset. With baselines, the lines are as written and none is wrapped. Lines past the last baseline go on at its spacing.
- An edge's line starts with `edge ID` (its Mermaid id, `A e1@--> B`), `A->B` where there is one such edge, or `A->B#2` for the second in the source. `from X,Y` is where it leaves its node, `via X,Y X,Y …` its bends, and `to X,Y` the tip of its head. It runs in straight lines between them. An end not given is where a line from its box's center toward the next point leaves the box. `label at X,Y` puts its label's first line's start and baseline there, with nothing behind it, the next lines at the label's `line-height`. Wermaid's `label DX,DY` moves the label from the edge's middle.
- Instructions are separated by `;`, points by spaces. Several lines for one id add to each other.
- Edges are drawn over the nodes they meet, as each meets its node where its author says.
- `@edges`, `@theme`, `@title` and an edge's `style` are Wermaid's and read without effect. `nudge` isn't drawn. A line or instruction the block can't use, such as an id the flowchart doesn't have, is passed over with a warning on export, and so is a loop back to its node without `from`, `via` and `to`, which isn't drawn. Where a node or subgraph has no `at` and `size`, the flowchart is laid out as without the block, with a warning.

In a label also styled in its `<span>`s, put a node's text size and color in the spans rather than its `classDef`, which Mermaid lets win over them. Write a `;` in a label as `#59;`, and a color last in a `style`, as Mermaid reads `#52514e;` as a character code. A collapsed subgraph (`@{ view: collapsed }`) isn't drawn yet; grid placement (`@{ row: 1, column: 2 }`) is ignored, as in Mermaid's default layout.

**Sequence diagrams** (`sequenceDiagram`):

- Participants (`participant`) and actors (`actor`, drawn as a figure), with aliases (`participant A as Alice`), in the order they're declared or first named, shown at the top and bottom of their lifelines
- Participant types: `participant A@{ "type": "database" }`, with `boundary` (a circle with a bar), `control` (a circle with an arrowhead), `entity` (a circle on a line), `database` (a standing cylinder), `collections` (a box with a copy behind it), `queue` (a cylinder on its side), `actor` and `participant`. The settings may give an `"alias"`; `as` after them wins over it. They may run over several lines.
- `create participant B` (or `create actor B`) before the message to B that creates it: B's box is drawn at that message's row and its lifeline starts there. `destroy B` before a message from or to B: B's bottom box is drawn at that message's row and its lifeline ends there. Either message stops at the box's edge.
- Messages: `->`, `-->`, `->>`, `-->>`, `-x`, `--x`, `-)`, `--)`, `<<->>` and `<<-->>`, to another participant or to the same one, with text after a colon
- Half heads: `-|\` and `-|/` (a filled half), `-\\` and `-//` (one stroke), each with `--` for a dotted line, and their reverse forms with the head at the sender (`/|-`, `\|-`, `//-`, `\\-`, and `/|--` and so on). A top half is above the line when it runs left to right, and below when it runs right to left, as Mermaid turns its marker with the line.
- Central connections: `()` after the sender or before the receiver (`A->>()B`, `A()->>B`) draws a dot on that lifeline, the message ending at it
- Activations: `activate` / `deactivate`, or `+` / `-` before a message's receiver, nested
- Notes: `Note left of A`, `Note right of A`, `Note over A` and `Note over A,B`
- Blocks: `loop`, `alt` / `else`, `opt`, `par` / `and` (`par_over` is drawn as `par`, as Mermaid draws it), `critical` / `option`, `break` and `rect` with a color, nested
- `box` around participants, with a color (a name, `rgb()`, `rgba()`, `hsl()` or `hsla()`) and a title; `autonumber` (with a start and a step, or `off`); `title`
- `<br>` line breaks and entity codes like `#59;`. A color with transparency, as `rgba(0, 0, 255, 0.1)`, is drawn as it shows on white.

Lifelines are spaced to fit the text of the messages and notes between them. A two-way self message's number sits on its lifeline, with the head at its start just right of it. `link`, `links`, `properties` and `details` lines and `accTitle` / `accDescr` (on one line or in braces) are ignored. A `create` with no message after it to that participant, or a `destroy` with no message after it from or to that participant, is an error, as is creating a participant already named.

**Pie charts** (`pie`):

- Slices from `"label" : value` lines, clockwise from the top in the order written, each labeled with its percentage of the whole. Labels may be in double or single quotes; values are 0 or more, written as whole numbers (`12`, not `012`) or with digits on both sides of the point (`0.5`, not `.5` or `5.`), as in Mermaid.
- `showData` after `pie`, to show each value after its label in the legend
- `title`, on the `pie` line or its own
- A legend right of the circle, with each slice's color and label

As in Mermaid, a slice under 1% of the whole isn't drawn but is in the legend, and a label written twice keeps its first value. A negative value is an error. Slices take their colors in turn from a set of twelve, starting over past the twelfth as Mermaid's do, chosen to stay distinct in color, including for readers with red-green color blindness, though not all in grayscale; each percentage is in white or near-black, whichever reads better on its slice. `accTitle` and `accDescr` lines are ignored, and so is the `pie` configuration (`textPosition`, `donutHole`, `legendPosition`, `highlightSlice`) and theme variables, in front matter or a directive.

**Class diagrams** (`classDiagram`, `classDiagram-v2`), in every direction (`direction TB`, `BT`, `LR`, `RL`):

- Classes declared with `class`, with a `{ … }` body, by `Class : member` lines or by a relation, each drawn as a box of three compartments: its name (bold), its attributes and its methods, the last two drawn even when empty
- Labels (`class Animal["An animal"]`), backtick names (`` class `Animal Class!` ``) and generic types (`Square~Shape~`, nested as `List~List~int~~`), shown as `Square<Shape>`
- Members: a member with `()` is a method; visibility (`+`, `-`, `#`, `~`); a return type after the `)`, shown after a colon; `$` at the end underlines a static member, `*` sets an abstract one in italics
- Annotations (`<<interface>>`) in a body, after `class Name` or on a line of their own, shown as «interface» above the name (the first one, as Mermaid shows)
- Relations: `<|--` (inheritance, a hollow triangle), `*--` (composition, a filled diamond), `o--` (aggregation, a hollow diamond), `-->` (association, an arrow), `--` (link), `..>` (dependency), `..|>` (realization) and `..` (dashed link), either way round and two-way (`<|--|>`), with labels after a colon and cardinalities in quotes at either end (`"1" --> "*"`)
- Lollipop interfaces (`bar ()-- foo`, `foo --() bar`), each its name with a circle at its end of the line
- `namespace` blocks, nested or with a dotted name (`namespace A.B`), and with labels (`namespace Auth["Authentication"]`), drawn as titled boxes
- Notes (`note "…"`, `note for Class "…"`), the second linked to its class by a dashed line
- `style`, `classDef` (with `default`), `cssClass` and `:::`, for fill, stroke, stroke width, dashes and text color
- `<br>` line breaks, markdown strings and entity codes like `#quot;`

A relation runs from its first class to its second, so `A <|-- B` puts A above B top to bottom (below it in `BT`, left of it in `LR`), as in Mermaid. `click`, `link`, `callback` and accessibility lines are ignored, as is `hideEmptyMembersBox` and the rest of the front matter's configuration.

**Gantt charts** (`gantt`):

- Tasks with an id or none, a start (a date, `after` one or more tasks, or the end of the task before) and an end (a date, a duration, or `until` one or more tasks), in every form of Mermaid's metadata table. Durations are `ms`, `s`, `m`, `h`, `d`, `w`, `M` and `y`, with decimals, added as Mermaid adds them (days and weeks to whole days, months and years by the calendar). A task may refer to one written after it.
- Tags `done`, `active`, `crit`, `milestone` and `vert`. A milestone is a diamond at its start plus half its duration; a vert is a line across the chart with its name under the axis, on no row of its own.
- `section`, drawn as a band across the width, its color alternating, with its name in a column at the left as wide as the names, and its rows taller where a long name wraps
- `dateFormat`, with the tokens of Mermaid's table, read strictly as Mermaid reads them (a start the format doesn't read may be an ISO date, as `2014-01-06T09:00`, or `2014/01/06`); `axisFormat`, with d3's `%` directives; `tickInterval` and `weekday`; `topAxis`; `title`
- `excludes` (weekends, day names and dates, over several lines), `weekend friday`, `includes` and `inclusiveEndDates`. A task's end moves past the excluded days it spans, and excluded days are shaded.
- A line at the current date and time, as Mermaid draws one, where the chart spans it; `todayMarker` gives its color, width, dashes and opacity, and `todayMarker off` hides it. A chart that spans the day it's exported shows that day.
- Settings in the diagram's front matter: `displayMode: compact` (compact mode, tasks sharing a row where they don't overlap) at the top level or under `config:` → `gantt:`; `topAxis`, `axisFormat` and `tickInterval` only under `config:` → `gantt:`, where the chart's own lines don't set them; and `title` only at the top level, where the chart has none. Values may be quoted. Flow-style YAML (`config: {gantt: …}`) isn't read.

Times are wall-clock times, so daylight saving never moves a bar, and a date given with an offset (`Z`) is taken to UTC. The ticks are those d3 picks, as Mermaid's are, but as few as leave each date room beside the next; a `tickInterval` that would make more than 1,000 ticks, or none in the chart, falls back to them. A `tickInterval` whose dates don't fit side by side keeps its grid lines and labels every second, third or later one.

The chart is 624 px wide, a 6.5-inch text column, so Word shows it at the size it's drawn. A title wraps to that width, a word too wide for it broken between characters, and a task's or vert's name wider than it ends in …. `click`, `call`, `href`, `accTitle` and `accDescr` lines and `%%` comments are ignored. A chart may have at most 500 tasks.

**State diagrams** (`stateDiagram` / `stateDiagram-v2`), in every direction (`direction TB`, `BT`, `LR`, `RL`):

- States by id, with a description written `state "Description" as id` or `id : Description`. One description shows in place of the id; a second (`id : more`, or `state "Title" as id:more`) shows under the first, below a divider.
- Transitions `-->`, with text after a colon
- `[*]` as a start (a filled dot) where a transition leaves it and as an end (a ringed dot) where one reaches it: one start and one end for the diagram, and one for each composite state and region
- Composite states (`state Name { … }`), nested, as boxes with their title in a band at the top. Transitions can point to a composite state.
- `<<choice>>` (a diamond), `<<fork>>` and `<<join>>` (bars across the way the diagram runs), or `[[choice]]`, `[[fork]]` and `[[join]]`
- Notes: `note left of A : text`, `note right of A : text`, and the form over several lines ending in `end note`. A note is beside its state, joined by a dashed line: left or right of it in a diagram that runs down or up, above (left of) or below (right of) it in one that runs across, as Mermaid places them. A state can have several notes, on either side or both; those on one side stand one after another.
- A transition from a state to itself is a loop beside it, on the side without a note; one from a composite state to itself, a loop beside its box, each such loop in a place of its own. Notes on a composite state are beside its box, on the sides they name, as a state's are.
- Concurrent regions: `--` inside a composite state splits it into regions, drawn as dashed boxes side by side
- `classDef` (a class defined twice keeps both, the later properties winning), `class`, `:::` (spaces around it allowed) and `style`, for fill, stroke, stroke width, dashes, text color, bold and italic, on any state, start and end states and composite states too
- `<br>` line breaks and entity codes like `#quot;`

A composite state no transition crosses into or out of is laid out on its own, in the `direction` written inside it, or top to bottom where none is, as Mermaid does; one a transition crosses is laid out with the states around it, in their direction, and a `direction` inside it is ignored. `accTitle`, `accDescr`, `click`, `scale`, `hide empty description`, floating notes (`note "text" as N1`), comments (`%%` and `#`), directives (`%%{init}%%`) and front matter are ignored. A `;` is an error, as in Mermaid.

**Entity relationship diagrams** (`erDiagram`), in every direction (`direction TB`, `BT`, `LR`, `RL`):

- Entities named alone, with an alias (`p[Person]`, `a["Customer Account"]`) or in a relationship. One with no attributes is drawn as a box with its name; one with a `{ … }` block of attributes as its name over a table, a row per attribute, in columns of type, name, keys and comment. The keys and comment columns are left out where no attribute has one.
- Attributes: a type (with `[]`, `()`, a trailing `?` or a generic type like `List~int~`, shown as `List<int>`), a name (which may start with `*`, or be in backticks), keys (`PK`, `FK`, `UK`, several separated by commas) and a comment in quotes
- Relationships, from the first entity to the second, with a label after a colon, in quotes or not. Each end's cardinality is drawn in crow's-foot notation: `||` exactly one (two bars), `|o` / `o|` zero or one (a bar and a circle), `}|` / `|{` one or more (a bar and a crow's foot), `}o` / `o{` zero or more (a circle and a crow's foot), and the words Mermaid allows for each (`only one`, `1`, `zero or one`, `one or zero`, `one or more`, `one or many`, `many(1)`, `1+`, `zero or more`, `zero or many`, `many(0)`, `many`, `0+`). `--` and `to` make a solid line (identifying); `..`, `.-`, `-.` and `optionally to` a dashed one.
- Quoted entity names, with spaces and any characters but `%`, `\` and line breaks; names that are numbers; markdown emphasis in names and labels, shown as plain text
- `subgraph` blocks, nested, with an id and a title (`subgraph id [Title]`), drawn as titled boxes. A relationship can name a subgraph's id; it's drawn to the subgraph's box. A subgraph's relationship to itself is an error.
- `style`, `classDef` (with `default`, which every entity takes before its own classes), `class` and `:::`, for fill, stroke, stroke width, dashes and text color. An entity's fill colors its name and every other row.

A relationship's label without quotes is the rest of its line, so it can be several words; Mermaid reads one word there. A quoted label ends at its closing quote. Mermaid's parent cardinality (`u`) is read and has no mark, as in Mermaid. Statements can share a line, as in Mermaid. A subgraph's own `direction` is ignored, as are accessibility lines, the front matter's configuration (including `layout: elk` or `grid` and a grid's placements) and theme variables; every entity is in the one palette, not Mermaid's color per entity.

**Timelines** (`timeline`), left to right or top down (`timeline TD`):

- Time periods with their events: `period : event`, several on a line (`: event : event`) or on lines of their own that start with `:`. A period may have no events.
- `section` lines, which group the periods after them. A section with no periods is drawn as its box, as in Mermaid.
- `title`, wrapped to the diagram's width, or the column's where that is less
- `<br>` line breaks and entity codes like `#amp;`. Long text wraps to its box, and a word too long for it, such as a URL, breaks across lines.

Left to right, the periods are in a row along a line with an arrow, each one's events in a column below it, joined to it by a dashed line, and each section's box is above its periods, across them. Boxes narrow, down to a least width, for the row to fit a 6.5-inch column; more periods than that make a picture Word scales down.

Top down, the periods are down the left of a line with an arrow, each one's events to its right, and each section's box spans the width above its periods. A section's periods and events are in its color; without sections, each period and its events have their own, taken in turn from the twelve colors pie charts use. Periods written before the first section, which Mermaid leaves out, are drawn in a plain color with no section box.

As in Mermaid, an event's text runs to the next colon with a blank after it, so `10:30` in an event is text, but a period's text ends at any colon or `#`; a `#` starts a comment where a period could start, and `%%` after text is part of the text, though a `%%{…}%%` directive is dropped wherever it is. `accTitle` and `accDescr` lines are ignored, and so are theme variables and the `timeline` configuration, including `disableMulticolor`, in front matter or a directive.

**XY charts** (`xychart`, `xychart-beta`), upright or with `horizontal` after the header, which turns the chart so categories run down the left and values along the top:

- `bar` and `line` plots, up to 100 of them, with values that may be negative or decimal (`-.34`, `+1.3`), each in the next color of the set pie charts use
- A plot's title (`bar "Sales" [...]`), which puts it in a legend right of the plot; plots without one are left out of the legend
- A line's point labels (`line [540 "PaLM", 65]`), above each point; a bar's are read and not drawn, as in Mermaid
- `x-axis` with categories (`[jan, feb, "Q3 total"]`) or a numeric range (`2000 --> 2010`), and `y-axis` with a range, either with a title before it; the y-axis title is turned to read bottom to top
- `title` above the chart

As in Mermaid, an axis without a range takes one from the data: the x-axis runs from 1 to the first plot's number of values, the y-axis from the least value of all plots to the most, and a numeric axis's ticks fall at round steps (1, 2 or 5 times a power of ten) inside its range. Values past the last category are dropped.

A plot written before an x-axis of the other kind (categories or a range) is placed on that axis as if written after it, where Mermaid piles its points at the axis's start. Bars rise from the plot's edge, not from zero. Plots are drawn in the order written, each over the ones before, and every bar plot's bars stand in the same place in their category, so a later bar plot covers an earlier one where its bars are taller.

Text with spaces needs quotes: unquoted words run together, so `title Sales Revenue` shows "SalesRevenue", as in Mermaid.

Unlike Mermaid, an axis's labels never overlap each other: category labels wrap to the room between them, and where a word is still too wide they're all turned to read bottom to top (as Mermaid's `labelRotation` setting turns them), with only every second or third shown where even those can't fit; a numeric axis shows fewer ticks than Mermaid's ten where their labels wouldn't fit; and a horizontal chart grows taller for many categories.

Values outside a given range are cut off at the edge of the plot; and a point's label is in the text color, kept inside the plot (unless it's wider than the plot), beside or below its point where there's no room above it.

The chart is 600 by 420 px, about 6.25 by 4.4 inches, larger where a legend or many categories need the room. `accTitle` and `accDescr` lines are ignored, and so is the `xyChart` configuration (`width`, `height`, `showDataLabel`, `chartOrientation` and the rest) and theme variables (`plotColorPalette` and the rest), in front matter or a directive.

**Requirement diagrams** (`requirementDiagram`), in every direction (`direction TB`, `BT`, `LR`, `RL`):

- Requirements of each type (`requirement`, `functionalRequirement`, `interfaceRequirement`, `performanceRequirement`, `physicalRequirement`, `designConstraint`) with `id`, `text`, `risk` (low, medium, high) and `verifymethod` (analysis, inspection, test, demonstration), and elements with `type` and `docref`. Each is drawn as a box with its type in guillemets («Functional Requirement», «Element») over its name in bold, then, below a divider, the fields it has, left-aligned, in Mermaid's words (ID, Text, Risk, Verification; Type, Doc Ref). A long field wraps.
- Relationships `source - type -> target` and `target <- type - source`, of type `contains`, `copies`, `derives`, `satisfies`, `verifies`, `refines` or `traces`, labeled with their type («satisfies») on the line. `contains` is a solid line with a crossed circle at the container's end; the others are dashed lines with an open arrow at the target. The source is above the target top to bottom. A relationship of a box to itself is a loop beside it.
- Names and values in quotes or not, with markdown emphasis shown as plain text, `<br>` line breaks and entity codes
- `style`, `classDef` (with `default`, which every box takes before its own classes), `class` and `:::` (on a definition or a line of its own), for fill, stroke, stroke width, dashes, text color, bold and italic

As in Mermaid, keywords and field names are read whatever their case, the `{` ends a definition's first line, each field and the closing `}` are lines of their own (a quoted value may run over lines), and a relationship's ends must both be defined, before or after it. A field given twice keeps its first value, and a name defined twice as one kind keeps its first definition; a requirement and an element may share a name, and both are drawn, the name meaning the requirement in a relationship, `style` or `class`.

An unquoted value is the rest of its line, so it may hold a keyword, a comma, `%%` or `#`, where Mermaid stops at the first two. A `%%` or `#` comment may end a direction, a definition's `{` or `}`, a risk, a verification method, a quoted value or a relationship. A `%` in a `style`, `classDef` or `class` line is an error, as in Mermaid. Accessibility lines, comment lines, the front matter's configuration (including `layout: elk` or `grid`) and theme variables are ignored; every box is in the one palette, not Mermaid's color per box.

**Quadrant charts** (`quadrantChart`):

- Four quadrants, each a light tint of its own: `quadrant-1` top right, `quadrant-2` top left, `quadrant-3` bottom left and `quadrant-4` bottom right, with each one's text
- `x-axis Low --> High` and `y-axis Low --> High`, each text centered on its half of the axis; with one text (`x-axis Effort`) it starts at the left, or the bottom. An axis ending in `-->` has an arrow after its text. The y-axis's texts are turned to read bottom to top.
- Points, `Name: [x, y]` with x and y from 0 to 1, as circles with their names below
- A point's `radius`, `color`, `stroke-color` and `stroke-width` (as `5px`), written after it (`A: [0.3, 0.6] radius: 8, color: #ff3300`) or from a `classDef` given with `:::` (`A:::big: [0.3, 0.6]`); its own win over its class's, and a stroke is drawn only where it has a width
- `title` above the chart; quoted and markdown strings, `<br>` line breaks in quotes, and entity codes like `#quot;`

As in Mermaid, a chart with nothing in it draws its four empty quadrants, and where there are points each quadrant's text is at its top and the x-axis's texts below the chart; where there are none, they're in the quadrants' middles and above. Points are drawn last to first, so the first written is on top. An axis line with one text keeps the second text an earlier line gave. A title is the rest of its line, quotes and all. Values are 0, 1, or 0 point something (`0.25`): `1.0`, `.5` and values past 1 are errors, as in Mermaid, and so is a text with `(`, `)` or `<` outside quotes.

Unlike Mermaid, texts wrap to fit their quadrant, half of an axis or the chart's width, in at most six lines, the sixth ending in … where there's more. A point's name sits below its circle rather than over a large one, above it where it would fall below the chart.

A circle at the chart's edge pushes the axis texts out rather than covering them; a circle's radius is drawn at most 100 px and its stroke at most 20 px wide, and points whose circles cover more than 1,500,000 px² in all are an error. The chart grows taller where a point's name wouldn't fit above or below its circle.

An axis's arrow is →, not Mermaid's ⟶, which Calibri lacks. The chart is 500 by 500 px, about 5.2 inches square, as Mermaid's is, a little larger where a circle reaches past its edge. `accTitle` and `accDescr` lines are ignored, and so is the `quadrantChart` configuration (`chartWidth`, `pointRadius`, `xAxisPosition` and the rest) and theme variables (`quadrant1Fill` and the rest), in front matter or a directive.

**Mind maps** (`mindmap`):

- A hierarchy by indentation, as in Mermaid: the first node is the root, and each later one is a child of the nearest node above it that is indented less. A node indented less than the row above but more than that row's parent is that parent's child; one indented no more than the root is an error, as a mind map has one root. A tab counts as one space.
- Node shapes: `[square]`, `(rounded)`, `((circle))`, `))bang((`, `)cloud(`, `{{hexagon}}`, and plain text for the default shape, a box with a darker line along its bottom. An id before the shape (`id[text]`) isn't shown.
- Markdown strings (`` "`text`" ``), quoted strings, line breaks inside them, `<br>` and entity codes like `#9829;`. Bold and italic text is drawn plain. Labels wrap on their own.
- `%%` comments on lines of their own

The root is in the middle, its children split between its right and left sides in the order written, clockwise from the top right, so that the two sides are as even as they can be. Each branch grows outward from the root, a node's children in a column beside it, and the branches above and below the root sit closer in, on an arc round it. Mermaid places nodes with a force-directed layout instead, so the two pictures differ in where branches go, but not in what joins what.

Each of the root's children has its own color, from the same set of twelve as pie slices, and its descendants and their edges share it; text is white or near-black, whichever reads better. Edges are curves, widest at the root and narrower at each level out.

Labels wrap at 200 px, as in Mermaid. Where the map is then wider than a 6.5-inch column (624 px), they wrap at 170, 140, 120 or 100 px instead: the widest of those that fits, or where none fits, the one that makes the map narrowest, preferring the wider wrap when two come within 2% of each other. A map still too wide is drawn at that size and Word shrinks it to fit the column.

`::icon(…)` lines are read but no icon is drawn, as icon fonts aren't available in Word or PDF. `:::class` lines are read and ignored, as their styles come from the web page in Mermaid. Configuration (`colorBy`, `layout`, theme variables) is ignored. A mind map may have at most 500 nodes.

**Sankey diagrams** (`sankey`, `sankey-beta`):

- Links from `source,target,value` lines, one to a line, as CSV: a field may be in double quotes, where it can hold commas and line breaks and `""` is a quote. Names are trimmed; a value is read as a number from its start, as Mermaid reads it (`12.5`, `1e3`). Blank lines, `%%` comments and `%%{…}%%` directives, which may run over several lines, are skipped.
- Nodes in columns, placed by d3-sankey's method as in Mermaid. Each node is as tall as the larger of what flows in and out of it, and moves up or down to keep its links level. Each link is a band from its source's right side to its target's left, as thick as its value but at least 1 px, so a link of 0 or a tiny value still shows. A node of no value is drawn 1 px tall.
- Each node's label beside it, with its value after it (rounded to two decimals): right of the node in the left half of the diagram, left of it in the right half
- Settings under `config:` → `sankey:` in the diagram's front matter: `showValues` (`false`, `False` or `FALSE` hides values), `prefix` and `suffix` (before and after each value, each up to 100 characters; the rest is dropped), `linkColor` (`source`, `target`, `gradient` or a color), `nodeAlignment` (`justify`, `left`, `right`, `center`), `nodeWidth` (1 to 200 px), `nodePadding` (0 to 200 px), `width` and `height` (of the area the nodes are laid out in, 600 by 400 by default, each 1 to 2,400 px; a value outside a range is taken as its nearest end, and one that isn't a number is taken as the default), `labelStyle: outlined` (labels left of the nodes before the column of the node with the largest value, each on a white box), and `nodeColors` (a color for each node named).

  A color is a hex code, `rgb()`, `hsl()` or a CSS color name, as `royalblue`.

Nodes take their colors in turn from the set pie slices use, by the order they're first named; a node in `nodeColors` takes its own and skips its turn, as in Mermaid. Links are drawn under the nodes, in their color mixed half with white, which is how Mermaid's half-transparent links look on a white page. Where two links cross, the one written later covers the other. A `gradient` link, Mermaid's default, shifts from its source's color to its target's in narrow steps.

Links can't run in a loop, nor from a node to itself; a negative value is an error, and a diagram may have at most 500 links, and the values into or out of a node must add up to a number within range (under about 1.8e308).

Unlike Mermaid, names may have letters outside ASCII. Also unlike Mermaid, where a column has so many nodes that the padding between them would leave the nodes less than a third of the height, the padding is narrowed to leave them that third; Mermaid keeps the padding, and its nodes and links shrink to a pixel.

Where the width leaves less than 20 px between columns (or a third of the width for each column and each space between, if that's less), nodes are drawn narrower than `nodeWidth` so links have room. Other settings, a `title`, and `%%{init}%%` directives are ignored.

**User journeys** (`journey`):

- Tasks written `Task name: score: Actor, Actor`, left to right in one row in the order written, each with a dot on its top edge for each of its actors, in the actor's color
- `section`, drawn as a box over its tasks; each section's box and tasks take the next color of the set pie charts use. A section written again right after itself is one box, and tasks before the first section are gray, with no box, as in Mermaid.
- Each task's score as a face below the row, higher the better the score: smiling for 4 and 5, a straight mouth for 3, frowning for 1 and 2, on a dashed line down from the task, under an arrow across the diagram
- A legend of the actors at the left, sorted, each with their color; `title`, above the tasks
- `<br>` line breaks and entity codes like `#amp;`

A task's name wraps to its box, and every task is as wide as the longest word in a task's or section's name. A score is a number, as in Mermaid; one below 1 or above 5 is drawn at 1 or 5, and one that isn't a number is an error. What follows a second colon after the actors is ignored, as in Mermaid, and so are empty actor names, which Mermaid draws as unnamed actors. A line that starts with `title ` is the title, as Mermaid reads it.

`accTitle` and `accDescr` lines and comments are ignored: `#`, outside an entity code, to the end of its line, and `%%` anywhere on a line (Mermaid reads a `%%` after other text as part of the name). A `;` is an error, as in Mermaid. A journey may have at most 200 tasks and 100 actors.

**Venn diagrams** (`venn-beta`):

- Sets (`set A`), with a label (`set A["Alpha"]` or `set A[Alpha]`) and a size (`set A:20`). A set's name is a word or in double quotes (`set "Foo Bar"`).
- Unions of two sets or more set before them (`union A,B["Label"]:3`), with a label and a size
- Text nodes in a set's or union's part: `text A1["React"]` on a line indented under the set or union, or `text A,B id["Label"]` naming it anywhere. An indented `text` belongs to the last set or union only while every line since it is such a text line (blank lines and comments aside), as in Mermaid.
- `style` for a set (`fill`, `stroke`, `stroke-width`, `fill-opacity`, `color` for its label), a union (`fill`, `color`) or a text node (`color`)
- `title`, kept as written to a `#` or `;`, quotes and all, as Mermaid shows it; where there's none, the front matter's `title:`

Circles are laid out by venn.js's method, as Mermaid lays them out: each circle's area is its set's size, each pair overlaps by its union's size, as near as circles allow, and sets with no union are kept apart. A set or union with no size is 10 over the square of its count of sets, as in Mermaid, and each pair in a union of three sets or more that has no union of its own overlaps by a quarter of the smaller set.

Each label goes at the point of its part farthest from the part's edges; a union with no label shows none. Text nodes go in a grid in their part, below its label; a word too long for its place in the grid is broken. Groups of sets that don't overlap are set side by side. A set of size 0 isn't drawn, nor are its unions and their text nodes.

Sets take their colors in turn from the same twelve as pie slices. Each circle is filled with a light tint of its color and outlined in it, and its label is in the color darkened; where circles overlap, the part is filled with their tints laid one over the other, as Mermaid's see-through circles show, but opaque, so it prints the same everywhere. The tints are a little stronger than Mermaid's.

A union's `fill` is solid, as in Mermaid, and applies to a pair a larger union implies too. A fill's own transparency (`rgba(…)`, `#rrggbbaa`) is drawn as it shows, times `fill-opacity` for a set. In a diagram of many sets all overlapping, the deepest overlaps may be drawn in the tint of the overlap around them, so the picture draws in good time.

Keywords are read in any case, statements can share a line, and `%%` starts a comment. A union naming a set not set before it, or a negative size, is an error. The `venn` configuration (`width`, `height`, `padding`), the hand-drawn look and theme variables are ignored. A diagram may have at most 12 sets, and 150 sets and unions together.

**Git graphs** (`gitGraph`), left to right (the default, or `gitGraph LR:`), top to bottom (`gitGraph TB:`) or bottom to top (`gitGraph BT:`):

- `commit`, with `id:`, a message (`msg:` or a quoted string, not shown, as in Mermaid), `tag:` (one or more) and `type:` `NORMAL`, `REVERSE` (a circle with a cross) or `HIGHLIGHT` (a square in a square), in any order
- `branch` (with `order:`), `checkout` and `switch`. A name that is also a keyword, such as `cherry-pick`, or a number is written in quotes. A quoted name may run over lines at `\n` or `<br>`.
- `merge`, with `id:`, `tag:` and `type:`; a merge is a circle with a white circle in it, unless its `type:` says otherwise, and its id is shown only where it's given
- `cherry-pick` with `id:`, `parent:` (needed for a merge commit) and `tag:`, drawn as a dark circle with cherries and a tag naming the picked commit unless it has tags of its own
- `title`, or a title in front matter, above the graph

Branches are dashed lines with their names in boxes, in the twelve colors pie charts use, in turn, and each commit is joined to its parents by a thick line in a branch's color, curving where it changes branch; where a commit of the branch it would curve along is between its ends, the line goes round on a lane of its own between the branches, as in Mermaid.

Commits without an id get one as in Mermaid, a number and seven hex digits, the same each time. A commit's id is turned 45 degrees under it, or left of it top to bottom; tags are above it.

Commits whose ids or tags would overlap, on one branch or two, are spaced further apart than Mermaid's fixed step; with `parallelCommits`, a commit whose marker, id or tags would cross those of one at its own step moves on past it alone, where Mermaid draws them over each other; top to bottom, branches are spaced so their names and flat ids keep apart.

These settings are read from front matter (`config:` → `gitGraph:`, in block or flow style) or a `%%{init: {"gitGraph": {…}}}%%` directive: `showBranches`, `showCommitLabel`, `rotateCommitLabel`, `parallelCommits` (each commit a step after its furthest parent, so commits a parent apart line up), `mainBranchName` and `mainBranchOrder`. Other settings, theme variables, `accTitle` and `accDescr` lines are ignored.

Mermaid's errors are errors here, with their line: checking out or merging a branch that doesn't exist, creating one twice, merging a branch into itself or one at the same commit, a merge `id:` already taken, and cherry-picking a commit that doesn't exist, is on the current branch, or is a merge without `parent:`. Mermaid allows two `commit` lines with the same id and draws only the later one; here both are drawn, and the id names the later one. A graph may have at most 500 commits and 100 branches.

**Radar charts** (`radar-beta`; Mermaid 12 doesn't read a plain `radar` header):

- `axis` lines, each naming one or more axes with an id and an optional label in quotes (`axis m["Math"], s["Science"]`). The first axis points straight up and the rest go clockwise, evenly apart. Each axis is `axisScaleFactor` of the radius long, and its label is `axisLabelFactor` of the radius out, a little past the radius by default, whatever the axis's length.
- `curve` lines, one or more curves to a line (`curve a["Alice"]{85, 90, 80}, b{70, 75, 85}`), with values listed in the axes' order or keyed by axis id in any order (`{ math: 85, science: 90 }`, the colon optional). Each curve is drawn in the next color of the set pie charts use, filled with a lighter shade of it, and listed in a legend at the top right.
- `title`, above the chart; a `title:` in the front matter is used where there's no title line
- `max` and `min`: a value lies its share of the way from `min` (0 unless given) to `max` (the largest value of all curves unless given) out along its axis, and values outside them are drawn at the nearest one
- `ticks` (5 unless given, at most 32): the number of rings (a fraction rounded up), evenly spaced out to the radius, however long the axes are, each filled a little darker toward the middle
- `graticule circle` (the default) or `graticule polygon`. On circles a curve is drawn round through its points; on polygons, which have a corner on each axis, it's drawn straight.
- `showLegend false`, which leaves the legend out
- From `config: radar:` in the front matter (block or flow style) or `radar` in a `%%{init: …}%%` directive: `width` and `height` (the radius is half the smaller of the two, 170 px unless given), `marginTop`, `marginRight`, `marginBottom` and `marginLeft` (the least space round the chart), `axisScaleFactor` (how long the axis lines are, as a share of the radius), `axisLabelFactor` (how far out the labels are) and `curveTension` (how round the curves are)

As in Mermaid, axes and curves can be on any lines in any order, and several statements can share a line (`axis a, b curve c{1, 2}`). A curve keyed by axis must have a value for every axis. A curve of listed values whose number of values isn't the number of axes isn't drawn but stays in the legend. Ids are letters, digits, `_` and `-`, and numbers have no sign.

Mermaid's curves and rings are see-through. Here each fill is the shade it would show on white, every curve's fill is under every curve's line, and the rings' lines and the axes are drawn over the fills, so no curve hides another's outline. Where two curves overlap, the later one's fill shows.

Unlike Mermaid, nothing is cut off: the picture grows to fit long labels, the legend and the title, and the legend moves right of anything of the chart level with it. Long labels and legend names wrap, and a label that would run into the one before it moves further out along its axis. `accTitle` and `accDescr` lines are ignored, and so are theme variables (`cScale0` and the radar style options such as `curveOpacity`) and the configuration other than the settings listed above.

**Ishikawa diagrams** (`ishikawa`, `ishikawa-beta`), also called fishbone or cause-and-effect diagrams:

- The effect: the first line of text, on the header's line or below it, drawn in a head at the right end of a level spine
- Causes, one a line, each a cause of the nearest line above it that is less indented. Indentation is counted from the first cause's, so the effect's own doesn't count, and a cause less indented than the first is a cause of the effect; a tab counts as one space.
- Causes of the effect on bones slanting back from the spine, the first above it, the second below, and so on in pairs from right to left, each in a box at its bone's far end. A cause with causes of its own has a long bone, one without a short one.
- Their causes on level bones off their bone, the next level's on slanted bones off those, and so on, level and slanted in turn, each with its label to the left of its bone's end. Every bone has an arrowhead where it meets the spine or the bone it comes off.
- `<br>` line breaks and entity codes like `#amp;`. The rest of a label is shown as written, as in Mermaid: backticks, `*`, `_`, a written `\n` and HTML references like `&amp;` are not read. The labels of causes below the first level wrap to about 15 characters' width, and the effect wraps in the head, which grows to hold every line inside its curve. A cause of the effect stays on one line in its box, as in Mermaid, broken only where it has a `<br>`.

As in Mermaid, a cause's causes are spread evenly down its bone, and the bones on each side of the spine share a length by how many causes each side has. Unlike Mermaid, a bone is made long enough to keep its causes' labels apart, and a pair of bones moves further left where its boxes would meet the pair before it.

A line whose text starts with the word `ishikawa`, in any case, is an error, as in Mermaid, which reads the word as the header: `ishikawa` alone, `ishikawa-review` and `Ishikawa method` are errors. Where the word runs on into a longer one, as in `ishikawa_analysis.R` or `IshikawaChart`, the line is a cause. `accTitle`, `accDescr` and `title` lines are causes too, as Mermaid has no statement but causes.

`diagramPadding` under `config: ishikawa:`, in front matter or an `init` directive, sets the margin round the diagram, up to 1000; theme variables, other configuration and `look: handDrawn` are ignored. As in Mermaid, a directive with no `}%%` ends after its argument where that's a single word (`%%{wrap foo`), and otherwise runs to the end of the diagram.

**Treemaps** (`treemap-beta`, `treemap`):

- Sections (`"Name"`) and leaves with a value (`"Name": 12`, or `"Name", 12`), nested by indentation, in double or single quotes. Values are digits, with `.` and `,` (`1,200.5`), as Mermaid reads them, so none is negative.
- Each section's rows tiled inside it, the largest first, by the squarified layout Mermaid uses (d3's), each leaf's box in proportion to its value. A section has its name at the left of a band at its top and its total at the right; a leaf has its name and its value below it, centered, the name at the largest size that fits, down to a least size, and left out of a box too small for it.
- `classDef` and `:::class` on sections and leaves, for fill, stroke, stroke width, dashes, text color, bold and italic
- `title` above the treemap
- Settings in the diagram's front matter under `config:` → `treemap:` (block or flow style), or under `treemap` in a `%%{init: …}%%` directive: `valueFormat` (d3's format specifiers, such as `,`, `.1f`, `.1%` or `~s`, and Mermaid's `$` forms, such as `$0,0`, `$,.2f` and `$.1%`), `showValues`, `padding` (between boxes), `diagramPadding` (round the treemap) and `nodeWidth` and `nodeHeight`, the canvas being ten times each, as in Mermaid.

  Values follow Mermaid's documentation where its code differs from it: `$,.2f` writes `$1,234.50`, as the documentation says, where Mermaid's code drops the `f` and writes `$1.2e+3`. A `valueFormat` YAML reads as a number (`valueFormat: 1000`), or a number in a directive, is the default `,`, as in Mermaid. `title` at the top level of the front matter is the title where the treemap has none.

The treemap is laid out on Mermaid's canvas, 1000 by 400 px by default, with Mermaid's paddings, so its boxes are Mermaid's, then scaled down to fit a 6.5-inch column, its text not scaled. A section or leaf with a value too small to round to a pixel is drawn as a hairline, not left out. A section's header band is never shorter than its name needs, so where the canvas is scaled down far (a large `nodeWidth`), its rows sit lower than in Mermaid.

Sections take their colors in turn from the twelve that pie charts use, by depth and the larger first, as Mermaid gives them out, and a section with a name used before has that name's color; a leaf has its section's color, and a leaf outside any section a plain gray, where Mermaid's is transparent. Mermaid's opacities are drawn as the solid colors they show on white, a class's fill with its own transparency (`#ff000033`, `rgba(255, 0, 0, 0.2)`) as well.

Where a leaf's name can't fit on one line, it's wrapped between words, where Mermaid would leave it out, and the name and value are centered together, where Mermaid centers the name alone. As in Mermaid, nothing nests under a leaf: a row indented under one belongs to the leaf's section.

Unlike Mermaid, one row is read to a line, blanks at a line's end or before `:::` are allowed, and a class name may be one letter. `accTitle` and `accDescr` lines, theme variables, the `borderWidth`, `labelFontSize` and `valueFontSize` settings (which Mermaid doesn't draw with either) and a directive's other settings are ignored.

As in Mermaid, `showValues` hides the values only where it's the boolean `false` (`false`, `False` or `FALSE`, unquoted), and a lone directive's `null` setting puts back the default over the front matter's. Directives are dropped before the treemap is read, as Mermaid drops them, so one may run over lines after a leaf. A treemap may have at most 1,000 sections and leaves, and their values may total at most 1e150 and, above 0, at least 1e-150. A title word wider than the treemap is broken across lines rather than widening the picture.

**Packet diagrams** (`packet`, `packet-beta`):

- Fields as `start-end: "label"`, a single bit as `bit: "label"`, or a number of bits after the field before as `+count: "label"`, mixed freely. Labels may be in double or single quotes, with `<br>` line breaks and entity codes.
- Rows of 32 bits, top to bottom; a field that runs past a row's end goes on at the start of the next, a box on each row with its label in each, as in Mermaid
- Each box's first and last bit numbered above its left and right edges, a single bit's number centered above it
- `title`, on the `packet` line or its own, drawn centered below the rows; or `title` at the top level of the front matter, where the diagram has none
- Settings under `config:` → `packet:` in the diagram's front matter (block or flow style), or under `packet` in a `%%{init: …}%%` directive: `bitsPerRow`, `bitWidth`, `rowHeight`, `showBits` (`false` or `0` hides the bit numbers, as in Mermaid; a quoted `"false"` doesn't), `bitOrder: descending` (each row mirrored, its highest bit at the left, as hardware registers are drawn), `paddingX` and `paddingY`. Numbers may be quoted. One past its range is held to its end: `bitsPerRow` at most 1,024, `bitWidth` and `rowHeight` at most 200, `paddingY` at most 100. One that can't be drawn, such as no bits to a row or a `bitWidth` under 4, keeps the default.

As in Mermaid, fields run on from bit 0 with no gap or overlap: a field that leaves a gap or overlaps the one before, a range that ends before it starts, and `+0` are errors, naming the line. The picture is 32 px a bit, 1,026 px wide by default, so Word scales it down to the column.

Unlike Mermaid, whose labels can run past a narrow box, a label wraps and shrinks to fit its box, and is cut short with an ellipsis where even that can't fit. A label whose box is too narrow for even one of its characters is left out. A bit number that would run into another on its row is left out, so a box too narrow for both of its numbers shows only its first bit's. Where a bit number or a title character is wider than the columns, the picture widens to hold it.

`accTitle` and `accDescr` lines and theme variables are ignored. Directives are dropped before the diagram is read, as Mermaid drops them, so one over lines joins the text either side of it. A diagram with no fields, a title alone, isn't drawn. A diagram may have at most 500 rows and 2,000 boxes.

**Block diagrams** (`block-beta`, `block`):

- Blocks named alone or with a shape and a quoted label: `["…"]`, `("…")`, `(["…"])`, `[["…"]]`, `[("…")]`, `(("…"))`, `((("…")))`, `>"…"]`, `{"…"}`, `{{"…"}}`, `[/"…"/]`, `[\"…"\]`, `[/"…"\]` and `[\"…"/]`, drawn as the flowchart's shapes, several to a line or one to a line
- `columns N` (or `columns auto`, one row) for the diagram and for each composite, and a block's width in columns (`b:2`)
- Composite blocks, `block:id … end` (with a label and a width: `block:id["Label"]:2`) or `block … end`, nested, drawn as boxes around their blocks, a label in a band at their top
- `space` and `space:n`, empty cells
- Block arrows, `id<["label"]>(right)`, pointing `right`, `left`, `up`, `down`, `x` (both ways across) or `y` (both ways up and down), or several of these (`(x, down)`), each set drawn as Mermaid draws it
- Edges `-->`, `---`, `==>` (thick), `-.->` (dotted), `<-->`, `--x`, `--o` and `~~~`, with labels in quotes (`A-- "label" -->B`, the link after the label taking a tail of `<`, `x` or `o`, as `o-->`) and chains (`A --> B --> C`)
- `style`, `classDef` (with `default`, which every block without a class of its own takes) and `class`, for fill, stroke, stroke width, dashes and text color
- `<br>` line breaks, markdown strings and entity codes like `#quot;`

As in Mermaid, blocks are laid out left to right in rows of the columns given: every column is as wide as the widest block, by the columns it spans; every block but a composite is as tall as the tallest, a composite as tall as its own blocks make it, and a row as tall as its tallest; and a block fills its cell, but for a stadium, circle, double circle, diamond and block arrow, which keep their size, centered. A composite's blocks grow to fill the cell it's in. A block is placed where it is first named, in a block or an edge, and naming it again changes its shape and label.

Edges run straight from block center to block center, over the blocks between, ending at their outlines, with the label at the middle, or, where it would cover a block, a mark or another label, moved the least it can across the edge (above or below one running across, beside one running up or down), their marks smaller where the gap between two blocks is shorter than they are; an edge from a block to itself is a loop beside it, on the first of its right, left, top and bottom with room for the loop and its label before the next block, a composite's caption or side, or another loop, the gaps between blocks widened where none has (in a crowded grid a loop may still cross a neighbor), and one between a block and a composite it's in runs from the block to the composite's side, out the way the block is from the composite's middle.

A label must be in quotes, as in Mermaid. `~~~` draws a line, as Mermaid draws it in a block diagram. Unlike Mermaid, a block wider than what's left of its row is cut to the row; a composite's label is above its blocks, not behind them; a block arrow's label has a little room at either end of its shaft; and an edge chain joins each block to the next.

`accTitle` and `accDescr` lines and `%%` comment lines are ignored, and so are theme variables and the rest of the configuration, but for `padding`, the gap between blocks, under `config:` → `block:` in the front matter (block or flow style) or `block` in a `%%{init: …}%%` directive. A later `style` for a block replaces its earlier one, as in Mermaid, and a `style` for a block that's never named is an error.

**Kanban boards** (`kanban`):

- Columns and the tasks indented under them. A node is an id (`docs`), an id with a label in brackets (`docs[Write the docs]`), or a label in brackets alone. The first node's indent is the columns'; a node indented further is a task in the column above it, however deep. A label in brackets may run over lines, and may be in quotes or a markdown string (`` "`…`" ``), with markdown emphasis shown as plain text, `<br>` line breaks and entity codes. Mermaid's other brackets (`( )`, `(( ))`, `{{ }}` and the rest) are read, and draw the same card.
- Task metadata in `@{ … }`, on one line or several: `assigned`, drawn at the card's right under its label; `ticket`, at its left on the same row (the two take a row each where they'd meet); `priority`, a line down the card's left edge, red for `Very High`, orange for `High`, blue for `Low` and light blue for `Very Low`, none for `Medium`; and `label`, which replaces the label in brackets.
- `sectionWidth` under `config: kanban:` in the front matter (block or flow style), or under `kanban` in a `%%{init: …}%%` directive: each column's width, from 80 to 1,000 px (a width outside that is held to it, and one that isn't a number above 0 is the default, 200 px)

As in Mermaid, columns stand side by side, each the section width wide, its title at the top and its cards stacked below in the order written. Columns differ in height with their cards, the titles share one band as tall as the tallest needs, and a long label makes its card taller. Each column takes the next of the twelve colors pie charts use, tinted pale; cards are white.

A wide board makes a picture Word scales down to the page. A node indented less than the first column is an error, where Mermaid misplaces it. `::icon(…)` and `:::class` lines, `ticketBaseUrl` (the ticket's link, which a printed board can't follow), other metadata keys, theme variables and the rest of the configuration are ignored.

Export doesn't draw other diagram types (C4 diagrams, architecture diagrams and so on) yet. They stay code blocks: export gives a warning, and a preview that draws diagrams as exported notes why. A diagram in a list, a quote, a footnote or a custom style block also stays code there. The default preview leaves all of these to VS Code's renderer, which draws them.

## CriticMarkup

Five annotation operations for tracking changes. See [CriticMarkup Syntax](criticmarkup.md) for details.

- Addition: `{++text++}`
- Deletion: `{--text--}`
- Substitution: `{~~old~>new~~}`
- Comment: `{>>text<<}`, or `{x}{>>text<<}` for a [resolved](#resolved-comments) one
- Highlight: `{==text==}`

A backslash before an opener's `{` makes it text, as in Markdown: `\{++text++}` is the text `{++text++}` in export, the preview and the editor. So is `\{#id}`, `\{/id}` or `\{#id>>`. Two backslashes are an escaped backslash, so `\\{++text++}` is a `\` and an addition.

> [!NOTE]
> We use CriticMarkup's `{==text==}` highlight syntax to denote text associated with a comment. To colorize text without commenting on it, see [color highlights](#color-highlights) below.

## Manuscript Extensions

Manuscript Markdown extends CriticMarkup with colored highlights, comment attribution, and overlapping comments.

### Color Highlights

Standard Markdown highlight syntax with an optional color suffix:

```markdown
==highlighted text==          (default color)
==highlighted text=={red}     (red highlight)
==highlighted text=={blue}    (blue highlight)
```

A backslash before the opening `==` escapes it, as in Markdown: `\==text==` is the text `==text==`, which export, the preview and the editor don't highlight. One before the closing `==` escapes nothing: `==a\==` highlights `a\`.

#### Available Colors

14 colors matching the MS Word highlight palette:

| Color | Syntax |
|-------|--------|
| Yellow (default) | `==text==` or `==text=={yellow}` |
| Green | `==text=={green}` |
| Turquoise | `==text=={turquoise}` |
| Pink | `==text=={pink}` |
| Blue | `==text=={blue}` |
| Red | `==text=={red}` |
| Dark Blue | `==text=={dark-blue}` |
| Teal | `==text=={teal}` |
| Violet | `==text=={violet}` |
| Dark Red | `==text=={dark-red}` |
| Dark Yellow | `==text=={dark-yellow}` |
| Gray 50% | `==text=={gray-50}` |
| Gray 25% | `==text=={gray-25}` |
| Black | `==text=={black}` |

#### Distinction from CriticMarkup Highlights

- `{==text==}` is a **CriticMarkup highlight** (rendered with grey background) — denotes a commented-on region
- `==text==` is a **format highlight** (rendered with the configured default color) — denotes colored text
- The `{color}` suffix is unambiguous because CriticMarkup uses `{` *before* `==`, not after
- An `==` right before a `}`, as of `{==text==}`, closes no format highlight, so `\{==text==}` is the text `{==text==}`. DOCX import writes a `}` right after a highlight as `\}`, as in `==text==\}`
- A `{` that a backslash escapes is text, so an `==` right after it opens a format highlight: `\{==text==\}` is a `{`, the highlighted text and a `}`, which is how DOCX import writes Word's literal braces around a highlight
- The `==` of a `{==` closes no format highlight: `a == b {==c==}{>>note<<}`, which is how DOCX import writes Word's text `a == b` before a commented `c`, is a comment on `c`, not a highlight of ` b {`. After an escaped `{`, as in `==a \{==`, the `==` closes one

#### Markdown in a highlight

A highlight's content is Markdown. Emphasis, code, equations, citations and footnote references inside `==...==` export to Word as they do elsewhere. The highlight covers code, a citation, a footnote reference mark and an equation, but not an inline equation with a tracked change in it or in an insertion. Word holds a highlight on an equation in each of its runs.

Import writes a highlighted inline equation in `==...==`, with any highlighted text around it, as `==a $x$ b==` or `==$x$=={red}`, but writes one with an `=` or a `}` in it, as `$x = y$` or `$\frac{a}{b}$`, or one in a tracked change, without it. An `==` would end the highlight, and the editor's highlighting and navigation read no `=` or `}` inside `==...==`, so they would pair its closing `==` with the next highlight's opener. An equation takes no bold or italics, so in bold text a highlighted equation comes back with the bold on the text beside it, as `**a** ==$x$== **b**`.

It writes a highlighted display equation in `{==...==}`, its lines as written, as in a tracked change, so `{==$$`, `\text{a`, `- b}`, `$$==}` comes back as it was, and with a color but the default in a highlight inside it, as `{====$$`...`$$=={red}==}`. An `==` in the equation would end that inner highlight, so an equation of a color but the default with one in it comes back without its highlight.

In a list item, the span's lines after its first come back without the list's indent, which export keeps in a span's lines, so it would go into the equation's text, as it does for a tracked change's. An equation in a paragraph's text comes back without its highlight, as `{==...==}` would end the paragraph there.

One with a comment on it comes back without the highlight, in the comment's ID form, `{#1}$$`...`$${/1}`, as export would put a comment's markers around a highlight in paragraphs of their own. A comment on a highlight that ends with display math, as `{==$$`...`$$==}{>>note<<}`, goes around the equation in its paragraph, as Word puts one, and comes back in that form too.

On DOCX import, highlighted code, citations, footnote references and equations come back inside the highlight. An equation that Word doesn't highlight ends it, so the next export doesn't highlight it either: `==a ==$x$== b==`; in a tracked change, where import reads no equation's highlight, it goes on inside, as before. For example: `==see [@smith2020]==`, `==as reported.[^1]==`, `==a $x$ b==`, also inside a tracked change, `{++==as reported.[^1]==++}`.

Where one span of the change can't hold them, as with code holding the change's closer, which puts the span on one side of a substitution, and a struck `}` or a `~>`, which that side can't hold, they come back in highlights of their own, each in a span that holds it: ``{--~~==\}==~~--}{~~==`a --}`[^1]==~>~~}``.

Emphasis comes back inside the highlight too, `==a *b* c==`, but a tracked change comes back in a highlight of its own: `==a *b* {++c++}==` comes back as `==a *b* =={++==c==++}`. Highlighted code with `==` in it, which would close the highlight even in code, comes back in spans highlighted apart, split between the two `=`, each with its color named, yellow too: ``==`x =`=={yellow}==`=`=={yellow}``. Export writes a run for each span, formatted alike, which Word shows as one.

A highlight keeps the spaces and line breaks at its edges, which Word highlights: `==a ==b`, and `==a\` + newline + `==b`. At the end of a paragraph, where `==` alone on the last line would read as a heading's underline, the line break before it is `<br>`: `==a<br>==`. It keeps them next to an `=` or another highlight too, where import writes no `===`, which the editor reads as no highlight. An `=` right before a highlight comes back as a character reference, `a&#61;== b==`, and so does one that ends its text, `==[^1]a&#61;==`, or text before a note reference or an equation in it, `==a&#61;$x$==`.

A highlight of the default color right before another, as of code or another color, comes back with its color, `==a =={yellow}==b=={red}`. Text right after a highlight that its `==` would take, a `}`, an `=` or a color such as `{red}`, is escaped: `==b==\=c`.

#### Nesting with CriticMarkup

Format highlights and CriticMarkup can nest in both directions:

**Format highlight inside a critic highlight** — a highlighted word within a commented-on sentence:

```markdown
{==sentence with ==highlighted== word==}{>>comment<<}
```

**Critic highlight inside a format highlight** — a commented phrase within highlighted text:

```markdown
==text with {==commented==}{>>comment<<} word.==
```

**Other CriticMarkup inside a format highlight** — additions, deletions, comments, and substitutions can appear within `==...==`:

```markdown
==text {++added++} more==
==text {>>note<<} more==
```

**Highlight spanning a comment boundary (ID-based syntax)** — when a highlight starts before and ends within a commented-on region, the converter produces separate `==...==` regions on each side of the `{#id}` boundary:

```markdown
==before =={#1}==overlap== after{/1}
```

#### Configuration

The default highlight color can be configured via VS Code settings:

```json
{
  "manuscriptMarkdown.defaultHighlightColor": "yellow"
}
```

Unrecognized color values fall back to the configured default.

### Revision Attribution

An addition, deletion or substitution can be followed immediately by its [attribution](criticmarkup.md#change-attribution): `{@NAME (yyyy-mm-dd hh:mm)}` or `{@NAME}`, as in a comment. The name uses UTF-8 percent escapes for `%`, braces, `|`, `\`, `&`, tabs, form feeds, line ends, backticks, `$`, `<` and `>`, and for whatever would otherwise change how it reads: whitespace at its edges, a space before another, the first of a doubled `=`, `+`, `~` or `-`, a last `=`, `+`, `~` or `-`, and the `(` of a last group that reads as a date. The date is in the frontmatter's `timezone`, as a comment's is; one with seconds or an offset is read too. A parenthesized group that isn't a date is part of the name. For example, `{~~18~>24~~}{@Jo (2025-04-01 09:08)}` gives both the deletion and insertion the same author and time. A change without one keeps the usual CriticMarkup syntax. Import writes attribution only with `manuscriptMarkdown.trackedChangeAttribution` on (CLI: `--tracked-change-attribution`); export reads it either way.

### Comment Attribution

Comments can include author name and timestamp:

```markdown
{>>@alice (2024-01-15 14:30) | This needs revision<<}
```

A blank line in a comment's text separates two of the Word comment's paragraphs, and a single line's end is a line break. In a quote, each of the comment's lines after the first starts with the quote's `>`.

On DOCX import, a comment in a table cell whose text has more than one line takes [ID syntax](#overlapping-comments), with its body below the table, because a pipe table's cell can't hold a line's end. So does a comment on an HTML comment outside a table, `{#1}<!-- a -->{/1}`, because `{==...==}` would show the HTML comment as text, and a line that starts with the comment and its body is an HTML block. Its range covers all of the HTML comment where Word started or ended it inside the comment's hidden text. In ID syntax the HTML comment is a paragraph, which a blank line keeps apart from text on the lines before and after it, even where its block had none.

An HTML comment a paragraph can't hold, one with a blank line, a line of `***` or `---`, or a line that starts with `<!--`, stays an HTML block, with the Word comment after it, `{>>...<<}`, which the block shows as text.

A Word comment whose text or a reply's has a line break goes in a paragraph of its own after the block instead, a `{>>...<<}` on no text, with a blank line before and after it, in a quote or a list item too, where the item's indent goes on its first line alone, as the indent of a line in a CriticMarkup span is its text's: on the block's last line, its first line end would end the block, which would show the rest of that line as text and leave the rest of the comment a paragraph of its own. There it stays a Word comment, and the HTML comment stays hidden.

So does one in a paragraph that starts with another HTML comment out of the range, or that holds one a paragraph can't, as `<!-- b --->`, and so do the other HTML comments in that Word comment's range. It stays on the block's line, as before, where a line break and text follow the block in its paragraph, whose `\` would end the block's line, or where a comment in the block starts as a directive does, which the block, alone in its paragraph, would be read as.

A range whose comment the file has no body for, which Word shows nothing of, imports as its text alone, as `{==text==}` with no comment after it would be a highlight.

A comment whose text, or a reply's, has a line after its first that reads as a table's delimiter row, as `--- | ---`, takes ID syntax too, but for one on no text at the start of a paragraph, whose opener already starts its line, and one on an HTML comment, as above. Written after its anchor, its lines would make a table with the opener in a cell, which reads it as text. In ID syntax, the body's opener starts the table's first line, before the table.

Replies written one after another, as `{>>note<<}{>>reply<<}`, go in the body instead, each on a line of its own, where one of them has such a line, as its opener after the one before would be in the table's cell.

#### Replies

A reply to a comment can go inside the comment, before its `<<}`, or right after it:

```markdown
{==Background and significance==}{>>@alice (2024-01-15 14:30) | Shorten this?
  {>>@bob (2024-01-15 15:02) | Done<<}
<<}

{==Background and significance==}{>>@alice (2024-01-15 14:30) | Shorten this?<<}{>>@bob (2024-01-15 15:02) | Done<<}
```

Both export to Word as the same comment and reply, and a comment can hold more than one reply, or have more than one after it. Inside the comment, its own text is what comes before its first reply, and the replies can go on lines of their own. A reply's text is all that's in it, so a `{>>...<<}` inside a reply is text of the reply, as Word has no reply to a reply.

A comment body with an ID takes replies the same ways, `{#1>>note {>>reply<<}<<}` or `{#1>>note<<}{>>reply<<}`. A reply after a comment follows its `<<}` with no space between: after a space, it's a comment of its own. So are comments on no text one after another, as `{>>a<<}{>>b<<}`, so a reply to a comment on no text goes inside it, `{>>a {>>b<<}<<}`.

DOCX import writes a comment's replies inside it, each on a line of its own, but keeps them after it for a comment that export wrote with its replies after it. The preview's tooltip shows a comment's replies on lines after its text either way, a range's too. Next Change selects a comment with the replies inside it, and the editor colors a reply's `{>>` and `<<}` as it does a comment's, and a comment's `<<}` on a line after its opener's too.

#### Resolved Comments

`{x}` right before a comment marks its thread resolved, as **Resolve** does in Word:

```markdown
{==Background and significance==}{x}{>>@alice | Shorten this?<<}{>>@bob | Done<<}

{#1}Background and significance{/1}{x}{#1>>@alice | Shorten this?<<}
```

**Resolve or Reopen Comment**, in the **Markdown Annotations** menu, adds or removes the `{x}` of the comment at the cursor, or of the comment on the text at the cursor. With formatting between the text and its comment, as in `**{==text==}**{>>note<<}`, put the cursor in the comment. Export and import keep it both ways. The preview takes the highlight off a resolved comment's text, shows ✓ in place of 💬 for one on no text, and starts its tooltip with “✓ Resolved”.

Word resolves a whole thread, so `{x}` goes before the thread's first comment. Before a reply after it, as in `{==text==}{>>note<<}{x}{>>reply<<}`, it marks nothing, and export warns of it. A `{x}` inside a comment is the comment's text.

`{x}` is a marker only with a comment's `{>>` or `{#id>>` right after it, with no space between. Elsewhere, and in an equation, as in `$e^{x}{>>note<<}$`, it is text. Write `\{x}` for the text `{x}` right before a comment, as import does. Other CriticMarkup tools show the `{x}` as text.

#### Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `manuscriptMarkdown.includeAuthorNameInComments` | `true` | Include author name |
| `manuscriptMarkdown.authorName` | `""` | Override author name (empty = OS username) |
| `manuscriptMarkdown.includeTimestampInComments` | `true` | Include timestamp |

Timestamp format: `yyyy-mm-dd hh:mm` in local timezone.

### Overlapping Comments

Standard CriticMarkup comment syntax (`{==text==}{>>comment<<}`) does not support overlapping comment ranges. Manuscript Markdown adds ID-based comment syntax that allows comment ranges to overlap, nest, or share boundaries.

#### Syntax

##### Range Markers

- **Range start**: `{#id}` — marks where the comment's highlighted range begins
- **Range end**: `{/id}` — marks where the highlighted range ends

##### Comment Body with ID

`{#id>>comment text<<}`

The `#id` appears between `{` and `>>`, extending the existing comment syntax. Author attribution uses `@Author (Date) | text` format — see [Comment Attribution](#comment-attribution).

A body can go on the lines after its paragraph, in a paragraph of its own, or at either end of a line. It adds no text to Word: the line ends and spaces around it, and a paragraph that holds only bodies, don't export. A quote right before or after such a paragraph comes back as many blank lines from the block on its other side as the side of it with more had.

A line break written as one, a `\` or a `<br>`, does, as at the end of a range before its body, `{#1}a<br>{/1}{#1>>note<<}`, though a line end in `breaks` mode or a grid table's cell doesn't. On DOCX import, each body goes back where you wrote it. The body of a comment added in Word goes on the lines after its paragraph, in a note's too, inside its quote if it has one, or after a blank line below a table.

A range can go on over paragraphs, and over the cells of a pipe or grid table, from one cell to the next in the table's order, as `| {#1}c | d{/1} |`: and into and out of the table, as `| {#1}c | d |` then `After.{/1}` after the table: import writes a Word comment over several cells, or over cells and the text around their table, so, as one comment, where a comment in each paragraph and cell would give Word one for each. A range open over a whole table needs no ID markers in its cells, an HTML table's too.

An HTML table's cells don't take comment syntax (see [HTML Tables](#html-tables)), so import writes a comment that starts or ends in a table that is HTML whatever its cells hold, for its shape, as one with merged cells, or a font or column widths with `-->`, or in a table written as its embed directive, whose cells it leaves out, as a copy in each paragraph and cell.

The preview highlights a range in each paragraph and cell it covers, and where it starts or ends inside a tracked change, emphasis or another range, ends that and starts it again around the range's own end, so neither loses its formatting.

#### Examples

##### Nested Overlapping comments

```markdown
This is the first sentence of a {#1}paragraph. {#2}This is the second
sentence of a paragraph.{/2}{/1}

{#1>>@alice (2024-01-15 14:30) | This is comment 1.<<}
{#2>>@bob (2024-01-15 14:31) | This is comment 2.<<}
```

Comment 1 covers "paragraph. This is the second sentence of a paragraph." while comment 2 covers only "This is the second sentence of a paragraph." — their ranges overlap.

Non-numeric identifiers also work:

```markdown
{#outer}The entire {#inner}important{/inner} sentence.{/outer}

{#outer>>@alice | General note<<}
{#inner>>@bob | Key word<<}
```

##### Non-overlapping with IDs

When `alwaysUseCommentIds` is enabled, even non-overlapping comments use ID syntax:

```markdown
{#1}highlighted text{/1}{#1>>@alice | note<<}
```

##### Non-nested overlapping comments

Overlapping comments need not be nested. E.g., comment 1 can begin before, and end inside of, comment 2:

```markdown
This is the first sentence of a {#1}paragraph. {#2}This is the{/1} second
sentence of a paragraph.{/2}
```

In this example, comment 1 refers to `paragraph. This is the`.

On DOCX import, ranges that end at the same place end in the order they start, as `{#1}a {#2}b{/1}{/2}`, whatever IDs Word gave the comments, which keeps them the same through the next round trip.

An ID can have more than one range. DOCX import writes a comment that goes from a paragraph into a table so, with a range in each paragraph and each cell, as `{#1}Before.{/1}` and `| {#1}a{/1} | b |`, since a cell can't hold a range that goes on past it. Word takes one range for each comment, so export writes one, from the ID's first start to its last end.

Export writes Word a range's markers only with its comment and both its ends, as the preview shows it. A `{#id}` with a body and no `{/id}` after it ends with its paragraph or table cell, so Word's one range for the ID runs from its first `{#id}` to the end of the last such one's paragraph or cell, past its last `{/id}` where that comes before.

The markers of an ID with no body anywhere, which export warns of, and a `{/id}` before its ID's first `{#id}`, or in a note whose `{#id}` is in the text, write nothing. Where such a marker has a space on each side, or a space and a line's start or end, the space on one side goes with it, as for a word taken out: `Text {#sec} here.` gives Word `Text here.`, and a Pandoc heading ID, as in `# Intro {#intro}`, gives `Intro`.

#### ID Format

IDs use `[a-zA-Z0-9_-]+` — alphanumeric characters, hyphens, and underscores. No spaces. An ID that starts with `fig-` or `tbl-` is a caption's label (see [Figures](#figures) and [Table Captions](#table-captions)), so `{#fig-map}` starts no range, though `{#fig-map>>…<<}` is still a comment's body and `{/fig-map}` still ends a range. Import gives a comment that was exported with such an ID a number instead.

The DOCX-to-Markdown converter generates numeric IDs; users may write descriptive IDs like `intro-note`. On DOCX import, a comment keeps the ID it was exported with. The others, such as those added in Word, take the numbers no comment kept, in the order they first appear. So an ID stays the same from one round trip to the next, even after a comment written as `{==text==}{>>comment<<}`, whose ID doesn't show.

#### Backward Compatibility

`{==text==}{>>comment<<}` continues to work unchanged. The new syntax is only required when comment ranges overlap. By default, the converter uses the traditional syntax for non-overlapping comments and switches to ID-based syntax only when overlapping is detected.

#### Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `manuscriptMarkdown.alwaysUseCommentIds` | `false` | Always use ID-based comment syntax (`{#id}...{/id}{#id>>...<<}`) even for non-overlapping comments |

CLI flag: `--always-use-comment-ids`

## Known Limitations

### List Item Block Content

The Markdown-to-DOCX converter preserves the first paragraph, nested sublists, blockquote continuation blocks, and HTML blocks within a list item. A comment alone in its block is hidden in Word, as one at the top level is. So is a block that starts and ends with a comment, as `<!-- c --><div>a</div><!-- d -->`, whole, with what's between its comments, as at the top level. A block that starts with a comment and goes on, as `<!-- c --><div>a</div>`, exports as text, as at the top level, and imports as it was.

Other block-level content in list continuation — such as fenced code blocks, indented code blocks, horizontal rules, and tables, whether in Markdown or HTML — isn't in the Word file. Import puts it back after the text before it, unless someone deleted that text in Word. So it goes with a comment after the item's text that reads as a directive, as `<!-- landscape -->`, which a list item can't hold, but for a style block's fences, each on a line of its own (see Custom Styles).

A heading in a list item is a paragraph in Word, and comes back as the heading it was. Each of these gives a warning. So does a `<pre>`, `<script>`, `<style>`, or `<textarea>` block, or a comment, with a blank line in it, which ends the block inside a list item and isn't in the Word file.

To have such content in Word, move it outside the list:

````markdown
1. First item
2. Second item

```python
# Now outside the list, so Word has it
print("hello")
```

3. Third item
````

### Blockquote Block Content

The Markdown-to-DOCX converter doesn't carry a list, heading, code block, table or horizontal rule inside a quote. It exports a list, heading or code block there as the quote's paragraphs, which keep its text but not its markers, a code block's lines as lines of one paragraph, and drops a table, a horizontal rule or an empty code block. It emits a warning for each, and each comes back from Word as it was. A grid table's lines in a quote aren't a table, in the preview or in Word, but the quote's text.

To have one in Word as it is, end the quote before it and start another after.

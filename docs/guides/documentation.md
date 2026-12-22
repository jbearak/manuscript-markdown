# Writing Technical Documentation

Make a short manual that a reviewer can edit in Word. Save this as `guide.md` and open **Preview to the Side** (`Ctrl+K V` or `Cmd+K V` on Mac).

````markdown
# Count visits

Run the example in Python.

```python
visits = [18, 24]
print(sum(visits))
```

> [!TIP]
> Count each visit once, even if the same bee returns later.

| Garden | Visits |
| --- | ---: |
| North | 18 |
| South | 24 |
````

Check for a code block, a tip and a two-column table. **Export → Export to Word** creates `guide.docx`. The code is editable text in Word. Importing the document restores the language on the code fence.

## Workflow

### 1. Drafting

Keep the instructions and expected output together. Here the example prints `42`. To show the steps visually, add a [Mermaid diagram](../specification.md#mermaid-diagrams).

### 2. Code Blocks

Put the language after the opening fence, as in `python` above. Backticks also protect inline examples. Inside code, `{++text++}` stays literal, so put review markup around the code span.

```markdown
Run {==`sum(visits)`==}{>>Should we show the expected output?<<}
```

If a reviewer comments on part of an inline code example in Word, import [expands the range](../converter.md#comment-boundary-expansion-in-code-runs) to the whole span.

### 3. Review and Feedback

[Send the Word copy and compare the returned draft](review.md). If the reviewer corrects data in an embedded table, update the original data file too. The next export reads that file again.

### 4. Callouts and Notes

Use blockquotes for simple callouts:

```markdown
> This is a note or aside.
```

For GitHub-style typed callouts:

```markdown
> [!NOTE]
> Highlights information readers should be aware of.

> [!TIP]
> Optional advice to help readers succeed.

> [!WARNING]
> Critical information about risks or unexpected behavior.
```

### 5. Tables

Manuscript Markdown supports three inline table formats—pipe tables, Pandoc grid tables, and HTML tables—as well as tables embedded from external files (`.xlsx`, `.csv`, `.tsv`, `.md`, `.dta`, and `.rds`). Use pipe tables for simple data:

```markdown
| Feature | Support |
|---------|---------|
| Tables  | Yes     |
| Code    | Yes     |
```

Pandoc grid tables support multi-line cells:

```markdown
+----------+----------+
| Feature  | Notes    |
+==========+==========+
| Tables   | Supports |
|          | multiple |
|          | lines    |
+----------+----------+
```

Grid tables do not support merged cells (`colspan` or `rowspan`). For inline tables, use HTML when cells must span columns or rows; check the [conversion limits](../converter.md#known-limitations) for nested tables. Merged cells in embedded `.xlsx` files are also preserved. See the [Tables specification](../specification.md#tables) for examples of all three inline formats.

When your data lives in an external file, embed it instead of copying it into your document:

```markdown
<!-- table-font-size: 9 -->
<!-- embed: data/metrics.csv -->
```

This embeds the external data as a table, with all the same formatting and export support as an inline table. Supported formats are `.csv`, `.tsv`, `.xlsx`, `.dta`, `.rds`, and `.md`. Stata embeds use variable names as headers by default and preserve value labels and display formats.

You can customize an embedded table by placing directives immediately before it:

```markdown
<!-- table-font-size: 9 -->
<!-- table-col-widths: 2 1 1 -->
<!-- table-digits: 2 -->
<!-- table-decimal-mark: comma -->
<!-- table-digit-grouping: thin-space -->
<!-- embed: data/results.dta -->
```

`table-digits` controls the number of digits after the decimal mark; `table-decimal-mark` accepts `source`, `point`, `comma`, or `midpoint`; and `table-digit-grouping` accepts `source`, `none`, `comma`, `period`, `space`, or `thin-space`. Put the same settings in YAML frontmatter to use them as document-wide defaults. See [Embedded Tables](../embedded-tables.md) for file-specific options and the [table settings](../specification.md#table-formatting) for the complete formatting reference.

## Tips

- **Word Count**: Keep an eye on the status bar for document length.
- **Split View**: Open two different sections of the same document side by side, or view a reference file alongside your draft.

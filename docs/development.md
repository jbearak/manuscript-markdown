# Development Guide

This guide covers building, testing, and contributing to Manuscript Markdown.

## Quick Start

### Prerequisites

- [Bun](https://bun.sh) 1.5 or later - Package manager, test runner, and standalone CLI runtime
- [Node.js 24 LTS](https://nodejs.org/en/about/previous-releases) - Used by CI and release builds to run esbuild and package the extension

### Setup and Build

```bash
# Install dependencies
bun install

# Compile TypeScript
bun run compile

# Watch mode during development
bun run watch

# Run tests
bun test

# Package extension for distribution
bunx vsce package
```

## Development Notes

- **Language**: TypeScript (ES2022 target)
- **Package manager**: Bun (auto-loads `.env` files, no separate dotenv setup needed)
- **Testing**: Bun test runner with fast-check for property-based testing. CI splits the tests over ten runners with `scripts/test-shard.ts`, so a new test file needs no setup; `bun scripts/test-shard.ts 3/10` runs a share here
- **Extension build**: esbuild targets Node.js 22, the runtime in [VS Code 1.103.2](https://code.visualstudio.com/updates/v1_103#_electron-37-update). VSCE packages the extension.

## Word Dirty-Flag Investigation

The Word dirty-flag workflow is opt-in and macOS-only.

```bash
# Discover the current simplest fixture that Word marks dirty
bun run word:dirty

# Verify the committed dirty-frontier baseline
bun run word:dirty --verify

# Run one built-in fixture only
bun run word:dirty --fixture single-paragraph

# Diagnose an arbitrary Markdown file and save XML diffs
bun run word:dirty test/fixtures/draft.md --bisect

# Run the Bun verification test when Word is available locally
bun run test:word-dirty
```

Artifacts are written to `scripts/word-roundtrip-output/dirty-flag/`. The harness stops at the first dirty fixture and defers more complex fixtures until simpler ones are clean.

## Round Trips

A paper that goes to Word and comes back with nothing changed there must be the same file, to the last byte. `scripts/round-trip.ts` takes papers there and back in memory, with their sections and `.bib` files, and shows the first line of each that differs. It writes nothing, so run it on real papers after a change to export or import:

```bash
bun scripts/round-trip.ts ~/papers paper.md
# Papers made at random, the same ones for the same seed
bun scripts/round-trip.ts --random 5000 --seed 3
# Every two kinds of block, one after the other, in the text, lists, quotes and notes
bun scripts/round-trip.ts --pairs
# The short papers that once came back otherwise
bun scripts/round-trip.ts --cases
```

Another program can open and save the Word files on the way, which shows what it changes. `--to` writes them to a folder and `--from` reads them back. `scripts/libreoffice-save.py` does LibreOffice's part, with no edits, and needs `soffice` and its Python bindings (`python3-uno` in Debian):

```bash
bun scripts/round-trip.ts --to /tmp/word ~/papers
python3 scripts/libreoffice-save.py /tmp/word
bun scripts/round-trip.ts --from /tmp/word ~/papers
```

On a Mac with Word, `scripts/word-save.ts` does the same in Word. It saves each file under another name, or as itself with `--in-place`, as Word writes links to files otherwise in the first. macOS asks once whether your terminal may control Word:

```bash
bun scripts/round-trip.ts --to /tmp/word ~/papers
bun scripts/word-save.ts /tmp/word --in-place
bun scripts/round-trip.ts --from /tmp/word ~/papers
# One edit in each of 90 random papers, with changes tracked and not, and what comes back
bun scripts/word-edits.ts /tmp/edits --papers 90 --seed 1
# The same files again after a change to import, without Word
bun scripts/word-edits.ts /tmp/edits --again
```

Word for the web writes files otherwise than Word on a computer does, and no script runs it. Upload the files to OneDrive, type a letter in each there and delete it, and download them for `--from`. It can take a minute after it says it saved for the download to have the change.

Run either script twice for what a second save changes, as each program reads its own files otherwise than export's. They rename a file the program can't open or save to end in `.failed`, and `--from` then says that the paper's Word file is missing.

`src/libreoffice.ts` undoes what LibreOffice changes before import reads the file, and `src/word.ts` what Word does. `src/libreoffice.test.ts` and `src/word.test.ts` import a paper each saved.

`src/round-trip.test.ts` does the same with the short papers in `test/fixtures/round-trip-cases.txt`, one a line, with random papers, and with every two kinds of block (`test/block-pairs.ts`). When one comes back otherwise, add the least of it that does as a line there. `src/docs-roundtrip.test.ts` does the repository's own Markdown.

## PDF Page Counts

PDF export (`src/pdf/`) lays out the `.docx` export builds, aiming at Word's page count. LibreOffice, which lays a `.docx` out much as Word does, is the yardstick: `scripts/pdf-page-parity.ts` exports each Markdown file to `.docx`, converts it with LibreOffice and with PDF export, and prints both page counts and how many pages start on the same line.

```bash
# Needs LibreOffice and poppler (pdfinfo, pdftotext)
bun scripts/pdf-page-parity.ts sample.md docs test/fixtures
MANUSCRIPT_MARKDOWN_SOFFICE=/path/to/soffice bun scripts/pdf-page-parity.ts docs
# Each file exported with a template, such as one whose section has two columns
bun scripts/pdf-page-parity.ts --template template.docx sample.md
```

It exits 1 when a document's count is off by more than 1 page or 5%, whichever is larger. With `MANUSCRIPT_MARKDOWN_SOFFICE` set, `bun test src/pdf-export.test.ts` checks a few documents the same way. LibreOffice gets the faces PDF export uses (its profile for the run sets Consolas in Liberation Mono), so the two differ in layout and not in fonts. On macOS, open a newly downloaded LibreOffice once from the Finder first; until then a headless run waits on Gatekeeper.

PDF export sets a few things differently from LibreOffice, so these pages can differ:

- On a document's first page, LibreOffice lowers every column by the first paragraph's space before. PDF export starts each column at the top margin.
- Where a section of columns starts partway down a page and runs over more pages, LibreOffice can end a later page's columns early. PDF export fills them.
- Before a continuous section break, LibreOffice sometimes starts the next section on a new page instead of balancing the columns above the break. PDF export balances them, except columns of unequal widths, columns a column break ends, columns with footnotes at their own foot, and columns holding a table with header rows, which stay as they flowed.
- LibreOffice sets footnotes in one column across the page even where the template sets them in two or more of their own (`w15:footnoteColumns`). PDF export sets them in those columns, as Word does, or in one across the page where they'd be narrower than half an inch.
- After a page break the document has (not one where text runs on to the next page), LibreOffice drops a paragraph's space before. PDF export keeps it. Both drop it at the top of a page or column the text ran on to.

## Project Structure

- `src/` - TypeScript source code
  - `extension.ts` - Extension entry point
  - `changes.ts` - Navigation logic for patterns
  - `formatting.ts` - Text transformation and formatting
  - `author.ts` - Author name and timestamp handling
  - `preview/` - Markdown preview rendering
  - `html-export.ts`, `html/` - HTML export: the preview's output as a page of its own
  - `pdf/` - PDF export's layout of the `.docx` export builds (`pdf-fonts/` holds its fonts)
- `syntaxes/` - TextMate grammars (syntax highlighting): `manuscript-markdown.json`, and `manuscript-markdown-comment-closer.json` for a comment's `<<}` on a later line than its opener, which Markdown's paragraph rule, starting again at each line, leaves out of the comment's span
- `media/` - CSS styles for preview
- `package.json` - Extension metadata, UI configuration, scripts
- `test/` - Test files
  - Property-based tests using fast-check
  - Unit tests for core functionality

## For Detailed Development Guidance

See [AGENTS.md](../AGENTS.md) for:
- Invariants to maintain
- Common pitfalls and learnings
- Code pointers for different subsystems

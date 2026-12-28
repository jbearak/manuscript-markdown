# AGENTS.md - LLM Guidance for Manuscript Markdown

Treat this as a living document. Per-module invariants belong as comments in the relevant source file. Only truly cross-cutting items (spanning multiple files or general principles) belong here.

## What to read

User-facing: `README.md`, `docs/`
Extension: `src/extension.ts` (entry point), `src/changes.ts` (navigation), `src/formatting.ts` (text transformations), `src/preview/manuscript-markdown-plugin.ts` (preview), `syntaxes/manuscript-markdown.json` (syntax highlighting)
Conversion: `src/converter.ts` (docx → md), `src/md-to-docx.ts` (md → docx)
Markdown parser: `src/markdown/index.ts`
LSP: `src/lsp/server.ts` (language server — diagnostics, completions)

## Cross-cutting learnings

- Template literal corruption: never use `$$` in code touched by tool text-replacement operations — `$` is special in replacement strings and `$$` gets corrupted. Use string concatenation instead.
- Regex parity invariant: keep navigation (`src/changes.ts`) plain-highlight lookaround logic in lockstep with `syntaxes/manuscript-markdown.json` and mirrored regex test copies.
- One Markdown parser: `src/markdown/` reads Markdown for all but VS Code's preview, whose markdown-it is VS Code's own, of a version that differs by its release. The paper's syntax is added to either by the same rules, so a rule uses only the fields and methods markdown-it has too (see `src/markdown/index.ts`), and `src/markdown/host.ts` puts our rules in markdown-it's place where the two would read otherwise. markdown-it is for tests only: `src/markdown/markdown.test.ts` fuzzes ours against it. A comment on how markdown-it reads something holds for ours too. Its fixes no longer come with an upgrade, so check its changelog for security fixes.
- One reader for inline syntax: where CriticMarkup, comment ranges, format highlights, citations and cross-references start and end is decided only in `src/inline-syntax.ts`, which the preview plugin and `md-to-docx.ts` both call; each side only builds its own tokens. Don't add a recognizer to either side. `src/syntax-parity.test.ts` fuzzes both parsers against each other. Notes are read by export's own readers too: a reference by `footnoteRefRule`, definitions by `extractFootnoteDefinitions` (both in `md-to-docx-parse.ts`; see `src/preview/preview-footnotes.ts`).
- One reader of link definitions: whether `[label]: text` defines a link or is a paragraph that starts with a citation is decided only in `src/link-definitions.ts`, which the parser's rule for definitions asks.
- One citation engine: what a citation and the bibliography show (CSL style lookup, citeproc rendering, missing keys, bibliography entries) is decided only in `src/citation-engine.ts`. Export wraps its HTML in OOXML (`md-to-docx-citations.ts`), the preview in HTML (`src/preview/preview-citations.ts`), and the preview registers the keys export's own pre-scan finds (`citationKeysAsExported` in `md-to-docx.ts`). `src/preview/preview-citations.test.ts` checks the two against each other.
- One word count: what counts as a word, and which text an accepted change leaves, is decided only in `src/word-tally.ts`, and which tables, figures, captions and HTML comments it leaves out in `src/uncounted-text.ts`, for the status bar (`src/wordcount.ts`) and the CLI's `--word-count` (`src/section-word-counts.ts`), whose total is the status bar's, and whose lines its hover shows.
- One reader of workbooks: `.xlsx` embeds and values files are both read by `src/xlsx-workbook.ts`, over `src/xlsx-package.ts` and `src/xlsx-xml.ts`, which hold no policy of either. That's in `src/xlsx-parser.ts`: skipping a values file's blank cells, the most cells read, the arrays they're kept in, and an embed's ranges and merged cells. SheetJS (`@e965/xlsx`) is for tests only, to write workbooks and to check ours against; `src/xlsx-workbook.test.ts` lists where they differ.
- One reader of Excel number formats: what a number shows in one is decided only in `src/excel-number-format.ts`, for values files, embeds and `table-number-format.ts`. `test/fixtures/excel-formats.ts` lists where SheetJS's differs, and why, and `scripts/excel-format-parity.ts` asks LibreOffice.
- Word dirty-flag invariants: see the 12 numbered invariants in the `md-to-docx.ts` file header.
- Lazy bundles: code most sessions never run loads the first time it's needed, each from its own file in `out/`: the Mermaid renderer (`out/mermaid.js`), PDF export with pdf-lib (`out/pdf.js`), the `.xlsx` reader (`out/xlsx.js`), the `.dta` reader with `@jbearak/dta-parser` (`out/dta.js`), the YAML values reader with the `yaml` package (`out/yaml.js`), the `.rds` reader with `@jbearak/r-data-parser` (`out/rds-read.js`), what runs R to read the `.rds` files that need it (`out/rds.js`), citeproc (`out/citeproc.js`) and fontkit (`out/fontkit.js`). `lazy` in `esbuild.mjs` lists them, and a bundle that imports one requires its file instead of holding a copy. So reach each with a `require` at the point of use (`mermaidRenderer()` in `src/mermaid/load.ts`, `csl()` in `citation-engine.ts`, `xlsxParser()`/`dtaParser()` in `embed-preprocess.ts`, `yamlValues()` in `values.ts`, `readHere()` in `rds-values.ts`, `rdsReader` in `extension.ts`, the PDF branch of export in `extension.ts`), never a static value import from code that loads with the extension or the language server, which would load it at startup. Run from source (tests, the CLI), the same `require` reads the module itself. Code that loads at startup imports only the light Mermaid modules (`info.ts`, `cell-options.ts`, `source.ts`, `xml.ts`, `src/yaml-scalar.ts`). `src/bundles.test.ts` checks what each bundle holds and that requiring `out/extension.js` loads none of these. It doesn't call `activate()`, so a `require` that activation runs isn't checked.
- `.rds` files are read by `src/rds-read.ts`, without R, and by R only for a model and what else only R can show (`NeedsR`). Both write the same JSON: `scripts/rds-parity.ts` checks the one against the other, on any folder of files, so run it after a change to either. Ask for one only through `rdsJsonOf` (`src/rds-values.ts`), which chooses.
- R runs in one place: only `src/rds-convert.ts` starts Rscript, and only through `createRdsReader` (`src/rds-values.ts`), which asks whether the user allowed it in a trusted workspace. It runs no `.Rprofile`, and opens no file with an R that lacks the fix for CVE-2024-27322 (`src/rds-script.ts` tests R itself, not its number). The language server never runs it: it asks the extension by notification. Values and embedded tables are read synchronously, so a reader gets R's finished JSON or a message, never a wait. The two are separate runs with JSON of their own (`RdsPart`); what a table shows is decided in `src/rds-tables.ts`.
- One rule for which files a paper shows: whether an image, a table, a section or a values file that its text names is in its project is decided only in `src/project-files.ts`, as a Word file from someone else can name any. Each host passes it in `EmbedResolver.project`, and whatever opens such a file asks it first, for the paper that shows it, not the section or other paper that names it (`inPapers`). Bibliographies and CSL styles are exempt.
- One PDF: PDF export (`src/pdf/`) lays out the `.docx` that `md-to-docx.ts` builds, never the Markdown, so what a PDF shows is what Word export writes. Its page counts are held to LibreOffice's (`scripts/pdf-page-parity.ts`).
- One page: HTML export (`src/html-export.ts`) renders with the preview's parser, and decides nothing of what the paper shows but its equations, which are the Office Math Word gets, as MathML (`src/html/mathml.ts`), and the fonts, sizes and code colors the paper sets (`src/html/font-settings.ts`), which the preview leaves to VS Code's theme. It takes comments and the author's paths out, so a new renderer in the preview must put neither where it can't. Both exports read images through `src/paper-images.ts`.

Per-module invariants live as comments in the corresponding source files.

## Build system

- Bun is the sole package manager — there is no `package-lock.json`.
- Extension is bundled with esbuild (`esbuild.mjs`), not tsc. `src/extension.ts` → `out/extension.js` and `src/lsp/server.ts` → `out/server.js`, plus the lazy bundles above (`mermaid`, `pdf`, `xlsx`, `dta`, `yaml`, `rds`, `citeproc`, `fontkit`), each built on its own without code splitting. All runtime dependencies are inlined; `vsce package` runs with `--no-dependencies`, and `.vscodeignore` keeps every `out/*.js` in the package.
- The CLI's binaries are compiled to machine code by `bun build --compile --aot` (`scripts/build-binary.ts`), which can't build for another platform, so the release and CI workflows build and try each on its own runner. Some things work otherwise there than under Bun: built-in objects are read-only, `.env` and `bunfig.toml` aren't read, and files are read from the binary only where they're embedded (`generate_native_entry`). `bun test --aot` runs the tests so compiled.
- tsc is still used for type-checking (`bun run typecheck`) via `tsconfig.json`, but does not emit.
- Static assets (CSL styles/locales) are copied to `out/` by the `copy-csl` script.

## Quick commands

- `bun install` — install dependencies
- `bun run compile` — build the extension
- `bun test` — run all tests
- `bun run watch` — watch mode
- `bun run package` — package the extension

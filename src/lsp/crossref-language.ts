// Cross-references to figures and tables, as `@fig-map` or `[@tbl-rates]`,
// as the LSP reads them: the labels the document gives its figures and
// tables, as `{#fig-map}`, where export captions one, the references to
// them, completion of a label after `@fig-` or `@tbl-`, and the diagnostics
// of a label no figure or table has, a label more than one has, and a
// citation's brackets with a cross-reference in them, which Word gets as
// text. Both labels and references are read from one parse of the text by
// the preview's parser, which reads cross-references by crossRefAt in
// citation-syntax.ts, as export does, with export's notes, quotes and
// equations: so none in code, HTML, an equation, a link's text or an
// image's alt text, and a citation's brackets over lines are read as export
// reads them.

import type { TextDocument } from 'vscode-languageserver-textdocument';
import { documentCodeRegions, noteLinks, readDocumentParts } from './notes-as-text';
import { Markdown, type StateInline, type Token } from '../markdown';
import { trimSpacesEnd } from '../markdown/text';
import { deLazifyBlockquotesWithLines } from '../block-preprocess';
import { computeLineStarts, computeMarkdownRegions, isInsideCodeRegion, mergeRegions, type CodeRegion } from '../code-regions';
import { withoutIncludes } from '../embed-preprocess';
import { maskFrontmatter } from '../frontmatter';
import { CROSS_REF_AFTER_RE, crossRefLabel } from '../citation-syntax';
import type { ValueShortcode } from '../inline-syntax';
import { DOCX_DOLLAR_MATH_OPTIONS, findDollarMathAt, isEscapedAt } from '../math-delimiters';
import { LruCache } from '../lru-cache';
import { normalizeNewlines } from '../newlines';
import { manuscriptMarkdownPlugin, type ManuscriptMarkdownIt } from '../preview/manuscript-markdown-plugin';

/** A figure's or a table's label, as `fig-map` in `{#fig-map}`, from
 *  `start` to `end`, the label's own characters */
export interface CrossRefLabelDefinition {
	label: string;
	start: number;
	end: number;
}

/** A cross-reference, from `start` to `end`, its @ and key, inside its
 *  brackets for a bracketed one, or for a citation's brackets with one in
 *  them, which are text (`literal`), the brackets */
export interface CrossRefUsage {
	key: string;
	label: string;
	start: number;
	end: number;
	form: 'bare' | 'bracket' | 'literal';
}

/** `text` with its code and frontmatter as spaces, its offsets kept */
function scannable(text: string): string {
	const masked = maskFrontmatter(text);
	const regions = documentCodeRegions(masked);
	if (regions.length === 0) return masked;
	let out = '';
	let at = 0;
	for (const region of regions) {
		if (region.start < at) continue;
		out += masked.slice(at, region.start) + masked.slice(region.start, region.end).replace(/[^\r\n]/g, ' ');
		at = region.end;
	}
	return out + masked.slice(at);
}

// A label in an attribute block, as `{#fig-map}` or `{#fig-map width=50%}`,
// which export reads after an image or at a table's caption's end
const LABEL_RE = /\{#((?:fig|tbl)-[A-Za-z0-9_-]+)(?=[\s}])/g;
// The key after a bare @, as Pandoc reads one (see crossRefAt)
const BARE_KEY_RE = /[\p{L}\p{N}_](?:[\p{L}\p{N}_]|[:.#$%&\-+?<>~/](?=[\p{L}\p{N}_]))*/uy;

/** An equation, as export reads one (see mathRule in md-to-docx.ts), which
 *  holds no cross-reference, where the preview leaves equations to VS
 *  Code's math, which its parser here doesn't have */
function equationRule(state: StateInline, silent: boolean): boolean {
	const start = state.pos;
	if (start >= state.posMax || state.src.charAt(start) !== '$') return false;
	const match = findDollarMathAt(state.src, start, DOCX_DOLLAR_MATH_OPTIONS);
	if (!match || match.kind !== 'math') return false;
	if (!silent) state.push('math_inline', 'math', 0).content = state.src.slice(match.contentStart, match.contentEnd);
	state.pos = match.end;
	return true;
}

/** The preview's parser, which captions the figures and tables export
 *  does, and no others (see captionsRule there), and reads the
 *  cross-references export does (see crossRefRule there), with export's
 *  equations */
let parser: Markdown | undefined;

/** The document's parse, as export reads its blocks */
interface DocumentParse {
	source: string;
	offset: (at: number) => number;
	tokens: Token[];
	/** For each line the parser read, the document's line it comes from */
	lines: number[];
	/** Where each of the document's lines starts */
	lineStarts: number[];
}

// A scan of labels, references and notes shares the same token trees.
// Keep two recent texts for switches between chapters. A large manuscript
// takes the whole cache, so subsequent lookups in it still share a parse.
const PARSE_CACHE_CHARS = 2 * 1024 * 1024;
const recentParses = new LruCache<string, { length: number; parts: DocumentParse[] }>(2,
	entry => Math.min(entry.length, PARSE_CACHE_CHARS), PARSE_CACHE_CHARS);

/** `text` parsed by the preview's parser, with its frontmatter masked, its
 *  notes read separately (see readDocumentParts), and its quotes
 *  ended before a line with no >, as export ends them (see
 *  deLazifyBlockquotesWithLines in block-preprocess.ts), where markdown-it
 *  would go on with them, and the includes it has out of the text (see
 *  withoutIncludes) */
function parseOf(text: string): DocumentParse[] {
	const cached = recentParses.get(text);
	if (cached) return cached.parts;
	if (!parser) {
		const md: ManuscriptMarkdownIt = new Markdown({ html: true });
		// Where cross-references are, not what citations show
		md.manuscriptCitations = false;
		parser = md.use(manuscriptMarkdownPlugin);
		parser.inline.ruler.before('emphasis', 'export_equation', equationRule);
		// As in the preview's footnoteDefinitionRule, the note's blocks
		// are one level down (an image there can't be a figure), and
		// references look up local definitions before the body's.
		parser.core.ruler.before('inline', 'note_context', state => {
			if (state.env.manuscriptPart !== 'note') return;
			for (const token of state.tokens) token.level++;
			state.env.references = noteLinks(state.env.references, state.env.documentLinks);
		});
	}
	const parse: DocumentParse[] = [];
	let documentLinks: Record<string, unknown> | undefined;
	readDocumentParts(withoutIncludes(maskFrontmatter(text)), (source, offset, inNote) => {
		// Not a note with no cross-reference, reference or value in it
		if (inNote && !source.includes('@') && !source.includes('[^') && !source.includes('{{<')) return;
		const quotes = deLazifyBlockquotesWithLines(normalizeNewlines(source));
		const env = { gridSources: new Map(), manuscriptPart: inNote ? 'note' : 'body', documentLinks, references: undefined };
		const tokens = parser!.parse(quotes.output, env);
		if (!inNote) documentLinks = env.references;
		parse.push({ source, offset, tokens, lines: quotes.lines, lineStarts: computeLineStarts(source) });
	});
	recentParses.set(text, { length: text.length, parts: parse });
	return parse;
}

/** The document's lines a block's map, from its first to past its last,
 *  of the lines the parser read, covers */
function documentLines(parse: DocumentParse, map: [number, number]): [number, number] {
	const last = Math.max(map[0], map[1] - 1);
	return [parse.lines[map[0]] ?? map[0], (parse.lines[last] ?? last) + 1];
}

/** The lines of each paragraph that's a figure or a table's caption, as
 *  the preview and export read them, from its first to past its last, by
 *  its label */
function captionLines(parse: DocumentParse): Map<string, Array<[number, number]>> {
	const lines = new Map<string, Array<[number, number]>>();
	parse.tokens.forEach((token, at) => {
		const label = token.type === 'paragraph_open' ? token.attrGet('id') : null;
		// Its text's lines, as a table's caption above the table has the
		// table's first line in its paragraph's (see captionsRule)
		const map = parse.tokens[at + 1]?.map;
		if (!label || !map || !/^(?:fig|tbl)-/.test(label)) return;
		if (!lines.has(label)) lines.set(label, []);
		lines.get(label)!.push(documentLines(parse, map));
	});
	return lines;
}

/** The labels the document gives its figures and tables, in order, each
 *  time one is given: a figure's, after an image alone in its paragraph,
 *  or a table's caption's, at the end of a paragraph after the table,
 *  where export captions one, not one that labels nothing, as in a
 *  sentence. Of a caption's paragraph, its last, as a figure's alt text
 *  or a caption's text comes before its label. */
export function scanCrossRefLabels(text: string): CrossRefLabelDefinition[] {
	const [body] = parseOf(text);
	const captions = captionLines(body);
	if (captions.size === 0) return [];
	const scan = scannable(body.source);
	const labels: CrossRefLabelDefinition[] = [];
	// The caption each of them is of
	const of: Array<[number, number]> = [];
	// The first caption of a label on each of its lines, by label, found
	// once, as a label given many times had each of its matches scan all
	// its captions
	const byLine = new Map<string, Map<number, [number, number]>>();
	const captionAt = (label: string, at: number): [number, number] | undefined => {
		let lines = byLine.get(label);
		if (!lines) {
			lines = new Map();
			for (const caption of captions.get(label) ?? []) {
				for (let l = caption[0]; l < caption[1]; l++) if (!lines.has(l)) lines.set(l, caption);
			}
			byLine.set(label, lines);
		}
		return lines.get(at);
	};
	// The line each match is on, counted on from the last
	let line = 0;
	const { lineStarts } = body;
	for (const match of scan.matchAll(LABEL_RE)) {
		while (line + 1 < lineStarts.length && lineStarts[line + 1] <= match.index) line++;
		const caption = captionAt(match[1], line);
		if (!caption) continue;
		if (of[of.length - 1] === caption) {
			labels.pop();
			of.pop();
		}
		labels.push({ label: match[1], start: body.offset(match.index + 2), end: body.offset(match.index + 2 + match[1].length) });
		of.push(caption);
	}
	const diagrams = diagramLabels(body);
	return diagrams.length === 0 ? labels : [...labels, ...diagrams].sort((a, b) => a.start - b.start);
}

/** The labels of the Mermaid diagrams that are figures, as the preview's
 *  parser reads them (see mermaidFigureTokens there), each where its
 *  `%%| label:` line has it */
function diagramLabels(parse: DocumentParse): CrossRefLabelDefinition[] {
	const text = parse.source;
	const labels: CrossRefLabelDefinition[] = [];
	for (const token of parse.tokens) {
		const at = token.type === 'paragraph_open' ? token.meta?.mermaidLabelLine : undefined;
		const label = token.attrGet('id');
		if (typeof at !== 'number' || !token.map || !label) continue;
		// The fence's line, then the code's
		const line = parse.lines[token.map[0] + 1 + at];
		const start = line === undefined ? undefined : parse.lineStarts[line];
		if (start === undefined) continue;
		const lead = /^[ \t]*%%\|[ \t]*label[ \t]*:[ \t]*['"]?/.exec(text.slice(start, start + 200));
		if (lead && text.startsWith(label, start + lead[0].length)) labels.push({ label, start: parse.offset(start + lead[0].length), end: parse.offset(start + lead[0].length + label.length) });
	}
	return labels;
}

/** Where each line of an inline token's text starts, and how far on in
 *  the document each is, as found (see SourceFinder), of the lines the
 *  parser read, `map`, the token's, or a table cell's row's */
interface InlineLines {
	map: [number, number];
	starts: number[];
	shifts: Array<number | null | undefined>;
	cellOffsets?: number[];
	grid?: { line: number; columns: number[] };
}

/** A cross-reference the parser read, with its source as written and where
 *  it starts in its inline token's text (see crossRefRule in the preview) */
interface ParsedCrossRef {
	key: string;
	form: CrossRefUsage['form'];
	source: string;
	offset: number | undefined;
}

/** The cross-references among `tokens`, in order, but not in an image's
 *  alt text, which is text (see the preview's manuscript_citation_text) */
function parsedCrossRefs(tokens: Token[] | null, out: ParsedCrossRef[]): ParsedCrossRef[] {
	for (const token of tokens ?? []) {
		if (token.type === 'manuscript_cross_reference' && typeof token.meta?.source === 'string') {
			out.push({ key: token.meta.key, form: token.meta.form, source: token.meta.source, offset: typeof token.meta.offset === 'number' ? token.meta.offset : undefined });
		}
		if (token.type !== 'image') parsedCrossRefs(token.children, out);
	}
	return out;
}

/**
 * Where the parser's cross-references are in the document: each, of an
 * inline token, where its offset in the token's text falls in the
 * document, the token's lines being the ends of the document's lines, as
 * a paragraph's are past their quote's markers or their list item's
 * indent, or else the first place its source is in the token's lines that
 * no other took, outside code, as in a table's cell or a heading with
 * closing #s. One the parser read in text the preview rewrote, which isn't
 * there, is none.
 */
class SourceFinder {
	private readonly taken = new Set<number>();
	// Where each window's search goes on from
	private readonly cursors = new Map<string, number>();
	// Where the last inline token on each line placed ended (see place)
	private readonly placed = new Map<number, number>();
	// The code and HTML a search passes over
	private outside: CodeRegion[] | undefined;

	constructor(private readonly text: string, private readonly parse: DocumentParse) {}

	private lineEnd(line: number): number {
		const next = this.parse.lineStarts[line + 1];
		if (next === undefined) return this.text.length;
		return this.text.charAt(next - 2) === '\r' && this.text.charAt(next - 1) === '\n' ? next - 2 : next - 1;
	}

	/** How far on in the document line `k` of inline token `inline`'s
	 *  text is from where it is in the text, whose lines `lines` says
	 *  start, or null where the line isn't the end of the document's */
	private shift(inline: Token, lines: InlineLines, k: number): number | null {
		const content = inline.content;
		const lineText = content.slice(lines.starts[k], k + 1 < lines.starts.length ? lines.starts[k + 1] - 1 : content.length);
		const line = this.parse.lines[lines.map[0] + k];
		if (line === undefined || this.parse.lineStarts[line] === undefined) return null;
		const start = this.parse.lineStarts[line];
		let documentLine = this.text.slice(start, this.lineEnd(line));
		// The parser trims the text's end
		if (k === lines.starts.length - 1) documentLine = trimSpacesEnd(documentLine);
		if (!documentLine.endsWith(lineText)) return null;
		return start + documentLine.length - lineText.length - lines.starts[k];
	}

	/**
	 * Where inline token `inline`'s text, whose lines are `lines`, is in
	 * the document, where it's on one line, which more than one may share,
	 * as a table row's cells do, or a heading's text with closing #s: the
	 * end of the line for a paragraph, the first match after the previous
	 * cell for a pipe table. An earlier cell may be identical to the end
	 * of the row where there's no trailing pipe. Each such token comes here,
	 * whether it has a cross-reference or not, so each is found after
	 * those before it.
	 */
	place(inline: Token, lines: InlineLines, hasReferences: boolean): void {
		if (lines.starts.length !== 1 || lines.map[1] - lines.map[0] !== 1) return;
		lines.shifts[0] = inline.map ? this.shift(inline, lines, 0) : null;
		const line = this.parse.lines[lines.map[0]];
		const lineStart = line === undefined ? undefined : this.parse.lineStarts[line];
		if (lineStart === undefined) return;
		const from = this.placed.get(line!) ?? lineStart;
		// markdown-it removes one backslash before each pipe in a cell.
		// Search only this row, even if the preview rewrote the cell.
		const escaped = !inline.map && inline.content.includes('|');
		const source = escaped ? inline.content.replace(/\|/g, '\\|') : inline.content;
		let at = lines.shifts[0] ?? -1;
		if (at < from) {
			const index = source ? this.text.slice(from, this.lineEnd(line!)).indexOf(source) : -1;
			lines.shifts[0] = index < 0 ? null : from + index;
			if (index < 0) return;
			at = from + index;
		}
		if (escaped && hasReferences) {
			lines.cellOffsets = [];
			for (let i = 0, pos = at; i < inline.content.length; i++) {
				if (inline.content[i] === '|') pos++;
				lines.cellOffsets.push(pos++);
			}
		}
		this.placed.set(line!, at + source.length);
	}

	/** Where offset `offset` of inline token `inline`'s text is in the
	 *  document, or undefined, each line's shift found once */
	private mapped(inline: Token, lines: InlineLines, offset: number): number | undefined {
		if (lines.cellOffsets) return lines.cellOffsets[offset];
		let low = 0;
		let high = lines.starts.length - 1;
		while (low < high) {
			const mid = (low + high + 1) >> 1;
			if (lines.starts[mid] <= offset) low = mid;
			else high = mid - 1;
		}
		if (lines.grid) {
			const line = this.parse.lines[lines.grid.line + low];
			const column = lines.grid.columns[low];
			if (line === undefined || column === undefined) return undefined;
			return this.parse.lineStarts[line] + column + offset - lines.starts[low];
		}
		if (lines.shifts[low] === undefined) lines.shifts[low] = this.shift(inline, lines, low);
		const shift = lines.shifts[low];
		return shift === null || shift === undefined ? undefined : shift + offset;
	}

	/** Where `ref`'s source ends in the document, from `start`, its lines
	 *  past the prefixes of the lines after its first, or -1 */
	private endFrom(ref: ParsedCrossRef, start: number): number {
		const lines = ref.source.split('\n');
		if (!this.text.startsWith(lines[0], start)) return -1;
		let at = start + lines[0].length;
		for (let k = 1; k < lines.length; k++) {
			// CommonMark §2.1: CR, LF and CRLF each end one line.
			if (this.text.charAt(at) === '\r') at += this.text.charAt(at + 1) === '\n' ? 2 : 1;
			else if (this.text.charAt(at) === '\n') at++;
			else return -1;
			while (/[ \t>]/.test(this.text.charAt(at))) at++;
			const line = lines[k].replace(/^[ \t]+/, '');
			if (!this.text.startsWith(line, at)) return -1;
			at += line.length;
		}
		return at;
	}

	/** Whether `ref` reads at `start` as the parser read it */
	private readsAt(ref: ParsedCrossRef, start: number): boolean {
		if (this.taken.has(start)) return false;
		if (ref.form === 'bare') {
			const before = start >= 2 && /[\uDC00-\uDFFF]/.test(this.text.charAt(start - 1)) ? this.text.slice(start - 2, start) : this.text.charAt(start - 1);
			BARE_KEY_RE.lastIndex = start + 1;
			return !CROSS_REF_AFTER_RE.test(before) && BARE_KEY_RE.exec(this.text)?.[0] === ref.key;
		}
		return !isEscapedAt(this.text, start);
	}

	/** Where `ref`, of inline token `inline`, whose text's lines are
	 *  `lines`, is, from its start to its end */
	find(ref: ParsedCrossRef, inline: Token, lines: InlineLines | undefined): [number, number] | undefined {
		// Grid cells are parsed column by column. The next reference can
		// be on an earlier source line. Never search ahead for a copy.
		if (lines?.grid) {
			if (ref.offset === undefined || !inline.content.startsWith(ref.source, ref.offset)) return undefined;
			const start = this.mapped(inline, lines, ref.offset);
			const last = this.mapped(inline, lines, ref.offset + ref.source.length - 1);
			return start !== undefined && last !== undefined ? [start, last + 1] : undefined;
		}
		// A literal citation can itself contain an escaped cell pipe.
		if (lines?.cellOffsets && ref.source.includes('|')) ref = { ...ref, source: ref.source.replace(/\|/g, '\\|') };
		const [first, past] = lines ? documentLines(this.parse, lines.map) : [0, this.parse.lineStarts.length];
		const window = first + ':' + past;
		if (ref.offset !== undefined && lines) {
			const start = this.mapped(inline, lines, ref.offset);
			const end = start === undefined ? -1 : this.endFrom(ref, start);
			if (start !== undefined && end !== -1 && this.readsAt(ref, start)) {
				this.taken.add(start);
				this.cursors.set(window, Math.max(this.cursors.get(window) ?? 0, end));
				return [start, end];
			}
		}
		// Else in the token's lines, from where the last one there ended,
		// outside code and HTML
		const to = this.parse.lineStarts[past] ?? this.text.length;
		const needle = ref.source.split('\n')[0];
		for (let at = this.text.indexOf(needle, this.cursors.get(window) ?? this.parse.lineStarts[first] ?? 0); at !== -1 && at < to; at = this.text.indexOf(needle, at + 1)) {
			const end = this.endFrom(ref, at);
			if (end === -1 || !this.readsAt(ref, at)) continue;
			if (!this.outside) {
				const regions = computeMarkdownRegions(this.text, { html: 'all', inlineHtml: true });
				this.outside = mergeRegions([...regions.codeRegions, ...regions.htmlRegions, ...regions.inlineHtmlRegions]);
			}
			if (isInsideCodeRegion(at, this.outside)) continue;
			this.taken.add(at);
			this.cursors.set(window, end);
			return [at, end];
		}
		return undefined;
	}
}

/** Where the references `pick` takes from each inline token's children,
 *  as the preview's parser reads the document (see parseOf), are in it,
 *  each with where it starts and ends, in the order the parser read them */
function locateParsed(text: string, pick: (children: Token[] | null) => ParsedCrossRef[]): Array<{ ref: ParsedCrossRef; start: number; end: number }> {
	return parseOf(text).flatMap(part => locatePart(part, pick));
}

function locatePart(parse: DocumentParse, pick: (children: Token[] | null) => ParsedCrossRef[]) {
	const finder = new SourceFinder(parse.source, parse);
	const located: Array<{ ref: ParsedCrossRef; start: number; end: number }> = [];
	// The line of the last block on one, as a pipe table's row, whose
	// cells' inline tokens have none of their own. Not a grid table's, whose
	// rows have none, nor the table's lines, which a grid table's aren't.
	let blockMap: [number, number] | null = null;
	for (const token of parse.tokens) {
		if (token.type !== 'inline' && !(token.type === 'html_block' && token.children)) {
			if (token.map) blockMap = token.map[1] - token.map[0] === 1 ? token.map : null;
			continue;
		}
		const grid: InlineLines['grid'] = token.meta?.gridSource;
		const map: [number, number] | null = grid ? [grid.line, grid.line + grid.columns.length] : token.map ?? blockMap;
		// Where each line of its text starts
		const lines: InlineLines | undefined = map ? { map, starts: [0], shifts: [], grid } : undefined;
		if (lines) for (let at = token.content.indexOf('\n'); at !== -1; at = token.content.indexOf('\n', at + 1)) lines.starts.push(at + 1);
		const refs = pick(token.children);
		if (lines && !grid) finder.place(token, lines, refs.length > 0);
		for (const ref of refs) {
			// Else, of a token with no lines of its own, anywhere
			const found = finder.find(ref, token, lines) ?? (!token.map && lines && !grid ? finder.find(ref, token, undefined) : undefined);
			if (found) located.push({ ref, start: parse.offset(found[0]), end: parse.offset(found[1]) });
		}
	}
	return located;
}

/** The document's cross-references, in order, as export reads them: a
 *  citation's brackets with one key alone in them, as `[@fig-map]`, a bare
 *  @ and a key after a character CROSS_REF_AFTER_RE doesn't match, and
 *  brackets with one in them among other text, which are text, as the
 *  preview's parser reads them (see parseOf). */
export function scanCrossRefs(text: string): CrossRefUsage[] {
	// None without a key, which saves the parse
	if (!/@[FfTt](?:ig|bl)-/.test(text)) return [];
	return locateParsed(text, children => parsedCrossRefs(children, [])).map(({ ref, start, end }) => {
		const key = ref.form === 'literal' ? '' : ref.key;
		// A bracketed one's @ and key, inside its brackets
		const inside = ref.form === 'bracket' ? 1 : 0;
		return { key, label: crossRefLabel(key), start: start + inside, end: end - inside, form: ref.form };
	}).sort((a, b) => a.start - b.start);
}

/** A value's shortcode, as `{{< var m1.age digits=2 >}}` or
 *  `{{< cell Results.B2 >}}`, from its first { to past its last }, with
 *  which of the two it is, its key and options */
export interface ValueUsage {
	shortcode: ValueShortcode;
	key: string;
	options: Record<string, string>;
	start: number;
	end: number;
	/** Why text nearly a shortcode isn't one, and the shortcode it may
	 *  have meant (see valueNearMissAt), its key empty */
	problem?: string;
	fix?: string;
}

/** The values' shortcodes among `tokens`, in order, but not in an image's
 *  alt text, which is text (see the preview's alt text) */
type ParsedValue = ParsedCrossRef & { options: Record<string, string>; shortcode: ValueShortcode; problem?: string; fix?: string };

function parsedValues(tokens: Token[] | null, out: ParsedValue[]): ParsedValue[] {
	for (const token of tokens ?? []) {
		if (token.type === 'manuscript_value' && typeof token.meta?.key === 'string') {
			out.push({ shortcode: token.meta.shortcode === 'cell' ? 'cell' : 'var', key: token.meta.key, options: token.meta.options ?? {}, form: 'literal', source: token.content, offset: typeof token.meta.offset === 'number' ? token.meta.offset : undefined });
		} else if (token.type === 'manuscript_value' && typeof token.meta?.problem === 'string') {
			out.push({ shortcode: 'var', key: '', options: {}, problem: token.meta.problem, fix: token.meta.fix, form: 'literal', source: token.content, offset: typeof token.meta.offset === 'number' ? token.meta.offset : undefined });
		}
		if (token.type !== 'image') parsedValues(token.children, out);
	}
	return out;
}

/** The document's values' shortcodes, in order, where the preview and
 *  export read them (see valueSpanAt): outside code, comments and
 *  equations, as the preview's parser reads them (see parseOf) */
export function scanValues(text: string): ValueUsage[] {
	// None without a shortcode's start, which saves the parse
	if (!text.includes('{{<')) return [];
	return locateParsed(text, children => parsedValues(children, [])).map(({ ref, start, end }) => ({
		shortcode: (ref as ParsedValue).shortcode,
		key: ref.key,
		options: (ref as ParsedValue).options,
		start,
		end,
		...((ref as ParsedValue).problem ? { problem: (ref as ParsedValue).problem, fix: (ref as ParsedValue).fix } : {}),
	})).sort((a, b) => a.start - b.start);
}

/** The notes' references among `tokens`, in order, as `[^1]`, but not in
 *  an image's alt text, which is text (see the preview's
 *  manuscript_citation_text) */
function parsedNoteRefs(tokens: Token[] | null, out: ParsedCrossRef[]): ParsedCrossRef[] {
	for (const token of tokens ?? []) {
		if (token.type === 'footnote_ref') {
			const label = (token as Token & { footnoteLabel?: string }).footnoteLabel ?? token.content.slice(2, -1);
			// Its source as written, and where it starts in its inline
			// token's text (see footnotesPlugin), found as a bracketed
			// cross-reference is, where it isn't escaped
			out.push({ key: label, form: 'literal', source: '[^' + label + ']', offset: typeof token.meta?.offset === 'number' ? token.meta.offset : undefined });
		}
		if (token.type !== 'image') parsedNoteRefs(token.children, out);
	}
	return out;
}

/** A note's reference, as `[^1]`, from its [ to past its ], and its label */
export interface NoteReference {
	label: string;
	start: number;
	end: number;
}

/** The document's notes' references, in order, as export reads them (see
 *  footnoteRefRule in md-to-docx-parse.ts), in its text and its notes', as
 *  the preview's parser reads them (see parseOf), including HTML cell text, outside
 *  code and equations, and excluding a note's definition's label */
export function scanNoteReferences(text: string): NoteReference[] {
	if (!text.includes('[^')) return [];
	return locateParsed(text, children => parsedNoteRefs(children, []))
		.map(({ ref, start, end }) => ({ label: ref.key, start, end }))
		.sort((a, b) => a.start - b.start);
}

/** A diagnostic of the cross-references, from `start` to `end` */
export interface CrossRefProblem {
	start: number;
	end: number;
	message: string;
}

/** What the checks of an open document read of it, once for each version, as
 *  an edit to one section of a paper checks each open section again, and
 *  there can be more of those than recentParses keeps */
interface DocumentScan {
	labels: readonly CrossRefLabelDefinition[];
	usages: readonly CrossRefUsage[];
	values: readonly ValueUsage[];
}
const openScans = new WeakMap<TextDocument, { version: number; scan: DocumentScan }>();

function scanOf(doc: TextDocument): DocumentScan {
	const cached = openScans.get(doc);
	if (cached?.version === doc.version) return cached.scan;
	const text = doc.getText();
	// Together, as they share a parse
	const scan = { labels: scanCrossRefLabels(text), usages: scanCrossRefs(text), values: scanValues(text) };
	openScans.set(doc, { version: doc.version, scan });
	return scan;
}

/** As scanValues, once for each version of an open document */
export const documentValues = (doc: TextDocument): readonly ValueUsage[] => scanOf(doc).values;

/** The cross-references' problems: a reference to a label no figure or
 *  table has, a label more than one has after the first, and a citation's
 *  brackets with a cross-reference among other text */
export function findCrossRefProblems(source: string | TextDocument, paperLabels?: ReadonlySet<string>): CrossRefProblem[] {
	const { labels: defined, usages } = typeof source === 'string' ? { labels: scanCrossRefLabels(source), usages: scanCrossRefs(source) } : scanOf(source);
	const problems: CrossRefProblem[] = [];
	const labels = new Set<string>();
	for (const { label, start, end } of defined) {
		if (labels.has(label)) problems.push({ start, end, message: 'Another figure or table is labeled {#' + label + '} before this one; its cross-references go to the first.' });
		labels.add(label);
	}
	for (const usage of usages) {
		if (usage.form === 'literal') {
			problems.push({ start: usage.start, end: usage.end, message: 'A cross-reference in a citation\'s brackets with other text, as [-@fig-x], [see @fig-x] or [@fig-a; @fig-b], is text in Word: write @fig-x or [@fig-x] alone.' });
		} else if (!labels.has(usage.label) && !paperLabels?.has(usage.label)) {
			problems.push({ start: usage.start, end: usage.end, message: 'No figure or table is labeled {#' + usage.label + '}, so Word gets @' + usage.key + ' as text.' });
		}
	}
	return problems.sort((a, b) => a.start - b.start);
}

/** Where a label completes at `offset`, after an @ in a context export
 *  reads a cross-reference in, with what's typed of it so far, `prefix`,
 *  which `fig-` or `tbl-` can start, its first letter a capital or not */
export interface CrossRefCompletionContext {
	/** Where the label starts, which a completion replaces from */
	replaceStart: number;
	prefix: string;
}

export function getCrossRefCompletionContext(text: string, offset: number): CrossRefCompletionContext | undefined {
	if (offset < 0 || offset > text.length) return undefined;
	let replaceStart = offset;
	while (replaceStart > 0 && /[A-Za-z0-9_-]/.test(text.charAt(replaceStart - 1)) && offset - replaceStart < 200) replaceStart--;
	const prefix = text.slice(replaceStart, offset);
	const lower = crossRefLabel(prefix);
	const begun = lower.length >= 4 ? /^(?:fig|tbl)-/.test(lower) : 'fig-'.startsWith(lower) || 'tbl-'.startsWith(lower);
	if (!begun || text.charAt(replaceStart - 1) !== '@') return undefined;
	const before = text.charAt(replaceStart - 2);
	if (before !== '[' && CROSS_REF_AFTER_RE.test(before)) return undefined;
	if (isInsideCodeRegion(replaceStart - 1, documentCodeRegions(text))) return undefined;
	return { replaceStart, prefix };
}

/** The labels a completion at `context` offers, each once, in order, as
 *  written there: `Fig-` or `Tbl-` after a capital */
export function crossRefCompletions(text: string, context: CrossRefCompletionContext, paperLabels?: ReadonlySet<string>): string[] {
	const seen = new Set<string>();
	const lowerPrefix = crossRefLabel(context.prefix);
	const capital = context.prefix !== lowerPrefix;
	const labels: string[] = [];
	const offer = (label: string) => {
		if (seen.has(label) || !label.startsWith(lowerPrefix)) return;
		seen.add(label);
		labels.push(capital ? label.charAt(0).toUpperCase() + label.slice(1) : label);
	};
	for (const { label } of scanCrossRefLabels(text)) offer(label);
	paperLabels?.forEach(offer);
	return labels;
}

// Keep the positions for a few open documents, without retaining their
// entire token trees. Only look up captions when a reference is selected.
const recentReferences = new LruCache<string, {
	usages: CrossRefUsage[];
	definitions?: Map<string, CrossRefLabelDefinition>;
}>(4);

/** The label the cross-reference at `offset` refers to, where one is, and
 *  where its first figure or table gives it, or undefined */
export function findCrossRefDefinition(text: string, offset: number): CrossRefLabelDefinition | undefined {
	let refs = recentReferences.get(text);
	if (!refs) {
		refs = { usages: scanCrossRefs(text).filter(usage => usage.form !== 'literal') };
		recentReferences.set(text, refs);
	}
	const { usages } = refs;
	let lo = 0, hi = usages.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (usages[mid].end < offset) lo = mid + 1;
		else hi = mid;
	}
	const usage = usages[lo];
	if (!usage || usage.start > offset) return undefined;
	if (!refs.definitions) {
		refs.definitions = new Map();
		for (const def of scanCrossRefLabels(text)) {
			if (!refs.definitions.has(def.label)) refs.definitions.set(def.label, def);
		}
	}
	return refs.definitions.get(usage.label);
}

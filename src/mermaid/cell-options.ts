// A Mermaid diagram's cell options, as Quarto writes them: `%%|` lines at
// the top of its code, each a YAML key and a value on one line, as
//
//   %%| label: fig-flow
//   %%| fig-cap: "Patient flow"
//
// which Mermaid reads as comments. A `label` of a figure's, `fig-` and
// more, makes the diagram a figure, numbered with the images' figures
// unless `number` gives it a local series (see captions.ts), its
// caption its `fig-cap`, read as an image's alt text is (see captionRuns in
// md-to-docx.ts). `fig-alt` is its picture's alt text, figure or not.
// `fig-width` and `fig-height` give its size, in inches, as in Quarto
// (see diagramSize). Export, the preview and the language server read
// them here, and import writes them back here from Word's caption (see
// withFigureOptions).

import { FIGURE_LABEL_RE } from '../captions';
import { yamlScalar } from '../yaml-scalar';

/** One `%%|` line's option: its key, its value read as YAML, or undefined
 *  where YAML can't read it on its line, and its line's index in the code */
interface CellOption {
  key: string;
  value: string | undefined;
  line: number;
}

const OPTION_RE = /^[ \t]*%%\|[ \t]*([A-Za-z][\w-]*)[ \t]*:(?:[ \t]+(.*?))?[ \t]*$/;

/** The options of the `%%|` lines that start `code`, in order */
function cellOptions(code: string): CellOption[] {
  const options: CellOption[] = [];
  const lines = code.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!/^[ \t]*%%\|/.test(lines[i])) break;
    const m = OPTION_RE.exec(lines[i].replace(/\r$/, ''));
    if (m) options.push({ key: m[1], value: m[2] === undefined ? undefined : yamlScalar(m[2]), line: i });
  }
  return options;
}

/** The last value of option `key`, as YAML would have it of a key given twice */
function optionOf(options: CellOption[], key: string): CellOption | undefined {
  let found: CellOption | undefined;
  for (const option of options) if (option.key === key) found = option;
  return found;
}

/** What a diagram's options make it of a figure: its label, where it's a
 *  figure's, with the index of the label's line in the code; its caption,
 *  as written; and its alt text */
export interface DiagramFigure {
  label?: string;
  labelLine?: number;
  caption?: string;
  number?: string;
  alt?: string;
}

/** The figure `code`'s cell options make of its diagram */
export function diagramFigure(code: string): DiagramFigure {
  if (!/^[ \t]*%%\|/.test(code)) return {};
  const options = cellOptions(code);
  const label = optionOf(options, 'label');
  const caption = optionOf(options, 'fig-cap')?.value;
  const number = optionOf(options, 'number');
  const alt = optionOf(options, 'fig-alt')?.value;
  return {
    ...(label?.value !== undefined && FIGURE_LABEL_RE.test(label.value) ? { label: label.value, labelLine: label.line } : {}),
    ...(caption !== undefined ? { caption } : {}),
    // An unreadable value (such as an unclosed quote) deserves the
    // same warning as an empty number, unlike an absent option.
    ...(number ? { number: number.value ?? '' } : {}),
    ...(alt !== undefined ? { alt } : {}),
  };
}

/** The size `fig-width` and `fig-height` give a diagram, in inches, as
 *  Quarto reads them: each a positive number, or absent */
export interface DiagramSize {
  width?: number;
  height?: number;
}

/** The size `code`'s cell options give its diagram, and the options whose
 *  value isn't a positive number of inches, which give none */
export function diagramSize(code: string): DiagramSize & { invalid: string[] } {
  const size: DiagramSize & { invalid: string[] } = { invalid: [] };
  if (!/^[ \t]*%%\|/.test(code)) return size;
  const options = cellOptions(code);
  for (const key of ['fig-width', 'fig-height'] as const) {
    const option = optionOf(options, key);
    if (!option) continue;
    const value = option.value !== undefined && /^\s*\+?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(option.value) ? Number(option.value) : NaN;
    if (value > 0 && Number.isFinite(value)) size[key === 'fig-width' ? 'width' : 'height'] = value;
    else size.invalid.push(key);
  }
  return size;
}

/** The scale a diagram drawn `width` × `height` px is shown at for `size`,
 *  96 px to the inch: the size it gives, or with both, the largest that
 *  fits in both, as the diagram keeps its shape; or undefined, for none */
export function sizedScale(width: number, height: number, size: DiagramSize): number | undefined {
  const byWidth = size.width !== undefined ? size.width * 96 / width : Infinity;
  const byHeight = size.height !== undefined ? size.height * 96 / height : Infinity;
  const scale = Math.min(byWidth, byHeight);
  return scale === Infinity ? undefined : scale;
}

/** `value` as a YAML scalar in single quotes, which yamlScalar reads back
 *  as it is, with no escape, as a caption's Markdown has backslashes */
function singleQuoted(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'";
}

/**
 * `code` with the label and caption of the figure Word has of its diagram,
 * `figure`, as import reads it: each option's line as it was where its
 * value is the same, its value replaced where it isn't, and its line added
 * after the label's, or at the top, where it has none. With no figure, its
 * label's and caption's lines out, where its label was a figure's, as Word
 * no longer has the caption; otherwise the code as it was.
 */
export function withFigureOptions(code: string, figure: { label: string; caption: string; number?: string } | undefined): string {
  const options = cellOptions(code);
  const lines = code.split('\n');
  const label = optionOf(options, 'label');
  const caption = optionOf(options, 'fig-cap');
  if (!figure) {
    if (label?.value === undefined || !FIGURE_LABEL_RE.test(label.value)) return code;
    const out = new Set(options.filter(option => option.key === 'label' || option.key === 'fig-cap' || option.key === 'number').map(option => option.line));
    return lines.filter((_, i) => !out.has(i)).join('\n');
  }
  const set = (option: CellOption | undefined, key: string, value: string, written: string, after: number): number => {
    if (option?.value === value) return option.line;
    if (option) {
      // A function, so a $ in the caption is its own
      lines[option.line] = lines[option.line].replace(/:.*$/, () => ': ' + written);
      return option.line;
    }
    lines.splice(after + 1, 0, '%%| ' + key + ': ' + written);
    for (const other of options) if (other.line > after) other.line++;
    return after + 1;
  };
  const labelLine = set(label, 'label', figure.label, figure.label, -1);
  if (figure.number !== undefined) set(optionOf(options, 'number'), 'number', figure.number, singleQuoted(figure.number), labelLine);
  // None for a caption of no text where it had none
  if (caption || figure.caption !== '') set(caption, 'fig-cap', figure.caption, singleQuoted(figure.caption), labelLine);
  return lines.join('\n');
}

/** `code` as Quarto hands it to Mermaid where front matter follows its
 *  `%%|` options: without them, as Mermaid reads front matter only at the
 *  start of the code; else `code` as written */
export function withoutOptionsBeforeFrontMatter(code: string): string {
  const lines = code.split('\n');
  let i = 0, options = false;
  for (; i < lines.length; i++) {
    if (/^[ \t]*%%\|/.test(lines[i])) options = true;
    else if (lines[i].trim() !== '') break;
  }
  return options && lines[i]?.trim() === '---' ? lines.slice(i).join('\n') : code;
}

// Mermaid treemap source (`treemap-beta`, `treemap`) read into its tree,
// as Mermaid 12's treemap grammar reads it. A row is a quoted name (in
// double or single quotes, no escapes): alone it's a section, and with a
// `:` or `,` and a number after it, a leaf with that value. The number is
// digits with any `.`, `,` and `_`, read as Mermaid reads it (its commas
// dropped, then parseFloat), so there are no negative values. Either may
// end in `:::class`. Rows nest by their indentation, its spaces and tabs
// counted alike, as Mermaid builds the tree: a row's section is the last
// section above it indented less, and nothing nests under a leaf, so a row
// indented under one is its section's. `classDef name styles;` gives a
// class's styles wherever it's written; written twice, the later styles
// are added over the earlier. `title` is read; accTitle, accDescr (on a
// line or in braces), %% comments and %%{…}%% directives are dropped.
//
// Unlike Mermaid's lexer, this reads one row to a line, takes blanks at a
// line's end and around `:::` as blanks, and reads a one-letter class name.
// Anything else is an error, with its line.
//
// From the diagram's front matter it reads `title`, where the chart has
// none (as Mermaid sets it before parsing), and under config: treemap:
// what changes the drawing: padding, diagramPadding, showValues,
// nodeWidth, nodeHeight and valueFormat. This is a small reader of its
// own, of block YAML only, as gantt-parse.ts has.

import { yamlScalar } from '../frontmatter';
import { colorAlpha, decodeLabel, MermaidError, parseColor, parseStyle, type StyleProps } from './common';

export interface TreemapNode {
  /** As drawn: entity codes read, line breaks as spaces */
  name: string;
  /** A leaf's value; a section has none */
  value?: number;
  /** A section's rows, in the order written; a leaf has none */
  children?: TreemapNode[];
  /** Its class's styles, where it names a class */
  style: StyleProps;
  /** Its class's fill's alpha, where that has one (`#ff000033`), which
   *  parseColor leaves out of style.fill */
  fillAlpha?: number;
}

export interface TreemapChart {
  title?: string;
  /** The rows indented least, in the order written */
  nodes: TreemapNode[];
  /** Between a section's rows, in px */
  padding: number;
  /** Round the whole treemap, in px */
  diagramPadding: number;
  showValues: boolean;
  /** Mermaid's canvas is ten times these, in px */
  nodeWidth: number;
  nodeHeight: number;
  /** A d3-format specifier, with Mermaid's own `$` forms (see treemap-render.ts) */
  valueFormat: string;
}

/** The most sections and leaves a treemap may have */
export const MAX_TREEMAP_NODES = 1000;

const NAME = /^("[^"]*"|'[^']*')/;
const NUMBER = /^[0-9_.,]+/;
const CLASS = /^:::([A-Za-z_]\w*)/;
const TITLE = /^title(?:[\t ](.*?)(?=%%)|[\t ](.*)|)/;

/** A plain YAML scalar that YAML reads as no string: a number, a
 *  boolean or null (YAML 1.2's core schema) */
const YAML_NON_STRING = /^(?:[-+]?(?:\.\d+|\d+(?:\.\d*)?)(?:[eE][-+]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN)|true|True|TRUE|false|False|FALSE|null|Null|NULL|~|)$/;

/** The settings of a treemap's front matter: its title, and those under
 *  config: treemap: */
function frontMatterSettings(yaml: string | undefined): { title?: string; treemap: Map<string, string>; strings: Set<string> } {
  let title: string | undefined;
  const treemap = new Map<string, string>();
  // The settings whose values YAML reads as strings
  const strings = new Set<string>();
  const stack: Array<{ indent: number; key: string }> = [];
  for (const line of (yaml ?? '').split('\n')) {
    const m = /^(\s*)([A-Za-z_][\w-]*)\s*:(?:\s+(.*))?\s*$/.exec(line);
    if (!m) continue;
    const indent = m[1].length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const path = stack.map(s => s.key).join('.');
    const value = yamlScalar(m[3] ?? '') ?? '';
    if (path === '' && m[2] === 'title' && value) title = value;
    else if (path === 'config.treemap') {
      treemap.set(m[2], value);
      if (!YAML_NON_STRING.test((m[3] ?? '').replace(/(^|[ \t])#.*$/, '').trim())) strings.add(m[2]);
    }
    stack.push({ indent, key: m[2] });
  }
  return { title, treemap, strings };
}

/** The alpha of the last fill in a classDef's styles that parseStyle
 *  reads, split as it splits them */
function fillAlpha(spec: string): number {
  let alpha = 1;
  for (const part of spec.split(/(?<!\\)[,;](?![^(]*\))/)) {
    const m = /^\s*(?:fill|background|background-color)\s*:(.*)$/i.exec(part);
    // Read as parseStyle reads it: \, as a comma, and !important dropped
    const value = m?.[1].trim().replace(/\\,/g, ',').replace(/\s*!important$/, '');
    if (value && parseColor(value)) alpha = colorAlpha(value);
  }
  return alpha;
}

/** A setting's number, within [min, max], or `fallback` where it isn't one */
function setting(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = value === undefined || value.trim() === '' ? NaN : Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

/** The total of the leaves' values under `nodes` */
export function treemapTotal(nodes: readonly TreemapNode[]): number {
  let total = 0;
  for (const n of nodes) total += n.children ? treemapTotal(n.children) : n.value!;
  return total;
}

/** The treemap `source` holds, its header on line `firstLine` */
export function parseTreemap(source: string, firstLine = 1, frontMatter?: string): TreemapChart {
  const fm = frontMatterSettings(frontMatter);
  const config = fm.treemap;
  const showValues = config.get('showValues');
  const chart: TreemapChart = {
    title: fm.title,
    nodes: [],
    padding: setting(config.get('padding'), 10, 0, 100),
    diagramPadding: setting(config.get('diagramPadding'), 8, 0, 500),
    showValues: showValues === 'false' ? false : true,
    nodeWidth: setting(config.get('nodeWidth'), 100, 1, 1000),
    nodeHeight: setting(config.get('nodeHeight'), 40, 1, 1000),
    // As Mermaid's, one that isn't a string is none
    valueFormat: (fm.strings.has('valueFormat') && config.get('valueFormat')) || ',',
  };
  const classDefs = new Map<string, { style: StyleProps; fillAlpha?: number }>();
  const classOf = new Map<TreemapNode, string>();
  const sections: Array<{ node: TreemapNode; level: number }> = [];
  let count = 0;

  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  lines[0] = lines[0].replace(/^\s*treemap(?:-beta)?/, '');
  let inAccDescr = false, inDirective = false, accDescrLine = 0;
  lines.forEach((raw, i) => {
    const line = firstLine + i;
    if (inAccDescr) {
      const close = raw.indexOf('}');
      if (close < 0) return;
      inAccDescr = false;
      raw = raw.slice(close + 1);
    }
    if (inDirective) {
      if (/\}%%/.test(raw)) inDirective = false;
      return;
    }
    const indent = /^[\t ]*/.exec(raw)![0].length;
    let rest = raw.slice(indent);
    /** The line ends here, but for blanks and a comment */
    const end = () => {
      const after = rest.trimStart();
      if (after !== '' && !after.startsWith('%%')) throw new MermaidError('Unexpected "' + after.trim() + '"', line);
    };
    if (rest === '' || rest.startsWith('%%')) {
      if (/^%%\{/.test(rest) && !/\}%%/.test(rest)) inDirective = true;
      return;
    }
    let m: RegExpExecArray | null;
    if ((m = TITLE.exec(rest)) && /^(%%|$)/.test(rest.slice(m[0].length))) {
      chart.title = (m[1] ?? m[2] ?? '').trim() || undefined;
      return;
    }
    if (/^accTitle[\t ]*:/.test(rest) || /^accDescr[\t ]*:/.test(rest)) return;
    if ((m = /^accDescr\s*\{/.exec(rest))) {
      rest = rest.slice(m[0].length);
      const close = rest.indexOf('}');
      if (close < 0) { inAccDescr = true; accDescrLine = line; return; }
      rest = rest.slice(close + 1);
      end();
      return;
    }
    if (/^classDef(?=\s|$)/.test(rest)) {
      // The styles run to a semicolon or the line's end, as Mermaid's lexer reads them
      m = /^classDef[\t ]+([A-Za-z_]\w*)(?:[\t ]+([^;]*))?;?/.exec(rest);
      if (!m) throw new MermaidError('Expected a class name after classDef', line);
      const styles = parseStyle(m[2] ?? '');
      const before = classDefs.get(m[1]);
      classDefs.set(m[1], { style: { ...before?.style, ...styles }, fillAlpha: styles.fill ? fillAlpha(m[2] ?? '') : before?.fillAlpha });
      rest = rest.slice(m[0].length);
      end();
      return;
    }

    m = NAME.exec(rest);
    if (!m) { end(); return; }
    const written = m[1].slice(1, -1);
    const node: TreemapNode = { name: decodeLabel(written).replace(/\s*\n\s*/g, ' '), style: {} };
    rest = rest.slice(m[0].length).replace(/^[\t ]+/, '');
    const sep = rest[0];
    if (sep === ':' && !rest.startsWith(':::') || sep === ',') {
      rest = rest.slice(1).replace(/^[\t ]+/, '');
      const digits = NUMBER.exec(rest);
      if (!digits) throw new MermaidError('Expected a number after "' + written + '"' + sep, line);
      const value = parseFloat(digits[0].replace(/,/g, ''));
      if (Number.isNaN(value)) throw new MermaidError('"' + written + '" has a value that isn\'t a number, "' + digits[0] + '"', line);
      if (!Number.isFinite(value)) throw new MermaidError('"' + written + '" has a value too large to draw', line);
      node.value = value;
      rest = rest.slice(digits[0].length).replace(/^[\t ]+/, '');
    } else {
      node.children = [];
    }
    if (rest.startsWith(':::')) {
      const cls = CLASS.exec(rest);
      if (!cls) throw new MermaidError('Expected a class name after :::', line);
      classOf.set(node, cls[1]);
      rest = rest.slice(cls[0].length);
    }
    end();

    if (++count > MAX_TREEMAP_NODES) throw new MermaidError('Too many sections and leaves to draw (at most ' + MAX_TREEMAP_NODES + ')', line);
    while (sections.length && sections[sections.length - 1].level >= indent) sections.pop();
    (sections.length ? sections[sections.length - 1].node.children! : chart.nodes).push(node);
    if (node.children) sections.push({ node, level: indent });
  });
  // Mermaid's grammar reads no accDescr { without its }
  if (inAccDescr) throw new MermaidError('accDescr { has no closing }', accDescrLine);
  for (const [node, cls] of classOf) {
    const def = classDefs.get(cls);
    node.style = { ...def?.style };
    if (def?.fillAlpha !== undefined && def.fillAlpha < 1) node.fillAlpha = def.fillAlpha;
  }
  return chart;
}

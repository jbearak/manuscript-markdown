// Mermaid Sankey diagram source (`sankey`, `sankey-beta`) read into its
// nodes and links, as Mermaid 12's CSV-like grammar reads it: after the
// header line, one `source,target,value` record to a line, each field
// plain or in double quotes (where a comma and a line break may be part of
// it, and "" is a quote), names trimmed, the value read as parseFloat
// reads it. Blank lines, %% comment lines and %%{…}%% directives (over
// as many lines as they run) are skipped. A node is named
// by its text as written, made the first time it's named, so nodes are in
// the order first named; a link written twice is two links. Unlike
// Mermaid's lexer, this reads names in any script, not ASCII only, and
// allows blanks around a quoted field. A value that isn't a number, or is
// below zero, is refused, as is a record of more or fewer than three
// fields; config in the front matter's `config: sankey:` that changes what
// is drawn is read into `config`. Errors name their line.

import { MermaidError, parseColor } from './common';
import { diagramConfig } from './front-matter';
import { THEME } from './theme';

export interface SankeyLink {
  source: string;
  target: string;
  value: number;
  line: number;
}

export type SankeyAlignment = 'justify' | 'left' | 'right' | 'center';

export interface SankeyConfig {
  /** The extent nodes are laid out in, in px, labels aside */
  width: number;
  height: number;
  /** source, target, gradient, or a #rrggbb color */
  linkColor: string;
  nodeAlignment: SankeyAlignment;
  showValues: boolean;
  prefix: string;
  suffix: string;
  nodeWidth: number;
  nodePadding: number;
  labelStyle: 'legacy' | 'outlined';
  /** A node's own color, by its name */
  nodeColors: Map<string, string>;
}

export interface SankeyChart {
  /** Each name once, in the order first named */
  nodes: string[];
  links: SankeyLink[];
  config: SankeyConfig;
}

/** The most links a diagram may have: layout's passes sort each node's
 *  links for each of its neighbors, which past these would take too long
 *  to run on each keystroke */
export const MAX_LINKS = 500;

/** A number setting from the front matter, kept within what draws */
function numberSetting(value: string | undefined, fallback: number, min: number, max: number): number {
  // Blank is no number (Number reads it as 0); one past a double's range
  // (Infinity) is at the range's nearest end, as one inside it is
  const n = value === undefined || value.trim() === '' ? NaN : Number(value);
  return Number.isNaN(n) ? fallback : Math.max(min, Math.min(max, n));
}

function readConfig(frontMatter: string | undefined): SankeyConfig {
  const S = THEME.sankey;
  const settings = new Map<string, string>();
  const nodeColors = new Map<string, string>();
  for (const { path, value } of diagramConfig(frontMatter, 'sankey')) {
    if (path.length === 1) settings.set(path[0], value);
    else if (path.length === 2 && path[0] === 'nodeColors') {
      const c = parseColor(value);
      if (c && c !== 'none') nodeColors.set(path[1], c);
    }
  }
  const linkSetting = settings.get('linkColor')?.trim() ?? 'gradient';
  const linkColor = ['source', 'target', 'gradient'].includes(linkSetting) ? linkSetting : parseColor(linkSetting) ?? 'gradient';
  const align = settings.get('nodeAlignment');
  return {
    width: numberSetting(settings.get('width'), S.width, S.minExtent, S.maxExtent),
    height: numberSetting(settings.get('height'), S.height, S.minExtent, S.maxExtent),
    linkColor: linkColor === 'none' ? 'gradient' : linkColor,
    nodeAlignment: align === 'left' || align === 'right' || align === 'center' ? align : 'justify',
    // YAML's false, in any of its cases
    showValues: !/^(?:false|False|FALSE)$/.test(settings.get('showValues') ?? ''),
    prefix: Array.from(settings.get('prefix') ?? '').slice(0, S.maxAffix).join(''),
    suffix: Array.from(settings.get('suffix') ?? '').slice(0, S.maxAffix).join(''),
    nodeWidth: numberSetting(settings.get('nodeWidth'), S.nodeWidth, 1, S.maxNodeWidth),
    nodePadding: numberSetting(settings.get('nodePadding'), S.nodePadding, 0, S.maxNodePadding),
    labelStyle: settings.get('labelStyle') === 'outlined' ? 'outlined' : 'legacy',
    nodeColors,
  };
}

/** The Sankey diagram `source` holds, its header on line `firstLine`,
 *  with the config its front matter's YAML `frontMatter` gives */
export function parseSankey(source: string, firstLine = 1, frontMatter?: string): SankeyChart {
  const src = source.replace(/\r\n?/g, '\n');
  const chart: SankeyChart = { nodes: [], links: [], config: readConfig(frontMatter) };
  const seen = new Set<string>();
  const header = /^\s*sankey(?:-beta)?[\t ]*/y;
  if (!header.exec(src)) throw new MermaidError('Expected sankey', firstLine);
  let pos = header.lastIndex;
  let line = firstLine + (src.slice(0, pos).match(/\n/g)?.length ?? 0);
  /** The text from `from` to its line's end */
  const restOfLine = (from = pos) => {
    const end = src.indexOf('\n', from);
    return src.slice(from, end < 0 ? undefined : end).trim();
  };
  if (pos < src.length && src[pos] !== '\n') throw new MermaidError('Unexpected "' + restOfLine() + '" after sankey; links go on the lines below it', line);

  /** The field at the cursor, which moves past it to the comma or line
   *  break after it: its text, trimmed and unquoted */
  const field = (): string => {
    while (src[pos] === ' ' || src[pos] === '\t') pos++;
    if (src[pos] === '"') {
      const startLine = line;
      let text = '';
      pos++;
      for (;;) {
        if (pos >= src.length) throw new MermaidError('A quoted field has no closing quote', startLine);
        const c = src[pos];
        if (c === '"') {
          if (src[pos + 1] === '"') { text += '"'; pos += 2; continue; }
          pos++;
          break;
        }
        if (c === '\n') line++;
        text += c;
        pos++;
      }
      while (src[pos] === ' ' || src[pos] === '\t') pos++;
      if (pos < src.length && src[pos] !== ',' && src[pos] !== '\n') throw new MermaidError('Unexpected "' + restOfLine() + '" after a quoted field', line);
      return text.trim();
    }
    const start = pos;
    while (pos < src.length && src[pos] !== ',' && src[pos] !== '\n') {
      if (src[pos] === '"') throw new MermaidError('Unexpected quote in "' + restOfLine(start) + '"; a field with a quote in it is written in quotes, the quote doubled ("")', line);
      pos++;
    }
    return src.slice(start, pos).trim();
  };
  const node = (name: string, at: number) => {
    if (name === '') throw new MermaidError('A link needs a source and a target', at);
    if (!seen.has(name)) { seen.add(name); chart.nodes.push(name); }
  };

  while (pos < src.length) {
    // At a line break: the one ending the line before
    pos++;
    line++;
    const text = restOfLine();
    if (text === '' || text.startsWith('%%')) {
      let end = src.indexOf('\n', pos);
      // A directive runs to the line its }%% ends, a comment after it or none
      if (text.startsWith('%%{')) {
        while (end >= 0 && !/\}%%\s*(?:%%.*)?$/.test(src.slice(pos, end))) {
          pos = end + 1;
          line++;
          end = src.indexOf('\n', pos);
        }
      }
      pos = end < 0 ? src.length : end;
      continue;
    }
    const at = line;
    const fields = [field()];
    while (src[pos] === ',') {
      pos++;
      fields.push(field());
    }
    if (fields.length !== 3) {
      throw new MermaidError('Expected source,target,value: three fields, not ' + fields.length, at);
    }
    const [sourceName, targetName, valueText] = fields;
    const value = parseFloat(valueText);
    if (Number.isNaN(value)) throw new MermaidError('Expected a number for the value of ' + sourceName + ' → ' + targetName + ', not "' + valueText + '"', at);
    if (!Number.isFinite(value)) throw new MermaidError('The value of ' + sourceName + ' → ' + targetName + ' is too large to draw', at);
    if (value < 0) throw new MermaidError('The value of ' + sourceName + ' → ' + targetName + ' is negative, ' + valueText + '; a link\'s value must be 0 or more', at);
    if (chart.links.length >= MAX_LINKS) throw new MermaidError('Too many links to draw (at most ' + MAX_LINKS + ')', at);
    node(sourceName, at);
    node(targetName, at);
    chart.links.push({ source: sourceName, target: targetName, value, line: at });
  }
  return chart;
}

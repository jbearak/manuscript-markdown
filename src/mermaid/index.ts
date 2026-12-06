// Mermaid diagrams, drawn by this extension's own renderer: the one place
// that decides whether a fenced block is a diagram and what it looks like.
// The preview shows its SVG inline; Word export embeds the same SVG (with
// a PNG of it for Word versions without SVG); PDF export draws what the
// .docx holds. Supported: flowcharts (graph / flowchart) and sequence
// diagrams (sequenceDiagram). Any other
// diagram, or one that can't be read, is shown as the code it is, with
// the reason.

import { MermaidError } from './common';
import { parseFlowchart } from './flowchart-parse';
import { renderFlowchart } from './flowchart-render';
import { parseSequence } from './sequence-parse';
import { renderSequence } from './sequence-render';
import { sceneToSvg, type Scene } from './scene';
import { withTypeface } from './text-metrics';
import { DEFAULT_TYPEFACE, diagramTypeface, type Typeface } from './typeface';

export { MermaidError };

/** The most characters a diagram's source may have */
export const MAX_SOURCE_LENGTH = 50_000;

export { isMermaidInfo } from './info';

export interface MermaidDiagram {
  scene: Scene;
  svg: string;
  width: number;
  height: number;
  /** The kind of diagram, for its alt text */
  kind: string;
}

export type MermaidResult = { ok: true; diagram: MermaidDiagram } | { ok: false; error: string };

/** The diagram's source with what comes before its header line dropped:
 *  blank lines, comments, a front-matter block and %%{…}%% directives,
 *  none of which change what this renderer draws; and the line its
 *  header is on */
function header(source: string): { body: string; firstLine: number } {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && lines[i].trim() === '') i++;
  if (lines[i]?.trim() === '---') {
    const end = lines.findIndex((l, k) => k > i && l.trim() === '---');
    if (end > i) i = end + 1;
  }
  for (;;) {
    while (i < lines.length && (lines[i].trim() === '' || /^\s*%%/.test(lines[i]))) {
      // A directive may run over lines: skip to its closing }%%
      if (/^\s*%%\{/.test(lines[i]) && !/\}%%\s*$/.test(lines[i])) {
        while (i < lines.length && !/\}%%\s*$/.test(lines[i])) i++;
      }
      i++;
    }
    break;
  }
  return { body: lines.slice(i).join('\n'), firstLine: i + 1 };
}

const KINDS: Array<[RegExp, string]> = [
  [/^(graph|flowchart(-elk)?)\b/i, 'flowchart'],
  [/^sequenceDiagram\b/, 'sequence diagram'],
  [/^classDiagram(-v2)?\b/, 'class diagram'],
  [/^stateDiagram(-v2)?\b/, 'state diagram'],
  [/^erDiagram\b/, 'entity relationship diagram'],
  [/^journey\b/, 'user journey'],
  [/^gantt\b/, 'Gantt chart'],
  [/^pie\b/, 'pie chart'],
  [/^quadrantChart\b/, 'quadrant chart'],
  [/^requirementDiagram\b/, 'requirement diagram'],
  [/^gitGraph\b/, 'Git graph'],
  [/^C4\w+\b/, 'C4 diagram'],
  [/^mindmap\b/, 'mind map'],
  [/^timeline\b/, 'timeline'],
  [/^zenuml\b/, 'ZenUML diagram'],
  [/^sankey(-beta)?\b/, 'Sankey diagram'],
  [/^xychart(-beta)?\b/, 'XY chart'],
  [/^block(-beta)?\b/, 'block diagram'],
  [/^packet(-beta)?\b/, 'packet diagram'],
  [/^kanban\b/, 'Kanban board'],
  [/^architecture(-beta)?\b/, 'architecture diagram'],
  [/^radar(-beta)?\b/, 'radar chart'],
  [/^treemap(-beta)?\b/, 'treemap'],
];

const cache = new Map<string, MermaidResult>();
const CACHE_SIZE = 32;

/** The diagram `source` draws, its text in the font `font` names (the
 *  frontmatter's diagram-font, see typeface.ts), or why it draws none */
export function renderMermaid(source: string, font?: string): MermaidResult {
  const key = (font ?? '') + '\0' + source;
  const hit = cache.get(key);
  if (hit) {
    // Most recent last
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const typeface = diagramTypeface(font);
  const result = withTypeface(typeface, () => renderUncached(source, typeface));
  cache.set(key, result);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return result;
}

function renderUncached(source: string, typeface: Typeface): MermaidResult {
  if (source.length > MAX_SOURCE_LENGTH) return { ok: false, error: 'Diagram is too long to draw (' + source.length + ' characters; at most ' + MAX_SOURCE_LENGTH + ')' };
  const { body, firstLine } = header(source);
  const first = body.split('\n')[0].trim();
  const kind = KINDS.find(([re]) => re.test(first))?.[1];
  if (!kind) return { ok: false, error: first ? 'Unknown diagram type: ' + first.split(/\s/)[0] : 'Empty diagram' };
  if (kind !== 'flowchart' && kind !== 'sequence diagram') return { ok: false, error: kind[0].toUpperCase() + kind.slice(1) + 's are not supported yet; only flowcharts and sequence diagrams are drawn' };
  try {
    let scene: Scene;
    if (kind === 'flowchart') {
      const chart = parseFlowchart(body, firstLine);
      if (chart.nodes.size === 0 && chart.subgraphs.size === 0) return { ok: false, error: 'Empty diagram' };
      scene = renderFlowchart(chart);
    } else {
      const chart = parseSequence(body, firstLine);
      if (chart.participants.size === 0) return { ok: false, error: 'Empty diagram' };
      scene = renderSequence(chart);
    }
    if (typeface !== DEFAULT_TYPEFACE) scene.typeface = typeface;
    const svg = sceneToSvg(scene);
    return { ok: true, diagram: { scene, svg, width: scene.width, height: scene.height, kind } };
  } catch (e) {
    if (e instanceof MermaidError) return { ok: false, error: e.message };
    // A bug of ours, not the diagram's: shown as code, with the reason
    return { ok: false, error: 'Diagram could not be drawn: ' + (e instanceof Error ? e.message : String(e)) };
  }
}

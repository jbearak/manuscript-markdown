// Mermaid diagrams, drawn by this extension's own renderer: the one place
// that decides whether a fenced block is a diagram and what it looks like.
// The preview shows its SVG inline; Word export embeds the same SVG (with
// a PNG of it for Word versions without SVG); PDF export draws what the
// .docx holds. Each kind of diagram is a parser and a renderer that draws
// a Scene (see KINDS). A kind not drawn yet, or a diagram that can't be
// read, is shown as the code it is, with the reason.

import { parseClassDiagram } from './class-parse';
import { renderClassDiagram } from './class-render';
import { MermaidError } from './common';
import { parseFlowchart } from './flowchart-parse';
import { renderFlowchart } from './flowchart-render';
import { parsePie } from './pie-parse';
import { renderPie } from './pie-render';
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

/** A kind of diagram: the header that starts it, what its alt text calls
 *  it, and how it's drawn, where it is: a scene, or none where it's empty.
 *  A kind with no `draw` is one this renderer doesn't draw yet. */
interface DiagramKind {
  header: RegExp;
  kind: string;
  draw?: (body: string, firstLine: number) => Scene | undefined;
}

const KINDS: DiagramKind[] = [
  {
    header: /^(graph|flowchart(-elk)?)\b/i, kind: 'flowchart', draw: (body, firstLine) => {
      const chart = parseFlowchart(body, firstLine);
      return chart.nodes.size === 0 && chart.subgraphs.size === 0 ? undefined : renderFlowchart(chart);
    },
  },
  {
    header: /^sequenceDiagram\b/, kind: 'sequence diagram', draw: (body, firstLine) => {
      const chart = parseSequence(body, firstLine);
      return chart.participants.size === 0 ? undefined : renderSequence(chart);
    },
  },
  {
    header: /^classDiagram(-v2)?\b/, kind: 'class diagram', draw: (body, firstLine) => {
      const chart = parseClassDiagram(body, firstLine);
      return chart.classes.size + chart.interfaces.length + chart.notes.length === 0 ? undefined : renderClassDiagram(chart);
    },
  },
  { header: /^stateDiagram(-v2)?\b/, kind: 'state diagram' },
  { header: /^erDiagram\b/, kind: 'entity relationship diagram' },
  { header: /^journey\b/, kind: 'user journey' },
  { header: /^gantt\b/, kind: 'Gantt chart' },
  {
    header: /^pie\b/, kind: 'pie chart', draw: (body, firstLine) => {
      const chart = parsePie(body, firstLine);
      return chart.slices.length === 0 ? undefined : renderPie(chart);
    },
  },
  { header: /^quadrantChart\b/, kind: 'quadrant chart' },
  { header: /^requirementDiagram\b/, kind: 'requirement diagram' },
  { header: /^gitGraph\b/, kind: 'Git graph' },
  { header: /^C4\w+\b/, kind: 'C4 diagram' },
  { header: /^mindmap\b/, kind: 'mind map' },
  { header: /^timeline\b/, kind: 'timeline' },
  { header: /^zenuml\b/, kind: 'ZenUML diagram' },
  { header: /^sankey(-beta)?\b/, kind: 'Sankey diagram' },
  { header: /^xychart(-beta)?\b/, kind: 'XY chart' },
  { header: /^block(-beta)?\b/, kind: 'block diagram' },
  { header: /^packet(-beta)?\b/, kind: 'packet diagram' },
  { header: /^kanban\b/, kind: 'Kanban board' },
  { header: /^architecture(-beta)?\b/, kind: 'architecture diagram' },
  { header: /^radar(-beta)?\b/, kind: 'radar chart' },
  { header: /^treemap(-beta)?\b/, kind: 'treemap' },
  { header: /^venn-beta\b/, kind: 'Venn diagram' },
  { header: /^ishikawa(-beta)?\b/i, kind: 'Ishikawa diagram' },
  { header: /^treeView-beta\b/, kind: 'tree view' },
  { header: /^cynefin-beta\b/, kind: 'Cynefin diagram' },
  { header: /^wardley-beta\b/i, kind: 'Wardley map' },
  { header: /^railroad(-(abnf|ebnf|peg))?-beta\b/i, kind: 'railroad diagram' },
  { header: /^usecase-beta\b/, kind: 'use case diagram' },
  { header: /^swimlane-beta\b/, kind: 'swimlane diagram' },
  { header: /^eventmodeling\b/, kind: 'event model' },
  { header: /^agentflow(-beta)?\b/, kind: 'agent flow' },
  { header: /^info\b/, kind: 'info diagram' },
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
  const found = KINDS.find(k => k.header.test(first));
  if (!found) return { ok: false, error: first ? 'Unknown diagram type: ' + first.split(/\s/)[0] : 'Empty diagram' };
  const { kind, draw } = found;
  if (!draw) return { ok: false, error: kind[0].toUpperCase() + kind.slice(1) + 's are not supported yet' };
  try {
    const scene = draw(body, firstLine);
    if (!scene) return { ok: false, error: 'Empty diagram' };
    if (typeface !== DEFAULT_TYPEFACE) scene.typeface = typeface;
    const svg = sceneToSvg(scene);
    return { ok: true, diagram: { scene, svg, width: scene.width, height: scene.height, kind } };
  } catch (e) {
    if (e instanceof MermaidError) return { ok: false, error: e.message };
    // A bug of ours, not the diagram's: shown as code, with the reason
    return { ok: false, error: 'Diagram could not be drawn: ' + (e instanceof Error ? e.message : String(e)) };
  }
}

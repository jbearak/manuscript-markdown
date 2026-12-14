// Mermaid diagrams, drawn by this extension's own renderer: the one place
// that decides whether a fenced block is a diagram and what it looks like.
// The preview shows its SVG inline; Word export embeds the same SVG (with
// a PNG of it for Word versions without SVG); PDF export draws what the
// .docx holds. Each kind of diagram is a parser and a renderer that draws
// a Scene (see KINDS). A kind not drawn yet, or a diagram that can't be
// read, is shown as the code it is, with the reason.

import { parseBlockDiagram } from './block-parse';
import { renderBlockDiagram } from './block-render';
import { parseClassDiagram } from './class-parse';
import { renderClassDiagram } from './class-render';
import { directiveEnds, MermaidError } from './common';
import { diagramConfig } from './diagram-config';
import { parseErDiagram } from './er-parse';
import { renderErDiagram } from './er-render';
import { parseFlowchart } from './flowchart-parse';
import { parseMindmap } from './mindmap-parse';
import { renderMindmap } from './mindmap-render';
import { renderFlowchart } from './flowchart-render';
import { parseJourney } from './journey-parse';
import { renderJourney } from './journey-render';
import { parseIshikawa } from './ishikawa-parse';
import { renderIshikawa } from './ishikawa-render';
import { parsePacket } from './packet-parse';
import { renderPacket } from './packet-render';
import { parsePie } from './pie-parse';
import { renderPie } from './pie-render';
import { parseRequirementDiagram } from './requirement-parse';
import { renderRequirementDiagram } from './requirement-render';
import { parseSankey } from './sankey-parse';
import { renderSankey } from './sankey-render';
import { parseGantt } from './gantt-parse';
import { parseKanban } from './kanban-parse';
import { renderKanban } from './kanban-render';
import { renderGantt } from './gantt-render';
import { parseGitGraph } from './gitgraph-parse';
import { renderGitGraph } from './gitgraph-render';
import { wallClockNow } from './clock';
import { parseQuadrantChart } from './quadrant-parse';
import { renderQuadrantChart } from './quadrant-render';
import { parseRadar } from './radar-parse';
import { renderRadar } from './radar-render';
import { parseSequence } from './sequence-parse';
import { renderSequence } from './sequence-render';
import { parseState } from './state-parse';
import { renderState } from './state-render';
import { sceneToSvg, type Scene } from './scene';
import { parseVenn } from './venn-parse';
import { renderVenn } from './venn-render';
import { withTypeface } from './text-metrics';
import { parseTimeline } from './timeline-parse';
import { renderTimeline } from './timeline-render';
import { parseTreemap, treemapTotal } from './treemap-parse';
import { renderTreemap } from './treemap-render';
import { DEFAULT_TYPEFACE, diagramTypeface, type Typeface } from './typeface';
import { parseXYChart } from './xychart-parse';
import { renderXYChart } from './xychart-render';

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
 *  blank lines, comments, a figure's %%| options, a front-matter block
 *  and %%{…}%% directives;
 *  the line its header is on; and the front matter's YAML, for a kind
 *  whose config there changes what it draws */
function header(source: string): { body: string; firstLine: number; frontMatter?: string; afterFrontMatter: string } {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  let frontMatter: string | undefined;
  // A figure's %%| options come first (see cell-options.ts); Quarto drops
  // them before Mermaid reads the code, so front matter may follow them
  while (i < lines.length && (lines[i].trim() === '' || /^\s*%%\|/.test(lines[i]))) i++;
  if (lines[i]?.trim() === '---') {
    // Its close is a --- as indented as its opening (as Mermaid has both,
    // at a line's start), not one inside a block scalar, which is more
    const indent = /^\s*/.exec(lines[i])![0];
    const end = lines.findIndex((l, k) => k > i && l.trimEnd() === indent + '---');
    if (end > i) {
      // Each line without the fences' indent, as Mermaid reads it
      frontMatter = lines.slice(i + 1, end).map(l => l.startsWith(indent) ? l.slice(indent.length) : l).join('\n');
      i = end + 1;
    }
  }
  // What Mermaid reads directives in: the source with its front matter
  // removed, directives before the header too
  const afterFrontMatter = lines.slice(i).join('\n');
  // Past blank lines, comments and directives (each as Mermaid's pattern
  // reads it, over lines where it runs over them) to the header: from its
  // line's start, or, where a directive was before it on its line, from it
  const text = afterFrontMatter, endOf = directiveEnds(text);
  // `past`: a directive's text is on the line before p
  let p = 0, lineStart = 0, line = 0, past = false;
  const advance = (to: number) => {
    for (; p < to; p++) if (text[p] === '\n') { line++; lineStart = p + 1; past = false; }
  };
  for (;;) {
    let q = p;
    while (q < text.length && /\s/.test(text[q])) q++;
    advance(q);
    const end = text.startsWith('%%{', p) ? endOf(p) : -1;
    if (end >= 0) {
      // Its own text ends before the blanks it takes after it
      let own = end;
      while (own > p && /\s/.test(text[own - 1])) own--;
      advance(end);
      if (own > lineStart) past = true;
      continue;
    }
    if (text.startsWith('%%', p)) {
      const nl = text.indexOf('\n', p);
      advance(nl < 0 ? text.length : nl + 1);
      continue;
    }
    break;
  }
  const from = past ? p : lineStart;
  return { body: text.slice(from), firstLine: i + line + 1, frontMatter, afterFrontMatter };
}

/** A kind of diagram: the header that starts it, what its alt text calls
 *  it, and how it's drawn, where it is: a scene, or none where it's empty;
 *  given its source after its front matter too (directives before its
 *  header with it), for a kind that reads its directives.
 *  A kind with no `draw` is one this renderer doesn't draw yet; one that
 *  reads the clock draws anew once its minute has passed. */
interface DiagramKind {
  header: RegExp;
  kind: string;
  draw?: (body: string, firstLine: number, frontMatter: string | undefined, source: string) => Scene | undefined;
  clock?: boolean;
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
  {
    header: /^stateDiagram(-v2)?\b/, kind: 'state diagram', draw: (body, firstLine) => {
      const chart = parseState(body, firstLine);
      return chart.states.size === 0 ? undefined : renderState(chart);
    },
  },
  {
    header: /^erDiagram\b/, kind: 'entity relationship diagram', draw: (body, firstLine) => {
      const chart = parseErDiagram(body, firstLine);
      return chart.entities.size + chart.subgraphs.size === 0 ? undefined : renderErDiagram(chart);
    },
  },
  {
    header: /^journey\b/, kind: 'user journey', draw: (body, firstLine) => {
      const chart = parseJourney(body, firstLine);
      return chart.tasks.length === 0 ? undefined : renderJourney(chart);
    },
  },
  {
    header: /^gantt\b/, kind: 'Gantt chart', clock: true, draw: (body, firstLine, frontMatter) => {
      const chart = parseGantt(body, firstLine, frontMatter);
      return chart.tasks.length === 0 ? undefined : renderGantt(chart);
    },
  },
  {
    header: /^pie\b/, kind: 'pie chart', draw: (body, firstLine) => {
      const chart = parsePie(body, firstLine);
      return chart.slices.length === 0 ? undefined : renderPie(chart);
    },
  },
  {
    // Drawn with nothing in it too: the empty quadrants, as Mermaid draws them
    header: /^quadrantChart\b/, kind: 'quadrant chart', draw: (body, firstLine) => renderQuadrantChart(parseQuadrantChart(body, firstLine)),
  },
  {
    header: /^requirementDiagram\b/, kind: 'requirement diagram', draw: (body, firstLine) => {
      const chart = parseRequirementDiagram(body, firstLine);
      return chart.nodes.size === 0 ? undefined : renderRequirementDiagram(chart);
    },
  },
  {
    header: /^gitGraph\b/, kind: 'Git graph', draw: (body, firstLine, frontMatter, source) => {
      const graph = parseGitGraph(body, firstLine, diagramConfig('gitGraph', frontMatter, source));
      return graph.commits.length ? renderGitGraph(graph) : undefined;
    },
  },
  { header: /^C4\w+\b/, kind: 'C4 diagram' },
  {
    header: /^mindmap\b/, kind: 'mind map', draw: (body, firstLine) => {
      const map = parseMindmap(body, firstLine);
      return map.root ? renderMindmap(map) : undefined;
    },
  },
  {
    header: /^timeline\b/, kind: 'timeline', draw: (body, firstLine) => {
      const timeline = parseTimeline(body, firstLine);
      return timeline.sections.length ? renderTimeline(timeline) : undefined;
    },
  },
  { header: /^zenuml\b/, kind: 'ZenUML diagram' },
  {
    header: /^sankey(-beta)?\b/, kind: 'Sankey diagram', draw: (body, firstLine, frontMatter) => {
      const chart = parseSankey(body, firstLine, frontMatter);
      return chart.links.length === 0 ? undefined : renderSankey(chart);
    },
  },
  {
    header: /^xychart(-beta)?\b/, kind: 'XY chart', draw: (body, firstLine) => {
      const chart = parseXYChart(body, firstLine);
      return chart.series.length === 0 ? undefined : renderXYChart(chart);
    },
  },
  {
    header: /^block(-beta)?\b/, kind: 'block diagram', draw: (body, firstLine, frontMatter, source) => {
      const chart = parseBlockDiagram(body, firstLine, frontMatter, source);
      return chart.blocks.size === 0 ? undefined : renderBlockDiagram(chart);
    },
  },
  {
    header: /^packet(-beta)?\b/, kind: 'packet diagram', draw: (body, firstLine, frontMatter, source) => {
      const chart = parsePacket(body, firstLine, frontMatter, source);
      return chart.rows.length === 0 ? undefined : renderPacket(chart);
    },
  },
  {
    header: /^kanban\b/, kind: 'Kanban board', draw: (body, firstLine, frontMatter, source) => {
      const board = parseKanban(body, firstLine, frontMatter, source);
      return board.columns.length === 0 ? undefined : renderKanban(board);
    },
  },
  { header: /^architecture(-beta)?\b/, kind: 'architecture diagram' },
  {
    // Mermaid 12 reads radar-beta only
    header: /^radar-beta\b/, kind: 'radar chart', draw: (body, firstLine, frontMatter, source) => {
      const chart = parseRadar(body, firstLine, frontMatter, source);
      return chart.axes.length === 0 ? undefined : renderRadar(chart);
    },
  },
  {
    header: /^treemap(-beta)?\b/, kind: 'treemap', draw: (body, firstLine, frontMatter, source) => {
      const chart = parseTreemap(body, firstLine, frontMatter, source);
      return treemapTotal(chart.nodes) > 0 ? renderTreemap(chart) : undefined;
    },
  },
  {
    header: /^venn-beta\b/, kind: 'Venn diagram', draw: (body, firstLine, frontMatter) => {
      const chart = parseVenn(body, firstLine, frontMatter);
      return chart.areas.some(a => a.sets.length === 1 && a.size > 0) ? renderVenn(chart) : undefined;
    },
  },
  {
    header: /^ishikawa(-beta)?\b/i, kind: 'Ishikawa diagram', draw: (body, firstLine, frontMatter, source) => {
      const diagram = parseIshikawa(body, firstLine, frontMatter, source);
      return diagram.root ? renderIshikawa(diagram) : undefined;
    },
  },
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

/** Results drawn lately, with the minute they were drawn in where their
 *  kind reads the clock */
const cache = new Map<string, { result: MermaidResult; minute?: number }>();
const CACHE_SIZE = 32;
const minuteNow = () => Math.floor(wallClockNow() / 60_000);

/** The diagram `source` draws, its text in the font `font` names (the
 *  frontmatter's diagram-font, see typeface.ts), or why it draws none */
export function renderMermaid(source: string, font?: string): MermaidResult {
  // Not cached, nor drawn: a key of the whole source would hold it
  if (source.length > MAX_SOURCE_LENGTH) return tooLong(source);
  const key = (font ?? '') + '\0' + source;
  const hit = cache.get(key);
  if (hit && (hit.minute === undefined || hit.minute === minuteNow())) {
    // Most recent last
    cache.delete(key);
    cache.set(key, hit);
    return hit.result;
  }
  const typeface = diagramTypeface(font);
  const minute = minuteNow();
  let clocked = false;
  const result = withTypeface(typeface, () => renderUncached(source, typeface, kind => { clocked = !!kind.clock; }));
  cache.delete(key);
  cache.set(key, clocked ? { result, minute } : { result });
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return result;
}

const tooLong = (source: string): MermaidResult => ({ ok: false, error: 'Diagram is too long to draw (' + source.length + ' characters; at most ' + MAX_SOURCE_LENGTH + ')' });

function renderUncached(source: string, typeface: Typeface, found: (kind: DiagramKind) => void): MermaidResult {
  if (source.length > MAX_SOURCE_LENGTH) return tooLong(source);
  const { body, firstLine, frontMatter, afterFrontMatter } = header(source);
  const first = body.split('\n')[0].trim();
  const diagramKind = KINDS.find(k => k.header.test(first));
  if (!diagramKind) return { ok: false, error: first ? 'Unknown diagram type: ' + first.split(/\s/)[0] : 'Empty diagram' };
  found(diagramKind);
  const { kind, draw } = diagramKind;
  if (!draw) return { ok: false, error: kind[0].toUpperCase() + kind.slice(1) + 's are not supported yet' };
  try {
    const scene = draw(body, firstLine, frontMatter, afterFrontMatter);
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

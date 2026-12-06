import { describe, expect, it } from 'bun:test';
import MarkdownIt from 'markdown-it';
import { diagramContext, diagramLink, diagramPageHtml, diagramRequestFromContext, diagramRequestOf } from './diagram-view';
import { renderMermaid } from './mermaid';
import { manuscriptMarkdownPlugin, type ManuscriptMarkdownIt } from './preview/manuscript-markdown-plugin';

const BASE = 'vscode://jbearak.manuscript-markdown';

describe('Open Diagram', () => {
  it('carries a diagram in a link that VS Code\'s decoding of the query leaves as it is', () => {
    const request = { source: 'graph LR\n  A["a & b = c + d?"] --> B[50%]\n', font: 'Times New Roman', title: 'Figure 1' };
    const link = diagramLink(BASE, request);
    expect(link).toMatch(/^vscode:\/\/jbearak\.manuscript-markdown\/diagram\?d=[A-Za-z0-9_-]+$/);
    const query = link.slice(link.indexOf('?') + 1);
    expect(diagramRequestOf(query)).toEqual(request);
    expect(diagramRequestOf(decodeURIComponent(query))).toEqual(request);
    expect(diagramRequestOf('d=bm90IGpzb24')).toBeUndefined();
    expect(diagramRequestOf('path=/x.bib')).toBeUndefined();
  });

  it('reads the right-click menu\'s context the command is given', () => {
    const request = { source: 'graph LR\n  A --> B', title: 'Flowchart' };
    expect(diagramRequestFromContext(JSON.parse(diagramContext(request)))).toEqual(request);
    expect(diagramRequestFromContext({ webviewSection: 'other' })).toBeUndefined();
    expect(diagramRequestFromContext(undefined)).toBeUndefined();
  });

  it('offers it on each diagram the preview draws, titled by its figure or kind', () => {
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    md.manuscriptDiagramLinkBase = BASE;
    md.manuscriptDiagrams = (s, font) => { const r = renderMermaid(s, font); return r.ok ? { ok: true, svg: r.diagram.svg, kind: r.diagram.kind } : r; };
    md.use(manuscriptMarkdownPlugin);
    // Parsed and drawn with environments of their own, as VS Code does
    const html = md.renderer.render(md.parse('---\ndiagram-font: Georgia\n---\n\n```mermaid\nsequenceDiagram\n  A->>B: hi\n```\n\n```mermaid\n%%| label: fig-x\n%%| fig-cap: X\ngraph LR\n  A --> B\n```\n', {}), md.options, {});
    const contexts = [...html.matchAll(/data-vscode-context="([^"]*)"/g)].map(m => JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')));
    expect(contexts.map(c => [c.webviewSection, c.manuscriptDiagram.title, c.manuscriptDiagram.font])).toEqual([
      ['manuscriptDiagram', 'Sequence diagram', 'Georgia'],
      ['manuscriptDiagram', 'Figure 1', 'Georgia'],
    ]);
    const links = [...html.matchAll(/<a class="manuscript-mermaid-open" href="([^"]*)"/g)].map(m => diagramRequestOf(m[1].slice(m[1].indexOf('?') + 1)));
    expect(links).toEqual(contexts.map(c => c.manuscriptDiagram));
    // Not on code it doesn't draw
    expect(md.render('```mermaid\npie\n```\n')).not.toContain('manuscript-mermaid-open');
  });

  it('draws the tab\'s page with its zoom, or why the diagram doesn\'t draw', () => {
    const page = diagramPageHtml({ svg: '<svg width="10" height="10"></svg>', title: '<Figure 1>', nonce: 'abc' });
    expect(page).toContain("script-src 'nonce-abc'");
    expect(page).toContain('<title>&lt;Figure 1&gt;</title>');
    expect(page).toContain('<div id="card"><svg width="10" height="10"></svg></div>');
    expect(page).toContain('<script nonce="abc">');
    const failed = diagramPageHtml({ error: 'Empty <diagram>', title: 'X', nonce: 'abc' });
    expect(failed).toContain('Mermaid: Empty &lt;diagram&gt;');
    expect(failed).not.toContain('<script');
  });
});

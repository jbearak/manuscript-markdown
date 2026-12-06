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

  describe('the tab\'s zoom', () => {
    // The page's script, run on a model of its layout: #view the window,
    // #stage padded 24px around #card, padded 12px around the SVG, and
    // centered where it's smaller than the window
    function page(w: number, h: number, viewW: number, viewH: number) {
      const listeners: Record<string, (e: unknown) => void> = {};
      const size = { w, h };
      const view = {
        clientWidth: viewW, clientHeight: viewH, left: 0, top: 0,
        get stageW() { return Math.max(this.clientWidth, size.w + 24 + 48); },
        get stageH() { return Math.max(this.clientHeight, size.h + 24 + 48); },
        get scrollLeft() { return this.left; },
        set scrollLeft(v: number) { this.left = Math.max(0, Math.min(this.stageW - this.clientWidth, v)); },
        get scrollTop() { return this.top; },
        set scrollTop(v: number) { this.top = Math.max(0, Math.min(this.stageH - this.clientHeight, v)); },
        addEventListener: (type: string, f: (e: unknown) => void) => { listeners[type] = f; },
        setPointerCapture() {}, classList: { add() {}, remove() {} },
      };
      const cardRect = () => {
        const cw = size.w + 24, ch = size.h + 24;
        return { left: (view.stageW - cw) / 2 - view.left, top: (view.stageH - ch) / 2 - view.top, width: cw, height: ch };
      };
      const svg = {
        getAttribute: (name: string) => String(name === 'width' ? size.w : size.h),
        setAttribute: (name: string, v: string) => { if (name === 'width') size.w = Number(v); else size.h = Number(v); },
        getBoundingClientRect: () => { const r = cardRect(); return { left: r.left + 12, top: r.top + 12, width: size.w, height: size.h }; },
      };
      const card = { querySelector: () => svg, getBoundingClientRect: cardRect };
      const label = { textContent: '' };
      const buttons: Record<string, { onclick?: () => void }> = { in: {}, out: {}, fit: {} };
      const elements: Record<string, unknown> = { view, card, zoom: Object.assign(label, buttons.zoom = {}), ...buttons };
      const document = { getElementById: (id: string) => elements[id], addEventListener() {} };
      const html = diagramPageHtml({ svg: '<svg></svg>', title: 'T', nonce: 'n' });
      new Function('document', html.slice(html.indexOf('<script nonce="n">') + 18, html.lastIndexOf('</script>')))(document);
      return { view, svg, size, label, buttons, wheel: (x: number, y: number, deltaY: number) => listeners.wheel({ ctrlKey: true, deltaY, clientX: x, clientY: y, preventDefault() {} }) };
    }

    it('keeps the diagram\'s point under the pointer where it is', () => {
      const p = page(1000, 1000, 500, 500);
      p.buttons.in.onclick!(); p.buttons.in.onclick!(); p.buttons.in.onclick!();
      p.view.scrollLeft = 300; p.view.scrollTop = 300;
      const at = () => { const r = p.svg.getBoundingClientRect(); return [(200 - r.left) / r.width, (150 - r.top) / r.height]; };
      const before = at();
      p.wheel(200, 150, -100);
      const after = at();
      expect(after[0]).toBeCloseTo(before[0], 6);
      expect(after[1]).toBeCloseTo(before[1], 6);
    });

    it('never zooms in on Zoom Out, where the window grew', () => {
      const p = page(10000, 1000, 500, 500);
      const start = Number(p.label.textContent.replace('%', '')), width = p.size.w;
      p.view.clientWidth = 1000;
      p.buttons.out.onclick!();
      expect(p.size.w).toBeLessThanOrEqual(width);
      expect(Number(p.label.textContent.replace('%', ''))).toBeLessThanOrEqual(start);
    });
  });
});


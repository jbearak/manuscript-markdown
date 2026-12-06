import { describe, expect, it } from 'bun:test';
import JSZip from 'jszip';
import MarkdownIt from 'markdown-it';
import { inflateSync } from 'zlib';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { manuscriptMarkdownPlugin, type ManuscriptMarkdownIt } from '../preview/manuscript-markdown-plugin';
import { renderMermaid } from './index';
import { sceneToPng } from './raster';
import type { Scene } from './scene';
import { textWidth, withTypeface } from './text-metrics';
import { DEFAULT_TYPEFACE, diagramTypeface } from './typeface';

const FLOW = 'graph LR\n  A[Screened participants] --> B[Randomized]';
const SEQUENCE = 'sequenceDiagram\n  participant A as Screened participants\n  A->>B: A message long enough to set the spacing';
const svgOf = (source: string, font?: string) => {
  const r = renderMermaid(source, font);
  if (!r.ok) throw new Error(r.error);
  return r.diagram;
};

describe('diagram typeface', () => {
  it('is Calibri without a font, or with Calibri', () => {
    expect(diagramTypeface(undefined)).toBe(DEFAULT_TYPEFACE);
    expect(diagramTypeface('  ')).toBe(DEFAULT_TYPEFACE);
    expect(diagramTypeface('calibri')).toBe(DEFAULT_TYPEFACE);
    expect(svgOf(FLOW).svg).toBe(svgOf(FLOW, 'Calibri').svg);
  });

  it('measures a font a table has exactly, and any other with room to spare', () => {
    expect(diagramTypeface('Times New Roman')).toMatchObject({ family: 'Times New Roman, Liberation Serif, serif', slack: 1, raster: 'LiberationSerif' });
    expect(diagramTypeface('Arial')).toMatchObject({ family: 'Arial, Liberation Sans, sans-serif', slack: 1 });
    expect(diagramTypeface('Courier New')).toMatchObject({ raster: 'LiberationMono', slack: 1 });
    expect(diagramTypeface('Georgia')).toMatchObject({ family: 'Georgia, Liberation Serif, serif', raster: 'LiberationSerif' });
    expect(diagramTypeface('Georgia').slack).toBeGreaterThan(1);
    expect(diagramTypeface('Fira Code')).toMatchObject({ raster: 'LiberationMono' });
    expect(diagramTypeface('Verdana')).toMatchObject({ family: 'Verdana, Liberation Sans, Arial, sans-serif' });
    expect(diagramTypeface('Microsoft Sans Serif').family).toContain('sans-serif');
    // A name an object has a property of is a font like any other
    expect(diagramTypeface('constructor').family).toBe('constructor, Liberation Sans, Arial, sans-serif');
    // In quotes where a word starts with a digit, as CSS reads no name so
    expect(diagramTypeface('Example 2').family).toBe("'Example 2', Liberation Sans, Arial, sans-serif");
  });

  it('keeps a font name from breaking out of its attribute', () => {
    const { svg } = svgOf(FLOW, 'Evil" onload="x<script>\'');
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('onload="');
    expect(svg).toContain('font-family="\'Evil onload=xscript\', Liberation Sans, Arial, sans-serif"');
  });

  it('lays a diagram out for its font: wider boxes for a wider font, in both kinds', () => {
    for (const source of [FLOW, SEQUENCE]) {
      const calibri = svgOf(source), verdana = svgOf(source, 'Verdana'), times = svgOf(source, 'Times New Roman');
      expect(verdana.width).toBeGreaterThan(calibri.width);
      expect(times.svg).toContain('font-family="Times New Roman, Liberation Serif, serif"');
      // A PNG in the font's bundled face
      expect(sceneToPng(times.scene, 1).length).toBeGreaterThan(0);
    }
  });

  it('draws the frontmatter\'s diagram-font in Word, and reads it back, with a diagram or none', async () => {
    const md = '---\ndiagram-font: Georgia\n---\n\n```mermaid\n' + FLOW + '\n```\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    const zip = await JSZip.loadAsync(docx);
    const svg = await zip.file(Object.keys(zip.files).find(name => name.endsWith('.svg'))!)!.async('string');
    expect(svg).toContain('font-family="Georgia, Liberation Serif, serif"');
    expect((await convertDocx(docx)).markdown).toBe(md);
    const plain = '---\ndiagram-font: Georgia\n---\n\nText.\n';
    expect((await convertDocx((await convertMdToDocx(plain)).docx)).markdown).toBe(plain);
  });

  it('shows the frontmatter\'s diagram-font in the preview', () => {
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    md.manuscriptDiagrams = (s, font) => { const r = renderMermaid(s, font); return r.ok ? { ok: true, svg: r.diagram.svg, kind: r.diagram.kind } : r; };
    md.use(manuscriptMarkdownPlugin);
    const html = md.render('---\ndiagram-font: Times New Roman\n---\n\n```mermaid\n' + FLOW + '\n```\n');
    expect(html).toContain('font-family="Times New Roman, Liberation Serif, serif"');
  });

  it('shows the diagram-font in the preview where its text is parsed and drawn with environments of their own, as VS Code does', () => {
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    md.manuscriptDiagrams = (s, font) => { const r = renderMermaid(s, font); return r.ok ? { ok: true, svg: r.diagram.svg, kind: r.diagram.kind } : r; };
    md.use(manuscriptMarkdownPlugin);
    // And a diagram that's a figure
    const tokens = md.parse('---\ndiagram-font: Times New Roman\n---\n\n```mermaid\n' + FLOW + '\n```\n\n```mermaid\n%%| label: fig-x\n%%| fig-cap: X\n' + FLOW + '\n```\n', {});
    const html = md.renderer.render(tokens, md.options, {});
    expect(html).toContain('<figure');
    expect(html.match(/font-family="[^"]*"/g)).toEqual(['font-family="Times New Roman, Liberation Serif, serif"', 'font-family="Times New Roman, Liberation Serif, serif"']);
  });

  it('quotes a font name CSS doesn\'t read as words', () => {
    expect(diagramTypeface('Acme.Display').family).toBe("'Acme.Display', Liberation Sans, Arial, sans-serif");
    expect(diagramTypeface('Acme Display 2').family).toBe("'Acme Display 2', Liberation Sans, Arial, sans-serif");
    expect(diagramTypeface('Gill Sans MT').family).toBe('Gill Sans MT, Liberation Sans, Arial, sans-serif');
    expect(diagramTypeface('Gill Sans MT').family).not.toContain("'");
  });

  it('draws the PNG\'s text no wider than the font it was measured in, where its face is wider', () => {
    const typeface = diagramTypeface('Arial');
    const text = 't'.repeat(30);
    const measured = withTypeface(typeface, () => textWidth(text, 16));
    const scene: Scene = { width: Math.ceil(measured) + 60, height: 30, background: '#ffffff', typeface,
      shapes: [{ kind: 'text', x: 10, y: 15, lines: [text], size: 16, anchor: 'start', color: '#000000', lineHeight: 20 }] };
    const png = sceneToPng(scene, 1);
    const view = new DataView(png.buffer, png.byteOffset);
    const raw = inflateSync(png.subarray(41, 41 + view.getUint32(33)));
    const row = 1 + scene.width * 4;
    let right = 0;
    for (let y = 0; y < scene.height; y++) for (let x = 0; x < scene.width; x++) if (raw[y * row + 1 + x * 4] < 128) right = Math.max(right, x);
    expect(right).toBeGreaterThan(10 + measured / 2);
    expect(right).toBeLessThanOrEqual(10 + measured + 1);
  });
});

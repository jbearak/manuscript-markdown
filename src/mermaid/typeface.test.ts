import { describe, expect, it } from 'bun:test';
import JSZip from 'jszip';
import MarkdownIt from 'markdown-it';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { manuscriptMarkdownPlugin, type ManuscriptMarkdownIt } from '../preview/manuscript-markdown-plugin';
import { renderMermaid } from './index';
import { sceneToPng } from './raster';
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
    expect(svg).toContain('font-family="Evil onload=xscript, Liberation Sans, Arial, sans-serif"');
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
});

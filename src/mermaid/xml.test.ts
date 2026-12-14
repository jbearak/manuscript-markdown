import { describe, expect, it } from 'bun:test';
import { renderMermaid } from './index';

describe('a diagram\'s SVG', () => {
  it('holds no character XML can\'t in a font name a document gives', () => {
    // As the font of a diagram, from its document's frontmatter
    const result = renderMermaid('flowchart LR\n  A --> B', 'Evil\u0001"Font');
    if (!result.ok) throw new Error(result.error);
    const svg = result.diagram.svg;
    expect(svg).not.toContain('\u0001');
    expect(svg).toContain("font-family=\"'EvilFont'");
  });
});

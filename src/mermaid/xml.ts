// Escaping for the XML a diagram's SVG is written in, apart from the
// renderer so what import and export read and write eagerly (see source.ts)
// needs none of it: the renderer loads only when a diagram is drawn (see
// load.ts).

export function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, '&quot;');
}

// Characters XML 1.0 can't hold, which a diagram's text never needs
// eslint-disable-next-line no-control-regex
export const NON_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

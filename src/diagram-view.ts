// Open Diagram: a Mermaid diagram the preview draws, opened in a tab of its
// own, as export draws it, with zoom and pan. The preview offers it on the
// diagram's right-click menu (its data-vscode-context, which VS Code hands
// the command) and as a button, a link to the extension's URI handler, as
// the preview can't run a command from a link (command: links go to
// vscode.open). Both carry what the diagram is drawn from: its source, the
// frontmatter's diagram-font and a title. No vscode import, so the
// preview's parser, which the language server shares, can use it.

/** VS Code's own Mermaid extension, which draws a preview's mermaid fences
 *  with mermaid.js, in the color theme, from VS Code 1.121 */
export const BUILT_IN_MERMAID = 'vscode.mermaid-markdown-features';

/**
 * Whether the preview draws diagrams as export does, by the setting
 * manuscriptMarkdown.previewDiagrams: `vscode` (the default) leaves them to
 * VS Code's own renderer, `builtIn` says whether it's there and enabled,
 * and where it isn't, the preview draws them as exported.
 */
export function previewDrawsAsExported(setting: unknown, builtIn: boolean): boolean {
  return setting === 'asExported' || !builtIn;
}

/** What a diagram's tab draws */
export interface DiagramRequest {
  source: string;
  font?: string;
  /** The tab's title: the figure's, as `Figure 1`, or the diagram's kind */
  title: string;
}

/** `request` as a link's query value: JSON in base64url, which no URL
 *  decoding changes, as VS Code hands the handler its query decoded */
function encodeRequest(request: DiagramRequest): string {
  return Buffer.from(JSON.stringify(request), 'utf8').toString('base64url');
}

/** The link the preview's Open Diagram button goes to */
export function diagramLink(uriBase: string, request: DiagramRequest): string {
  return uriBase + '/diagram?d=' + encodeRequest(request);
}

/** The request of a link's query, as diagramLink wrote it, or undefined */
export function diagramRequestOf(query: string): DiagramRequest | undefined {
  const m = /(?:^|&)d=([A-Za-z0-9_-]+)(?:&|$)/.exec(query);
  if (!m) return undefined;
  return requestOf(safeJson(Buffer.from(m[1], 'base64url').toString('utf8')));
}

/** A request from a command's argument, as the preview's right-click menu
 *  hands it (its data-vscode-context), or undefined */
export function diagramRequestFromContext(arg: unknown): DiagramRequest | undefined {
  return requestOf(arg && typeof arg === 'object' ? (arg as { manuscriptDiagram?: unknown }).manuscriptDiagram : undefined);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function requestOf(value: unknown): DiagramRequest | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { source, font, title } = value as Record<string, unknown>;
  if (typeof source !== 'string' || typeof title !== 'string' || (font !== undefined && typeof font !== 'string')) return undefined;
  return { source, title, ...(font !== undefined ? { font } : {}) };
}

/** The right-click menu's context for a diagram in the preview, as an
 *  attribute's value (see the webview/context menu in package.json) */
export function diagramContext(request: DiagramRequest): string {
  // Without the webview's Cut, Copy and Paste, as VS Code's own diagrams
  return JSON.stringify({ webviewSection: 'manuscriptDiagram', preventDefaultContextMenuItems: true, manuscriptDiagram: request });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The tab's page: the diagram's SVG on its white ground, fitted to the
 * window (up to twice its size) when opened, with buttons to zoom out, to
 * 100%, in, and to fit; Ctrl or Cmd with the wheel, or a pinch, zooms at
 * the pointer, and dragging pans. `error` instead of `svg` where the
 * diagram doesn't draw.
 */
export function diagramPageHtml(options: { svg?: string; error?: string; title: string; nonce: string }): string {
  const { svg, error, title, nonce } = options;
  const csp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" + nonce + "';";
  return '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="' + csp + '">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>' + escapeHtml(title) + '</title>'
    + '<style>'
    + 'html, body { height: 100%; margin: 0; }'
    + 'body { background: var(--vscode-editor-background); color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }'
    + '#view { position: absolute; inset: 0; overflow: auto; cursor: grab; }'
    + '#view.panning { cursor: grabbing; }'
    + '#stage { display: flex; min-width: 100%; min-height: 100%; box-sizing: border-box; padding: 24px; }'
    + '#card { margin: auto; background: #ffffff; border-radius: 4px; padding: 12px; line-height: 0; }'
    + '#card svg { display: block; }'
    + '#bar { position: fixed; top: 10px; right: 14px; display: flex; gap: 4px; z-index: 1; padding: 4px; border-radius: 6px;'
    + ' background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-editorWidget-border, transparent); box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.3)); }'
    + '#bar button { min-width: 30px; height: 26px; padding: 0 8px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 4px;'
    + ' background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); font: inherit; cursor: pointer; }'
    + '#bar button:hover { background: var(--vscode-button-secondaryHoverBackground); }'
    + '#bar button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }'
    + '#zoom { min-width: 52px; }'
    + '.error { margin: 24px; color: var(--vscode-errorForeground); }'
    + '</style></head><body>'
    + (svg === undefined
      ? '<p class="error">Mermaid: ' + escapeHtml(error ?? 'The diagram can\'t be drawn') + '</p>'
      : '<div id="bar" role="toolbar" aria-label="Zoom">'
        + '<button id="out" title="Zoom Out" aria-label="Zoom out">&#8722;</button>'
        + '<button id="zoom" title="Actual Size" aria-label="Actual size">100%</button>'
        + '<button id="in" title="Zoom In" aria-label="Zoom in">+</button>'
        + '<button id="fit" title="Fit to Window" aria-label="Fit to window">Fit</button>'
        + '</div><div id="view"><div id="stage"><div id="card">' + svg + '</div></div></div>'
        + '<script nonce="' + nonce + '">' + ZOOM_SCRIPT + '</script>')
    + '</body></html>';
}

// The page's zoom and pan, by the SVG's width and height, which keep it
// sharp at any size
const ZOOM_SCRIPT = `(() => {
  const view = document.getElementById('view'), card = document.getElementById('card');
  const svg = card.querySelector('svg');
  const w = parseFloat(svg.getAttribute('width')), h = parseFloat(svg.getAttribute('height'));
  const label = document.getElementById('zoom');
  const MAX = 8, PAD = 24 * 2 + 12 * 2;
  let zoom = 1;
  const fit = () => Math.max(1e-4, Math.min((view.clientWidth - PAD) / w, (view.clientHeight - PAD) / h));
  const set = (z, cx, cy) => {
    // Down to 10%, or less where fitting a large diagram takes less; never
    // up on zooming out, where the window has grown since
    const floor = Math.min(0.1, fit());
    z = Math.min(MAX, Math.max(z, z < zoom ? Math.min(floor, zoom) : floor));
    // Keep the point of the diagram at (cx, cy) in the window where it is,
    // by the SVG's own box, not the card's padding, which doesn't scale
    const r = svg.getBoundingClientRect();
    const fx = cx === undefined ? 0.5 : (cx - r.left) / r.width, fy = cy === undefined ? 0.5 : (cy - r.top) / r.height;
    zoom = z;
    svg.setAttribute('width', String(w * z));
    svg.setAttribute('height', String(h * z));
    label.textContent = Math.round(z * 100) + '%';
    const after = svg.getBoundingClientRect();
    if (cx !== undefined) {
      view.scrollLeft += after.left + fx * after.width - cx;
      view.scrollTop += after.top + fy * after.height - cy;
    }
  };
  document.getElementById('in').onclick = () => set(zoom * 1.25);
  document.getElementById('out').onclick = () => set(zoom / 1.25);
  document.getElementById('zoom').onclick = () => set(1);
  document.getElementById('fit').onclick = () => set(fit());
  view.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    set(zoom * Math.exp(-e.deltaY * 0.0025), e.clientX, e.clientY);
  }, { passive: false });
  let drag;
  view.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, left: view.scrollLeft, top: view.scrollTop };
    view.setPointerCapture(e.pointerId);
    view.classList.add('panning');
  });
  view.addEventListener('pointermove', e => {
    if (!drag) return;
    view.scrollLeft = drag.left - (e.clientX - drag.x);
    view.scrollTop = drag.top - (e.clientY - drag.y);
  });
  const end = () => { drag = undefined; view.classList.remove('panning'); };
  view.addEventListener('pointerup', end);
  view.addEventListener('pointercancel', end);
  document.addEventListener('keydown', e => {
    if (e.key === '+' || e.key === '=') set(zoom * 1.25);
    else if (e.key === '-') set(zoom / 1.25);
    else if (e.key === '0') set(1);
  });
  set(Math.min(fit(), 2));
})();`;

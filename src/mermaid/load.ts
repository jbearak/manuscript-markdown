// The Mermaid renderer, loaded the first time a diagram is drawn rather
// than when the extension starts. In the bundles, esbuild.mjs turns this
// require of ./renderer into one of out/mermaid.js, built on its own; run
// from source (tests, the CLI), it's the module itself. What callers need
// before a diagram is drawn (info.ts, cell-options.ts, source.ts) they
// import directly: those modules don't reach the renderer.

import type * as Renderer from './renderer';

let renderer: typeof Renderer | undefined;

export function mermaidRenderer(): typeof Renderer {
  return renderer ??= require('./renderer') as typeof Renderer;
}

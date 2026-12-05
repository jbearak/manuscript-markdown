// Where the bundled PDF fonts' files are, in a module of its own that loads
// no font library, so a caller that only reads a face's file (the diagram
// rasterizer, which export loads) doesn't evaluate fontkit until it draws.

import { existsSync } from 'fs';
import * as path from 'path';
import { embeddedPdfFonts } from './embedded-fonts';

/** The path of a bundled face's file: the binary's, else the one beside the
 *  code */
export function bundledFontPath(fileName: string): string {
  const embedded = embeddedPdfFonts()?.bundledPdfFonts.get(fileName);
  if (embedded) return embedded;
  // src/pdf/fonts.ts → src/pdf-fonts; out/extension.js → out/pdf-fonts
  for (const dir of [path.join(__dirname, '..', 'pdf-fonts'), path.join(__dirname, 'pdf-fonts')]) {
    const candidate = path.join(dir, fileName);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('PDF export font missing: ' + fileName);
}

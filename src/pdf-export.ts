// PDF export: the .docx export builds, laid out as pages and drawn as a PDF
// (src/pdf/). Its pages break where Word's would: it reads the same page
// size, margins, styles and spacing Word does, and sets text in faces with
// Word's fonts' metrics (see src/pdf/fonts.ts). No other program is needed.
//
// LibreOffice, which lays a .docx out much as Word does, is the yardstick
// for page counts in tests (scripts/pdf-page-parity.ts); it is not used here.
//
// A bundle of its own, out/pdf.js, which export requires the first time a
// PDF is asked for (see `lazy` in esbuild.mjs): import it only that way.

import type { MdToDocxResult } from './md-to-docx';
import { useNativeDeflate } from './native-deflate';
import { readDocx } from './pdf/docx-model';
import { renderPdf } from './pdf/layout';

export interface PdfResult {
  pdf: Uint8Array;
  /** Fonts the document asks for that the PDF draws in another face */
  warnings: string[];
}

/** The PDF of `docx`, laid out as Word lays it out. Of a .docx made for a
 *  PDF, give the `latePictures` made with it: without them, a diagram whose
 *  SVG the PDF can't draw whole is drawn in part, with a warning. With
 *  `acceptChanges`, it shows the paper with its tracked changes accepted:
 *  make the .docx with it too, for its notes (see MdToDocxOptions). */
export async function convertDocxToPdf(docx: Uint8Array, latePictures?: MdToDocxResult['latePictures'], acceptChanges = false): Promise<PdfResult> {
  useNativeDeflate();
  return renderPdf(await readDocx(docx, latePictures, acceptChanges));
}

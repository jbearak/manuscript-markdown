// The CLI binary's bundled PDF fonts. A module of its own, with no imports, so
// the binary's entry can register where the fonts are without evaluating the
// PDF renderer (pdf-lib, fontkit) or the font assets at startup: they load
// when a PDF is made or --licenses prints the notices (see fonts.ts).

export interface EmbeddedPdfFonts {
  /** Face file names → where the binary holds them */
  bundledPdfFonts: Map<string, string>;
  /** The licenses of the faces, and the project's NOTICE */
  bundledNotices: string[];
}

let load: (() => EmbeddedPdfFonts) | undefined;
let loaded: EmbeddedPdfFonts | undefined;

/** The binary registers a loader that is called on first use, not at startup */
export function registerBundledPdfFonts(loader: () => EmbeddedPdfFonts): void {
  load = loader;
  loaded = undefined;
}

/** The binary's fonts, or undefined outside the binary */
export function embeddedPdfFonts(): EmbeddedPdfFonts | undefined {
  if (!loaded && load) loaded = load();
  return loaded;
}

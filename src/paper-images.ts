// The image files a paper's text names, as Word and HTML export both read
// them: which one a path names, whether the paper may show it (see
// project-files.ts), and what's in it. Each gives a warning in its place
// where the image isn't embedded.

import { dirname, resolve } from 'path';
import type { EmbedResolver } from './embed-preprocess';
import { hasImageSignature, IMAGE_WARNINGS, isSupportedImageFormat } from './image-utils';
import { isForeignNetworkPath } from './network-path';
import { readRegularFileSync } from './regular-file';

/** The bytes of one image file export embeds */
const MAX_IMAGE_FILE_BYTES = 64 * 1_048_576;

export interface PaperImageOptions {
  /** The paper's folder, by default documentPath's */
  sourceDir?: string;
  documentPath?: string;
  embedResolver?: EmbedResolver;
}

/** The file the image path `src` names and its extension, or a warning */
export function imageFileOf(src: string, options: PaperImageOptions | undefined): { absPath: string; ext: string } | string {
  // Detect unsupported URL/data URI sources
  if (/^(https?:|data:)/i.test(src)) {
    return 'Image "' + src.slice(0, 80) + '" is a URL or data URI; only local file paths are supported';
  }
  const srcBase = src.split('?')[0].split('#')[0];
  const ext = srcBase.split('.').pop()?.toLowerCase() || '';
  if (!isSupportedImageFormat(ext)) {
    return IMAGE_WARNINGS.unsupportedFormat(ext, src);
  }
  // Resolve file path
  const sourceDir = options?.sourceDir ?? (options?.documentPath && dirname(options.documentPath));
  const absPath = sourceDir ? resolve(sourceDir, src) : resolve(src);
  // Not a picture on another machine, whose read would connect to it
  if (isForeignNetworkPath(absPath, sourceDir)) {
    return 'Image "' + src.slice(0, 80) + '" is on another machine; only local files are embedded';
  }
  // Nor one outside the paper's project (see project-files.ts)
  const project = options?.embedResolver?.project;
  if (project && !project.has(absPath, options.documentPath ?? resolve(sourceDir ?? '', 'paper.md'))) {
    return 'Image "' + src.slice(0, 80) + '" is outside the project, so it wasn\'t embedded. ' + project.hint;
  }
  return { absPath, ext };
}

/** The image file at `absPath`, which `src` names, or a warning where it
 *  can't be read, is no image, or is larger than MAX_IMAGE_FILE_BYTES or
 *  the `left` the document's images may still take */
export function readImageFile(src: string, absPath: string, left: number): Uint8Array | string {
  const maxBytes = Math.min(MAX_IMAGE_FILE_BYTES, left);
  let data: Uint8Array;
  try {
    data = new Uint8Array(readRegularFileSync(absPath, maxBytes));
  } catch (err: unknown) {
    const errorCode = err && typeof err === 'object' && 'code' in err ? err.code : undefined;
    if (errorCode === 'EFBIG') return IMAGE_WARNINGS.tooLarge(src, maxBytes);
    const candidateMessage = err && typeof err === 'object' && 'message' in err ? err.message : undefined;
    const errorMessage = typeof candidateMessage === 'string' && candidateMessage ? candidateMessage : String(err);
    return errorCode === 'ENOENT' ? IMAGE_WARNINGS.notFound(src) : IMAGE_WARNINGS.readError(src, errorMessage);
  }
  return hasImageSignature(data) ? data : IMAGE_WARNINGS.notAnImage(src);
}

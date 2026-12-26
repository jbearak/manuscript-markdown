// Image utility functions for image-roundtrip feature
import { XMLValidator } from 'fast-xml-parser';

export const EMU_PER_PIXEL = 9525;

export const SUPPORTED_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg']);

export const IMAGE_CONTENT_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml'
};

export function emuToPixels(emu: number): number {
  return Math.round(emu / EMU_PER_PIXEL);
}

export function pixelsToEmu(px: number): number {
  return Math.round(px * EMU_PER_PIXEL);
}

export function parseImageDimension(value: string): number | undefined {
  const match = value.trim().match(/^(\d+(?:\.\d+)?|\.\d+)\s*(px|in|cm|mm|pt|pc)?$/i);
  if (!match) return undefined;

  const num = parseFloat(match[1]);
  if (!isFinite(num) || num <= 0) return undefined;

  const unit = (match[2] || 'px').toLowerCase();
  switch (unit) {
    case 'px': return Math.round(num);
    case 'in': return Math.round(num * 96);
    case 'cm': return Math.round(num * 96 / 2.54);
    case 'mm': return Math.round(num * 96 / 25.4);
    case 'pt': return Math.round(num * 96 / 72);
    case 'pc': return Math.round(num * 96 / 6);
    default: return undefined;
  }
}

export function isSupportedImageFormat(ext: string): boolean {
  return SUPPORTED_IMAGE_EXTENSIONS.has(ext.toLowerCase());
}

export function getImageContentType(ext: string): string | undefined {
  return IMAGE_CONTENT_TYPES[ext.toLowerCase()];
}

/** Whether `data` is a PNG, JPEG, GIF or SVG image, as a file must be
 *  before export copies it into the .docx: an image path, or a symlink a
 *  repository holds, can name any file, as a key or a password store. Of
 *  any of these formats, whatever its name says, as a picture Word named
 *  .jpg can hold a PNG */
export function hasImageSignature(data: Uint8Array): boolean {
  return imageSignature(data) !== undefined;
}

function imageSignature(data: Uint8Array): 'png' | 'jpg' | 'gif' | 'svg' | undefined {
  const starts = (...bytes: number[]) => data.length >= bytes.length && bytes.every((b, i) => data[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (starts(0xff, 0xd8, 0xff)) return 'jpg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'gif';
  if (SVG_ROOT_RE.test(new TextDecoder().decode(data.subarray(0, 65536)))) return 'svg';
}

/** A paste can end short. Before taking its data out of the paper, follow
 *  the file's structure to its end, without decoding any pixels. There can be
 *  more after it, as the second picture of a phone's HDR photo. */
export function pastedImageFormat(data: Buffer): string | undefined {
  const format = imageSignature(data);
  if (format === 'png') {
    let pixels = false;
    for (let i = 8; i + 12 <= data.length;) {
      const size = data.readUInt32BE(i), type = data.toString('latin1', i + 4, i + 8);
      if (i === 8 && (type !== 'IHDR' || size !== 13)) return undefined;
      i += 12 + size; // length, type, contents and checksum
      if (type === 'IDAT' && size) pixels = true;
      if (type === 'IEND') return pixels && !size && i <= data.length ? format : undefined;
    }
  } else if (format === 'jpg') {
    // Skip each segment, as a thumbnail in one can have its own end marker.
    let frame = false, scan = false;
    for (let i = 2; i < data.length;) {
      if (scan) i = data.indexOf(0xff, i);
      if (data[i] !== 0xff) return undefined;
      while (data[i] === 0xff) i++;
      const marker = data[i++];
      if (marker === 0xd9) return frame && scan ? format : undefined;
      if (marker === 0 || marker === 1 || marker >= 0xd0 && marker <= 0xd7) continue;
      const size = i + 2 <= data.length ? data.readUInt16BE(i) : 0;
      const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
      // A frame or a scan of one component, at least
      if (size < (isFrame ? 11 : marker === 0xda ? 8 : 2)) return undefined;
      if (isFrame) frame = true;
      if (marker === 0xda) scan = true;
      i += size;
    }
  } else if (format === 'gif') {
    if (!/^GIF8[79]a$/.test(data.toString('latin1', 0, 6))) return undefined;
    const palette = (flags: number) => flags & 128 ? 6 << (flags & 7) : 0;
    let frame = false;
    for (let i = 13 + palette(data[10]); i < data.length;) {
      const block = data[i++];
      if (block === 0x3b) return frame ? format : undefined;
      if (block === 0x21) i++; // extension label
      else if (block === 0x2c) {
        i += 9 + palette(data[i + 8]) + 1; // descriptor, local palette, code size
        if (data[i]) frame = true;
      } else return undefined;
      while (data[i]) i += 1 + data[i]; // sub-blocks, each with its length
      i++;
    }
  } else if (format === 'svg') {
    const xml = data.toString('utf8').trimEnd();
    if (xml.endsWith('>') && XMLValidator.validate(xml) === true) return format;
  }
}

// An <svg root element, or one with a prefix, as <svg:svg, after what can
// come before it: a byte order mark, the XML declaration, comments,
// processing instructions and a doctype,
// whose internal subset can hold a >, and a ] or a quote in a comment.
// Each ends at its first terminator, which none can match past, so no
// markup between can be skipped; and no two parts match the same text, so
// a long prefix takes linear time
const SVG_ROOT_RE = /^\uFEFF?\s*(?:<\?(?:[^?]|\?(?!>))*\?>\s*|<!--(?:[^-]|-(?!->))*-->\s*|<!DOCTYPE[^[>]*(?:\[(?:<!--(?:[^-]|-(?!->))*-->|<\?(?:[^?]|\?(?!>))*\?>|<(?!!--|\?)|"[^"]*"|'[^']*'|[^\]"'<])*\][ \t\r\n]*)?>\s*)*<(?:[A-Za-z_][\w.-]*:)?svg[\s>/]/i;

export function readImageDimensions(data: Uint8Array, format: string): { width: number; height: number } | null {
  const fmt = format.toLowerCase();
  
  if (fmt === 'png') {
    if (data.length < 24) return null;
    const width = ((data[16] << 24) | (data[17] << 16) | (data[18] << 8) | data[19]) >>> 0;
    const height = ((data[20] << 24) | (data[21] << 16) | (data[22] << 8) | data[23]) >>> 0;
    if (width === 0 || height === 0) return null;
    return { width, height };
  }
  
  if (fmt === 'jpeg' || fmt === 'jpg') {
    // Walk JPEG markers properly, skipping each marker's payload by reading
    // its 2-byte length, to avoid matching SOF inside EXIF thumbnail data.
    let i = 0;
    while (i < data.length - 1) {
      if (data[i] !== 0xFF) { i++; continue; }
      const marker = data[i + 1];
      // SOF0 or SOF2 — read dimensions
      if (marker === 0xC0 || marker === 0xC2) {
        if (i + 8 < data.length) {
          const height = (data[i + 5] << 8) | data[i + 6];
          const width = (data[i + 7] << 8) | data[i + 8];
          return { width, height };
        }
        return null;
      }
      // Markers without a payload: SOI (D8), EOI (D9), RST0-RST7 (D0-D7), TEM (01), stuffed byte (00)
      if (marker === 0xD8 || marker === 0xD9 || marker === 0x00 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
        i += 2;
        continue;
      }
      // All other markers: read 2-byte big-endian length and skip payload
      if (i + 3 < data.length) {
        const len = (data[i + 2] << 8) | data[i + 3];
        i += 2 + len;
      } else {
        break;
      }
    }
    return null;
  }
  
  if (fmt === 'gif') {
    if (data.length < 10) return null;
    const width = data[6] | (data[7] << 8);
    const height = data[8] | (data[9] << 8);
    if (width === 0 || height === 0) return null;
    return { width, height };
  }
  
  if (fmt === 'svg') {
    const text = new TextDecoder().decode(data);
    // What /<svg[^>]*>/ matches, found with indexOf, as that regex, tried
    // from each <svg with no > after it, took quadratic time
    const tagStart = text.indexOf('<svg');
    const tagEnd = tagStart === -1 ? -1 : text.indexOf('>', tagStart + 4);
    if (tagEnd === -1) return null;
    
    const svgTag = text.slice(tagStart, tagEnd + 1);
    const widthMatch = svgTag.match(/width\s*=\s*["']([^"']+)["']/);
    const heightMatch = svgTag.match(/height\s*=\s*["']([^"']+)["']/);
    
    if (widthMatch && heightMatch) {
      const width = parseUnit(widthMatch[1]);
      const height = parseUnit(heightMatch[1]);
      if (width && height) return { width, height };
    }
    
    const viewBoxMatch = svgTag.match(/viewBox\s*=\s*["']([^"']+)["']/);
    if (viewBoxMatch) {
      const values = viewBoxMatch[1].split(/[\s,]+/).map(Number);
      if (values.length === 4 && values[2] > 0 && values[3] > 0 && !isNaN(values[2]) && !isNaN(values[3])) {
        return { width: values[2], height: values[3] };
      }
    }
    
    return null;
  }
  
  return null;
}

function parseUnit(value: string): number | null {
  const parsed = parseImageDimension(value);
  return parsed !== undefined ? parsed : null;
}

export function computeMissingDimension(
  explicit: { width?: number; height?: number },
  intrinsic: { width: number; height: number }
): { width: number; height: number } {
  if (explicit.width && explicit.height) {
    return { width: explicit.width, height: explicit.height };
  }
  
  if (explicit.width && intrinsic.width > 0) {
    const height = Math.round(explicit.width * intrinsic.height / intrinsic.width);
    return { width: explicit.width, height };
  }

  if (explicit.height && intrinsic.height > 0) {
    const width = Math.round(explicit.height * intrinsic.width / intrinsic.height);
    return { width, height: explicit.height };
  }
  
  return intrinsic;
}

/** Whether a part of `path` between its slashes starts or ends with a space
 *  of any kind, which Markdown drops at the path's start and end */
export function hasEdgeSpace(path: string): boolean {
  return path.split(/[\\/]/).some(part => part.trim() !== part);
}

/** The name Word gives an image (`docPrName`) where it ends with a format's
 *  extension after a name, as export reads the file's format from it, or
 *  else its media file's name: a name of the extension alone, as png, has
 *  none */
export function resolveImageFilename(docPrName: string | undefined, mediaFilename: string): string {
  // The media's name, from the document's relationship, by the same rule as
  // its docPr name's last segment below, or else image and its extension
  if (/[:\\%&]/.test(mediaFilename) || hasEdgeSpace(mediaFilename)) mediaFilename = 'image' + mediaFilename.slice(mediaFilename.lastIndexOf('.'));
  if (!docPrName) return mediaFilename;
  // A path in the document's folder, as export writes one, or else its last
  // segment, and none with a colon, as a scheme's or a drive's: a document's
  // name for an image, as https://e.com/x.png, ../../x.png or /etc/x.png, is
  // written in the Markdown as the image's path, which the preview would
  // fetch or export read. Nor any with a % or an &, which export reads as
  // an escape or a character reference, as %2E%2E/x.png for ../x.png. Nor one
  // with a space at an edge, which Markdown drops, as ` ./../x.png`.
  const inFolder = !hasEdgeSpace(docPrName) && !/[:\\%&]/.test(docPrName) && !docPrName.startsWith('/') && !docPrName.split('/').includes('..');
  const name = inFolder ? docPrName : docPrName.slice(Math.max(docPrName.lastIndexOf('/'), docPrName.lastIndexOf('\\')) + 1);
  if (/[:%&]/.test(name) || hasEdgeSpace(name)) return mediaFilename;

  const dot = name.lastIndexOf('.');
  if (dot > 0 && isSupportedImageFormat(name.slice(dot + 1).toLowerCase())) {
    return name;
  }
  
  return mediaFilename;
}

export const IMAGE_WARNINGS = {
  notFound: (path: string): string => 'Image not found: ' + path,
  notAnImage: (path: string): string => 'Not embedded, as it is not a PNG, JPEG, GIF or SVG image: ' + path,
  tooLarge: (path: string, maxBytes: number): string => 'Not embedded, as it is larger than the ' + Math.floor(maxBytes / 1_048_576) + ' MB left for images: ' + path,
  unsupportedFormat: (ext: string, path: string): string => 'Unsupported image format (' + ext + ') for: ' + path,
  readError: (path: string, error: string): string => 'Error reading dimensions for ' + path + ': ' + error,
  missingMedia: (rId: string, target: string): string => 'Relationship ' + rId + ' points to missing media: ' + target,
  defaultDimensions: (path: string): string => 'Could not read dimensions for ' + path + '; using default (100x100)'
};

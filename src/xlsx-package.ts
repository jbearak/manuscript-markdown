// A workbook's parts, read one at a time from its zip archive, and the
// relationships that name them, adapted from Table Viewer
// (https://github.com/jbearak/table-viewer, GPL-3.0), src/zip-package.ts
// and src/ooxml-relationships.ts. SheetJS inflates every part of an archive
// before it reads any, and keeps them all.
import * as zlib from 'zlib';
import { XmlCursor } from './xlsx-xml';

const LOCAL_HEADER = 0x04034b50, CENTRAL_HEADER = 0x02014b50, END_OF_DIRECTORY = 0x06054b50;
/** The most bytes a byte of deflated data inflates to */
const MAX_DEFLATE_RATIO = 1032;

/** What a part's name is looked up by: OPC compares part names without
 *  regard to case, and some writers put a \ for a / */
const partKey = (name: string) => name.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();

export interface Relationship { type: string; target: string }

/**
 * A zip archive's parts. The archive's directory is read once; a part is
 * inflated only when it's asked for, and not kept. What an archive says of
 * itself may be false: a part's bytes are counted as they're inflated, each
 * time it's read, up to `most` in all, so neither a size it declares nor
 * two names of one part get past that. Only the last part read, read
 * `again`, is counted once, as its first bytes are let go.
 */
export class XlsxPackage {
  private readonly view: DataView;
  private readonly bytes: Buffer;
  /** Each part's header's place in the directory, by its name (see partKey) */
  private readonly headers = new Map<string, number>();
  /** The bytes counted of the last part read */
  private lastRead = 0;

  constructor(data: Uint8Array, private left: number) {
    const bytes = this.bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const end = bytes.lastIndexOf('PK\x05\x06', undefined, 'latin1');
    if (end < 0 || this.u32(end) !== END_OF_DIRECTORY) throw unreadable();
    let at = this.u32(end + 16);
    for (let count = this.u16(end + 8); count > 0; count--) {
      if (this.u32(at) !== CENTRAL_HEADER) throw unreadable();
      const nameEnd = at + 46 + this.u16(at + 28);
      const key = partKey(bytes.toString('utf8', at + 46, nameEnd));
      // The first of two parts of one name, as SheetJS reads
      if (!this.headers.has(key)) this.headers.set(key, at);
      at = nameEnd + this.u16(at + 30) + this.u16(at + 32);
    }
  }

  has(name: string): boolean {
    return this.headers.has(partKey(name));
  }

  /** A part's XML, in UTF-8, undefined of a part there's none of */
  read(name: string, again = false): Buffer | undefined {
    const header = this.headers.get(partKey(name));
    if (header === undefined) return undefined;
    if (again) this.left += this.lastRead;
    const { left } = this;
    const part = this.inflate(header);
    this.lastRead = left - this.left;
    return asUtf8(part);
  }

  /** The relationships of a part, by their ids, their targets as part names */
  relationships(part: string): Map<string, Relationship> {
    const folder = part.slice(0, part.lastIndexOf('/') + 1);
    const found = new Map<string, Relationship>();
    const xml = this.read(folder + '_rels/' + part.slice(folder.length) + '.rels');
    if (!xml) return found;
    const cursor = new XmlCursor(xml);
    while (cursor.next()) {
      if (cursor.closing || !cursor.is('Relationship')) continue;
      let id = '', type = '', target = '';
      while (cursor.nextAttribute()) {
        if (cursor.attributeIs('Id')) id = cursor.value();
        else if (cursor.attributeIs('Type')) type = cursor.value();
        else if (cursor.attributeIs('Target')) target = cursor.value();
      }
      found.set(id, { type, target: this.targetOf(folder, target) });
    }
    return found;
  }

  /** The part a relationship of one in `folder` names: relative to it, or
   *  to the archive, as some writers have it, and with %20 for a space */
  private targetOf(folder: string, target: string): string {
    const written = [resolvePath(folder, target), resolvePath('', target)];
    let names = written;
    try {
      names = [...written, ...written.map(decodeURIComponent)];
    } catch { /* a % of its own */ }
    return names.find(name => this.has(name)) ?? names[0];
  }

  private inflate(header: number): Buffer {
    const { bytes } = this;
    let compressed = this.u32(header + 20);
    let size = this.u32(header + 24);
    let local = this.u32(header + 42);
    // Each of these past 32 bits is in the ZIP64 field, in this order
    const extraFrom = header + 46 + this.u16(header + 28);
    const extraTo = extraFrom + this.u16(header + 30);
    for (let at = extraFrom; at + 4 <= extraTo; at += 4 + this.u16(at + 2)) {
      if (this.u16(at) !== 1) continue;
      let field = at + 4;
      const next = () => {
        const value = this.u32(field) + this.u32(field + 4) * 2 ** 32;
        field += 8;
        return value;
      };
      if (size === 0xffffffff) size = next();
      if (compressed === 0xffffffff) compressed = next();
      if (local === 0xffffffff) local = next();
      break;
    }
    if (this.u32(local) !== LOCAL_HEADER) throw unreadable();
    if ((this.u16(header + 8) | this.u16(local + 6)) & 0x2041) throw new Error('Unsupported ZIP encryption');
    const method = this.u16(local + 8);
    const start = local + 30 + this.u16(local + 26) + this.u16(local + 28);
    if (start > bytes.length) throw unreadable();
    if (method === 0) {
      const part = bytes.subarray(start, start + compressed);
      if (part.length > this.left) throw tooLarge();
      this.left -= part.length;
      return part;
    }
    if (method !== 8) throw new Error('Unsupported ZIP Compression method ' + method);
    // Into one array of the size declared and a byte, as zlib ends where one
    // isn't filled, and joins two, but no larger than the data could fill
    const chunkSize = Math.max(65536, Math.min(size, compressed * MAX_DEFLATE_RATIO, this.left) + 1);
    let part: Buffer;
    try {
      // To the archive's end, as the data says where it ends, and the size
      // it declares may not
      part = zlib.inflateRawSync(bytes.subarray(start), { chunkSize, maxOutputLength: this.left + 1 });
    } catch (e) {
      throw e instanceof RangeError ? tooLarge() : unreadable();
    }
    if (part.length > this.left) throw tooLarge();
    this.left -= part.length;
    return part;
  }

  private u16(at: number): number {
    if (at + 2 > this.view.byteLength) throw unreadable();
    return this.view.getUint16(at, true);
  }

  private u32(at: number): number {
    if (at + 4 > this.view.byteLength) throw unreadable();
    return this.view.getUint32(at, true);
  }
}

const unreadable = () => new Error('The workbook is not a readable archive');
const tooLarge = () => new Error('The workbook is too large once decompressed');

/** A target from a part in `folder`, which ends with a /, or is '' */
function resolvePath(folder: string, target: string): string {
  const path = target.replace(/\\/g, '/');
  const steps: string[] = [];
  for (const step of (path.startsWith('/') ? path : folder + path).split('/')) {
    if (step === '..') steps.pop();
    else if (step && step !== '.') steps.push(step);
  }
  return steps.join('/');
}

/** A part's XML in UTF-8, from UTF-16 where its byte order mark, or its
 *  first <, says so */
function asUtf8(bytes: Buffer): Buffer {
  const marked = bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0xfe && bytes[1] === 0xff;
  const bigEndian = bytes[0] === 0xfe || bytes[0] === 0 && bytes[1] === 0x3c;
  if (!marked && !bigEndian && !(bytes[0] === 0x3c && bytes[1] === 0)) return bytes;
  const even = bytes.subarray(marked ? 2 : 0, bytes.length & ~1);
  return Buffer.from((bigEndian ? Buffer.from(even).swap16() : even).toString('utf16le'), 'utf8');
}

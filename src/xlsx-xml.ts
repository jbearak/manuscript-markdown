// A cursor over the XML of a workbook's parts, by its bytes, adapted from
// Table Viewer (https://github.com/jbearak/table-viewer, GPL-3.0),
// src/ooxml-worksheet-scan.ts and src/ooxml-xml.ts. Where Table Viewer
// makes an object for each row and reference, this moves one cursor from
// tag to tag, so a sheet of a million cells is read without an object for
// each. Its rules are the same: a tag in a comment, a CDATA section or a
// processing instruction isn't one, a > in a quoted attribute doesn't end
// its tag, a name's prefix is ignored, and an entity is what it stands for.
// It goes forward only, so malformed XML takes no longer than any other.

const SPACE = 0x20, BANG = 0x21, QUOTE = 0x22, AMPERSAND = 0x26, APOSTROPHE = 0x27, SLASH = 0x2f;
const COLON = 0x3a, LESS = 0x3c, EQUALS = 0x3d, GREATER = 0x3e, QUESTION = 0x3f, OPEN_BRACKET = 0x5b;

/** Powers of ten a double holds exactly */
const POWERS = [1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22];

/** Text with its entities as the characters they stand for, in one pass,
 *  so `&amp;lt;` is `&lt;`; one that stands for none is left as it is */
function withoutEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:lt|gt|quot|apos|amp|#(?:x([0-9a-f]+)|(\d+)));/gi, (whole, hex?: string, decimal?: string) => {
    switch (whole) {
      case '&lt;': return '<';
      case '&gt;': return '>';
      case '&quot;': return '"';
      case '&apos;': return '\'';
      case '&amp;': return '&';
    }
    const code = hex !== undefined ? parseInt(hex, 16) : Number(decimal);
    return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** A string of a workbook as it's shown: the characters written _xHHHH_,
 *  as _x000D_ is a carriage return, and each CR LF a line feed */
export function xstring(text: string): string {
  if (text.includes('_x') || text.includes('_X')) text = text.replace(/_x([0-9a-f]{4})_/gi, (_match, code: string) => String.fromCharCode(parseInt(code, 16)));
  return text.includes('\r\n') ? text.replace(/\r\n/g, '\n') : text;
}

/** The number a decimal's text at [from, to) starts with, as parseFloat
 *  reads it, NaN of none */
export function parseNumber(bytes: Buffer, from: number, to: number): number {
  let at = from;
  const negative = bytes[at] === 0x2d;
  if (negative) at++;
  // Up to 2^53, a whole number times or over a power of ten up to 10^22 is
  // one rounding of two exact doubles, so what parseFloat gives
  let digits = 0, scale = 0, any = false, exact = true;
  for (let point = false; at < to; at++) {
    const digit = bytes[at] - 0x30;
    if (digit >= 0 && digit <= 9) {
      if (digits > 900719925474098) { exact = false; break; }
      digits = digits * 10 + digit;
      any = true;
      if (point) scale--;
    } else if (digit === -2 && !point) point = true;
    else break;
  }
  if (exact && any && at < to && (bytes[at] | 0x20) === 0x65) {
    let exponent = 0;
    const minus = bytes[++at] === 0x2d;
    if (minus || bytes[at] === 0x2b) at++;
    const start = at;
    for (; at < to && bytes[at] >= 0x30 && bytes[at] <= 0x39; at++) exponent = Math.min(9999, exponent * 10 + bytes[at] - 0x30);
    if (at === start) exact = false;
    scale += minus ? -exponent : exponent;
  }
  if (!exact || !any || at !== to || scale < -22 || scale > 22) return parseFloat(bytes.toString('latin1', from, to));
  const value = scale < 0 ? digits / POWERS[-scale] : digits * POWERS[scale];
  return negative ? -value : value;
}

/** Moves through a part's tags in order */
export class XmlCursor {
  /** Whether the tag is an end tag, or an element's only one, as `<v/>` */
  closing = false;
  empty = false;
  /** Where the attribute's value or the text last read is (see
   *  nextAttribute and readText) */
  valueStart = 0;
  valueEnd = 0;
  private nameStart = 0;
  private nameEnd = 0;
  private attributeStart = 0;
  private attributeEnd = 0;
  /** Past the tag's > */
  private tagEnd = 0;
  private attributeAt = 0;
  private prefixed = false;
  /** The text last read, where it isn't the bytes at its place: in more
   *  than one piece, or with a CDATA section */
  private pieces: string | undefined;
  private at = 0;

  constructor(readonly bytes: Buffer) {}

  /** To the next tag, false past the last */
  next(): boolean {
    const { bytes } = this;
    const end = bytes.length;
    let at = this.at;
    for (;;) {
      while (at < end && bytes[at] !== LESS) at++;
      if (at >= end) break;
      const first = bytes[at + 1];
      if (first === BANG || first === QUESTION) {
        at = this.pastMarkup(at);
        continue;
      }
      this.closing = first === SLASH;
      let i = at + (this.closing ? 2 : 1);
      this.nameStart = i;
      for (; i < end; i++) {
        const c = bytes[i];
        if (c === COLON) this.nameStart = i + 1;
        else if (c <= SPACE || c === GREATER || c === SLASH) break;
      }
      this.nameEnd = this.attributeAt = i;
      let quote = 0;
      for (; i < end; i++) {
        const c = bytes[i];
        if (quote) {
          if (c === quote) quote = 0;
        } else if (c === GREATER) break;
        else if (c === QUOTE || c === APOSTROPHE) quote = c;
      }
      if (i >= end) break;
      this.empty = bytes[i - 1] === SLASH && !this.closing;
      this.at = this.tagEnd = i + 1;
      return true;
    }
    this.at = end;
    return false;
  }

  /** Whether the tag's name, without a prefix, is `name` */
  is(name: string): boolean {
    return this.named(this.nameStart, this.nameEnd, name);
  }

  /** To the tag's next attribute, false past the last */
  nextAttribute(): boolean {
    const { bytes } = this;
    const end = this.tagEnd - 1;
    let i = this.attributeAt;
    for (;;) {
      while (i < end && (bytes[i] <= SPACE || bytes[i] === SLASH)) i++;
      if (i >= end) break;
      this.attributeStart = i;
      this.prefixed = false;
      for (; i < end; i++) {
        const c = bytes[i];
        if (c === COLON) {
          this.attributeStart = i + 1;
          this.prefixed = true;
        } else if (c <= SPACE || c === EQUALS) break;
      }
      this.attributeEnd = i;
      while (i < end && bytes[i] <= SPACE) i++;
      if (bytes[i] !== EQUALS) continue;
      i++;
      while (i < end && bytes[i] <= SPACE) i++;
      const quote = bytes[i];
      if (quote === QUOTE || quote === APOSTROPHE) {
        this.valueStart = ++i;
        while (i < end && bytes[i] !== quote) i++;
        this.valueEnd = i++;
      } else {
        this.valueStart = i;
        while (i < end && bytes[i] > SPACE) i++;
        this.valueEnd = i;
      }
      this.pieces = undefined;
      this.attributeAt = i;
      return true;
    }
    this.attributeAt = end;
    return false;
  }

  /** Whether the attribute is `name`, with a prefix, as `r:id`, or without */
  attributeIs(name: string, prefixed = false): boolean {
    return this.prefixed === prefixed && this.named(this.attributeStart, this.attributeEnd, name);
  }

  /** The value of the tag's attribute `name`, past the last one read */
  attribute(name: string): string | undefined {
    let value: string | undefined;
    while (this.nextAttribute()) if (this.attributeIs(name)) value = this.value();
    return value;
  }

  /** To the end tag of the element whose start tag this is at, its text
   *  read, as value() and number() give it: its characters, without
   *  comments or the tags in it, and a CDATA section's as they're written */
  readText(): void {
    this.pieces = undefined;
    this.valueStart = this.valueEnd = this.tagEnd;
    if (this.empty) return;
    const { bytes } = this;
    const end = bytes.length;
    let at = this.tagEnd;
    while (at < end && bytes[at] !== LESS) at++;
    this.valueEnd = at;
    if (at < end && bytes[at + 1] === SLASH) {
      this.at = at;
      return;
    }
    let pieces = withoutEntities(bytes.toString('utf8', this.tagEnd, at));
    while (at < end && bytes[at + 1] !== SLASH) {
      if (bytes[at + 1] === BANG && bytes[at + 2] === OPEN_BRACKET) {
        const close = bytes.indexOf(']]>', at);
        pieces += bytes.toString('utf8', Math.min(at + 9, end), close < 0 ? end : close);
        at = close < 0 ? end : close + 3;
      } else if (bytes[at + 1] === BANG || bytes[at + 1] === QUESTION) at = this.pastMarkup(at);
      else {
        this.at = at;
        at = this.next() ? this.at : end;
      }
      const from = at;
      while (at < end && bytes[at] !== LESS) at++;
      if (at > from) pieces += withoutEntities(bytes.toString('utf8', from, at));
    }
    this.at = at;
    this.pieces = pieces;
  }

  /** Whether the value or text last read has no characters */
  get blank(): boolean {
    return this.pieces === undefined ? this.valueStart === this.valueEnd : this.pieces === '';
  }

  /** The value or text last read */
  value(): string {
    return this.pieces ?? withoutEntities(this.bytes.toString('utf8', this.valueStart, this.valueEnd));
  }

  /** The number the value or text last read starts with, NaN of none */
  number(): number {
    return this.asWritten ? parseNumber(this.bytes, this.valueStart, this.valueEnd) : parseFloat(this.value());
  }

  /** Whether the value or text last read is the bytes at its place, with no
   *  entity, and in one piece */
  get asWritten(): boolean {
    if (this.pieces !== undefined) return false;
    for (let i = this.valueStart; i < this.valueEnd; i++) if (this.bytes[i] === AMPERSAND) return false;
    return true;
  }

  /** Whether the value last read is `text`, an entity in it as written */
  valueIs(text: string): boolean {
    return this.pieces === undefined ? this.named(this.valueStart, this.valueEnd, text) : this.pieces === text;
  }

  private named(from: number, to: number, name: string): boolean {
    if (to - from !== name.length) return false;
    for (let i = 0; i < name.length; i++) if (this.bytes[from + i] !== name.charCodeAt(i)) return false;
    return true;
  }

  /** Past the comment, CDATA section, processing instruction or DOCTYPE at
   *  `at`, or the part's end where it isn't closed */
  private pastMarkup(at: number): number {
    const { bytes } = this;
    let close = '>';
    if (bytes[at + 1] === QUESTION) close = '?>';
    else if (bytes[at + 2] === 0x2d) close = '-->';
    else if (bytes[at + 2] === OPEN_BRACKET) close = ']]>';
    else {
      // A DOCTYPE's declarations, in brackets, each have a > of their own
      for (let i = at + 2; i < bytes.length && bytes[i] !== GREATER; i++) {
        if (bytes[i] !== OPEN_BRACKET) continue;
        const bracket = bytes.indexOf(']', i);
        if (bracket < 0) return bytes.length;
        at = bracket;
        break;
      }
    }
    // Past a comment's own <!--, whose dashes aren't its end's
    const found = bytes.indexOf(close, close === '-->' ? at + 4 : at);
    return found < 0 ? bytes.length : found + close.length;
  }
}

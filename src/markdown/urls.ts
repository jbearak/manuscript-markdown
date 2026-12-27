// A link's address, as it goes in a link and as its text shows it. These
// match markdown-it's, by way of its mdurl and punycode.js, character for
// character, as VS Code's preview has them (see urls.test.ts).

const BAD_PROTOCOL_RE = /^(?:vbscript|javascript|file|data):/;
const IMAGE_DATA_RE = /^data:image\/(?:gif|png|jpeg|webp);/;

/** Whether a link may have this address: not one that runs a script or opens
 *  a file, nor data, but a picture's */
export function validateLink(url: string): boolean {
  const address = url.trim().toLowerCase();
  return !BAD_PROTOCOL_RE.test(address) || IMAGE_DATA_RE.test(address);
}

/** An address for a link's href: its host in punycode, and what a URL can't
 *  hold percent-encoded, but for what is already */
export function normalizeLink(url: string): string {
  return encodeUrl(withHost(url, toAscii));
}

/** An address as a link's text shows it: its host in Unicode, and its
 *  percent-encoding decoded, but for characters a URL reads as its own */
export function normalizeLinkText(url: string): string {
  return decodeUrl(withHost(url, toUnicode));
}

const PROTOCOL_RE = /^[a-z0-9.+-]+:/i;
// Those whose address needs a // for a host
const SLASHED = new Set(['http:', 'https:', 'ftp:', 'gopher:', 'file:']);
// Those whose host is a domain name
const DOMAIN = new Set(['http:', 'https:', 'mailto:']);
const HOST_LABEL_RE = /^[+a-z0-9A-Z_-]{0,63}$/;

/** `url` with `convert` run on its host's name, where it's a domain. The
 *  URL is split as Node's own url.parse once did, which mdurl follows, and
 *  put together again, which leaves out what it does: an @ with no user before
 *  it, a host longer than 255 and the brackets of one with no colon. */
function withHost(url: string, convert: (host: string) => string): string {
  let rest = url.trim();
  const protocol = PROTOCOL_RE.exec(rest)?.[0] ?? '';
  if (protocol === 'javascript:') return rest;
  rest = rest.slice(protocol.length);
  const slashes = rest.startsWith('//');
  if (!slashes && (!protocol || SLASHED.has(protocol))) return protocol + rest;
  if (slashes) rest = rest.slice(2);

  const authorityEnd = rest.search(/[/?#]/);
  const at = rest.lastIndexOf('@', authorityEnd === -1 ? undefined : authorityEnd);
  const user = at > 0 ? rest.slice(0, at + 1) : '';
  rest = rest.slice(at + 1);
  let hostEnd = rest.search(/[%/?;#'{}|\\^`<>" \r\n\t]/);
  if (hostEnd === -1) hostEnd = rest.length;
  if (rest[hostEnd - 1] === ':') hostEnd--;
  let host = rest.slice(0, hostEnd);
  rest = rest.slice(hostEnd);
  let port = /:[0-9]*$/.exec(host)?.[0] ?? '';
  host = host.slice(0, host.length - port.length);
  if (port === ':') port = '';

  if (host.startsWith('[') && host.endsWith(']')) {
    if (host.length <= 255) host = host.slice(1, -1);
    else host = '';
  } else {
    // The host ends at the first character it can't have, which the path has
    const labels = host.split('.');
    const bad = labels.findIndex(label => !HOST_LABEL_RE.test(label.replace(/[^\0-\x7F]/g, 'x')));
    if (bad !== -1) {
      const split = /^([+a-z0-9A-Z_-]{0,63})(.*)$/.exec(labels[bad]);
      host = [...labels.slice(0, bad), ...split ? [split[1]] : []].join('.');
      const after = [...split ? [split[2]] : [], ...labels.slice(bad + 1)];
      rest = after.join('.') + rest;
    }
    if (host.length > 255) host = '';
  }
  if (host && (!protocol || DOMAIN.has(protocol))) {
    try {
      host = convert(host);
    } catch {
      // Not a domain's punycode, so as it is
    }
  }
  return protocol + (slashes ? '//' : '') + user + (host.includes(':') ? '[' + host + ']' : host) + port + rest;
}

/** `url` with all but what a URL can hold percent-encoded, as UTF-8, where
 *  a lone surrogate is U+FFFD */
function encodeUrl(url: string): string {
  return url.replace(/%(?![0-9a-fA-F]{2})|[^%0-9A-Za-z;/?:@&=+$,\-_.!~*'()#]+/g,
    text => encodeURIComponent(text.replace(/\p{Cs}/gu, '\uFFFD')));
}

/** `url` with its percent-encoded UTF-8 decoded, but for the characters that
 *  part a URL and a %, and with U+FFFD for each byte that isn't UTF-8's */
function decodeUrl(url: string): string {
  return url.replace(/(?:%[a-fA-F0-9]{2})+/g, encoded => {
    const bytes = encoded.slice(1).split('%').map(hex => parseInt(hex, 16));
    let text = '';
    for (let i = 0; i < bytes.length;) {
      const byte = bytes[i];
      if (byte < 0x80) {
        const ch = String.fromCharCode(byte);
        text += ';/?:@&=+$,#%'.includes(ch) ? '%' + (byte < 0x10 ? '0' : '') + byte.toString(16).toUpperCase() : ch;
        i++;
        continue;
      }
      const length = (byte & 0xE0) === 0xC0 ? 2 : (byte & 0xF0) === 0xE0 ? 3 : (byte & 0xF8) === 0xF0 ? 4 : 0;
      const more = bytes.slice(i + 1, i + length);
      if (length === 0 || more.length !== length - 1 || more.some(next => (next & 0xC0) !== 0x80)) {
        text += '\uFFFD';
        i++;
        continue;
      }
      const code = more.reduce((sum, next) => sum << 6 | next & 0x3F, byte & 0x7F >> length);
      const wellFormed = code >= [0x80, 0x800, 0x10000][length - 2] && !(code >= 0xD800 && code <= 0xDFFF) && code <= 0x10FFFF;
      text += wellFormed ? String.fromCodePoint(code) : '\uFFFD'.repeat(length);
      i += length;
    }
    return text;
  });
}

// --- Punycode (RFC 3492), for a host's labels ---

const BASE = 36, T_MIN = 1, T_MAX = 26, SKEW = 38, DAMP = 700, INITIAL_BIAS = 72, INITIAL_CODE = 128;
const DIGITS = 'abcdefghijklmnopqrstuvwxyz0123456789';

function adapt(delta: number, points: number, first: boolean): number {
  delta = first ? Math.floor(delta / DAMP) : delta >> 1;
  delta += Math.floor(delta / points);
  let k = 0;
  for (; delta > (BASE - T_MIN) * T_MAX >> 1; k += BASE) delta = Math.floor(delta / (BASE - T_MIN));
  return k + Math.floor((BASE - T_MIN + 1) * delta / (delta + SKEW));
}

const threshold = (k: number, bias: number) => Math.min(Math.max(k - bias, T_MIN), T_MAX);

function encodeLabel(label: string): string {
  const points = Array.from(label, ch => ch.codePointAt(0)!);
  const basic = points.filter(code => code < 0x80);
  let output = label.replace(/[^\0-\x7F]/g, '') + (basic.length ? '-' : '');
  let bias = INITIAL_BIAS;
  let delta = 0;
  let handled = basic.length;
  for (let code = INITIAL_CODE; handled < points.length; code++, delta++) {
    const next = points.reduce((least, point) => point >= code && point < least ? point : least, Infinity);
    delta += (next - code) * (handled + 1);
    code = next;
    for (const point of points) {
      if (point < code) delta++;
      if (point !== code) continue;
      let q = delta;
      for (let k = BASE; ; k += BASE) {
        const t = threshold(k, bias);
        if (q < t) break;
        output += DIGITS[t + (q - t) % (BASE - t)];
        q = Math.floor((q - t) / (BASE - t));
      }
      output += DIGITS[q];
      bias = adapt(delta, handled + 1, handled === basic.length);
      delta = 0;
      handled++;
    }
  }
  return output;
}

function decodeLabel(label: string): string {
  const basicEnd = Math.max(label.lastIndexOf('-'), 0);
  const points = Array.from(label.slice(0, basicEnd), ch => ch.charCodeAt(0));
  if (points.some(code => code >= 0x80)) throw new RangeError('Not punycode');
  let code = INITIAL_CODE;
  let bias = INITIAL_BIAS;
  let i = 0;
  for (let at = basicEnd > 0 ? basicEnd + 1 : 0; at < label.length;) {
    const from = i;
    for (let weight = 1, k = BASE; ; k += BASE) {
      const digit = at < label.length ? DIGITS.indexOf(label[at++].toLowerCase()) : -1;
      if (digit === -1) throw new RangeError('Not punycode');
      i += digit * weight;
      const t = threshold(k, bias);
      if (digit < t) break;
      weight *= BASE - t;
    }
    bias = adapt(i - from, points.length + 1, from === 0);
    code += Math.floor(i / (points.length + 1));
    i %= points.length + 1;
    points.splice(i++, 0, code);
  }
  // Throws for one past Unicode's
  return points.map(point => String.fromCodePoint(point)).join('');
}

/** A domain's labels, by its dots, or those of Chinese and Japanese */
const inLabels = (host: string, convert: (label: string) => string) => host.split(/[.\u3002\uFF0E\uFF61]/).map(convert).join('.');
const toAscii = (host: string) => inLabels(host, label => /[^\0-\x7F]/.test(label) ? 'xn--' + encodeLabel(label) : label);
const toUnicode = (host: string) => inLabels(host, label => label.startsWith('xn--') ? decodeLabel(label.slice(4).toLowerCase()) : label);

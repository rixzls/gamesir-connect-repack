/**
 * Pure-JS replacement for the `iconv` native module, scoped to the exact
 * surface ref-wchar-napi uses: `new Iconv(from, to)` with `.convert(buf|string)`.
 *
 * Supported charsets (as requested by ref-wchar-napi):
 *   UTF-16LE | UTF-16BE | UTF-32LE | UTF-32BE  ↔  UTF-8
 *
 * Derived from our RE of ref-wchar-napi/index.js (only consumer of iconv
 * in GameSir Connect 1.14.5; the win32-only iconv.node prebuild is the sole
 * Windows dependency it drags in).
 */
'use strict';

function normalize(charset) {
  return String(charset).toUpperCase().replace(/-/g, '');
}

function decode(buf, charset) {
  const cs = normalize(charset);
  if (cs === 'UTF8') return Buffer.from(buf).toString('utf8');
  const enc = cs === 'UTF16LE' ? 'utf-16le'
    : cs === 'UTF16BE' ? 'utf-16be'
    : cs === 'UTF32LE' ? 'utf-32le'
    : cs === 'UTF32BE' ? 'utf-32be'
    : null;
  if (!enc) throw new TypeError('iconv-shim: unsupported source charset ' + charset);
  return new TextDecoder(enc).decode(buf);
}

function encode(str, charset) {
  const cs = normalize(charset);
  if (cs === 'UTF8') return Buffer.from(String(str), 'utf8');
  const width = cs === 'UTF16LE' || cs === 'UTF16BE' ? 2
    : cs === 'UTF32LE' || cs === 'UTF32BE' ? 4 : 0;
  if (!width) throw new TypeError('iconv-shim: unsupported target charset ' + charset);
  // Encode via TextDecoder-compatible path: use Buffer codePoint iteration.
  const s = String(str);
  const cps = [];
  for (const ch of s) cps.push(ch.codePointAt(0));
  const buf = Buffer.alloc(cps.length * width);
  cps.forEach((cp, i) => {
    if (width === 2) {
      const be = cs === 'UTF16BE';
      if (cp <= 0xffff) {
        buf.writeUInt16LE(cp, i * 2, be);
      } else {
        const c = cp - 0x10000;
        buf.writeUInt16LE(0xd800 + (c >> 10), i * 2, be);
        buf.writeUInt16LE(0xdc00 + (c & 0x3ff), i * 2 + 2, be);
      }
    } else {
      buf.writeUInt32LE(cp, i * 4, cs === 'UTF32BE');
    }
  });
  return buf;
}

class Iconv {
  constructor(from, to) {
    this.from = from;
    this.to = to;
  }

  convert(input) {
    if (typeof input === 'string') return encode(input, this.to);
    return decode(input, this.from);
  }
}

module.exports = { Iconv };
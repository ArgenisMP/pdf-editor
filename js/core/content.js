// Tokenizer for PDF content streams. It keeps the byte range of every operator
// so that single instructions can be rewritten without re-serialising (and
// potentially damaging) the rest of the page.

const isSpace = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelimiter = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

export function parseContent(bytes) {
  let i = 0;
  const n = bytes.length;

  function skip() {
    while (i < n) {
      if (isSpace(bytes[i])) i++;
      else if (bytes[i] === 37) { while (i < n && bytes[i] !== 10 && bytes[i] !== 13) i++; }
      else break;
    }
  }

  function word() {
    const start = i;
    while (i < n && !isSpace(bytes[i]) && !isDelimiter(bytes[i])) i++;
    let s = "";
    for (let k = start; k < i; k++) s += String.fromCharCode(bytes[k]);
    return s;
  }

  function literalString() {
    i++;
    const out = [];
    let depth = 1;
    while (i < n) {
      const c = bytes[i++];
      if (c === 92) {
        const e = bytes[i++];
        if (e === 110) out.push(10);
        else if (e === 114) out.push(13);
        else if (e === 116) out.push(9);
        else if (e === 98) out.push(8);
        else if (e === 102) out.push(12);
        else if (e >= 48 && e <= 55) {
          let v = e - 48;
          for (let k = 0; k < 2 && bytes[i] >= 48 && bytes[i] <= 55; k++) v = v * 8 + bytes[i++] - 48;
          out.push(v & 255);
        } else if (e === 13) { if (bytes[i] === 10) i++; }
        else if (e !== 10) out.push(e);
      } else if (c === 40) { depth++; out.push(c); }
      else if (c === 41) { if (--depth === 0) break; out.push(c); }
      else if (c === 13) { if (bytes[i] === 10) i++; out.push(10); }
      else out.push(c);
    }
    return { t: "str", v: Uint8Array.from(out) };
  }

  function hexString() {
    i++;
    let hex = "";
    while (i < n && bytes[i] !== 62) { if (!isSpace(bytes[i])) hex += String.fromCharCode(bytes[i]); i++; }
    i++;
    if (hex.length % 2) hex += "0";
    const v = new Uint8Array(hex.length / 2);
    for (let k = 0; k < v.length; k++) v[k] = parseInt(hex.substr(k * 2, 2), 16);
    return { t: "str", v };
  }

  function value() {
    skip();
    const c = bytes[i];
    if (c === 40) return literalString();
    if (c === 60) {
      if (bytes[i + 1] !== 60) return hexString();
      i += 2;
      const map = new Map();
      for (;;) {
        skip();
        if (i >= n) break;
        if (bytes[i] === 62) { i += 2; break; }
        const key = value();
        const val = value();
        map.set(key.v, val);
      }
      return { t: "dict", v: map };
    }
    if (c === 91) {
      i++;
      const items = [];
      for (skip(); i < n && bytes[i] !== 93; skip()) items.push(value());
      i++;
      return { t: "arr", v: items };
    }
    if (c === 47) {
      i++;
      return { t: "name", v: word().replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) };
    }
    if (isDelimiter(c)) { i++; return { t: "junk" }; }
    const w = word();
    if (NUMBER.test(w)) return { t: "num", v: parseFloat(w) };
    if (w === "true" || w === "false") return { t: "bool", v: w === "true" };
    if (w === "null") return { t: "null" };
    return { t: "op", v: w };
  }

  function skipInlineImage() {
    for (;;) {
      skip();
      if (i >= n) return;
      const v = value();
      if (v.t === "op" && v.v === "ID") break;
    }
    i++; // the single whitespace after ID
    while (i < n) {
      if (bytes[i] === 69 && bytes[i + 1] === 73 && isSpace(bytes[i - 1]) && (i + 2 >= n || isSpace(bytes[i + 2]))) { i += 2; return; }
      i++;
    }
  }

  const ops = [];
  let args = [];
  let start = -1;
  for (;;) {
    skip();
    if (i >= n) break;
    const at = i;
    const v = value();
    if (v.t !== "op") {
      if (start < 0) start = at;
      args.push(v);
      continue;
    }
    if (v.v === "BI") skipInlineImage();
    ops.push({ op: v.v, args, start: start < 0 ? at : start, end: i });
    args = [];
    start = -1;
  }
  return ops;
}

/** Applies [{start,end,text}] edits to the byte stream. */
export function spliceContent(bytes, edits) {
  if (!edits.length) return bytes;
  edits.sort((a, b) => a.start - b.start);
  const encoder = new TextEncoder();
  const parts = [];
  let pos = 0;
  for (const e of edits) {
    parts.push(bytes.subarray(pos, e.start), encoder.encode(e.text));
    pos = e.end;
  }
  parts.push(bytes.subarray(pos));
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

export const hexOf = (bytes) => "<" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") + ">";

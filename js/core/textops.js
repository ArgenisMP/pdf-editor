// True text editing. pdf.js tells us where every glyph of every text-drawing
// instruction lands; our tokenizer finds the same instructions in the raw page
// stream; matching the two lets us delete exactly the chosen characters and
// leave the rest of the layout where it was.
import { PDFLib, pdfjsLib } from "./pdf.js";
import { parseContent, spliceContent, hexOf } from "./content.js";

const { PDFName, PDFDict, PDFArray, PDFHexString, PDFString, PDFRawStream, decodePDFRawStream } = PDFLib;
const OPS = pdfjsLib.OPS;

// Canvas-style affine composition: apply `b` first, then `a`.
const compose = (a, b) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const IDENTITY = [1, 0, 0, 1, 0, 0];
const unit = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };

function fontTraits(font) {
  const name = (font?.name || "").replace(/^[A-Z]{6}\+/, "");
  const sans = /sans|arial|helvet|verdana|calibri|roboto/i.test(name);
  return {
    name,
    mono: !!font?.isMonospace || /courier|mono|consol/i.test(name),
    serif: !sans && (!!font?.isSerifFont || /times|serif|georgia|garamond|roman|cambria|minion/i.test(name) || font?.fallbackName === "serif"),
    bold: !!font?.bold || !!font?.black || /bold|black|heavy|semibold|demi/i.test(name),
    italic: !!font?.italic || /italic|oblique/i.test(name),
  };
}

/** Replays a page's drawing instructions and records where each glyph lands (PDF user space). */
export async function analyzePage(page) {
  const list = await page.getOperatorList({ annotationMode: 0 });
  let s = { ctm: IDENTITY, font: null, size: 0, direction: 1, tc: 0, tw: 0, th: 1, tl: 0, rise: 0, fill: "#000000", alpha: 1, mode: 0 };
  const stack = [];
  let tm = IDENTITY, x = 0, y = 0, lineX = 0, lineY = 0;
  const shows = [];

  const fontById = new Map();
  const lookupFont = (id) => {
    if (!fontById.has(id)) {
      let font = null;
      try { font = (id.startsWith("g_") ? page.commonObjs : page.commonObjs).get(id); } catch { /* not resolved */ }
      fontById.set(id, font);
    }
    return fontById.get(id);
  };
  const setFont = (id, size) => {
    s.font = lookupFont(id);
    s.direction = size < 0 ? -1 : 1;
    s.size = Math.abs(size);
  };
  const moveText = (dx, dy) => { lineX += dx; lineY += dy; x = lineX; y = lineY; };

  for (let i = 0; i < list.fnArray.length; i++) {
    const a = list.argsArray[i];
    switch (list.fnArray[i]) {
      case OPS.save: stack.push({ ...s }); break;
      case OPS.restore: if (stack.length) s = stack.pop(); break;
      case OPS.transform: s.ctm = compose(s.ctm, a); break;
      case OPS.paintFormXObjectBegin:
        stack.push({ ...s });
        if (a?.[0]) s.ctm = compose(s.ctm, a[0]);
        break;
      case OPS.paintFormXObjectEnd: if (stack.length) s = stack.pop(); break;
      case OPS.beginText: tm = IDENTITY; x = y = lineX = lineY = 0; break;
      case OPS.setTextMatrix: tm = Array.from(a.length === 1 ? a[0] : a); x = y = lineX = lineY = 0; break;
      case OPS.moveText: moveText(a[0], a[1]); break;
      case OPS.setLeadingMoveText: s.tl = -a[1]; moveText(a[0], a[1]); break;
      case OPS.setLeading: s.tl = a[0]; break;
      case OPS.nextLine: moveText(0, -s.tl); break;
      case OPS.setCharSpacing: s.tc = a[0]; break;
      case OPS.setWordSpacing: s.tw = a[0]; break;
      case OPS.setHScale: s.th = a[0] / 100; break;
      case OPS.setTextRise: s.rise = a[0]; break;
      case OPS.setTextRenderingMode: s.mode = a[0]; break;
      case OPS.setFillRGBColor:
        s.fill = typeof a[0] === "string" ? a[0] : "#" + [a[0], a[1], a[2]].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
        break;
      case OPS.setFont: setFont(a[0], a[1]); break;
      case OPS.setGState:
        for (const [key, val] of a[0]) {
          if (key === "Font") setFont(val[0], val[1]);
          else if (key === "ca") s.alpha = val;
        }
        break;
      case OPS.showText: {
        const fm = s.font?.fontMatrix?.[0] ?? 0.001;
        const th = s.th * s.direction;
        const full = compose(s.ctm, tm);
        const [dx, dy] = unit(full[0] * th, full[1] * th);
        const [ux, uy] = unit(full[2], full[3]);
        const show = {
          k: shows.length,
          glyphs: [],
          fontSize: s.size * s.direction,
          size: Math.hypot(full[2], full[3]) * s.size,
          dir: [dx, dy], up: [ux, uy],
          color: s.fill,
          alpha: s.alpha,
          invisible: s.mode === 3,
          vertical: !!s.font?.vertical,
          font: fontTraits(s.font),
        };
        let advance = 0;
        for (const g of a[0]) {
          if (typeof g === "number") { advance -= (g * s.size) / 1000; continue; }
          const width = g.width * fm * s.size;
          const spacing = (g.isSpace ? s.tw : 0) + s.tc;
          const total = width + spacing * s.direction;
          const left = x + advance * th;
          const start = apply(full, left, y + s.rise);
          const end = apply(full, left + width * th, y + s.rise);
          show.glyphs.push({ index: show.glyphs.length, u: g.unicode ?? "", advance: total, start, end });
          advance += total;
        }
        x += advance * th;
        shows.push(show);
        break;
      }
    }
  }
  return { shows, segments: buildSegments(shows) };
}

/** Groups glyphs that visually read as one run: same baseline, no column-sized gap. */
function buildSegments(shows) {
  const segments = [];
  let seg = null;
  for (const show of shows) {
    for (const g of show.glyphs) {
      if (!g.u) continue;
      const size = show.size || 1;
      let joins = false, gap = 0;
      if (seg) {
        const [dx, dy] = seg.dir;
        const rx = g.start[0] - seg.end[0], ry = g.start[1] - seg.end[1];
        gap = rx * dx + ry * dy;
        const off = Math.abs(-rx * dy + ry * dx);
        const sameDirection = dx * show.dir[0] + dy * show.dir[1] > 0.99;
        joins = sameDirection && off < 0.35 * size && gap > -0.6 * size && gap < 1.1 * size && size / seg.size > 0.6 && size / seg.size < 1.6;
      }
      if (!joins) {
        seg = { text: "", map: [], start: g.start, end: g.end, dir: show.dir, up: show.up, size, show };
        segments.push(seg);
      } else if (gap > 0.2 * size && !seg.text.endsWith(" ") && !/^\s/.test(g.u)) {
        seg.text += " ";
        seg.map.push(null);
      }
      for (const ch of g.u.normalize("NFKC")) {
        seg.text += ch;
        seg.map.push({ show: show.k, glyph: g.index, start: g.start, end: g.end });
      }
      seg.end = g.end;
    }
  }
  return segments.filter((sg) => sg.text.trim());
}

/** Finds `query` in the page, ignoring differences in spacing. Returns character ranges inside segments. */
export function findText(analysis, query, caseSensitive = false, wholeWord = false) {
  const chars = [];
  const at = [];
  analysis.segments.forEach((seg, s) => {
    for (let c = 0; c < seg.text.length; c++) {
      const ch = seg.text[c];
      if (/\s/.test(ch)) {
        if (chars.length && chars[chars.length - 1] !== " ") { chars.push(" "); at.push([s, c]); }
      } else { chars.push(ch); at.push([s, c]); }
    }
    if (chars.length && chars[chars.length - 1] !== " ") { chars.push(" "); at.push([s, seg.text.length]); }
  });
  const fold = (t) => (caseSensitive ? t : t.toLowerCase());
  const hay = chars.map((c) => fold(c)[0]).join("");
  const needle = fold(query.normalize("NFKC").replace(/\s+/g, " ").trim());
  const matches = [];
  if (!needle) return matches;
  const letter = /[\p{L}\p{N}_]/u;
  const whole = (from) => !(letter.test(needle[0]) && letter.test(hay[from - 1] || "")) &&
    !(letter.test(needle[needle.length - 1]) && letter.test(hay[from + needle.length] || ""));
  for (let from = hay.indexOf(needle); from !== -1; from = hay.indexOf(needle, from + needle.length)) {
    if (wholeWord && !whole(from)) continue;
    const parts = [];
    for (let k = from; k < from + needle.length; k++) {
      const [s, c] = at[k];
      const last = parts[parts.length - 1];
      if (last && last.segment === s) last.to = c + 1;
      else parts.push({ segment: s, from: c, to: c + 1 });
    }
    matches.push({ parts });
  }
  return matches;
}

/** The glyphs behind a character range of a segment, plus where the replacement should go. */
export function describeRange(analysis, { segment, from, to }) {
  const seg = analysis.segments[segment];
  const refs = seg.map.slice(from, to).filter(Boolean);
  if (!refs.length) return null;
  const first = refs[0], last = refs[refs.length - 1];
  const show = analysis.shows[first.show];
  const width = (last.end[0] - first.start[0]) * show.dir[0] + (last.end[1] - first.start[1]) * show.dir[1];
  const after = seg.map.slice(to).filter(Boolean).find((r) => r.glyph !== last.glyph || r.show !== last.show);
  const room = after ? (after.start[0] - first.start[0]) * show.dir[0] + (after.start[1] - first.start[1]) * show.dir[1] : Infinity;
  return {
    refs, start: first.start, width, room,
    dir: show.dir, up: show.up, size: show.size, color: show.color,
    font: show.font, invisible: show.invisible, text: seg.text.slice(from, to),
  };
}

export function addToRemoval(removal, refs) {
  for (const r of refs) {
    if (!removal.has(r.show)) removal.set(r.show, new Set());
    removal.get(r.show).add(r.glyph);
  }
  return removal;
}

// ---------------- rewriting the page stream ----------------

function streamBytes(stream) {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  return stream.getUnencodedContents();
}

function pageContentBytes(doc, page) {
  const contents = page.node.Contents();
  if (!contents) return new Uint8Array();
  const streams = contents instanceof PDFArray
    ? Array.from({ length: contents.size() }, (_, i) => doc.context.lookup(contents.get(i)))
    : [contents];
  const parts = streams.filter(Boolean).map(streamBytes);
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length + 1, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; out[offset++] = 10; }
  return out;
}

const SHOW_OPS = new Set(["Tj", "TJ", "'", '"']);

function rewriteShow(op, show, removed) {
  const last = op.args[op.args.length - 1];
  const items = op.op === "TJ" ? last.v : [last];
  const totalBytes = items.reduce((s, it) => s + (it.t === "str" ? it.v.length : 0), 0);
  const perGlyph = totalBytes / show.glyphs.length;
  if (perGlyph !== 1 && perGlyph !== 2) throw new Error("unsupported font encoding");
  if (!show.fontSize || show.vertical) throw new Error("unsupported text");

  const out = [];
  let index = 0, pending = 0;
  let kept = [];
  const flushKept = () => { if (kept.length) { out.push(hexOf(kept)); kept = []; } };
  const flushGap = () => { if (pending) { out.push(String(Math.round(pending * 1000) / 1000)); pending = 0; } };
  for (const item of items) {
    if (item.t === "num") { flushKept(); pending += item.v; continue; }
    for (let b = 0; b < item.v.length; b += perGlyph, index++) {
      if (removed.has(index)) {
        flushKept();
        pending += (-show.glyphs[index].advance * 1000) / show.fontSize;
      } else {
        flushGap();
        kept.push(...item.v.subarray(b, b + perGlyph));
      }
    }
    flushKept();
  }
  flushGap();
  const tj = `[${out.join(" ")}] TJ`;
  if (op.op === "'") return `T* ${tj}`;
  if (op.op === '"') return `${op.args[0].v} Tw ${op.args[1].v} Tc T* ${tj}`;
  return tj;
}

let formCounter = 0;

function rewriteStream(doc, bytes, resources, job, depth) {
  const edits = [];
  const newXObjects = new Map();
  const replaced = new Set();
  const marked = []; // open marked-content spans, which may carry a copy of the text in /ActualText
  for (const op of parseContent(bytes)) {
    if (op.op === "BDC" || op.op === "BMC") {
      const props = op.args[1];
      marked.push({ op, hidden: props?.t === "dict" ? props.v.has("ActualText") : props?.t === "name" });
    } else if (op.op === "EMC") {
      marked.pop();
    } else if (SHOW_OPS.has(op.op)) {
      const k = job.count++;
      const removed = job.removal.get(k);
      if (!removed) continue;
      const show = job.shows[k];
      if (!show) throw new Error("page structure mismatch");
      edits.push({ start: op.start, end: op.end, text: rewriteShow(op, show, removed) });
      for (const m of marked) {
        if (m.hidden && !m.stripped) {
          m.stripped = true;
          edits.push({ start: m.op.start, end: m.op.end, text: `/${m.op.args[0].v} BMC` });
        }
      }
    } else if (op.op === "Do" && depth < 8) {
      const xobjects = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
      const ref = xobjects?.get(PDFName.of(op.args[0].v));
      const form = ref && doc.context.lookup(ref);
      if (!form?.dict || form.dict.get(PDFName.of("Subtype")) !== PDFName.of("Form")) continue;
      const own = form.dict.lookupMaybe(PDFName.of("Resources"), PDFDict);
      const result = rewriteStream(doc, streamBytes(form), own || resources, job, depth + 1);
      if (!result.changed) continue;
      // Copy the form before changing it: other pages may share the original.
      const dict = {};
      for (const [key, val] of form.dict.entries()) {
        const k = key.decodeText();
        if (k !== "Length" && k !== "Filter" && k !== "DecodeParms") dict[k] = val;
      }
      if (result.resources) dict.Resources = result.resources;
      const copy = doc.context.register(doc.context.flateStream(result.bytes, dict));
      const name = `FolioForm${++formCounter}`;
      newXObjects.set(name, copy);
      replaced.add(op.args[0].v);
      edits.push({ start: op.start, end: op.end, text: `/${name} Do` });
    }
  }

  const next = spliceContent(bytes, edits);
  let nextResources = null;
  if (newXObjects.size) {
    nextResources = resources.clone(doc.context);
    const xobjects = resources.lookup(PDFName.of("XObject"), PDFDict).clone(doc.context);
    for (const [name, ref] of newXObjects) xobjects.set(PDFName.of(name), ref);
    // Let go of the originals, or the "removed" words would still be in the file.
    const drawn = new Set(parseContent(next).filter((op) => op.op === "Do").map((op) => op.args[0].v));
    for (const name of replaced) if (!drawn.has(name)) xobjects.delete(PDFName.of(name));
    nextResources.set(PDFName.of("XObject"), xobjects);
  }
  return { changed: edits.length > 0, bytes: next, resources: nextResources };
}

const cleaned = new WeakSet();

/** The accessibility tags can hold their own copy of the words. */
function dropTextCopies(doc) {
  if (cleaned.has(doc)) return;
  cleaned.add(doc);
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || !obj.get(PDFName.of("S"))) continue;
    for (const key of ["ActualText", "E"]) {
      const value = obj.get(PDFName.of(key));
      if (value instanceof PDFString || value instanceof PDFHexString) obj.delete(PDFName.of(key));
    }
  }
}

/**
 * Deletes the glyphs in `removal` (Map<showIndex, Set<glyphIndex>>) from a page.
 * `analysis` must come from the very same page content. Returns false (leaving
 * the page untouched) when the page is built in a way we can't edit safely.
 */
export function removeGlyphs(doc, pageIndex, analysis, removal) {
  const page = doc.getPage(pageIndex);
  try {
    const job = { removal, shows: analysis.shows, count: 0 };
    const result = rewriteStream(doc, pageContentBytes(doc, page), page.node.Resources(), job, 0);
    if (job.count !== analysis.shows.length) throw new Error(`found ${job.count} text instructions, expected ${analysis.shows.length}`);
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(result.bytes)));
    if (result.resources) page.node.set(PDFName.of("Resources"), result.resources);
    dropTextCopies(doc);
    return true;
  } catch (e) {
    console.warn("Couldn't remove text from this page:", e.message);
    return false;
  }
}

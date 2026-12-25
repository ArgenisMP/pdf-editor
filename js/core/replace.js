// Find & replace across pages, removing the old text from the file. The same
// search, narrowed to what looks like a stamp, removes text watermarks.
import { PDFLib, openPdfJs, renderPage } from "./pdf.js";
import { analyzePage, findText, describeRange, addToRemoval, removeGlyphs } from "./textops.js";
import { fontCache, drawReplacement, hexColor } from "./draw.js";

const { pushGraphicsState, popGraphicsState, concatTransformationMatrix } = PDFLib;

const tidy = (text) => text.replace(/\s+/g, " ").trim();

/** The type size most of the document's words are set in. */
function bodySize(pages) {
  const sizes = pages.flatMap((p) => p.analysis.segments.flatMap((s) => Array(Math.ceil(s.text.length / 10)).fill(s.size)));
  sizes.sort((a, b) => a - b);
  return sizes[Math.floor(sizes.length / 2)] || 11;
}

/** Slanted, see-through, or huge-and-pale or huge-and-repeated: the ways stamps differ from text. */
function looksStamped({ analysis, viewport }, segment, context) {
  const seg = analysis.segments[segment];
  const [x1, y1] = viewport.convertToViewportPoint(...seg.start);
  const [x2, y2] = viewport.convertToViewportPoint(seg.start[0] + seg.dir[0] * 10, seg.start[1] + seg.dir[1] * 10);
  const angle = Math.abs((Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI) % 90;
  if (angle > 8 && angle < 82) return true;
  const show = seg.show;
  if (show.invisible) return false;
  if (show.alpha < 0.75) return true;
  const big = seg.size >= 28 && seg.size >= context.body * 2.2;
  if (!big) return false;
  const n = parseInt(show.color.slice(1), 16);
  const pale = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 165;
  return pale || (context.pages > 2 && (context.repeats.get(tidy(seg.text).toLowerCase()) || 0) >= context.pages * 0.8);
}

async function read(pdfjs, progress) {
  const pages = [];
  for (let i = 0; i < pdfjs.numPages; i++) {
    progress?.(i / pdfjs.numPages);
    const page = await pdfjs.getPage(i + 1);
    pages.push({ page, viewport: page.getViewport({ scale: 1 }), analysis: await analyzePage(page) });
  }
  const repeats = new Map();
  for (const p of pages) for (const text of new Set(p.analysis.segments.map((s) => tidy(s.text).toLowerCase()))) repeats.set(text, (repeats.get(text) || 0) + 1);
  return { pages, context: { repeats, pages: pages.length, body: bodySize(pages) } };
}

async function reading(model, uids, work, progress) {
  const doc = await model.materialize(uids);
  const pdfjs = await openPdfJs(await doc.save());
  try {
    return await work(doc, await read(pdfjs, progress));
  } finally {
    pdfjs.loadingTask.destroy();
  }
}

/** Phrases that look like watermarks: [{ text, pages }] with the most widespread first. */
export function suggestWatermarks(model) {
  return reading(model, model.pages.map((p) => p.uid), (doc, { pages, context }) => {
    const found = new Map();
    pages.forEach((p, i) => p.analysis.segments.forEach((seg, s) => {
      const text = tidy(seg.text);
      if (text.length < 3 || !looksStamped(p, s, context)) return;
      if (!found.has(text)) found.set(text, new Set());
      found.get(text).add(i);
    }));
    return [...found].map(([text, set]) => ({ text, pages: set.size })).sort((a, b) => b.pages - a.pages).slice(0, 5);
  });
}

/** How many matches of `find` look stamped, and how many are ordinary text. */
export function surveyText(model, find) {
  return reading(model, model.pages.map((p) => p.uid), (doc, { pages, context }) => {
    let stamped = 0;
    const ordinary = [];
    pages.forEach((p, i) => {
      for (const match of findText(p.analysis, find, false, true)) {
        const s = match.parts[0].segment;
        if (looksStamped(p, s, context)) stamped++;
        else ordinary.push({ page: i + 1, line: tidy(p.analysis.segments[s].text) });
      }
    });
    return { stamped, ordinary };
  });
}

/** Colour just before a piece of text, so a cover blends into a scan's paper. */
function paperColor(canvas, viewport, info) {
  const k = canvas.width / viewport.width;
  const [dx, dy] = info.dir, [ux, uy] = info.up;
  const [x, y] = viewport.convertToViewportPoint(info.start[0] - dx * 3 + ux * info.size * 0.3, info.start[1] - dy * 3 + uy * info.size * 0.3);
  const d = canvas.getContext("2d").getImageData(Math.max(0, x * k), Math.max(0, y * k), 1, 1).data;
  return "#" + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, "0")).join("");
}

/**
 * @param only "stamped" | "all": whether to limit the search to watermark-like text
 * @returns {replaced, covered} where `covered` matches are only painted over, not erased
 */
export function findAndReplace(model, uids, find, replacement, { caseSensitive = false, wholeWord = false, only = "all", progress } = {}) {
  return reading(model, uids, async (doc, { pages, context }) => {
    const fonts = fontCache(doc);
    let replaced = 0, covered = 0;
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const matches = findText(p.analysis, find, caseSensitive, wholeWord)
        .filter((m) => only === "all" || looksStamped(p, m.parts[0].segment, context))
        .map((m) => m.parts.map((part) => describeRange(p.analysis, part)).filter(Boolean))
        .filter((infos) => infos.length);
      if (!matches.length) continue;
      const removal = new Map();
      matches.flat().forEach((info) => addToRemoval(removal, info.refs));
      // Text on a scan is an invisible layer: what people see is in the picture beneath.
      const needsPaint = matches.some((infos) => infos.some((info) => info.invisible));
      const picture = needsPaint ? await renderPage(p.page, { scale: 1.5 }) : null;
      const removed = removeGlyphs(doc, i, p.analysis, removal);
      const page = doc.getPage(i);
      for (const infos of matches) {
        const scanned = infos.some((info) => info.invisible);
        if (!removed || scanned) {
          covered++;
          for (const info of infos) {
            const [dx, dy] = info.dir, [ux, uy] = info.up;
            const color = picture ? hexColor(paperColor(picture, p.viewport, info)) : hexColor("#ffffff");
            page.pushOperators(pushGraphicsState(), concatTransformationMatrix(dx, dy, ux, uy, info.start[0], info.start[1]));
            page.drawRectangle({ x: -1, y: -info.size * 0.28, width: info.width + 2, height: info.size * 1.18, color });
            page.pushOperators(popGraphicsState());
          }
        }
        const info = scanned ? { ...infos[0], invisible: false, color: "#000000" } : infos[0];
        await drawReplacement(doc, page, fonts, info, replacement);
        replaced++;
      }
    }
    if (replaced) await model.replacePages(uids, doc);
    return { replaced, covered };
  }, progress);
}

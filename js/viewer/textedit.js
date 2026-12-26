// "Edit text": tap a line of the page and retype it. The old characters are
// removed from the PDF itself; only the part from your first change onwards is
// re-set, so the untouched start of the line keeps its original font.
import { PDFLib, openPdfJs } from "../core/pdf.js";
import { analyzePage, describeRange, addToRemoval, removeGlyphs } from "../core/textops.js";
import { fontCache, drawReplacement, viewSpace, beginView, endView, hexColor } from "../core/draw.js";

/** Loads the editable text of one working page. Boxes are in view space. */
export async function readLines(model, uid) {
  const space = viewSpace(await model.previewPage(model.page(uid)), await model.rotationOf(model.page(uid)));
  const doc = await model.materialize([uid]);
  const pdfjs = await openPdfJs(await doc.save());
  const analysis = await analyzePage(await pdfjs.getPage(1));
  const lines = analysis.segments.map((seg, index) => {
    const [ux, uy] = seg.up;
    const corners = [seg.start, seg.end].flatMap(([x, y]) => [-0.22, 0.82].map((k) =>
      space.viewport.convertToViewportPoint(x + ux * seg.size * k, y + uy * seg.size * k)));
    const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
    return { index, text: seg.text, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)] };
  });
  pdfjs.loadingTask.destroy();
  return { doc, analysis, lines, space };
}

/** First character that needs re-setting: the start of the word containing the first difference. */
function changeStart(seg, next) {
  const old = seg.text;
  let i = 0;
  while (i < old.length && i < next.length && old[i] === next[i]) i++;
  if (i === old.length && i === next.length) return null;
  if (i === old.length) i--;
  while (i > 0 && old[i - 1] !== " ") i--;
  // Never split a ligature: back up to where its glyph begins.
  while (i > 0 && seg.map[i] && seg.map[i - 1] && seg.map[i].show === seg.map[i - 1].show && seg.map[i].glyph === seg.map[i - 1].glyph) i--;
  return i;
}

/** @returns "removed" | "covered" | "scan" | "unchanged" */
export async function rewriteLine(model, uid, content, lineIndex, next, background) {
  const { doc, analysis, space, lines } = content;
  const seg = analysis.segments[lineIndex];
  const from = changeStart(seg, next);
  if (from === null) return "unchanged";
  const info = describeRange(analysis, { segment: lineIndex, from, to: seg.text.length });
  if (!info) return "unchanged";
  const scan = info.invisible; // an OCR text layer over a picture of the page
  const removed = removeGlyphs(doc, 0, analysis, addToRemoval(new Map(), info.refs));
  const page = doc.getPage(0);
  if (!removed || scan) {
    // Fallback for pages built in unusual ways (and for scans): paint over, then write on top.
    const [bx, by, bw, bh] = lines.find((l) => l.index === lineIndex).box;
    // Cover from where the changed word actually starts, a little generously: scans are never exact.
    const left = from ? space.viewport.convertToViewportPoint(...info.start)[0] : bx;
    const pad = bh * 0.12;
    beginView(page, space);
    page.drawRectangle({ x: left - (from ? 1 : pad), y: space.height - by - bh - pad, width: bx + bw - left + pad * 2.5, height: bh + pad * 2, color: hexColor(background) });
    endView(page);
    info.invisible = false;
    if (seg.show.invisible) info.color = "#000000";
  }
  await drawReplacement(doc, page, fontCache(doc), info, next.slice(from));
  await model.replacePages([uid], doc);
  return scan ? "scan" : removed ? "removed" : "covered";
}

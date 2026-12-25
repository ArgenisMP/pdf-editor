// OCR with Tesseract (WebAssembly), entirely on the device. The engine and
// language data are only downloaded the first time they're used.
import { PDFLib, renderPage } from "./pdf.js";
import { viewSpace, beginView, endView, fontCache, canEncode } from "./draw.js";

const { pushGraphicsState, popGraphicsState, concatTransformationMatrix, setTextRenderingMode, TextRenderingMode } = PDFLib;

export const LANGUAGES = [["eng", "English"], ["spa", "Spanish"], ["eng+spa", "English + Spanish"]];
const DPI = 250;
const VENDOR = new URL("../../vendor/tesseract/", import.meta.url).href;

let worker = null, workerLang = null, report = null;

async function getWorker(lang) {
  if (worker && workerLang === lang) return worker;
  if (worker) await worker.terminate();
  worker = null;
  const { default: Tesseract } = await import("../../vendor/tesseract/tesseract.esm.min.js");
  worker = await Tesseract.createWorker(lang.split("+"), 1, {
    workerPath: VENDOR + "worker.min.js",
    corePath: VENDOR + "tesseract-core-simd-lstm.wasm.js",
    langPath: VENDOR.replace(/\/$/, ""),
    gzip: false,
    workerBlobURL: false,
    logger: (m) => report?.(m),
  });
  workerLang = lang;
  return worker;
}

const textOf = (content) => content.items.map((it) => it.str + (it.hasEOL ? "\n" : "")).join("").trim();

async function recognize(model, entry, lang, onStatus, blocks) {
  report = (m) => onStatus(m.status === "recognizing text" ? m.progress : null);
  const engine = await getWorker(lang);
  const rotation = await model.rotationOf(entry);
  const canvas = await renderPage(await model.pdfPage(entry), { scale: DPI / 72, rotation });
  const { data } = await engine.recognize(canvas, {}, { text: true, blocks });
  return { data, canvas, rotation };
}

/** Text of each page; scanned pages are read with OCR. */
export async function extractText(model, uids, lang, progress) {
  const entries = model.entries(uids);
  const pages = [];
  for (let i = 0; i < entries.length; i++) {
    const page = await model.pdfPage(entries[i]);
    let text = textOf(await page.getTextContent());
    let scanned = false;
    if (!text) {
      scanned = true;
      const { data } = await recognize(model, entries[i], lang, (p) => progress?.((i + (p || 0)) / entries.length, `Reading page ${i + 1} of ${entries.length}…`));
      text = data.text.trim();
    }
    progress?.((i + 1) / entries.length, `Page ${i + 1} of ${entries.length}`);
    pages.push({ number: model.index(entries[i].uid) + 1, text, scanned });
  }
  return pages;
}

/** Adds an invisible text layer to scanned pages so they can be searched and copied. */
export async function makeSearchable(model, uids, lang, progress) {
  const entries = model.entries(uids);
  const scans = [];
  for (const e of entries) if (!textOf(await (await model.pdfPage(e)).getTextContent())) scans.push(e);
  if (!scans.length) return 0;
  const ids = scans.map((e) => e.uid);
  const doc = await model.materialize(ids);
  const font = await fontCache(doc)({});
  for (let i = 0; i < scans.length; i++) {
    const { data, canvas, rotation } = await recognize(model, scans[i], lang, (p) => progress?.((i + (p || 0)) / scans.length, `Reading page ${i + 1} of ${scans.length}…`), true);
    const space = viewSpace(await model.pdfPage(scans[i]), rotation);
    const k = space.width / canvas.width;
    const page = doc.getPage(i);
    beginView(page, space);
    page.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
    const words = (data.blocks || []).flatMap((b) => b.paragraphs).flatMap((p) => p.lines).flatMap((l) => l.words.map((w) => ({ ...w, line: l })));
    for (const word of words) {
      const text = [...word.text.trim()].map((c) => (canEncode(font, c) ? c : "?")).join("");
      if (!text) continue;
      // The engine measures the line's type size and baseline; the outline of one word can't tell them.
      const { bbox, baseline: base, rowAttributes } = word.line;
      const size = Math.max(2, (rowAttributes?.rowHeight || (bbox.y1 - bbox.y0) * 1.15) * k);
      const width = (word.bbox.x1 - word.bbox.x0) * k;
      const stretch = width / font.widthOfTextAtSize(text, size);
      const slope = base && base.x1 > base.x0 ? (base.y1 - base.y0) / (base.x1 - base.x0) : 0;
      const baseline = space.height - (base ? base.y0 + slope * (word.bbox.x0 - base.x0) : bbox.y1) * k;
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(stretch, 0, 0, 1, word.bbox.x0 * k, baseline));
      page.drawText(text, { x: 0, y: 0, size, font });
      page.pushOperators(popGraphicsState());
    }
    endView(page);
  }
  await model.replacePages(ids, doc);
  return scans.length;
}

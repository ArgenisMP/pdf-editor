// OCR via Tesseract.js, running fully in the browser (WebAssembly) - vendored
// locally so it works offline after the first load; loaded lazily (only when
// an OCR tool actually runs) since the engine + language data are ~7MB.
import { PDFLib, renderPageToCanvas } from "./pdf-engine.js";

const { StandardFonts } = PDFLib;

let workerPromise = null;

function vendorUrl(name) {
  return new URL(`../vendor/tesseract/${name}`, import.meta.url).href;
}

async function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { default: Tesseract } = await import("../vendor/tesseract/tesseract.esm.min.js");
      const { createWorker } = Tesseract;
      const worker = await createWorker("eng", 1, {
        workerPath: vendorUrl("worker.min.js"),
        corePath: vendorUrl("tesseract-core-simd-lstm.wasm.js"),
        langPath: vendorUrl(""),
        gzip: false,
        workerBlobURL: false,
        logger: (msg) => onProgress?.(msg),
      });
      return worker;
    })();
  }
  return workerPromise;
}

async function hasRealText(pdfjsPage) {
  const content = await pdfjsPage.getTextContent();
  return content.items.some((it) => it.str && it.str.trim().length > 0);
}

export async function ocrExtractText(model, { onProgress } = {}) {
  const worker = await getWorker(onProgress);
  let out = "";
  for (let i = 0; i < model.pages.length; i++) {
    const p = model.pages[i];
    const source = model.sources.get(p.sourceId);
    const pdfjsPage = await source.pdfjsDoc.getPage(p.pageIndex + 1);
    out += `--- Page ${i + 1} ---\n`;
    if (await hasRealText(pdfjsPage)) {
      out += (await pdfjsPage.getTextContent()).items.map((it) => it.str).join(" ");
    } else {
      onProgress?.({ status: `recognizing page ${i + 1}/${model.pages.length}`, progress: 0 });
      const canvas = await renderPageToCanvas(source.pdfjsDoc, p.pageIndex, { rotation: p.rotation, targetWidth: Math.round(pdfjsPage.getViewport({ scale: 300 / 72 }).width) });
      const { data } = await worker.recognize(canvas);
      out += data.text;
    }
    out += "\n\n";
  }
  return out;
}

export async function ocrMakeSearchable(model, { onProgress, minConfidence = 0 } = {}) {
  const worker = await getWorker(onProgress);
  const doc = await model.materialize();
  const helv = await doc.embedFont(StandardFonts.Helvetica);

  for (let i = 0; i < model.pages.length; i++) {
    const p = model.pages[i];
    const source = model.sources.get(p.sourceId);
    const pdfjsPage = await source.pdfjsDoc.getPage(p.pageIndex + 1);
    if (await hasRealText(pdfjsPage)) continue; // already has a text layer

    onProgress?.({ status: `recognizing page ${i + 1}/${model.pages.length}`, progress: 0 });
    const dpi = 300;
    const viewport = pdfjsPage.getViewport({ scale: dpi / 72, rotation: p.rotation });
    const canvas = await renderPageToCanvas(source.pdfjsDoc, p.pageIndex, { rotation: p.rotation, targetWidth: Math.round(viewport.width) });
    const { data } = await worker.recognize(canvas, {}, { blocks: true, text: true });

    const pdfPage = doc.getPage(i);
    const pxToPt = 72 / dpi;
    const pageHeightPt = pdfPage.getHeight();

    for (const block of data.blocks || []) {
      for (const para of block.paragraphs) {
        for (const line of para.lines) {
          for (const word of line.words) {
            if (!word.text.trim() || word.confidence < minConfidence) continue;
            const { x0, y1 } = word.bbox;
            const heightPt = (word.bbox.y1 - word.bbox.y0) * pxToPt;
            const xPt = x0 * pxToPt;
            const baselineYPt = pageHeightPt - y1 * pxToPt;
            const fontSize = Math.max(1, heightPt * 0.85);
            // Invisible (opacity 0) text doesn't need to visually match the
            // scan's glyph widths - it only has to sit near the right spot so
            // search/selection line up with what's on screen underneath.
            try {
              pdfPage.drawText(sanitize(word.text), {
                x: xPt, y: baselineYPt, size: fontSize, font: helv, opacity: 0,
              });
            } catch {
              /* a handful of OCR'd characters the font can't place - skip them */
            }
          }
        }
      }
    }
  }

  await model.replaceAllPages(model.pages.map((p) => p.uid), doc);
}

function sanitize(text) {
  return [...text].map((c) => (c.codePointAt(0) < 256 ? c : "?")).join("");
}

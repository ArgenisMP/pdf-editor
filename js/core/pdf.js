// pdf.js renders and reads pages; pdf-lib writes them.
import * as pdfjsLib from "../../vendor/pdfjs/pdf.min.mjs";

const PDFJS_DIR = new URL("../../vendor/pdfjs/", import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_DIR + "pdf.worker.min.mjs";

export { pdfjsLib };
export const PDFLib = await import("../../vendor/pdf-lib/pdf-lib.esm.min.js");

// One background worker for everything: each extra one costs a phone real memory.
let worker = null;

/**
 * `preview` shrinks large pictures while they're decoded, off the main thread.
 * It's for thumbnails only: anything that exports or reads a page needs them whole.
 */
export function openPdfJs(bytes, password, { preview = false } = {}) {
  if (!worker || worker.destroyed) worker = new pdfjsLib.PDFWorker();
  return pdfjsLib.getDocument({
    worker,
    data: bytes.slice(), // pdf.js transfers the buffer to its worker
    password,
    cMapUrl: PDFJS_DIR + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: PDFJS_DIR + "standard_fonts/",
    wasmUrl: PDFJS_DIR + "wasm/",
    isEvalSupported: false,
    fontExtraProperties: true, // font names and styles, for matching replacement text
    ...(preview && { canvasMaxAreaInBytes: 1.6e6 }),
  }).promise;
}

export function loadPdfLib(bytes) {
  return PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
}

export const viewRotation = (pdfjsPage, extra = 0) => (((pdfjsPage.rotate + extra) % 360) + 360) % 360;

/** Renders a page to a fresh canvas. `scale` is pixels per PDF point. */
export async function renderPage(pdfjsPage, { scale, rotation = viewRotation(pdfjsPage), signal } = {}) {
  const MAX_PIXELS = 16e6; // mobile browsers silently fail on larger canvases
  let viewport = pdfjsPage.getViewport({ scale, rotation });
  const area = viewport.width * viewport.height;
  if (area > MAX_PIXELS) viewport = pdfjsPage.getViewport({ scale: scale * Math.sqrt(MAX_PIXELS / area), rotation });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const task = pdfjsPage.render({ canvas, viewport });
  signal?.addEventListener("abort", () => task.cancel(), { once: true });
  await task.promise;
  return canvas;
}

export function canvasToBlob(canvas, type = "image/jpeg", quality = 0.92) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The image is too large for this device."))), type, quality));
}

export async function canvasToBytes(canvas, type, quality) {
  return new Uint8Array(await (await canvasToBlob(canvas, type, quality)).arrayBuffer());
}

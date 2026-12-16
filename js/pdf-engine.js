// Thin wrapper around the two vendored libraries:
//   pdf.js  -> rendering pages to canvas, reading text positions
//   pdf-lib -> building/editing the real PDF bytes
import * as pdfjsLib from "../vendor/pdfjs/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;

export { pdfjsLib };
export const PDFLib = await import("../vendor/pdf-lib/pdf-lib.esm.min.js");

export async function loadPdfJsDocument(arrayBuffer) {
  // pdf.js detaches/transfers the buffer; give it its own copy so the same
  // bytes can still be handed to pdf-lib (and kept around for undo/export).
  const copy = arrayBuffer.slice(0);
  const task = pdfjsLib.getDocument({ data: copy });
  return task.promise;
}

export async function loadPdfLibDocument(arrayBuffer) {
  return PDFLib.PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
}

const thumbCache = new Map(); // key: `${sourceId}:${pageIndex}:${rotation}:${width}` -> canvas

export function thumbKey(sourceId, pageIndex, rotation, width) {
  return `${sourceId}:${pageIndex}:${rotation}:${width}`;
}

export async function renderPageToCanvas(pdfjsDoc, pageIndex, { rotation = 0, targetWidth = 320 } = {}) {
  const page = await pdfjsDoc.getPage(pageIndex + 1);
  const baseViewport = page.getViewport({ scale: 1, rotation: (page.rotate + rotation) % 360 });
  const scale = targetWidth / baseViewport.width;
  const viewport = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });

  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d");
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas;
}

export async function getCachedThumb(pdfjsDoc, sourceId, pageIndex, rotation, targetWidth) {
  const key = thumbKey(sourceId, pageIndex, rotation, targetWidth);
  if (thumbCache.has(key)) return thumbCache.get(key);
  const canvas = await renderPageToCanvas(pdfjsDoc, pageIndex, { rotation, targetWidth });
  thumbCache.set(key, canvas);
  return canvas;
}

export function clearThumbCacheForSource(sourceId) {
  for (const key of thumbCache.keys()) {
    if (key.startsWith(sourceId + ":")) thumbCache.delete(key);
  }
}

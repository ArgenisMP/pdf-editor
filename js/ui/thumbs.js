// Page thumbnails: rendered only when scrolled into view, two at a time.
import { renderPage, viewRotation } from "../core/pdf.js";

const cache = new Map(); // key -> Promise<canvas>, least recently used first
const queue = [];
let running = 0;

export const thumbKey = (entry) => `${entry.sourceId}:${entry.pageIndex}:${entry.rotation}`;

function pump() {
  while (running < 2 && queue.length) {
    const job = queue.pop(); // newest request first: that's what is on screen
    running++;
    job().finally(() => { running--; pump(); });
  }
}

export function thumbnail(model, entry, width = 360) {
  const key = `${thumbKey(entry)}:${width}`;
  let promise = cache.get(key);
  if (promise) cache.delete(key);
  else {
    promise = new Promise((resolve, reject) => {
      queue.push(async () => {
        try {
          const page = await model.pdfPage(entry);
          const rotation = viewRotation(page, entry.rotation);
          const natural = page.getViewport({ scale: 1, rotation });
          resolve(await renderPage(page, { scale: width / Math.max(natural.width, natural.height * 0.75), rotation }));
        } catch (e) {
          cache.delete(key);
          reject(e);
        }
      });
      pump();
    });
  }
  cache.set(key, promise);
  if (cache.size > 160) cache.delete(cache.keys().next().value);
  return promise;
}

/** A canvas can only be in one place, so each use gets its own copy. */
export function copyCanvas(source) {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  canvas.getContext("2d").drawImage(source, 0, 0);
  return canvas;
}

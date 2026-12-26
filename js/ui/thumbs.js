// Page thumbnails: rendered only when near the screen, never while the list is
// flying past, and forgotten again when memory matters.
import { renderPage, viewRotation } from "../core/pdf.js";

const LIMIT = matchMedia("(pointer: coarse)").matches ? 60 : 160;
const cache = new Map(); // key -> canvas, least recently used first
const queue = []; // { key, run, wanted() }
const pending = new Map(); // key -> Promise<canvas | null>
let running = false;
let quietAt = 0;
let timer = 0;

export const thumbKey = (entry) => `${entry.sourceId}:${entry.pageIndex}:${entry.rotation}`;
const sized = (key, width) => `${key}:${width}`;

/** Drawing a page takes the same thread as scrolling, so wait while things move. */
export function holdThumbnails(ms = 130) {
  quietAt = performance.now() + ms;
}

function pump() {
  if (running || !queue.length) return;
  const wait = quietAt - performance.now();
  if (wait > 0) {
    clearTimeout(timer);
    timer = setTimeout(pump, wait);
    return;
  }
  // Newest request first: that's what is on screen. Skip what has scrolled away.
  const job = queue.pop();
  if (!job.wanted()) {
    job.drop();
    return pump();
  }
  running = true;
  job.run().finally(() => {
    running = false;
    // Give the browser a frame to respond to touches between pages.
    timer = setTimeout(pump, 0);
  });
}

function keep(key, canvas) {
  cache.delete(key);
  cache.set(key, canvas);
  if (cache.size > LIMIT) cache.delete(cache.keys().next().value);
}

/** Whatever is already drawn for this page, or null. Never renders. */
export const peekThumbnail = (entry, width = 360) => cache.get(sized(thumbKey(entry), width)) || null;

export function rememberThumbnail(entry, canvas, width = 360) {
  keep(sized(thumbKey(entry), width), canvas);
}

export function forgetThumbnails() {
  cache.clear();
}

/** @returns the thumbnail, or null if `wanted()` said no by the time its turn came. */
export function thumbnail(model, entry, wanted = () => true, width = 360) {
  const key = sized(thumbKey(entry), width);
  const ready = cache.get(key);
  if (ready) {
    keep(key, ready);
    return Promise.resolve(ready);
  }
  if (!pending.has(key)) {
    const askers = [];
    const promise = new Promise((resolve, reject) => {
      queue.push({
        wanted: () => askers.some((ask) => ask()),
        drop: () => { pending.delete(key); resolve(null); },
        run: async () => {
          try {
            const page = await model.previewPage(entry);
            const rotation = viewRotation(page, entry.rotation);
            const natural = page.getViewport({ scale: 1, rotation });
            const canvas = await renderPage(page, { scale: width / Math.max(natural.width, natural.height * 0.75), rotation });
            // Let go of the page's decoded pictures; on scans they're enormous.
            page.cleanup();
            keep(key, canvas);
            resolve(canvas);
          } catch (e) {
            reject(e);
          } finally {
            pending.delete(key);
          }
        },
      });
    });
    pending.set(key, { promise, askers });
  }
  const job = pending.get(key);
  job.askers.push(wanted);
  pump();
  return job.promise;
}

/** A canvas can only be in one place, so each use gets its own copy. */
export function copyCanvas(source) {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  canvas.getContext("2d").drawImage(source, 0, 0);
  return canvas;
}

/** The same picture turned a quarter, half or three-quarter turn clockwise. */
export function turnCanvas(source, degrees) {
  const sideways = degrees % 180 !== 0;
  const canvas = document.createElement("canvas");
  canvas.width = sideways ? source.height : source.width;
  canvas.height = sideways ? source.width : source.height;
  const ctx = canvas.getContext("2d");
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return canvas;
}

// Runs the image work off the main thread so the screen stays responsive.
import { findDocument } from "./detect.js";
import { straighten } from "./warp.js";
import { enhance } from "./enhance.js";
import { shrink, turn } from "./pixels.js";
import { createKernel } from "./kernel.js";
import { loadRust } from "./rust.js";

const kernel = createKernel({
  load: () => loadRust(new URL("./folio_scan.wasm", import.meta.url)),
  fallback: { findDocument, straighten, enhance, shrink, turn },
});

const photos = new Map(); // key -> { full, small }
const WHOLE = [[0, 0], [1, 0], [1, 1], [0, 1]];

const jobs = {
  load({ key, image }) {
    // Only the pages being worked on are held; a phone can't keep them all.
    while (photos.size >= 2) photos.delete(photos.keys().next().value);
    photos.set(key, { full: image, small: null });
    return {};
  },
  detect({ key }) {
    return kernel.run("findDocument", photos.get(key).full);
  },
  async render({ key, corners, mode, rotation, maxSide }) {
    const photo = photos.get(key);
    let source = photo.full;
    // For a preview, reduce first: sampling a huge photo sparsely would shimmer.
    if (maxSide < 2000) source = photo.small ||= await kernel.run("shrink", photo.full, 2200);
    const cropped = corners.some(([x, y], i) => Math.abs(x - WHOLE[i][0]) > 0.002 || Math.abs(y - WHOLE[i][1]) > 0.002);
    const flat = await kernel.run("straighten", source, corners, maxSide);
    const done = await kernel.run("enhance", flat, mode, cropped);
    const out = await kernel.run("turn", done, rotation);
    return { data: out.data, width: out.width, height: out.height, bilevel: !!done.bilevel, paper: flat.paper, cropped };
  },
};

async function handle({ id, type, ...args }) {
  try {
    if ((type === "detect" || type === "render") && !photos.has(args.key)) return self.postMessage({ id, missing: true });
    const result = await jobs[type](args);
    self.postMessage({ id, result }, result.data ? [result.data.buffer] : []);
  } catch (e) {
    self.postMessage({ id, error: e.message || String(e) });
  }
}

// One job at a time, in the order asked for.
let queue = Promise.resolve();
self.onmessage = ({ data }) => { queue = queue.then(() => handle(data)); };

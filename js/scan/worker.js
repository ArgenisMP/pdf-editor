// Runs the image work off the main thread so the screen stays responsive.
import { findDocument } from "./detect.js";
import { straighten } from "./warp.js";
import { enhance } from "./enhance.js";
import { shrink, turn } from "./pixels.js";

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
    return findDocument(photos.get(key).full);
  },
  render({ key, corners, mode, rotation, maxSide }) {
    const photo = photos.get(key);
    let source = photo.full;
    // For a preview, reduce first: sampling a huge photo sparsely would shimmer.
    if (maxSide < 2000) source = photo.small ||= shrink(photo.full, 2200);
    const cropped = corners.some(([x, y], i) => Math.abs(x - WHOLE[i][0]) > 0.002 || Math.abs(y - WHOLE[i][1]) > 0.002);
    const flat = straighten(source, corners, maxSide);
    const done = enhance(flat, mode, cropped);
    const out = turn(done, rotation);
    return { data: out.data, width: out.width, height: out.height, bilevel: !!done.bilevel, paper: flat.paper, cropped };
  },
};

self.onmessage = ({ data: { id, type, ...args } }) => {
  try {
    if ((type === "detect" || type === "render") && !photos.has(args.key)) return self.postMessage({ id, missing: true });
    const result = jobs[type](args);
    self.postMessage({ id, result }, result.data ? [result.data.buffer] : []);
  } catch (e) {
    self.postMessage({ id, error: e.message || String(e) });
  }
};

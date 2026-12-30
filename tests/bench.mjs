// How long the image work takes, JavaScript against Rust, on a 12-megapixel
// photo (or the largest real one in $FOLIO_PHOTOS). Run: node tests/bench.mjs
import { readFile } from "node:fs/promises";
import { straighten } from "../js/scan/warp.js";
import { enhance } from "../js/scan/enhance.js";
import { findDocument } from "../js/scan/detect.js";
import { loadRust } from "../js/scan/rust.js";
import { photo, realPhotos } from "./fixtures.mjs";

const rust = await loadRust(await readFile(new URL("../js/scan/folio_scan.wasm", import.meta.url)));
const js = { straighten, enhance, findDocument };
const CORNERS = [[0.1, 0.08], [0.9, 0.12], [0.95, 0.93], [0.05, 0.9]];

function median(work, runs = 5) {
  const times = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    work();
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[runs >> 1];
}

const largest = [...realPhotos()].sort((a, b) => b[1].data.length - a[1].data.length).slice(0, 1);
for (const [name, image] of [["made-up 3000x4000", photo("tilted", 3000, 4000)], ...largest]) {
  console.log(`${name} (${image.width}x${image.height})`);
  const flatPage = straighten(image, CORNERS, 3000);
  const parts = [
    ["page finding", (k) => k.findDocument(image)],
    ["straighten", (k) => k.straighten(image, CORNERS, 3000)],
    ["clean-up, colour", (k) => k.enhance(flatPage, "auto", true)],
    ["clean-up, B&W", (k) => k.enhance(flatPage, "bw", true)],
    ["both, colour", (k) => k.enhance(k.straighten(image, CORNERS, 3000), "auto", true)],
  ];
  for (const [part, work] of parts) {
    const [a, b] = [js, rust].map((k) => median(() => work(k)));
    console.log(`  ${part.padEnd(18)} JavaScript ${a.toFixed(0)} ms   Rust ${b.toFixed(0)} ms   ${((1 - b / a) * 100).toFixed(0)}% less time`);
  }
}

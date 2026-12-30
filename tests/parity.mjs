// The Rust scanner against the JavaScript one it replaces, on the same input.
// Run after rust/build.sh:  node --test tests/parity.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as pixels from "../js/scan/pixels.js";
import { loadRust } from "../js/scan/rust.js";
import { photo, everyPhoto } from "./fixtures.mjs";

let rust;
before(async () => { rust = await loadRust(await readFile(new URL("../js/scan/folio_scan.wasm", import.meta.url))); });

export function same(a, b, label) {
  assert.equal(a.width, b.width, `${label}: width`);
  assert.equal(a.height, b.height, `${label}: height`);
  assert.equal(Buffer.compare(Buffer.from(a.data.buffer, a.data.byteOffset, a.data.length), Buffer.from(b.data.buffer, b.data.byteOffset, b.data.length)), 0, `${label}: pixels differ`);
}

test("shrink and turn match byte for byte", () => {
  const images = [["1200x1600", photo("tilted")], ["1x1", photo("tilted", 1, 1)], ["4000x40", photo("tilted", 4000, 40)], ...everyPhoto()];
  for (const [name, image] of images) {
    for (const side of [500, 2200]) same(rust.shrink(image, side), pixels.shrink(image, side), `shrink ${name} ${side}`);
  }
  for (const [w, h] of [[1200, 1600], [1, 1], [4000, 40]]) {
    const image = photo("tilted", w, h);
    for (const degrees of [0, 90, 180, 270, -90]) same(rust.turn(image, degrees), pixels.turn(image, degrees), `turn ${w}x${h} ${degrees}`);
  }
});

test("an unchanged picture is handed back, not copied", () => {
  const image = photo("tilted", 300, 400);
  assert.equal(rust.shrink(image, 2200), image);
  assert.equal(rust.turn(image, 0), image);
});

// The Rust scanner against the JavaScript one it replaces, on the same input.
// Run after rust/build.sh:  node --test tests/parity.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as pixels from "../js/scan/pixels.js";
import * as js from "../js/scan/warp.js";
import * as tone from "../js/scan/enhance.js";
import * as edges from "../js/scan/detect.js";
import { loadRust } from "../js/scan/rust.js";
import { photo, flat, everyPhoto } from "./fixtures.mjs";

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

const CORNERS = {
  full: [[0, 0], [1, 0], [1, 1], [0, 1]],
  tilted: [[0.1, 0.08], [0.9, 0.12], [0.95, 0.93], [0.05, 0.9]],
  tiny: [[0.5, 0.5], [0.501, 0.5], [0.501, 0.501], [0.5, 0.501]],
};
const odd = () => [["1x1", photo("tilted", 1, 1)], ["4000x40", photo("tilted", 4000, 40)]];

/** Largest difference of any channel, and the share of pixels off by more than 2. */
export function apart(a, b) {
  let most = 0, over = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]), Math.abs(a.data[i + 3] - b.data[i + 3]));
    if (d > most) most = d;
    if (d > 2) over++;
  }
  return { most, share: over / (a.data.length / 4) };
}

test("straighten matches", () => {
  for (const [name, image] of [...odd(), ...everyPhoto()]) {
    for (const [shape, corners] of Object.entries(CORNERS)) {
      for (const side of [900, 3000]) {
        const label = `straighten ${name} ${shape} ${side}`;
        const a = rust.straighten(image, corners, side), b = js.straighten(image, corners, side);
        assert.deepEqual([a.width, a.height, a.paper], [b.width, b.height, b.paper], label);
        assert.ok(apart(a, b).most <= 1, `${label}: differs by ${apart(a, b).most}`);
      }
    }
  }
});

test("enhance matches", () => {
  const pictures = [...everyPhoto()].map(([name, image]) => [name, js.straighten(image, CORNERS.full, 1600)]);
  for (const [name, image] of [...odd(), ...pictures]) {
    for (const mode of ["auto", "gray", "bw"]) {
      for (const cropped of [true, false]) {
        const label = `enhance ${name} ${mode} cropped=${cropped}`;
        // enhance may whiten its own input's copy, never the input.
        const a = rust.enhance(image, mode, cropped), b = tone.enhance(image, mode, cropped);
        assert.deepEqual([a.width, a.height, !!a.bilevel, a.kept], [b.width, b.height, !!b.bilevel, b.kept], label);
        const { share } = apart(a, b);
        assert.ok(share <= 0.001, `${label}: ${(share * 100).toFixed(3)}% of pixels differ`);
      }
    }
  }
  const image = photo("tilted", 30, 40);
  assert.equal(rust.enhance(image, "photo"), image);
});

test("findDocument matches", () => {
  const white = ["white", flat(800, 1000)];
  for (const [name, image] of [...odd(), white, ...everyPhoto()]) {
    const a = rust.findDocument(image), b = edges.findDocument(image);
    const label = `findDocument ${name}: rust ${JSON.stringify(a)} js ${JSON.stringify(b)}`;
    assert.equal(a.open, b.open, label);
    assert.equal(a.photo, b.photo, label);
    assert.ok(Math.abs(a.confidence - b.confidence) <= 0.02, label);
    assert.ok(Math.abs(a.paper - b.paper) <= 0.01, label);
    a.corners.forEach(([x, y], i) => assert.ok(Math.abs(x - b.corners[i][0]) <= 0.002 && Math.abs(y - b.corners[i][1]) <= 0.002, label));
  }
});

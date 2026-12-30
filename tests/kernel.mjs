// The switch between Rust and JavaScript. Run: node --test tests/kernel.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createKernel } from "../js/scan/kernel.js";
import { loadRust } from "../js/scan/rust.js";
import { straighten } from "../js/scan/warp.js";
import { photo } from "./fixtures.mjs";

const quiet = async (work) => {
  const warn = console.warn;
  console.warn = () => {};
  try { return await work(); } finally { console.warn = warn; }
};

test("a failed load uses JavaScript", () => quiet(async () => {
  const k = createKernel({ load: () => Promise.reject(new Error("no simd")), fallback: { turn: () => "js" } });
  assert.equal(await k.run("turn"), "js");
  assert.equal(k.kind(), "js");
}));

test("a trap reruns in JavaScript and stays there", () => quiet(async () => {
  let rustCalls = 0;
  const k = createKernel({
    load: async () => ({ turn: () => { rustCalls++; throw new WebAssembly.RuntimeError("unreachable"); } }),
    fallback: { turn: () => "js" },
  });
  assert.equal(await k.run("turn"), "js");
  assert.equal(await k.run("turn"), "js");
  assert.equal(rustCalls, 1);
}));

test("Rust is used when it loads, and loaded once", async () => {
  let loads = 0;
  const k = createKernel({ load: async () => { loads++; return { turn: (x) => `rust ${x}` }; }, fallback: { turn: () => "js" } });
  assert.deepEqual(await Promise.all([k.run("turn", 1), k.run("turn", 2)]), ["rust 1", "rust 2"]);
  assert.equal(k.kind(), "rust");
  assert.equal(loads, 1);
});

test("twenty pages in a row: memory stops growing after the second", async () => {
  const rust = await loadRust(await readFile(new URL("../js/scan/folio_scan.wasm", import.meta.url)));
  const image = photo("tilted", 1500, 2000);
  let second = 0;
  for (let page = 1; page <= 20; page++) {
    const found = rust.findDocument(image);
    rust.enhance(straighten(image, found.corners, 3000), page % 2 ? "auto" : "bw", true);
    if (page === 2) second = rust.memory.buffer.byteLength;
  }
  assert.equal(rust.memory.buffer.byteLength, second);
});

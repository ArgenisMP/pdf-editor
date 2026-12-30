# Rust Scan Engine (stage 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Do the scanner's image work (page finding, straightening, clean-up) in Rust, with the same results and less time.

**Architecture:** A dependency-free Rust crate compiled to one `.wasm` file, loaded by the existing scan worker. A small JavaScript wrapper gives the Rust functions the same signatures as today's JavaScript ones, so the worker can use either, and the JavaScript stays as the fallback.

**Tech Stack:** Rust 1.97, `wasm32-unknown-unknown` with `simd128`, hand-written `extern "C"` exports (no wasm-bindgen), Node 22 `node:test`, Playwright for the browser checks.

**Spec:** `docs/superpowers/specs/2026-12-30-rust-engine-design.md`

## Global Constraints

- Static site, no server; works offline once loaded, on the website and in the APK.
- The compiled `js/scan/folio_scan.wasm` is committed; running the app needs no Rust toolchain.
- Without the WebAssembly part, or if it fails, the app must still work.
- Screens, and how scans look, do not change.
- A Rust part replaces the JavaScript one only if results match and it is measurably faster or uses less memory. "Faster" means at least 25% less time.
- No crate dependencies.

**What "results match" means** (compared with today's JavaScript on the same input):

| Function | Match |
|---|---|
| `shrink`, `turn` | byte-identical |
| `straighten` | same size and paper name; no channel differs by more than 1 |
| `enhance` | same size and flags; at most 0.1% of pixels have a channel differing by more than 2 |
| `findDocument` | each corner within 0.002; confidence within 0.02; `open` and `photo` equal; `paper` within 0.01 |

**Porting rules** (where Rust and JavaScript differ silently):

- Compute in `f64`; store in `f32` wherever the JavaScript uses `Float32Array`.
- Writing to `Uint8ClampedArray` rounds half to even: `clamp(0.0, 255.0).round_ties_even()`.
- `Math.round(x)` is `(x + 0.5).floor()`, not `f64::round`.
- `x | 0` truncates toward zero.
- JavaScript's array sort is stable: use `sort_by` with `partial_cmp`.

## Review Focus

1. A 12-megapixel photo on a phone short of memory: the Rust part runs out, and the page must still be scanned, by JavaScript (Task 5).
2. The `.wasm` file fails to load (no SIMD, blocked, missing): scanning works as before, with no error shown (Task 5).
3. Tiny or extreme shapes (1×1, 4000×40): no crash, same answer as JavaScript (Tasks 1 to 4).
4. Twenty pages scanned in a row: memory stops growing after the second (Task 5).
5. Updating an installed app, then going offline: scanning still has its `.wasm` file (Task 5).

---

### Task 1: Crate, boundary, and the two small functions

**Files:**
- Create: `rust/Cargo.toml`, `rust/src/lib.rs`, `rust/src/pixels.rs`, `rust/build.sh`, `js/scan/rust.js`, `tests/fixtures.mjs`, `tests/parity.mjs`
- Modify: `.gitignore` (add `rust/target/`)

**Interfaces:**
- Produces (Rust): `struct Image { data: Vec<u8>, width: usize, height: usize }`; `pixels::shrink(&Image, max_side: usize) -> Image`; `pixels::turn(&Image, degrees: i32) -> Image`.
- Produces (boundary): `alloc(len) -> *mut u8`, `dealloc(ptr, len)`; each image function takes `(ptr, width, height, …)` and returns a pointer to four `u32`: output pointer, width, height, flags.
- Produces (JS, `js/scan/rust.js`): `export async function loadRust(source)` (URL or bytes) resolving to `{ shrink, turn, memory }`, with the signatures of `js/scan/pixels.js`; later tasks add `straighten`, `enhance`, `findDocument`. It rejects if the module cannot be compiled.
- Produces (tests): `photo(kind, width, height)` returning `{data, width, height}`, deterministic, for kinds `tilted`, `shadow`, `pale`, `flyer`, `screenshot`, `dark`; `realPhotos()` reading `name.raw` + `name.size` pairs from `$FOLIO_PHOTOS`, empty if unset.

- [ ] **Step 1: Write the failing test** in `tests/parity.mjs`

```js
test("shrink and turn match byte for byte", async () => {
  const rust = await loadRust(await readFile("js/scan/folio_scan.wasm"));
  for (const [w, h] of [[1200, 1600], [1, 1], [4000, 40]]) {
    const image = photo("tilted", w, h);
    for (const side of [500, 2200]) assert.deepEqual(rust.shrink(image, side), js.shrink(image, side));
    for (const deg of [0, 90, 180, 270]) assert.deepEqual(rust.turn(image, deg), js.turn(image, deg));
  }
});
```

- [ ] **Step 2:** Run `node --test tests/parity.mjs`. Expected: FAIL, the `.wasm` file does not exist.
- [ ] **Step 3:** Implement the crate, the boundary and `loadRust`. `rust/build.sh` builds with `RUSTFLAGS="-C target-feature=+simd128"`, `opt-level=3`, `lto=true`, `panic="abort"`, and copies the result to `js/scan/folio_scan.wasm`.
- [ ] **Step 4:** Run `rust/build.sh && node --test tests/parity.mjs`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 2: Straightening

**Files:** Create `rust/src/warp.rs`; modify `rust/src/lib.rs`, `js/scan/rust.js`, `tests/parity.mjs`.

**Interfaces:**
- Consumes: `Image`.
- Produces: `warp::straighten(&Image, corners: [[f64; 2]; 4], max_side: usize) -> (Image, Paper)`, `enum Paper { None, A4, Letter }`; JS `straighten(image, corners, maxSide = 3000)` returning `{data, width, height, paper}` with `paper` one of `""`, `"a4"`, `"letter"`.

- [ ] **Step 1:** Add the test `straighten matches`: every fixture and real photo, with corners `FULL`, `[[0.1,0.08],[0.9,0.12],[0.95,0.93],[0.05,0.9]]` and a near-degenerate `[[0.5,0.5],[0.501,0.5],[0.501,0.501],[0.5,0.501]]`, `maxSide` 900 and 3000; assert the table's `straighten` row.
- [ ] **Step 2:** Run it. Expected: FAIL, `rust.straighten is not a function`.
- [ ] **Step 3:** Port `js/scan/warp.js` under the porting rules.
- [ ] **Step 4:** Rebuild and run all parity tests. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 3: Clean-up, and the first speed check

**Files:** Create `rust/src/enhance.rs`, `tests/bench.mjs`; modify `rust/src/lib.rs`, `js/scan/rust.js`, `tests/parity.mjs`.

**Interfaces:**
- Produces: `enum Mode { Auto, Gray, Bw }`, `enhance::enhance(&Image, Mode, cropped: bool) -> (Image, flags)`; JS `enhance(image, mode, cropped = false)` returning `{data, width, height}` plus `bilevel: true` or `kept: "colours"` as today. Mode `"photo"` returns the input without calling Rust.

- [ ] **Step 1:** Add the test `enhance matches`: every fixture and real photo, straightened to 1600, modes `auto`, `gray`, `bw`, `cropped` true and false; plus sizes 1×1 and 4000×40. Assert the table's `enhance` row.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Port `js/scan/enhance.js`.
- [ ] **Step 4:** Rebuild and run all parity tests. Expected: PASS.
- [ ] **Step 5:** Write `tests/bench.mjs`: median time of `straighten` then `enhance` (`auto` and `bw`) on 3000×4000 input, JavaScript against Rust, five runs each.
- [ ] **Step 6:** Run it. **If Rust is less than 25% faster here, stop and report to the owner**: this is the heaviest work, so the rest is unlikely to pay.
- [ ] **Step 7:** Commit.

### Task 4: Page finding

**Files:** Create `rust/src/detect.rs`; modify `rust/src/lib.rs`, `js/scan/rust.js`, `tests/parity.mjs`, `tests/bench.mjs`.

**Interfaces:**
- Consumes: `pixels::shrink`.
- Produces: `detect::find_document(&Image) -> Found { corners: [[f64; 2]; 4], confidence: f64, open: u32, paper: f64, photo: bool }`; returned across the boundary as 12 `f64`; JS `findDocument(image)` returning the same object shape as `js/scan/detect.js`.

- [ ] **Step 1:** Add the test `findDocument matches`: every fixture and real photo, plus 1×1, 4000×40 and a flat white image. Assert the table's `findDocument` row.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Port `findDocument` and what it uses from `js/scan/detect.js` (`ordered` and `FULL` stay in JavaScript for the screens).
- [ ] **Step 4:** Rebuild and run all parity tests. Expected: PASS.
- [ ] **Step 5:** Add `findDocument` to the bench and run it. Record the figures.
- [ ] **Step 6:** Commit.

### Task 5: Use it in the app

**Files:** Modify `js/scan/worker.js`, `sw.js`; create `js/scan/kernel.js`, `tests/kernel.mjs`, `tests/browser.js`.

**Interfaces:**
- Produces: `createKernel({ load, fallback })` in `js/scan/kernel.js`, returning `{ run(name, ...args), kind() }`; `kind()` is `"rust"` or `"js"`. A failed load, or any throw from a Rust call, switches to `fallback` for the rest of the worker's life and reruns that call there (a trapped module is not reused).

- [ ] **Step 1: Write the failing tests** in `tests/kernel.mjs`

```js
test("a failed load uses JavaScript", async () => {
  const k = createKernel({ load: () => Promise.reject(new Error("no simd")), fallback: { turn: () => "js" } });
  assert.equal(await k.run("turn"), "js");
  assert.equal(k.kind(), "js");
});
test("a trap reruns in JavaScript and stays there", async () => {
  let rustCalls = 0;
  const k = createKernel({ load: async () => ({ turn: () => { rustCalls++; throw new WebAssembly.RuntimeError("unreachable"); } }), fallback: { turn: () => "js" } });
  assert.equal(await k.run("turn"), "js");
  assert.equal(await k.run("turn"), "js");
  assert.equal(rustCalls, 1);
});
```

- [ ] **Step 2:** Run `node --test tests/kernel.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `kernel.js`; make `worker.js` jobs go through it (the message handler becomes async, jobs still run one at a time). A trap detaches nothing: the source photo stays in JavaScript memory.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** In `sw.js`, add `js/scan/rust.js`, `js/scan/kernel.js` and `js/scan/folio_scan.wasm` to the precache list and raise `CACHE_NAME`.
- [ ] **Step 6:** Write `tests/browser.js` (Playwright, served over HTTP): scan a 3000×4000 fixture and save; repeat with the `.wasm` request blocked; repeat offline after one visit; scan 20 pages in one worker and read `memory.buffer.byteLength` after pages 2 and 20. Assert a PDF each time, no console errors, and equal memory readings.
- [ ] **Step 7:** Run it. Expected: all pass. Commit.

### Task 6: Measure in the browser, keep what earns its place, publish

**Files:** Modify `js/scan/kernel.js` (which functions use Rust), `README.md`, `rust/build.sh` notes.

- [ ] **Step 1:** Time `findDocument` and `straighten` + `enhance` in Chromium with 4× CPU slowdown, on the real photos, both ways.
- [ ] **Step 2:** For each of page finding and clean-up: keep Rust only if it takes at least 25% less time; otherwise that function stays on JavaScript.
- [ ] **Step 3:** Run every test. Rebuild the release APK with the existing signing key and `versionCode 2`.
- [ ] **Step 4:** Update `README.md` (where the Rust is, how to rebuild it, the fallback). Commit and push; confirm the Pages deployment succeeded.
- [ ] **Step 5:** Report the measured times, what is in Rust and what is not, and that neither was tried on a real phone unless it was.

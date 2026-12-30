// The Rust version of the scanner's page finding and clean-up (rust/, built into
// folio_scan.wasm), with the same signatures as the JavaScript ones so the
// worker can use either. No DOM, so it runs in a worker and in Node.

/** Downloads the module, giving up after `patience` ms: the scan is waiting. */
async function download(url, patience) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), patience);
  try {
    const response = await fetch(url, { signal: stop.signal });
    if (!response.ok) throw new Error(`The scanner module didn't load (${response.status}).`);
    return await response.arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}

/** @param source the module's URL or its bytes. Rejects if this browser can't run it. */
export async function loadRust(source, { patience = 8000 } = {}) {
  const bytes = source instanceof URL || typeof source === "string" ? await download(source, patience) : source;
  const { instance } = await WebAssembly.instantiate(bytes);
  const wasm = instance.exports;

  /** Copies a picture in; the Rust function it is passed to frees it. */
  function put({ data }) {
    const ptr = wasm.alloc(data.length) >>> 0;
    new Uint8Array(wasm.memory.buffer, ptr, data.length).set(data);
    return ptr;
  }

  /** Copies a result out and frees it. */
  function get(result) {
    const [ptr, width, height, flags] = new Uint32Array(wasm.memory.buffer, result >>> 0, 4);
    const length = width * height * 4;
    const data = new Uint8ClampedArray(wasm.memory.buffer.slice(ptr, ptr + length));
    wasm.dealloc(ptr, length);
    return { image: { data, width, height }, flags };
  }

  return {
    memory: wasm.memory,
    enhance(image, mode, cropped = false) {
      if (mode === "photo") return image;
      const code = mode === "gray" ? 1 : mode === "bw" ? 2 : 0;
      const out = get(wasm.enhance(put(image), image.width, image.height, code, cropped ? 1 : 0));
      if (out.flags & 1) out.image.bilevel = true;
      if (out.flags & 2) out.image.kept = "colours";
      return out.image;
    },
    findDocument(image) {
      const at = wasm.find_document(put(image), image.width, image.height) >>> 0;
      const v = new Float64Array(wasm.memory.buffer, at, 12);
      return {
        corners: [[v[0], v[1]], [v[2], v[3]], [v[4], v[5]], [v[6], v[7]]],
        confidence: v[8], open: v[9], paper: v[10], photo: v[11] === 1,
      };
    },
  };
}

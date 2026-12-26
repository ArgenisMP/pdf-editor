// The main thread's side of the scanning worker.
const MAX_SIDE = 4096; // a 12-megapixel photo; iPhones refuse bigger canvases

export async function decode(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => {
    throw new Error(`"${file.name}" isn't a picture this browser can read.`);
  });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  // Transparent pictures sit on white, not black.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

export function createScanEngine() {
  let worker = null;
  const calls = new Map();
  let next = 1;

  const start = () => {
    worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data: { id, result, error, missing } }) => {
      const call = calls.get(id);
      calls.delete(id);
      if (!call) return;
      if (error) call.reject(new Error(error));
      else call.resolve(missing ? null : result);
    };
    worker.onerror = () => {
      for (const call of calls.values()) call.reject(new Error("The scanner stopped unexpectedly."));
      calls.clear();
      worker.terminate();
      worker = null;
    };
  };

  const send = (message, transfer = []) => new Promise((resolve, reject) => {
    if (!worker) start();
    const id = next++;
    calls.set(id, { resolve, reject });
    worker.postMessage({ id, ...message }, transfer);
  });

  async function load(page) {
    const canvas = await decode(page.file);
    const { data, width, height } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    canvas.width = 0; // iPhones cap the memory all canvases may use together
    await send({ type: "load", key: page.key, image: { data, width, height } }, [data.buffer]);
  }

  /** Runs a job on a page, sending its photo again if the worker no longer has it. */
  async function on(page, message) {
    const result = await send({ ...message, key: page.key });
    if (result) return result;
    await load(page);
    return send({ ...message, key: page.key });
  }

  let queue = Promise.resolve();
  const inTurn = (work) => (queue = queue.then(work, work));

  return {
    detect: (page) => inTurn(() => on(page, { type: "detect" })),
    render: (page, { mode, maxSide }) => inTurn(() => on(page, { type: "render", corners: page.corners, rotation: page.rotation, mode, maxSide })),
    dispose() {
      worker?.terminate();
      worker = null;
      calls.clear();
    },
  };
}

// Small image operations on {data, width, height} (RGBA). No DOM, so they run
// in a worker.

/** Area-averaged reduction so that the longer side is at most `maxSide`. */
export function shrink(image, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  if (scale === 1) return image;
  const width = Math.max(1, Math.round(image.width * scale)), height = Math.max(1, Math.round(image.height * scale));
  const sums = new Float64Array(width * height * 3), counts = new Uint32Array(width * height);
  const { data } = image;
  const column = new Int32Array(image.width);
  for (let x = 0; x < image.width; x++) column[x] = Math.min(width - 1, (x * width / image.width) | 0);
  for (let y = 0; y < image.height; y++) {
    const row = Math.min(height - 1, (y * height / image.height) | 0) * width;
    for (let x = 0, i = y * image.width * 4; x < image.width; x++, i += 4) {
      const at = row + column[x], k = at * 3;
      sums[k] += data[i];
      sums[k + 1] += data[i + 1];
      sums[k + 2] += data[i + 2];
      counts[at]++;
    }
  }
  const out = new Uint8ClampedArray(width * height * 4);
  for (let p = 0, i = 0; p < width * height; p++, i += 4) {
    out[i] = sums[p * 3] / counts[p];
    out[i + 1] = sums[p * 3 + 1] / counts[p];
    out[i + 2] = sums[p * 3 + 2] / counts[p];
    out[i + 3] = 255;
  }
  return { data: out, width, height };
}

/** Quarter-turns clockwise. */
export function turn(image, degrees) {
  const quarter = (((degrees / 90) % 4) + 4) % 4;
  if (!quarter) return image;
  const { width: w, height: h, data } = image;
  const width = quarter === 2 ? w : h, height = quarter === 2 ? h : w;
  const from = new Uint32Array(data.buffer, data.byteOffset, w * h);
  const to = new Uint32Array(width * height);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = quarter === 1 ? x * width + (h - 1 - y) : quarter === 2 ? (h - 1 - y) * width + (w - 1 - x) : (w - 1 - x) * width + y;
      to[at] = from[y * w + x];
    }
  }
  return { data: new Uint8ClampedArray(to.buffer), width, height };
}

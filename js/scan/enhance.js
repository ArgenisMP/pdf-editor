// Makes a photographed page look scanned. The colour of the blank paper is
// worked out for every part of the sheet and divided away, which removes
// shadows, uneven light and colour casts together; then ink is deepened.

export const MODES = [["auto", "Color"], ["gray", "Gray"], ["bw", "B&W"], ["photo", "Original"]];

const luminance = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

function filter2d(src, w, h, radius, pick) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), window = new Float32Array(radius * 2 + 1);
  const clamp = (v, max) => (v < 0 ? 0 : v > max ? max : v);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    for (let d = -radius; d <= radius; d++) window[d + radius] = src[y * w + clamp(x + d, w - 1)];
    tmp[y * w + x] = pick(window);
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    for (let d = -radius; d <= radius; d++) window[d + radius] = tmp[clamp(y + d, h - 1) * w + x];
    out[y * w + x] = pick(window);
  }
  return out;
}
const highest = (a) => { let m = a[0]; for (let i = 1; i < a.length; i++) if (a[i] > m) m = a[i]; return m; };
const lowest = (a) => { let m = a[0]; for (let i = 1; i < a.length; i++) if (a[i] < m) m = a[i]; return m; };
const average = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s / a.length; };

/** A bright-but-not-brightest colour for every cell: print and glints are ignored. */
function cellColours(image, cell, gw, gh) {
  const { data, width, height } = image;
  const grid = [0, 1, 2].map(() => new Float32Array(gw * gh));
  const bins = [new Uint16Array(256), new Uint16Array(256), new Uint16Array(256)];
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      bins.forEach((b) => b.fill(0));
      let count = 0;
      for (let y = gy * cell; y < Math.min(height, (gy + 1) * cell); y += 2) {
        for (let x = gx * cell; x < Math.min(width, (gx + 1) * cell); x += 2) {
          const i = (y * width + x) * 4;
          bins[0][data[i]]++; bins[1][data[i + 1]]++; bins[2][data[i + 2]]++;
          count++;
        }
      }
      for (let c = 0; c < 3; c++) {
        let left = Math.max(1, count * 0.15), v = 255;
        while (v > 0 && (left -= bins[c][v]) > 0) v--;
        grid[c][gy * gw + gx] = v;
      }
    }
  }
  return grid;
}

/**
 * Marks which cells show blank paper. Light falls off gradually, while anything
 * printed (a photo, a coloured band, a shaded row) starts at an edge; so grow
 * regions across gradual change only, and take the largest as the paper.
 */
function blankPaper(maps, gw, gh) {
  const n = gw * gh;
  const [r, g, b] = maps;
  const light = new Float32Array(n), red = new Float32Array(n), blue = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    light[p] = luminance(r[p], g[p], b[p]) + 1;
    red[p] = r[p] / light[p];
    blue[p] = b[p] / light[p];
  }
  const ratio = (p, q) => Math.min(light[p], light[q]) / Math.max(light[p], light[q]);
  // A printed edge blurred by the camera is a short ramp with flat colour on
  // both sides. A shadow's edge is wider and has no such step.
  const step = (p, q) => {
    const d = q - p, a = p - d, b = q + d, aa = a - d, bb = b + d;
    if (aa < 0 || bb < 0 || aa >= n || bb >= n) return false;
    if (Math.abs(d) === 1 && ((aa / gw) | 0) !== ((bb / gw) | 0)) return false;
    return ratio(a, b) < 0.89 && ratio(aa, a) > 0.965 && ratio(b, bb) > 0.965;
  };
  const alike = (p, q) => ratio(p, q) > 0.885 && Math.abs(red[p] - red[q]) < 0.05 && Math.abs(blue[p] - blue[q]) < 0.05 && !step(p, q);
  const region = new Int32Array(n).fill(-1), regions = [], stack = [];
  for (let start = 0; start < n; start++) {
    if (region[start] >= 0) continue;
    const found = { size: 0, light: 0, red: 0, blue: 0, edge: 0 };
    const id = regions.push(found) - 1;
    region[start] = id;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop(), x = p % gw, y = (p / gw) | 0;
      found.size++;
      found.light += light[p];
      found.red += red[p];
      found.blue += blue[p];
      if (x === 0 || y === 0 || x === gw - 1 || y === gh - 1) found.edge++;
      for (const q of [x > 0 ? p - 1 : -1, x < gw - 1 ? p + 1 : -1, y > 0 ? p - gw : -1, y < gh - 1 ? p + gw : -1]) {
        if (q >= 0 && region[q] < 0 && alike(p, q)) { region[q] = id; stack.push(q); }
      }
    }
    for (const key of ["light", "red", "blue"]) found[key] /= found.size;
  }
  // Paper is pale and nearly colourless (allowing for a warm lamp), and it is
  // among the brightest things on the sheet. A blue flyer or a black card isn't.
  const bright = Float32Array.from(light).sort()[Math.floor(n * 0.95)];
  const pale = (x) => x.red < 1.34 && x.red > 0.74 && x.blue > 0.68 && x.blue < 1.36 && x.light > Math.max(70, bright * 0.55);
  const main = regions.filter(pale).reduce((best, x) => (!best || x.size * x.light > best.size * best.light ? x : best), null);
  if (!main || main.size < n * 0.06) return null;
  const sameHue = (x) => Math.abs(x.red - main.red) < 0.07 && Math.abs(x.blue - main.blue) < 0.07;
  for (const x of regions) {
    x.paper = x === main ||
      // White areas fenced off by a frame.
      (sameHue(x) && x.light > main.light * 0.93 && x.light < main.light * 1.12) ||
      // A hard-edged shadow: it comes in from the side of the page and keeps the paper's hue.
      (sameHue(x) && x.edge > 8 && x.size > n * 0.015 && x.light > main.light * 0.3 && x.light < main.light);
  }
  // Soft transitions can lead into tinted areas; hold every cell to the paper's own tint.
  return Uint8Array.from({ length: n }, (_, p) =>
    (regions[region[p]].paper && Math.abs(red[p] - main.red) < 0.085 && Math.abs(blue[p] - main.blue) < 0.085 ? 1 : 0));
}

/** Carries the light measured on blank paper smoothly across everything else. */
function fillIn(maps, known, gw, gh) {
  const have = known.slice();
  // First from the rim of each hole inwards…
  let left = have.reduce((s, v) => s + (v ? 0 : 1), 0);
  while (left > 0) {
    const reached = [];
    for (let y = 0, p = 0; y < gh; y++) for (let x = 0; x < gw; x++, p++) {
      if (have[p]) continue;
      let count = 0;
      const sum = [0, 0, 0];
      for (const q of [x > 0 ? p - 1 : -1, x < gw - 1 ? p + 1 : -1, y > 0 ? p - gw : -1, y < gh - 1 ? p + gw : -1]) {
        if (q < 0 || !have[q]) continue;
        count++;
        for (let c = 0; c < 3; c++) sum[c] += maps[c][q];
      }
      if (!count) continue;
      for (let c = 0; c < 3; c++) maps[c][p] = sum[c] / count;
      reached.push(p);
    }
    if (!reached.length) break;
    for (const p of reached) have[p] = 1;
    left -= reached.length;
  }
  // …then relax until the filled parts are smooth.
  const holes = [];
  for (let p = 0; p < known.length; p++) if (!known[p]) holes.push(p);
  for (let round = 0; round < 120; round++) {
    for (const p of holes) {
      const x = p % gw, y = (p / gw) | 0;
      for (const m of maps) {
        m[p] = ((x > 0 ? m[p - 1] : m[p]) + (x < gw - 1 ? m[p + 1] : m[p]) + (y > 0 ? m[p - gw] : m[p]) + (y < gh - 1 ? m[p + gw] : m[p])) / 4;
      }
    }
  }
}

/** The colour of the light on the paper, over a coarse grid. */
function paper(image) {
  const { width, height } = image;
  const cell = Math.max(6, Math.round(Math.max(width, height) / 220));
  const gw = Math.ceil(width / cell), gh = Math.ceil(height / cell);
  // Close over thick print and rules before looking for edges.
  const maps = cellColours(image, cell, gw, gh).map((g) => filter2d(filter2d(g, gw, gh, 2, highest), gw, gh, 2, lowest));
  const known = blankPaper(maps, gw, gh);
  if (!known) return null;
  // Cells touching print are half print; don't measure light from them.
  const sure = known.slice();
  for (let y = 0, p = 0; y < gh; y++) for (let x = 0; x < gw; x++, p++) {
    if (known[p] && ((x > 0 && !known[p - 1]) || (x < gw - 1 && !known[p + 1]) || (y > 0 && !known[p - gw]) || (y < gh - 1 && !known[p + gw]))) sure[p] = 0;
  }
  fillIn(maps, sure.some(Boolean) ? sure : known, gw, gh);
  return { maps: maps.map((m) => filter2d(m, gw, gh, 1, average)), gw, gh, cell };
}

/**
 * For pictures with no blank paper to judge the light by: the whole image as a
 * fraction of one overall white, so nothing changes colour.
 */
function plain(image) {
  const { data, width, height } = image;
  const bins = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < data.length; i += 4 * 11, n++) bins[Math.max(data[i], data[i + 1], data[i + 2])]++;
  let left = n * 0.01, white = 255;
  while (white > 160 && (left -= bins[white]) > 0) white--;
  const out = [0, 1, 2].map(() => new Float32Array(width * height));
  for (let p = 0, i = 0; p < width * height; p++, i += 4) for (let c = 0; c < 3; c++) out[c][p] = data[i + c] / white;
  return out;
}

/** Every pixel as a fraction of the paper behind it: 1 is blank paper. */
function flatten(image) {
  const { data, width, height } = image;
  const light = paper(image);
  if (!light) return null;
  const { maps, gw, gh, cell } = light;
  // Never brighten anything by much more than the paper itself needed.
  const level = Float32Array.from(maps[1]).sort()[Math.floor(maps[1].length * 0.9)];
  const floor = Math.max(24, level * 0.4);
  const out = [0, 1, 2].map(() => new Float32Array(width * height));
  const xs = new Int32Array(width), xf = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const g = Math.max(0, Math.min(gw - 1.001, (x + 0.5) / cell - 0.5));
    xs[x] = g | 0;
    xf[x] = g - xs[x];
  }
  for (let y = 0; y < height; y++) {
    const g = Math.max(0, Math.min(gh - 1.001, (y + 0.5) / cell - 0.5));
    const y0 = g | 0, fy = g - y0, y1 = Math.min(gh - 1, y0 + 1);
    for (let c = 0; c < 3; c++) {
      const m = maps[c], to = out[c];
      for (let x = 0, p = y * width, i = p * 4 + c; x < width; x++, p++, i += 4) {
        const x0 = xs[x], x1 = Math.min(gw - 1, x0 + 1), fx = xf[x];
        const top = m[y0 * gw + x0] * (1 - fx) + m[y0 * gw + x1] * fx;
        const bottom = m[y1 * gw + x0] * (1 - fx) + m[y1 * gw + x1] * fx;
        to[p] = data[i] / Math.max(floor, top * (1 - fy) + bottom * fy);
      }
    }
  }
  return out;
}

/** How dark the darkest ink is, so it can be taken to true black. */
function inkLevel(r, g, b) {
  const bins = new Uint32Array(128);
  let n = 0;
  for (let p = 0; p < r.length; p += 7, n++) bins[Math.min(127, (luminance(r[p], g[p], b[p]) * 100) | 0)]++;
  let left = n * 0.006, i = 0;
  while (i < 127 && (left -= bins[i]) > 0) i++;
  return Math.min(0.42, i / 100);
}

const WHITE = 0.95;

/** Sharpens the edges of the print, which perspective and focus soften. */
function sharpen(channel, w, h, amount) {
  const soft = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1, p = y * w + 1; x < w - 1; x++, p++) {
      soft[p] = (channel[p - w - 1] + 2 * channel[p - w] + channel[p - w + 1] + 2 * channel[p - 1] + 4 * channel[p] + 2 * channel[p + 1] + channel[p + w - 1] + 2 * channel[p + w] + channel[p + w + 1]) / 16;
    }
  }
  for (let y = 1; y < h - 1; y++) for (let x = 1, p = y * w + 1; x < w - 1; x++, p++) channel[p] += (channel[p] - soft[p]) * amount;
}

/** A careful improvement for anything that isn't ink on pale paper. */
function gentle(image, gray) {
  const { width, height } = image;
  const [r, g, b] = plain(image);
  const light = new Float32Array(width * height);
  for (let p = 0; p < light.length; p++) light[p] = luminance(r[p], g[p], b[p]);
  const sharp = light.slice();
  sharpen(sharp, width, height, 0.5);
  const out = new Uint8ClampedArray(width * height * 4);
  for (let p = 0, i = 0; p < light.length; p++, i += 4) {
    const lift = sharp[p] - light[p];
    for (let c = 0; c < 3; c++) out[i + c] = 255 * (gray ? sharp[p] : (c === 0 ? r : c === 1 ? g : b)[p] + lift);
    out[i + 3] = 255;
  }
  return { data: out, width, height, kept: "colours" };
}

function colour(image, gray) {
  const { width, height } = image;
  const flat = flatten(image);
  if (!flat) return gentle(image, gray);
  const [r, g, b] = flat;
  const black = inkLevel(r, g, b);
  const span = WHITE - black;
  const light = new Float32Array(width * height);
  for (let p = 0; p < light.length; p++) light[p] = luminance(r[p], g[p], b[p]);
  const sharp = light.slice();
  sharpen(sharp, width, height, 0.9);
  const out = new Uint8ClampedArray(width * height * 4);
  // A gentle curve darkens thin strokes without clogging the letters.
  const curve = new Float32Array(1025);
  for (let i = 0; i <= 1024; i++) curve[i] = Math.pow(i / 1024, 1.55) * 255;
  const tone = (v) => curve[v <= 0 ? 0 : v >= 1 ? 1024 : (v * 1024) | 0];
  for (let p = 0, i = 0; p < light.length; p++, i += 4) {
    const lift = sharp[p] - light[p];
    const y = tone((sharp[p] - black) / span);
    if (gray) out[i] = out[i + 1] = out[i + 2] = y;
    else {
      // Keep coloured ink coloured, but let near-white paper be pure white.
      const vivid = Math.max(r[p], g[p], b[p]) - Math.min(r[p], g[p], b[p]);
      const keep = vivid < 0.07 ? 0 : Math.min(1.25, (vivid - 0.07) * 9);
      out[i] = y + (tone((r[p] + lift - black) / span) - y) * keep;
      out[i + 1] = y + (tone((g[p] + lift - black) / span) - y) * keep;
      out[i + 2] = y + (tone((b[p] + lift - black) / span) - y) * keep;
    }
    out[i + 3] = 255;
  }
  return { data: out, width, height };
}

/** Black ink on white, judged against each neighbourhood (Sauvola). */
function blackAndWhite(image) {
  const { width, height } = image;
  const [r, g, b] = flatten(image) || plain(image);
  const light = new Float32Array(width * height);
  for (let p = 0; p < light.length; p++) light[p] = Math.min(1.05, luminance(r[p], g[p], b[p]));
  const black = inkLevel(r, g, b);
  sharpen(light, width, height, 0.8);
  const W = width + 1;
  const sum = new Float64Array(W * (height + 1)), squares = new Float64Array(W * (height + 1));
  for (let y = 0; y < height; y++) {
    let s = 0, q = 0;
    for (let x = 0; x < width; x++) {
      const v = light[y * width + x];
      s += v;
      q += v * v;
      sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + s;
      squares[(y + 1) * W + x + 1] = squares[y * W + x + 1] + q;
    }
  }
  const reach = Math.max(8, Math.round(Math.max(width, height) / 110));
  const solid = black + (WHITE - black) * 0.45; // unmistakably ink, even inside large dark areas
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, p = 0; y < height; y++) {
    const y0 = Math.max(0, y - reach), y1 = Math.min(height, y + reach + 1);
    for (let x = 0; x < width; x++, p++) {
      const x0 = Math.max(0, x - reach), x1 = Math.min(width, x + reach + 1);
      const n = (x1 - x0) * (y1 - y0);
      const mean = (sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0]) / n;
      const variance = (squares[y1 * W + x1] - squares[y0 * W + x1] - squares[y1 * W + x0] + squares[y0 * W + x0]) / n - mean * mean;
      const limit = mean * (1 + 0.11 * (Math.sqrt(Math.max(0, variance)) / 0.4 - 1));
      const v = light[p];
      const ink = v < solid || (v < limit && v < 0.82);
      const i = p * 4;
      out[i] = out[i + 1] = out[i + 2] = ink ? 0 : 255;
      out[i + 3] = 255;
    }
  }
  despeckle(out, width, height);
  return { data: out, width, height, bilevel: true };
}

/** Removes lone dots left by camera noise. */
function despeckle(data, w, h) {
  const smallest = Math.max(3, Math.round((w * h) / 900000));
  const seen = new Uint8Array(w * h), stack = [], blob = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || data[start * 4]) continue;
    seen[start] = 1;
    stack.push(start);
    blob.length = 0;
    let size = 0;
    while (stack.length) {
      const p = stack.pop(), x = p % w;
      size++;
      if (size <= smallest) blob.push(p);
      for (const n of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (n >= 0 && n < w * h && !seen[n] && !data[n * 4]) { seen[n] = 1; stack.push(n); }
      }
    }
    if (size < smallest) for (const p of blob) data[p * 4] = data[p * 4 + 1] = data[p * 4 + 2] = 255;
  }
}

/** Whitens dark slivers of desk left along the very edge of a cropped page. */
function cleanRim(out) {
  const { data, width, height } = out;
  const reach = Math.max(3, Math.round(Math.max(width, height) * 0.006));
  const dark = (i) => data[i] + data[i + 1] + data[i + 2] < 560;
  const sweep = (start, inward, along, count) => {
    for (let k = 0; k < count; k++) {
      // Only what is joined to the edge, so print near the margin is left alone.
      let last = -1;
      for (let d = 0; d < reach; d++) if (dark((start + k * along + d * inward) * 4)) last = d;
      if (last < 0 || !dark((start + k * along) * 4)) continue;
      for (let d = 0; d <= Math.min(reach - 1, last + 2); d++) {
        const i = (start + k * along + d * inward) * 4;
        data[i] = data[i + 1] = data[i + 2] = 255;
      }
    }
  };
  sweep(0, width, 1, width);
  sweep((height - 1) * width, -width, 1, width);
  sweep(0, 1, width, height);
  sweep(width - 1, -1, width, height);
  return out;
}

/** @param cropped whether the image was cut out of a larger photo */
export function enhance(image, mode, cropped = false) {
  if (mode === "photo") return image;
  const out = mode === "bw" ? blackAndWhite(image) : colour(image, mode === "gray");
  return cropped ? cleanRim(out) : out;
}

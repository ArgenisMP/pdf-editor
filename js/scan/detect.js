// Finds the sheet of paper in a photo. Two kinds of guess are made (straight
// lines that could be its edges, and blobs that differ from the surroundings)
// and each is judged by how well a real edge runs along all four sides.
import { shrink } from "./pixels.js";

export const FULL = [[0, 0], [1, 0], [1, 1], [0, 1]];
const SIZE = 500;

function planes({ data, width, height }) {
  const out = [0, 1, 2].map(() => new Float32Array(width * height));
  for (let p = 0, i = 0; p < width * height; p++, i += 4) {
    out[0][p] = data[i];
    out[1][p] = data[i + 1];
    out[2][p] = data[i + 2];
  }
  return out;
}

function blur(src, w, h) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const at = (v, max) => (v < 0 ? 0 : v > max ? max : v);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = y * w;
    tmp[r + x] = (src[r + at(x - 2, w - 1)] + 4 * src[r + at(x - 1, w - 1)] + 6 * src[r + x] + 4 * src[r + at(x + 1, w - 1)] + src[r + at(x + 2, w - 1)]) / 16;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    out[y * w + x] = (tmp[at(y - 2, h - 1) * w + x] + 4 * tmp[at(y - 1, h - 1) * w + x] + 6 * tmp[y * w + x] + 4 * tmp[at(y + 1, h - 1) * w + x] + tmp[at(y + 2, h - 1) * w + x]) / 16;
  }
  return out;
}

/** Strongest colour-channel gradient at every pixel. */
function gradients(channels, w, h) {
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h), mag = new Float32Array(w * h);
  for (const c of channels) {
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        const dx = c[p - w + 1] + 2 * c[p + 1] + c[p + w + 1] - c[p - w - 1] - 2 * c[p - 1] - c[p + w - 1];
        const dy = c[p + w - 1] + 2 * c[p + w] + c[p + w + 1] - c[p - w - 1] - 2 * c[p - w] - c[p - w + 1];
        const m = Math.hypot(dx, dy) / 4;
        if (m > mag[p]) { mag[p] = m; gx[p] = dx / 4; gy[p] = dy / 4; }
      }
    }
  }
  return { gx, gy, mag };
}

function percentile(values, fraction) {
  const bins = new Uint32Array(512);
  for (const v of values) bins[Math.min(511, v | 0)]++;
  let left = values.length * fraction;
  for (let i = 0; i < 512; i++) if ((left -= bins[i]) <= 0) return i;
  return 511;
}

/** Straight lines through edge pixels, as { t: angle, r: distance } of their normal form. */
function houghLines(g, w, h, threshold) {
  const STEP = 2, THETAS = 180;
  const diagonal = Math.ceil(Math.hypot(w, h));
  const rhos = Math.ceil((2 * diagonal) / STEP) + 1;
  const votes = new Float32Array(THETAS * rhos);
  const cos = new Float32Array(THETAS), sin = new Float32Array(THETAS);
  for (let t = 0; t < THETAS; t++) { cos[t] = Math.cos((t * Math.PI) / 180); sin[t] = Math.sin((t * Math.PI) / 180); }
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const p = y * w + x, m = g.mag[p];
      if (m < threshold) continue;
      // Keep only the crest of each edge.
      const ux = g.gx[p] / m, uy = g.gy[p] / m;
      const q = Math.round(uy) * w + Math.round(ux);
      if (g.mag[p + q] > m || g.mag[p - q] > m) continue;
      const angle = Math.round((Math.atan2(uy, ux) * 180) / Math.PI);
      for (let d = -6; d <= 6; d++) {
        const t = (((angle + d) % 180) + 180) % 180;
        votes[t * rhos + (((x * cos[t] + y * sin[t] + diagonal) / STEP) | 0)] += 1 - Math.abs(d) / 10;
      }
    }
  }
  const lines = [];
  const least = Math.min(w, h) * 0.12;
  while (lines.length < 18) {
    let best = 0, index = -1;
    for (let i = 0; i < votes.length; i++) if (votes[i] > best) { best = votes[i]; index = i; }
    if (best < least) break;
    const t = (index / rhos) | 0, r = index % rhos;
    lines.push({ t: cos[t], s: sin[t], r: (r + 0.5) * STEP - diagonal });
    for (let dt = -9; dt <= 9; dt++) {
      let tt = t + dt, rr = r;
      if (tt < 0 || tt >= THETAS) { tt = (tt + THETAS) % THETAS; rr = Math.round((2 * diagonal) / STEP) - r; }
      for (let dr = -8; dr <= 8; dr++) if (rr + dr >= 0 && rr + dr < rhos) votes[tt * rhos + rr + dr] = 0;
    }
  }
  return lines;
}

const meet = (a, b) => {
  const det = a.t * b.s - a.s * b.t;
  if (Math.abs(det) < 0.2) return null;
  return [(a.r * b.s - a.s * b.r) / det, (a.t * b.r - a.r * b.t) / det];
};

const area = (q) => Math.abs(q.reduce((s, [x, y], i) => { const [nx, ny] = q[(i + 1) % q.length]; return s + x * ny - nx * y; }, 0)) / 2;

/** Orders four points top-left, top-right, bottom-right, bottom-left. */
export function ordered(points) {
  const cx = points.reduce((s, p) => s + p[0], 0) / 4, cy = points.reduce((s, p) => s + p[1], 0) / 4;
  const around = [...points].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let first = 0;
  for (let i = 1; i < 4; i++) if (around[i][0] + around[i][1] < around[first][0] + around[first][1]) first = i;
  return [0, 1, 2, 3].map((i) => around[(first + i) % 4]);
}

function plausible(q, w, h) {
  if (q.some(([x, y]) => x < -w * 0.04 || y < -h * 0.04 || x > w * 1.04 || y > h * 1.04)) return false;
  for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
    const u = [a[0] - b[0], a[1] - b[1]], v = [c[0] - b[0], c[1] - b[1]];
    const cross = v[0] * u[1] - v[1] * u[0];
    if (cross <= 0) return false; // must stay convex
    const angle = (Math.acos((u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v) || 1)) * 180) / Math.PI;
    if (angle < 40 || angle > 140) return false;
    if (Math.hypot(...v) < Math.min(w, h) * 0.12) return false;
  }
  return area(q) > w * h * 0.1;
}

/** The colour of the blank paper inside an outline: a high value in each channel. */
function paperColour(q, channels, w, h) {
  const samples = [[], [], []];
  const [tl, tr, br, bl] = q;
  for (let v = 0; v < 16; v++) for (let u = 0; u < 16; u++) {
    const s = (u + 0.5) / 16, t = (v + 0.5) / 16;
    const x = (tl[0] * (1 - s) + tr[0] * s) * (1 - t) + (bl[0] * (1 - s) + br[0] * s) * t;
    const y = (tl[1] * (1 - s) + tr[1] * s) * (1 - t) + (bl[1] * (1 - s) + br[1] * s) * t;
    const p = Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0));
    for (let c = 0; c < 3; c++) samples[c].push(channels[c][p]);
  }
  return samples.map((list) => list.sort((a, b) => a - b)[Math.floor(list.length * 0.8)]);
}

/**
 * Whether blank paper carries on beyond side `i`: the same surface just inside
 * and outside it, or outside it the very colour of the paper within.
 */
function papery(q, i, paper, { nx, ny }, channels, w, h) {
  const [ax, ay] = q[i], [bx, by] = q[(i + 1) % 4];
  let same = 0, matching = 0, looked = 0;
  for (let k = 0; k < 30; k++) {
    const t = 0.08 + (0.84 * k) / 29;
    const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
    const ix = Math.round(x + nx * 9), iy = Math.round(y + ny * 9);
    if (ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
    const p = iy * w + ix;
    let alike = false, papers = false, outside = false;
    // Look a little further too: a title bar or rule can sit just past a false edge.
    for (const reach of [14, 26, 38, 52, 66]) {
      const ox = Math.round(x - nx * reach), oy = Math.round(y - ny * reach);
      if (ox < 0 || oy < 0 || ox >= w || oy >= h) break;
      outside = true;
      const o = oy * w + ox;
      let apart = 0, light = 0, fromPaper = 0;
      for (let c = 0; c < 3; c++) {
        apart = Math.max(apart, Math.abs(channels[c][p] - channels[c][o]));
        fromPaper = Math.max(fromPaper, Math.abs(channels[c][o] - paper[c]));
        light += channels[c][o];
      }
      if (reach === 14 && apart < 14 && light > 270) alike = true;
      if (fromPaper < 24 && light > 270) papers = true;
    }
    if (!outside) continue;
    looked++;
    if (alike) same++;
    if (papers) matching++;
  }
  return looked > 15 && (same > looked * 0.65 || matching > looked * 0.65);
}

/**
 * How many sides carry straight on past a corner with the same step in colour.
 * A sheet's edges stop at its corners; a box cut off by a printed line doesn't.
 */
function continues(q, sides, channels, w, h) {
  let count = 0;
  for (let i = 0; i < 4; i++) {
    const { step, nx, ny } = sides[i];
    const size = Math.hypot(...step);
    if (size < 4) continue;
    const [ax, ay] = q[i], [bx, by] = q[(i + 1) % 4];
    const length = Math.hypot(bx - ax, by - ay), dx = (bx - ax) / length, dy = (by - ay) / length;
    for (const [cx, cy, sign] of [[ax, ay, -1], [bx, by, 1]]) {
      let same = 0, looked = 0;
      for (let d = 9; d <= 45; d += 3) {
        const x = cx + dx * d * sign, y = cy + dy * d * sign;
        const ix = Math.round(x + nx * 5), iy = Math.round(y + ny * 5), ox = Math.round(x - nx * 5), oy = Math.round(y - ny * 5);
        if (Math.min(ix, ox, iy, oy) < 0 || Math.max(ix, ox) >= w || Math.max(iy, oy) >= h) continue;
        looked++;
        let along = 0;
        for (let c = 0; c < 3; c++) along += (channels[c][iy * w + ix] - channels[c][oy * w + ox]) * step[c];
        if (along > size * size * 0.55) same++;
      }
      if (looked > 6 && same > looked * 0.75) count++;
    }
  }
  return count;
}

/** How convincingly the four sides of `q` follow real edges, 0..1. */
function judge(q, channels, g, w, h, threshold) {
  const SAMPLES = 40;
  const sides = [];
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i], [bx, by] = q[(i + 1) % 4];
    const length = Math.hypot(bx - ax, by - ay);
    const nx = -(by - ay) / length, ny = (bx - ax) / length; // points into the quad
    let hits = 0, border = 0, seen = 0, brighter = 0;
    const mean = [0, 0, 0];
    for (let k = 0; k < SAMPLES; k++) {
      const t = 0.03 + (0.94 * k) / (SAMPLES - 1);
      const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
      const ox = Math.round(x - nx * 6), oy = Math.round(y - ny * 6);
      if (ox < 1 || oy < 1 || ox >= w - 1 || oy >= h - 1) { border++; continue; }
      let best = 0;
      for (let d = -3; d <= 3; d++) {
        const px = Math.round(x + nx * d), py = Math.round(y + ny * d);
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        const p = py * w + px;
        const along = Math.abs(g.gx[p] * nx + g.gy[p] * ny);
        if (along > best && along > g.mag[p] * 0.75) best = along;
      }
      if (best > threshold * 0.55) hits++;
      const ix = Math.round(x + nx * 6), iy = Math.round(y + ny * 6);
      if (ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
      seen++;
      let light = 0;
      for (let c = 0; c < 3; c++) {
        const d = channels[c][iy * w + ix] - channels[c][oy * w + ox];
        mean[c] += d;
        light += d;
      }
      if (light > 24) brighter++;
    }
    const inside = SAMPLES - border;
    // A side lying on the photo's own border says nothing either way.
    const support = (hits + border * 0.42) / SAMPLES;
    const contrast = seen ? Math.min(1, Math.hypot(...mean) / seen / 45) : 0.4;
    const lighter = seen ? brighter / seen : 0.4;
    // Same colour on both sides means a printed line, not the edge of the sheet.
    const printed = seen > SAMPLES / 2 && Math.hypot(...mean) / seen < 9 ? 0.55 : 1;
    sides.push({ score: (support * 0.6 + contrast * 0.2 + lighter * 0.2) * printed, border: inside < SAMPLES / 2, step: mean.map((m) => (seen ? m / seen : 0)), nx, ny });
  }
  const overrun = continues(q, sides, channels, w, h);
  const paper = paperColour(q, channels, w, h);
  for (let i = 0; i < 4; i++) if (papery(q, i, paper, sides[i], channels, w, h)) sides[i].score *= 0.6;
  const scores = sides.map((s) => s.score);
  const geometric = Math.pow(scores.reduce((p, s) => p * s, 1), 0.25);
  const borders = sides.filter((s) => s.border).length;
  return { score: (geometric * 0.65 + Math.min(...scores) * 0.35) * (borders > 2 ? 0.5 : 1) * Math.pow(0.7, overrun), borders };
}

function otsu(values) {
  const bins = new Uint32Array(256);
  for (const v of values) bins[Math.min(255, v | 0)]++;
  const total = values.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * bins[i];
  let below = 0, sumBelow = 0, best = 0, cut = 127;
  for (let i = 0; i < 256; i++) {
    below += bins[i];
    sumBelow += i * bins[i];
    if (!below || below === total) continue;
    const spread = below * (total - below) * (sumBelow / below - (sum - sumBelow) / (total - below)) ** 2;
    if (spread > best) { best = spread; cut = i; }
  }
  return cut;
}

function morph(mask, w, h, radius, grow) {
  const pass = (src, step, lines, length, stride) => {
    const out = new Uint8Array(src.length);
    for (let l = 0; l < lines; l++) {
      for (let i = 0; i < length; i++) {
        let v = grow ? 0 : 1;
        for (let d = -radius; d <= radius; d++) {
          const j = Math.max(0, Math.min(length - 1, i + d));
          const s = src[l * stride + j * step];
          if (grow ? s : !s) { v = grow ? 1 : 0; break; }
        }
        out[l * stride + i * step] = v;
      }
    }
    return out;
  };
  return pass(pass(mask, 1, h, w, w), w, w, h, 1);
}

/** The largest connected blob of `mask`, as its outline points per row. */
function largestBlob(mask, w, h) {
  const label = new Int32Array(w * h), stack = [];
  let best = 0, bestSize = 0, id = 0;
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || label[start]) continue;
    id++;
    let size = 0;
    stack.push(start);
    label[start] = id;
    while (stack.length) {
      const p = stack.pop(), x = p % w;
      size++;
      for (const n of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (n >= 0 && n < w * h && mask[n] && !label[n]) { label[n] = id; stack.push(n); }
      }
    }
    if (size > bestSize) { bestSize = size; best = id; }
  }
  if (bestSize < w * h * 0.1) return [];
  const points = [];
  for (let y = 0; y < h; y++) {
    let first = -1, last = -1;
    for (let x = 0; x < w; x++) if (label[y * w + x] === best) { if (first < 0) first = x; last = x; }
    if (first >= 0) points.push([first, y], [last, y]);
  }
  return points;
}

function hull(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length > 1) {
        const [ax, ay] = out[out.length - 2], [bx, by] = out[out.length - 1];
        if ((bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** The biggest four-cornered shape that fits a blob's convex outline. */
function quadOf(points) {
  let shape = hull(points);
  if (shape.length < 4) return null;
  // Drop the corner that matters least until a manageable number remain.
  while (shape.length > 24) {
    let least = Infinity, at = 0;
    for (let i = 0; i < shape.length; i++) {
      const lost = area([shape[(i + shape.length - 1) % shape.length], shape[i], shape[(i + 1) % shape.length]]);
      if (lost < least) { least = lost; at = i; }
    }
    shape.splice(at, 1);
  }
  let best = null, size = 0;
  const n = shape.length;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) {
    const q = [shape[a], shape[b], shape[c], shape[d]];
    const s = area(q);
    if (s > size) { size = s; best = q; }
  }
  return best && ordered(best);
}

function blobs(channels, w, h) {
  const n = w * h;
  const border = [[], [], []];
  for (let x = 0; x < w; x++) for (const y of [1, h - 2]) channels.forEach((c, i) => border[i].push(c[y * w + x]));
  for (let y = 0; y < h; y++) for (const x of [1, w - 2]) channels.forEach((c, i) => border[i].push(c[y * w + x]));
  const median = border.map((list) => list.sort((a, b) => a - b)[list.length >> 1]);
  const apart = new Float32Array(n), light = new Float32Array(n), pale = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const r = channels[0][p], g = channels[1][p], b = channels[2][p];
    apart[p] = Math.max(Math.abs(r - median[0]), Math.abs(g - median[1]), Math.abs(b - median[2]));
    light[p] = (r + g + b) / 3;
    pale[p] = Math.max(0, light[p] - (Math.max(r, g, b) - Math.min(r, g, b)));
  }
  return [apart, light, pale].map((map) => {
    const cut = otsu(map);
    let mask = new Uint8Array(n);
    for (let p = 0; p < n; p++) mask[p] = map[p] > cut ? 1 : 0;
    // Close up the print, then cut thin bridges to the background.
    mask = morph(morph(mask, w, h, 3, true), w, h, 3, false);
    mask = morph(morph(mask, w, h, 2, false), w, h, 2, true);
    return quadOf(largestBlob(mask, w, h));
  }).filter(Boolean);
}

/** Snaps each side onto the sharpest edge nearby, at higher resolution. */
function refine(q, image) {
  const { width: w, height: h, data } = image;
  const value = (x, y, c) => data[(y * w + x) * 4 + c];
  const reach = Math.max(6, Math.round(Math.max(w, h) * 0.008));
  const lines = q.map((a, i) => {
    const b = q[(i + 1) % 4];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dx = (b[0] - a[0]) / length, dy = (b[1] - a[1]) / length, nx = -dy, ny = dx;
    const found = [];
    for (let k = 0; k < 80; k++) {
      const t = 0.04 + (0.92 * k) / 79;
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      let best = 7, at = null;
      for (let d = -reach; d <= reach; d++) {
        const x1 = Math.round(x + nx * (d + 2)), y1 = Math.round(y + ny * (d + 2)), x0 = Math.round(x + nx * (d - 2)), y0 = Math.round(y + ny * (d - 2));
        if (x0 < 0 || y0 < 0 || x1 < 0 || y1 < 0 || x0 >= w || x1 >= w || y0 >= h || y1 >= h) continue;
        const step = Math.max(Math.abs(value(x1, y1, 0) - value(x0, y0, 0)), Math.abs(value(x1, y1, 1) - value(x0, y0, 1)), Math.abs(value(x1, y1, 2) - value(x0, y0, 2)));
        // Prefer the edge closest to the first guess when several are alike.
        const score = step * (1 - (0.3 * Math.abs(d)) / reach);
        if (score > best) { best = score; at = d; }
      }
      if (at !== null) found.push({ t: (t - 0.5) * length, d: at });
    }
    let offset = 0, slope = 0;
    if (found.length > 20) {
      // Fit d = offset + slope·t, ignoring stray hits more each round.
      let weights = found.map(() => 1);
      for (let round = 0; round < 6; round++) {
        let s = 0, st = 0, sd = 0, stt = 0, std = 0;
        found.forEach((p, j) => { const v = weights[j]; s += v; st += v * p.t; sd += v * p.d; stt += v * p.t * p.t; std += v * p.t * p.d; });
        const det = s * stt - st * st;
        if (Math.abs(det) < 1e-6) break;
        slope = (s * std - st * sd) / det;
        offset = (sd - slope * st) / s;
        weights = found.map((p) => 1 / (1 + ((p.d - offset - slope * p.t) / 1.5) ** 2));
      }
    }
    const mx = (a[0] + b[0]) / 2 + nx * offset, my = (a[1] + b[1]) / 2 + ny * offset;
    const ldx = dx + nx * slope, ldy = dy + ny * slope, norm = Math.hypot(ldx, ldy);
    const lt = -ldy / norm, ls = ldx / norm;
    return { t: lt, s: ls, r: lt * mx + ls * my };
  });
  return q.map((p, i) => {
    const hit = meet(lines[(i + 3) % 4], lines[i]);
    return hit && Math.hypot(hit[0] - p[0], hit[1] - p[1]) < reach * 2.5 ? hit : p;
  });
}

/** The most convincing four-sided outline at one sensitivity. */
function search(channels, w, h, threshold) {
  const g = gradients(channels, w, h);
  const limit = threshold(g);
  const lines = houghLines(g, w, h, limit);
  // The photo's own borders stand in for edges that are out of frame.
  lines.push({ t: 1, s: 0, r: 0 }, { t: 1, s: 0, r: w - 1 }, { t: 0, s: 1, r: 0 }, { t: 0, s: 1, r: h - 1 });
  const across = lines.filter((l) => Math.abs(l.s) > Math.abs(l.t)), down = lines.filter((l) => Math.abs(l.s) <= Math.abs(l.t));
  const candidates = blobs(channels, w, h);
  for (let a = 0; a < across.length; a++) for (let b = a + 1; b < across.length; b++) {
    for (let c = 0; c < down.length; c++) for (let d = c + 1; d < down.length; d++) {
      const corners = [meet(across[a], down[c]), meet(across[a], down[d]), meet(across[b], down[d]), meet(across[b], down[c])];
      if (corners.every(Boolean)) candidates.push(ordered(corners));
    }
  }
  let quad = null, top = 0, confidence = 0, open = 0;
  for (const q of candidates) {
    if (!plausible(q, w, h)) continue;
    const { score, borders } = judge(q, channels, g, w, h, limit);
    // Between equally good outlines, the bigger one is the page (not a box on it).
    const rank = score * Math.pow(area(q) / (w * h), 0.3);
    if (rank > top) { top = rank; quad = q; confidence = score; open = borders; }
  }
  return { quad, confidence, open };
}

/**
 * Whether the picture came out of a camera. Screenshots, scans and drawings
 * have runs of exactly equal pixels; a sensor never does.
 */
export function photographic({ data, width, height }) {
  let same = 0, seen = 0;
  const step = Math.max(1, Math.floor((width * height) / 20000));
  for (let p = 7; p < width * height - 1; p += step) {
    const i = p * 4;
    seen++;
    if (data[i] === data[i + 4] && data[i + 1] === data[i + 5] && data[i + 2] === data[i + 6]) same++;
  }
  return same / seen < 0.42;
}

/** Share of the area inside `q` (pixels of `small`) that looks like blank paper. */
function paperShare(small, q) {
  const { data, width, height } = small;
  const lights = new Float32Array(2500), colours = new Float32Array(2500);
  const [tl, tr, br, bl] = q;
  for (let v = 0, k = 0; v < 50; v++) {
    for (let u = 0; u < 50; u++, k++) {
      const s = (u + 0.5) / 50, t = (v + 0.5) / 50;
      const x = (tl[0] * (1 - s) + tr[0] * s) * (1 - t) + (bl[0] * (1 - s) + br[0] * s) * t;
      const y = (tl[1] * (1 - s) + tr[1] * s) * (1 - t) + (bl[1] * (1 - s) + br[1] * s) * t;
      const i = (Math.min(height - 1, Math.max(0, y | 0)) * width + Math.min(width - 1, Math.max(0, x | 0))) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2], high = Math.max(r, g, b);
      lights[k] = (r + g + b) / 3;
      colours[k] = high ? (high - Math.min(r, g, b)) / high : 0;
    }
  }
  const bright = Float32Array.from(lights).sort()[2250];
  let paper = 0;
  for (let k = 0; k < 2500; k++) if (lights[k] > bright * 0.55 && lights[k] > 70 && colours[k] < 0.36) paper++;
  return paper / 2500;
}

/**
 * @returns corners [TL, TR, BR, BL] as fractions of the image; confidence 0..1;
 * open: sides resting on the picture's own border; paper: share of blank paper
 * inside the outline; photo: whether it came out of a camera.
 */
export function findDocument(image) {
  const small = shrink(image, SIZE);
  const { width: w, height: h } = small;
  const channels = planes(small).map((c) => blur(c, w, h));
  const about = { photo: photographic(image) };
  let { quad, confidence, open } = search(channels, w, h, (g) => Math.max(9, percentile(g.mag, 0.93)));
  if (!quad || confidence < 0.5) {
    // Pale paper on a pale table: look again for much fainter edges (the print
    // on the page otherwise sets the bar), and be harder to convince.
    const soft = channels.map((c) => blur(c, w, h));
    const second = search(soft, w, h, (g) => Math.max(2.5, percentile(g.mag, 0.9) * 0.3));
    quad = second.confidence >= 0.8 ? second.quad : null;
    ({ confidence, open } = second);
  }
  if (!quad) return { ...about, corners: FULL.map((p) => [...p]), confidence: 0, open: 4, paper: 0 };

  const large = shrink(image, 1400);
  const k = large.width / w;
  const refined = refine(quad.map(([x, y]) => [x * k, y * k]), large);
  const clamp = (v) => Math.max(0, Math.min(1, v));
  return { ...about, corners: refined.map(([x, y]) => [clamp(x / large.width), clamp(y / large.height)]), confidence, open, paper: paperShare(small, quad) };
}

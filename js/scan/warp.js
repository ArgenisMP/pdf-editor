// Straightens the photographed sheet: estimates its true proportions from the
// perspective, then pulls each output pixel from the right place in the photo.

const A4 = 210 / 297;
const LETTER = 8.5 / 11;

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Width / height of the real rectangle whose corners (TL, TR, BR, BL, in
 * pixels) appear in a photo of the given size. A tilted page looks shorter than
 * it is; the way its sides converge tells by how much.
 * (Zhang & He, "Whiteboard scanning and image enhancement".)
 */
export function trueAspect(corners, width, height) {
  const [tl, tr, br, bl] = corners;
  const across = (Math.hypot(tr[0] - tl[0], tr[1] - tl[1]) + Math.hypot(br[0] - bl[0], br[1] - bl[1])) / 2;
  const down = (Math.hypot(bl[0] - tl[0], bl[1] - tl[1]) + Math.hypot(br[0] - tr[0], br[1] - tr[1])) / 2;
  const flat = across / down;
  const u = width / 2, v = height / 2;
  const [m1, m2, m3, m4] = [tl, tr, bl, br].map(([x, y]) => [x - u, y - v, 1]);
  const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
  const k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
  const n2 = [0, 1, 2].map((i) => k2 * m2[i] - m1[i]);
  const n3 = [0, 1, 2].map((i) => k3 * m3[i] - m1[i]);
  if (Math.abs(n2[2]) < 1e-4 || Math.abs(n3[2]) < 1e-4) return flat;
  const squared = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
  const size = Math.max(width, height);
  // Outside what a phone lens can have, the estimate is noise.
  if (!(squared > (size * 0.45) ** 2 && squared < (size * 2.5) ** 2)) return flat;
  const aspect = Math.sqrt((n2[0] ** 2 / squared + n2[1] ** 2 / squared + n2[2] ** 2) / (n3[0] ** 2 / squared + n3[1] ** 2 / squared + n3[2] ** 2));
  return aspect > flat * 0.6 && aspect < flat * 1.6 ? aspect : flat;
}

/** Snaps a near miss to a standard paper shape. */
export function paperShape(aspect) {
  const portrait = aspect <= 1;
  const ratio = portrait ? aspect : 1 / aspect;
  for (const [name, standard] of [["a4", A4], ["letter", LETTER]]) {
    if (Math.abs(ratio - standard) < standard * 0.033) return { aspect: portrait ? standard : 1 / standard, name };
  }
  return { aspect, name: "" };
}

/** The 3×3 mapping from a width×height rectangle onto the four corners. */
function mapping(corners, width, height) {
  const source = [[0, 0], [width, 0], [width, height], [0, height]];
  const rows = [];
  source.forEach(([x, y], i) => {
    const [X, Y] = corners[i];
    rows.push([x, y, 1, 0, 0, 0, -X * x, -X * y, X]);
    rows.push([0, 0, 0, x, y, 1, -Y * x, -Y * y, Y]);
  });
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(rows[r][col]) > Math.abs(rows[pivot][col])) pivot = r;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = rows[r][col] / rows[col][col];
      for (let c = col; c < 9; c++) rows[r][c] -= f * rows[col][c];
    }
  }
  return [...rows.map((r, i) => r[8] / r[i]), 1];
}

/**
 * @param corners TL, TR, BR, BL as fractions of the image
 * @param maxSide longest side of the result, in pixels
 */
export function straighten(image, corners, maxSide = 3000) {
  const { data, width: sw, height: sh } = image;
  const whole = corners.every(([x, y], i) => Math.abs(x - [0, 1, 1, 0][i]) < 0.002 && Math.abs(y - [0, 0, 1, 1][i]) < 0.002);
  const points = corners.map(([x, y]) => [x * sw, y * sh]);
  const shape = paperShape(whole ? sw / sh : trueAspect(points, sw, sh));
  // An uncut picture keeps its own proportions; it only counts as A4 or Letter
  // if it already is that shape, or it would be squeezed to fit.
  if (whole) {
    if (Math.abs(shape.aspect - sw / sh) > 0.004 * shape.aspect) shape.name = "";
    shape.aspect = sw / sh;
  }
  const [tl, tr, br, bl] = points;
  const across = Math.max(Math.hypot(tr[0] - tl[0], tr[1] - tl[1]), Math.hypot(br[0] - bl[0], br[1] - bl[1]));
  const down = Math.max(Math.hypot(bl[0] - tl[0], bl[1] - tl[1]), Math.hypot(br[0] - tr[0], br[1] - tr[1]));
  // Keep every pixel the camera gave the page, up to the limit.
  let height = Math.max(down, across / shape.aspect), width = height * shape.aspect;
  const fit = Math.min(1, maxSide / Math.max(width, height));
  width = Math.max(1, Math.round(width * fit));
  height = Math.max(1, Math.round(height * fit));
  // A hair inside the outline, so no sliver of desk shows along the edges.
  const inset = whole ? 0 : 0.0025;
  const centre = [(tl[0] + tr[0] + br[0] + bl[0]) / 4, (tl[1] + tr[1] + br[1] + bl[1]) / 4];
  const h = mapping(points.map(([x, y]) => [x + (centre[0] - x) * inset, y + (centre[1] - y) * inset]), width, height);
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) {
    const cy = y + 0.5;
    let X = h[0] * 0.5 + h[1] * cy + h[2], Y = h[3] * 0.5 + h[4] * cy + h[5], Z = h[6] * 0.5 + h[7] * cy + 1;
    for (let x = 0; x < width; x++, i += 4, X += h[0], Y += h[3], Z += h[6]) {
      let u = X / Z - 0.5, v = Y / Z - 0.5;
      u = u < 0 ? 0 : u > sw - 1.001 ? sw - 1.001 : u;
      v = v < 0 ? 0 : v > sh - 1.001 ? sh - 1.001 : v;
      const u0 = u | 0, v0 = v | 0, fu = u - u0, fv = v - v0;
      const a = (v0 * sw + u0) * 4, b = a + 4, c = a + sw * 4, d = c + 4;
      const wa = (1 - fu) * (1 - fv), wb = fu * (1 - fv), wc = (1 - fu) * fv, wd = fu * fv;
      out[i] = data[a] * wa + data[b] * wb + data[c] * wc + data[d] * wd;
      out[i + 1] = data[a + 1] * wa + data[b + 1] * wb + data[c + 1] * wc + data[d + 1] * wd;
      out[i + 2] = data[a + 2] * wa + data[b + 2] * wb + data[c + 2] * wc + data[d + 2] * wd;
      out[i + 3] = 255;
    }
  }
  return { data: out, width, height, paper: shape.name };
}

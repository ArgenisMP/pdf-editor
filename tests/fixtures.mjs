// Pictures for comparing the Rust scanner with the JavaScript one. The made-up
// ones are deterministic; real photographs are read from $FOLIO_PHOTOS if set
// (pairs of name.rgba + name.size holding "width height"), as they aren't ours
// to publish.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

export const KINDS = ["tilted", "shadow", "pale", "flyer", "screenshot", "dark"];

export function photo(kind, width = 1200, height = 1600) {
  let seed = 7 + KINDS.indexOf(kind);
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const data = new Uint8ClampedArray(width * height * 4);
  const screen = kind === "screenshot";
  const table = kind === "pale" ? [214, 210, 204] : [92, 68, 46];
  const sheet = kind === "flyer" ? [32, 96, 190] : kind === "pale" ? [236, 234, 229] : [228, 224, 214];
  const cos = Math.cos(0.09), sin = Math.sin(0.09);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const dx = x / width - 0.5, dy = y / height - 0.5;
      // Where this pixel falls on the sheet; the sheet is turned and foreshortened.
      const v = (dy * cos - dx * sin) / 0.76 + 0.5;
      const u = (dx * cos + dy * sin) / (0.72 * (1 + 0.12 * (v - 0.5))) + 0.5;
      let colour = table;
      if (screen) {
        colour = y < height * 0.08 ? [40, 44, 52] : [255, 255, 255];
        if (y > height * 0.1 && x > width * 0.06 && x < width * 0.9 && y % 40 < 12 && x % 23 < 15) colour = [20, 20, 20];
      } else if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
        colour = sheet;
        const line = Math.floor(v * 32), across = v * 32 - line;
        if (u > 0.1 && u < 0.9 - (line % 3) * 0.12 && v > 0.08 && v < 0.9 && across < 0.34 && Math.floor(u * 70 + line) % 5) {
          colour = kind === "flyer" ? [244, 244, 244] : [34, 34, 40];
        }
        if (u > 0.55 && u < 0.88 && v > 0.72 && v < 0.86) colour = [178, 40, 48];
      }
      let light = 1;
      if (!screen) light = 1.04 - 0.24 * (x / width);
      if (kind === "shadow" && x + y * 0.6 > width * 0.95) light *= 0.55;
      if (kind === "dark") light *= 0.36;
      const noise = screen ? 0 : (random() - 0.5) * 7;
      for (let c = 0; c < 3; c++) data[i + c] = colour[c] * light + noise;
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

export function flat(width, height, value = 255) {
  return { data: new Uint8ClampedArray(width * height * 4).fill(value), width, height };
}

export function* realPhotos() {
  const dir = process.env.FOLIO_PHOTOS;
  if (!dir || !existsSync(dir)) return;
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".rgba")).sort()) {
    const name = file.slice(0, -5);
    const [width, height] = readFileSync(join(dir, `${name}.size`), "utf8").trim().split(/\s+/).map(Number);
    yield [name, { data: new Uint8ClampedArray(readFileSync(join(dir, file))), width, height }];
  }
}

export function* everyPhoto() {
  for (const kind of KINDS) yield [kind, photo(kind)];
  yield* realPhotos();
}

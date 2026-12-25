// Drawing helpers. "View space" is the page exactly as it appears on screen:
// origin top-left, units in PDF points, rotation already applied.
import { PDFLib } from "./pdf.js";

const { StandardFonts, rgb, pushGraphicsState, popGraphicsState, concatTransformationMatrix, setLineJoin, LineJoinStyle } = PDFLib;

export function viewSpace(pdfjsPage, rotation) {
  const viewport = pdfjsPage.getViewport({ scale: 1, rotation });
  const [a, b, c, d, e, f] = viewport.transform; // user -> view
  const det = a * d - b * c;
  const inv = [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
  const H = viewport.height;
  // (x, y-up-from-bottom-of-view) -> user
  const matrix = [inv[0], inv[1], -inv[2], -inv[3], inv[2] * H + inv[4], inv[3] * H + inv[5]];
  return { width: viewport.width, height: H, matrix, viewport };
}

/** After this, pdf-lib draws with x = view x and y = view height - view y. */
export function beginView(page, space) {
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...space.matrix), setLineJoin(LineJoinStyle.Round));
}

export function endView(page) {
  page.pushOperators(popGraphicsState());
}

const FAMILY = {
  sans: ["Helvetica", "HelveticaBold", "HelveticaOblique", "HelveticaBoldOblique"],
  serif: ["TimesRoman", "TimesRomanBold", "TimesRomanItalic", "TimesRomanBoldItalic"],
  mono: ["Courier", "CourierBold", "CourierOblique", "CourierBoldOblique"],
};

export function fontCache(doc) {
  const cache = new Map();
  return async ({ serif, mono, bold, italic } = {}) => {
    const name = FAMILY[mono ? "mono" : serif ? "serif" : "sans"][(bold ? 1 : 0) + (italic ? 2 : 0)];
    if (!cache.has(name)) cache.set(name, await doc.embedFont(StandardFonts[name]));
    return cache.get(name);
  };
}

/** The built-in PDF fonts only cover Western European characters. */
export function canEncode(font, text) {
  try { font.encodeText(text.replace(/\n/g, " ")); return true; } catch { return false; }
}

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export function hexColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

const CSS_FAMILY = { sans: "Helvetica, Arial, sans-serif", serif: "'Times New Roman', Times, serif", mono: "'Courier New', Courier, monospace" };

export const cssFont = ({ size, bold, italic, serif, mono }) =>
  `${italic ? "italic " : ""}${bold ? "bold " : ""}${size}px ${CSS_FAMILY[mono ? "mono" : serif ? "serif" : "sans"]}`;

/** Text as a transparent image, for characters (emoji, non-Latin scripts) the PDF fonts lack. */
export function textImage(text, style) {
  const scale = 4;
  const lines = text.split("\n");
  const canvas = document.createElement("canvas");
  let ctx = canvas.getContext("2d");
  ctx.font = cssFont({ ...style, size: style.size * scale });
  const width = Math.max(1, ...lines.map((l) => ctx.measureText(l).width));
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(lines.length * style.size * 1.2 * scale);
  ctx = canvas.getContext("2d");
  ctx.font = cssFont({ ...style, size: style.size * scale });
  ctx.fillStyle = style.color;
  ctx.textBaseline = "alphabetic";
  lines.forEach((l, i) => ctx.fillText(l, 0, (i * 1.2 + 0.946) * style.size * scale));
  return { dataUrl: canvas.toDataURL("image/png"), width: canvas.width / scale, height: canvas.height / scale };
}

/** Draws replacement text where removed glyphs used to be (PDF user space). */
export async function drawReplacement(doc, page, fonts, info, text) {
  const font = await fonts(info.font);
  if (!text) return;
  let drawable = text;
  if (!canEncode(font, drawable)) drawable = [...drawable].map((c) => (canEncode(font, c) ? c : "?")).join("");
  // The stand-in font is rarely as wide as the original. Make up most of the difference
  // by resizing (so letter heights match too) and the rest by stretching.
  const natural = canEncode(font, info.text) ? font.widthOfTextAtSize(info.text, info.size) : 0;
  const ratio = natural > 0 && info.width > 0 && info.text.length >= 4 ? info.width / natural : 1;
  const size = info.size * clamp(1 + (ratio - 1) * 0.75, 0.9, 1.15);
  let stretch = clamp((ratio * info.size) / size, 0.9, 1.1);
  // Squeeze (never below 70%) if the new text would run into what follows.
  const width = font.widthOfTextAtSize(drawable, size) * stretch;
  const available = Math.max(info.width, info.room - size * 0.2);
  if (width > available) stretch *= Math.max(0.7, available / width);
  const [dx, dy] = info.dir, [ux, uy] = info.up;
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(dx * stretch, dy * stretch, ux, uy, info.start[0], info.start[1]));
  page.drawText(drawable, { x: 0, y: 0, size, font, color: hexColor(info.color), opacity: info.invisible ? 0 : 1 });
  page.pushOperators(popGraphicsState());
}

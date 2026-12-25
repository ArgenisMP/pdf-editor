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

// The built-in PDF fonts stop at Western European letters. For anything else
// (Łukasz, Dvořák, Greek, Cyrillic) a real font is embedded in the file.
const UNICODE_DIR = new URL("../../vendor/pdfjs/standard_fonts/", import.meta.url).href;
const UNICODE = ["Regular", "Bold", "Italic", "BoldItalic"];
let fontkitReady = null;
const unicodeFiles = new Map();

function unicodeFile(variant) {
  if (!unicodeFiles.has(variant)) {
    unicodeFiles.set(variant, (async () => {
      fontkitReady ||= import("../../vendor/fontkit/fontkit.umd.min.js").then(() => globalThis.fontkit);
      const fontkit = await fontkitReady;
      const response = await fetch(`${UNICODE_DIR}LiberationSans-${variant}.ttf`);
      if (!response.ok) throw new Error("A font couldn't be loaded. Connect to the internet once and try again.");
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { fontkit, bytes, face: fontkit.create(bytes) };
    })().catch((e) => { unicodeFiles.delete(variant); throw e; }));
  }
  return unicodeFiles.get(variant);
}

/**
 * fonts(style) gives the built-in font for a style. fonts(style, text) gives a
 * font that has every character of `text`, or null if none does.
 */
export function fontCache(doc) {
  const cache = new Map();
  const once = (key, make) => {
    if (!cache.has(key)) cache.set(key, make());
    return cache.get(key);
  };
  return async ({ serif, mono, bold, italic } = {}, text) => {
    const variant = (bold ? 1 : 0) + (italic ? 2 : 0);
    const name = FAMILY[mono ? "mono" : serif ? "serif" : "sans"][variant];
    const standard = await once(name, () => doc.embedFont(StandardFonts[name]));
    if (text === undefined || canEncode(standard, text)) return standard;
    const { fontkit, bytes, face } = await unicodeFile(UNICODE[variant]);
    if (![...text].every((c) => c === "\n" || face.hasGlyphForCodePoint(c.codePointAt(0)))) return null;
    return once(`unicode-${variant}`, () => {
      doc.registerFontkit(fontkit);
      return doc.embedFont(bytes, { subset: true });
    });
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
  if (!text) return;
  const plain = await fonts(info.font);
  const font = canEncode(plain, text) ? plain : await fonts(info.font, text);
  // The stand-in font is rarely as wide as the original. Make up most of the difference
  // by resizing (so letter heights match too) and the rest by stretching.
  const measure = canEncode(plain, info.text) ? plain : await fonts(info.font, info.text);
  const natural = measure ? measure.widthOfTextAtSize(info.text, info.size) : 0;
  const ratio = natural > 0 && info.width > 0 && info.text.length >= 4 ? info.width / natural : 1;
  const size = info.size * clamp(1 + (ratio - 1) * 0.75, 0.9, 1.15);
  let stretch = clamp((ratio * info.size) / size, 0.9, 1.1);
  // Squeeze (never below 70%) if the new text would run into what follows.
  const picture = font ? null : textImage(text, { ...info.font, size, color: info.color });
  const width = (font ? font.widthOfTextAtSize(text, size) : picture.width) * stretch;
  const available = Math.max(info.width, info.room - size * 0.2);
  if (width > available) stretch *= Math.max(0.7, available / width);
  const [dx, dy] = info.dir, [ux, uy] = info.up;
  const opacity = info.invisible ? 0 : 1;
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(dx * stretch, dy * stretch, ux, uy, info.start[0], info.start[1]));
  if (font) page.drawText(text, { x: 0, y: 0, size, font, color: hexColor(info.color), opacity });
  else {
    // A script no bundled font covers: keep the letters right, as a picture.
    const image = await doc.embedPng(picture.dataUrl);
    page.drawImage(image, { x: 0, y: size * 0.946 - picture.height, width: picture.width, height: picture.height, opacity });
  }
  page.pushOperators(popGraphicsState());
}

// Page numbers and watermarks, positioned as the reader sees the page.
import { PDFLib } from "./pdf.js";
import { viewSpace, beginView, endView, fontCache, hexColor, textImage } from "./draw.js";

const { degrees } = PDFLib;

async function eachPage(model, uids, draw) {
  const doc = await model.materialize(uids);
  const fonts = fontCache(doc);
  const entries = model.entries(uids);
  for (let i = 0; i < entries.length; i++) {
    const space = viewSpace(await model.previewPage(entries[i]), await model.rotationOf(entries[i]));
    const page = doc.getPage(i);
    beginView(page, space);
    await draw(page, space, fonts, i, entries.length);
    endView(page);
  }
  await model.replacePages(entries.map((e) => e.uid), doc);
}

export function addWatermark(model, uids, { text, opacity, color, diagonal }) {
  return eachPage(model, uids, async (page, { width, height }, fonts) => {
    const font = await fonts({ bold: true }, text);
    // Letters no bundled font has are stamped as a picture of the text.
    const picture = font ? null : textImage(text, { size: 100, color, bold: true });
    const widthAt = (size) => (font ? font.widthOfTextAtSize(text, size) : (picture.width * size) / 100);
    const angle = diagonal ? Math.atan2(height, width) : 0;
    const room = diagonal ? Math.hypot(width, height) * 0.72 : width * 0.82;
    const size = Math.min(160, room / widthAt(1));
    const w = widthAt(size);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const place = {
      x: width / 2 - (w / 2) * cos + size * 0.35 * sin,
      y: height / 2 - (w / 2) * sin - size * 0.35 * cos,
      opacity, rotate: degrees((angle * 180) / Math.PI),
    };
    if (font) page.drawText(text, { ...place, size, font, color: hexColor(color) });
    else page.drawImage(await page.doc.embedPng(picture.dataUrl), { ...place, width: w, height: (picture.height * size) / 100 });
  });
}

export function addPageNumbers(model, uids, { position, format, start }) {
  return eachPage(model, uids, async (page, { width, height }, fonts, i, total) => {
    const font = await fonts({});
    const n = start + i;
    const label = format === "of" ? `${n} of ${start + total - 1}` : format === "page" ? `Page ${n}` : String(n);
    const size = 10;
    const w = font.widthOfTextAtSize(label, size);
    const [vertical, horizontal] = position.split("-");
    const x = horizontal === "left" ? 36 : horizontal === "right" ? width - 36 - w : (width - w) / 2;
    page.drawText(label, { x, y: vertical === "top" ? height - 30 : 24, size, font, color: hexColor("#222222") });
  });
}

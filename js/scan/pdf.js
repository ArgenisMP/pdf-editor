// Turns finished scan pages into a PDF.
import { PDFLib, canvasToBytes } from "../core/pdf.js";

const { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } = PDFLib;
const SIZES = { a4: [595.28, 841.89], letter: [612, 792] };

export function toCanvas({ data, width, height }) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").putImageData(new ImageData(data, width, height), 0, 0);
  return canvas;
}

/** A page the shape of the scan: true A4 or Letter when it is one. */
function pageSize(width, height, paper) {
  const known = SIZES[paper];
  if (known) return width <= height ? known : [known[1], known[0]];
  const scale = 841.89 / Math.max(width, height);
  return [width * scale, height * scale];
}

/** Black-and-white pages are stored at one bit per dot: tiny, and perfectly crisp. */
function oneBitImage(doc, { data, width, height }) {
  const stride = (width + 7) >> 3;
  const bits = new Uint8Array(stride * height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) if (data[i] > 127) bits[y * stride + (x >> 3)] |= 128 >> (x & 7);
  }
  return doc.context.register(doc.context.flateStream(bits, {
    Type: "XObject", Subtype: "Image", Width: width, Height: height, ColorSpace: "DeviceGray", BitsPerComponent: 1,
  }));
}

/** @param pages an async iterable of { image, bilevel, paper } or { file } (kept exactly as it is) */
export async function scanDocument(pages) {
  const doc = await PDFDocument.create();
  for await (const page of pages) {
    if (page.file) {
      const bytes = new Uint8Array(await page.file.arrayBuffer());
      const image = await doc.embedPng(bytes);
      const size = pageSize(image.width, image.height);
      doc.addPage(size).drawImage(image, { x: 0, y: 0, width: size[0], height: size[1] });
      continue;
    }
    const { image, bilevel, paper } = page;
    const size = pageSize(image.width, image.height, paper);
    const sheet = doc.addPage(size);
    if (bilevel) {
      const name = sheet.node.newXObject("Scan", oneBitImage(doc, image));
      sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(size[0], 0, 0, size[1], 0, 0), drawObject(name), popGraphicsState());
    } else {
      const jpg = await doc.embedJpg(await canvasToBytes(toCanvas(image), "image/jpeg", 0.86));
      sheet.drawImage(jpg, { x: 0, y: 0, width: size[0], height: size[1] });
    }
  }
  return doc.save();
}

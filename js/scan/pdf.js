// Turns finished scan pages into a PDF.
import { PDFLib, canvasToBytes } from "../core/pdf.js";
import { decode } from "./engine.js";

const { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject, degrees } = PDFLib;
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

/** The camera's note of which way up it was held (1 = as stored). */
export function exifOrientation(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return 1;
  for (let at = 2; at + 4 < view.byteLength;) {
    const marker = view.getUint16(at), length = view.getUint16(at + 2);
    if (marker === 0xffe1 && at + 18 < view.byteLength && view.getUint32(at + 4) === 0x45786966) {
      const tiff = at + 10, little = view.getUint16(tiff) === 0x4949;
      const first = tiff + view.getUint32(tiff + 4, little);
      for (let i = 0, n = view.getUint16(first, little); i < n; i++) {
        const entry = first + 2 + i * 12;
        if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little);
      }
      return 1;
    }
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
    at += 2 + length;
  }
  return 1;
}

const TURNS = { 1: 0, 3: 180, 6: 90, 8: 270 };

/** A page holding the picture file itself, so nothing about it changes. */
async function untouched(doc, file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const png = bytes[0] === 0x89 && bytes[1] === 0x50;
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const turn = jpeg ? TURNS[exifOrientation(bytes)] : 0;
  let image;
  if (png) image = await doc.embedPng(bytes);
  else if (jpeg && turn !== undefined) image = await doc.embedJpg(bytes);
  else {
    // Mirrored photos and other formats have to be redrawn.
    const canvas = await decode(file);
    image = await doc.embedJpg(await canvasToBytes(canvas, "image/jpeg", 0.95));
    canvas.width = 0;
  }
  const size = pageSize(image.width, image.height);
  const sheet = doc.addPage(size);
  sheet.drawImage(image, { x: 0, y: 0, width: size[0], height: size[1] });
  if (turn) sheet.setRotation(degrees(turn));
}

/** @param pages an async iterable of { image, bilevel, paper } or { file } (kept exactly as it is) */
export async function scanDocument(pages) {
  const doc = await PDFDocument.create();
  for await (const page of pages) {
    if (page.file) {
      await untouched(doc, page.file);
      continue;
    }
    const { image, bilevel, paper } = page;
    const size = pageSize(image.width, image.height, paper);
    const sheet = doc.addPage(size);
    if (bilevel) {
      const name = sheet.node.newXObject("Scan", oneBitImage(doc, image));
      sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(size[0], 0, 0, size[1], 0, 0), drawObject(name), popGraphicsState());
    } else {
      const canvas = toCanvas(image);
      const jpg = await doc.embedJpg(await canvasToBytes(canvas, "image/jpeg", 0.86));
      canvas.width = 0; // give the memory back now; phones are short of it
      sheet.drawImage(jpg, { x: 0, y: 0, width: size[0], height: size[1] });
    }
  }
  return doc.save();
}

// Makes files smaller by re-encoding large JPEG photos. Text stays text.
import { PDFLib, canvasToBytes } from "./pdf.js";

const { PDFName, PDFDict, PDFArray, PDFNumber } = PDFLib;
const N = (s) => PDFName.of(s);

export const LEVELS = {
  light: { max: 2400, quality: 0.8, label: "Light — looks the same" },
  medium: { max: 1600, quality: 0.65, label: "Medium — good for email" },
  strong: { max: 1100, quality: 0.5, label: "Strong — smallest" },
};

function isPlainJpeg(doc, dict) {
  if (dict.get(N("Subtype")) !== N("Image") || dict.get(N("Filter")) !== N("DCTDecode")) return false;
  if (dict.get(N("Decode")) || dict.get(N("ImageMask")) || dict.get(N("Mask"))) return false;
  let space = dict.get(N("ColorSpace"));
  if (space && !(space instanceof PDFName)) space = doc.context.lookup(space);
  if (space === N("DeviceRGB") || space === N("DeviceGray")) return true;
  if (!(space instanceof PDFArray) || space.get(0) !== N("ICCBased")) return false;
  const channels = doc.context.lookup(space.get(1))?.dict?.lookupMaybe(N("N"), PDFNumber)?.asNumber();
  return channels === 1 || channels === 3;
}

export async function compress(model, level, progress) {
  const { max, quality } = LEVELS[level];
  const before = (await model.exportBytes()).length;
  const doc = await model.materialize();
  const images = doc.context.enumerateIndirectObjects().filter(([, o]) => o?.dict instanceof PDFDict && isPlainJpeg(doc, o.dict));
  let shrunk = 0;
  for (let i = 0; i < images.length; i++) {
    progress?.(i / images.length);
    const [ref, stream] = images[i];
    const original = stream.getContents();
    let bitmap;
    try { bitmap = await createImageBitmap(new Blob([original], { type: "image/jpeg" })); } catch { continue; }
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const bytes = await canvasToBytes(canvas, "image/jpeg", quality);
    if (bytes.length > original.length * 0.9) continue;
    const dict = { Type: "XObject", Subtype: "Image", Width: canvas.width, Height: canvas.height, ColorSpace: "DeviceRGB", BitsPerComponent: 8, Filter: "DCTDecode" };
    if (stream.dict.get(N("SMask"))) dict.SMask = stream.dict.get(N("SMask"));
    doc.context.assign(ref, doc.context.stream(bytes, dict));
    shrunk++;
  }
  const after = (await doc.save()).length;
  if (after > before * 0.97) return { before, after: before, shrunk: 0, applied: false };
  await model.replaceAll(doc);
  return { before, after, shrunk, applied: true };
}

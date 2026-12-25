// Pulls pictures out of a PDF: original JPEG bytes where possible, otherwise
// decoded by pdf.js and saved as PNG (covers scans, fax and JPEG2000 images).
import { PDFLib, pdfjsLib, canvasToBytes } from "./pdf.js";

const { PDFName, PDFDict, PDFNumber } = PDFLib;
const N = (s) => PDFName.of(s);

function jpegsOf(doc, resources, out, seen) {
  const xobjects = resources?.lookupMaybe(N("XObject"), PDFDict);
  if (!xobjects) return;
  for (const [, ref] of xobjects.entries()) {
    const obj = doc.context.lookup(ref);
    if (!obj?.dict || seen.has(obj)) continue;
    seen.add(obj);
    const subtype = obj.dict.get(N("Subtype"));
    if (subtype === N("Form")) jpegsOf(doc, obj.dict.lookupMaybe(N("Resources"), PDFDict), out, seen);
    const space = obj.dict.get(N("ColorSpace"));
    if (subtype === N("Image") && obj.dict.get(N("Filter")) === N("DCTDecode") && !obj.dict.get(N("SMask")) && (space === N("DeviceRGB") || space === N("DeviceGray"))) {
      const size = (k) => obj.dict.lookup(N(k), PDFNumber).asNumber();
      out.push({ bytes: obj.getContents(), width: size("Width"), height: size("Height") });
    }
  }
}

function toCanvas(image) {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext("2d");
  if (image.bitmap) ctx.drawImage(image.bitmap, 0, 0);
  else if (image.data) {
    const pixels = ctx.createImageData(image.width, image.height);
    const { data } = image, out = pixels.data;
    if (image.kind === 3) out.set(data);
    else if (image.kind === 2) for (let i = 0, j = 0; j < out.length; i += 3, j += 4) { out[j] = data[i]; out[j + 1] = data[i + 1]; out[j + 2] = data[i + 2]; out[j + 3] = 255; }
    else {
      const stride = (image.width + 7) >> 3;
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
        const v = data[y * stride + (x >> 3)] & (128 >> (x & 7)) ? 255 : 0;
        out.set([v, v, v, 255], (y * image.width + x) * 4);
      }
    }
    ctx.putImageData(pixels, 0, 0);
  } else return null;
  return canvas;
}

const objectOf = (page, id) => new Promise((resolve) => (id.startsWith("g_") ? page.commonObjs : page.objs).get(id, resolve));

export async function extractImages(model, uids, progress) {
  const results = [];
  const seen = new Set();
  const doc = await model.materialize(uids);
  const entries = model.entries(uids);
  const add = async (bytes, ext, width, height, page) => {
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).slice(0, 12)).join();
    if (seen.has(digest)) return;
    seen.add(digest);
    results.push({ bytes, ext, type: ext === "jpg" ? "image/jpeg" : "image/png", width, height, page });
  };
  for (let i = 0; i < entries.length; i++) {
    progress?.(i / entries.length);
    const originals = [];
    jpegsOf(doc, doc.getPage(i).node.Resources(), originals, new Set());
    for (const j of originals) await add(j.bytes, "jpg", j.width, j.height, i + 1);

    const page = await model.pdfPage(entries[i]);
    const list = await page.getOperatorList();
    for (let k = 0; k < list.fnArray.length; k++) {
      const fn = list.fnArray[k];
      let image = null;
      if (fn === pdfjsLib.OPS.paintImageXObject || fn === pdfjsLib.OPS.paintImageXObjectRepeat) image = await objectOf(page, list.argsArray[k][0]);
      else if (fn === pdfjsLib.OPS.paintInlineImageXObject) image = list.argsArray[k][0];
      if (!image || image.width < 8 || image.height < 8) continue;
      const match = originals.findIndex((j) => j.width === image.width && j.height === image.height);
      if (match !== -1) continue;
      const canvas = toCanvas(image);
      if (canvas) await add(await canvasToBytes(canvas, "image/png"), "png", image.width, image.height, i + 1);
    }
  }
  return results;
}

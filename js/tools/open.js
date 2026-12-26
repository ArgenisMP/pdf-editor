// Bringing files in: PDFs (including locked or damaged ones) and pictures.
import { PDFLib, openPdfJs, loadPdfLib, renderPage, canvasToBytes } from "../core/pdf.js";
import { h } from "../ui/dom.js";
import { openSheet, ask } from "../ui/sheet.js";
import { toast } from "../ui/toast.js";
import { withOverlay } from "../ui/busy.js";
import { pickFiles, imageToCanvas, isPdf, isImage, baseName } from "../ui/files.js";

const { PDFDocument } = PDFLib;

/** Re-makes a PDF as page pictures: the way in for locked or damaged files. */
async function rasterize(pdfjs, status) {
  const out = await PDFDocument.create();
  for (let i = 1; i <= pdfjs.numPages; i++) {
    status(`Copying page ${i} of ${pdfjs.numPages}…`);
    const page = await pdfjs.getPage(i);
    const { width, height } = page.getViewport({ scale: 1 });
    const image = await out.embedJpg(await canvasToBytes(await renderPage(page, { scale: 2 }), "image/jpeg", 0.88));
    out.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
  }
  return out.save();
}

async function readPdf(file, status) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let pdfjs, password;
  for (;;) {
    try {
      pdfjs = await openPdfJs(bytes, password);
      break;
    } catch (e) {
      if (e?.name !== "PasswordException") throw new Error("this file isn't a readable PDF.");
      password = await ask({ title: "Locked PDF", message: password === undefined ? `"${file.name}" needs a password.` : "That password didn't work. Try again.", input: { type: "password", placeholder: "Password" }, confirm: "Unlock" });
      if (password === null) return null;
    }
  }
  try {
    if (password === undefined) {
      try {
        (await loadPdfLib(bytes)).getPageCount();
        return bytes;
      } catch (e) {
        console.warn("Opening as pictures:", e.message);
      }
    }
    const copy = await rasterize(pdfjs, status);
    toast("This PDF is protected, so it was opened as page pictures. Use “Make searchable” to get its text back.", { duration: 8000 });
    return copy;
  } finally {
    pdfjs.loadingTask.destroy();
  }
}

/** Evens out shadows and whitens paper in a photographed document. */
function enhance(canvas, gray) {
  const { width, height } = canvas;
  const small = h("canvas", { width: Math.max(1, width >> 5), height: Math.max(1, height >> 5) });
  small.getContext("2d").drawImage(canvas, 0, 0, small.width, small.height);
  const light = h("canvas", { width, height });
  const lctx = light.getContext("2d");
  lctx.imageSmoothingQuality = "high";
  lctx.drawImage(small, 0, 0, width, height);
  const paper = lctx.getImageData(0, 0, width, height).data;
  const ctx = canvas.getContext("2d");
  const image = ctx.getImageData(0, 0, width, height);
  const d = image.data;
  const curve = (v) => Math.max(0, Math.min(255, (v - 0.35) * 255 * 1.75));
  for (let i = 0; i < d.length; i += 4) {
    const bg = Math.max(90, 0.299 * paper[i] + 0.587 * paper[i + 1] + 0.114 * paper[i + 2]) * 1.02;
    if (gray) d[i] = d[i + 1] = d[i + 2] = curve((0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / bg);
    else { d[i] = curve(d[i] / bg); d[i + 1] = curve(d[i + 1] / bg); d[i + 2] = curve(d[i + 2] / bg); }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/** One page per picture, A4-sized on the long edge. */
export async function imagesToPdf(files, look = "photo", status = () => {}) {
  const out = await PDFDocument.create();
  for (let i = 0; i < files.length; i++) {
    status(`Adding picture ${i + 1} of ${files.length}…`);
    let canvas = await imageToCanvas(files[i], 2200);
    if (look !== "photo") canvas = enhance(canvas, look === "bw");
    const png = look === "photo" && /png|gif|webp/.test(files[i].type);
    const bytes = await canvasToBytes(canvas, png ? "image/png" : "image/jpeg", 0.85);
    const image = png ? await out.embedPng(bytes) : await out.embedJpg(bytes);
    const scale = 842 / Math.max(canvas.width, canvas.height);
    const width = canvas.width * scale, height = canvas.height * scale;
    out.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
  }
  return out.save();
}

const chooseLook = () => new Promise((resolve) => {
  let chosen = null;
  openSheet({
    title: "How should it look?",
    onClose: () => resolve(chosen),
    build(body, sheet) {
      const option = (value, label, note) => h("button.option", { onclick: () => { chosen = value; sheet.close(); } }, h("strong", {}, label), h("span", {}, note));
      body.append(
        option("color", "Clean document", "White paper, shadows removed"),
        option("bw", "Black & white", "Smallest and crispest for text"),
        option("photo", "Original photo", "No changes"));
    },
  });
});

/**
 * Adds files to the document at position `at`.
 * @returns the uids of the new pages
 */
export async function addFiles(model, files, { at = model.pages.length, scanned = false } = {}) {
  files = [...files].filter((f) => isPdf(f) || isImage(f));
  if (!files.length) {
    toast("Choose a PDF or a picture.", { type: "error" });
    return [];
  }
  const images = files.filter((f) => !isPdf(f));
  let look = "photo";
  if (images.length && scanned) {
    look = await chooseLook();
    if (!look) return [];
  }
  const wasEmpty = model.isEmpty;
  const added = [];
  await withOverlay("Opening…", async (status) => {
    if (wasEmpty) model.title = scanned ? `Scan ${new Date().toISOString().slice(0, 10)}` : baseName(files[0].name);
    for (const file of files.filter(isPdf)) {
      try {
        const bytes = await readPdf(file, status);
        if (bytes) added.push(...(await model.insert(bytes, file.name, at + added.length)));
      } catch (e) {
        console.error(e);
        toast(`Couldn't open "${file.name}": ${e.message}`, { type: "error" });
      }
    }
    if (images.length) added.push(...(await model.insert(await imagesToPdf(images, look, status), "pictures", at + added.length)));
  }, "Couldn't add that");
  return added;
}

export async function openFromDevice(model, options) {
  const files = await pickFiles({ accept: "application/pdf,.pdf,image/*", multiple: true });
  return files.length ? addFiles(model, files, options) : [];
}

export async function scanWithCamera(model, options = {}) {
  const files = await pickFiles({ accept: "image/*", capture: "environment" });
  return files.length ? addFiles(model, files, { ...options, scanned: true }) : [];
}

export async function addBlankPage(model, at = model.pages.length) {
  const out = await PDFDocument.create();
  let size = [595, 842];
  const neighbour = model.pages[Math.max(0, at - 1)];
  if (neighbour) {
    const page = await model.previewPage(neighbour);
    const v = page.getViewport({ scale: 1, rotation: await model.rotationOf(neighbour) });
    size = [v.width, v.height];
  }
  out.addPage(size);
  return model.insert(await out.save(), "blank", at);
}

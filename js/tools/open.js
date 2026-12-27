// Bringing files in: PDFs (including locked or damaged ones) and pictures.
import { PDFLib, openPdfJs, loadPdfLib, renderPage, canvasToBytes } from "../core/pdf.js";
import { h } from "../ui/dom.js";
import { ask } from "../ui/sheet.js";
import { toast } from "../ui/toast.js";
import { withOverlay } from "../ui/busy.js";
import { pickFiles, isPdf, isImage, baseName } from "../ui/files.js";
import { openScanner } from "../scan/scanner.js";
import { scanDocument } from "../scan/pdf.js";
import { native, nativeScan } from "../ui/native.js";
import { makeSearchable } from "../core/ocr.js";
import { loadScan } from "../core/store.js";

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

/** Offers to read a fresh scan so its words can be searched and copied. */
function offerSearchable(model, uids, count) {
  toast(`Scanned ${count} page${count > 1 ? "s" : ""}.`, {
    type: "success",
    duration: 9000,
    action: "Make searchable",
    onAction: () => withOverlay("Reading your scan…", async (status) => {
      const lang = localStorage.getItem("folio.lang") || (navigator.language?.startsWith("es") ? "eng+spa" : "eng");
      await makeSearchable(model, uids.filter((id) => model.page(id)), lang, (fraction, label) => label && status(label));
      toast("The text can now be searched and copied.", { type: "success" });
    }, "Couldn't read the text"),
  });
}

/**
 * Adds files to the document at position `at`. Pictures go through the scanner.
 * @returns the uids of the new pages
 */
export async function addFiles(model, files, { at = model.pages.length, scanned = false } = {}) {
  files = [...files].filter((f) => isPdf(f) || isImage(f));
  if (!files.length) {
    toast("Choose a PDF or a picture.", { type: "error" });
    return [];
  }
  const wasEmpty = model.isEmpty;
  const title = () => (scanned ? `Scan ${new Date().toISOString().slice(0, 10)}` : baseName(files[0].name));
  const added = [];
  const pdfs = files.filter(isPdf), images = files.filter((f) => !isPdf(f));
  if (pdfs.length) {
    await withOverlay("Opening…", async (status) => {
      if (wasEmpty) model.title = title();
      for (const file of pdfs) {
        try {
          const bytes = await readPdf(file, status);
          if (bytes) added.push(...(await model.insert(bytes, file.name, at + added.length)));
        } catch (e) {
          console.error(e);
          toast(`Couldn't open "${file.name}": ${e.message}`, { type: "error" });
        }
      }
    }, "Couldn't add that");
  }
  if (!images.length) return added;
  await scanInto(model, { files: images, camera: scanned }, { at: at + added.length, title, added });
  return added;
}

/** Runs the scanner and puts what comes out into the document. */
async function scanInto(model, request, { at = model.pages.length, title, added = [] }) {
  try {
    const scan = await openScanner(request);
    if (!scan) return;
    await withOverlay("Adding pages…", async () => {
      if (model.isEmpty) model.title = title();
      const uids = await model.insert(scan.bytes, "scan", Math.min(at, model.pages.length));
      added.push(...uids);
      if (scan.plain) toast(`Added ${scan.count > 1 ? "your pictures as they are" : "the picture as it is"}. Is it a document?`, { action: "Scan it", duration: 8000, onAction: () => cleanUpPages(model, uids.filter((id) => model.page(id))) });
      else if (request.camera || request.resume) offerSearchable(model, uids, scan.count);
    }, "Couldn't add the scan");
  } catch (e) {
    console.error(e);
    toast(`Couldn't open the scanner: ${e.message}`, { type: "error" });
  }
}

/** Reopens a scan that was cut short, for instance by the phone closing the app. */
export async function resumeScan(model) {
  const saved = await loadScan().catch(() => null);
  if (!saved) return false;
  toast("Your unfinished scan is back.");
  await scanInto(model, { resume: saved }, { title: () => `Scan ${new Date().toISOString().slice(0, 10)}` });
  return true;
}

/** Runs pages already in the document back through the scanner. */
export async function cleanUpPages(model, uids) {
  const entries = model.entries(uids);
  let hasText = false;
  for (const e of entries) {
    const content = await (await model.previewPage(e)).getTextContent();
    if (content.items.some((it) => it.str?.trim())) hasText = true;
  }
  if (hasText && !(await ask({ title: "Turn into a picture?", message: "This has real text, which cleaning up would turn into a picture. It's meant for scans and photos.", confirm: "Continue" }))) return;
  const files = [];
  const ready = await withOverlay("Preparing…", async () => {
    for (const e of entries) {
      const page = await model.pdfPage(e);
      const canvas = await renderPage(page, { scale: 220 / 72, rotation: await model.rotationOf(e) });
      files.push(new File([await canvasToBytes(canvas, "image/jpeg", 0.95)], "page.jpg", { type: "image/jpeg" }));
    }
    return true;
  }, "Couldn't read the page");
  if (!ready) return;
  const scan = await openScanner({ files, camera: true, replace: true });
  if (!scan) return;
  await withOverlay("Updating…", async () => {
    await model.replacePages(entries.map((e) => e.uid), await loadPdfLib(scan.bytes));
    toast("Pages cleaned up.", { type: "success", action: "Undo", onAction: () => model.undo() });
  }, "Couldn't update the pages");
}

export async function openFromDevice(model, options) {
  const files = await pickFiles({ accept: "application/pdf,.pdf,image/*", multiple: true });
  return files.length ? addFiles(model, files, options) : [];
}

/** Pages from the phone's own scanner are already cropped and cleaned: take them as they are. */
async function addScanned(model, files, { at = model.pages.length } = {}) {
  await withOverlay("Adding pages…", async () => {
    const bytes = await scanDocument(files.map((file) => ({ file })));
    if (model.isEmpty) model.title = `Scan ${new Date().toISOString().slice(0, 10)}`;
    offerSearchable(model, await model.insert(bytes, "scan", Math.min(at, model.pages.length)), files.length);
  }, "Couldn't add the scan");
}

export async function scanWithCamera(model, options = {}) {
  if (native) {
    const pages = await nativeScan();
    if (pages) return pages.length ? addScanned(model, pages, options) : undefined;
    // No scanner on this phone: use the built-in one.
  }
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

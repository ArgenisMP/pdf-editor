import { DocumentModel } from "./document-model.js";
import { PageGrid } from "./page-grid.js";
import { PageEditor } from "./page-editor.js";
import { editText, removeWatermarkText, removeWatermarkImage } from "./content-tools.js";
import { extractImages, toJpgPages, extractTables, tablesToCsv } from "./recognize-convert.js";
import { ocrExtractText, ocrMakeSearchable } from "./ocr.js";
import { toDocxBlob } from "./word-convert.js";
import { buildZip } from "./zip-writer.js";
import { icon } from "./icons.js";
import { toast } from "./toast.js";
import { downloadBytes, baseName } from "./util.js";

const model = new DocumentModel();
let docTitle = "document";

const $ = (sel) => document.querySelector(sel);
const gridEl = $("#pageGrid");
const dropzone = $("#dropzone");
const gridScroll = $("#gridScroll");
const fileInput = $("#fileInput");
const mergeInput = $("#mergeInput");
const filenameEl = $("#filename");
const openBtn = $("#openBtn");
const downloadBtn = $("#downloadBtn");
const undoBtn = $("#undoBtn");
const redoBtn = $("#redoBtn");
const selectionBar = $("#selectionBar");
const editorStage = $("#editorStage");
const drawer = $("#drawer");
const editToolsRail = $("#editTools");
const recognizeToolsRail = $("#recognizeTools");
const convertToolsRail = $("#convertTools");

openBtn.innerHTML = icon("open");
downloadBtn.innerHTML = `${icon("download")}<span>Download</span>`;
undoBtn.innerHTML = icon("undo");
redoBtn.innerHTML = icon("redo");

const grid = new PageGrid(gridEl, model, {
  onSelectionChange: renderSelectionBar,
  onOpenPage: (uid) => showEditor(uid, "add-text"),
});

function updateEmptyState() {
  const empty = model.isEmpty;
  dropzone.style.display = empty ? "" : "none";
  gridEl.style.display = empty ? "none" : "grid";
  downloadBtn.style.display = empty ? "none" : "inline-flex";
}

function updateHistoryButtons() {
  undoBtn.disabled = !model.canUndo;
  redoBtn.disabled = !model.canRedo;
}

model.on(() => updateHistoryButtons());

async function openFiles(fileList, { merge = false } = {}) {
  const files = Array.from(fileList).filter((f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"));
  if (!files.length) {
    toast("That doesn't look like a PDF.", { type: "error" });
    return;
  }
  for (const file of files) {
    if (!merge && model.isEmpty) docTitle = baseName(file.name);
    try {
      await model.addFile(file);
    } catch (e) {
      console.error(e);
      toast(`Couldn't open "${file.name}": ${e.message}`, { type: "error" });
    }
  }
  filenameEl.textContent = docTitle + ".pdf" + (model.sources.size > 1 ? ` (+${model.sources.size - 1} merged)` : "");
  updateEmptyState();
  await grid.renderAll();
}

$("#dropzoneOpenBtn").addEventListener("click", () => fileInput.click());
openBtn.addEventListener("click", () => {
  if (model.isEmpty) fileInput.click();
  else mergeInput.click();
});
fileInput.addEventListener("change", (e) => { if (e.target.files.length) openFiles(e.target.files); e.target.value = ""; });
mergeInput.addEventListener("change", (e) => { if (e.target.files.length) openFiles(e.target.files, { merge: true }); e.target.value = ""; });

for (const target of [dropzone, gridScroll]) {
  target.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("dragover"); });
  target.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  target.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    if (e.dataTransfer.files.length) openFiles(e.dataTransfer.files, { merge: !model.isEmpty });
  });
}

downloadBtn.addEventListener("click", async () => {
  downloadBtn.disabled = true;
  try {
    const bytes = await model.exportBytes();
    downloadBytes(bytes, `${docTitle}.pdf`, "application/pdf");
    toast("Downloaded.", { type: "success" });
  } catch (e) {
    console.error(e);
    toast(`Couldn't export: ${e.message}`, { type: "error" });
  } finally {
    downloadBtn.disabled = false;
  }
});

undoBtn.addEventListener("click", () => { if (model.undo()) toast("Undone."); });
redoBtn.addEventListener("click", () => { if (model.redo()) toast("Redone."); });
window.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); if (model.undo()) toast("Undone."); }
  if (mod && ((e.key.toLowerCase() === "z" && e.shiftKey) || e.key.toLowerCase() === "y")) { e.preventDefault(); if (model.redo()) toast("Redone."); }
});

// ---------------- selection bar ----------------

function renderSelectionBar(selected) {
  const n = selected.size;
  if (n === 0) {
    selectionBar.classList.remove("show");
    selectionBar.innerHTML = "";
    return;
  }
  selectionBar.classList.add("show");
  selectionBar.innerHTML = `
    <span class="count">${n} selected</span>
    <button data-act="rotate-left" title="Rotate left">${icon("rotateLeft")}</button>
    <button data-act="rotate-right" title="Rotate right">${icon("rotateRight")}</button>
    <button data-act="duplicate">${icon("duplicate")}<span>Duplicate</span></button>
    <div class="divider"></div>
    <button data-act="export">${icon("split")}<span>Export selected</span></button>
    <button data-act="delete" class="danger">${icon("trash")}<span>Delete</span></button>
    <div class="divider"></div>
    <button data-act="clear" title="Clear selection">${icon("close")}</button>
  `;
  selectionBar.querySelector('[data-act="rotate-left"]').onclick = () => model.rotate([...selected], -90);
  selectionBar.querySelector('[data-act="rotate-right"]').onclick = () => model.rotate([...selected], 90);
  selectionBar.querySelector('[data-act="duplicate"]').onclick = () => { model.duplicate([...selected]); grid.clearSelection(); };
  selectionBar.querySelector('[data-act="delete"]').onclick = () => grid.deleteOnes([...selected]);
  selectionBar.querySelector('[data-act="clear"]').onclick = () => grid.clearSelection();
  selectionBar.querySelector('[data-act="export"]').onclick = async () => {
    try {
      const bytes = await model.exportBytes([...selected]);
      downloadBytes(bytes, `${docTitle}_selection.pdf`, "application/pdf");
      toast(`Exported ${n} page${n > 1 ? "s" : ""}.`, { type: "success" });
    } catch (e) {
      console.error(e);
      toast(`Couldn't export selection: ${e.message}`, { type: "error" });
    }
  };
}

// ---------------- Edit tools ----------------

const pageEditor = new PageEditor(editorStage, drawer);
pageEditor.hooks = { onClose: showGrid };

const EDIT_TOOLS = [
  { key: "sign-image", label: "Sign", icon: "signature", needsOnePage: true },
  { key: "add-text", label: "Add text", icon: "text", needsOnePage: true },
  { key: "add-image", label: "Add image", icon: "image", needsOnePage: true },
  { key: "edit-text", label: "Edit text", icon: "search", needsOnePage: false },
  { key: "remove-watermark-text", label: "Remove watermark", icon: "droplet", needsOnePage: false },
];

for (const tool of EDIT_TOOLS) {
  const btn = document.createElement("button");
  btn.className = "rail-btn";
  btn.innerHTML = `${icon(tool.icon)}<span>${tool.label}</span>`;
  btn.addEventListener("click", () => activateTool(tool));
  editToolsRail.appendChild(btn);
}

function activateTool(tool) {
  if (model.isEmpty) { toast("Open a PDF first.", { type: "error" }); return; }
  if (tool.needsOnePage) {
    const selected = [...grid.selected];
    if (selected.length !== 1) {
      toast("Select exactly one page first (click its circle), then choose this tool.", { type: "error" });
      return;
    }
    showEditor(selected[0], tool.key);
  } else {
    showDrawerTool(tool.key);
  }
}

function showGrid() {
  editorStage.style.display = "none";
  gridScroll.style.display = "";
  drawer.classList.remove("open");
  selectionBar.style.display = "";
  updateEmptyState();
}

async function showEditor(uid, toolKey) {
  gridScroll.style.display = "none";
  editorStage.style.display = "flex";
  selectionBar.style.display = "none";
  await pageEditor.open(model, uid, toolKey);
}

const DRAWER_RENDERERS = {
  "edit-text": renderEditTextDrawer,
  "remove-watermark-text": renderWatermarkDrawer,
};

function showDrawerTool(toolKey) {
  drawer.classList.add("open");
  DRAWER_RENDERERS[toolKey]?.();
}

function renderEditTextDrawer() {
  drawer.innerHTML = `
    <div class="drawer-header"><h2>Edit text</h2>
      <button class="btn btn-ghost btn-icon btn-sm" id="drawerClose">${icon("close")}</button></div>
    <div class="drawer-body">
      <p class="desc">Finds existing text and covers it with a new piece of text, matching the
      page behind it. Works best on short runs of text stored as one piece in the PDF — text split
      across several kerned fragments may not be found. The covered text is hidden, not deleted —
      copying text from the page or searching the file can still turn up the original underneath, so
      don't rely on this to redact something sensitive before sharing the file.</p>
      <div class="field"><label>Find</label><input type="text" id="f_find"></div>
      <div class="field"><label>Replace with</label><input type="text" id="f_replace"></div>
      <div class="field"><label class="checkbox-row"><input type="checkbox" id="f_case"> Case sensitive</label></div>
      <button class="btn btn-accent" id="applyEditText" style="width:100%;justify-content:center;margin-top:8px">${icon("check")}<span>Apply</span></button>
    </div>
  `;
  drawer.querySelector("#drawerClose").onclick = showGrid;
  drawer.querySelector("#applyEditText").onclick = async (e) => {
    const find = drawer.querySelector("#f_find").value;
    if (!find) { toast("Type something to find.", { type: "error" }); return; }
    const replace = drawer.querySelector("#f_replace").value;
    const caseSensitive = drawer.querySelector("#f_case").checked;
    e.target.disabled = true;
    try {
      const scope = grid.selected.size ? [...grid.selected] : "all";
      const { replaced, skipped } = await editText({ model, scope, find, replace, caseSensitive });
      toast(`Replaced ${replaced} occurrence${replaced === 1 ? "" : "s"}${skipped ? `, skipped ${skipped}` : ""}.`, { type: "success" });
      showGrid();
    } catch (err) {
      console.error(err);
      toast(`Couldn't edit text: ${err.message}`, { type: "error" });
    } finally {
      e.target.disabled = false;
    }
  };
}

function renderWatermarkDrawer() {
  drawer.innerHTML = `
    <div class="drawer-header"><h2>Remove watermark</h2>
      <button class="btn btn-ghost btn-icon btn-sm" id="drawerClose">${icon("close")}</button></div>
    <div class="drawer-body">
      <p class="desc">Covers a repeated text watermark on every page, or auto-detects and truly deletes
      a repeated image (the image option is a real removal; the text option hides the text visually -
      see "Edit text" for the same caveat about text staying in the file underneath).</p>
      <div class="field"><label>Watermark text</label><input type="text" id="f_wm" placeholder="e.g. CONFIDENTIAL DRAFT"></div>
      <button class="btn btn-accent" id="applyWmText" style="width:100%;justify-content:center;margin-bottom:10px">${icon("check")}<span>Remove by text</span></button>
      <p class="desc">— or —</p>
      <button class="btn" id="applyWmImage" style="width:100%;justify-content:center">${icon("search")}<span>Auto-detect repeated image</span></button>
    </div>
  `;
  drawer.querySelector("#drawerClose").onclick = showGrid;
  drawer.querySelector("#applyWmText").onclick = async (e) => {
    const watermarkText = drawer.querySelector("#f_wm").value;
    if (!watermarkText) { toast("Type the watermark text.", { type: "error" }); return; }
    e.target.disabled = true;
    try {
      const { removed } = await removeWatermarkText({ model, watermarkText });
      toast(removed ? `Removed ${removed} match${removed === 1 ? "" : "es"}.` : "No matches found.", { type: removed ? "success" : "default" });
      showGrid();
    } catch (err) {
      console.error(err);
      toast(`Couldn't remove watermark: ${err.message}`, { type: "error" });
    } finally {
      e.target.disabled = false;
    }
  };
  drawer.querySelector("#applyWmImage").onclick = async (e) => {
    e.target.disabled = true;
    try {
      await removeWatermarkImage({ model });
      toast("Watermark image removed.", { type: "success" });
      showGrid();
    } catch (err) {
      console.error(err);
      toast(err.message, { type: "error" });
    } finally {
      e.target.disabled = false;
    }
  };
}

// ---------------- Recognize / Convert tools ----------------

function addRailButton(rail, iconName, label, onClick) {
  const btn = document.createElement("button");
  btn.className = "rail-btn";
  btn.innerHTML = `${icon(iconName)}<span>${label}</span>`;
  btn.addEventListener("click", onClick);
  return rail.appendChild(btn);
}

addRailButton(recognizeToolsRail, "scan", "OCR", () => {
  if (model.isEmpty) return toast("Open a PDF first.", { type: "error" });
  showDrawerTool("ocr");
});
addRailButton(recognizeToolsRail, "table", "Extract tables", () => {
  if (model.isEmpty) return toast("Open a PDF first.", { type: "error" });
  showDrawerTool("extract-tables");
});
addRailButton(recognizeToolsRail, "fileImage", "Extract images", () => {
  if (model.isEmpty) return toast("Open a PDF first.", { type: "error" });
  showDrawerTool("extract-images");
});
addRailButton(convertToolsRail, "fileWord", "To Word", () => {
  if (model.isEmpty) return toast("Open a PDF first.", { type: "error" });
  showDrawerTool("to-word");
});
addRailButton(convertToolsRail, "fileImage", "To JPG", () => {
  if (model.isEmpty) return toast("Open a PDF first.", { type: "error" });
  showDrawerTool("to-jpg");
});

Object.assign(DRAWER_RENDERERS, {
  "extract-tables": renderExtractTablesDrawer,
  "extract-images": renderExtractImagesDrawer,
  "to-word": renderToWordDrawer,
  "to-jpg": renderToJpgDrawer,
  "ocr": renderOcrDrawer,
});

function renderOcrDrawer() {
  const body = drawerShell("OCR", `
    <p class="desc">Reads real text directly where the PDF has it, and runs on-device OCR
    (Tesseract, via WebAssembly) on scanned/image-only pages. The first run downloads the
    OCR engine (~7MB, once, then cached by the browser).</p>
    <button class="btn btn-accent" id="runText" style="width:100%;justify-content:center;margin-bottom:8px">${icon("search")}<span>Extract text</span></button>
    <button class="btn" id="runSearchable" style="width:100%;justify-content:center">${icon("scan")}<span>Make searchable PDF</span></button>
    <div id="ocrStatus" class="desc" style="margin-top:10px"></div>
  `);
  const status = body.querySelector("#ocrStatus");
  const onProgress = (msg) => {
    if (!msg) return;
    status.textContent = msg.status ? `${msg.status}${msg.progress ? ` (${Math.round(msg.progress * 100)}%)` : ""}` : "";
  };

  body.querySelector("#runText").onclick = async (e) => {
    e.target.disabled = true;
    body.querySelector("#runSearchable").disabled = true;
    try {
      const text = await ocrExtractText(model, { onProgress });
      downloadBytes(new TextEncoder().encode(text), `${docTitle}_ocr.txt`, "text/plain");
      toast("Extracted text.", { type: "success" });
    } catch (err) {
      console.error(err);
      toast(`OCR failed: ${err.message}`, { type: "error" });
    } finally {
      e.target.disabled = false;
      body.querySelector("#runSearchable").disabled = false;
      status.textContent = "";
    }
  };

  body.querySelector("#runSearchable").onclick = async (e) => {
    e.target.disabled = true;
    body.querySelector("#runText").disabled = true;
    try {
      await ocrMakeSearchable(model, { onProgress });
      toast("Pages are now searchable.", { type: "success" });
      showGrid();
    } catch (err) {
      console.error(err);
      toast(`OCR failed: ${err.message}`, { type: "error" });
    } finally {
      e.target.disabled = false;
      body.querySelector("#runText").disabled = false;
      status.textContent = "";
    }
  };
}

function drawerShell(title, bodyHtml) {
  drawer.innerHTML = `
    <div class="drawer-header"><h2>${title}</h2>
      <button class="btn btn-ghost btn-icon btn-sm" id="drawerClose">${icon("close")}</button></div>
    <div class="drawer-body">${bodyHtml}</div>
  `;
  drawer.querySelector("#drawerClose").onclick = showGrid;
  return drawer.querySelector(".drawer-body");
}

function scopeUids() {
  return grid.selected.size ? [...grid.selected] : model.pages.map((p) => p.uid);
}

function renderExtractTablesDrawer() {
  const body = drawerShell("Extract tables", `
    <p class="desc">Detects table-like text by clustering rows/columns from whitespace gaps.
    Works best on simple, gridded tables. Downloads one CSV per page (zipped if more than one).</p>
    <p class="desc">${grid.selected.size ? `Using your ${grid.selected.size} selected page(s).` : "Using all pages."}</p>
    <button class="btn btn-accent" id="run" style="width:100%;justify-content:center">${icon("table")}<span>Extract</span></button>
  `);
  body.querySelector("#run").onclick = async (e) => {
    e.target.disabled = true;
    try {
      const uids = scopeUids();
      const tables = await extractTables(model, uids);
      const files = tables.map((t, i) => ({ name: `page_${i + 1}.csv`, bytes: new TextEncoder().encode(tablesToCsv(t)) }));
      if (files.length === 1) {
        downloadBytes(files[0].bytes, files[0].name, "text/csv");
      } else {
        const zipBlob = buildZip(files);
        downloadBytes(new Uint8Array(await zipBlob.arrayBuffer()), `${docTitle}_tables.zip`, "application/zip");
      }
      toast("Extracted.", { type: "success" });
    } catch (err) {
      console.error(err);
      toast(`Couldn't extract tables: ${err.message}`, { type: "error" });
    } finally {
      e.target.disabled = false;
    }
  };
}

function renderExtractImagesDrawer() {
  const body = drawerShell("Extract images", `
    <p class="desc">Pulls embedded JPEG images out of the PDF. Other embedded image encodings
    (raw/Flate bitmaps, JPEG2000) aren't supported yet and are skipped.</p>
    <button class="btn btn-accent" id="run" style="width:100%;justify-content:center">${icon("fileImage")}<span>Extract</span></button>
  `);
  body.querySelector("#run").onclick = async (e) => {
    e.target.disabled = true;
    try {
      const { results, skipped } = await extractImages(model);
      if (!results.length) {
        toast(skipped ? `Found ${skipped} image(s), but none in a supported format.` : "No embedded images found.", { type: "error" });
        return;
      }
      if (results.length === 1) {
        downloadBytes(results[0].bytes, `image.${results[0].ext}`, results[0].mime);
      } else {
        const files = results.map((r, i) => ({ name: `page${r.pageIndex + 1}_image${i + 1}.${r.ext}`, bytes: r.bytes }));
        const zipBlob = buildZip(files);
        downloadBytes(new Uint8Array(await zipBlob.arrayBuffer()), `${docTitle}_images.zip`, "application/zip");
      }
      toast(`Extracted ${results.length} image(s)${skipped ? `, skipped ${skipped}` : ""}.`, { type: "success" });
    } catch (err) {
      console.error(err);
      toast(`Couldn't extract images: ${err.message}`, { type: "error" });
    } finally {
      e.target.disabled = false;
    }
  };
}

function renderToWordDrawer() {
  const body = drawerShell("Convert to Word", `
    <p class="desc">Extracts the PDF's text into a .docx, page by page. This re-flows text rather than
    preserving exact layout, fonts or images — good for text-heavy documents, less so for forms/brochures.</p>
    <button class="btn btn-accent" id="run" style="width:100%;justify-content:center">${icon("fileWord")}<span>Convert</span></button>
  `);
  body.querySelector("#run").onclick = async (e) => {
    e.target.disabled = true;
    try {
      const blob = await toDocxBlob(model);
      downloadBytes(new Uint8Array(await blob.arrayBuffer()), `${docTitle}.docx`, blob.type);
      toast("Converted.", { type: "success" });
    } catch (err) {
      console.error(err);
      toast(`Couldn't convert: ${err.message}`, { type: "error" });
    } finally {
      e.target.disabled = false;
    }
  };
}

function renderToJpgDrawer() {
  const body = drawerShell("Convert to JPG", `
    <p class="desc">Renders each page to a JPEG image at the given resolution.</p>
    <div class="field"><label>DPI</label><input type="number" id="f_dpi" value="150"></div>
    <button class="btn btn-accent" id="run" style="width:100%;justify-content:center">${icon("fileImage")}<span>Convert</span></button>
  `);
  body.querySelector("#run").onclick = async (e) => {
    e.target.disabled = true;
    try {
      const dpi = Number(body.querySelector("#f_dpi").value) || 150;
      const pages = await toJpgPages(model, dpi);
      if (pages.length === 1) {
        downloadBytes(new Uint8Array(await pages[0].blob.arrayBuffer()), `${docTitle}.jpg`, "image/jpeg");
      } else {
        const files = [];
        for (const p of pages) files.push({ name: `${docTitle}_page${p.index + 1}.jpg`, bytes: new Uint8Array(await p.blob.arrayBuffer()) });
        const zipBlob = buildZip(files);
        downloadBytes(new Uint8Array(await zipBlob.arrayBuffer()), `${docTitle}_jpg.zip`, "application/zip");
      }
      toast("Converted.", { type: "success" });
    } catch (err) {
      console.error(err);
      toast(`Couldn't convert: ${err.message}`, { type: "error" });
    } finally {
      e.target.disabled = false;
    }
  };
}

updateEmptyState();
updateHistoryButtons();

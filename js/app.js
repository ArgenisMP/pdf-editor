// The app shell: opening files, the page grid, menus, saving, offline support.
import { DocumentModel } from "./core/model.js";
import { saveDoc, loadDoc, listDocs, deleteDoc, saveDraft, loadDraft, loadOldSession, dropOldSession, claim } from "./core/store.js";
import { PageGrid } from "./ui/grid.js";
import { Viewer } from "./viewer/viewer.js";
import { h } from "./ui/dom.js";
import { icon } from "./ui/icons.js";
import { toast } from "./ui/toast.js";
import { openSheet, closeSheet, ask } from "./ui/sheet.js";
import { safeName, pickFiles } from "./ui/files.js";
import { forgetThumbnails } from "./ui/thumbs.js";
import { native, takeIncoming, listen } from "./ui/native.js";
import { addFiles, openFromDevice, scanWithCamera, addBlankPage, cleanUpPages, resumeScan } from "./tools/open.js";
import { saveSheet, splitSheet } from "./tools/save.js";
import { wordSheet, imageExportSheet, textSheet, tablesSheet, picturesSheet } from "./tools/convert.js";
import { findSheet, removeWatermarkSheet, watermarkSheet, numbersSheet, compressSheet } from "./tools/document.js";

const $ = (s) => document.querySelector(s);
const model = new DocumentModel();
const viewer = new Viewer(model, { cardRect: (uid) => grid.card(uid)?.querySelector(".paper").getBoundingClientRect() });

const grid = new PageGrid($("#scroller"), $("#grid"), model, {
  open: (uid, from) => viewer.open(uid, { from }),
  selection: renderSelection,
  remove: removePages,
  failed: () => {
    if (failureShown) return;
    failureShown = true;
    toast("Some pages can't be shown on this device. Updating your browser or phone software usually fixes it.", { type: "error", duration: 10000 });
  },
});
let failureShown = false;

// ---------------- the tools, shared by the sidebar and the "All tools" sheet ----------------

const needsDocument = (run) => () => {
  if (model.isEmpty) return toast("Open a PDF first.", { action: "Open", onAction: () => openFromDevice(model) });
  run(grid.selected.size ? grid.selectedUids() : null);
};
const onPage = (tool) => needsDocument((uids) => viewer.open(uids?.[0] || grid.currentUid(), { tool }));

/** Opens the first page that has something to fill in, starting from what's on screen. */
async function openForm() {
  const start = Math.max(0, model.index(grid.currentUid()));
  for (let i = 0; i < model.pages.length; i++) {
    const entry = model.pages[(start + i) % model.pages.length];
    const annotations = await (await model.previewPage(entry)).getAnnotations();
    if (annotations.some((a) => a.subtype === "Widget" && !a.readOnly && !a.pushButton)) return viewer.open(entry.uid);
  }
  toast("This PDF has no form fields. Use Add text to write on the page.");
}

const GROUPS = [
  ["Edit", [
    ["sign", "Sign", onPage("sign")],
    ["text", "Add text", onPage("text")],
    ["edit", "Edit text", onPage("edittext")],
    ["draw", "Draw", onPage("draw")],
    ["highlight", "Highlight", onPage("highlight")],
    ["image", "Add image", onPage("image")],
    ["redact", "Redact", onPage("redact")],
    ["form", "Fill form", needsDocument(() => openForm())],
    ["search", "Find & replace", needsDocument((uids) => findSheet(model, uids))],
  ]],
  ["Pages", [
    ["plus", "Add", () => addSheet()],
    ["camera", "Scan", () => scanWithCamera(model, { at: model.pages.length })],
    ["select", "Select", needsDocument(() => grid.setSelecting(true))],
    ["split", "Split", needsDocument(() => splitSheet(model, grid.selectedUids()))],
    ["crop", "Clean up scan", needsDocument((uids) => cleanUpPages(model, uids || [grid.currentUid()]))],
  ]],
  ["Document", [
    ["stamp", "Watermark", needsDocument((uids) => watermarkSheet(model, uids))],
    ["droplet", "Remove watermark", needsDocument(() => removeWatermarkSheet(model))],
    ["hash", "Page numbers", needsDocument((uids) => numbersSheet(model, uids))],
    ["compress", "Make smaller", needsDocument(() => compressSheet(model))],
  ]],
  ["Convert", [
    ["word", "To Word", needsDocument(() => wordSheet(model))],
    ["image", "To JPG", needsDocument((uids) => imageExportSheet(model, uids))],
    ["scan", "Text & OCR", needsDocument((uids) => textSheet(model, uids))],
    ["table", "Tables", needsDocument((uids) => tablesSheet(model, uids))],
    ["extract", "Get images", needsDocument((uids) => picturesSheet(model, uids))],
  ]],
];

const toolButton = (cls, ic, label, onclick) => h(`button.${cls}`, { onclick }, h("span.tool-icon", { html: icon(ic) }), h("span", {}, label));

$("#sidebar").append(...GROUPS.map(([title, tools]) => h("div.side-group", {}, h("h3", {}, title), tools.map(([ic, label, run]) => toolButton("side-btn", ic, label, run)))));

function allToolsSheet() {
  openSheet({
    title: "Tools",
    build(body, sheet) {
      const pick = (run) => () => { sheet.close(); run(); };
      body.append(...GROUPS.map(([title, tools]) => h("section", {}, h("h3", {}, title), h("div.tile-grid", {}, tools.map(([ic, label, run]) => toolButton("tile", ic, label, pick(run)))))),
        h("section", {}, h("h3", {}, "App"), h("div.tile-grid", {},
          toolButton("tile", darkNow() ? "sun" : "moon", darkNow() ? "Light mode" : "Dark mode", pick(toggleTheme)),
          installPrompt ? toolButton("tile", "install", "Install app", pick(install)) : null,
          model.isEmpty ? null : toolButton("tile", "close", "Close PDF", pick(closeDocument)))));
    },
  });
}

$("#tabbar").append(
  toolButton("tab", "plus", "Add", () => addSheet()),
  toolButton("tab", "sign", "Sign", onPage("sign")),
  toolButton("tab", "edit", "Edit", onPage(null)),
  toolButton("tab", "tools", "All tools", allToolsSheet));

function addSheet() {
  // With pages selected, new ones go right after the selection; otherwise at the end.
  const selected = grid.selectedUids();
  const at = selected.length ? model.index(selected[selected.length - 1]) + 1 : model.pages.length;
  openSheet({
    title: model.isEmpty ? "Start with" : "Add pages",
    build(body, sheet) {
      const option = (ic, label, note, run) => h("button.option.with-icon", { onclick: () => { sheet.close(); run(); } }, h("span", { html: icon(ic) }), h("strong", {}, label), h("span", {}, note));
      body.append(
        model.isEmpty ? null : h("p.hint", {}, selected.length ? `New pages go after page ${at}.` : "New pages go at the end."),
        option("file", "PDF or pictures", "Merge files from this device", () => openFromDevice(model, { at })),
        option("camera", "Scan with camera", "Photograph paper; it's straightened and cleaned", () => scanWithCamera(model, { at })),
        model.isEmpty ? null : option("plus", "Blank page", "Same size as the page before it", () => addBlankPage(model, at)),
        model.isEmpty ? null : h("h3", {}, "Or work on something else"),
        model.isEmpty ? null : option("file", "Open a different PDF", `“${model.title}” stays under Recent`, openAnother));
    },
  });
}

// ---------------- top bar ----------------

const undoButton = $("#undo"), redoButton = $("#redo"), saveButton = $("#save"), selectButton = $("#select"), titleButton = $("#title");
undoButton.innerHTML = icon("undo");
redoButton.innerHTML = icon("redo");
selectButton.innerHTML = icon("select");
saveButton.innerHTML = `${icon("share", 18)}<span>Save</span>`;
undoButton.onclick = () => model.undo() && toast("Undone.");
redoButton.onclick = () => model.redo() && toast("Redone.");
saveButton.onclick = () => saveSheet(model);
selectButton.onclick = () => grid.setSelecting(!grid.selecting);
titleButton.onclick = needsDocument(() => openSheet({
  title: "Document",
  build(body, sheet) {
    const name = h("input.input", { value: model.title, autocomplete: "off" });
    body.append(h("form", { onsubmit: (e) => { e.preventDefault(); model.title = safeName(name.value); sheet.close(); model.emit(); } },
      h("label.field-label", {}, "Name", name), h("button.btn.accent.block", { type: "submit" }, "Rename")),
      h("button.btn.block", { onclick: () => { sheet.close(); openAnother(); } }, "Open a different PDF"),
      h("button.btn.block", { onclick: () => { sheet.close(); closeDocument(); } }, "Close"),
      h("p.hint", {}, "Closing keeps this document under Recent on this device."));
  },
}));

// ---------------- documents: switching, closing, recent ----------------

let held = { id: null, release: null }; // the lock on the document in this tab
const remember = (id) => {
  for (const storage of [localStorage, sessionStorage]) {
    try { id ? storage.setItem("folio.doc", id) : storage.removeItem("folio.doc"); } catch { /* private browsing */ }
  }
};

/** Makes `id` this tab's document, letting go of the previous one. */
function hold(id, release = null) {
  held.release?.();
  held = { id, release };
  remember(id);
}

/** Keeps the lock and the "last opened" pointer on whatever is on screen. */
function track() {
  if (model.id === held.id) return;
  forgetThumbnails();
  hold(model.id);
  if (!held.id) return;
  const mine = held;
  claim(mine.id).then((free) => (held === mine ? (mine.release = free) : free?.()));
}

/** Puts a stored document on screen. Returns false if another tab is using it. */
async function show(id) {
  const free = await claim(id);
  if (!free) return false;
  try {
    const data = await loadDoc(id);
    if (!data) throw new Error("its copy is no longer on this device");
    hold(id, free); // before restoring, so the lock isn't asked for twice
    await model.restore(data);
    return true;
  } catch (e) {
    free();
    held = { id: null, release: null };
    model.reset();
    throw e;
  }
}

/** Puts the current document away (it stays under Recent). Resolves false to stay. */
async function closeDocument() {
  if (model.isEmpty && !model.canUndo) return true;
  if (viewer.isOpen && !(await viewer.close())) return false;
  if (!(await persist()) && !(await ask({ title: "Close anyway?", message: "This device couldn't keep a copy, so unsaved changes will be lost.", confirm: "Close", danger: true }))) return false;
  grid.setSelecting(false);
  model.reset();
  return true;
}

/** Opens files as their own document, never mixed into the one on screen. */
async function openFresh(files) {
  closeSheet();
  const previous = model.isEmpty ? null : model.title;
  if (!(await closeDocument())) return;
  const added = await addFiles(model, files);
  if (previous && added.length) toast(`“${previous}” is under Recent.`);
}

async function openAnother() {
  const files = await pickFiles({ accept: "application/pdf,.pdf,image/*", multiple: true });
  if (files.length) openFresh(files);
}

async function openRecent(id) {
  try {
    if (!(await show(id))) return toast("That document is open in another tab.", { type: "error" });
    await restoreDraft();
  } catch (e) {
    toast(`Couldn't open it: ${e.message}`, { type: "error" });
  }
}

async function showRecent() {
  const holder = $("#recent");
  let docs = [];
  try { docs = await listDocs(); } catch (e) { console.warn("No recent documents:", e); }
  if (!model.isEmpty) return;
  holder.hidden = !docs.length;
  const when = (t) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  holder.replaceChildren(h("h2", {}, "Recent"), ...docs.map((doc) => h("div.recent-item", {},
    h("button.recent-open", { onclick: () => openRecent(doc.id) },
      h("strong", {}, doc.title),
      h("span", {}, `${doc.pages.length} page${doc.pages.length > 1 ? "s" : ""} · ${when(doc.updatedAt)}`)),
    h("button.icon-btn", {
      "aria-label": `Delete ${doc.title}`, html: icon("trash", 18),
      onclick: async () => {
        if (!(await ask({ title: "Delete from this device?", message: `“${doc.title}” will be removed from Recent. Files you've saved or shared are not affected.`, confirm: "Delete", danger: true }))) return;
        const free = await claim(doc.id);
        if (!free) return toast("That document is open in another tab.", { type: "error" });
        await deleteDoc(doc.id);
        free();
        showRecent();
      },
    }))));
}

// ---------------- selection bar ----------------

function removePages(uids) {
  const n = uids.length;
  if (n >= model.pages.length) return toast("A PDF needs at least one page. To put this one away, close it.", { action: "Close", onAction: closeDocument });
  model.remove(uids);
  toast(`Deleted ${n} page${n > 1 ? "s" : ""}.`, { action: "Undo", onAction: () => model.undo() });
}

const actionbar = $("#actionbar");
const action = (ic, label, run, cls = "") => h(`button.action${cls}`, { onclick: run, "data-needs": "selection" }, h("span", { html: icon(ic) }), h("span", {}, label));
const countLabel = h("strong");
const allButton = h("button.link", {
  onclick: () => {
    if (grid.selected.size < model.pages.length) return grid.selectAll();
    grid.selected.clear();
    grid.sync();
  },
}, "Select all");
actionbar.append(
  h("div.action-head", {}, h("button.icon-btn", { "aria-label": "Stop selecting", html: icon("close", 18), onclick: () => grid.setSelecting(false) }), countLabel, allButton),
  h("div.action-row", {},
    action("rotate", "Rotate", () => model.rotate(grid.selectedUids(), 90)),
    action("duplicate", "Copy", () => model.duplicate(grid.selectedUids())),
    action("move", "Move", () => moveSheet()),
    action("extract", "Extract", () => saveSheet(model, grid.selectedUids())),
    action("trash", "Delete", () => removePages(grid.selectedUids()), ".danger")));

async function moveSheet() {
  const uids = grid.selectedUids();
  const to = await ask({ title: "Move pages", message: `Move so the first one becomes page number (1–${model.pages.length - uids.length + 1}):`, input: { type: "number", value: "1" }, confirm: "Move" });
  if (to === null) return;
  model.move(uids, Math.floor(+to || 1) - 1);
  grid.card(uids[0])?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function renderSelection() {
  const n = grid.selected.size;
  document.body.classList.toggle("selecting", grid.selecting);
  selectButton.classList.toggle("on", grid.selecting);
  countLabel.textContent = n ? `${n} selected` : "Tap pages";
  allButton.textContent = n && n === model.pages.length ? "Select none" : "Select all";
  actionbar.querySelectorAll('[data-needs="selection"]').forEach((b) => { b.disabled = !n; });
}

// ---------------- keeping the screen in step with the document ----------------

let saveTimer = 0;
let saveFailed = false;
let writing = Promise.resolve(true);

/** Writes the document to this device now. Resolves false if it couldn't. */
function persist() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (model.isEmpty) return writing;
  const data = model.serialize();
  writing = writing.then(async () => {
    try {
      await saveDoc(data);
      saveFailed = false;
      return true;
    } catch (e) {
      console.warn("Couldn't keep a copy on this device:", e);
      if (!saveFailed) toast("This device couldn't keep a copy. Save your file before leaving.", { type: "error", duration: 10000 });
      saveFailed = true;
      return false;
    }
  });
  return writing;
}

function update() {
  const empty = model.isEmpty;
  if (empty) grid.selecting = false;
  track();
  document.body.classList.toggle("empty", empty);
  $("#welcome").hidden = !empty;
  grid.render();
  titleButton.querySelector("strong").textContent = empty ? "Folio" : model.title;
  titleButton.querySelector("small").textContent = empty ? "PDF editor" : `${model.pages.length} page${model.pages.length > 1 ? "s" : ""}`;
  saveButton.hidden = empty;
  selectButton.hidden = empty;
  undoButton.disabled = !model.canUndo;
  redoButton.disabled = !model.canRedo;
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (empty) writing.then(showRecent);
  else saveTimer = setTimeout(persist, 500);
}
model.on(update);

// Things placed on a page but not yet written into it.
let draft = null; // { id, value } waiting to be written
let draftTimer = 0;
async function writeDraft() {
  clearTimeout(draftTimer);
  if (!draft) return;
  const { id, value } = draft;
  draft = null;
  // Only forget a draft once the page it went into is safely stored.
  if (!value && !(await persist())) return;
  await saveDraft(id, value).catch((e) => console.warn("Couldn't keep unfinished changes:", e));
}
viewer.hooks.draft = (value) => {
  if (!model.id) return;
  draft = { id: model.id, value };
  clearTimeout(draftTimer);
  draftTimer = setTimeout(writeDraft, value ? 300 : 50);
};

async function restoreDraft() {
  const saved = await loadDraft(model.id).catch(() => null);
  if (!saved || !model.page(saved.pageUid)) return;
  await viewer.open(saved.pageUid);
  viewer.loadDraft(saved);
  toast("Your unfinished changes are back.");
}

const flush = () => {
  writeDraft();
  if (saveTimer) persist();
};
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
addEventListener("pagehide", flush);

// ---------------- welcome screen, drag & drop, keyboard ----------------

$("#openBig").onclick = () => openFromDevice(model);
$("#scanBig").onclick = () => scanWithCamera(model);
$("#openBig").prepend(h("span", { html: icon("file") }));
$("#scanBig").prepend(h("span", { html: icon("camera") }));

let dragDepth = 0;
const carriesFiles = (e) => e.dataTransfer?.types.includes("Files");
addEventListener("dragenter", (e) => { if (carriesFiles(e)) { dragDepth++; document.body.classList.add("dropping"); } });
addEventListener("dragleave", (e) => { if (carriesFiles(e) && --dragDepth <= 0) document.body.classList.remove("dropping"); });
addEventListener("dragover", (e) => { if (carriesFiles(e)) e.preventDefault(); });
addEventListener("drop", (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("dropping");
  addFiles(model, e.dataTransfer.files);
});

addEventListener("keydown", (e) => {
  if (viewer.isOpen || e.target.closest("input, textarea, select, .sheet")) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === "z") { e.preventDefault(); (e.shiftKey ? redoButton : undoButton).click(); }
  else if (mod && key === "y") { e.preventDefault(); redoButton.click(); }
  else if (mod && key === "o") { e.preventDefault(); openFromDevice(model); }
  else if (mod && key === "s") { e.preventDefault(); if (!model.isEmpty) saveSheet(model); }
  else if (mod && key === "a" && !model.isEmpty) { e.preventDefault(); grid.selectAll(); }
  else if (key === "escape") { closeSheet(); grid.setSelecting(false); }
});

// ---------------- theme ----------------

function darkNow() {
  const set = document.documentElement.dataset.theme;
  return set ? set === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
}
function toggleTheme() {
  const next = darkNow() ? "light" : "dark";
  native?.setDark(next === "dark");
  const apply = () => {
    document.documentElement.dataset.theme = next;
    localStorage.setItem("folio.theme", next);
    document.querySelector('meta[name="theme-color"]').content = next === "dark" ? "#17150f" : "#faf7f2";
  };
  if (document.startViewTransition) document.startViewTransition(apply);
  else apply();
}

// ---------------- installing, updates, files shared to the app ----------------

let installPrompt = null;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; $("#installBig").hidden = false; });
addEventListener("appinstalled", () => { installPrompt = null; $("#installBig").hidden = true; });
async function install() {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $("#installBig").hidden = true;
}
$("#installBig").onclick = install;

function registerServiceWorker() {
  // The Android app already has every file inside it.
  if (native || !("serviceWorker" in navigator)) return;
  const sw = navigator.serviceWorker;
  let reloadWanted = false;
  sw.addEventListener("controllerchange", () => { if (reloadWanted) location.reload(); });
  sw.register("sw.js").then((registration) => {
    const offer = (worker) => toast("A new version of Folio is ready.", {
      action: "Update",
      duration: 15000,
      onAction: async () => { await writeDraft(); await persist(); reloadWanted = true; worker.postMessage("activate"); },
    });
    if (!registration) return;
    if (registration.waiting && sw.controller) offer(registration.waiting);
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      worker.addEventListener("statechange", () => { if (worker.state === "installed" && sw.controller) offer(worker); });
    });
  }).catch((e) => console.warn("Offline support unavailable:", e));
}

/** Files sent from the phone's share menu are parked by the service worker. */
async function takeSharedFiles() {
  if (!new URLSearchParams(location.search).has("shared") || !("caches" in window)) return;
  history.replaceState(history.state, "", location.pathname);
  const cache = await caches.open("folio-shared");
  const files = [];
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    const name = decodeURIComponent(response.headers.get("x-name") || "shared.pdf");
    files.push(new File([await response.blob()], name, { type: response.headers.get("content-type") || "" }));
    await cache.delete(request);
  }
  if (files.length) await openFresh(files);
}

/** Brings back what was on screen last time, unless another tab is using it. */
async function resume() {
  const old = await loadOldSession();
  if (old?.pages?.length) {
    await model.restore(old);
    if (await persist()) await dropOldSession();
    return true;
  }
  const id = sessionStorage.getItem("folio.doc") || localStorage.getItem("folio.doc");
  return id ? show(id) : false;
}

async function start() {
  document.body.classList.add("empty");
  const shared = new URLSearchParams(location.search).has("shared");
  try {
    // A file arriving from another app starts its own document.
    if (!shared && (await resume())) {
      toast("Picked up where you left off.", { action: "Close", onAction: closeDocument });
      await restoreDraft();
    }
  } catch (e) {
    console.warn("Couldn't restore the last document:", e);
  }
  if (model.isEmpty) update();
  resumeScan(model);
  await takeSharedFiles();
  if (native) {
    listen({ incoming: (files) => files.length && openFresh(files) });
    const files = await takeIncoming();
    if (files.length) await openFresh(files);
    native.setDark(darkNow());
  }
  window.launchQueue?.setConsumer(async (params) => {
    if (params.files?.length) openFresh(await Promise.all(params.files.map((f) => f.getFile())));
  });
  document.body.classList.add("ready");
}

registerServiceWorker();
start();

// The live working document: a thin "manifest" of page references (which source
// PDF, which page in it, what rotation) rather than a PDF that gets re-saved on
// every click. Reordering/rotating/deleting only touches this manifest, so the
// grid can animate instantly; a real PDF is only assembled when exporting or
// handing pages to a tool that needs real content (sign/add text/OCR/...).
import { PDFLib, loadPdfJsDocument, loadPdfLibDocument, clearThumbCacheForSource } from "./pdf-engine.js";

let uidCounter = 1;
const nextUid = () => `p${uidCounter++}`;
let sourceIdCounter = 1;
const nextSourceId = () => `s${sourceIdCounter++}`;

export class DocumentModel {
  constructor() {
    this.sources = new Map(); // id -> { id, name, pdfjsDoc, pdfLibBytes, pageCount }
    this.pages = []; // ordered working pages: { uid, sourceId, pageIndex, rotation }
    this.listeners = new Set();
    this.history = [];
    this.future = [];
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(change) { for (const fn of this.listeners) fn(change); }

  get isEmpty() { return this.pages.length === 0; }

  snapshot() {
    return this.pages.map((p) => ({ ...p }));
  }

  pushHistory() {
    this.history.push(this.snapshot());
    if (this.history.length > 50) this.history.shift();
    this.future = [];
  }

  undo() {
    if (!this.history.length) return false;
    this.future.push(this.snapshot());
    this.pages = this.history.pop();
    this.emit({ type: "reset" });
    return true;
  }

  redo() {
    if (!this.future.length) return false;
    this.history.push(this.snapshot());
    this.pages = this.future.pop();
    this.emit({ type: "reset" });
    return true;
  }

  get canUndo() { return this.history.length > 0; }
  get canRedo() { return this.future.length > 0; }

  async addFile(file, { atStart = false } = {}) {
    const buf = await file.arrayBuffer();
    const id = nextSourceId();
    const pdfjsDoc = await loadPdfJsDocument(buf);
    const source = { id, name: file.name, pdfjsDoc, pdfLibBytes: buf.slice(0), pageCount: pdfjsDoc.numPages };
    this.sources.set(id, source);

    const newPages = [];
    for (let i = 0; i < source.pageCount; i++) {
      newPages.push({ uid: nextUid(), sourceId: id, pageIndex: i, rotation: 0 });
    }

    this.pushHistory();
    this.pages = atStart ? [...newPages, ...this.pages] : [...this.pages, ...newPages];
    this.emit({ type: "added", uids: newPages.map((p) => p.uid) });
    return newPages.map((p) => p.uid);
  }

  reorderTo(newOrderUids) {
    const byUid = new Map(this.pages.map((p) => [p.uid, p]));
    const reordered = newOrderUids.map((uid) => byUid.get(uid)).filter(Boolean);
    if (reordered.length !== this.pages.length) return;
    this.pushHistory();
    this.pages = reordered;
    this.emit({ type: "reordered" });
  }

  rotate(uids, delta) {
    this.pushHistory();
    const set = new Set(uids);
    for (const p of this.pages) {
      if (set.has(p.uid)) p.rotation = ((p.rotation + delta) % 360 + 360) % 360;
    }
    this.emit({ type: "rotated", uids });
  }

  remove(uids) {
    this.pushHistory();
    const set = new Set(uids);
    this.pages = this.pages.filter((p) => !set.has(p.uid));
    this.emit({ type: "removed", uids });
  }

  duplicate(uids) {
    this.pushHistory();
    const set = new Set(uids);
    const next = [];
    const newUids = [];
    for (const p of this.pages) {
      next.push(p);
      if (set.has(p.uid)) {
        const copy = { ...p, uid: nextUid() };
        next.push(copy);
        newUids.push(copy.uid);
      }
    }
    this.pages = next;
    this.emit({ type: "duplicated", uids: newUids });
    return newUids;
  }

  /** Builds a real pdf-lib document from a subset (or all) of the working pages, in their current order/rotation. */
  async materialize(uids = null) {
    const targetUids = uids ? new Set(uids) : null;
    const wanted = targetUids ? this.pages.filter((p) => targetUids.has(p.uid)) : this.pages;

    const out = await PDFLib.PDFDocument.create();
    const bySource = new Map();
    for (const p of wanted) {
      if (!bySource.has(p.sourceId)) bySource.set(p.sourceId, []);
      bySource.get(p.sourceId).push(p);
    }
    const libDocsBySource = new Map();
    for (const sourceId of bySource.keys()) {
      const source = this.sources.get(sourceId);
      libDocsBySource.set(sourceId, await loadPdfLibDocument(source.pdfLibBytes));
    }

    // copyPages must be called per-source but we need the final order to match `wanted`.
    const copiedBySourceIndex = new Map(); // sourceId -> Map(pageIndex -> copiedPage)
    for (const [sourceId, list] of bySource) {
      const libDoc = libDocsBySource.get(sourceId);
      const indices = list.map((p) => p.pageIndex);
      const copied = await out.copyPages(libDoc, indices);
      const map = new Map();
      indices.forEach((pageIndex, i) => map.set(pageIndex, copied[i]));
      copiedBySourceIndex.set(sourceId, map);
    }
    for (const p of wanted) {
      const page = copiedBySourceIndex.get(p.sourceId).get(p.pageIndex);
      if (p.rotation) {
        const current = page.getRotation().angle || 0;
        page.setRotation(PDFLib.degrees((current + p.rotation) % 360));
      }
      out.addPage(page);
    }
    return out;
  }

  async exportBytes(uids = null) {
    const doc = await this.materialize(uids);
    return doc.save();
  }

  /** Replace one working page's content wholesale (e.g. after an edit-tool writes a new single-page PDF for it). */
  async replacePageContent(uid, newPdfLibDoc) {
    const id = nextSourceId();
    const bytes = await newPdfLibDoc.save();
    const pdfjsDoc = await loadPdfJsDocument(bytes.slice(0));
    this.sources.set(id, { id, name: "edited", pdfjsDoc, pdfLibBytes: bytes.slice(0), pageCount: 1 });
    this.pushHistory();
    const idx = this.pages.findIndex((p) => p.uid === uid);
    if (idx !== -1) this.pages[idx] = { uid, sourceId: id, pageIndex: 0, rotation: 0 };
    this.emit({ type: "content-replaced", uids: [uid] });
  }

  /** Replace several working pages at once with pages from a single freshly-built pdf-lib doc, in order. */
  async replaceAllPages(uids, newPdfLibDoc) {
    const id = nextSourceId();
    const bytes = await newPdfLibDoc.save();
    const pdfjsDoc = await loadPdfJsDocument(bytes.slice(0));
    this.sources.set(id, { id, name: "edited", pdfjsDoc, pdfLibBytes: bytes.slice(0), pageCount: uids.length });
    this.pushHistory();
    uids.forEach((uid, i) => {
      const idx = this.pages.findIndex((p) => p.uid === uid);
      if (idx !== -1) this.pages[idx] = { uid, sourceId: id, pageIndex: i, rotation: 0 };
    });
    this.emit({ type: "content-replaced", uids });
  }

  sourceFor(uid) {
    const p = this.pages.find((pg) => pg.uid === uid);
    if (!p) return null;
    return { page: p, source: this.sources.get(p.sourceId) };
  }
}

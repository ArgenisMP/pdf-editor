// The working document: an ordered list of page references into immutable
// source PDFs. Reordering, rotating and deleting only change the list, so they
// are instant and undoable; a real PDF is assembled when it's needed.
import { openPdfJs, viewRotation } from "./pdf.js";
import { assemble, collectGarbage, trimResources } from "./assemble.js";

const uid = () => Math.random().toString(36).slice(2, 10);
const SMALL_FILE = 2 * 1024 * 1024;
const MAX_HISTORY = 30;
// Phones kill pages that hold too much, so keep less undo there.
const MAX_HELD_BYTES = (globalThis.matchMedia?.("(pointer: coarse)").matches ? 80 : 200) * 1024 * 1024;

export class DocumentModel {
  constructor() {
    this.sources = new Map(); // id -> { id, name, bytes, full, preview (opened when needed), pageCount }
    this.id = null; // the open document
    this.pages = []; // { uid, sourceId, pageIndex, rotation }
    this.history = [];
    this.future = [];
    this.title = "document";
    this.listeners = new Set();
    this.version = 0;
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(change = {}) { this.version++; for (const fn of this.listeners) fn(change); }

  get isEmpty() { return !this.pages.length; }
  get canUndo() { return this.history.length > 0; }
  get canRedo() { return this.future.length > 0; }

  index(id) { return this.pages.findIndex((p) => p.uid === id); }
  page(id) { return this.pages[this.index(id)]; }

  async createSource(bytes, name, id = uid()) {
    const source = { id, name, bytes, full: null, preview: null };
    source.pageCount = (await this.open(source, true)).numPages;
    this.sources.set(id, source);
    return source;
  }

  /** Only picture-heavy files are worth a second, smaller reader for thumbnails. */
  open(source, preview) {
    if (source.bytes.length < SMALL_FILE) preview = false;
    const key = preview ? "preview" : "full";
    source[key] ||= openPdfJs(source.bytes, undefined, { preview });
    return source[key];
  }

  /** The page at full quality: for viewing, converting and reading. */
  async pdfPage(entry) {
    return (await this.open(this.sources.get(entry.sourceId), false)).getPage(entry.pageIndex + 1);
  }

  /** The same page with pictures shrunk: for thumbnails and measurements. */
  async previewPage(entry) {
    return (await this.open(this.sources.get(entry.sourceId), true)).getPage(entry.pageIndex + 1);
  }

  async rotationOf(entry) {
    return viewRotation(await this.previewPage(entry), entry.rotation);
  }

  commit(pages) {
    this.history.push(this.pages);
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.future = [];
    this.pages = pages;
    this.collectSources();
    this.emit();
  }

  /** Forgets sources nothing refers to, and trims very old history if memory gets large. */
  collectSources() {
    const referenced = () => new Set([this.pages, ...this.history, ...this.future].flatMap((list) => list.map((p) => p.sourceId)));
    const held = (ids) => [...ids].reduce((s, id) => s + (this.sources.get(id)?.bytes.length || 0), 0);
    let ids = referenced();
    while (this.history.length > 3 && held(ids) > MAX_HELD_BYTES) { this.history.shift(); ids = referenced(); }
    const showing = new Set(this.pages.map((p) => p.sourceId));
    for (const [id, source] of this.sources) {
      // Sources only undo can bring back keep their bytes but not their reader.
      if (!showing.has(id)) this.close(source);
      if (!ids.has(id)) this.sources.delete(id);
    }
  }

  close(source) {
    for (const key of ["full", "preview"]) {
      source[key]?.then((pdfjs) => pdfjs.loadingTask.destroy(), () => {});
      source[key] = null;
    }
  }

  async insert(bytes, name, at = this.pages.length) {
    const source = await this.createSource(bytes, name);
    const added = Array.from({ length: source.pageCount }, (_, i) => ({ uid: uid(), sourceId: source.id, pageIndex: i, rotation: 0 }));
    if (this.isEmpty) {
      // Opening a document isn't something to "undo": it would empty the screen.
      this.id = uid() + uid();
      this.history = [];
      this.future = [];
      this.pages = added;
      this.emit();
    } else this.commit([...this.pages.slice(0, at), ...added, ...this.pages.slice(at)]);
    return added.map((p) => p.uid);
  }

  reorder(uids) {
    const byId = new Map(this.pages.map((p) => [p.uid, p]));
    const next = uids.map((id) => byId.get(id)).filter(Boolean);
    if (next.length !== this.pages.length || next.every((p, i) => p === this.pages[i])) return;
    this.commit(next);
  }

  /** Moves the given pages so the first of them ends up at 0-based position `to`. */
  move(uids, to) {
    const set = new Set(uids);
    const moving = this.pages.filter((p) => set.has(p.uid));
    const rest = this.pages.filter((p) => !set.has(p.uid));
    rest.splice(Math.max(0, Math.min(rest.length, to)), 0, ...moving);
    this.reorder(rest.map((p) => p.uid));
  }

  rotate(uids, delta) {
    const set = new Set(uids);
    this.commit(this.pages.map((p) => (set.has(p.uid) ? { ...p, rotation: (p.rotation + delta + 360) % 360 } : p)));
  }

  remove(uids) {
    const set = new Set(uids);
    this.commit(this.pages.filter((p) => !set.has(p.uid)));
  }

  duplicate(uids) {
    const set = new Set(uids);
    this.commit(this.pages.flatMap((p) => (set.has(p.uid) ? [p, { ...p, uid: uid() }] : [p])));
  }

  undo() {
    if (!this.canUndo) return false;
    this.future.push(this.pages);
    this.pages = this.history.pop();
    this.emit();
    return true;
  }

  redo() {
    if (!this.canRedo) return false;
    this.history.push(this.pages);
    this.pages = this.future.pop();
    this.emit();
    return true;
  }

  entries(uids) {
    if (!uids) return this.pages;
    const set = new Set(uids);
    return this.pages.filter((p) => set.has(p.uid));
  }

  /** A real pdf-lib document of the chosen (default: all) pages. */
  materialize(uids) {
    return assemble(this.entries(uids), this.sources);
  }

  async exportBytes(uids) {
    const entries = this.entries(uids);
    const first = entries[0] && this.sources.get(entries[0].sourceId);
    const untouched = first && entries.length === first.pageCount &&
      entries.every((e, i) => e.sourceId === first.id && e.pageIndex === i && !e.rotation);
    if (untouched) return first.bytes;
    return (await this.materialize(uids)).save();
  }

  /** Swaps in new content for the given pages; `doc` holds them in the same order. */
  async replacePages(uids, doc) {
    await doc.flush();
    // Whatever was just removed must not linger in the file.
    doc.getPages().forEach((page) => trimResources(doc, page));
    collectGarbage(doc);
    const source = await this.createSource(await doc.save(), "edited");
    const position = new Map(uids.map((id, i) => [id, i]));
    this.commit(this.pages.map((p) => (position.has(p.uid) ? { uid: p.uid, sourceId: source.id, pageIndex: position.get(p.uid), rotation: 0 } : p)));
  }

  /** Swaps in a whole new document with the same number of pages. */
  replaceAll(doc) {
    return this.replacePages(this.pages.map((p) => p.uid), doc);
  }

  reset() {
    for (const source of this.sources.values()) this.close(source);
    this.sources.clear();
    this.id = null;
    this.pages = [];
    this.history = [];
    this.future = [];
    this.title = "document";
    this.emit();
  }

  serialize() {
    const ids = new Set(this.pages.map((p) => p.sourceId));
    return {
      id: this.id,
      title: this.title,
      pages: this.pages,
      sources: [...ids].map((id) => { const s = this.sources.get(id); return { id, name: s.name, bytes: s.bytes }; }),
    };
  }

  async restore(data) {
    this.id = data.id || uid() + uid();
    for (const s of data.sources) await this.createSource(s.bytes, s.name, s.id);
    this.title = data.title;
    this.pages = data.pages.filter((p) => this.sources.has(p.sourceId));
    this.emit();
  }
}

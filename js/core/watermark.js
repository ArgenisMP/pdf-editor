// Stamps and logos are usually one image or "form" drawn on many pages.
import { PDFLib } from "./pdf.js";
import { parseContent, spliceContent } from "./content.js";
import { streamBytes } from "./assemble.js";

const { PDFName, PDFDict, PDFArray } = PDFLib;
const N = (s) => PDFName.of(s);

const contentStreams = (doc, page) => {
  const contents = page.node.Contents();
  if (!contents) return [];
  return contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
};

async function fingerprint(stream) {
  const bytes = stream.getContents();
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest).slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("") + ":" + bytes.length;
}

/** What each page draws: [{name, hash, form}] plus watermark annotations. */
async function inventory(doc) {
  const pages = [];
  for (const page of doc.getPages()) {
    const xobjects = page.node.Resources()?.lookupMaybe(N("XObject"), PDFDict);
    const used = new Set();
    for (const stream of contentStreams(doc, page)) {
      for (const op of parseContent(streamBytes(stream))) if (op.op === "Do") used.add(op.args[0].v);
    }
    const items = [];
    for (const name of used) {
      const ref = xobjects?.get(N(name));
      const xobject = ref && doc.context.lookup(ref);
      if (!xobject?.dict) continue;
      items.push({ name, hash: await fingerprint(xobject), form: xobject.dict.get(N("Subtype")) === N("Form") });
    }
    pages.push(items);
  }
  return pages;
}

/** Candidates that appear on at least half of the pages. */
export async function findRepeated(model) {
  const pages = await inventory(await model.materialize());
  const groups = new Map();
  pages.forEach((items, i) => {
    for (const item of items) {
      const g = groups.get(item.hash) || { hash: item.hash, form: item.form, pages: new Set() };
      g.pages.add(i);
      groups.set(item.hash, g);
    }
  });
  const needed = Math.max(2, Math.ceil(pages.length / 2));
  return [...groups.values()].filter((g) => g.pages.size >= needed)
    .map((g) => ({ hash: g.hash, form: g.form, count: g.pages.size, first: Math.min(...g.pages) }))
    .sort((a, b) => b.count - a.count);
}

/** Deletes the chosen picture from a materialized document; returns the number of pages changed. */
export async function stripXObject(doc, hash) {
  const items = await inventory(doc);
  let changed = 0;
  doc.getPages().forEach((page, i) => {
    const names = new Set(items[i].filter((it) => it.hash === hash).map((it) => it.name));
    if (!names.size) return;
    const streams = contentStreams(doc, page).map((stream) => {
      const bytes = streamBytes(stream);
      const edits = parseContent(bytes).filter((op) => op.op === "Do" && names.has(op.args[0].v)).map((op) => ({ start: op.start, end: op.end, text: "" }));
      return doc.context.register(doc.context.flateStream(spliceContent(bytes, edits)));
    });
    page.node.set(N("Contents"), doc.context.obj(streams));
    const resources = page.node.Resources().clone(doc.context);
    const xobjects = resources.lookup(N("XObject"), PDFDict).clone(doc.context);
    names.forEach((name) => xobjects.delete(N(name)));
    resources.set(N("XObject"), xobjects);
    page.node.set(N("Resources"), resources);
    changed++;
  });
  return changed;
}

/** Removes annotation-style watermarks; returns how many. */
export function stripWatermarkAnnotations(doc) {
  let removed = 0;
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      if (doc.context.lookupMaybe(annots.get(i), PDFDict)?.get(N("Subtype")) === N("Watermark")) { annots.remove(i); removed++; }
    }
  }
  return removed;
}

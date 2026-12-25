// Builds the output PDF from the list of working pages. Instead of copying
// pages into an empty file (which loses form fields and bookmarks, and can
// drag "deleted" pages along as hidden objects), this edits a fresh copy of
// the source document: prune, reorder, then garbage-collect.
import { PDFLib, loadPdfLib } from "./pdf.js";
import { parseContent } from "./content.js";

const { PDFName, PDFDict, PDFArray, PDFRef, PDFString, PDFHexString, PDFNull, PDFNumber, PDFObjectCopier, PDFRawStream, decodePDFRawStream, degrees } = PDFLib;
const N = (s) => PDFName.of(s);
const INHERITED = ["Resources", "MediaBox", "CropBox", "Rotate"];

function flattenInheritance(page) {
  for (const key of INHERITED) {
    if (page.node.get(N(key))) continue;
    const value = page.node.getInheritableAttribute(N(key));
    if (value) page.node.set(N(key), value);
  }
}

function annotRefs(node) {
  const annots = node.Annots();
  return annots ? annots.asArray() : [];
}

/** Calls `fn(container)` for every dictionary and array in the document, including nested ones. */
function walkContainers(doc, fn) {
  const visit = (obj) => {
    if (obj instanceof PDFDict) { fn(obj); for (const [, v] of obj.entries()) visit(v); }
    else if (obj instanceof PDFArray) { fn(obj); for (const v of obj.asArray()) visit(v); }
    else if (obj?.dict instanceof PDFDict) visit(obj.dict);
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) visit(obj);
}

function cleanForm(doc) {
  const acro = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict);
  const fields = acro?.lookupMaybe(N("Fields"), PDFArray);
  if (!fields) return;
  const prune = (array) => {
    for (let i = array.size() - 1; i >= 0; i--) {
      const ref = array.get(i);
      const dict = ref === PDFNull ? null : doc.context.lookupMaybe(ref, PDFDict);
      if (!dict) { array.remove(i); continue; }
      const kids = dict.lookupMaybe(N("Kids"), PDFArray);
      if (kids) { prune(kids); if (!kids.size()) array.remove(i); }
    }
  };
  prune(fields);
  if (!fields.size()) doc.catalog.delete(N("AcroForm"));
}

export function streamBytes(stream) {
  return stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getUnencodedContents();
}

/** Names of the images and forms a content stream actually draws. */
function drawnNames(doc, resources, streams, names, depth = 0) {
  const xobjects = resources?.lookupMaybe(N("XObject"), PDFDict);
  for (const stream of streams) {
    for (const op of parseContent(streamBytes(stream))) {
      if (op.op !== "Do") continue;
      const name = op.args[0].v;
      names.add(name);
      const ref = xobjects?.get(N(name));
      const form = ref && doc.context.lookup(ref);
      // Forms without their own resources borrow the page's.
      if (depth < 6 && form?.dict?.get(N("Subtype")) === N("Form") && !form.dict.get(N("Resources"))) {
        drawnNames(doc, resources, [form], names, depth + 1);
      }
    }
  }
}

/**
 * Pages often share one list of images. After pages are deleted, drop entries
 * the remaining ones never draw, so a deleted page's pictures don't ride along.
 */
export function trimResources(doc, page) {
  try {
    const resources = page.node.Resources();
    const xobjects = resources?.lookupMaybe(N("XObject"), PDFDict);
    const contents = page.node.Contents();
    if (!xobjects || !contents) return;
    const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
    const used = new Set();
    drawnNames(doc, resources, streams, used);
    const unused = xobjects.keys().filter((key) => !used.has(key.decodeText()));
    if (!unused.length) return;
    const trimmed = xobjects.clone(doc.context);
    unused.forEach((key) => trimmed.delete(key));
    const own = resources.clone(doc.context);
    own.set(N("XObject"), trimmed);
    page.node.set(N("Resources"), own);
  } catch (e) {
    console.warn("Left a page's resources as they were:", e.message);
  }
}

/** Removes every page not listed in `keep`, along with every reference to it. */
function prunePages(doc, keep) {
  const pages = doc.getPages();
  pages.forEach(flattenInheritance);
  if (keep.size === pages.length) return pages;
  const gone = new Set();
  const stillUsed = new Set();
  pages.forEach((page, i) => { if (keep.has(i)) annotRefs(page.node).forEach((r) => stillUsed.add(r)); });
  pages.forEach((page, i) => {
    if (keep.has(i)) return;
    gone.add(page.ref);
    for (const r of annotRefs(page.node)) if (r instanceof PDFRef && !stillUsed.has(r)) gone.add(r);
  });
  pages.forEach((page, i) => { if (keep.has(i)) trimResources(doc, page); });
  setPageTree(doc, pages.filter((_, i) => keep.has(i)).map((p) => p.ref));
  walkContainers(doc, (obj) => {
    if (obj instanceof PDFDict) {
      for (const [k, v] of obj.entries()) if (gone.has(v)) obj.set(k, PDFNull);
    } else {
      for (let i = 0; i < obj.size(); i++) if (gone.has(obj.get(i))) obj.set(i, PDFNull);
    }
  });
  for (const ref of gone) doc.context.delete(ref);
  // The accessibility tree describes pages that may no longer exist.
  doc.catalog.delete(N("StructTreeRoot"));
  doc.catalog.delete(N("MarkInfo"));
  cleanForm(doc);
  return pages;
}

function setPageTree(doc, refs) {
  const rootRef = doc.catalog.get(N("Pages"));
  const root = doc.context.lookup(rootRef, PDFDict);
  const kids = doc.context.obj(refs);
  root.set(N("Kids"), kids);
  root.set(N("Count"), PDFNumber.of(refs.length));
  for (const key of INHERITED) root.delete(N(key));
  for (const ref of refs) doc.context.lookup(ref, PDFDict).set(N("Parent"), rootRef);
  // pdf-lib caches its page list.
  doc.pageCache.invalidate();
  doc.pageCount = undefined;
}

/** Drops every object nothing points to, so removed content can't be recovered from the file. */
export function collectGarbage(doc) {
  const reachable = new Set();
  const stack = [doc.context.trailerInfo.Root, doc.context.trailerInfo.Info];
  while (stack.length) {
    const value = stack.pop();
    if (value instanceof PDFRef) {
      if (reachable.has(value)) continue;
      reachable.add(value);
      stack.push(doc.context.lookup(value));
    } else if (value instanceof PDFDict) {
      for (const [, v] of value.entries()) stack.push(v);
    } else if (value instanceof PDFArray) {
      for (const v of value.asArray()) stack.push(v);
    } else if (value?.dict instanceof PDFDict) {
      stack.push(value.dict);
    }
  }
  for (const [ref] of doc.context.enumerateIndirectObjects()) if (!reachable.has(ref)) doc.context.delete(ref);
}

/** A second copy of a page that shares its (never mutated in place) content. */
function duplicatePage(doc, ref) {
  const node = doc.context.lookup(ref, PDFDict);
  const copy = node.clone(doc.context);
  const contents = copy.get(N("Contents"));
  if (contents instanceof PDFArray) copy.set(N("Contents"), contents.clone(doc.context));
  // Links and notes are copied; form widgets can't belong to two pages.
  const annots = node.Annots();
  if (annots) {
    const kept = annots.asArray().filter((r) => doc.context.lookupMaybe(r, PDFDict)?.get(N("Subtype")) !== N("Widget"));
    copy.set(N("Annots"), doc.context.obj(kept));
  }
  return doc.context.register(copy);
}

function stripInternalLinks(doc) {
  for (const page of doc.getPages()) {
    for (const ref of annotRefs(page.node)) {
      const annot = doc.context.lookupMaybe(ref, PDFDict);
      if (!annot || annot.get(N("Subtype")) !== N("Link")) continue;
      annot.delete(N("Dest"));
      if (annot.lookupMaybe(N("A"), PDFDict)?.get(N("S")) === N("GoTo")) annot.delete(N("A"));
    }
  }
}

/** Registers the form fields belonging to pages that were appended from another document. */
function adoptFields(out, pages, sourceAcro, source) {
  const roots = new Set();
  for (const ref of pages) {
    for (const annot of annotRefs(out.context.lookup(ref, PDFDict))) {
      let r = annot;
      let dict = out.context.lookupMaybe(r, PDFDict);
      if (dict?.get(N("Subtype")) !== N("Widget")) continue;
      while (dict.get(N("Parent"))) { r = dict.get(N("Parent")); dict = out.context.lookup(r, PDFDict); }
      roots.add(r);
    }
  }
  if (!roots.size) return;
  let acro = out.catalog.lookupMaybe(N("AcroForm"), PDFDict);
  if (!acro) {
    acro = out.context.obj({ Fields: [] });
    out.catalog.set(N("AcroForm"), out.context.register(acro));
    const copier = PDFObjectCopier.for(source.context, out.context);
    for (const key of ["DR", "DA"]) if (sourceAcro?.get(N(key))) acro.set(N(key), copier.copy(sourceAcro.get(N(key))));
  }
  const fields = acro.lookup(N("Fields"), PDFArray);
  const nameOf = (dict) => {
    const t = dict.get(N("T"));
    return t instanceof PDFString || t instanceof PDFHexString ? t.decodeText() : "";
  };
  const names = new Set(fields.asArray().map((r) => nameOf(out.context.lookup(r, PDFDict))));
  for (const ref of roots) {
    const dict = out.context.lookup(ref, PDFDict);
    let name = nameOf(dict);
    if (name && names.has(name)) {
      let n = 2;
      while (names.has(`${name}_${n}`)) n++;
      name = `${name}_${n}`;
      dict.set(N("T"), PDFHexString.fromText(name));
    }
    names.add(name);
    fields.push(ref);
  }
}

/**
 * @param entries working pages in output order: {sourceId, pageIndex, rotation}
 * @param sources Map<sourceId, {bytes}>
 */
export async function assemble(entries, sources) {
  if (!entries.length) throw new Error("There are no pages to save.");
  const counts = new Map();
  for (const e of entries) counts.set(e.sourceId, (counts.get(e.sourceId) || 0) + 1);
  const baseId = [...counts].sort((a, b) => b[1] - a[1])[0][0];

  const doc = await loadPdfLib(sources.get(baseId).bytes);
  const keep = new Set(entries.filter((e) => e.sourceId === baseId).map((e) => e.pageIndex));
  const basePages = prunePages(doc, keep);

  const order = new Array(entries.length);
  const used = new Set();
  entries.forEach((e, i) => {
    if (e.sourceId !== baseId) return;
    const ref = basePages[e.pageIndex].ref;
    order[i] = used.has(ref) ? duplicatePage(doc, ref) : ref;
    used.add(ref);
  });

  for (const sourceId of counts.keys()) {
    if (sourceId === baseId) continue;
    const other = await loadPdfLib(sources.get(sourceId).bytes);
    const mine = entries.map((e, i) => [e, i]).filter(([e]) => e.sourceId === sourceId);
    prunePages(other, new Set(mine.map(([e]) => e.pageIndex)));
    stripInternalLinks(other);
    const liveIndex = [...new Set(mine.map(([e]) => e.pageIndex))].sort((a, b) => a - b);
    const copied = await doc.copyPages(other, liveIndex.map((_, i) => i)); // `other` now holds only these
    const refs = copied.map((page) => {
      const ref = doc.context.register(page.node);
      // Widgets and notes point back at their page; aim them at the copy that will be used.
      for (const r of annotRefs(page.node)) {
        const annot = doc.context.lookupMaybe(r, PDFDict);
        if (annot?.get(N("P"))) annot.set(N("P"), ref);
      }
      return ref;
    });
    const usedHere = new Set();
    for (const [e, i] of mine) {
      const ref = refs[liveIndex.indexOf(e.pageIndex)];
      order[i] = usedHere.has(ref) ? duplicatePage(doc, ref) : ref;
      usedHere.add(ref);
    }
    adoptFields(doc, refs, other.catalog.lookupMaybe(N("AcroForm"), PDFDict), other);
  }

  const reordered = entries.some((e, i) => e.sourceId !== baseId || e.pageIndex !== i) || entries.length !== basePages.length;
  setPageTree(doc, order);
  if (reordered) doc.catalog.delete(N("PageLabels"));
  const pages = doc.getPages();
  entries.forEach((e, i) => {
    if (e.rotation) pages[i].setRotation(degrees((((pages[i].getRotation().angle + e.rotation) % 360) + 360) % 360));
  });
  collectGarbage(doc);
  return doc;
}

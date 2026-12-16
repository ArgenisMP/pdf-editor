import { PDFLib, renderPageToCanvas } from "./pdf-engine.js";

const { PDFName, PDFDict, PDFArray } = PDFLib;

// ---------------- extract images ----------------

/**
 * Pulls embedded JPEG images out directly (their stream bytes already *are* a
 * valid .jpg - that's what the DCTDecode filter means). Flate-compressed raw
 * bitmaps and other encodings (JPX, CCITT fax, indexed palettes) are skipped -
 * genuinely decoding every PDF image filter is a project of its own; this
 * covers the common case of embedded photos/scans.
 */
export async function extractImages(model) {
  const doc = await model.materialize();
  const results = [];
  let skipped = 0;

  for (let i = 0; i < doc.getPageCount(); i++) {
    const page = doc.getPage(i);
    const xobjDict = page.node.Resources()?.lookup(PDFName.of("XObject"), PDFDict);
    if (!xobjDict) continue;
    for (const [name, ref] of xobjDict.entries()) {
      const xobj = doc.context.lookup(ref);
      const subtype = xobj?.dict?.get?.(PDFName.of("Subtype"));
      if (!subtype || subtype !== PDFName.of("Image")) continue;
      const filter = xobj.dict.get(PDFName.of("Filter"));
      if (filter === PDFName.of("DCTDecode")) {
        results.push({ pageIndex: i, name: name.asString?.() || String(name), ext: "jpg", mime: "image/jpeg", bytes: xobj.getContents() });
      } else {
        skipped++;
      }
    }
  }
  return { results, skipped };
}

// ---------------- convert to JPG ----------------

export async function toJpgPages(model, dpi = 150) {
  const out = [];
  for (let i = 0; i < model.pages.length; i++) {
    const p = model.pages[i];
    const source = model.sources.get(p.sourceId);
    const pdfjsPage = await source.pdfjsDoc.getPage(p.pageIndex + 1);
    const naturalWidth = pdfjsPage.getViewport({ scale: 1, rotation: p.rotation }).width;
    const targetWidth = Math.round(naturalWidth * (dpi / 72));
    const canvas = await renderPageToCanvas(source.pdfjsDoc, p.pageIndex, { rotation: p.rotation, targetWidth });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    out.push({ index: i, blob });
  }
  return out;
}

// ---------------- extract tables (whitespace-gap heuristic, like the Java version) ----------------

const ROW_TOLERANCE = 3;
const COLUMN_GAP_FACTOR = 2.2;

export async function extractTables(model, uids) {
  const tablesByUid = [];
  for (const uid of uids) {
    const { source, page: workingPage } = model.sourceFor(uid);
    const pdfjsPage = await source.pdfjsDoc.getPage(workingPage.pageIndex + 1);
    const content = await pdfjsPage.getTextContent();
    tablesByUid.push(clusterIntoRows(content.items));
  }
  return tablesByUid;
}

function clusterIntoRows(items) {
  const chars = items.filter((it) => it.str && it.str.trim().length).map((it) => ({
    text: it.str,
    x: it.transform[4],
    y: it.transform[5],
    width: it.width,
    spaceWidth: Math.max(2, it.height * 0.3),
  }));
  chars.sort((a, b) => b.y - a.y || a.x - b.x); // PDF y grows upward; read top to bottom

  const rows = [];
  let current = [];
  let currentY = null;
  for (const c of chars) {
    if (current.length && Math.abs(c.y - currentY) > ROW_TOLERANCE) {
      rows.push(current);
      current = [];
    }
    current.push(c);
    currentY = c.y;
  }
  if (current.length) rows.push(current);

  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const cells = [];
    let cell = "";
    let lastEndX = null;
    const avgWidth = row.reduce((s, c) => s + c.width, 0) / row.length || 5;
    for (const c of row) {
      if (lastEndX !== null) {
        const gap = c.x - lastEndX;
        if (gap > COLUMN_GAP_FACTOR * Math.max(avgWidth, c.spaceWidth)) {
          cells.push(cell.trim());
          cell = "";
        } else if (gap > c.spaceWidth * 0.6 && !cell.endsWith(" ")) {
          cell += " ";
        }
      }
      cell += c.text;
      lastEndX = c.x + c.width;
    }
    if (cell.trim()) cells.push(cell.trim());
    return cells;
  });
}

export function tablesToCsv(table) {
  return table.map((row) => row.map(csvEscape).join(",")).join("\r\n");
}

function csvEscape(value) {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

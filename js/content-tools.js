// "Edit text" and "remove watermark" operate the same way: find a matching
// text run via pdf.js's text layer, cover its tight bounding box with a
// sampled background color, and (for edit-text) draw the replacement on top.
//
// Honest limitation, called out in the UI: a match must fall entirely within
// a single text run as pdf.js reports it - text split across several kerned
// fragments by the PDF's own generator may not be found as one piece. This
// also only covers that run's own box, so if a watermark visually overlaps
// unrelated text pixel-for-pixel (rare, but possible with a translucent
// diagonal stamp), that small overlap area is covered too.
import { PDFLib, renderPageToCanvas } from "./pdf-engine.js";

const { StandardFonts, rgb } = PDFLib;

async function reconstructPageText(pdfjsPage) {
  const content = await pdfjsPage.getTextContent();
  let fullText = "";
  const spans = [];
  content.items.forEach((item, idx) => {
    if (!item.str) return;
    const start = fullText.length;
    fullText += item.str;
    spans.push({ item, idx, start, end: fullText.length });
    fullText += "\n";
  });
  return { fullText, spans };
}

function findMatchesInPage(fullText, spans, query, caseSensitive) {
  const haystack = caseSensitive ? fullText : fullText.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches = [];
  let from = 0;
  while (true) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) break;
    const end = at + needle.length;
    const span = spans.find((s) => at >= s.start && end <= s.end);
    if (span) matches.push({ span, localStart: at - span.start, localEnd: end - span.start });
    from = at + 1;
  }
  return matches;
}

function itemBBox(item) {
  const [a, b, c, d, e, f] = item.transform;
  const height = item.height || Math.hypot(c, d) || Math.abs(d) || 10;
  const width = item.width || Math.hypot(a, b) || 0;
  return { x: e, y: f, width, height, a, b, c, d };
}

async function renderForSampling(pdfjsPage) {
  const scale = 2;
  const viewport = pdfjsPage.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d");
  await pdfjsPage.render({ canvasContext: ctx, viewport }).promise;
  return { ctx, viewport, canvas };
}

function sampleBackgroundColor({ ctx, viewport, canvas }, bbox) {
  const [vx, vy] = viewport.convertToViewportPoint(bbox.x - 6, bbox.y + bbox.height / 2);
  const px = Math.max(0, Math.min(canvas.width - 1, Math.round(vx)));
  const py = Math.max(0, Math.min(canvas.height - 1, Math.round(vy)));
  const [r, g, bch] = ctx.getImageData(px, py, 1, 1).data;
  return rgb(r / 255, g / 255, bch / 255);
}

/**
 * @param {object} opts { model, scope: 'all'|uid[], find, replace, caseSensitive }
 * @returns {Promise<{replaced:number, skipped:number}>}
 */
export async function editText({ model, scope, find, replace, caseSensitive }) {
  const targetUids = scope === "all" ? model.pages.map((p) => p.uid) : scope;
  const doc = await model.materialize(targetUids);
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  let replaced = 0, skipped = 0;

  for (let i = 0; i < targetUids.length; i++) {
    const { source, page: workingPage } = model.sourceFor(targetUids[i]);
    const pdfjsPage = await source.pdfjsDoc.getPage(workingPage.pageIndex + 1);
    const { fullText, spans } = await reconstructPageText(pdfjsPage);
    const matches = findMatchesInPage(fullText, spans, find, caseSensitive);
    if (!matches.length) continue;

    const pdfPage = doc.getPage(i);
    const sampler = await renderForSampling(pdfjsPage);
    for (const m of matches) {
      try {
        const bbox = itemBBox(m.span.item);
        const bg = sampleBackgroundColor(sampler, bbox);
        pdfPage.drawRectangle({ x: bbox.x - 1, y: bbox.y - 2, width: bbox.width + 2, height: bbox.height + 3, color: bg });
        if (replace) {
          const fontSize = bbox.height * 0.82;
          pdfPage.drawText(sanitize(replace), { x: bbox.x, y: bbox.y, size: fontSize, font: helv, color: rgb(0, 0, 0) });
        }
        replaced++;
      } catch (e) {
        console.error(e);
        skipped++;
      }
    }
  }

  await model.replaceAllPages(targetUids, doc);
  return { replaced, skipped };
}

export async function removeWatermarkText({ model, watermarkText, caseSensitive = false }) {
  return editText({ model, scope: "all", find: watermarkText, replace: "", caseSensitive }).then(
    ({ replaced }) => ({ removed: replaced })
  );
}

/** Auto-detects an image that repeats, byte-identically, across a chunk of pages and drops it. */
export async function removeWatermarkImage({ model, minFraction = 0.4 }) {
  const doc = await model.materialize();
  const pageCount = doc.getPageCount();
  const hashCounts = new Map();
  const perPageImages = [];

  for (let i = 0; i < pageCount; i++) {
    const page = doc.getPage(i);
    const xobjDict = page.node.Resources()?.lookup(PDFLib.PDFName.of("XObject"), PDFLib.PDFDict);
    const found = [];
    if (xobjDict) {
      for (const [name, ref] of xobjDict.entries()) {
        const xobj = doc.context.lookup(ref);
        if (xobj?.dict?.get?.(PDFLib.PDFName.of("Subtype"))?.toString() === "/Image") {
          const hash = await hashBytes(xobj.getContents ? xobj.getContents() : new Uint8Array());
          found.push({ name, hash });
          hashCounts.set(hash, (hashCounts.get(hash) || 0) + 1);
        }
      }
    }
    perPageImages.push(found);
  }

  let targetHash = null, bestCount = 0;
  for (const [hash, count] of hashCounts) {
    if (count >= Math.max(2, minFraction * pageCount) && count > bestCount) { targetHash = hash; bestCount = count; }
  }
  if (!targetHash) {
    throw new Error("No image repeats across enough pages to be auto-detected as a watermark. Try the text-based removal instead.");
  }

  for (let i = 0; i < pageCount; i++) {
    const page = doc.getPage(i);
    const xobjDict = page.node.Resources()?.lookup(PDFLib.PDFName.of("XObject"), PDFLib.PDFDict);
    for (const { name, hash } of perPageImages[i]) {
      if (hash === targetHash && xobjDict) xobjDict.delete(PDFLib.PDFName.of(name));
    }
  }

  await model.replaceAllPages(model.pages.map((p) => p.uid), doc);
  return { pagesAffected: bestCount };
}

async function hashBytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sanitize(text) {
  return [...text].map((c) => (c.codePointAt(0) < 256 ? c : "?")).join("");
}

// PDF -> Word: keeps paragraphs, headings, bold, italic and pictures. Exact page
// layout is not reproduced; pages with no text (scans) are included whole.
import { analyzePage } from "./textops.js";
import { pdfjsLib, renderPage, canvasToBytes } from "./pdf.js";

const SCALE = 150 / 72;

/** Where each picture sits on the page, as [x, y, width, height] in view points. */
async function imageBoxes(page, viewport) {
  const { OPS, Util } = pdfjsLib;
  const { fnArray, argsArray } = await page.getOperatorList();
  const boxes = [], stack = [];
  let ctm = viewport.transform;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], args = argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = Util.transform(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (args?.[0]) ctm = Util.transform(ctm, args[0]);
    } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      // An image fills the unit square of the current matrix.
      const [a, b, c, d, e, f] = ctm;
      const xs = [e, e + a, e + c, e + a + c], ys = [f, f + b, f + d, f + b + d];
      const left = Math.max(0, Math.min(...xs)), top = Math.max(0, Math.min(...ys));
      const width = Math.min(viewport.width, Math.max(...xs)) - left, height = Math.min(viewport.height, Math.max(...ys)) - top;
      if (width >= 24 && height >= 24) boxes.push([left, top, width, height]);
    }
  }
  return boxes;
}

async function cut(canvas, [x, y, width, height]) {
  const piece = document.createElement("canvas");
  piece.width = Math.max(1, Math.round(width * SCALE));
  piece.height = Math.max(1, Math.round(height * SCALE));
  piece.getContext("2d").drawImage(canvas, x * SCALE, y * SCALE, width * SCALE, height * SCALE, 0, 0, piece.width, piece.height);
  return { data: await canvasToBytes(piece, "image/jpeg", 0.88), y, width, height };
}

function linesOf(analysis, viewport) {
  const lines = [];
  for (const seg of analysis.segments) {
    const [x, y] = viewport.convertToViewportPoint(...seg.start);
    const [endX] = viewport.convertToViewportPoint(...seg.end);
    const runs = [];
    for (let i = 0; i < seg.text.length; i++) {
      const font = analysis.shows[seg.map[i]?.show]?.font;
      const last = runs[runs.length - 1];
      if (last && (!font || (font.bold === last.bold && font.italic === last.italic))) last.text += seg.text[i];
      else runs.push({ text: seg.text[i], bold: !!font?.bold, italic: !!font?.italic });
    }
    const previous = lines[lines.length - 1];
    if (previous && Math.abs(y - previous.y) < seg.size * 0.5 && x >= previous.end - 1) {
      previous.runs.push({ text: x - previous.end > seg.size * 1.5 ? "\t" : " " }, ...runs);
      previous.end = endX;
    } else lines.push({ x, y, end: endX, size: seg.size, serif: seg.show.font.serif, runs });
  }
  return lines;
}

function paragraphsOf(lines, pageWidth) {
  const out = [];
  for (const line of lines) {
    const p = out[out.length - 1];
    const gap = p ? line.y - p.lastY : 0;
    // A line continues a paragraph when it follows closely, in the same size, and the previous one ran long.
    const continues = p && gap > 0 && gap < line.size * 1.65 && Math.abs(line.size - p.size) < p.size * 0.1 &&
      Math.abs(line.x - p.x) < line.size * 2.5 && p.lastEnd > pageWidth * 0.68 && !line.runs.some((r) => r.text === "\t");
    if (!continues) {
      out.push({ x: line.x, y: line.y, size: line.size, serif: line.serif, lastY: line.y, lastEnd: line.end, runs: line.runs });
      continue;
    }
    const last = p.runs[p.runs.length - 1];
    if (/\p{L}-$/u.test(last.text) && /^\p{Ll}/u.test(line.runs[0].text)) last.text = last.text.slice(0, -1);
    else last.text += " ";
    p.runs.push(...line.runs);
    p.lastY = line.y;
    p.lastEnd = line.end;
  }
  return out;
}

export async function toDocx(model, progress) {
  const docx = await import("../../vendor/docx/index.mjs");
  const { Document, Paragraph, TextRun, ImageRun, PageBreak, Packer, HeadingLevel, Tab } = docx;
  const pages = [];
  for (let i = 0; i < model.pages.length; i++) {
    progress?.(i / model.pages.length);
    const entry = model.pages[i];
    const page = await model.pdfPage(entry);
    const rotation = await model.rotationOf(entry);
    const viewport = page.getViewport({ scale: 1, rotation });
    const paragraphs = paragraphsOf(linesOf(await analyzePage(page), viewport), viewport.width);
    let boxes = paragraphs.length ? await imageBoxes(page, viewport) : [[0, 0, viewport.width, viewport.height]];
    // A page-sized image behind plenty of text is a scan or a background, not a picture to keep.
    const letters = paragraphs.reduce((n, p) => n + p.runs.reduce((m, r) => m + r.text.length, 0), 0);
    if (letters > 120) boxes = boxes.filter(([, , w, h]) => w * h < viewport.width * viewport.height * 0.7);
    const pictures = [];
    if (boxes.length) {
      const canvas = await renderPage(page, { scale: SCALE, rotation });
      for (const box of boxes) pictures.push(await cut(canvas, box));
    }
    pages.push({ paragraphs, pictures, viewport });
  }

  const sizes = pages.flatMap((p) => p.paragraphs.flatMap((q) => Array(Math.ceil(q.runs.map((r) => r.text).join("").length / 20)).fill(q.size))).sort((a, b) => a - b);
  const body = sizes[Math.floor(sizes.length / 2)] || 11;

  const first = pages[0].viewport; // every Word page takes the size of the first
  const picture = ({ data, width, height }) => {
    // Word measures pictures in 96-per-inch pixels; keep them inside the margins.
    const fit = Math.min(1, (first.width - 100) / width, (first.height - 140) / height);
    return new Paragraph({ spacing: { after: 120 }, children: [new ImageRun({ type: "jpg", data, transformation: { width: Math.round(width * fit * 4 / 3), height: Math.round(height * fit * 4 / 3) } })] });
  };
  const text = (p) => new Paragraph({
    heading: p.size > body * 1.55 ? HeadingLevel.HEADING_1 : p.size > body * 1.2 ? HeadingLevel.HEADING_2 : undefined,
    spacing: { after: 120 },
    children: p.runs.map((r) => (r.text === "\t" ? new TextRun({ children: [new Tab()] })
      : new TextRun({ text: r.text, bold: r.bold, italics: r.italic, size: Math.round(p.size * 2), font: p.serif ? "Times New Roman" : "Arial", color: "000000" }))),
  });

  const children = pages.flatMap(({ paragraphs, pictures }, i) => {
    // Text keeps its reading order; each picture goes before the first paragraph below its top edge.
    const items = paragraphs.map((p) => ({ y: p.y, node: text(p) }));
    for (const img of [...pictures].sort((a, b) => a.y - b.y)) {
      const at = items.findIndex((item) => item.y > img.y);
      items.splice(at === -1 ? items.length : at, 0, { y: img.y, node: picture(img) });
    }
    const nodes = items.map((item) => item.node);
    if (i > 0) nodes.unshift(new Paragraph({ children: [new PageBreak()] }));
    return nodes;
  });

  const twips = (pt) => Math.round(pt * 20);
  const doc = new Document({ sections: [{ properties: { page: { size: { width: twips(first.width), height: twips(first.height) }, margin: { top: 1000, bottom: 1000, left: 1000, right: 1000 } } }, children }] });
  return Packer.toBlob(doc);
}

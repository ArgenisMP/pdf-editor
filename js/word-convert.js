import { Document, Paragraph, TextRun, PageBreak, Packer } from "../vendor/docx/index.mjs";

/**
 * Text-reflow conversion, like the server version before it: extracts text
 * page by page and lays it out as paragraphs with a page break between pages.
 * Doesn't preserve exact layout, columns, fonts or images - no lightweight
 * library does that reliably from a PDF.
 */
export async function toDocxBlob(model) {
  const children = [];
  for (let i = 0; i < model.pages.length; i++) {
    const p = model.pages[i];
    const source = model.sources.get(p.sourceId);
    const pdfjsPage = await source.pdfjsDoc.getPage(p.pageIndex + 1);
    const content = await pdfjsPage.getTextContent();

    const lines = groupIntoLines(content.items);
    for (const line of lines) {
      children.push(new Paragraph({ children: [new TextRun(line)] }));
    }
    if (i < model.pages.length - 1) {
      children.push(new Paragraph({ children: [new TextRun({ children: [new PageBreak()] })] }));
    }
  }

  const doc = new Document({ sections: [{ children }] });
  return Packer.toBlob(doc);
}

function groupIntoLines(items) {
  const chars = items.filter((it) => it.str !== undefined);
  chars.sort((a, b) => b.transform[5] - a.transform[5] || a.transform[4] - b.transform[4]);
  const lines = [];
  let current = "";
  let currentY = null;
  for (const it of chars) {
    const y = it.transform[5];
    if (currentY !== null && Math.abs(y - currentY) > 3) {
      lines.push(current);
      current = "";
    }
    current += it.str;
    currentY = y;
    if (it.hasEOL) { lines.push(current); current = ""; currentY = null; }
  }
  if (current) lines.push(current);
  return lines;
}

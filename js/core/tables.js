// Finds tables by lining up gaps in the text, and writes them as CSV or XLSX.
import { buildZip } from "./zip.js";

async function rowsOf(page, rotation) {
  const viewport = page.getViewport({ scale: 1, rotation });
  const { items } = await page.getTextContent();
  const words = items.filter((it) => it.str?.trim()).map((it) => {
    const [x, y] = viewport.convertToViewportPoint(it.transform[4], it.transform[5]);
    return { text: it.str, x, y, width: it.width, height: it.height || 10 };
  }).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const w of words) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(w.y - row.y) < w.height * 0.5) row.words.push(w);
    else rows.push({ y: w.y, height: w.height, words: [w] });
  }
  for (const row of rows) {
    row.words.sort((a, b) => a.x - b.x);
    row.cells = [];
    for (const w of row.words) {
      const cell = row.cells[row.cells.length - 1];
      const gap = cell ? w.x - cell.end : 0;
      if (cell && gap < w.height * 0.9) {
        if (gap > w.height * 0.15 && !cell.text.endsWith(" ")) cell.text += " ";
        cell.text += w.text;
        cell.end = w.x + w.width;
      } else row.cells.push({ text: w.text, start: w.x, end: w.x + w.width });
    }
  }
  return rows;
}

function toGrid(rows) {
  // Columns are the horizontal bands that the cells of all rows cover.
  const spans = rows.flatMap((r) => r.cells.map((c) => [c.start, c.end])).sort((a, b) => a[0] - b[0]);
  const columns = [];
  for (const [start, end] of spans) {
    const last = columns[columns.length - 1];
    if (last && start < last[1] - 1) last[1] = Math.max(last[1], end);
    else columns.push([start, end]);
  }
  return rows.map((row) => {
    const out = columns.map(() => "");
    for (const cell of row.cells) {
      const overlap = columns.map(([a, b]) => Math.min(b, cell.end) - Math.max(a, cell.start));
      const i = overlap.indexOf(Math.max(...overlap));
      out[i] = out[i] ? `${out[i]} ${cell.text.trim()}` : cell.text.trim();
    }
    return out;
  });
}

export async function findTables(model, uids) {
  const tables = [];
  for (const entry of model.entries(uids)) {
    const rows = await rowsOf(await model.pdfPage(entry), await model.rotationOf(entry));
    let block = [];
    const flush = () => {
      if (block.length >= 2) tables.push({ page: model.index(entry.uid) + 1, rows: toGrid(block) });
      block = [];
    };
    for (const row of rows) {
      const previous = block[block.length - 1];
      if (row.cells.length < 2 || (previous && row.y - previous.y > previous.height * 3.5)) flush();
      if (row.cells.length >= 2) block.push(row);
    }
    flush();
  }
  return tables;
}

const NUMBER = /^-?(0|[1-9]\d{0,2}(,\d{3})+|[1-9]\d{0,14})(\.\d+)?$/;

export function toCsv(rows) {
  const cell = (v) => {
    // Stop spreadsheet apps from running text as a formula.
    const safe = /^[=+\-@]/.test(v) && !NUMBER.test(v) ? `'${v}` : v;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return "\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

const xml = (s) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const column = (i) => (i >= 26 ? column(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));

export function toXlsx(tables) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  const names = tables.map((t, i) => `Page ${t.page} table ${i + 1}`.slice(0, 31));
  const files = [
    ["[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${tables.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`],
    ["_rels/.rels", `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<Relationships xmlns="${pkg}">${tables.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`],
    ...tables.map((t, i) => [`xl/worksheets/sheet${i + 1}.xml`, `<worksheet xmlns="${main}"><sheetData>${t.rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => {
      const ref = `${column(c)}${r + 1}`;
      return NUMBER.test(v) ? `<c r="${ref}"><v>${v.replace(/,/g, "")}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    }).join("")}</row>`).join("")}</sheetData></worksheet>`]),
  ];
  return buildZip(files.map(([name, text]) => ({ name, bytes: new TextEncoder().encode(head + text) })));
}

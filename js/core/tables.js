// Finds tables and writes them as CSV or XLSX. Ruled tables are read from their
// drawn borders; unruled ones by lining up the gaps in the text.
import { buildZip } from "./zip.js";
import { pdfjsLib } from "./pdf.js";

/** The straight horizontal and vertical lines drawn on a page, in view coordinates. */
async function rulings(page, viewport) {
  const { OPS, Util } = pdfjsLib;
  const { fnArray, argsArray } = await page.getOperatorList();
  const stroking = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const across = [], down = [], stack = [];
  let ctm = viewport.transform;
  const add = (x1, y1, x2, y2) => {
    if (Math.abs(y2 - y1) <= 2.5 && Math.abs(x2 - x1) >= 4) across.push({ at: (y1 + y2) / 2, from: Math.min(x1, x2), to: Math.max(x1, x2) });
    else if (Math.abs(x2 - x1) <= 2.5 && Math.abs(y2 - y1) >= 4) down.push({ at: (x1 + x2) / 2, from: Math.min(y1, y2), to: Math.max(y1, y2) });
  };
  const subpath = (points, stroked) => {
    if (points.length < 2) return;
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    // A hairline-thin filled box is how many programs draw a border.
    if (box[2] - box[0] <= 2.5 || box[3] - box[1] <= 2.5) add(...box);
    else if (stroked) for (let i = 1; i < points.length; i++) add(...points[i - 1], ...points[i]);
  };
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], args = argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = Util.transform(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (args?.[0]) ctm = Util.transform(ctm, args[0]);
    } else if (fn === OPS.constructPath && args[0] !== OPS.endPath) {
      const data = args[1]?.[0];
      if (!data) continue;
      const stroked = stroking.has(args[0]);
      const point = (k) => [ctm[0] * data[k] + ctm[2] * data[k + 1] + ctm[4], ctm[1] * data[k] + ctm[3] * data[k + 1] + ctm[5]];
      let points = [];
      // Path data: 0 move, 1 line, 2 cubic, 3 quadratic, 4 close.
      for (let k = 0; k < data.length;) {
        const op = data[k++];
        if (op === 0) { subpath(points, stroked); points = [point(k)]; k += 2; }
        else if (op === 1) { points.push(point(k)); k += 2; }
        else if (op === 2) { k += 6; points = []; }
        else if (op === 3) { k += 4; points = []; }
        else if (points.length) points.push(points[0]);
      }
      subpath(points, stroked);
    }
  }
  return { across, down };
}

/** Groups lines that cross into grids: [{ xs, ys }] with column and row edges. */
function gridsOf({ across, down }) {
  if (across.length + down.length > 4000) return []; // a drawing, not a table
  const lines = [...across.map((l) => ({ ...l, flat: true })), ...down];
  const parent = lines.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const meet = (h, v) => v.at >= h.from - 2 && v.at <= h.to + 2 && h.at >= v.from - 2 && h.at <= v.to + 2;
  for (let i = 0; i < across.length; i++) {
    for (let j = across.length; j < lines.length; j++) if (meet(lines[i], lines[j])) parent[find(i)] = find(j);
  }
  const groups = new Map();
  lines.forEach((l, i) => {
    const key = find(i);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(l);
  });
  const edges = (values) => values.sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1] > 3);
  return [...groups.values()]
    .map((group) => ({ xs: edges(group.filter((l) => !l.flat).map((l) => l.at)), ys: edges(group.filter((l) => l.flat).map((l) => l.at)) }))
    .filter((g) => g.xs.length >= 3 && g.ys.length >= 3)
    .sort((a, b) => a.ys[0] - b.ys[0]);
}

const between = (edges, v) => edges.findIndex((e, i) => i < edges.length - 1 && v >= e && v < edges[i + 1]);

async function wordsOf(page, viewport) {
  const { items } = await page.getTextContent();
  return items.filter((it) => it.str?.trim()).map((it) => {
    const [x, y] = viewport.convertToViewportPoint(it.transform[4], it.transform[5]);
    return { text: it.str, x, y, width: it.width, height: it.height || 10 };
  }).sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Puts each word in the cell of the grid it sits in; returns the rows and the words left over. */
function fillGrid({ xs, ys }, words) {
  const cells = ys.slice(1).map(() => xs.slice(1).map(() => []));
  const rest = [];
  for (const w of words) {
    const col = between(xs, w.x + w.width / 2), row = between(ys, w.y - w.height * 0.3);
    if (col === -1 || row === -1) rest.push(w);
    else cells[row][col].push(w);
  }
  const rows = cells.map((row) => row.map((list) => list.map((w) => w.text.trim()).join(" "))).filter((row) => row.some(Boolean));
  return { rows, rest };
}

function rowsOf(words) {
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

/** Two columns of prose line up like a table does; their "cells" are long sentences. */
function looksLikeProse(grid) {
  const cells = grid.flat().filter(Boolean);
  const long = cells.filter((c) => c.length > 40 || c.split(" ").length >= 8).length;
  return long > cells.length * 0.4;
}

/** A lone line just under a row, starting where one of its cells starts, is that cell wrapping. */
function wrapsInto(row, previous) {
  if (!previous || row.cells.length !== 1 || row.y - previous.y > previous.height * 1.6) return null;
  const [cell] = row.cells;
  return previous.cells.find((c) => Math.abs(c.start - cell.start) < 3) || null;
}

export async function findTables(model, uids) {
  const tables = [];
  for (const entry of model.entries(uids)) {
    const page = await model.previewPage(entry);
    const viewport = page.getViewport({ scale: 1, rotation: await model.rotationOf(entry) });
    const number = model.index(entry.uid) + 1;
    let words = await wordsOf(page, viewport);
    for (const grid of gridsOf(await rulings(page, viewport))) {
      const { rows, rest } = fillGrid(grid, words);
      if (rows.length < 2 || looksLikeProse(rows)) continue;
      tables.push({ page: number, rows });
      words = rest;
    }
    let block = [];
    const flush = () => {
      if (block.length >= 2) {
        const rows = toGrid(block);
        if (!looksLikeProse(rows)) tables.push({ page: number, rows });
      }
      block = [];
    };
    for (const row of rowsOf(words)) {
      const previous = block[block.length - 1];
      const into = wrapsInto(row, previous);
      if (into) {
        into.text += ` ${row.cells[0].text}`;
        into.end = Math.max(into.end, row.cells[0].end);
        previous.y = row.y;
        continue;
      }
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

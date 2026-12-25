// Word, pictures, text/OCR, tables and embedded images.
import { h } from "../ui/dom.js";
import { openSheet } from "../ui/sheet.js";
import { toast } from "../ui/toast.js";
import { withButton } from "../ui/busy.js";
import { download, safeName, share, canShare } from "../ui/files.js";
import { renderPage, canvasToBytes } from "../core/pdf.js";
import { toDocx } from "../core/word.js";
import { findTables, toCsv, toXlsx } from "../core/tables.js";
import { extractImages } from "../core/images.js";
import { LANGUAGES, extractText, makeSearchable } from "../core/ocr.js";
import { deliver, zipBytes } from "./save.js";

const scopeNote = (uids) => h("p.hint", {}, uids ? `Using the ${uids.length} selected page${uids.length > 1 ? "s" : ""}.` : "Using all pages.");
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const segmented = (options, initial, onChange) => {
  const el = h("div.segmented", {}, options.map(([value, label]) => h(`button${value === initial ? ".on" : ""}`, {
    onclick: (e) => {
      el.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === e.currentTarget));
      onChange(value);
    },
  }, label)));
  return el;
};

export function wordSheet(model) {
  openSheet({
    title: "Convert to Word",
    build(body) {
      body.append(
        h("p.hint", {}, "Keeps paragraphs, headings, bold and italic. The exact page layout isn't copied. Scanned pages are included as pictures — run “Text & OCR” on them if you need the words."),
        deliver(async (progress) => new Uint8Array(await (await toDocx(model, progress)).arrayBuffer()), { name: `${safeName(model.title)}.docx`, type: DOCX, progressLabel: "Couldn't convert" }));
    },
  });
}

export function imageExportSheet(model, uids) {
  openSheet({
    title: "Convert to JPG",
    build(body) {
      let dpi = 150, type = "jpeg", count = 1;
      const make = async (progress) => {
        const entries = model.entries(uids);
        count = entries.length;
        const files = [];
        for (let i = 0; i < entries.length; i++) {
          progress(i / entries.length);
          const page = await model.pdfPage(entries[i]);
          const canvas = await renderPage(page, { scale: dpi / 72, rotation: await model.rotationOf(entries[i]) });
          files.push({ name: `${safeName(model.title)}_page${model.index(entries[i].uid) + 1}.${type === "jpeg" ? "jpg" : "png"}`, bytes: await canvasToBytes(canvas, `image/${type}`, 0.92) });
        }
        return count === 1 ? files[0].bytes : zipBytes(files);
      };
      body.append(
        scopeNote(uids),
        h("div.field-label", {}, "Quality", segmented([[96, "Small"], [150, "Good"], [300, "Print"]], dpi, (v) => { dpi = v; })),
        h("div.field-label", {}, "Format", segmented([["jpeg", "JPG"], ["png", "PNG"]], type, (v) => { type = v; })),
        deliver(make, {
          name: () => `${safeName(model.title)}${count === 1 ? (type === "jpeg" ? ".jpg" : ".png") : "_images.zip"}`,
          type: () => (count === 1 ? `image/${type}` : "application/zip"),
          progressLabel: "Couldn't convert",
        }));
    },
  });
}

export function textSheet(model, uids) {
  openSheet({
    title: "Text & OCR",
    build(body) {
      let lang = localStorage.getItem("folio.lang") || (navigator.language?.startsWith("es") ? "eng+spa" : "eng");
      const select = h("select.input", { "aria-label": "Language", onchange: (e) => { lang = e.target.value; localStorage.setItem("folio.lang", lang); } },
        LANGUAGES.map(([value, label]) => h("option", { value, selected: value === lang }, label)));
      const status = h("p.hint.status", { "aria-live": "polite" });
      const result = h("div");
      const read = (button) => withButton(button, async (progress) => {
        const pages = await extractText(model, uids, lang, (fraction, label) => { progress(fraction); if (label) status.textContent = label; });
        status.textContent = "";
        const text = pages.map((p) => (pages.length > 1 ? `— Page ${p.number} —\n${p.text}` : p.text)).join("\n\n");
        if (!pages.some((p) => p.text)) return toast("No text was found.", { type: "error" });
        const area = h("textarea.input.result", { value: text, rows: 10, "aria-label": "Extracted text" });
        result.replaceChildren(area, h("div.row", {},
          h("button.btn.accent.grow", { onclick: async () => {
            try { await navigator.clipboard.writeText(area.value); toast("Copied.", { type: "success" }); }
            catch { area.select(); document.execCommand("copy"); }
          } }, "Copy"),
          canShare("a.txt", "text/plain") ? h("button.btn.grow", { onclick: () => share(new TextEncoder().encode(area.value), `${safeName(model.title)}.txt`, "text/plain") }, "Share") : null,
          h("button.btn.grow", { onclick: () => download(area.value, `${safeName(model.title)}.txt`, "text/plain;charset=utf-8") }, "Save .txt")));
      }, "Couldn't read the text");
      const searchable = (button) => withButton(button, async (progress) => {
        const n = await makeSearchable(model, uids, lang, (fraction, label) => { progress(fraction); if (label) status.textContent = label; });
        status.textContent = "";
        toast(n ? `${n} scanned page${n > 1 ? "s are" : " is"} now searchable.` : "These pages already have selectable text.", { type: "success" });
      }, "Couldn't make it searchable");
      body.append(
        scopeNote(uids),
        h("label.field-label", {}, "Language of the document", select),
        h("p.hint", {}, "Scanned pages are read on your device. The first time downloads the reader (about 7 MB)."),
        h("div.row", {},
          h("button.btn.accent.grow", { onclick: (e) => read(e.currentTarget) }, "Get the text"),
          h("button.btn.grow", { onclick: (e) => searchable(e.currentTarget) }, "Make searchable")),
        status, result);
    },
  });
}

export function tablesSheet(model, uids) {
  openSheet({
    title: "Extract tables",
    async build(body) {
      const status = h("p.hint", {}, "Looking for tables…");
      body.append(scopeNote(uids), status);
      try {
        const tables = await findTables(model, uids);
        if (!tables.length) {
          status.textContent = "No tables found. This looks for text lined up in columns; scans need “Make searchable” first.";
          return;
        }
        status.textContent = `Found ${tables.length} table${tables.length > 1 ? "s" : ""}.`;
        const previews = tables.slice(0, 5).map((t) => h("figure.table-preview", {},
          h("figcaption", {}, `Page ${t.page}`),
          h("div.table-scroll", {}, h("table", {}, t.rows.slice(0, 6).map((row) => h("tr", {}, row.map((cell) => h("td", {}, cell))))))));
        const csv = async () => (tables.length === 1
          ? new TextEncoder().encode(toCsv(tables[0].rows))
          : zipBytes(tables.map((t, i) => ({ name: `page${t.page}_table${i + 1}.csv`, bytes: new TextEncoder().encode(toCsv(t.rows)) }))));
        body.append(...previews,
          h("p.field-label", {}, "Excel"),
          deliver(async () => new Uint8Array(await toXlsx(tables).arrayBuffer()), { name: `${safeName(model.title)}_tables.xlsx`, type: XLSX }),
          h("p.field-label", {}, "CSV"),
          deliver(csv, { name: `${safeName(model.title)}_tables.${tables.length === 1 ? "csv" : "zip"}`, type: tables.length === 1 ? "text/csv" : "application/zip" }));
      } catch (e) {
        console.error(e);
        status.textContent = `Couldn't read the tables: ${e.message}`;
      }
    },
  });
}

export function picturesSheet(model, uids) {
  openSheet({
    title: "Extract images",
    async build(body) {
      const status = h("p.hint", {}, "Collecting pictures…");
      body.append(scopeNote(uids), status);
      try {
        const images = await extractImages(model, uids);
        if (!images.length) { status.textContent = "There are no pictures in these pages."; return; }
        status.textContent = `${images.length} picture${images.length > 1 ? "s" : ""}. Tap one to save it.`;
        const nameOf = (img, i) => `${safeName(model.title)}_p${img.page}_${i + 1}.${img.ext}`;
        const gallery = h("div.gallery", {}, images.map((img, i) => {
          const url = URL.createObjectURL(new Blob([img.bytes], { type: img.type }));
          return h("button.gallery-item", { "aria-label": `Save picture ${i + 1}`, onclick: () => download(img.bytes, nameOf(img, i), img.type) },
            h("img", { src: url, alt: "", onload: () => URL.revokeObjectURL(url) }),
            h("span", {}, `${img.width}×${img.height}`));
        }));
        body.append(gallery);
        if (images.length > 1) {
          body.append(deliver(() => zipBytes(images.map((img, i) => ({ name: nameOf(img, i), bytes: img.bytes }))), { name: `${safeName(model.title)}_pictures.zip`, type: "application/zip", downloadLabel: "Download all" }));
        }
      } catch (e) {
        console.error(e);
        status.textContent = `Couldn't extract pictures: ${e.message}`;
      }
    },
  });
}

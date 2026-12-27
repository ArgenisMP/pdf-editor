// Saving, sharing and splitting.
import { h } from "../ui/dom.js";
import { openSheet } from "../ui/sheet.js";
import { toast } from "../ui/toast.js";
import { withButton } from "../ui/busy.js";
import { download, share, canShare, safeName, formatSize } from "../ui/files.js";
import { PDFLib, loadPdfLib } from "../core/pdf.js";
import { buildZip } from "../core/zip.js";

const zipBytes = async (files) => new Uint8Array(await buildZip(files).arrayBuffer());

/** Buttons offering to share (on phones) or download a generated file. */
export function deliver(make, { name, type, shareLabel = "Share", downloadLabel = "Download", progressLabel = "Couldn't create the file" }) {
  const run = (button, how) => withButton(button, async (progress) => {
    const bytes = await make(progress);
    if (!bytes) return;
    const filename = typeof name === "function" ? name() : name;
    const mime = typeof type === "function" ? type() : type;
    if (how === "share") {
      // Preparing may outlast the tap that allows sharing; then ask for one more.
      try {
        const result = await share(bytes, filename, mime);
        if (result === "downloaded") toast("Saved to your downloads.", { type: "success" });
      } catch {
        toast("Ready to share.", { action: "Share", onAction: () => share(bytes, filename, mime) });
      }
    } else {
      if ((await download(bytes, filename, mime)) === false) return;
      toast(`Saved ${filename} (${formatSize(bytes.length ?? bytes.size)}).`, { type: "success" });
    }
  }, progressLabel);
  const shareable = canShare();
  return h("div.row", {},
    shareable ? h("button.btn.accent.grow", { onclick: (e) => run(e.currentTarget, "share") }, shareLabel) : null,
    h(`button.btn.grow${shareable ? "" : ".accent"}`, { onclick: (e) => run(e.currentTarget, "download") }, downloadLabel));
}

export async function flattened(bytes) {
  const doc = await loadPdfLib(bytes);
  doc.getForm().flatten();
  return doc.save();
}

export function saveSheet(model, uids) {
  openSheet({
    title: uids ? `Save ${uids.length} page${uids.length > 1 ? "s" : ""}` : "Save PDF",
    build(body) {
      const name = h("input.input", { value: uids ? `${model.title} - pages` : model.title, "aria-label": "File name", autocomplete: "off" });
      const flatten = h("input", { type: "checkbox" });
      const flattenRow = h("label.check", { hidden: true }, flatten, "Lock filled-in form fields");
      model.previewPage(model.entries(uids)[0]).then(async () => {
        for (const e of model.entries(uids)) {
          if ((await (await model.previewPage(e)).getAnnotations()).some((a) => a.subtype === "Widget")) { flattenRow.hidden = false; break; }
        }
      });
      const make = async () => {
        const bytes = await model.exportBytes(uids);
        return flatten.checked ? flattened(bytes) : bytes;
      };
      body.append(
        h("label.field-label", {}, "File name", name),
        flattenRow,
        deliver(make, { name: () => `${safeName(name.value)}.pdf`, type: "application/pdf" }));
    },
  });
}

/** "1-3, 5, 8-" -> [[0,1,2],[4],[7,...]] */
export function parseRanges(text, count) {
  const groups = [];
  for (const part of text.split(/[,;]/).map((p) => p.trim()).filter(Boolean)) {
    const m = part.match(/^(\d+)?\s*(-|–)?\s*(\d+)?$/);
    if (!m || (!m[1] && !m[3])) throw new Error(`"${part}" isn't a page or a range`);
    const from = m[1] ? +m[1] : 1;
    const to = m[3] ? +m[3] : m[2] ? count : from;
    if (from < 1 || to > count || from > to) throw new Error(`"${part}" is outside pages 1–${count}`);
    groups.push(Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i));
  }
  if (!groups.length) throw new Error("Type which pages you want");
  return groups;
}

export function splitSheet(model, selected) {
  openSheet({
    title: "Split",
    build(body) {
      const count = model.pages.length;
      let mode = selected.length ? "selected" : "ranges";
      const ranges = h("input.input", { placeholder: `e.g. 1-3, 4-${count}`, "aria-label": "Page ranges", inputMode: "text", autocomplete: "off" });
      const every = h("input.input", { type: "number", min: 1, max: count, value: 1, "aria-label": "Pages per file", inputMode: "numeric" });
      const holder = h("div");
      const panels = {
        ranges: h("div", {}, h("p.hint", {}, `Each range becomes its own file. This document has ${count} pages.`), ranges),
        every: h("div", {}, h("p.hint", {}, "Cut into files with this many pages each."), every),
        selected: h("div", {}, h("p.hint", {}, selected.length ? `The ${selected.length} selected pages become one new PDF.` : "Select pages first: press and hold a page.")),
      };
      const tabs = h("div.segmented", {}, [["ranges", "Ranges"], ["every", "Every N"], ["selected", "Selected"]].map(([key, label]) =>
        h("button", { "data-tab": key, onclick: () => show(key) }, label)));
      const show = (key) => {
        mode = key;
        tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.tab === key));
        holder.replaceChildren(panels[key]);
      };
      let single = false;
      const make = async (progress) => {
        const ids = model.pages.map((p) => p.uid);
        let groups;
        if (mode === "selected") {
          if (!selected.length) throw new Error("no pages are selected");
          groups = [selected];
        } else if (mode === "every") {
          const n = Math.max(1, Math.floor(+every.value || 1));
          groups = [];
          for (let i = 0; i < ids.length; i += n) groups.push(ids.slice(i, i + n));
        } else groups = parseRanges(ranges.value, count).map((g) => g.map((i) => ids[i]));
        single = groups.length === 1;
        const files = [];
        for (let i = 0; i < groups.length; i++) {
          progress(i / groups.length);
          const first = model.index(groups[i][0]) + 1, last = model.index(groups[i][groups[i].length - 1]) + 1;
          files.push({ name: `${safeName(model.title)}_${first === last ? first : `${first}-${last}`}.pdf`, bytes: await model.exportBytes(groups[i]) });
        }
        if (single) return files[0].bytes;
        return zipBytes(files);
      };
      body.append(tabs, holder, deliver(make, {
        name: () => `${safeName(model.title)}${single ? "_pages.pdf" : "_split.zip"}`,
        type: () => (single ? "application/pdf" : "application/zip"),
        progressLabel: "Couldn't split",
      }));
      show(mode);
    },
  });
}

export { zipBytes };

// Changes that apply across pages: find & replace, watermarks, numbers, size.
import { h } from "../ui/dom.js";
import { openSheet } from "../ui/sheet.js";
import { toast } from "../ui/toast.js";
import { withButton, withOverlay } from "../ui/busy.js";
import { formatSize } from "../ui/files.js";
import { findAndReplace, suggestWatermarks, surveyText } from "../core/replace.js";
import { findRepeated, stripXObject, stripWatermarkAnnotations } from "../core/watermark.js";
import { addWatermark, addPageNumbers } from "../core/stamp.js";
import { compress, LEVELS } from "../core/compress.js";
import { renderPage, openPdfJs } from "../core/pdf.js";

const allOr = (model, uids) => uids || model.pages.map((p) => p.uid);
const scopeNote = (uids) => h("p.hint", {}, uids ? `Applies to the ${uids.length} selected page${uids.length > 1 ? "s" : ""}.` : "Applies to all pages.");
const field = (label, control) => h("label.field-label", {}, label, control);
const textInput = (props) => h("input.input", { type: "text", autocomplete: "off", ...props });
const undoable = (model, message) => toast(message, { type: "success", action: "Undo", onAction: () => model.undo() });
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function findSheet(model, uids) {
  openSheet({
    title: "Find & replace",
    build(body, sheet) {
      const find = textInput({ placeholder: "Text to find" });
      const replace = textInput({ placeholder: "Leave empty to delete it" });
      const matchCase = h("input", { type: "checkbox" });
      const wholeWord = h("input", { type: "checkbox" });
      const submit = (button) => withButton(button, async (progress) => {
        if (!find.value.trim()) return toast("Type something to find.", { type: "error" });
        const { replaced, covered } = await findAndReplace(model, allOr(model, uids), find.value, replace.value, { caseSensitive: matchCase.checked, wholeWord: wholeWord.checked, progress });
        if (!replaced) return toast(`“${find.value}” wasn't found.`, { type: "error" });
        sheet.close();
        undoable(model, `Replaced ${replaced} match${replaced > 1 ? "es" : ""}.`);
        if (covered) toast(covered === replaced
          ? "Those words are part of a picture or an unusual page, so they're covered, not erased. Use Redact to destroy them."
          : `${covered} of them are only covered, not erased. Use Redact to destroy them.`, { duration: 9000 });
      }, "Couldn't replace");
      body.append(scopeNote(uids), field("Find", find), field("Replace with", replace),
        h("label.check", {}, matchCase, "Match capital letters"),
        h("label.check", {}, wholeWord, "Whole words only"),
        h("button.btn.accent.block", { onclick: (e) => submit(e.currentTarget) }, "Replace all"),
        h("p.hint", {}, "Typed text is deleted from the file. Words inside a scan can only be covered."));
    },
  });
}

export function removeWatermarkSheet(model) {
  openSheet({
    title: "Remove watermark",
    async build(body, sheet) {
      const text = textInput({ placeholder: "e.g. CONFIDENTIAL", enterKeyHint: "search" });
      const answer = h("div");
      const suggestions = h("div", {}, h("p.hint", {}, "Looking for stamped words…"));

      const remove = (button, words, only) => withButton(button, async (progress) => {
        const { replaced, covered } = await findAndReplace(model, allOr(model), words, "", { wholeWord: true, only, progress });
        if (!replaced) return toast("That text wasn't found.", { type: "error" });
        sheet.close();
        undoable(model, covered ? `Covered ${plural(covered, "watermark")} that couldn't be erased.` : `Removed ${plural(replaced, "watermark")}.`);
      }, "Couldn't remove it");

      const look = (button) => withButton(button, async () => {
        const words = text.value.trim();
        if (!words) return toast("Type the watermark's words.", { type: "error" });
        const { stamped, ordinary } = await surveyText(model, words);
        if (!stamped && !ordinary.length) {
          return answer.replaceChildren(h("p.hint", {}, "Those words aren't in the text. If the watermark is a picture, pick it below."));
        }
        const parts = [];
        if (stamped) parts.push(h("button.btn.accent.block", { onclick: (e) => remove(e.currentTarget, words, "stamped") }, `Remove ${plural(stamped, "watermark")}`));
        if (ordinary.length) {
          parts.push(
            h("p.hint.spaced", {}, stamped
              ? `“${words}” also appears ${ordinary.length === 1 ? "once" : `${ordinary.length} times`} in ordinary text, which will be left alone:`
              : `“${words}” only appears in ordinary-looking text. Check before removing it:`),
            h("ul.matches", {}, ordinary.slice(0, 4).map((m) => h("li", {}, `Page ${m.page}: ${m.line.slice(0, 80)}`))),
            h("button.btn.block", { onclick: (e) => remove(e.currentTarget, words, "all") }, `Remove all ${stamped + ordinary.length}, including ordinary text`));
        }
        answer.replaceChildren(...parts);
      }, "Couldn't search");

      const findButton = h("button.btn.block", { onclick: (e) => look(e.currentTarget) }, "Find these words");
      text.addEventListener("keydown", (e) => { if (e.key === "Enter") look(findButton); });
      const found = h("div.candidates", {}, h("p.hint", {}, "Looking for repeated stamps and logos…"));
      body.append(suggestions, field("Or type the watermark's words", text), findButton, answer,
        h("h3", {}, "Repeated pictures"), found);
      try {
        const words = await suggestWatermarks(model);
        suggestions.replaceChildren(...words.map(({ text: phrase, pages }) => h("button.option", { onclick: (e) => remove(e.currentTarget, phrase, "stamped") },
          h("strong", {}, `Remove “${phrase.slice(0, 40)}”`), h("span", {}, `Stamped on ${plural(pages, "page")}`))));
      } catch (e) {
        console.warn("Couldn't look for stamped words:", e);
        suggestions.replaceChildren();
      }
      try {
        const annotationDoc = await model.materialize();
        const annotations = stripWatermarkAnnotations(annotationDoc);
        const candidates = model.pages.length > 1 ? (await findRepeated(model)).slice(0, 6) : [];
        found.replaceChildren();
        if (annotations) {
          found.append(h("button.option", { onclick: async () => { sheet.close(); await model.replaceAll(annotationDoc); undoable(model, `Removed ${plural(annotations, "watermark note")}.`); } },
            h("strong", {}, `${plural(annotations, "watermark annotation")}`), h("span", {}, "Tap to remove")));
        }
        if (!candidates.length && !annotations) found.append(h("p.hint", {}, model.pages.length > 1 ? "Nothing repeats across the pages." : "This only works for documents with two or more pages."));
        for (const c of candidates) {
          // Preview one page with the candidate removed, so the choice is obvious.
          const doc = await model.materialize([model.pages[c.first].uid]);
          await stripXObject(doc, c.hash);
          const pdfjs = await openPdfJs(await doc.save());
          const page = await pdfjs.getPage(1);
          const viewport = page.getViewport({ scale: 1 });
          const after = await renderPage(page, { scale: 220 / viewport.width });
          pdfjs.loadingTask.destroy();
          const before = await renderPage(await model.previewPage(model.pages[c.first]), { scale: 220 / viewport.width, rotation: await model.rotationOf(model.pages[c.first]) });
          const remove = () => {
            sheet.close();
            withOverlay("Removing…", async () => {
              const full = await model.materialize();
              const changed = await stripXObject(full, c.hash);
              await model.replaceAll(full);
              undoable(model, `Removed it from ${plural(changed, "page")}.`);
            }, "Couldn't remove it");
          };
          found.append(h("button.candidate", { onclick: remove },
            h("figure", {}, before, h("figcaption", {}, "Now")),
            h("figure", {}, after, h("figcaption", {}, "Without it")),
            h("span", {}, `On ${plural(c.count, "page")} · tap to remove`)));
        }
      } catch (e) {
        console.error(e);
        found.replaceChildren(h("p.hint", {}, `Couldn't look for pictures: ${e.message}`));
      }
    },
  });
}

export function watermarkSheet(model, uids) {
  openSheet({
    title: "Add watermark",
    build(body, sheet) {
      const text = textInput({ value: "DRAFT" });
      const opacity = h("input", { type: "range", min: 0.08, max: 0.8, step: 0.02, value: 0.22 });
      const color = h("select.input", {}, [["#8a8273", "Grey"], ["#b3261e", "Red"], ["#1d2a8c", "Blue"], ["#141414", "Black"]].map(([v, l]) => h("option", { value: v }, l)));
      const diagonal = h("input", { type: "checkbox", checked: true });
      const apply = (button) => withButton(button, async () => {
        if (!text.value.trim()) return toast("Type the watermark text.", { type: "error" });
        await addWatermark(model, allOr(model, uids), { text: text.value.trim(), opacity: +opacity.value, color: color.value, diagonal: diagonal.checked });
        sheet.close();
        undoable(model, "Watermark added.");
      }, "Couldn't add the watermark");
      body.append(scopeNote(uids), field("Text", text), field("Strength", opacity), field("Colour", color),
        h("label.check", {}, diagonal, "Diagonal"),
        h("button.btn.accent.block", { onclick: (e) => apply(e.currentTarget) }, "Add watermark"));
    },
  });
}

export function numbersSheet(model, uids) {
  openSheet({
    title: "Page numbers",
    build(body, sheet) {
      const select = (options) => h("select.input", {}, options.map(([v, l]) => h("option", { value: v }, l)));
      const position = select([["bottom-center", "Bottom, centred"], ["bottom-right", "Bottom right"], ["bottom-left", "Bottom left"], ["top-right", "Top right"], ["top-center", "Top, centred"]]);
      const format = select([["plain", "1, 2, 3"], ["of", "1 of 10"], ["page", "Page 1"]]);
      const start = h("input.input", { type: "number", value: 1, min: 0, inputMode: "numeric" });
      const apply = (button) => withButton(button, async () => {
        await addPageNumbers(model, allOr(model, uids), { position: position.value, format: format.value, start: Math.floor(+start.value) || 0 });
        sheet.close();
        undoable(model, "Page numbers added.");
      }, "Couldn't number the pages");
      body.append(scopeNote(uids), field("Position", position), field("Style", format), field("Start at", start),
        h("button.btn.accent.block", { onclick: (e) => apply(e.currentTarget) }, "Add numbers"));
    },
  });
}

export function compressSheet(model) {
  openSheet({
    title: "Make smaller",
    build(body, sheet) {
      const size = h("p.hint", {}, "Measuring…");
      model.exportBytes().then((b) => { size.textContent = `Now: ${formatSize(b.length)}. Photos are re-saved at lower quality; text stays sharp.`; });
      const run = (button, level) => withButton(button, async (progress) => {
        const { before, after, applied } = await compress(model, level, progress);
        if (!applied) return toast("This file is already about as small as it gets without losing its text.", { duration: 6000 });
        sheet.close();
        undoable(model, `Now ${formatSize(after)}, was ${formatSize(before)}.`);
      }, "Couldn't compress");
      body.append(size, ...Object.entries(LEVELS).map(([level, { label }]) =>
        h("button.option", { onclick: (e) => run(e.currentTarget, level) }, h("strong", {}, label.split(" — ")[0]), h("span", {}, label.split(" — ")[1]))));
    },
  });
}

// Writes what was placed in the page editor into the PDF.
import { PDFLib, openPdfJs, renderPage, canvasToBytes } from "../core/pdf.js";
import { viewSpace, beginView, endView, fontCache, hexColor, textImage } from "../core/draw.js";
import { dataUrlBytes } from "../ui/files.js";

const { PDFDocument, PDFName, PDFHexString, rgb, BlendMode, LineCapStyle, PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList } = PDFLib;

export const inkPath = (points) => {
  if (points.length < 3) return `M ${points[0]} L ${points[points.length - 1]}`;
  let d = `M ${points[0]}`;
  for (let i = 1; i < points.length - 1; i++) {
    d += ` Q ${points[i]} ${[(points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2]}`;
  }
  return `${d} L ${points[points.length - 1]}`;
};

async function drawObject(doc, page, fonts, images, H, o) {
  if (o.type === "image") {
    if (!images.has(o.src)) {
      const bytes = dataUrlBytes(o.src);
      images.set(o.src, o.src.startsWith("data:image/png") ? await doc.embedPng(bytes) : await doc.embedJpg(bytes));
    }
    page.drawImage(images.get(o.src), { x: o.x, y: H - o.y - o.h, width: o.w, height: o.h });
  } else if (o.type === "text") {
    const font = await fonts(o, o.text);
    if (!font) {
      const picture = textImage(o.text, o);
      return drawObject(doc, page, fonts, images, H, { type: "image", src: picture.dataUrl, x: o.x, y: o.y, w: picture.width, h: picture.height });
    }
    o.text.split("\n").forEach((line, i) => {
      // 0.946 em is where the browser puts the baseline of a 1.2 line-height line.
      page.drawText(line, { x: o.x, y: H - o.y - o.size * (0.946 + 1.2 * i), size: o.size, font, color: hexColor(o.color) });
    });
  } else if (o.type === "ink") {
    const points = o.points.map(([x, y]) => [round(o.x + x * o.w / o.baseW), round(o.y + y * o.h / o.baseH)]);
    page.drawSvgPath(inkPath(points), { x: 0, y: H, borderColor: hexColor(o.color), borderWidth: o.width, borderLineCap: LineCapStyle.Round });
  } else if (o.type === "highlight") {
    for (const [rx, ry, rw, rh] of o.rects) {
      const sx = o.w / o.baseW, sy = o.h / o.baseH;
      page.drawRectangle({ x: o.x + rx * sx, y: H - o.y - (ry + rh) * sy, width: rw * sx, height: rh * sy, color: hexColor(o.color), opacity: 0.45, blendMode: BlendMode.Multiply });
    }
  } else if (o.type === "whiteout") {
    page.drawRectangle({ x: o.x, y: H - o.y - o.h, width: o.w, height: o.h, color: rgb(1, 1, 1) });
  }
}

const round = (v) => Math.round(v * 100) / 100;

async function drawOnPage(doc, pageNumber, space, fonts, images, objects) {
  if (!objects.length) return;
  const page = doc.getPage(pageNumber);
  beginView(page, space);
  for (const o of objects) await drawObject(doc, page, fonts, images, space.height, o);
  endView(page);
}

/** @returns names of the fields that couldn't be filled (the rest are filled regardless) */
async function fillForm(doc, values, fonts) {
  const form = doc.getForm();
  const fields = form.getFields();
  const problems = [];
  for (const v of values) {
    const field = fields.find((f) => f.getName() === v.name);
    if (!field) continue;
    try {
      await fillField(form, field, v, fonts);
    } catch (e) {
      console.warn(`Couldn't fill ${v.name}:`, e);
      problems.push(v.name);
    }
  }
  return problems;
}

/**
 * "Automatic" type size means "as big as fits" to the PDF library, which fills a
 * tall box with giant letters. Readers use an ordinary size there, so do we.
 */
function sensibleSize(field) {
  const set = field.acroField.getDefaultAppearance()?.match(/([\d.]+)\s+Tf/);
  if (set && +set[1] > 0) return;
  try { field.setFontSize(11); } catch { /* no appearance string to adjust */ }
}

async function fillField(form, field, v, fonts) {
  if (field instanceof PDFTextField) {
    const max = field.getMaxLength();
    const text = max ? v.value.slice(0, max) : v.value;
    const font = await fonts({}, text);
    if (!font) throw new Error("No font has these characters");
    field.setText(text);
    if (field.isMultiline()) sensibleSize(field);
    // Draw it now with a font that has every character, and keep that drawing.
    field.updateAppearances(font);
    form.markFieldAsClean(field.ref);
  } else if (field instanceof PDFCheckBox) {
    if (v.value) field.check(); else field.uncheck();
  } else if (field instanceof PDFRadioGroup) {
    const widgets = field.acroField.getWidgets();
    const i = widgets.findIndex((w) => { const r = w.getRectangle(); return Math.abs(r.x - v.rect[0]) < 1.5 && Math.abs(r.y - v.rect[1]) < 1.5; });
    const options = field.getOptions();
    if (i !== -1 && options[i] !== undefined) field.select(options[i]);
  } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
    if (!v.value) return field.clear();
    // Choices can have a shown name ("Germany") and a stored code ("DE").
    const label = v.label || v.value;
    field.select(label);
    if (field instanceof PDFOptionList) sensibleSize(field);
    const font = await fonts({}, label);
    if (!font) throw new Error("No font has these characters");
    field.updateAppearances(font);
    if (label !== v.value) field.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText(v.value));
    form.markFieldAsClean(field.ref);
  }
}

/** Renders the page to a picture with the black boxes burnt in, so the content beneath is gone. */
async function flattenRedacted(doc, boxes) {
  const pdfjs = await openPdfJs(await doc.save());
  const source = await pdfjs.getPage(1);
  const natural = source.getViewport({ scale: 1 });
  const canvas = await renderPage(source, { scale: 200 / 72 });
  const k = canvas.width / natural.width;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#000";
  for (const b of boxes) ctx.fillRect(Math.floor(b.x * k), Math.floor(b.y * k), Math.ceil(b.w * k), Math.ceil(b.h * k));
  const out = await PDFDocument.create();
  const image = await out.embedJpg(await canvasToBytes(canvas, "image/jpeg", 0.92));
  out.addPage([natural.width, natural.height]).drawImage(image, { x: 0, y: 0, width: natural.width, height: natural.height });
  pdfjs.loadingTask.destroy();
  return out;
}

const spaceOf = async (model, entry) => viewSpace(await model.previewPage(entry), await model.rotationOf(entry));

/**
 * Applies the editor's pending objects and form values for page `uid`.
 * @returns names of any form fields that couldn't be filled
 */
export async function bake(model, uid, objects, formValues) {
  const everywhere = objects.filter((o) => o.allPages);
  if (everywhere.length) {
    const base = await spaceOf(model, model.page(uid));
    const spaces = await Promise.all(model.pages.map((p) => spaceOf(model, p)));
    const doc = await model.materialize();
    const fonts = fontCache(doc), images = new Map();
    for (let i = 0; i < spaces.length; i++) {
      // Same relative position on pages of a different size.
      const sx = spaces[i].width / base.width, sy = spaces[i].height / base.height;
      await drawOnPage(doc, i, spaces[i], fonts, images, everywhere.map((o) => ({ ...o, x: o.x * sx, y: o.y * sy })));
    }
    await model.replaceAll(doc);
  }

  const here = objects.filter((o) => !o.allPages);
  if (!here.length && !formValues.length) return [];
  const space = await spaceOf(model, model.page(uid));
  let doc = await model.materialize([uid]);
  const fonts = fontCache(doc);
  const problems = formValues.length ? await fillForm(doc, formValues, fonts) : [];
  await drawOnPage(doc, 0, space, fonts, new Map(), here.filter((o) => o.type !== "redact"));
  const boxes = here.filter((o) => o.type === "redact");
  if (boxes.length) doc = await flattenRedacted(doc, boxes);
  await model.replacePages([uid], doc);
  return problems;
}

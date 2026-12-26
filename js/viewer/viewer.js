// Full-screen page editor. Everything placed on the page is a movable object
// until you leave the page (or press Done), when it is written into the PDF.
import { viewRotation } from "../core/pdf.js";
import { viewSpace, cssFont } from "../core/draw.js";
import { h, nextFrame, reducedMotion } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { toast } from "../ui/toast.js";
import { pushLayer } from "../ui/layers.js";
import { openSheet } from "../ui/sheet.js";
import { withOverlay } from "../ui/busy.js";
import { pickFiles, imageToCanvas } from "../ui/files.js";
import { chooseSignature } from "./signature.js";
import { bake, inkPath } from "./bake.js";
import { readLines, rewriteLine } from "./textedit.js";
import { Sheets, isFillable } from "./sheets.js";

const TOOLS = [
  ["sign", "Sign"], ["text", "Text"], ["edit", "Edit text", "edittext"], ["draw", "Draw"], ["highlight", "Highlight"],
  ["image", "Image"], ["redact", "Redact"], ["form", "Fill form", "form"],
];
const COLORS = {
  text: ["#141414", "#1d2a8c", "#b3261e", "#1f6b45", "#ffffff"],
  draw: ["#141414", "#1d2a8c", "#b3261e", "#1f6b45", "#e8a400"],
  highlight: ["#ffe14d", "#8ee887", "#ff9ecb", "#8fd3ff"],
};
const HINTS = {
  text: "Tap the page to type",
  draw: "Draw with one finger · two to move",
  highlight: "Drag across what matters",
  redact: "Drag over what must be removed",
  edittext: "Tap a line to change it",
  form: "Tap a field to fill it in",
};
const svg = (tag, attrs) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};
let nextId = 1;

export class Viewer {
  constructor(model, hooks = {}) {
    this.model = model;
    this.hooks = hooks; // { share() }
    this.isOpen = false;
    this.style = { text: { size: 16, color: COLORS.text[0] }, draw: { color: COLORS.draw[0], width: 2.5 }, highlight: { color: COLORS.highlight[0] }, redact: { type: "redact" } };
    this.build();
  }

  build() {
    const btn = (name, label, onclick) => h("button.icon-btn", { "aria-label": label, title: label, html: icon(name), onclick });
    this.title = h("span.pager-label");
    this.prev = btn("back", "Previous page", () => this.step(-1));
    this.nextButton = btn("next", "Next page", () => this.step(1));
    this.undoButton = btn("undo", "Undo", () => this.undo());
    const bar = h("header.viewer-bar", {},
      btn("close", "Back to all pages", () => this.close()),
      h("div.pager", {}, this.prev, this.title, this.nextButton),
      this.undoButton,
      h("button.btn.accent.sm", { onclick: () => this.close() }, "Done"));
    this.hint = h("div.viewer-hint");
    this.canvasHolder = h("div.page-canvas");
    this.layer = h("div.layer");
    this.paper = h("div.paper-wrap", {}, this.canvasHolder, this.layer);
    this.stage = h("div.stage", {}, this.paper);
    this.options = h("div.tool-options");
    this.toolbar = h("nav.viewer-tools", { "aria-label": "Page tools" }, TOOLS.map(([ic, label, key = ic]) =>
      h("button.tool", { "data-tool": key, onclick: () => this.pickTool(key) }, h("span", { html: icon(ic) }), h("span", {}, label))));
    this.root = h("div.viewer", { hidden: true, role: "dialog", "aria-label": "Page editor" }, bar, h("div.stage-wrap", {}, this.stage, this.hint), this.options, this.toolbar);
    document.body.append(this.root);
    this.sheets = new Sheets(this);
    this.bindStage();
    addEventListener("resize", () => this.resized());
    addEventListener("keydown", (e) => this.key(e));
  }

  /**
   * The phone keyboard and address bar change only the height; refitting then
   * would shrink the page under the person's fingers. Refit on a real change of width.
   */
  resized() {
    if (!this.isOpen || !this.entry) return;
    const width = this.stage.clientWidth;
    if (width !== this.stageWidth) this.fit(false);
    else this.editing?.scrollIntoView({ block: "center", inline: "nearest" });
  }

  /** Reports what's placed but not yet written, so it can survive a reload. */
  emitDraft() {
    this.hooks.draft?.(this.dirty
      ? { pageUid: this.uid, objects: this.objects.filter((o) => o.type !== "text" || o.text.trim()), form: [...this.form.values()] }
      : null);
  }

  loadDraft({ objects, form }) {
    this.objects = objects.map((o) => ({ ...o, id: nextId++ }));
    this.form = new Map(form.map((v) => [v.name, v]));
    this.refresh();
  }

  // ---------------- opening, paging, closing ----------------

  async open(uid, { tool, from } = {}) {
    if (this.isOpen) return;
    this.isOpen = true;
    this.root.hidden = false;
    this.root.classList.add("visible");
    document.body.classList.add("viewing");
    this.closeLayer = pushLayer(() => this.leave());
    this.tool = "select";
    this.shown = null;
    await this.show(uid);
    if (from && !reducedMotion()) {
      // Grow out of the thumbnail that was tapped, while the sharp page is drawn.
      const to = this.paper.getBoundingClientRect();
      this.paper.animate([
        { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`, transformOrigin: "0 0" },
        { transform: "none", transformOrigin: "0 0" },
      ], { duration: 260, easing: "cubic-bezier(.2,.8,.15,1)" });
    }
    await this.ready;
    if (!this.isOpen) return;
    if (tool) this.pickTool(tool);
    else this.setTool("select");
  }

  /**
   * Puts a page on screen at once, using whatever picture is to hand.
   * `this.ready` resolves when it has been drawn sharply and can be worked on.
   */
  async show(uid) {
    const entry = this.model.page(uid);
    const same = this.shown === uid;
    this.uid = uid;
    this.entry = entry;
    this.objects = [];
    this.selected = null;
    this.form = new Map();
    this.lines = null;
    this.widgets = [];
    this.page = null;
    this.renderAbort?.abort();
    const preview = await this.model.previewPage(entry);
    if (this.uid !== uid) return;
    this.rotation = viewRotation(preview, entry.rotation);
    this.space = viewSpace(preview, this.rotation);
    const i = this.model.index(uid);
    this.title.textContent = `${i + 1} / ${this.model.pages.length}`;
    this.prev.disabled = i === 0;
    this.nextButton.disabled = i === this.model.pages.length - 1;
    this.layer.replaceChildren();
    this.layer.style.width = `${this.space.width}px`;
    this.layer.style.height = `${this.space.height}px`;
    this.fit(false);
    this.sheets.clear();
    // Redrawing the page already on screen keeps the old picture until the new one is ready.
    if (!same) {
      const stand = this.sheets.stand(entry, false) || this.sheets.stand(entry, true);
      this.canvasHolder.replaceChildren(...(stand ? [stand] : []));
    }
    this.shown = uid;
    this.ready = this.finishShowing(entry).catch((e) => {
      console.error(e);
      toast("This page can't be shown on this device.", { type: "error" });
    });
  }

  async finishShowing(entry) {
    const page = await this.model.pdfPage(entry);
    const widgets = (await page.getAnnotations()).filter(isFillable);
    if (this.entry !== entry) return;
    this.page = page;
    this.widgets = widgets;
    const fill = this.toolbar.querySelector('[data-tool="form"]');
    fill.hidden = !widgets.length;
    fill.style.order = -1; // when a page has fields, filling them comes first
    if (this.idle) this.tool = widgets.length ? "form" : "select";
    // No emitDraft here: showing a page must not erase a draft about to be restored.
    this.refresh(false);
    await this.render();
    if (this.entry === entry) this.sheets.prepare().catch((e) => console.warn(e));
  }

  /** The zoom at which a page of this size fits the screen. */
  fitFor({ width, height }) {
    const { clientWidth, clientHeight } = this.stage;
    const pad = clientWidth < 600 ? 16 : 56;
    return Math.max(0.1, Math.min((clientWidth - pad) / width, (clientHeight - pad) / height, 2));
  }

  fit(rerender = true) {
    this.stageWidth = this.stage.clientWidth;
    this.fitZoom = this.fitFor(this.space);
    this.setZoom(this.fitZoom, null, rerender);
  }

  /** `anchor` (client coords) stays still while everything scales around it. */
  setZoom(zoom, anchor, rerender = true) {
    const z = Math.max(this.fitZoom * 0.8, Math.min(8, zoom));
    let point, keep;
    if (anchor) { point = this.pointAt(anchor.x, anchor.y); keep = anchor; }
    this.zoom = z;
    this.paper.style.width = `${this.space.width * z}px`;
    this.paper.style.height = `${this.space.height * z}px`;
    this.layer.style.transform = `scale(${z})`;
    this.layer.style.setProperty("--unzoom", 1 / z);
    if (keep) {
      const r = this.paper.getBoundingClientRect();
      this.stage.scrollLeft += r.left + point[0] * z - keep.x;
      this.stage.scrollTop += r.top + point[1] * z - keep.y;
    }
    if (rerender) {
      clearTimeout(this.sharpen);
      this.sharpen = setTimeout(() => this.render(), 180);
    }
  }

  async render() {
    if (!this.page) return;
    this.renderAbort?.abort();
    const abort = (this.renderAbort = new AbortController());
    const { entry, page } = this;
    const forms = this.tool === "form";
    const scale = this.zoom * this.sheets.density;
    try {
      let canvas = this.sheets.get(entry, forms, scale);
      if (!canvas) {
        canvas = await this.sheets.draw(page, this.rotation, scale, forms, abort.signal);
        // Zoomed-in pictures are big; only page-sized ones are worth keeping.
        if (this.zoom <= this.fitZoom * 1.05) this.sheets.put(entry, forms, scale, canvas);
      }
      if (this.entry === entry && !abort.signal.aborted) this.canvasHolder.replaceChildren(canvas);
    } catch (e) {
      if (e?.name === "RenderingCancelledException") return;
      console.error(e);
      toast("This page can't be shown on this device.", { type: "error" });
    }
  }

  /** No drawing or typing tool is active, so taps and swipes move around. */
  get idle() { return this.tool === "select" || this.tool === "form"; }

  get dirty() { return this.objects.length > 0 || this.form.size > 0; }

  /** Writes pending objects into the document. Resolves false if it couldn't; they're then kept. */
  commit() {
    this.editing?.blur();
    if (this.committing) return this.committing;
    if (!this.dirty) return Promise.resolve(true);
    const { uid } = this;
    const objects = this.objects.filter((o) => o.type !== "text" || o.text.trim());
    const values = [...this.form.values()];
    this.selected = null;
    const redacted = objects.some((o) => o.type === "redact");
    let saved = false;
    this.committing = withOverlay(redacted ? "Removing what you blacked out…" : "Saving your changes…", async () => {
      const problems = await bake(this.model, uid, objects, values);
      saved = true;
      if (problems.length) toast(`Couldn't fill: ${problems.join(", ")}. Everything else was saved.`, { type: "error", duration: 8000 });
      else if (redacted) toast("Redacted. This page is now a picture, so the hidden content is gone for good.", { type: "success", duration: 6000 });
    }, "Couldn't save the changes").then(() => {
      this.committing = null;
      if (saved) {
        this.objects = [];
        this.form = new Map();
        this.emitDraft();
      }
      return saved;
    });
    return this.committing;
  }

  neighbour(direction) {
    return this.model.pages[this.model.index(this.uid) + direction]?.uid;
  }

  async step(direction) {
    const next = this.neighbour(direction);
    if (this.stepping || !next) return;
    this.stepping = true;
    const tool = this.tool;
    try {
      this.editing?.blur();
      await this.sheets.slide(direction);
      if (!(await this.commit())) return await this.sheets.settle();
      this.tool = "select";
      await this.show(next);
    } finally {
      this.stepping = false;
    }
    await this.ready;
    if (this.uid === next && tool !== "select" && tool !== "form") this.pickTool(tool);
  }

  /** The page goes back into its place in the list. */
  shrink() {
    const to = this.hooks.cardRect?.(this.uid);
    if (!to || reducedMotion() || to.bottom < 0 || to.top > innerHeight) return;
    const from = this.paper.getBoundingClientRect();
    this.paper.animate([
      { transform: "none", transformOrigin: "0 0" },
      { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width}, ${to.height / from.height})`, transformOrigin: "0 0" },
    ], { duration: 220, easing: "cubic-bezier(.3,.7,.2,1)", fill: "forwards" });
  }

  /** Saves what's pending, then closes. Resolves false, and stays open, if saving failed. */
  async close() {
    if (!(await this.commit())) return false;
    this.closeLayer?.();
    return true;
  }

  /** Runs when the layer is dismissed (by close, or the phone's Back button). */
  leave() {
    if (!this.isOpen) return;
    this.editing?.blur();
    if (this.dirty) {
      // Back was pressed with unsaved work: stay until it has been written.
      queueMicrotask(() => {
        this.closeLayer = pushLayer(() => this.leave());
        this.close();
      });
      return;
    }
    this.isOpen = false;
    this.renderAbort?.abort();
    this.shrink();
    this.sheets.reset();
    this.root.classList.remove("visible");
    document.body.classList.remove("viewing");
    setTimeout(() => {
      if (this.isOpen) return;
      this.root.hidden = true;
      this.paper.getAnimations().forEach((a) => a.cancel());
    }, 240);
  }

  async undo() {
    if (this.objects.length) {
      this.objects.pop();
      this.selected = null;
      return this.refresh();
    }
    if (!this.model.canUndo) return;
    this.form = new Map();
    this.model.undo();
    if (!this.model.page(this.uid)) return this.close();
    const tool = this.tool;
    this.tool = "select";
    await this.show(this.uid);
    await this.ready;
    if (tool !== "select") this.pickTool(tool);
    else this.setTool("select");
    toast("Undone.");
  }

  key(e) {
    if (!this.isOpen || e.target.closest("input, textarea, select, [contenteditable=true], .sheet")) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); this.undo(); }
    else if ((e.key === "Delete" || e.key === "Backspace") && this.selected) { e.preventDefault(); this.removeObject(this.selected); }
    else if (e.key === "ArrowRight" || e.key === "PageDown") this.step(1);
    else if (e.key === "ArrowLeft" || e.key === "PageUp") this.step(-1);
    else if (e.key === "Escape") { if (this.selected) this.select(null); else this.close(); }
  }

  // ---------------- tools ----------------

  async pickTool(key) {
    if (key === "sign") {
      this.setTool("select");
      return chooseSignature((sig) => this.placeImage(sig.dataUrl, sig.width, sig.height, Math.min(170, this.space.width * 0.34)));
    }
    if (key === "image") {
      this.setTool("select");
      const [file] = await pickFiles({ accept: "image/*" });
      if (!file) return;
      try {
        const canvas = await imageToCanvas(file);
        const png = /png|gif|webp/.test(file.type);
        this.placeImage(canvas.toDataURL(png ? "image/png" : "image/jpeg", 0.9), canvas.width, canvas.height, Math.min(260, this.space.width * 0.6));
      } catch (e) {
        toast(e.message, { type: "error" });
      }
      return;
    }
    if (key === this.tool) return this.setTool("select");
    if (key === "edittext") return this.startTextEdit();
    this.setTool(key);
  }

  setTool(key) {
    this.editing?.blur();
    const wasForm = this.tool === "form";
    // On a page with fields, "nothing selected" means ready to fill them in.
    if (key === "select" && this.widgets?.length) key = "form";
    this.tool = key;
    this.selected = null;
    if (wasForm !== (key === "form")) this.render();
    this.refresh();
  }

  async startTextEdit() {
    if (!(await this.commit()) || !this.isOpen) return;
    const uid = this.uid;
    await withOverlay("Reading the text…", async () => {
      await this.show(uid);
      await this.ready;
      this.lines = await readLines(this.model, uid);
    }, "Couldn't read this page's text");
    if (!this.lines?.lines.length) {
      this.setTool("select");
      return toast("There's no editable text on this page. If it's a scan, use Text and Redact instead.", { duration: 5000 });
    }
    this.setTool("edittext");
  }

  /** Background colour just beside a line, for the paint-over fallback. */
  backgroundAt([x, y, , height]) {
    const canvas = this.canvasHolder.firstChild;
    const k = canvas.width / this.space.width;
    const d = canvas.getContext("2d").getImageData(Math.max(0, (x - 3) * k), Math.max(0, (y + height / 2) * k), 1, 1).data;
    return "#" + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, "0")).join("");
  }

  editLine(line) {
    const content = this.lines;
    const uid = this.uid;
    openSheet({
      title: "Edit text",
      build: (body, sheet) => {
        const area = h("textarea.input", { rows: 2, value: line.text });
        const save = async (value) => {
          const background = this.backgroundAt(line.box);
          sheet.close();
          await withOverlay("Rewriting…", async () => {
            const result = await rewriteLine(this.model, uid, content, line.index, value.replace(/\n/g, " "), background);
            if (result === "unchanged") return;
            if (result === "scan") toast("This page is a scan, so the old words are covered, not erased. Use Redact to destroy them.", { duration: 8000 });
            if (result === "covered") toast("This text couldn't be removed from the file, so it was painted over instead. Use Redact if it's sensitive.", { duration: 7000 });
            if (this.uid !== uid) return;
            await this.show(uid);
            await this.ready;
            this.lines = await readLines(this.model, uid);
            this.tool = "edittext";
            this.refresh();
          }, "Couldn't change that line");
        };
        body.append(area, h("div.row", {},
          h("button.btn.danger-text", { onclick: () => save("") }, "Delete line"),
          h("button.btn.accent.grow", { onclick: () => save(area.value) }, "Save")));
        area.focus();
      },
    });
  }

  // ---------------- objects ----------------

  visibleCentre() {
    const s = this.stage.getBoundingClientRect(), p = this.paper.getBoundingClientRect();
    const x = (Math.max(s.left, p.left) + Math.min(s.right, p.right)) / 2;
    const y = (Math.max(s.top, p.top) + Math.min(s.bottom, p.bottom)) / 2;
    return this.pointAt(x, y);
  }

  pointAt(clientX, clientY) {
    const r = this.paper.getBoundingClientRect();
    return [(clientX - r.left) / this.zoom, (clientY - r.top) / this.zoom];
  }

  add(object) {
    object.id = nextId++;
    this.objects.push(object);
    this.refresh();
    return object;
  }

  placeImage(src, width, height, target) {
    const w = target, ht = (target * height) / width;
    const [cx, cy] = this.visibleCentre();
    const o = this.add({ type: "image", src, x: cx - w / 2, y: cy - ht / 2, w, h: ht });
    this.select(o);
    this.elementOf(o)?.animate([{ transform: "scale(1.25)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }], { duration: 220, easing: "cubic-bezier(.2,.9,.3,1.3)" });
  }

  removeObject(o) {
    this.objects = this.objects.filter((x) => x !== o);
    if (this.selected === o) this.selected = null;
    this.refresh();
  }

  select(o) {
    this.selected = o;
    for (const el of this.layer.querySelectorAll(".obj")) el.classList.toggle("sel", o && el.dataset.id === String(o.id));
    this.renderOptions();
  }

  elementOf(o) { return this.layer.querySelector(`.obj[data-id="${o.id}"]`); }

  refresh(changed = true) {
    if (changed && !this.committing) this.emitDraft();
    this.root.dataset.tool = this.tool;
    this.toolbar.querySelectorAll(".tool").forEach((b) => b.classList.toggle("on", b.dataset.tool === this.tool));
    this.hint.textContent = HINTS[this.tool] || "";
    this.hint.classList.toggle("show", !!HINTS[this.tool]);
    this.undoButton.disabled = !this.objects.length && !this.model.canUndo;
    // Fields go underneath, so a signature placed over one can still be moved.
    const nodes = this.tool === "form" ? this.widgets.map((w) => this.fieldNode(w)) : [];
    nodes.push(...this.objects.map((o) => this.objectNode(o)));
    if (this.tool === "edittext" && this.lines) {
      for (const line of this.lines.lines) {
        const [x, y, w, ht] = line.box;
        nodes.push(h("button.line-box", { "aria-label": `Edit: ${line.text}`, style: `left:${x}px;top:${y}px;width:${w}px;height:${ht}px`, onclick: () => this.editLine(line) }));
      }
    }
    this.layer.replaceChildren(...nodes);
    this.renderOptions();
  }

  fieldNode(a) {
    const point = (x, y) => this.space.viewport.convertToViewportPoint(x, y);
    const [x1, y1] = point(a.rect[0], a.rect[1]), [x2, y2] = point(a.rect[2], a.rect[3]);
    const left = Math.min(x1, x2), top = Math.min(y1, y2), width = Math.abs(x2 - x1), height = Math.abs(y2 - y1);
    const style = `left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
    const stored = this.form.get(a.fieldName);
    const set = (value, label) => {
      this.form.set(a.fieldName, { name: a.fieldName, value, label, rect: a.rect });
      this.emitDraft();
    };
    const fontSize = Math.max(6, Math.min(14, a.multiLine ? 11 : height * 0.6));
    let el;
    if (a.checkBox) {
      el = h("input.field-box", { type: "checkbox", checked: stored ? stored.value : a.fieldValue !== "Off", onchange: (e) => set(e.target.checked) });
    } else if (a.radioButton) {
      el = h("input.field-box", { type: "radio", name: `radio-${a.fieldName}`, checked: stored ? stored.rect === a.rect : a.fieldValue === a.buttonValue, onchange: () => set(a.buttonValue) });
    } else if (a.fieldType === "Ch") {
      const current = stored ? stored.value : [a.fieldValue].flat()[0];
      el = h("select.field-box", { onchange: (e) => set(e.target.value, e.target.selectedOptions[0].textContent) }, h("option", { value: "" }, ""), (a.options || []).map((o) => h("option", { value: o.exportValue, selected: o.exportValue === current }, o.displayValue)));
    } else {
      const value = stored ? stored.value : [a.fieldValue].flat()[0] || "";
      el = h(a.multiLine ? "textarea.field-box" : "input.field-box", { value, maxLength: a.maxLen || 524288, oninput: (e) => set(e.target.value) });
    }
    el.setAttribute("aria-label", a.alternativeText || a.fieldName);
    el.style.cssText = `${style};font-size:${fontSize}px`;
    return el;
  }

  objectNode(o) {
    const el = h(`div.obj.${o.type}${this.selected === o ? ".sel" : ""}`, { "data-id": String(o.id) });
    el.style.left = `${o.x}px`;
    el.style.top = `${o.y}px`;
    if (o.type === "text") {
      const content = h("div.obj-text", { spellcheck: false }, o.text);
      content.style.font = cssFont(o);
      content.style.lineHeight = "1.2";
      content.style.color = o.color;
      content.addEventListener("input", () => {
        o.text = content.innerText.replace(/\n$/, "");
        this.emitDraft();
      });
      content.addEventListener("blur", () => {
        content.contentEditable = "false";
        el.classList.remove("editing");
        if (this.editing === content) this.editing = null;
        o.text = content.innerText.replace(/\n$/, "");
        if (!o.text.trim()) this.removeObject(o);
      });
      el.append(content);
    } else {
      el.style.width = `${o.w}px`;
      el.style.height = `${o.h}px`;
      if (o.type === "image") el.append(h("img", { src: o.src, draggable: false, alt: "" }));
      if (o.type === "ink") {
        const s = svg("svg", { viewBox: `0 0 ${o.baseW} ${o.baseH}`, preserveAspectRatio: "none" });
        s.append(svg("path", { d: inkPath(o.points), fill: "none", stroke: o.color, "stroke-width": o.width, "stroke-linecap": "round", "stroke-linejoin": "round" }));
        el.append(s);
      }
      if (o.type === "highlight") {
        for (const [x, y, w, ht] of o.rects) {
          el.append(h("i", { style: `left:${(x / o.baseW) * 100}%;top:${(y / o.baseH) * 100}%;width:${(w / o.baseW) * 100}%;height:${(ht / o.baseH) * 100}%;background:${o.color}` }));
        }
      }
    }
    el.append(
      h("button.handle.remove", { "aria-label": "Delete", html: icon("close", 14), onpointerdown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); this.removeObject(o); } }),
      h("span.handle.resize", { "aria-label": "Resize" }));
    el.addEventListener("pointerdown", (e) => this.dragObject(e, o, el));
    return el;
  }

  editTextObject(el) {
    const content = el.querySelector(".obj-text");
    content.contentEditable = "true";
    el.classList.add("editing");
    this.editing = content;
    content.focus();
    getSelection().selectAllChildren(content);
    getSelection().collapseToEnd();
  }

  dragObject(e, o, el) {
    if (this.tool === "draw" || this.tool === "highlight" || this.tool === "redact") return;
    if (el.classList.contains("editing")) return e.stopPropagation();
    e.stopPropagation();
    e.preventDefault();
    this.editing?.blur();
    const wasSelected = this.selected === o;
    const resizing = e.target.classList.contains("resize");
    this.select(o);
    const start = { x: e.clientX, y: e.clientY, ox: o.x, oy: o.y, w: resizing ? el.offsetWidth : o.w, h: resizing ? el.offsetHeight : o.h, size: o.size };
    let moved = false;
    el.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = (ev.clientX - start.x) / this.zoom, dy = (ev.clientY - start.y) / this.zoom;
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4) return;
      moved = true;
      if (!resizing) {
        o.x = Math.max(-20, Math.min(this.space.width - 12, start.ox + dx));
        o.y = Math.max(-20, Math.min(this.space.height - 12, start.oy + dy));
      } else if (o.type === "text") {
        o.size = Math.max(6, Math.min(120, start.size * Math.max(0.2, (start.h + dy) / start.h)));
        el.querySelector(".obj-text").style.font = cssFont(o);
        el.querySelector(".obj-text").style.lineHeight = "1.2";
      } else {
        o.w = Math.max(14, start.w + dx);
        o.h = o.type === "image" || o.type === "ink" ? (o.w * start.h) / start.w : Math.max(10, start.h + dy);
        el.style.width = `${o.w}px`;
        el.style.height = `${o.h}px`;
      }
      el.style.left = `${o.x}px`;
      el.style.top = `${o.y}px`;
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (moved) this.emitDraft();
      // A tap on text that is already selected edits it (the click handler has the user gesture).
      if (!moved && !resizing && wasSelected && o.type === "text") el.addEventListener("click", () => this.editTextObject(el), { once: true });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  // ---------------- options bar ----------------

  renderOptions() {
    const o = this.selected;
    const kind = o ? o.type : this.tool;
    const items = [];
    const palette = COLORS[kind === "ink" ? "draw" : kind];
    if (palette) {
      const current = o ? o.color : this.style[kind === "ink" ? "draw" : kind].color;
      items.push(h("div.swatches", {}, palette.map((color) => h(`button.swatch${color === current ? ".on" : ""}`, {
        "aria-label": `Colour ${color}`, style: `--swatch:${color}`,
        onclick: () => {
          const style = this.style[kind === "ink" ? "draw" : kind];
          style.color = color;
          if (o) { o.color = color; this.refresh(); } else this.renderOptions();
        },
      }))));
    }
    const chip = (label, on, onclick, aria) => h(`button.chip${on ? ".on" : ""}`, { onclick, "aria-label": aria || label }, label);
    if (kind === "text") {
      const target = o || this.style.text;
      const resize = (d) => { target.size = Math.max(6, Math.min(120, target.size + d)); this.style.text.size = target.size; this.refresh(); };
      items.push(h("div.stepper", {}, chip("A−", false, () => resize(-2), "Smaller"), h("span", {}, String(Math.round(target.size))), chip("A+", false, () => resize(2), "Larger")));
      items.push(chip("Bold", target.bold, () => { target.bold = !target.bold; this.refresh(); }));
      items.push(chip("Serif", target.serif, () => { target.serif = !target.serif; this.refresh(); }));
    }
    if (kind === "draw" || kind === "ink") {
      const target = o || this.style.draw;
      items.push(h("div.stepper", {}, [[1.2, "Thin"], [2.5, "Medium"], [6, "Thick"]].map(([w, label]) => chip(label, target.width === w, () => { target.width = w; this.style.draw.width = w; this.refresh(); }))));
    }
    if (!o && this.tool === "redact") {
      items.push(chip("Black out (removes)", this.style.redact.type === "redact", () => { this.style.redact.type = "redact"; this.renderOptions(); }));
      items.push(chip("White out (covers)", this.style.redact.type === "whiteout", () => { this.style.redact.type = "whiteout"; this.renderOptions(); }));
    }
    if (o && this.model.pages.length > 1 && (o.type === "image" || o.type === "text")) {
      items.push(chip("All pages", o.allPages, () => { o.allPages = !o.allPages; this.renderOptions(); }, "Repeat on all pages"));
    }
    if (o) items.push(h("button.chip.danger-text", { "aria-label": "Delete", html: icon("trash", 18), onclick: () => this.removeObject(o) }));
    this.options.replaceChildren(...items);
    this.options.classList.toggle("show", items.length > 0);
  }

  // ---------------- gestures on the page ----------------

  bindStage() {
    const stage = this.stage;
    let pinch = null, swipe = null, stroke = null, lastTap = { time: 0 };

    const cancelStroke = () => { stroke?.preview.remove(); stroke = null; };
    const spread = ([a, b]) => ({ distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });

    // While fingers are down the page is only transformed, which costs nothing;
    // it is laid out and redrawn once, when they lift.
    const endPinch = () => {
      if (!pinch) return;
      const { point, zoom, scale, last } = pinch;
      pinch = null;
      this.paper.style.transform = this.paper.style.transformOrigin = "";
      this.setZoom(zoom * scale, null);
      const r = this.paper.getBoundingClientRect();
      stage.scrollLeft += r.left + point[0] * this.zoom - last.x;
      stage.scrollTop += r.top + point[1] * this.zoom - last.y;
    };

    stage.addEventListener("touchstart", (e) => {
      if (e.touches.length === 2 && this.space) {
        cancelStroke();
        if (swipe?.active) this.sheets.settle();
        swipe = null;
        const start = spread(e.touches);
        const r = this.paper.getBoundingClientRect();
        pinch = { start, last: start, zoom: this.zoom, scale: 1, point: this.pointAt(start.x, start.y) };
        this.paper.style.transformOrigin = `${start.x - r.left}px ${start.y - r.top}px`;
        e.preventDefault();
      } else if (e.touches.length === 1 && this.idle && !this.stepping && !e.target.closest(".obj, .field-box") && stage.scrollWidth <= stage.clientWidth + 2) {
        swipe = { x: e.touches[0].clientX, y: e.touches[0].clientY, time: e.timeStamp, active: false };
      }
    }, { passive: false });

    stage.addEventListener("touchmove", (e) => {
      if (pinch && e.touches.length >= 2) {
        e.preventDefault();
        const now = spread(e.touches);
        pinch.scale = Math.max(this.fitZoom * 0.8, Math.min(8, pinch.zoom * (now.distance / pinch.start.distance))) / pinch.zoom;
        pinch.last = now;
        this.paper.style.transform = `translate(${now.x - pinch.start.x}px, ${now.y - pinch.start.y}px) scale(${pinch.scale})`;
        return;
      }
      if (!swipe || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - swipe.x, dy = e.touches[0].clientY - swipe.y;
      if (!swipe.active) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; }
        if (Math.abs(dx) < 8) return;
        swipe.active = true;
      }
      if (e.cancelable) e.preventDefault();
      // Pulling past the first or last page resists.
      swipe.offset = this.neighbour(dx < 0 ? 1 : -1) ? dx : dx * 0.25;
      this.sheets.drag(swipe.offset);
    }, { passive: false });

    const release = (e) => {
      if (e.touches.length < 2) endPinch();
      if (!swipe || e.touches.length) return;
      const { active, offset = 0, time } = swipe;
      swipe = null;
      if (!active) return;
      const direction = offset < 0 ? 1 : -1;
      const flick = Math.abs(offset) > 30 && Math.abs(offset) / Math.max(1, e.timeStamp - time) > 0.4;
      if (e.type === "touchend" && this.neighbour(direction) && (flick || Math.abs(offset) > stage.clientWidth * 0.3)) this.step(direction);
      else this.sheets.settle();
    };
    stage.addEventListener("touchend", release);
    stage.addEventListener("touchcancel", release);

    stage.addEventListener("wheel", (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      this.setZoom(this.zoom * Math.exp(-e.deltaY / 200), { x: e.clientX, y: e.clientY });
    }, { passive: false });

    // Drawing, highlighting, blacking out.
    stage.addEventListener("pointerdown", (e) => {
      if (!["draw", "highlight", "redact"].includes(this.tool) || e.button !== 0 || !e.isPrimary || !e.target.closest(".paper-wrap")) return;
      e.preventDefault();
      stage.setPointerCapture(e.pointerId);
      const start = this.pointAt(e.clientX, e.clientY);
      let preview;
      if (this.tool === "draw") {
        preview = svg("svg", { class: "stroke-preview", viewBox: `0 0 ${this.space.width} ${this.space.height}`, width: this.space.width, height: this.space.height });
        preview.append(svg("path", { fill: "none", stroke: this.style.draw.color, "stroke-width": this.style.draw.width, "stroke-linecap": "round", "stroke-linejoin": "round" }));
      } else {
        preview = h(`div.drag-rect.${this.tool === "redact" ? this.style.redact.type : "highlight"}`);
        if (this.tool === "highlight") preview.style.background = this.style.highlight.color;
      }
      this.layer.append(preview);
      stroke = { id: e.pointerId, tool: this.tool, points: [start], preview };
    });
    stage.addEventListener("pointermove", (e) => {
      if (!stroke || e.pointerId !== stroke.id) return;
      const events = e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e];
      if (stroke.tool === "draw") {
        for (const ev of events) stroke.points.push(this.pointAt(ev.clientX, ev.clientY));
        stroke.preview.firstChild.setAttribute("d", inkPath(stroke.points));
      } else {
        stroke.points[1] = this.pointAt(e.clientX, e.clientY);
        const [x, y, w, ht] = box(stroke.points);
        Object.assign(stroke.preview.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${ht}px` });
      }
    });
    const endStroke = (e) => {
      if (!stroke || e.pointerId !== stroke.id) return;
      const done = stroke;
      cancelStroke();
      if (e.type === "pointercancel") return;
      this.finishStroke(done);
    };
    stage.addEventListener("pointerup", endStroke);
    stage.addEventListener("pointercancel", endStroke);

    // Taps: place text, deselect, double-tap to zoom.
    stage.addEventListener("click", (e) => {
      if (e.target.closest(".obj, .line-box, .field-box")) return;
      if (this.tool === "text" && e.target.closest(".paper-wrap")) {
        if (this.editing) return this.editing.blur();
        if (this.selected) return this.select(null);
        const [x, y] = this.pointAt(e.clientX, e.clientY);
        const o = this.add({ type: "text", text: "", x, y: y - this.style.text.size * 0.6, ...this.style.text });
        this.select(o);
        this.editTextObject(this.elementOf(o));
        return;
      }
      if (!this.idle) return;
      this.editing?.blur();
      this.select(null);
      const now = e.timeStamp;
      if (now - lastTap.time < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
        const before = this.paper.getBoundingClientRect();
        this.setZoom(this.zoom > this.fitZoom * 1.3 ? this.fitZoom : this.fitZoom * 2.5, { x: e.clientX, y: e.clientY });
        const after = this.paper.getBoundingClientRect();
        if (!reducedMotion()) {
          this.paper.animate([
            { transform: `translate(${before.left - after.left}px, ${before.top - after.top}px) scale(${before.width / after.width})`, transformOrigin: "0 0" },
            { transform: "none", transformOrigin: "0 0" },
          ], { duration: 220, easing: "cubic-bezier(.3,.7,.2,1)" });
        }
        lastTap = { time: 0 };
      } else lastTap = { time: now, x: e.clientX, y: e.clientY };
    });
  }

  async finishStroke({ tool, points }) {
    if (tool === "draw") {
      const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
      const pad = this.style.draw.width;
      const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad;
      const w = Math.max(...xs) - x + pad, ht = Math.max(...ys) - y + pad;
      this.add({ type: "ink", x, y, w, h: ht, baseW: w, baseH: ht, points: points.map(([px, py]) => [+(px - x).toFixed(2), +(py - y).toFixed(2)]), ...this.style.draw });
      return;
    }
    if (points.length < 2) return;
    const [x, y, w, ht] = box(points);
    if (w < 4 && ht < 4) return;
    if (tool === "redact") {
      if (w > 3 && ht > 3) this.add({ type: this.style.redact.type, x, y, w, h: ht });
      return;
    }
    // Highlight: snap to the lines of text under the drag, if there are any.
    const uid = this.uid;
    this.textBoxes ||= new Map();
    const key = `${this.entry.sourceId}:${this.entry.pageIndex}:${this.entry.rotation}`;
    if (!this.textBoxes.has(key)) this.textBoxes.set(key, readLines(this.model, uid).then((r) => r.lines.map((l) => l.box)).catch(() => []));
    const lines = await this.textBoxes.get(key);
    if (uid !== this.uid) return;
    const rects = [];
    for (const [lx, ly, lw, lh] of lines) {
      const middle = ly + lh / 2;
      if (middle < y - lh * 0.35 || middle > y + ht + lh * 0.35) continue;
      const left = Math.max(lx, x), right = Math.min(lx + lw, x + w);
      if (right - left > 3) rects.push([left, ly, right - left, lh]);
    }
    if (!rects.length && ht > 4 && w > 4) rects.push([x, y, w, ht]);
    if (!rects.length) return;
    const bx = Math.min(...rects.map((r) => r[0])), by = Math.min(...rects.map((r) => r[1]));
    const bw = Math.max(...rects.map((r) => r[0] + r[2])) - bx, bh = Math.max(...rects.map((r) => r[1] + r[3])) - by;
    this.add({ type: "highlight", color: this.style.highlight.color, x: bx, y: by, w: bw, h: bh, baseW: bw, baseH: bh, rects: rects.map(([a, b, c, d]) => [a - bx, b - by, c, d]) });
  }
}

function box([[x1, y1], [x2, y2] = [x1, y1]]) {
  return [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)];
}

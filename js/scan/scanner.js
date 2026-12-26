// The full-screen scanner: photograph pages, check the outline, pick a look,
// and get one straight, clean PDF.
import { h, reducedMotion } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { toast } from "../ui/toast.js";
import { ask } from "../ui/sheet.js";
import { pushLayer } from "../ui/layers.js";
import { withOverlay } from "../ui/busy.js";
import { pickFiles } from "../ui/files.js";
import { turnCanvas } from "../ui/thumbs.js";
import { createScanEngine, decode } from "./engine.js";
import { MODES } from "./enhance.js";
import { FULL, ordered } from "./detect.js";
import { scanDocument, toCanvas } from "./pdf.js";

const PREVIEW = 1400;
const FINAL = 3000;
const MODE_KEY = "folio.scanMode";

const preferred = () => {
  try { return localStorage.getItem(MODE_KEY) || "auto"; } catch { return "auto"; }
};
const whole = (corners) => corners.every(([x, y], i) => Math.abs(x - FULL[i][0]) < 0.002 && Math.abs(y - FULL[i][1]) < 0.002);
const convex = (q) => q.every((b, i) => {
  const a = q[(i + 3) % 4], c = q[(i + 1) % 4];
  return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > 1e-4;
});

/**
 * @param files pictures to start with
 * @param camera whether they were just photographed (so we expect paper in them)
 * @param replace cleaning up existing pages: no adding or retaking
 * @returns a promise of { bytes, count }, or null if abandoned
 */
export function openScanner({ files, camera = false, replace = false }) {
  return new Promise((resolve) => {
    const engine = createScanEngine();
    const pages = [];
    let at = 0;
    let cropping = null; // corners being edited
    let allPages = false;
    let finished = false;
    let closeLayer = null;
    let serial = 0;

    // ---------------- layout ----------------

    const button = (name, label, onclick, cls = "") => h(`button.scan-tool${cls}`, { onclick }, h("span", { html: icon(name) }), h("span", {}, label));
    const title = h("strong.scan-title");
    const saveButton = h("button.btn.accent.sm", { onclick: () => save() });
    const result = h("div.scan-result");
    const photoHolder = h("div.scan-photo");
    const outline = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    outline.setAttribute("viewBox", "0 0 1 1");
    outline.setAttribute("preserveAspectRatio", "none");
    const polygon = document.createElementNS(outline.namespaceURI, "polygon");
    outline.append(polygon);
    const handles = Array.from({ length: 8 }, (_, i) => h(`span.scan-handle${i > 3 ? ".side" : ""}`, { "data-i": i, "aria-label": i > 3 ? "Move edge" : "Move corner" }));
    const frame = h("div.scan-frame", {}, photoHolder, outline, ...handles);
    const loupe = h("canvas.scan-loupe", { width: 260, height: 260 });
    const crop = h("div.scan-crop", { hidden: true }, frame, loupe);
    const spinner = h("div.scan-spinner", { hidden: true }, h("span.spinner"));
    const hint = h("div.viewer-hint");
    const stage = h("div.scan-stage", {}, result, crop, spinner, hint);

    const chips = h("div.scan-modes", {}, MODES.map(([mode, label]) => h("button.chip", { "data-mode": mode, onclick: () => setMode(mode) }, label)));
    const everyPage = h("button.chip.quiet", { onclick: () => { allPages = !allPages; if (allPages) setMode(pages[at].mode); refresh(); } }, "All pages");
    chips.append(everyPage);
    const tools = h("div.scan-tools", {},
      button("crop", "Corners", () => startCrop()),
      button("rotate", "Rotate", () => rotate()),
      replace ? null : button("camera", "Retake", () => retake()),
      replace ? null : button("trash", "Delete", () => remove(), ".danger"));
    const strip = h("div.scan-strip");
    const review = h("div.scan-foot", {}, chips, tools, strip);
    const cropBar = h("div.scan-foot.scan-cropbar", { hidden: true },
      h("button.btn", { onclick: () => { cropping = FULL.map((p) => [...p]); drawOutline(); } }, "Whole photo"),
      h("button.btn", { onclick: () => findAgain() }, "Auto"),
      h("button.btn.accent.grow", { onclick: () => endCrop(true) }, "Use this area"));

    const root = h("div.scanner", { role: "dialog", "aria-label": "Scanner" },
      h("header.scan-bar", {}, h("button.icon-btn", { "aria-label": "Close scanner", html: icon("close"), onclick: () => back() }), title, saveButton),
      stage, review, cropBar);

    // ---------------- pages ----------------

    const busy = (on) => { spinner.hidden = !on; };

    const say = (text) => {
      hint.textContent = text;
      hint.classList.remove("show");
      void hint.offsetWidth;
      hint.classList.add("show");
    };

    async function renderPreview(page) {
      const version = ++page.version;
      page.pending = true;
      if (pages[at] === page) busy(true);
      try {
        const out = await engine.render(page, { mode: page.mode, maxSide: PREVIEW });
        if (version !== page.version || finished) return;
        page.preview = toCanvas(out);
        show();
        refreshStrip();
      } catch (e) {
        console.error(e);
        toast(`Couldn't process that picture: ${e.message}`, { type: "error" });
      } finally {
        if (version === page.version) {
          page.pending = false;
          if (pages[at] === page) busy(false);
        }
      }
    }

    async function prepare(page, fromCamera) {
      try {
        const found = await engine.detect(page);
        if (finished || !pages.includes(page)) return;
        page.found = found.confidence > 0;
        page.corners = found.corners;
        // A picture with no sheet in it was probably meant to stay a picture.
        page.mode = page.found || fromCamera ? preferred() : "photo";
        page.ready = true;
        await renderPreview(page);
        refresh();
        if (!page.found && fromCamera && pages[at] === page) {
          await startCrop();
          say("Drag the corners to the edges of the page");
        }
      } catch (e) {
        console.error(e);
        toast(e.message, { type: "error" });
        remove(page);
      }
    }

    async function add(list, fromCamera) {
      const fresh = list.map((file) => ({ key: `scan${++serial}`, file, corners: FULL.map((p) => [...p]), mode: "photo", rotation: 0, preview: null, version: 0, ready: false }));
      if (!fresh.length) return;
      const first = pages.length;
      pages.push(...fresh);
      go(first);
      for (const page of fresh) if (pages.includes(page)) await prepare(page, fromCamera);
    }

    function go(index, direction = 0) {
      if (cropping) endCrop(false);
      at = Math.max(0, Math.min(pages.length - 1, index));
      busy(!pages[at]?.ready || !!pages[at]?.pending);
      show();
      refresh();
      if (direction && !reducedMotion()) result.animate([{ opacity: 0.2, transform: `translateX(${direction * 48}px)` }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" });
    }

    function show() {
      const page = pages[at];
      if (!page) return;
      if (page.preview) result.replaceChildren(page.preview);
      else if (!page.url) {
        page.url = URL.createObjectURL(page.file);
        result.replaceChildren(h("img", { src: page.url, alt: "Your photo" }));
      } else result.replaceChildren(h("img", { src: page.url, alt: "Your photo" }));
    }

    function refresh() {
      const page = pages[at];
      if (!page) return;
      title.textContent = pages.length > 1 ? `Page ${at + 1} of ${pages.length}` : "Scan";
      saveButton.textContent = replace ? "Apply" : pages.length > 1 ? `Save ${pages.length} pages` : "Save";
      saveButton.disabled = !pages.every((p) => p.ready);
      chips.querySelectorAll("[data-mode]").forEach((c) => c.classList.toggle("on", c.dataset.mode === page.mode));
      everyPage.hidden = pages.length < 2;
      everyPage.classList.toggle("on", allPages);
      tools.querySelectorAll("button").forEach((b) => { b.disabled = !page.ready; });
      chips.querySelectorAll("button").forEach((b) => { b.disabled = !page.ready; });
      refreshStrip();
    }

    function refreshStrip() {
      const tiles = pages.map((page, i) => {
        const tile = h(`button.scan-thumb${i === at ? ".on" : ""}`, { "aria-label": `Page ${i + 1}`, onclick: () => go(i, Math.sign(i - at)) }, h("span", {}, String(i + 1)));
        if (page.preview) {
          const small = document.createElement("canvas");
          const k = 112 / Math.max(page.preview.width, page.preview.height);
          small.width = Math.max(1, Math.round(page.preview.width * k));
          small.height = Math.max(1, Math.round(page.preview.height * k));
          small.getContext("2d").drawImage(page.preview, 0, 0, small.width, small.height);
          tile.prepend(small);
        }
        return tile;
      });
      strip.replaceChildren(...tiles, ...(replace ? [] : [
        h("button.scan-thumb.more", { "aria-label": "Photograph another page", onclick: () => more("environment") }, h("span", { html: icon("camera") })),
        h("button.scan-thumb.more", { "aria-label": "Add from your pictures", onclick: () => more() }, h("span", { html: icon("image") })),
      ]));
      strip.hidden = replace && pages.length < 2;
      strip.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    async function more(capture) {
      const list = await pickFiles({ accept: "image/*", capture, multiple: !capture });
      if (list.length) add(list, !!capture);
    }

    function setMode(mode) {
      const targets = allPages ? pages.filter((p) => p.ready) : [pages[at]];
      for (const page of targets) {
        if (page.mode === mode) continue;
        page.mode = mode;
        renderPreview(page);
      }
      if (mode !== "photo") try { localStorage.setItem(MODE_KEY, mode); } catch { /* private browsing */ }
      refresh();
    }

    function rotate() {
      const page = pages[at];
      if (!page.preview) return;
      page.rotation = (page.rotation + 90) % 360;
      // Mid-way through another change: process it afresh with both.
      if (page.pending) return renderPreview(page);
      // Turn the picture already on screen; no need to process it again.
      const before = result.firstChild.getBoundingClientRect();
      page.preview = turnCanvas(page.preview, 90);
      page.version++;
      show();
      refreshStrip();
      if (!reducedMotion()) {
        const after = page.preview.getBoundingClientRect();
        page.preview.animate([{ transform: `rotate(-90deg) scale(${before.width / after.height || 1})` }, { transform: "none" }], { duration: 240, easing: "cubic-bezier(.3,.7,.1,1)" });
      }
    }

    async function retake() {
      const page = pages[at];
      const [file] = await pickFiles({ accept: "image/*", capture: "environment" });
      if (!file) return;
      const fresh = { ...page, key: `scan${++serial}`, file, url: null, preview: null, rotation: 0, ready: false, version: 0 };
      pages[pages.indexOf(page)] = fresh;
      go(at);
      prepare(fresh, true);
    }

    function remove(page = pages[at]) {
      const i = pages.indexOf(page);
      if (i === -1) return;
      if (page.url) URL.revokeObjectURL(page.url);
      pages.splice(i, 1);
      if (!pages.length) return finish(null);
      go(Math.min(at, pages.length - 1));
    }

    // ---------------- corners ----------------

    let photo = null; // the picture being cropped, at screen size

    async function startCrop() {
      const page = pages[at];
      if (!page?.ready || cropping) return;
      busy(true);
      const full = await decode(page.file);
      busy(false);
      if (pages[at] !== page || finished) return;
      const k = Math.min(1, 1600 / Math.max(full.width, full.height));
      photo = document.createElement("canvas");
      photo.width = Math.round(full.width * k);
      photo.height = Math.round(full.height * k);
      photo.getContext("2d").drawImage(full, 0, 0, photo.width, photo.height);
      photoHolder.replaceChildren(photo);
      cropping = page.corners.map((p) => [...p]);
      result.hidden = review.hidden = true;
      crop.hidden = cropBar.hidden = false;
      fitFrame();
      // With nothing found, start a little inside the picture so the handles can be grabbed.
      if (whole(cropping) && !page.found) cropping = [[0.08, 0.08], [0.92, 0.08], [0.92, 0.92], [0.08, 0.92]];
      drawOutline();
      if (!reducedMotion()) frame.animate([{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" });
    }

    function fitFrame() {
      if (!photo || crop.hidden) return;
      const k = Math.min((crop.clientWidth - 48) / photo.width, (crop.clientHeight - 48) / photo.height);
      frame.style.width = `${photo.width * k}px`;
      frame.style.height = `${photo.height * k}px`;
    }

    function drawOutline() {
      const q = cropping;
      polygon.setAttribute("points", q.map((p) => p.join(",")).join(" "));
      outline.classList.toggle("bad", !convex(q));
      cropBar.lastChild.disabled = !convex(q);
      handles.forEach((el, i) => {
        const [x, y] = i < 4 ? q[i] : [(q[i - 4][0] + q[(i - 3) % 4][0]) / 2, (q[i - 4][1] + q[(i - 3) % 4][1]) / 2];
        el.style.left = `${x * 100}%`;
        el.style.top = `${y * 100}%`;
      });
    }

    function magnify([x, y], clientX) {
      const ctx = loupe.getContext("2d");
      const size = Math.max(photo.width, photo.height) * 0.11;
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, 260, 260);
      ctx.drawImage(photo, x * photo.width - size / 2, y * photo.height - size / 2, size, size, 0, 0, 260, 260);
      ctx.strokeStyle = "#ff7a45";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(130, 96); ctx.lineTo(130, 164); ctx.moveTo(96, 130); ctx.lineTo(164, 130);
      ctx.stroke();
      // Keep it away from the finger.
      loupe.classList.toggle("right", clientX < window.innerWidth / 2);
      loupe.classList.add("show");
    }

    frame.addEventListener("pointerdown", (e) => {
      const handle = e.target.closest(".scan-handle");
      if (!handle || !cropping) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.classList.add("held");
      const i = +handle.dataset.i;
      const moved = i < 4 ? [i] : [i - 4, (i - 3) % 4];
      const start = cropping.map((p) => [...p]);
      const origin = [e.clientX, e.clientY];
      const clamp = (v) => Math.max(0, Math.min(1, v));
      const move = (ev) => {
        const r = frame.getBoundingClientRect();
        const dx = (ev.clientX - origin[0]) / r.width, dy = (ev.clientY - origin[1]) / r.height;
        for (const k of moved) cropping[k] = [clamp(start[k][0] + dx), clamp(start[k][1] + dy)];
        drawOutline();
        const [a, b] = moved.map((k) => cropping[k]);
        magnify(b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : a, ev.clientX);
      };
      const up = () => {
        handle.classList.remove("held");
        loupe.classList.remove("show");
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
      move(e);
    });

    async function findAgain() {
      const found = await engine.detect(pages[at]);
      if (!cropping) return;
      if (!found.confidence) return say("No page edges found here. Drag the corners.");
      cropping = found.corners.map((p) => [...p]);
      drawOutline();
    }

    function endCrop(apply) {
      if (!cropping) return;
      const page = pages[at];
      const corners = cropping;
      cropping = null;
      photo = null;
      photoHolder.replaceChildren();
      result.hidden = review.hidden = false;
      crop.hidden = cropBar.hidden = true;
      if (!apply || !convex(corners)) return;
      // Handles may have been dragged past each other: put them back in order.
      page.corners = ordered(corners);
      page.found = true;
      if (page.mode === "photo" && !whole(page.corners)) page.mode = preferred();
      renderPreview(page);
      refresh();
    }

    // ---------------- swiping between pages ----------------

    let swipe = null;
    result.addEventListener("pointerdown", (e) => { swipe = { x: e.clientX, y: e.clientY }; });
    result.addEventListener("pointerup", (e) => {
      if (!swipe) return;
      const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
      swipe = null;
      const direction = dx < 0 ? 1 : -1;
      if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy) && pages[at + direction]) go(at + direction, direction);
    });

    // ---------------- finishing ----------------

    async function save() {
      if (cropping || !pages.every((p) => p.ready)) return;
      const bytes = await withOverlay("Finishing your scan…", async (label) => scanDocument((async function* () {
        for (let i = 0; i < pages.length; i++) {
          const page = pages[i];
          if (pages.length > 1) label(`Finishing page ${i + 1} of ${pages.length}…`);
          // An untouched PNG goes in exactly as it is.
          if (page.mode === "photo" && !page.rotation && whole(page.corners) && page.file.type === "image/png") yield { file: page.file };
          else {
            const out = await engine.render(page, { mode: page.mode, maxSide: FINAL });
            yield { image: out, bilevel: out.bilevel, paper: out.paper };
          }
        }
      })()), "Couldn't finish the scan");
      if (bytes) finish({ bytes, count: pages.length });
    }

    function finish(value) {
      if (finished) return;
      finished = true;
      closeLayer?.();
      engine.dispose();
      for (const page of pages) if (page.url) URL.revokeObjectURL(page.url);
      removeEventListener("resize", fitFrame);
      document.body.classList.remove("scanning");
      root.classList.remove("visible");
      setTimeout(() => root.remove(), 220);
      resolve(value);
    }

    let asking = false;
    async function back() {
      if (cropping) return endCrop(false);
      if (asking) return;
      asking = true;
      const leave = await ask({ title: "Discard this scan?", message: pages.length > 1 ? `The ${pages.length} pages won't be saved.` : "It won't be saved.", confirm: "Discard", danger: true });
      asking = false;
      if (leave) finish(null);
    }

    // The phone's Back button steps back inside the scanner instead of leaving it.
    const hold = () => {
      closeLayer = pushLayer(() => {
        if (finished) return;
        queueMicrotask(() => { hold(); back(); });
      });
    };

    document.body.append(root);
    document.body.classList.add("scanning");
    hold();
    addEventListener("resize", fitFrame);
    requestAnimationFrame(() => root.classList.add("visible"));
    add(files, camera);
  });
}

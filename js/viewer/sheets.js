// The pages either side of the one being edited: drawn ahead of time, and slid
// across with the finger, so turning a page feels immediate.
import { pdfjsLib, viewRotation } from "../core/pdf.js";
import { viewSpace } from "../core/draw.js";
import { h, reducedMotion } from "../ui/dom.js";
import { thumbKey, peekThumbnail, copyCanvas } from "../ui/thumbs.js";

const KEEP = 4; // drawn pages held in memory
const GAP = 16;
const EASE = "cubic-bezier(.22,.8,.2,1)";
const MAX_PIXELS = 16e6;

export const isFillable = (a) => a.subtype === "Widget" && !a.readOnly && !a.pushButton && a.fieldType !== "Sig";

export class Sheets {
  constructor(viewer) {
    this.viewer = viewer;
    this.drawn = new Map(); // key -> { canvas, scale }, least recently used first
    this.near = {}; // -1 / 1 -> { entry, space, zoom, forms }
    this.peeks = {};
    this.offset = 0;
    this.turn = 0;
  }

  key(entry, forms) { return `${thumbKey(entry)}:${forms ? 1 : 0}`; }

  get density() { return Math.min(window.devicePixelRatio || 1, 2.5); }

  get(entry, forms, scale) {
    const hit = this.drawn.get(this.key(entry, forms));
    return hit && hit.scale >= scale * 0.98 && hit.scale <= scale * 1.5 ? hit.canvas : null;
  }

  put(entry, forms, scale, canvas) {
    const key = this.key(entry, forms);
    this.drawn.delete(key);
    this.drawn.set(key, { canvas, scale });
    if (this.drawn.size > KEEP) this.drawn.delete(this.drawn.keys().next().value);
  }

  async draw(page, rotation, scale, forms, signal) {
    let viewport = page.getViewport({ scale, rotation });
    const area = viewport.width * viewport.height;
    if (area > MAX_PIXELS) viewport = page.getViewport({ scale: scale * Math.sqrt(MAX_PIXELS / area), rotation });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const task = page.render({ canvas, viewport, annotationMode: forms ? pdfjsLib.AnnotationMode.ENABLE_FORMS : pdfjsLib.AnnotationMode.ENABLE });
    signal.addEventListener("abort", () => task.cancel(), { once: true });
    await task.promise;
    return canvas;
  }

  /** The best picture available right now, without drawing anything. */
  stand(entry, forms) {
    const hit = this.drawn.get(this.key(entry, forms));
    if (hit) return hit.canvas;
    const thumb = peekThumbnail(entry);
    return thumb && copyCanvas(thumb);
  }

  /** Works out the neighbours and draws them once things are quiet. */
  async prepare() {
    const v = this.viewer;
    this.abort?.abort();
    const abort = (this.abort = new AbortController());
    clearTimeout(this.timer);
    this.near = {};
    const at = v.model.index(v.uid);
    for (const dir of [1, -1]) {
      const entry = v.model.pages[at + dir];
      if (!entry) continue;
      const page = await v.model.previewPage(entry);
      const space = viewSpace(page, viewRotation(page, entry.rotation));
      const forms = (await page.getAnnotations()).some(isFillable);
      if (abort.signal.aborted) return;
      this.near[dir] = { entry, space, forms, zoom: v.fitFor(space) };
    }
    this.timer = setTimeout(() => this.prefetch(abort.signal), 220);
  }

  async prefetch(signal) {
    for (const dir of [1, -1]) {
      const near = this.near[dir];
      if (!near || signal.aborted) continue;
      const scale = near.zoom * this.density;
      if (this.get(near.entry, near.forms, scale)) continue;
      try {
        const page = await this.viewer.model.pdfPage(near.entry);
        if (signal.aborted) return;
        const canvas = await this.draw(page, viewRotation(page, near.entry.rotation), scale, near.forms, signal);
        this.put(near.entry, near.forms, scale, canvas);
        // A peek that's already showing a rough picture gets the sharp one.
        this.peeks[dir]?.replaceChildren(h("div.page-canvas", {}, canvas));
      } catch (e) {
        if (e?.name !== "RenderingCancelledException") console.warn("Couldn't draw ahead:", e);
      }
    }
  }

  // ---------------- sliding ----------------

  get width() { return this.viewer.stage.clientWidth + GAP; }

  peek(dir) {
    const near = this.near[dir];
    if (this.peeks[dir] || !near) return;
    const picture = this.stand(near.entry, near.forms);
    const el = h("div.paper-wrap.peek", { "aria-hidden": "true" }, picture ? h("div.page-canvas", {}, picture) : null);
    el.style.width = `${near.space.width * near.zoom}px`;
    el.style.height = `${near.space.height * near.zoom}px`;
    this.peeks[dir] = el;
    this.viewer.stage.parentElement.append(el);
  }

  place(el, x) { el.style.transform = `translate(calc(-50% + ${x}px), -50%)`; }

  drag(offset) {
    this.offset = offset;
    this.viewer.paper.style.transform = `translateX(${offset}px)`;
    const dir = offset < 0 ? 1 : -1;
    this.peek(dir);
    for (const d of [-1, 1]) if (this.peeks[d]) this.place(this.peeks[d], d * this.width + offset);
  }

  /** Animates paper and neighbours to where `offset` should end up. */
  async travel(to, duration) {
    const moves = [[this.viewer.paper, `translateX(${this.offset}px)`, `translateX(${to}px)`]];
    for (const d of [-1, 1]) {
      const el = this.peeks[d];
      if (el) moves.push([el, `translate(calc(-50% + ${d * this.width + this.offset}px), -50%)`, `translate(calc(-50% + ${d * this.width + to}px), -50%)`]);
    }
    this.offset = to;
    const animations = moves.map(([el, from, end]) => {
      const animation = el.animate([{ transform: from }, { transform: end }], { duration: reducedMotion() ? 1 : duration, easing: EASE, fill: "forwards" });
      return animation.finished.then(() => { el.style.transform = end; animation.cancel(); }, () => {});
    });
    await Promise.all(animations);
  }

  async settle() {
    const turn = ++this.turn;
    await this.travel(0, 200);
    if (turn === this.turn) this.clear();
  }

  /** Moves the neighbour on the `dir` side to the middle. */
  async slide(dir, duration = 240) {
    this.turn++;
    this.peek(dir);
    if (this.peeks[dir]) this.place(this.peeks[dir], dir * this.width + this.offset);
    await this.travel(-dir * this.width, duration);
  }

  /** Puts the real paper back in the middle and drops the stand-ins. */
  clear() {
    this.turn++;
    for (const el of Object.values(this.peeks)) el.remove();
    this.peeks = {};
    this.offset = 0;
    this.viewer.paper.getAnimations().forEach((a) => a.cancel());
    this.viewer.paper.style.transform = "";
  }

  reset() {
    this.abort?.abort();
    clearTimeout(this.timer);
    this.clear();
    this.drawn.clear();
    this.near = {};
  }
}

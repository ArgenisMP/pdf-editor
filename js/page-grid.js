import { getCachedThumb, clearThumbCacheForSource } from "./pdf-engine.js";
import { flip } from "./flip.js";
import { icon } from "./icons.js";

const THUMB_WIDTH = 320; // rendered at 2x the CSS card width for crispness

export class PageGrid {
  constructor(container, model, hooks = {}) {
    this.container = container;
    this.model = model;
    this.hooks = hooks; // { onSelectionChange(uids), onOpenPage(uid) }
    this.selected = new Set();
    this.drag = null;

    this.unsubscribe = model.on((change) => this.handleModelChange(change));
  }

  destroy() { this.unsubscribe(); }

  // ---------------- selection ----------------

  toggleSelect(uid) {
    if (this.selected.has(uid)) this.selected.delete(uid);
    else this.selected.add(uid);
    this.syncSelectionClasses();
    this.hooks.onSelectionChange?.(this.selected);
  }

  clearSelection() {
    this.selected.clear();
    this.syncSelectionClasses();
    this.hooks.onSelectionChange?.(this.selected);
  }

  syncSelectionClasses() {
    for (const el of this.container.children) {
      el.classList.toggle("selected", this.selected.has(el.dataset.uid));
    }
  }

  // ---------------- full render ----------------

  async renderAll() {
    this.container.innerHTML = "";
    for (const page of this.model.pages) {
      const el = this.buildCard(page);
      this.container.appendChild(el);
      this.mountThumb(el, page);
    }
  }

  buildCard(page) {
    const el = document.createElement("div");
    el.className = "page-card";
    el.dataset.uid = page.uid;
    el.innerHTML = `
      <div class="page-thumb">
        <div class="thumb-skeleton"></div>
        <div class="select-dot" title="Select">${icon("check")}</div>
        <div class="quick-actions">
          <button data-action="rotate-left" title="Rotate left">${icon("rotateLeft")}</button>
          <button data-action="rotate-right" title="Rotate right">${icon("rotateRight")}</button>
          <button data-action="duplicate" title="Duplicate">${icon("duplicate")}</button>
          <button data-action="delete" title="Delete">${icon("trash")}</button>
        </div>
        <div class="drag-handle">${icon("dragHandle")}</div>
      </div>
      <div class="page-label"></div>
    `;

    el.querySelector(".select-dot").addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleSelect(page.uid);
    });
    el.querySelector('[data-action="rotate-left"]').addEventListener("click", (e) => {
      e.stopPropagation();
      this.rotateOne(page.uid, -90);
    });
    el.querySelector('[data-action="rotate-right"]').addEventListener("click", (e) => {
      e.stopPropagation();
      this.rotateOne(page.uid, 90);
    });
    el.querySelector('[data-action="duplicate"]').addEventListener("click", (e) => {
      e.stopPropagation();
      this.duplicateOne(page.uid);
    });
    el.querySelector('[data-action="delete"]').addEventListener("click", (e) => {
      e.stopPropagation();
      this.deleteOnes([page.uid]);
    });
    el.addEventListener("pointerdown", (e) => this.onPointerDown(e, el));
    el.addEventListener("dblclick", () => this.hooks.onOpenPage?.(page.uid));

    return el;
  }

  async mountThumb(el, page) {
    const thumb = el.querySelector(".page-thumb");
    const source = this.model.sources.get(page.sourceId);
    if (!source) return;
    const canvas = await getCachedThumb(source.pdfjsDoc, page.sourceId, page.pageIndex, page.rotation, THUMB_WIDTH);
    const existing = thumb.querySelector("canvas");
    const skeleton = thumb.querySelector(".thumb-skeleton");
    canvas.style.opacity = "0";
    thumb.appendChild(canvas);
    requestAnimationFrame(() => { canvas.style.transition = `opacity ${220}ms ease-out`; canvas.style.opacity = "1"; });
    if (existing) existing.remove();
    if (skeleton) {
      skeleton.classList.add("leaving");
      skeleton.addEventListener("transitionend", () => skeleton.remove(), { once: true });
      setTimeout(() => skeleton.remove(), 400);
    }
    this.relabel();
  }

  relabel() {
    [...this.container.children].forEach((el, i) => {
      const label = el.querySelector(".page-label");
      if (label) label.textContent = `${i + 1}`;
    });
  }

  // ---------------- per-page actions ----------------

  rotateOne(uid, delta) {
    this.model.rotate([uid], delta);
  }

  duplicateOne(uid) {
    this.model.duplicate([uid]);
  }

  deleteOnes(uids) {
    this.removeWithAnimation(uids);
    this.model.remove(uids);
    for (const uid of uids) this.selected.delete(uid);
    this.hooks.onSelectionChange?.(this.selected);
  }

  removeWithAnimation(uids) {
    const uidSet = new Set(uids);
    const leaving = [...this.container.children].filter((el) => uidSet.has(el.dataset.uid));
    const staying = [...this.container.children].filter((el) => !uidSet.has(el.dataset.uid));

    // Pin leaving cards to their current screen position so removing them
    // from flow doesn't jump-cut - they fade out in place while the rest
    // of the grid slides smoothly (FLIP) to close the gap.
    for (const el of leaving) {
      const rect = el.getBoundingClientRect();
      const parentRect = this.container.getBoundingClientRect();
      el.style.position = "absolute";
      el.style.left = `${rect.left - parentRect.left}px`;
      el.style.top = `${rect.top - parentRect.top}px`;
      el.style.width = `${rect.width}px`;
      el.classList.add("leaving");
      el.addEventListener("animationend", () => el.remove(), { once: true });
    }

    flip(this.container, () => {
      for (const el of staying) this.container.appendChild(el);
    });
    this.relabel();
  }

  // ---------------- model change -> DOM patch ----------------

  async handleModelChange(change) {
    if (change.type === "reset") {
      await this.renderAll();
      return;
    }
    if (change.type === "added" || change.type === "duplicated") {
      const existing = new Set([...this.container.children].map((el) => el.dataset.uid));
      flip(this.container, () => {
        for (const page of this.model.pages) {
          let el = [...this.container.children].find((c) => c.dataset.uid === page.uid);
          if (!el) {
            el = this.buildCard(page);
            el.classList.add("entering");
            this.container.appendChild(el);
            this.mountThumb(el, page);
          } else if (!existing.has(page.uid)) {
            this.container.appendChild(el);
          }
        }
      });
      this.relabel();
      return;
    }
    if (change.type === "rotated") {
      for (const uid of change.uids) {
        const el = [...this.container.children].find((c) => c.dataset.uid === uid);
        const page = this.model.pages.find((p) => p.uid === uid);
        if (el && page) this.mountThumb(el, page);
      }
      return;
    }
    if (change.type === "content-replaced") {
      for (const uid of change.uids) {
        const el = [...this.container.children].find((c) => c.dataset.uid === uid);
        const page = this.model.pages.find((p) => p.uid === uid);
        if (el && page) this.mountThumb(el, page);
      }
    }
  }

  // ---------------- drag to reorder ----------------

  onPointerDown(e, el) {
    if (e.button !== 0) return;
    if (e.target.closest("button, .select-dot")) return;
    // On touch, a press-and-drag anywhere on a card reads as "scroll the
    // list", not "reorder this page" - especially once you have to scroll
    // past several pages to find the one you want. So touch can only start
    // a drag from the handle; everything else on the card stays scrollable.
    // Mouse/pen keep whole-card dragging (no such conflict with a scrollbar).
    if (e.pointerType === "touch" && !e.target.closest(".drag-handle")) return;
    e.preventDefault();

    const rect = el.getBoundingClientRect();
    const ghost = el.cloneNode(true);
    ghost.classList.add("drag-ghost");
    Object.assign(ghost.style, {
      position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`,
      width: `${rect.width}px`, height: `${rect.height}px`,
      zIndex: 1000, pointerEvents: "none", margin: 0,
      transform: "scale(1.04) rotate(1.5deg)",
      transition: "transform 120ms ease-out",
      boxShadow: "var(--shadow-lg)",
    });
    document.body.appendChild(ghost);

    el.classList.add("dragging");
    this.container.classList.add("is-reordering");

    const offsetX = e.clientX - rect.left;
    const offsetY = e.clientY - rect.top;

    const move = (ev) => {
      ghost.style.left = `${ev.clientX - offsetX}px`;
      ghost.style.top = `${ev.clientY - offsetY}px`;

      const siblings = [...this.container.children].filter((c) => c !== el);
      let closest = null, closestDist = Infinity;
      const px = ev.clientX, py = ev.clientY;
      for (const sib of siblings) {
        const r = sib.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const d = (px - cx) ** 2 + (py - cy) ** 2;
        if (d < closestDist) { closestDist = d; closest = sib; }
      }
      if (closest) {
        const r = closest.getBoundingClientRect();
        const before = px < r.left + r.width / 2;
        const alreadyInPlace = before ? closest.previousSibling === el : closest.nextSibling === el;
        if (!alreadyInPlace) {
          flip(this.container, () => {
            closest.insertAdjacentElement(before ? "beforebegin" : "afterend", el);
          });
          this.relabel();
        }
      }
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      el.classList.remove("dragging");
      this.container.classList.remove("is-reordering");

      const finalRect = el.getBoundingClientRect();
      ghost.style.transition = "transform 160ms ease-out, left 160ms ease-out, top 160ms ease-out";
      ghost.style.left = `${finalRect.left}px`;
      ghost.style.top = `${finalRect.top}px`;
      ghost.style.transform = "scale(1) rotate(0deg)";
      setTimeout(() => ghost.remove(), 170);

      const newOrder = [...this.container.children].map((c) => c.dataset.uid);
      this.model.reorderTo(newOrder);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  }
}

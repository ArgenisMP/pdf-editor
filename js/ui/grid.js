import { h, reducedMotion } from "./dom.js";
import { icon } from "./icons.js";
import { thumbnail, copyCanvas, turnCanvas, thumbKey, rememberThumbnail, holdThumbnails } from "./thumbs.js";

const LONG_PRESS = 300;

export class PageGrid {
  constructor(scroller, container, model, hooks) {
    this.scroller = scroller;
    this.container = container;
    this.model = model;
    this.hooks = hooks; // { open(uid, rect), selection(), remove(uids) }
    this.selected = new Set();
    this.selecting = false;
    this.anchor = null;
    this.gesture = null;
    this.observer = new IntersectionObserver((items) => {
      for (const item of items) {
        if (!item.isIntersecting) continue;
        this.observer.unobserve(item.target);
        this.paint(item.target);
      }
    }, { root: scroller, rootMargin: "400px" });
    // Pictures far off screen are given back; they're drawn again on return.
    this.releaser = new IntersectionObserver((items) => {
      for (const item of items) if (!item.isIntersecting) this.release(item.target);
    }, { root: scroller, rootMargin: "2500px" });
    let lastTop = 0, lastTime = 0;
    scroller.addEventListener("scroll", () => {
      const now = performance.now();
      const speed = Math.abs(scroller.scrollTop - lastTop) / Math.max(16, now - lastTime);
      lastTop = scroller.scrollTop;
      lastTime = now;
      if (speed > 0.25) holdThumbnails();
    }, { passive: true });
    // Must be registered before a touch begins for preventDefault to stop scrolling mid-gesture.
    container.addEventListener("touchmove", (e) => { if (this.gesture?.lifted) e.preventDefault(); }, { passive: false });
    container.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  cards() { return [...this.container.querySelectorAll(":scope > .card:not(.leaving)")]; }

  // ---------------- selection ----------------

  setSelecting(on) {
    this.selecting = on;
    if (!on) this.selected.clear();
    this.sync();
  }

  toggle(uid) {
    if (this.selected.has(uid)) this.selected.delete(uid);
    else this.selected.add(uid);
    this.anchor = uid;
    this.selecting = true;
    this.sync();
  }

  selectAll() {
    this.selected = new Set(this.model.pages.map((p) => p.uid));
    this.selecting = true;
    this.sync();
  }

  selectRange(uid) {
    const ids = this.model.pages.map((p) => p.uid);
    const a = ids.indexOf(this.anchor), b = ids.indexOf(uid);
    if (a === -1) return this.toggle(uid);
    for (const id of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) this.selected.add(id);
    this.selecting = true;
    this.sync();
  }

  sync() {
    this.container.classList.toggle("selecting", this.selecting);
    for (const card of this.cards()) {
      const on = this.selected.has(card.dataset.uid);
      card.classList.toggle("selected", on);
      card.setAttribute("aria-pressed", on);
    }
    this.hooks.selection();
  }

  /** Selected pages in document order. */
  selectedUids() {
    return this.model.pages.filter((p) => this.selected.has(p.uid)).map((p) => p.uid);
  }

  /** The page nearest the top of the visible area. */
  currentUid() {
    const top = this.scroller.getBoundingClientRect().top;
    const card = this.cards().find((c) => c.getBoundingClientRect().bottom > top + 60);
    return card?.dataset.uid || this.model.pages[0]?.uid;
  }

  card(uid) { return this.container.querySelector(`:scope > .card[data-uid="${uid}"]`); }

  // ---------------- rendering ----------------

  render() {
    if (this.gesture?.dragging) return;
    const before = new Map(this.cards().map((c) => [c.dataset.uid, c.getBoundingClientRect()]));
    const existing = new Map(this.cards().map((c) => [c.dataset.uid, c]));
    const wanted = new Set(this.model.pages.map((p) => p.uid));
    const animate = !reducedMotion() && before.size > 0 && this.model.pages.length < 300;

    for (const [uid, card] of existing) {
      if (wanted.has(uid)) continue;
      this.selected.delete(uid);
      if (animate) {
        const box = this.container.getBoundingClientRect(), r = before.get(uid);
        Object.assign(card.style, { position: "absolute", left: `${r.left - box.left}px`, top: `${r.top - box.top}px`, width: `${r.width}px` });
        card.classList.add("leaving");
        setTimeout(() => card.remove(), 240);
      } else card.remove();
    }

    let cursor = this.container.firstElementChild;
    this.model.pages.forEach((entry, i) => {
      let card = existing.get(entry.uid);
      if (!card) {
        card = this.build(entry);
        if (animate) card.classList.add("entering");
      }
      while (cursor?.classList.contains("leaving")) cursor = cursor.nextElementSibling;
      if (card !== cursor) this.container.insertBefore(card, cursor);
      else cursor = cursor.nextElementSibling;
      card.querySelector(".num").textContent = i + 1;
      card.setAttribute("aria-label", `Page ${i + 1}`);
      const key = thumbKey(entry);
      if (card.dataset.key !== key) {
        const before = card.dataset.key;
        card.dataset.key = key;
        if (!this.turn(card, entry, before)) this.observer.observe(card);
      }
    });

    if (animate) this.flip(before);
    this.sync();
  }

  flip(before) {
    const moved = [];
    for (const card of this.cards()) {
      const a = before.get(card.dataset.uid);
      if (!a) continue;
      const b = card.getBoundingClientRect();
      if (a.left !== b.left || a.top !== b.top) moved.push([card, a.left - b.left, a.top - b.top]);
    }
    for (const [card, dx, dy] of moved) {
      card.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(.3,.7,.1,1)" });
    }
  }

  build(entry) {
    const action = (name, label, run) => h("button", { "aria-label": label, title: label, html: icon(name, 16), onclick: (e) => { e.stopPropagation(); run(); } });
    const uid = entry.uid;
    const card = h("div.card", { tabIndex: 0, role: "button" },
      h("div.thumb", {}, h("div.paper.loading")),
      h("span.num"),
      h("span.tick", { html: icon("check", 14) }),
      h("div.card-actions", {},
        action("rotate", "Rotate", () => this.model.rotate([uid], 90)),
        action("duplicate", "Duplicate", () => this.model.duplicate([uid])),
        action("trash", "Delete", () => this.hooks.remove([uid]))));
    card.dataset.uid = uid;
    card.querySelector(".tick").addEventListener("click", (e) => { e.stopPropagation(); this.toggle(uid); });
    card.addEventListener("pointerdown", (e) => this.pointerDown(e, card));
    card.addEventListener("click", (e) => {
      if (this.suppressClick) return;
      if (e.shiftKey) this.selectRange(uid);
      else if (this.selecting || e.ctrlKey || e.metaKey) this.toggle(uid);
      else this.hooks.open(uid, card.querySelector(".paper").getBoundingClientRect());
    });
    card.addEventListener("keydown", (e) => {
      if (e.target !== card) return;
      if (e.key === "Enter") { e.preventDefault(); card.click(); }
      else if (e.key === " ") { e.preventDefault(); this.toggle(uid); }
      else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); this.hooks.remove(this.selected.size ? this.selectedUids() : [uid]); }
    });
    return card;
  }

  show(card, canvas) {
    const paper = card.querySelector(".paper");
    // Fade in over the placeholder only; swapping one picture for another must not blink.
    paper.classList.toggle("fresh", paper.classList.contains("loading"));
    paper.replaceChildren(canvas);
    paper.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
    paper.classList.toggle("wide", canvas.width / canvas.height > 0.75);
    paper.classList.remove("loading");
    this.releaser.observe(card);
  }

  release(card) {
    const paper = card.querySelector(".paper");
    if (!paper.querySelector("canvas") || card.classList.contains("leaving")) return;
    paper.replaceChildren();
    paper.classList.add("loading");
    this.releaser.unobserve(card);
    this.observer.observe(card);
  }

  /** A rotated page is the same picture turned, so turn it at once instead of redrawing. */
  turn(card, entry, previous) {
    if (!previous) return false;
    const [source, page, rotation] = previous.split(":");
    const canvas = card.querySelector(".paper canvas");
    const degrees = (entry.rotation - +rotation + 360) % 360;
    if (!canvas || source !== entry.sourceId || +page !== entry.pageIndex || !degrees) return false;
    const turned = turnCanvas(canvas, degrees);
    rememberThumbnail(entry, copyCanvas(turned));
    const paper = card.querySelector(".paper");
    const from = paper.getBoundingClientRect();
    this.show(card, turned);
    if (!reducedMotion()) {
      const to = paper.getBoundingClientRect();
      const spin = degrees === 270 ? 90 : -degrees;
      const scale = degrees % 180 ? from.width / to.height || 1 : 1;
      paper.animate([{ transform: `rotate(${spin}deg) scale(${scale})` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(.3,.7,.1,1)" });
    }
    return true;
  }

  async paint(card) {
    const entry = this.model.page(card.dataset.uid);
    if (!entry) return;
    const key = thumbKey(entry);
    const wanted = () => {
      if (!card.isConnected || card.dataset.key !== key) return false;
      const r = card.getBoundingClientRect(), view = this.scroller.getBoundingClientRect();
      return r.bottom > view.top - 500 && r.top < view.bottom + 500;
    };
    try {
      const canvas = await thumbnail(this.model, entry, wanted);
      if (card.dataset.key !== key) return;
      // Scrolled away before its turn: ask again when it comes back.
      if (!canvas) return this.observer.observe(card);
      this.show(card, copyCanvas(canvas));
    } catch (e) {
      console.warn("Thumbnail failed:", e);
      if (card.dataset.key !== key) return;
      const paper = card.querySelector(".paper");
      paper.classList.remove("loading");
      paper.replaceChildren(h("span.broken", {}, "Can't show this page"));
      this.hooks.failed?.(e);
    }
  }

  // ---------------- drag to reorder ----------------

  pointerDown(e, card) {
    if (e.button !== 0 || e.target.closest("button, .tick") || this.gesture) return;
    const touch = e.pointerType !== "mouse";
    const g = (this.gesture = { card, id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, lifted: false, dragging: false });
    this.suppressClick = false;

    const lift = () => {
      g.lifted = true;
      card.classList.add("lifted");
      navigator.vibrate?.(8);
    };
    if (touch) g.timer = setTimeout(lift, LONG_PRESS);

    const move = (ev) => {
      if (ev.pointerId !== g.id) return;
      g.lastX = ev.clientX;
      g.lastY = ev.clientY;
      const distance = Math.hypot(ev.clientX - g.x, ev.clientY - g.y);
      if (g.dragging) return this.dragTo(g);
      if (touch && !g.lifted && distance > 10) return finish(); // it's a scroll
      if ((touch && g.lifted && distance > 8) || (!touch && distance > 6)) this.startDrag(g);
    };
    const finish = () => {
      clearTimeout(g.timer);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
      card.classList.remove("lifted");
      this.gesture = null;
    };
    const up = (ev) => {
      if (ev.pointerId !== g.id) return;
      finish();
      if (g.dragging) this.drop(g);
      else if (g.lifted) this.toggle(card.dataset.uid); // held, not moved: select
      if (g.dragging || g.lifted) {
        this.suppressClick = true;
        setTimeout(() => { this.suppressClick = false; }, 50);
      }
    };
    const cancel = (ev) => {
      if (ev.pointerId !== g.id) return;
      finish();
      if (g.dragging) { this.endDragVisuals(g); g.ghost.remove(); this.render(); }
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
  }

  startDrag(g) {
    g.dragging = g.lifted = true;
    const { card } = g;
    const rect = card.getBoundingClientRect();
    const paper = card.querySelector(".paper");
    const source = paper.querySelector("canvas");
    const count = card.classList.contains("selected") ? this.selected.size : 1;
    g.ghost = h("div.drag-ghost", {}, source ? copyCanvas(source) : null, count > 1 ? h("span.badge", {}, String(count)) : null);
    const pr = paper.getBoundingClientRect();
    Object.assign(g.ghost.style, { left: `${pr.left}px`, top: `${pr.top}px`, width: `${pr.width}px`, height: `${pr.height}px` });
    g.origin = { x: g.x, y: g.y, height: rect.height };
    document.body.append(g.ghost);
    card.classList.add("placeholder");
    this.container.classList.add("reordering");

    const autoscroll = () => {
      if (!g.dragging) return;
      const box = this.scroller.getBoundingClientRect();
      const zone = Math.min(110, box.height / 4);
      const speed = g.lastY < box.top + zone ? -(box.top + zone - g.lastY) : g.lastY > box.bottom - zone ? g.lastY - (box.bottom - zone) : 0;
      if (speed) { this.scroller.scrollTop += Math.max(-18, Math.min(18, speed / 5)); this.retarget(g); }
      requestAnimationFrame(autoscroll);
    };
    requestAnimationFrame(autoscroll);
    this.dragTo(g);
  }

  dragTo(g) {
    g.ghost.style.transform = `translate(${g.lastX - g.origin.x}px, ${g.lastY - g.origin.y}px) scale(1.05) rotate(1.5deg)`;
    this.retarget(g);
  }

  retarget(g) {
    const over = document.elementFromPoint(g.lastX, g.lastY)?.closest(".card");
    if (!over || over === g.card || over.parentElement !== this.container || over.getAnimations().length) return;
    const r = over.getBoundingClientRect();
    const before = g.lastX < r.left + r.width / 2;
    if (before ? over.previousElementSibling === g.card : over.nextElementSibling === g.card) return;
    const rects = new Map(this.cards().map((c) => [c.dataset.uid, c.getBoundingClientRect()]));
    this.container.insertBefore(g.card, before ? over : over.nextElementSibling);
    this.flip(rects);
  }

  endDragVisuals(g) {
    g.dragging = false;
    g.card.classList.remove("placeholder");
    this.container.classList.remove("reordering");
  }

  drop(g) {
    const uid = g.card.dataset.uid;
    const target = g.card.querySelector(".paper").getBoundingClientRect();
    const ghost = g.ghost;
    ghost.style.transition = "transform .18s ease-out, left .18s ease-out, top .18s ease-out";
    Object.assign(ghost.style, { left: `${target.left}px`, top: `${target.top}px`, transform: "none" });
    setTimeout(() => ghost.remove(), 190);
    this.endDragVisuals(g);

    let order = this.cards().map((c) => c.dataset.uid);
    if (this.selected.has(uid) && this.selected.size > 1) {
      const group = this.model.pages.map((p) => p.uid).filter((id) => this.selected.has(id));
      const at = order.slice(0, order.indexOf(uid)).filter((id) => !this.selected.has(id)).length;
      order = order.filter((id) => !this.selected.has(id));
      order.splice(at, 0, ...group);
    }
    this.model.reorder(order);
    this.render();
  }
}

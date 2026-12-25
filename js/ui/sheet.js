// Bottom sheet on phones, side panel on wider screens.
import { h, nextFrame, isCompact } from "./dom.js";
import { icon } from "./icons.js";
import { pushLayer } from "./layers.js";

let current = null;

export function closeSheet() { current?.close(); }

/**
 * @param build (body, sheet) => void — fill the sheet; `sheet.close()` dismisses it.
 */
export function openSheet({ title, build, onClose, dialog = false }) {
  if (current) current.swap();
  const body = h("div.sheet-body");
  const titleEl = h("h2", {}, title);
  const sheet = { body, element: null, open: true, setTitle: (t) => { titleEl.textContent = t; } };
  const closeButton = h("button.icon-btn", { "aria-label": "Close", html: icon("close"), onclick: () => sheet.close() });
  const grip = h("div.sheet-grip", { "aria-hidden": "true" });
  const header = h("div.sheet-header", {}, titleEl, closeButton);
  const panel = h(`div.sheet${dialog ? ".dialog" : ""}`, { role: "dialog", "aria-modal": "true", "aria-label": title }, grip, header, body);
  const backdrop = h("div.sheet-backdrop", { onclick: () => sheet.close() });
  const root = h("div.sheet-layer", {}, backdrop, panel);
  sheet.element = panel;

  const dismiss = () => {
    if (!sheet.open) return;
    sheet.open = false;
    root.classList.remove("open");
    setTimeout(() => root.remove(), 320);
    if (current?.sheet === sheet) current = null;
    onClose?.();
  };
  let closeLayer = null;
  sheet.close = () => closeLayer?.();
  closeLayer = pushLayer(dismiss);
  current = { sheet, close: sheet.close, swap: () => sheet.close() };

  document.body.append(root);
  build(body, sheet);
  nextFrame().then(() => sheet.open && root.classList.add("open"));
  enableSwipeToClose(panel, [grip, header], sheet);
  return sheet;
}

function enableSwipeToClose(panel, handles, sheet) {
  for (const handle of handles) {
    handle.addEventListener("pointerdown", (e) => {
      if (!isCompact() || e.target.closest("button")) return;
      const startY = e.clientY, startTime = e.timeStamp;
      let dy = 0;
      handle.setPointerCapture(e.pointerId);
      panel.style.transition = "none";
      const move = (ev) => { dy = Math.max(0, ev.clientY - startY); panel.style.transform = `translateY(${dy}px)`; };
      const up = (ev) => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        panel.style.transition = "";
        panel.style.transform = "";
        const fast = dy / Math.max(1, ev.timeStamp - startTime) > 0.6;
        if (dy > 110 || (dy > 30 && fast)) sheet.close();
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    });
  }
}

/** Asks a question; resolves to the typed value (or true) and null if dismissed. */
export function ask({ title, message, input, confirm = "OK", danger = false }) {
  return new Promise((resolve) => {
    let result = null;
    openSheet({
      title,
      dialog: true,
      onClose: () => resolve(result),
      build(body, sheet) {
        const field = input ? h("input.input", { type: input.type || "text", value: input.value || "", placeholder: input.placeholder || "", autocomplete: "off" }) : null;
        const submit = (e) => {
          e.preventDefault();
          result = field ? field.value : true;
          sheet.close();
        };
        body.append(h("form", { onsubmit: submit },
          message ? h("p.hint", {}, message) : null,
          field,
          h(`button.btn.block.${danger ? "danger" : "accent"}`, { type: "submit" }, confirm)));
        field?.focus();
      },
    });
  });
}

import { h } from "./dom.js";
import { icon } from "./icons.js";

export function toast(message, { type = "default", duration, action, onAction } = {}) {
  const stack = document.getElementById("toasts");
  while (stack.children.length > 2) stack.firstChild.remove();
  const el = h(`div.toast.${type}`, { role: type === "error" ? "alert" : "status" });
  if (type === "success" || type === "error") el.append(h("span.toast-icon", { html: icon(type === "success" ? "check" : "close", 18) }));
  el.append(h("span.toast-text", {}, message));
  const leave = () => {
    el.classList.add("leaving");
    setTimeout(() => el.remove(), 220);
  };
  if (action) el.append(h("button.toast-action", { onclick: () => { leave(); onAction(); } }, action));
  stack.append(el);
  const timer = setTimeout(leave, duration ?? (action ? 6000 : type === "error" ? 5000 : 2800));
  return () => { clearTimeout(timer); leave(); };
}

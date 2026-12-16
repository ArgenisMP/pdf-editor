import { icon } from "./icons.js";

const stack = () => document.getElementById("toastStack");

export function toast(message, { type = "default", duration = 3200 } = {}) {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  const ic = type === "error" ? "close" : type === "success" ? "check" : "";
  el.innerHTML = `${ic ? icon(ic) : ""}<span>${message}</span>`;
  stack().appendChild(el);
  setTimeout(() => {
    el.classList.add("leaving");
    el.addEventListener("animationend", () => el.remove(), { once: true });
  }, duration);
}

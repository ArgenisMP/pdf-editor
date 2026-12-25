/** h("div.card#x", {onclick, title}, ...children) — children may be strings (inserted as text). */
export function h(tag, props = {}, ...children) {
  const [, name, rest] = tag.match(/^([a-z0-9-]*)(.*)$/i);
  const el = document.createElement(name || "div");
  for (const part of rest.match(/[.#][^.#]+/g) || []) {
    if (part[0] === ".") el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v; // trusted markup only (icons)
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
export const isCompact = () => matchMedia("(max-width: 820px), (pointer: coarse) and (max-height: 500px)").matches;

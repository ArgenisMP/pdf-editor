// Minimal FLIP (First-Last-Invert-Play) helper for reordering/removing DOM
// nodes with a smooth, physically-plausible transition instead of a jump cut.
export function flip(container, mutate, { duration = 240, easing = "cubic-bezier(0.65,0,0.35,1)" } = {}) {
  const children = Array.from(container.children).filter((el) => el.dataset && el.dataset.uid);
  const first = new Map();
  for (const el of children) first.set(el.dataset.uid, el.getBoundingClientRect());

  mutate();

  const after = Array.from(container.children).filter((el) => el.dataset && el.dataset.uid);
  for (const el of after) {
    const firstRect = first.get(el.dataset.uid);
    if (!firstRect) continue; // newly entering node - handled by its own enter animation
    const lastRect = el.getBoundingClientRect();
    const dx = firstRect.left - lastRect.left;
    const dy = firstRect.top - lastRect.top;
    if (!dx && !dy) continue;
    el.style.transition = "none";
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    // eslint-disable-next-line no-unused-expressions
    el.getBoundingClientRect(); // force reflow
    el.style.transition = `transform ${duration}ms ${easing}`;
    el.style.transform = "";
    el.addEventListener("transitionend", function cleanup() {
      el.style.transition = "";
      el.removeEventListener("transitionend", cleanup);
    });
  }
}

/** Removes a node with the CSS "leaving" exit animation, then actually detaches it. */
export function animateOut(el, className = "leaving") {
  return new Promise((resolve) => {
    el.classList.add(className);
    const done = () => { el.remove(); resolve(); };
    el.addEventListener("animationend", done, { once: true });
    setTimeout(done, 500); // safety net if animationend doesn't fire
  });
}

// A button that turns into a progress bar while its task runs, and a
// full-screen variant for work that has no button.
import { h } from "./dom.js";
import { toast } from "./toast.js";

export async function withButton(button, task, errorPrefix = "That didn't work") {
  if (button.classList.contains("busy")) return;
  const fill = h("span.btn-fill");
  button.append(fill);
  button.classList.add("busy");
  let shown = 0, target = 85;
  const tick = setInterval(() => { shown += (target - shown) * 0.08; fill.style.transform = `scaleX(${shown / 100})`; }, 80);
  const progress = (fraction) => { target = Math.max(shown, Math.min(96, fraction * 100)); };
  try {
    await new Promise((r) => setTimeout(r, 30)); // let the button repaint before heavy work
    return await task(progress);
  } catch (e) {
    console.error(e);
    toast(`${errorPrefix}: ${e.message}`, { type: "error" });
  } finally {
    clearInterval(tick);
    fill.remove();
    button.classList.remove("busy");
  }
}

export async function withOverlay(label, task, errorPrefix = "That didn't work") {
  const text = h("div.busy-label", {}, label);
  const overlay = h("div.busy-overlay", { role: "status" }, h("div.busy-card", {}, h("div.spinner"), text));
  document.body.append(overlay);
  try {
    await new Promise((r) => setTimeout(r, 30));
    return await task((t) => { text.textContent = t; });
  } catch (e) {
    console.error(e);
    toast(`${errorPrefix}: ${e.message}`, { type: "error" });
  } finally {
    overlay.remove();
  }
}

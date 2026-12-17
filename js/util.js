export function downloadBytes(bytes, filename, mime = "application/octet-stream") {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * Morphs a button into a progress indicator for the duration of an async task,
 * instead of just disabling it: a fill bar grows across the bottom edge,
 * creeping on its own for operations with no real progress signal, or driven
 * by the task itself via `setProgress(0-100)` when one exists (e.g. OCR).
 * Resolves/rejects with whatever the task does; always restores the button.
 */
export async function runWithProgress(button, task) {
  const fill = document.createElement("span");
  fill.className = "btn-progress-fill";
  button.appendChild(fill);
  button.disabled = true;
  button.classList.add("btn-progress");

  let current = 0;
  let target = 0;
  const tick = setInterval(() => {
    current += (target - current) * 0.12;
    fill.style.width = `${current}%`;
  }, 80);
  target = 82; // creeps toward this until real progress (or completion) overrides it

  const setProgress = (pct) => { target = Math.max(0, Math.min(96, pct)); };

  const cleanup = () => {
    clearInterval(tick);
    button.classList.remove("btn-progress");
    button.disabled = false;
    fill.remove();
  };

  try {
    const result = await task({ setProgress });
    target = 100;
    current = 100;
    fill.style.width = "100%";
    await new Promise((r) => setTimeout(r, 260));
    cleanup();
    return result;
  } catch (err) {
    cleanup();
    throw err;
  }
}

export function baseName(filename) {
  if (!filename) return "document";
  const noPath = filename.split(/[\\/]/).pop();
  const dot = noPath.lastIndexOf(".");
  return dot > 0 ? noPath.slice(0, dot) : noPath;
}

import { h } from "./dom.js";
import { native, nativeSave, nativeShare } from "./native.js";
import { toast } from "./toast.js";

/** Opens the system file picker; resolves with the chosen files (empty if cancelled). */
export function pickFiles({ accept, multiple = false, capture } = {}) {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", accept, multiple, capture, hidden: true });
    const done = (files) => { input.remove(); resolve(files); };
    input.addEventListener("change", () => done([...input.files]));
    input.addEventListener("cancel", () => done([]));
    document.body.append(input);
    input.click();
  });
}

export const isPdf = (file) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);
export const isImage = (file) => file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|heic)$/i.test(file.name);

export function download(bytes, name, type) {
  if (native) {
    return nativeSave(bytes, name, type).then(() => true, (e) => { toast(e.message, { type: "error" }); return false; });
  }
  const url = URL.createObjectURL(bytes instanceof Blob ? bytes : new Blob([bytes], { type }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

const asFile = (bytes, name, type) => new File([bytes], name, { type });

export function canShare(name = "a.pdf", type = "application/pdf") {
  if (native) return true;
  try { return !!navigator.canShare?.({ files: [asFile(new Uint8Array(1), name, type)] }); } catch { return false; }
}

/** Uses the phone's share menu; falls back to downloading. */
export async function share(bytes, name, type) {
  if (native) {
    await nativeShare(bytes, name, type);
    return "shared";
  }
  const file = asFile(bytes, name, type);
  try {
    await navigator.share({ files: [file], title: name });
    return "shared";
  } catch (e) {
    if (e.name === "AbortError") return "cancelled";
    download(bytes, name, type);
    return "downloaded";
  }
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function dataUrlBytes(url) {
  const binary = atob(url.slice(url.indexOf(",") + 1));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** Decodes any image the browser understands into a canvas, upright, no larger than `max` px. */
export async function imageToCanvas(file, max = 2400) {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => {
    throw new Error(`"${file.name}" isn't an image this browser can read.`);
  });
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = h("canvas", { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

export const baseName = (name) => name.split(/[\\/]/).pop().replace(/\.[^.]+$/, "") || "document";
export const safeName = (name) => name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "document";
export const formatSize = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);

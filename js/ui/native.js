// The bridge to the Android app. In a browser `native` is null and nothing here
// is used; inside the app, saving, sharing, scanning and "Open with" go through
// the phone itself.
export const native = globalThis.FolioNative || null;

const CHUNK = 384 * 1024; // a multiple of 3, so each piece is whole base64

/** Hands a file to the app piece by piece (one huge string can crash it). */
async function send(bytes, name, type) {
  const data = bytes instanceof Blob ? new Uint8Array(await bytes.arrayBuffer()) : typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const id = native.beginFile(name, type);
  for (let at = 0; at < data.length; at += CHUNK) {
    const piece = data.subarray(at, at + CHUNK);
    let binary = "";
    for (let i = 0; i < piece.length; i += 0x8000) binary += String.fromCharCode(...piece.subarray(i, i + 0x8000));
    if (!native.appendFile(id, btoa(binary))) throw new Error("The phone ran out of space.");
  }
  return id;
}

export async function nativeSave(bytes, name, type) {
  if (!native.saveFile(await send(bytes, name, type))) throw new Error("The file couldn't be saved.");
}

export async function nativeShare(bytes, name, type) {
  if (!native.shareFile(await send(bytes, name, type))) throw new Error("The file couldn't be shared.");
}

const fetched = async (list) => Promise.all(list.map(async ({ url, name, type }) => new File([await (await fetch(url)).blob()], name, { type })));

let scanning = null;

/**
 * The phone's own document scanner.
 * @returns page pictures, [] if cancelled, or null if this phone doesn't have it
 */
export function nativeScan() {
  if (!native?.scan) return Promise.resolve(null);
  return new Promise((resolve) => {
    scanning?.(null);
    scanning = resolve;
    native.scan();
  });
}

/** Files other apps have sent here ("Open with", "Share"). */
export async function takeIncoming() {
  if (!native) return [];
  return fetched(JSON.parse(native.takeIncoming() || "[]"));
}

/** Called by the app. */
export function listen({ incoming }) {
  if (!native) return;
  globalThis.folioNative = {
    incoming: async () => incoming(await takeIncoming()),
    scanned: async (json) => {
      const done = scanning;
      scanning = null;
      const result = JSON.parse(json);
      done?.(result.unavailable ? null : await fetched(result.files));
    },
  };
}

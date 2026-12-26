// Documents are kept on this device, so closing the app, the phone reclaiming
// memory, or opening something else never loses work. Each document is a small
// record (page order, rotations); the bytes of each source file are stored once.
const DB = "folio";
const MAX_DOCS = 8;
const MAX_BYTES = 200 * 1024 * 1024;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 3);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of ["session", "docs", "blobs", "drafts", "scans"]) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("Folio is open in another tab."));
  });
}

/** Runs `work(store)` in one transaction; `work` may return a function giving the result. */
async function transaction(stores, mode, work) {
  const db = await open();
  db.onversionchange = () => db.close();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let result;
      tx.oncomplete = () => resolve(result?.());
      tx.onerror = tx.onabort = () => reject(tx.error || new Error("Storage failed"));
      result = work((name) => tx.objectStore(name));
    });
  } finally {
    db.close();
  }
}

const request = (req) => () => req.result;

export const listDocs = () => transaction("docs", "readonly", (s) => request(s("docs").getAll()))
  .then((docs) => docs.sort((a, b) => b.updatedAt - a.updatedAt));

export async function saveDoc({ id, title, pages, sources }) {
  const stored = new Set(await transaction("blobs", "readonly", (s) => request(s("blobs").getAllKeys())));
  const size = sources.reduce((sum, s) => sum + s.bytes.length, 0);
  await transaction(["docs", "blobs"], "readwrite", (s) => {
    for (const source of sources) if (!stored.has(source.id)) s("blobs").put({ name: source.name, bytes: source.bytes }, source.id);
    s("docs").put({ id, title, pages, size, sourceIds: sources.map((x) => x.id), updatedAt: Date.now() }, id);
  });
  await tidy(id);
}

export async function loadDoc(id) {
  const doc = await transaction("docs", "readonly", (s) => request(s("docs").get(id)));
  if (!doc) return null;
  const blobs = await transaction("blobs", "readonly", (s) => {
    const requests = doc.sourceIds.map((key) => [key, s("blobs").get(key)]);
    return () => requests.map(([key, req]) => ({ id: key, ...req.result }));
  });
  if (blobs.some((b) => !b.bytes)) return null;
  return { id, title: doc.title, pages: doc.pages, sources: blobs };
}

export async function deleteDoc(id) {
  await transaction(["docs", "drafts"], "readwrite", (s) => { s("docs").delete(id); s("drafts").delete(id); });
  await tidy();
}

/** Forgets the oldest documents beyond the limits, then any bytes nothing refers to. */
async function tidy(current) {
  const docs = await listDocs();
  let bytes = 0;
  const keep = new Set();
  const drop = [];
  docs.sort((a, b) => (b.id === current) - (a.id === current) || b.updatedAt - a.updatedAt);
  for (const doc of docs) {
    bytes += doc.size;
    if (keep.size && (keep.size >= MAX_DOCS || bytes > MAX_BYTES)) drop.push(doc.id);
    else keep.add(doc.id);
  }
  const used = new Set(docs.filter((d) => keep.has(d.id)).flatMap((d) => d.sourceIds));
  await transaction(["docs", "blobs", "drafts"], "readwrite", (s) => {
    for (const id of drop) { s("docs").delete(id); s("drafts").delete(id); }
    const keys = s("blobs").getAllKeys();
    keys.onsuccess = () => keys.result.filter((k) => !used.has(k)).forEach((k) => s("blobs").delete(k));
  });
}

/** Things placed on a page but not yet written into it (`null` clears them). */
export const saveDraft = (id, draft) => transaction("drafts", "readwrite", (s) => { if (draft) s("drafts").put(draft, id); else s("drafts").delete(id); });
export const loadDraft = (id) => transaction("drafts", "readonly", (s) => request(s("drafts").get(id)));

// A scan in progress: each photo is written once, the choices about it often.
export const saveScanPhoto = (key, file) => transaction("scans", "readwrite", (s) => { s("scans").put(file, `photo:${key}`); });
export const saveScanState = (state) => transaction("scans", "readwrite", (s) => { s("scans").put(state, "state"); });
export const clearScan = () => transaction("scans", "readwrite", (s) => { s("scans").clear(); });

/** @returns the unfinished scan with its photos, or null */
export async function loadScan() {
  const state = await transaction("scans", "readonly", (s) => request(s("scans").get("state")));
  if (!state?.pages?.length) return null;
  const photos = await transaction("scans", "readonly", (s) => {
    const requests = state.pages.map((p) => s("scans").get(`photo:${p.key}`));
    return () => requests.map((r) => r.result);
  });
  const pages = state.pages.map((p, i) => ({ ...p, file: photos[i] })).filter((p) => p.file);
  return pages.length ? { ...state, pages } : null;
}

/** The single document kept by the first version of Folio. */
export const loadOldSession = () => transaction("session", "readonly", (s) => request(s("session").get("current")));
export const dropOldSession = () => transaction("session", "readwrite", (s) => { s("session").delete("current"); });

/**
 * Reserves a document for this tab, so two tabs can't overwrite each other.
 * Resolves to a release function, or null if another tab has it.
 */
export function claim(id) {
  if (!navigator.locks) return Promise.resolve(() => {});
  return new Promise((resolve) => {
    navigator.locks.request(`folio-doc-${id}`, { ifAvailable: true }, (lock) => {
      if (!lock) return resolve(null);
      return new Promise((release) => resolve(release));
    });
  });
}

// Keeps the working document on this device so closing the tab (or the phone
// reclaiming memory) doesn't lose work.
const DB = "folio";
const STORE = "session";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const saveSession = (data) => run("readwrite", (s) => s.put(data, "current"));
export const loadSession = () => run("readonly", (s) => s.get("current"));
export const clearSession = () => run("readwrite", (s) => s.delete("current"));

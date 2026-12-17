// Minimal service worker: precache the app shell so it loads and works
// offline after the first visit. Everything else (including the lazily-loaded
// OCR engine) is cached the first time it's actually fetched, so a visitor
// who never uses OCR doesn't pay for those ~7MB up front.
// Bump this on every deploy that changes any precached file. Changing this
// string is what makes the browser notice sw.js itself changed, install a
// new worker, and (via the "activate" handler below) throw out the old
// cache instead of quietly keeping serving it forever.
const CACHE_NAME = "folio-v2";

const PRECACHE_URLS = [
  "./",
  "index.html",
  "manifest.json",
  "css/tokens.css",
  "css/app.css",
  "js/app.js",
  "js/document-model.js",
  "js/page-grid.js",
  "js/page-editor.js",
  "js/pdf-engine.js",
  "js/content-tools.js",
  "js/recognize-convert.js",
  "js/word-convert.js",
  "js/ocr.js",
  "js/flip.js",
  "js/icons.js",
  "js/toast.js",
  "js/util.js",
  "js/zip-writer.js",
  "vendor/pdfjs/pdf.min.mjs",
  "vendor/pdfjs/pdf.worker.min.mjs",
  "vendor/pdf-lib/pdf-lib.esm.min.js",
  "icons/icon-192.png",
  "icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return; // don't intercept cross-origin requests

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      }).catch(() => cached);
    })
  );
});

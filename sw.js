// Offline support. The app shell is cached on install; the large extras (OCR,
// Word export, fonts) are cached the first time they're used.
// Bump CACHE_NAME whenever any cached file changes.
const CACHE_NAME = "folio-v10";
const SHARE_CACHE = "folio-shared";

const PRECACHE = [
  "./", "index.html", "manifest.json",
  "css/tokens.css", "css/app.css",
  "js/app.js",
  "js/core/assemble.js", "js/core/compress.js", "js/core/content.js", "js/core/draw.js", "js/core/images.js",
  "js/core/model.js", "js/core/ocr.js", "js/core/pdf.js", "js/core/replace.js", "js/core/stamp.js",
  "js/core/store.js", "js/core/tables.js", "js/core/textops.js", "js/core/watermark.js", "js/core/word.js", "js/core/zip.js",
  "js/scan/detect.js", "js/scan/engine.js", "js/scan/enhance.js", "js/scan/pdf.js", "js/scan/pixels.js", "js/scan/policy.js",
  "js/scan/kernel.js", "js/scan/rust.js", "js/scan/folio_scan.wasm",
  "js/scan/scanner.js", "js/scan/warp.js", "js/scan/worker.js",
  "js/tools/convert.js", "js/tools/document.js", "js/tools/open.js", "js/tools/save.js",
  "js/ui/busy.js", "js/ui/dom.js", "js/ui/files.js", "js/ui/grid.js", "js/ui/icons.js", "js/ui/layers.js", "js/ui/native.js",
  "js/ui/sheet.js", "js/ui/thumbs.js", "js/ui/toast.js",
  "js/viewer/bake.js", "js/viewer/sheets.js", "js/viewer/signature.js", "js/viewer/textedit.js", "js/viewer/viewer.js",
  "vendor/pdfjs/pdf.min.mjs", "vendor/pdfjs/pdf.worker.min.mjs",
  "vendor/pdf-lib/pdf-lib.esm.min.js",
  "vendor/docx/index.mjs",
  "vendor/fontkit/fontkit.umd.min.js",
  // Fonts and image decoders that ordinary PDFs rely on, so they open offline too.
  "vendor/pdfjs/standard_fonts/FoxitDingbats.pfb",
  "vendor/pdfjs/standard_fonts/FoxitFixed.pfb",
  "vendor/pdfjs/standard_fonts/FoxitFixedBold.pfb",
  "vendor/pdfjs/standard_fonts/FoxitFixedBoldItalic.pfb",
  "vendor/pdfjs/standard_fonts/FoxitFixedItalic.pfb",
  "vendor/pdfjs/standard_fonts/FoxitSerif.pfb",
  "vendor/pdfjs/standard_fonts/FoxitSerifBold.pfb",
  "vendor/pdfjs/standard_fonts/FoxitSerifBoldItalic.pfb",
  "vendor/pdfjs/standard_fonts/FoxitSerifItalic.pfb",
  "vendor/pdfjs/standard_fonts/FoxitSymbol.pfb",
  "vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf",
  "vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf",
  "vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf",
  "vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf",
  "vendor/pdfjs/wasm/jbig2.wasm",
  "vendor/pdfjs/wasm/openjpeg.wasm",
  "icons/favicon-32.png", "icons/icon-192.png", "icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Bypass the browser's HTTP cache, or a fresh version can be built from stale files.
    await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "reload" })));
    // The first version of Folio had no "update" button, so take over from it directly.
    if (await caches.has("folio-v3")) await self.skipWaiting();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "activate") self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== CACHE_NAME && name !== SHARE_CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

/** A PDF or picture sent to Folio from another app's share menu. */
async function receiveShare(request) {
  const form = await request.formData();
  const cache = await caches.open(SHARE_CACHE);
  let i = 0;
  for (const file of form.getAll("files")) {
    await cache.put(`shared-${Date.now()}-${i++}`, new Response(file, { headers: { "content-type": file.type, "x-name": encodeURIComponent(file.name) } }));
  }
  return Response.redirect("./index.html?shared=1", 303);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method === "POST" && url.pathname.endsWith("/share-target")) {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== "GET") return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request, { ignoreSearch: request.mode === "navigate" });
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && response.status === 200) cache.put(request, response.clone());
    return response;
  })());
});

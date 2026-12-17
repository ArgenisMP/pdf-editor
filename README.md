# Folio — a PDF editor that runs entirely in your browser

No install, no server, no account. Open `index.html` (or the GitHub Pages
link below) and it works — your PDF never leaves your device. Split, reorder,
sign, add text/images, edit text, remove watermarks, OCR, extract tables and
images, and convert to Word/JPG, all live: open a PDF and see every change —
reordering, deleting, rotating, editing — reflected immediately in a real
page-by-page preview, not a black-box "upload, wait, download."

## Using it

Open **index.html** directly in a modern browser (Chrome, Edge, Firefox,
Safari), or visit the GitHub Pages deployment of this repo. That's it —
nothing to build, no dependencies to install.

(Serve it over `http://` rather than opening the raw file if your browser
blocks ES module imports from `file://` — e.g. `python3 -m http.server` from
this folder, then open `http://localhost:8000`.)

It's a PWA: visit it once while online and a service worker caches the app
shell, so it keeps working with no connection after that (the OCR engine
caches itself the first time you actually use OCR, not on that first visit).
Most browsers offer "Add to Home Screen" / "Install" once you've opened it —
on supported ones there's also an **Install app** button in the top bar.

## How it's built

Plain HTML/CSS/JavaScript (ES modules, no build step, no bundler) plus a
handful of libraries vendored directly into `vendor/` so the whole app works
offline after the first load:

- **pdf.js** — renders pages to canvas, reads text positions (for search,
  table extraction, OCR skip-detection)
- **pdf-lib** — builds/edits the real PDF bytes (split, merge, rotate, draw
  text/images, embed fonts)
- **Tesseract.js** — real OCR via WebAssembly, lazy-loaded only when the OCR
  tool is used (~7MB, cached by the browser after first use)
- **docx** — generates real .docx files for the Word conversion
- a tiny hand-rolled ZIP writer, for "download several files at once"

```
index.html
css/            design tokens + component styles
js/
  document-model.js   the live working document: page order/rotation as a
                       lightweight manifest, not a PDF re-saved on every click
  page-grid.js         the animated page-thumbnail grid (drag-reorder, etc.)
  page-editor.js       the zoomed single-page view for sign/add text/add image
  content-tools.js     edit-text / remove-watermark (find text, cover + redraw)
  recognize-convert.js extract tables/images, convert to JPG
  word-convert.js       convert to Word
  ocr.js               Tesseract.js integration
  app.js               wires it all together
vendor/         the libraries above, as browser-ready files
legacy-java-backend/   the original server-based version (see below)
```

## Known limitations (and why)

PDF has no built-in concept of "a watermark" or "editable text" the way Word
does, so some of these are necessarily heuristic — true of every free PDF
editor, not just this one:

- **Edit text** finds a matching run of text and covers it with a new piece
  of text in the same spot, rather than truly rewriting the PDF's internal
  text objects. Works best on short runs stored as one piece in the PDF — text
  split across several kerned fragments may not be found. **The covered text
  is hidden, not deleted** — copying text from the page or searching the file
  can still turn up the original underneath, so don't rely on this to redact
  something sensitive before sharing the file.
- **Remove watermark (text)** has the same caveat as Edit text. **Remove
  watermark (image)** auto-detects an image repeated across pages and deletes
  it from the page outright - gone in every normal viewer - though it can't
  also strip the now-pointless instruction that used to draw it (same public-API
  ceiling as above), which a strict PDF validator may flag even though nothing
  renders from it.
- **Extract images** only pulls out embedded JPEGs — other encodings (raw
  bitmaps, JPEG2000) aren't decoded yet.
- **Extract tables** clusters text by whitespace gaps, with no awareness of
  ruling lines or merged cells — best on simple, clearly-gridded tables.
- **Convert to Word** re-flows text into paragraphs; it doesn't reproduce
  exact layout, columns, fonts or images.
- **Sign** is a visual stamp (drawn/uploaded image or typed name), not a
  cryptographic digital signature.
- **OCR** quality depends on scan quality, like any OCR engine.

## The legacy Java version

This started as a Spring Boot (Java) backend using Apache PDFBox — a few of
the above tools (edit text, watermark removal) could do *true* low-level
content-stream surgery there, rather than the cover-and-redraw approach this
browser version uses, because PDFBox exposes that directly. It's kept in
[`legacy-java-backend/`](./legacy-java-backend) for reference, but needs a
JVM, Maven and (for OCR) Tesseract installed to run — see that folder's own
README. The browser version above is the one meant for everyday use.

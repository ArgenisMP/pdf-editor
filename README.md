# Folio — a PDF editor for your phone

Sign, edit, scan, merge and convert PDFs in the browser. There is no server and
no account: **your files never leave your device**.

**Open it:** https://argenismp.github.io/pdf-editor/
Then use your browser's *Install app* / *Add to Home Screen* to keep it like any
other app. After the first visit it works without a connection.

## What it does

| | |
|---|---|
| **Pages** | Press and hold to drag pages into order. Select, rotate, copy, move, delete, extract. Merge PDFs and pictures, add blank pages. Split by ranges, every N pages, or selection. |
| **Edit** | Sign (draw, type or photograph your signature, saved for next time). Add text and images. Edit existing text. Draw, highlight, redact. Fill forms. Find & replace. |
| **Document** | Add or remove watermarks, page numbers, make a file smaller. |
| **Scan** | Finds the page in your photo, straightens it, removes shadows and colour casts. Color, Gray, B&W or Original; adjustable corners; many pages at once. OCR (English, Spanish) makes it searchable. |
| **Convert** | Word, JPG/PNG, plain text, tables to Excel or CSV, extract pictures. |

On a phone you can pinch to zoom a page, swipe between pages, and use the Back
button to close whatever is open.

Documents are kept on the device under **Recent** (up to 8), so closing the app,
or opening or sharing another file, doesn't lose or mix up your work. Delete them
there, especially on a shared phone.

## Android app

`android/` wraps these same screens in a native app: the phone's document
scanner (Google ML Kit), saving to **Downloads/Folio**, the system share sheet,
and "Open with Folio" for PDFs and pictures. Everything is inside the APK.

Google's scanner library adds the internet permission and may send Google
usage statistics; your documents stay on the phone.

To build it you need the Android SDK (platform 35) and a signing key of your own:

```sh
cd android
# keystore.properties: storeFile, storePassword, keyAlias, keyPassword
gradle assembleRelease    # app/build/outputs/apk/release/app-release.apk
```

Updates only install over the app if they're signed with the same key.

## Worth knowing

- **Scanning** works best with the whole page in the frame on a surface that
  contrasts with it. When unsure, the app shows you the corners to check. Curled
  or folded paper stays a bit bent. **Clean up scan** fixes pages already in a PDF.
- **Pictures you add** are only cropped and cleaned when a page is clearly in
  them. Others go in exactly as they are; tap **Scan it** if it was a document.
- **Edit text** removes the old words from the file and sets the new ones in a
  standard font sized to match, so the typeface can differ slightly. A few
  unusually built PDFs can only be painted over; the app says so when that
  happens.
- **Text on scans** is part of a picture, so it can only be covered, not erased.
  Run *Make searchable* first. To destroy something sensitive, use **Redact**.
- **Remove watermark** targets slanted, see-through or large pale text, and leaves
  the same words in paragraphs alone unless you ask.
- **Letters** beyond Western European (ł, ř, Greek, Cyrillic) are set in an
  embedded font. Other scripts, such as Chinese or Arabic, are added as pictures.
- **Very large files** (scans around 100 MB) may be more than a phone can hold.
- **Redact → Black out** turns that page into a picture, so nothing hidden can
  be recovered from it. *White out* only covers.
- **Sign** places a picture of your signature. It is not a certificate-based
  digital signature.
- **Locked PDFs** (password-protected or restricted) are opened as page
  pictures. *Make searchable* brings the text back.
- **Word** keeps the text, headings, bold, italic and pictures, not the exact
  layout. **Tables** are found by how text lines up, so check the result.
- **OCR** downloads its reader (about 7 MB) the first time you use it.

## For developers

Plain HTML, CSS and ES modules, plus one small WebAssembly file built from Rust.
The built file is committed, so running the app needs no build step. Serve the
folder and open it:

```sh
python3 -m http.server 8000
```

```
js/core/    PDF work: document model, export, text editing, OCR, converters
js/ui/      page grid, sheets, toasts, icons
js/viewer/  the full-screen page editor and signatures
js/scan/    the scanner: page detection, straightening, clean-up (in a worker)
android/    the Android app shell
rust/       page finding and clean-up in Rust (built into js/scan/folio_scan.wasm)
tests/      Rust against JavaScript, and scanning in a browser
js/tools/   the tool panels
js/app.js   wires it together
vendor/     pdf.js (compatibility build), pdf-lib, fontkit, Tesseract.js, docx
sw.js       offline support — bump CACHE_NAME when any cached file changes
```

### The Rust part

Page finding and clean-up run in Rust when the browser can, and in the
JavaScript in `js/scan/` when it can't (no SIMD, the file didn't load, or it ran
out of memory). **Both versions have to be changed together**; the comparison
test fails if they drift apart. Straightening is JavaScript only: Rust made it
no faster.

```sh
rustup target add wasm32-unknown-unknown   # once
rust/build.sh                              # rebuilds js/scan/folio_scan.wasm
node --test tests/parity.mjs tests/kernel.mjs
node tests/browser.js                      # needs Playwright and Chromium
node tests/bench.mjs                       # timings
```

`FOLIO_PHOTOS=<folder>` adds real photographs to the comparison (pairs of
`name.rgba` and `name.size` holding "width height"). Bump `CACHE_NAME` in
`sw.js` after rebuilding.

`legacy-java-backend/` is the first, server-based version, kept for reference.

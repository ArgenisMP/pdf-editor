# PDF Editor

A local, self-hosted PDF editor: a Java (Spring Boot) backend using Apache PDFBox,
Apache POI and Tesseract OCR, with a plain HTML/CSS/JS frontend. No cloud service,
no account, no data leaves your machine — everything runs on `localhost`.

## Tools

| Tool | Endpoint | Notes |
|---|---|---|
| Split | `POST /api/pdf/split` | Group pages with `pageSpec` like `1-3\|4,5\|6-end` |
| Merge | `POST /api/pdf/merge` | Multiple files, combined in upload order |
| Change page order | `POST /api/pdf/reorder` | `order=3,1,2,4` |
| Rotate / delete pages | `/api/pdf/rotate`, `/api/pdf/delete-pages` | bonus organize tools |
| Sign | `/api/pdf/sign/image`, `/api/pdf/sign/text` | visual stamp (image or typed name), not a cryptographic signature |
| Remove watermark | `/api/pdf/remove-watermark/text`, `/api/pdf/remove-watermark/auto-image` | heuristic: strips matching text, or an image repeated across pages |
| Add text / Add image | `/api/pdf/add-text`, `/api/pdf/add-image` | place at (x, y) in PDF points, bottom-left origin |
| Edit text (find & replace) | `/api/pdf/edit-text` | rewrites matching Tj/TJ string operators in place; see limitations below |
| OCR | `/api/pdf/ocr/text`, `/api/pdf/ocr/searchable` | Tesseract; real text is read directly, OCR only runs on pages without one |
| Extract table | `/api/pdf/extract-tables` | whitespace/gap clustering heuristic, CSV or XLSX |
| Extract images | `/api/pdf/extract-images` | every embedded raster image, as PNG |
| Convert to Word | `/api/pdf/to-word` | text re-flow into .docx, not layout-preserving |
| Convert to JPG | `/api/pdf/to-jpg` | renders each page at a given DPI |

## Running it

Requirements: JDK 17+, Maven, and Tesseract OCR installed on the host (only needed
for the two OCR tools — everything else works without it):

```bash
sudo apt-get install -y tesseract-ocr tesseract-ocr-eng   # Debian/Ubuntu
# brew install tesseract                                   # macOS
```

If Tesseract's trained-data files live somewhere other than
`/usr/share/tesseract-ocr/5/tessdata`, update `pdfeditor.tessdata-path` in
`src/main/resources/application.properties`.

Then:

```bash
mvn clean package -DskipTests
java -jar target/pdf-editor.jar
```

Open **http://localhost:8080** in a browser. The PDF preview pane uses the
browser's own built-in PDF viewer (Chrome, Edge and Firefox all have one), so no
third-party scripts are loaded — the whole app works completely offline.

## Deploying it online (e.g. to use from a phone)

A `Dockerfile` and `render.yaml` are included so this can be deployed with no local
setup, entirely from a browser, on [Render](https://render.com)'s free tier:

1. Go to **https://dashboard.render.com/**, sign up/log in (GitHub login is easiest).
2. **New +** → **Blueprint**, and pick this repo (`pdf-editor`). Render reads
   `render.yaml` and sets everything up automatically — plan, Docker build, health
   check. Click **Apply**.
   (No blueprint support, or want to do it by hand instead? **New +** → **Web
   Service** → pick the repo → Render auto-detects the `Dockerfile` → leave plan as
   **Free** → **Create Web Service**.)
3. Wait for the build to finish (several minutes the first time — it's compiling
   the whole thing from scratch). Render gives you a URL like
   `https://pdf-editor-xxxx.onrender.com` — open that on your phone.

Notes on the free tier: it spins down after inactivity, so the first request after
a while takes 30-60 seconds to wake back up; and `PDFEDITOR_MAX_FILE_SIZE` defaults
to 50MB (set lower in the service's environment variables if you hit memory limits
on very large PDFs — the free plan has 512MB RAM).

## Known limitations (and why)

PDF has no built-in concept of "a watermark" or "editable text" the way Word does,
so a few of these tools are necessarily heuristic — the same is true of every other
free PDF editor:

- **Edit text** rewrites the string(s) a single `Tj`/`TJ` operator shows. If the PDF
  generator split your phrase across several kerning-adjusted fragments, or the
  replacement needs a character the embedded (possibly subsetted) font doesn't have,
  that occurrence is left alone and counted as "skipped" rather than silently
  corrupted.
- **Remove watermark** either deletes text operators containing a given phrase, or
  auto-detects an image that repeats, byte-for-byte, across a chunk of pages and
  removes it. A watermark baked into a single flattened background image can't be
  separated from the content around it.
- **Convert to Word** extracts text page-by-page into paragraphs; it does not
  reproduce exact layout, columns, fonts or images.
- **Sign** is a visual stamp (drawn/uploaded image or typed name), not a
  cryptographic digital signature.
- **Extract tables** clusters text by whitespace gaps, with no awareness of ruling
  lines or merged cells — works best on simple, clearly-gridded tables.

## Project layout

```
src/main/java/com/pdfeditor/
  controller/   REST endpoints (PdfToolsController)
  service/      one class per tool (SplitService, OcrService, ...)
  util/         shared helpers (content-stream rewriting, zip, page-range parsing)
  config/       global exception handler
src/main/resources/
  static/       the frontend (index.html, css/, js/)
  application.properties
```

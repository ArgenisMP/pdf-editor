// A zoomed, single-page editing surface for click-to-place tools: add text,
// add an image, and sign. The page is rendered once to a canvas; placed items
// are plain positioned DOM nodes (so moving them is instant, no re-render)
// until "Apply", when they're baked into real PDF content via pdf-lib.
import { PDFLib, loadPdfLibDocument } from "./pdf-engine.js";
import { icon } from "./icons.js";
import { toast } from "./toast.js";
import { runWithProgress } from "./util.js";

const { StandardFonts, rgb, degrees } = PDFLib;

export class PageEditor {
  constructor(stageEl, drawerEl) {
    this.stageEl = stageEl;
    this.drawerEl = drawerEl;
    this.items = []; // { kind, el, x, y, w, h, data }
    this.viewport = null;
    this.scale = 1;
  }

  async open(model, uid, tool) {
    this.model = model;
    this.uid = uid;
    this.tool = tool;
    this.items = [];

    const { page, source } = model.sourceFor(uid);
    this.page = page;
    const pdfjsPage = await source.pdfjsDoc.getPage(page.pageIndex + 1);
    const rotation = (pdfjsPage.rotate + page.rotation) % 360;

    const maxHeight = this.stageEl.clientHeight - 48;
    const naturalViewport = pdfjsPage.getViewport({ scale: 1, rotation });
    const scale = Math.min((this.stageEl.clientWidth - 48) / naturalViewport.width, maxHeight / naturalViewport.height, 1.6);
    this.viewport = pdfjsPage.getViewport({ scale, rotation });
    this.scale = scale;

    this.stageEl.innerHTML = `
      <div class="editor-topbar">
        <button class="btn btn-ghost btn-sm" id="editorBack">${icon("close")}<span>Close</span></button>
      </div>
      <div class="editor-canvas-wrap" id="editorCanvasWrap"></div>
    `;
    const wrap = this.stageEl.querySelector("#editorCanvasWrap");
    wrap.style.width = `${this.viewport.width}px`;
    wrap.style.height = `${this.viewport.height}px`;

    const canvas = document.createElement("canvas");
    canvas.width = this.viewport.width;
    canvas.height = this.viewport.height;
    wrap.appendChild(canvas);
    await pdfjsPage.render({ canvasContext: canvas.getContext("2d"), viewport: this.viewport }).promise;

    this.wrap = wrap;
    this.canvas = canvas;

    this.stageEl.querySelector("#editorBack").addEventListener("click", () => this.hooks?.onClose?.());

    this.renderDrawer();
  }

  // ---------------- drawer (tool options) ----------------

  renderDrawer() {
    const t = this.tool;
    const title = { "add-text": "Add text", "add-image": "Add image", "sign-image": "Sign" }[t] || "Edit";
    this.drawerEl.classList.add("open");
    this.drawerEl.innerHTML = `
      <div class="drawer-header"><h2>${title}</h2></div>
      <div class="drawer-body" id="drawerBody"></div>
    `;
    const body = this.drawerEl.querySelector("#drawerBody");

    if (t === "add-text") this.renderAddTextForm(body);
    else if (t === "add-image") this.renderAddImageForm(body);
    else if (t === "sign-image") this.renderSignImageForm(body);

    const applyWrap = document.createElement("div");
    applyWrap.style.marginTop = "var(--sp-4)";
    applyWrap.innerHTML = `<button class="btn btn-accent" id="applyBtn" style="width:100%;justify-content:center">${icon("check")}<span>Apply to page</span></button>`;
    body.appendChild(applyWrap);
    body.querySelector("#applyBtn").addEventListener("click", () => this.apply());
  }

  renderAddTextForm(body) {
    body.insertAdjacentHTML("beforeend", `
      <p class="desc">Click anywhere on the page to place text, then drag it where you want.</p>
      <div class="field"><label>Text</label><textarea id="f_text" placeholder="Type here…"></textarea></div>
      <div class="field-row">
        <div class="field"><label>Size</label><input type="number" id="f_size" value="16" min="6" max="96"></div>
        <div class="field"><label>Color</label><input type="color" id="f_color" value="#1a1a1a"></div>
      </div>
    `);
    this.setPlacementHandler((x, y) => {
      const text = body.querySelector("#f_text").value || "Text";
      const size = Number(body.querySelector("#f_size").value) || 16;
      const color = body.querySelector("#f_color").value;
      this.addItem("text", x, y, { text, size, color });
    });
  }

  renderAddImageForm(body) {
    body.insertAdjacentHTML("beforeend", `
      <p class="desc">Choose an image, then click the page to place it.</p>
      <div class="field"><label>Image file</label><input type="file" id="f_image" accept="image/*"></div>
    `);
    const input = body.querySelector("#f_image");
    this.setPlacementHandler(async (x, y) => {
      const file = input.files[0];
      if (!file) { toast("Choose an image first.", { type: "error" }); return; }
      const dataUrl = await fileToDataUrl(file);
      const dims = await imageDimensions(dataUrl);
      const w = Math.min(220, dims.w);
      const h = w * (dims.h / dims.w);
      this.addItem("image", x, y, { dataUrl, mime: file.type }, w, h);
    });
  }

  renderSignImageForm(body) {
    body.insertAdjacentHTML("beforeend", `
      <p class="desc">Draw your signature, upload an image of it, or just type your name - then click
      the page to place whichever one you used.</p>
      <div class="field">
        <label>Draw</label>
        <canvas id="sigPad" style="width:100%;height:120px;display:block;border:1px solid var(--border);border-radius:var(--radius-sm);background:#fff;touch-action:none;cursor:crosshair"></canvas>
        <div style="margin-top:6px"><button class="btn btn-sm" id="sigClear">Clear</button></div>
      </div>
      <div class="field"><label>…or upload an image</label><input type="file" id="f_sig_image" accept="image/*"></div>
      <div class="field"><label>…or type your name</label><input type="text" id="f_sig_name" placeholder="Your name"></div>
      <div class="field" id="sigNameSizeField" style="display:none"><label>Size</label><input type="number" id="f_sig_name_size" value="28" min="10" max="72"></div>
    `);
    const nameInput = body.querySelector("#f_sig_name");
    const nameSizeField = body.querySelector("#sigNameSizeField");
    nameInput.addEventListener("input", () => { nameSizeField.style.display = nameInput.value.trim() ? "" : "none"; });
    const sigCanvas = body.querySelector("#sigPad");
    const sctx = sigCanvas.getContext("2d");

    // The canvas's CSS size (how big it's drawn on screen) and its backing
    // pixel buffer (its width/height attributes) are two different things.
    // Left default, the buffer stays 300x150 while the element is stretched
    // by CSS to whatever width the drawer actually has - so a pointer
    // position in CSS pixels (offsetX/Y) landed in the wrong spot on the
    // buffer, distorted by however far those two sizes were apart. A
    // ResizeObserver keeps the buffer matched to the real displayed size
    // (times devicePixelRatio, so strokes stay crisp on high-DPI screens),
    // and also catches the drawer's own open/resize transition instead of
    // racing it.
    const applyPenStyle = () => { sctx.lineWidth = 2.2; sctx.lineCap = "round"; sctx.lineJoin = "round"; sctx.strokeStyle = "#1a1a8c"; };
    const resizeObserver = new ResizeObserver(() => {
      const rect = sigCanvas.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const dpr = window.devicePixelRatio || 1;
      sigCanvas.width = Math.round(rect.width * dpr);
      sigCanvas.height = Math.round(rect.height * dpr);
      sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      applyPenStyle();
    });
    resizeObserver.observe(sigCanvas);

    let drawing = false, last = null;
    sigCanvas.addEventListener("pointerdown", (e) => {
      drawing = true;
      last = [e.offsetX, e.offsetY];
      try { sigCanvas.setPointerCapture(e.pointerId); } catch { /* unsupported in this context; drawing still works */ }
    });
    sigCanvas.addEventListener("pointermove", (e) => {
      if (!drawing) return;
      sctx.beginPath(); sctx.moveTo(...last); sctx.lineTo(e.offsetX, e.offsetY); sctx.stroke();
      last = [e.offsetX, e.offsetY];
    });
    sigCanvas.addEventListener("pointerup", () => { drawing = false; });
    sigCanvas.addEventListener("pointercancel", () => { drawing = false; });
    body.querySelector("#sigClear").addEventListener("click", () => sctx.clearRect(0, 0, sigCanvas.width, sigCanvas.height));

    const fileInput = body.querySelector("#f_sig_image");
    const hasInk = () => {
      const data = sctx.getImageData(0, 0, sigCanvas.width, sigCanvas.height).data;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 10) return true;
      return false;
    };
    this.setPlacementHandler(async (x, y) => {
      const typedName = nameInput.value.trim();
      if (typedName) {
        const size = Number(body.querySelector("#f_sig_name_size").value) || 28;
        this.addItem("text", x, y, { text: typedName, size, color: "#1a1a8c", italic: true });
        return;
      }
      let dataUrl, w = 180, h = 72;
      if (fileInput.files[0]) {
        dataUrl = await fileToDataUrl(fileInput.files[0]);
        const dims = await imageDimensions(dataUrl);
        w = Math.min(220, dims.w); h = w * (dims.h / dims.w);
      } else if (hasInk()) {
        dataUrl = sigCanvas.toDataURL("image/png");
      } else {
        toast("Draw, upload, or type a name first.", { type: "error" });
        return;
      }
      this.addItem("image", x, y, { dataUrl, mime: "image/png" }, w, h);
    });
  }

  setPlacementHandler(fn) {
    this.wrap.classList.add("crosshair");
    this.wrap.onclick = (e) => {
      if (e.target !== this.canvas) return;
      const rect = this.canvas.getBoundingClientRect();
      fn(e.clientX - rect.left, e.clientY - rect.top);
    };
  }

  // ---------------- placed items ----------------

  addItem(kind, x, y, data, w, h) {
    const el = document.createElement("div");
    el.className = "placed-item";
    if (kind === "text") {
      el.style.font = `${data.italic ? "italic " : ""}${data.size}px Helvetica, Arial, sans-serif`;
      el.style.color = data.color;
      el.style.whiteSpace = "pre";
      el.textContent = data.text;
      el.style.left = `${x}px`;
      el.style.top = `${y - data.size}px`;
    } else {
      const img = document.createElement("img");
      img.src = data.dataUrl;
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.pointerEvents = "none";
      el.appendChild(img);
      el.style.left = `${x - w / 2}px`;
      el.style.top = `${y - h / 2}px`;
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    }
    this.wrap.appendChild(el);
    const item = { kind, el, data, w, h };
    this.items.push(item);
    this.makeDraggable(item);
    el.classList.add("active");
  }

  makeDraggable(item) {
    item.el.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      const startX = e.clientX, startY = e.clientY;
      const startLeft = parseFloat(item.el.style.left), startTop = parseFloat(item.el.style.top);
      const move = (ev) => {
        item.el.style.left = `${startLeft + (ev.clientX - startX)}px`;
        item.el.style.top = `${startTop + (ev.clientY - startY)}px`;
      };
      const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up, { once: true });
    });
  }

  // ---------------- commit ----------------

  async apply() {
    if (!this.items.length) { toast("Place at least one item first.", { type: "error" }); return; }
    const btn = this.drawerEl.querySelector("#applyBtn");
    try {
      await runWithProgress(btn, async () => {
        const doc = await this.model.materialize([this.uid]);
        const pdfPage = doc.getPage(0);
        const helv = await doc.embedFont(StandardFonts.Helvetica);
        const helvItalic = await doc.embedFont(StandardFonts.HelveticaOblique);

        for (const item of this.items) {
          const left = parseFloat(item.el.style.left);
          const top = parseFloat(item.el.style.top);
          if (item.kind === "text") {
            const { x, y } = this.toPdfPoint(left, top + item.data.size);
            pdfPage.drawText(sanitize(item.data.text), {
              x, y,
              size: item.data.size / this.scale,
              font: item.data.italic ? helvItalic : helv,
              color: hexToRgb(item.data.color),
            });
          } else {
            const bytes = dataUrlToBytes(item.data.dataUrl);
            const image = item.data.mime === "image/png" || item.data.dataUrl.startsWith("data:image/png")
              ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
            const w = item.w / this.scale, h = item.h / this.scale;
            const { x, y } = this.toPdfPoint(left, top + item.h);
            pdfPage.drawImage(image, { x, y, width: w, height: h });
          }
        }

        await this.model.replacePageContent(this.uid, doc);
      });
      toast("Applied.", { type: "success" });
      this.hooks?.onClose?.();
    } catch (e) {
      console.error(e);
      toast(`Couldn't apply changes: ${e.message}`, { type: "error" });
    }
  }

  /** CSS pixel position within the rendered canvas -> PDF point space (bottom-left origin). */
  toPdfPoint(cssX, cssY) {
    const [x, y] = this.viewport.convertToPdfPoint(cssX, cssY);
    return { x, y };
  }
}

function sanitize(text) {
  return [...text].map((c) => (c.codePointAt(0) < 256 ? c : "?")).join("");
}

function hexToRgb(hex) {
  const n = parseInt(hex.replace("#", ""), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function imageDimensions(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.src = dataUrl;
  });
}

function dataUrlToBytes(dataUrl) {
  const base64 = dataUrl.split(",")[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

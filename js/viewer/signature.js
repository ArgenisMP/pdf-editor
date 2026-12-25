// Make a signature: draw it, type it, or photograph one on paper. Every route
// produces a tightly cropped transparent PNG that can be saved for next time.
import { h } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { openSheet } from "../ui/sheet.js";
import { toast } from "../ui/toast.js";
import { pickFiles, imageToCanvas } from "../ui/files.js";

const KEY = "folio.signatures";
const INKS = ["#141414", "#1d2a8c"];

const saved = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
const store = (list) => { try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 5))); } catch { /* storage full or blocked */ } };

function trim(canvas) {
  const { width, height } = canvas;
  const data = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 24) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  if (right < 0) return null;
  const pad = 6;
  left = Math.max(0, left - pad); top = Math.max(0, top - pad);
  right = Math.min(width - 1, right + pad); bottom = Math.min(height - 1, bottom + pad);
  const out = h("canvas", { width: right - left + 1, height: bottom - top + 1 });
  out.getContext("2d").drawImage(canvas, left, top, out.width, out.height, 0, 0, out.width, out.height);
  return { dataUrl: out.toDataURL("image/png"), width: out.width, height: out.height };
}

/** Turns paper transparent, judging each pixel against the brightness around it (copes with shadows). */
function removePaper(canvas) {
  const { width, height } = canvas;
  const small = h("canvas", { width: Math.max(1, width >> 5), height: Math.max(1, height >> 5) });
  small.getContext("2d").drawImage(canvas, 0, 0, small.width, small.height);
  const local = h("canvas", { width, height });
  const lctx = local.getContext("2d");
  lctx.imageSmoothingQuality = "high";
  lctx.drawImage(small, 0, 0, width, height);
  const ctx = canvas.getContext("2d");
  const image = ctx.getImageData(0, 0, width, height);
  const paper = lctx.getImageData(0, 0, width, height).data;
  const px = image.data;
  const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  for (let i = 0; i < px.length; i += 4) {
    const contrast = lum(paper, i) - lum(px, i);
    px[i + 3] = Math.max(0, Math.min(255, (contrast - 22) * 7));
    px[i] *= 0.6; px[i + 1] *= 0.6; px[i + 2] *= 0.7;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function typed(name, style, ink) {
  const canvas = h("canvas", { width: 1200, height: 260 });
  const ctx = canvas.getContext("2d");
  let size = 130;
  do { ctx.font = style.replace("SIZE", size); size -= 6; } while (ctx.measureText(name).width > 1140 && size > 40);
  ctx.fillStyle = ink;
  ctx.textBaseline = "middle";
  ctx.fillText(name, 30, 130);
  return trim(canvas);
}

const STYLES = [
  "SIZEpx 'Snell Roundhand', 'Dancing Script', 'Segoe Script', cursive",
  "italic SIZEpx Georgia, 'Times New Roman', serif",
  "italic 300 SIZEpx 'Helvetica Neue', Arial, sans-serif",
];

function drawingPad(getInk) {
  const canvas = h("canvas.sig-pad", { "aria-label": "Signature drawing area" });
  const ctx = canvas.getContext("2d");
  let strokes = [], current = null;
  const paint = () => {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = ctx.fillStyle = getInk();
    for (const s of strokes) {
      if (s.length === 1) { ctx.beginPath(); ctx.arc(s[0][0], s[0][1], 1.5, 0, Math.PI * 2); ctx.fill(); continue; }
      ctx.beginPath();
      ctx.moveTo(...s[0]);
      for (let i = 1; i < s.length - 1; i++) ctx.quadraticCurveTo(s[i][0], s[i][1], (s[i][0] + s[i + 1][0]) / 2, (s[i][1] + s[i + 1][1]) / 2);
      ctx.lineTo(...s[s.length - 1]);
      ctx.stroke();
    }
  };
  // Keep the pixel buffer the same size as the element on screen.
  new ResizeObserver(() => {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * dpr), ht = Math.round(canvas.clientHeight * dpr);
    if (w && ht && (canvas.width !== w || canvas.height !== ht)) { canvas.width = w; canvas.height = ht; paint(); }
  }).observe(canvas);
  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    // The sheet may still be sliding/scaling in; map into the element's own coordinates.
    return [(e.clientX - r.left) * (canvas.clientWidth / r.width), (e.clientY - r.top) * (canvas.clientHeight / r.height)];
  };
  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    current = [point(e)];
    strokes.push(current);
    paint();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!current) return;
    for (const ev of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) current.push(point(ev));
    paint();
  });
  const stop = () => { current = null; };
  canvas.addEventListener("pointerup", stop);
  canvas.addEventListener("pointercancel", stop);
  return {
    canvas,
    clear: () => { strokes = []; paint(); },
    repaint: paint,
    result: () => (strokes.length ? trim(canvas) : null),
  };
}

/** @param onPick ({dataUrl,width,height}) => void */
export function chooseSignature(onPick) {
  openSheet({
    title: "Sign",
    build(body, sheet) {
      let ink = INKS[0];
      let mode = "draw";
      let photo = null;
      let remember = true;
      const use = (signature, keep = remember) => {
        if (keep && !saved().includes(signature.dataUrl)) store([signature.dataUrl, ...saved()]);
        sheet.close();
        onPick(signature);
      };

      const gallery = h("div.sig-saved");
      const renderSaved = () => {
        const list = saved();
        gallery.hidden = !list.length;
        gallery.replaceChildren(...list.map((dataUrl) => h("div.sig-item", {},
          h("button.sig-use", { "aria-label": "Use saved signature", onclick: () => {
            const img = new Image();
            img.onload = () => use({ dataUrl, width: img.width, height: img.height }, false);
            img.src = dataUrl;
          } }, h("img", { src: dataUrl, alt: "Saved signature" })),
          h("button.sig-delete", { "aria-label": "Delete saved signature", html: icon("close", 14), onclick: () => { store(saved().filter((s) => s !== dataUrl)); renderSaved(); } }))));
      };

      const pad = drawingPad(() => ink);
      const name = h("input.input", { type: "text", placeholder: "Type your name", autocomplete: "name", oninput: () => renderStyles() });
      const styles = h("div.sig-styles");
      let chosenStyle = 0;
      const renderStyles = () => {
        const text = name.value.trim();
        styles.replaceChildren(...(text ? STYLES.map((style, i) => {
          const result = typed(text, style, ink);
          return h(`button.sig-style${i === chosenStyle ? ".on" : ""}`, { onclick: () => { chosenStyle = i; renderStyles(); } },
            h("img", { src: result?.dataUrl || "", alt: `Style ${i + 1}` }));
        }) : []));
      };
      const preview = h("div.sig-photo", {}, h("p.hint", {}, "Sign on white paper, then photograph it. The paper is removed automatically."));
      const choose = async (capture) => {
        const [file] = await pickFiles({ accept: "image/*", capture });
        if (!file) return;
        try {
          photo = trim(removePaper(await imageToCanvas(file, 1200)));
          if (!photo) throw new Error("No ink was found in that picture.");
          preview.replaceChildren(h("img", { src: photo.dataUrl, alt: "Your signature" }));
        } catch (e) {
          toast(e.message, { type: "error" });
        }
      };

      const panels = {
        draw: h("div", {}, pad.canvas, h("div.row.between", {}, inkPicker(), h("button.btn.sm", { onclick: () => pad.clear() }, "Clear"))),
        type: h("div", {}, name, styles, h("div.row", {}, inkPicker())),
        photo: h("div", {}, preview, h("div.row", {},
          h("button.btn", { onclick: () => choose("environment") }, "Take photo"),
          h("button.btn", { onclick: () => choose() }, "Choose image"))),
      };

      function inkPicker() {
        return h("div.swatches", {}, INKS.map((color) => h(`button.swatch${color === ink ? ".on" : ""}`, {
          "aria-label": color === INKS[0] ? "Black ink" : "Blue ink",
          "data-ink": color,
          style: `--swatch:${color}`,
          onclick: () => {
            ink = color;
            body.querySelectorAll("[data-ink]").forEach((s) => s.classList.toggle("on", s.dataset.ink === color));
            pad.repaint();
            renderStyles();
          },
        })));
      }

      const tabs = h("div.segmented", { role: "tablist" }, [["draw", "Draw"], ["type", "Type"], ["photo", "Photo"]].map(([key, label]) =>
        h(`button${key === mode ? ".on" : ""}`, { role: "tab", "data-tab": key, onclick: () => show(key) }, label)));
      const holder = h("div.sig-panel");
      function show(key) {
        mode = key;
        tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.tab === key));
        holder.replaceChildren(panels[key]);
      }

      const confirm = h("button.btn.accent.block", { onclick: () => {
        const result = mode === "draw" ? pad.result() : mode === "type" ? (name.value.trim() ? typed(name.value.trim(), STYLES[chosenStyle], ink) : null) : photo;
        if (!result) return toast(mode === "draw" ? "Draw your signature first." : mode === "type" ? "Type your name first." : "Add a photo first.", { type: "error" });
        use(result);
      } }, "Place signature");

      body.append(gallery, tabs, holder,
        h("label.check", {}, h("input", { type: "checkbox", checked: true, onchange: (e) => { remember = e.target.checked; } }), "Save on this device for next time"),
        confirm);
      renderSaved();
      show("draw");
    },
  });
}

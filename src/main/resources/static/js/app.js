(() => {
  "use strict";

  const TOOLS = [
    { group: "Organize", items: [
      { key: "split", label: "Split", icon: "✂️", endpoint: "/api/pdf/split",
        desc: "Split the PDF into separate files. Leave the field blank to get one file per page.",
        fields: [
          { name: "pageSpec", label: "Page groups (separate groups with | )", type: "text",
            placeholder: "1-3|4,5|6-end  (blank = one PDF per page)" },
        ] },
      { key: "merge", label: "Merge", icon: "🧩", endpoint: "/api/pdf/merge", multiFile: true,
        desc: "Combine two or more PDFs into one, in the order you add them. (Does not use the currently opened file.)",
        fields: [
          { name: "files", label: "PDF files to merge, in order", type: "multifile" },
        ] },
      { key: "reorder", label: "Change page order", icon: "🔀", endpoint: "/api/pdf/reorder",
        desc: "Reorder pages by listing their current (1-based) page numbers in the new order.",
        fields: [
          { name: "order", label: "New order", type: "text", required: true, placeholder: "e.g. 3,1,2,4" },
        ] },
      { key: "rotate", label: "Rotate pages", icon: "🔄", endpoint: "/api/pdf/rotate",
        desc: "Rotate the chosen pages clockwise.",
        fields: [
          { name: "pageSpec", label: "Pages (blank = all)", type: "text", placeholder: "e.g. 1,3-5" },
          { name: "degrees", label: "Rotate by", type: "select", options: ["90", "180", "270", "-90"], default: "90" },
        ] },
      { key: "delete-pages", label: "Delete pages", icon: "🗑️", endpoint: "/api/pdf/delete-pages",
        desc: "Remove the given pages from the document.",
        fields: [
          { name: "pageSpec", label: "Pages to delete", type: "text", required: true, placeholder: "e.g. 2,4-6" },
        ] },
    ]},
    { group: "Edit", items: [
      { key: "sign-image", label: "Sign (drawn/uploaded signature)", icon: "✍️", endpoint: "/api/pdf/sign/image",
        desc: "Stamp an image of your signature onto a page, at a position and size in PDF points (bottom-left origin).",
        fields: [
          { name: "page", label: "Page", type: "number", default: "1", required: true, min: "1" },
          { name: "x", label: "X", type: "number", default: "50", required: true },
          { name: "y", label: "Y", type: "number", default: "50", required: true },
          { name: "width", label: "Width", type: "number", default: "160", required: true },
          { name: "height", label: "Height", type: "number", default: "60", required: true },
          { name: "signature", label: "Signature image (PNG/JPG, ideally transparent background)", type: "file", accept: "image/*", required: true },
        ] },
      { key: "sign-text", label: "Sign (type your name)", icon: "✒️", endpoint: "/api/pdf/sign/text",
        desc: "Stamp a typed name onto a page in an italic font, as a lightweight signature.",
        fields: [
          { name: "page", label: "Page", type: "number", default: "1", required: true, min: "1" },
          { name: "x", label: "X", type: "number", default: "50", required: true },
          { name: "y", label: "Y", type: "number", default: "50", required: true },
          { name: "name", label: "Name to sign", type: "text", required: true },
          { name: "fontSize", label: "Font size", type: "number", default: "24" },
        ] },
      { key: "add-text", label: "Add text", icon: "🔤", endpoint: "/api/pdf/add-text",
        desc: "Add a new piece of text anywhere on a page.",
        fields: [
          { name: "page", label: "Page", type: "number", default: "1", required: true, min: "1" },
          { name: "x", label: "X", type: "number", default: "50", required: true },
          { name: "y", label: "Y", type: "number", default: "750", required: true },
          { name: "text", label: "Text", type: "textarea", required: true },
          { name: "fontSize", label: "Font size", type: "number", default: "12" },
          { name: "color", label: "Color", type: "color", default: "#000000" },
          { name: "bold", label: "Bold", type: "checkbox" },
          { name: "italic", label: "Italic", type: "checkbox" },
        ] },
      { key: "add-image", label: "Add image", icon: "🖼️", endpoint: "/api/pdf/add-image",
        desc: "Place an image anywhere on a page. Leave width/height blank to use the image's natural size (in points).",
        fields: [
          { name: "page", label: "Page", type: "number", default: "1", required: true, min: "1" },
          { name: "x", label: "X", type: "number", default: "50", required: true },
          { name: "y", label: "Y", type: "number", default: "400", required: true },
          { name: "width", label: "Width (optional)", type: "number" },
          { name: "height", label: "Height (optional)", type: "number" },
          { name: "image", label: "Image file", type: "file", accept: "image/*", required: true },
        ] },
      { key: "edit-text", label: "Edit text (find &amp; replace)", icon: "📝", endpoint: "/api/pdf/edit-text",
        desc: "Finds existing text in the PDF and replaces it in place. Works best on short runs of text " +
              "that are stored as a single piece in the PDF; text split across many kerning fragments, or a " +
              "replacement needing a character the embedded font doesn't have, may not be changeable.",
        fields: [
          { name: "pageSpec", label: "Pages (blank = all)", type: "text" },
          { name: "find", label: "Find", type: "text", required: true },
          { name: "replace", label: "Replace with", type: "text" },
          { name: "caseSensitive", label: "Case sensitive", type: "checkbox", default: true },
        ] },
      { key: "remove-watermark-text", label: "Remove watermark (by text)", icon: "💧", endpoint: "/api/pdf/remove-watermark/text",
        desc: "Removes every piece of text matching the given phrase from every page - the usual way a text watermark is added.",
        fields: [
          { name: "text", label: "Watermark text", type: "text", required: true },
        ] },
      { key: "remove-watermark-auto", label: "Remove watermark (repeated image, auto-detect)", icon: "💧", endpoint: "/api/pdf/remove-watermark/auto-image",
        desc: "Finds an image that repeats, byte-for-byte, across at least this fraction of pages, and removes it. " +
              "Use this when the watermark is a logo/stamp image rather than text.",
        fields: [
          { name: "minFraction", label: "Minimum fraction of pages (0-1)", type: "number", default: "0.5", step: "0.1" },
        ] },
    ]},
    { group: "Recognize", items: [
      { key: "ocr-text", label: "OCR &rarr; extract text", icon: "🔎", endpoint: "/api/pdf/ocr/text",
        desc: "Reads real text directly where the PDF has it, and runs Tesseract OCR on scanned/image-only pages. Downloads a .txt file.",
        fields: [
          { name: "language", label: "Language (Tesseract code)", type: "text", default: "eng" },
          { name: "dpi", label: "OCR render DPI", type: "number", default: "300" },
        ] },
      { key: "ocr-searchable", label: "OCR &rarr; make searchable PDF", icon: "🔎", endpoint: "/api/pdf/ocr/searchable",
        desc: "Adds an invisible, selectable text layer to scanned pages so you can search/select/copy text. Pages that already have text are left untouched.",
        fields: [
          { name: "language", label: "Language (Tesseract code)", type: "text", default: "eng" },
          { name: "dpi", label: "OCR render DPI", type: "number", default: "300" },
          { name: "minConfidence", label: "Minimum word confidence (0-100)", type: "number", default: "0" },
        ] },
      { key: "extract-tables", label: "Extract tables", icon: "📊", endpoint: "/api/pdf/extract-tables",
        desc: "Detects table-like text by clustering rows/columns from whitespace gaps. Works best on simple, gridded tables.",
        fields: [
          { name: "pageSpec", label: "Pages (blank = all)", type: "text" },
          { name: "format", label: "Output format", type: "select", options: ["xlsx", "csv"], default: "xlsx" },
        ] },
      { key: "extract-images", label: "Extract images", icon: "🖼️", endpoint: "/api/pdf/extract-images",
        desc: "Pulls every embedded raster image out of the PDF as PNG files.",
        fields: [] },
    ]},
    { group: "Convert", items: [
      { key: "to-word", label: "Convert to Word", icon: "📃", endpoint: "/api/pdf/to-word",
        desc: "Extracts the PDF's text into a .docx, page by page. This re-flows text rather than preserving exact " +
              "layout, fonts or images - good for text-heavy documents, less so for brochures/forms.",
        fields: [] },
      { key: "to-jpg", label: "Convert to JPG", icon: "🖼️", endpoint: "/api/pdf/to-jpg",
        desc: "Renders each page to a JPEG image at the given resolution.",
        fields: [
          { name: "dpi", label: "DPI", type: "number", default: "150" },
        ] },
    ]},
  ];

  const state = { file: null, fileName: null, info: null, blobUrl: null };

  const $ = (sel) => document.querySelector(sel);
  const toolNav = $("#toolNav");
  const toolPane = $("#toolPane");
  const previewFrame = $("#previewFrame");
  const previewMeta = $("#previewMeta");
  const fileStatus = $("#fileStatus");
  const toast = $("#toast");

  function showToast(message, isError) {
    toast.textContent = message;
    toast.className = "toast show" + (isError ? " error" : "");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => { toast.className = "toast"; }, 4000);
  }

  // ---------- file loading ----------

  async function loadFile(blob, name) {
    state.file = blob;
    state.fileName = name;
    if (state.blobUrl) URL.revokeObjectURL(state.blobUrl);
    state.blobUrl = URL.createObjectURL(blob);
    previewFrame.src = state.blobUrl;
    fileStatus.textContent = name;

    try {
      const formData = new FormData();
      formData.append("file", blob, name);
      const res = await fetch("/api/pdf/info", { method: "POST", body: formData });
      if (res.ok) {
        state.info = await res.json();
        const p = state.info.pages[0] || {};
        previewMeta.textContent = `${state.info.pageCount} page(s) · page 1: ${Math.round(p.width)} × ${Math.round(p.height)} pt`;
      } else {
        state.info = null;
        previewMeta.textContent = "";
      }
    } catch (e) {
      state.info = null;
    }
  }

  function requireFileLoaded() {
    if (!state.file) {
      showToast("Open a PDF first.", true);
      return false;
    }
    return true;
  }

  // ---------- sidebar wiring ----------

  $("#chooseFileBtn").addEventListener("click", () => $("#fileInput").click());
  $("#fileInput").addEventListener("change", (e) => {
    const f = e.target.files[0];
    if (f) loadFile(f, f.name);
  });

  const uploadBox = $("#uploadBox");
  ["dragover", "dragenter"].forEach((evt) =>
    uploadBox.addEventListener(evt, (e) => { e.preventDefault(); uploadBox.classList.add("dragover"); }));
  ["dragleave", "drop"].forEach((evt) =>
    uploadBox.addEventListener(evt, (e) => { e.preventDefault(); uploadBox.classList.remove("dragover"); }));
  uploadBox.addEventListener("drop", (e) => {
    const f = e.dataTransfer.files[0];
    if (f) loadFile(f, f.name);
  });

  // ---------- tool nav ----------

  let activeToolKey = null;

  TOOLS.forEach((group) => {
    const label = document.createElement("div");
    label.className = "tool-group-label";
    label.textContent = group.group;
    toolNav.appendChild(label);
    group.items.forEach((tool) => {
      const btn = document.createElement("button");
      btn.className = "tool-btn";
      btn.innerHTML = `<span class="icon">${tool.icon}</span><span>${tool.label}</span>`;
      btn.addEventListener("click", () => selectTool(tool, btn));
      toolNav.appendChild(btn);
    });
  });

  function selectTool(tool, btnEl) {
    document.querySelectorAll(".tool-btn").forEach((b) => b.classList.remove("active"));
    btnEl.classList.add("active");
    activeToolKey = tool.key;
    renderForm(tool);
  }

  // ---------- form rendering ----------

  function renderField(field) {
    const wrap = document.createElement("div");
    wrap.className = "field";

    if (field.type === "checkbox") {
      wrap.innerHTML = `
        <label class="checkbox-row">
          <input type="checkbox" name="${field.name}" ${field.default ? "checked" : ""}>
          ${field.label}
        </label>`;
      return wrap;
    }

    const label = document.createElement("label");
    label.textContent = field.label;
    label.setAttribute("for", "f_" + field.name);
    wrap.appendChild(label);

    if (field.type === "select") {
      const select = document.createElement("select");
      select.name = field.name;
      select.id = "f_" + field.name;
      field.options.forEach((opt) => {
        const o = document.createElement("option");
        o.value = opt;
        o.textContent = opt;
        if (opt === field.default) o.selected = true;
        select.appendChild(o);
      });
      wrap.appendChild(select);
    } else if (field.type === "textarea") {
      const ta = document.createElement("textarea");
      ta.name = field.name;
      ta.id = "f_" + field.name;
      if (field.default) ta.value = field.default;
      wrap.appendChild(ta);
    } else if (field.type === "file") {
      const input = document.createElement("input");
      input.type = "file";
      input.name = field.name;
      input.id = "f_" + field.name;
      if (field.accept) input.accept = field.accept;
      wrap.appendChild(input);
    } else if (field.type === "multifile") {
      const input = document.createElement("input");
      input.type = "file";
      input.name = field.name;
      input.id = "f_" + field.name;
      input.accept = "application/pdf";
      input.multiple = true;
      wrap.appendChild(input);
    } else if (field.type === "color") {
      const input = document.createElement("input");
      input.type = "color";
      input.name = field.name;
      input.id = "f_" + field.name;
      input.value = field.default || "#000000";
      input.style.width = "60px";
      input.style.padding = "2px";
      wrap.appendChild(input);
    } else {
      const input = document.createElement("input");
      input.type = field.type === "number" ? "number" : "text";
      input.name = field.name;
      input.id = "f_" + field.name;
      if (field.default !== undefined) input.value = field.default;
      if (field.placeholder) input.placeholder = field.placeholder;
      if (field.type === "number") { input.step = field.step || "any"; if (field.min) input.min = field.min; }
      wrap.appendChild(input);
    }
    return wrap;
  }

  function renderForm(tool) {
    toolPane.innerHTML = "";
    const container = document.createElement("div");
    container.className = "tool-form";
    container.innerHTML = `<h2>${tool.icon} ${tool.label}</h2><p class="desc">${tool.desc}</p>`;

    const form = document.createElement("form");
    tool.fields.forEach((f) => form.appendChild(renderField(f)));

    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.className = "btn btn-primary";
    submitBtn.textContent = "Apply";
    form.appendChild(submitBtn);

    const resultHolder = document.createElement("div");
    resultHolder.id = "resultHolder";

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      runTool(tool, form, submitBtn, resultHolder);
    });

    container.appendChild(form);
    container.appendChild(resultHolder);
    toolPane.appendChild(container);
  }

  // ---------- running a tool ----------

  async function runTool(tool, form, submitBtn, resultHolder) {
    if (!tool.multiFile && !requireFileLoaded()) return;

    const formData = new FormData();
    if (!tool.multiFile) {
      formData.append("file", state.file, state.fileName || "document.pdf");
    }

    for (const field of tool.fields) {
      const el = form.elements[field.name];
      if (!el) continue;
      if (field.type === "checkbox") {
        formData.append(field.name, el.checked);
      } else if (field.type === "file") {
        if (el.files[0]) formData.append(field.name, el.files[0]);
        else if (field.required) { showToast(`"${field.label}" is required.`, true); return; }
      } else if (field.type === "multifile") {
        if (!el.files.length) { showToast("Choose at least two PDF files to merge.", true); return; }
        for (const f of el.files) formData.append("files", f);
      } else {
        if (field.required && !el.value) { showToast(`"${field.label}" is required.`, true); return; }
        if (el.value !== "") formData.append(field.name, el.value);
      }
    }

    submitBtn.disabled = true;
    const originalLabel = submitBtn.textContent;
    submitBtn.innerHTML = `<span class="spinner"></span> Working…`;
    resultHolder.innerHTML = "";

    try {
      const res = await fetch(tool.endpoint, { method: "POST", body: formData });
      if (!res.ok) {
        let message = `Request failed (${res.status})`;
        try { message = (await res.json()).error || message; } catch (_) {}
        showResult(resultHolder, { error: message });
        return;
      }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") || "";
      const match = disposition.match(/filename="?([^";]+)"?/);
      const filename = match ? match[1] : "result";
      const contentType = res.headers.get("Content-Type") || blob.type;
      const extra = {};
      if (res.headers.get("X-Replaced-Count") !== null) {
        extra.replaced = res.headers.get("X-Replaced-Count");
        extra.skipped = res.headers.get("X-Skipped-Count");
      }
      showResult(resultHolder, { blob, filename, contentType, extra });
    } catch (e) {
      showResult(resultHolder, { error: e.message || String(e) });
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = originalLabel;
    }
  }

  function showResult(holder, result) {
    holder.innerHTML = "";
    const box = document.createElement("div");
    box.className = "result-box" + (result.error ? " error" : "");

    if (result.error) {
      box.innerHTML = `<div class="result-title">⚠️ Couldn't do that</div><div>${escapeHtml(result.error)}</div>`;
      holder.appendChild(box);
      showToast(result.error, true);
      return;
    }

    const isPdf = result.contentType && result.contentType.includes("pdf");
    let title = "✅ Done";
    if (result.extra && result.extra.replaced !== undefined) {
      title += ` — replaced ${result.extra.replaced}, skipped ${result.extra.skipped}`;
    }
    box.innerHTML = `<div class="result-title">${title}</div><div class="muted">${escapeHtml(result.filename)}</div>`;

    const actions = document.createElement("div");
    actions.className = "result-actions";

    const downloadUrl = URL.createObjectURL(result.blob);
    const downloadLink = document.createElement("a");
    downloadLink.href = downloadUrl;
    downloadLink.download = result.filename;
    downloadLink.className = "btn btn-primary";
    downloadLink.textContent = "Download";
    actions.appendChild(downloadLink);

    if (isPdf) {
      const previewBtn = document.createElement("button");
      previewBtn.className = "btn";
      previewBtn.type = "button";
      previewBtn.textContent = "Preview result";
      previewBtn.addEventListener("click", () => { previewFrame.src = downloadUrl; });
      actions.appendChild(previewBtn);

      const continueBtn = document.createElement("button");
      continueBtn.className = "btn";
      continueBtn.type = "button";
      continueBtn.textContent = "Continue editing this result";
      continueBtn.addEventListener("click", async () => {
        await loadFile(result.blob, result.filename);
        showToast("Now editing: " + result.filename);
      });
      actions.appendChild(continueBtn);
    }

    box.appendChild(actions);
    holder.appendChild(box);
    showToast("Done.");
  }

  function escapeHtml(s) {
    const div = document.createElement("div");
    div.textContent = s;
    return div.innerHTML;
  }
})();

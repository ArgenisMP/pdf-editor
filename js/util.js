export function downloadBytes(bytes, filename, mime = "application/octet-stream") {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function baseName(filename) {
  if (!filename) return "document";
  const noPath = filename.split(/[\\/]/).pop();
  const dot = noPath.lastIndexOf(".");
  return dot > 0 ? noPath.slice(0, dot) : noPath;
}

// Scans a page in a real browser: with Rust, with the Rust file blocked, and
// offline. Run: node tests/browser.js   (needs Playwright and Chromium)
const { chromium } = require("playwright");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const server = http.createServer((req, res) => {
  let file = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!file.startsWith(ROOT)) return res.writeHead(403).end();
  if (file.endsWith(path.sep)) file += "index.html";
  fs.readFile(file, (e, body) => (e ? res.writeHead(404).end() : res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" }).end(body)));
});

/** A 3000×4000 photo of a tilted printed sheet on a table. */
const makePhoto = (page) => page.evaluate(async () => {
  const c = document.createElement("canvas");
  c.width = 3000; c.height = 4000;
  const g = c.getContext("2d");
  g.fillStyle = "#5c442e"; g.fillRect(0, 0, 3000, 4000);
  g.translate(1500, 2000); g.rotate(0.08);
  g.fillStyle = "#e4e0d6"; g.fillRect(-1100, -1550, 2200, 3100);
  g.fillStyle = "#222228"; g.font = "70px sans-serif";
  for (let i = 0; i < 26; i++) g.fillText("The quick brown fox jumps over the lazy dog " + i, -950, -1350 + i * 105);
  const data = c.getContext("2d").getImageData(0, 0, 3000, 4000);
  for (let i = 0; i < data.data.length; i += 4) { const n = ((i * 2654435761) % 4294967296) / 4294967296 * 6 - 3; data.data[i] += n; data.data[i + 1] += n; data.data[i + 2] += n; }
  g.setTransform(1, 0, 0, 1, 0, 0); g.putImageData(data, 0, 0);
  return c.toDataURL("image/jpeg", 0.9).split(",")[1];
});

async function scan(page, photo) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click("#scanBig")]);
  await chooser.setFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: photo });
  await page.waitForFunction(() => {
    const spinner = document.querySelector(".scan-spinner"), save = document.querySelector(".scan-bar .btn");
    return spinner && spinner.hidden && save && !save.disabled;
  }, null, { timeout: 90000 });
  await page.click(".scan-bar .btn");
  await page.waitForSelector(".scanner", { state: "detached", timeout: 90000 });
  await page.waitForSelector(".card");
  await page.click("#save");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download" }).click()]);
  return fs.readFileSync(await download.path());
}

(async () => {
  await new Promise((done) => server.listen(0, done));
  const url = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch();
  let photo, failed = false;

  async function run(name, { block = false, offline = false }) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, acceptDownloads: true, serviceWorkers: offline ? "allow" : "block" });
    if (block) await context.route("**/folio_scan.wasm", (route) => route.abort());
    const page = await context.newPage();
    const errors = [], warnings = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.text().includes("using JavaScript instead")) warnings.push(m.text());
      else if (m.type() === "error" && !(block && m.text().includes("Failed to load resource"))) errors.push(m.text());
    });
    await page.goto(url);
    await page.waitForSelector("body.ready");
    photo ||= Buffer.from(await makePhoto(page), "base64");
    if (offline) {
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.waitForFunction(async () => !!(await caches.match("js/scan/folio_scan.wasm")), null, { timeout: 60000 });
      await context.setOffline(true);
      await page.reload();
      await page.waitForSelector("body.ready");
    }
    const start = Date.now();
    const pdf = await scan(page, photo).catch((e) => { errors.push(e.message); return Buffer.alloc(0); });
    const ok = pdf.subarray(0, 4).toString() === "%PDF" && !errors.length && (block ? warnings.length === 1 : warnings.length === 0);
    console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${pdf.length} bytes, ${Date.now() - start} ms, fell back: ${warnings.length > 0}${errors.length ? ", errors: " + errors.join(" | ") : ""}`);
    failed ||= !ok;
    await context.close();
  }

  await run("scan with Rust", {});
  await run("scan with the Rust file blocked", { block: true });
  await run("scan offline after one visit", { offline: true });
  await browser.close();
  server.close();
  process.exit(failed ? 1 : 0);
})();

// Рендер картинок через локальный Chrome (headless) → файлы в репозитории:
//   src/icons/<сайт>/ — favicon.svg/ico, apple-touch-icon.png, icon-*.png (из src/icons/favicon.svg в цвете сайта)
//   src/og/<сайт>/    — превью для соцсетей и мессенджеров 1200×630: по странице (раздел-slug.jpg), разделам и главной
//
// Запуск: node tools/render-images.mjs [--force] [--site=<id>]   (без --force пропускает уже готовые превью)
// Нужен Google Chrome. На сервере не запускается — картинки коммитятся вместе с контентом.

import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SECTIONS as DEFAULT_SECTIONS } from "../lib/content.mjs";
import { textureSvg, textureFor } from "../lib/textures.mjs";
import { Store } from "../lib/db.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FORCE = process.argv.includes("--force");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Chrome DevTools Protocol, минимум
async function openChrome() {
  const prof = await mkdtemp(join(tmpdir(), "render-"));
  const port = 9400 + Math.floor(Math.random() * 300);
  const proc = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
  let target;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(250);
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {}
  }
  if (!target) throw new Error("Chrome не запустился: " + CHROME);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); })
    .then((d) => { if (d.error) throw new Error(method + ": " + d.error.message); return d.result; });
  await send("Page.enable");
  return {
    /** HTML → картинка заданного размера */
    async shot(html, w, h, { format = "png", quality = 86, transparent = false } = {}) {
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
      await send("Emulation.setDefaultBackgroundColorOverride", transparent ? { color: { r: 0, g: 0, b: 0, a: 0 } } : {});
      const file = join(prof, "p.html");
      await writeFile(file, html);
      await send("Page.navigate", { url: "file://" + file });
      await sleep(700);
      const r = await send("Page.captureScreenshot", { format, ...(format === "jpeg" && { quality }), clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
      return Buffer.from(r.data, "base64");
    },
    async close() {
      ws.close(); proc.kill();
      await new Promise((r) => (proc.exitCode !== null ? r() : proc.once("exit", r)));
      await rm(prof, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    },
  };
}

/** ICO из PNG-кадров (PNG внутри ICO понимают все современные браузеры и Яндекс) */
function ico(pngs) {
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length;
  const dir = pngs.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0); e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(data.length, 8); e.writeUInt32LE(offset, 12);
    offset += data.length; return e;
  });
  return Buffer.concat([head, ...dir, ...pngs.map((p) => p.data)]);
}

// ---------- превью страницы
const ICON_TEMPLATE = await readFile(join(ROOT, "src/icons/favicon.svg"), "utf8");
function ogHtml({ kind, chip, title, sub, accent, domain, ICON_SVG }) {
  const size = title.length > 70 ? 54 : title.length > 45 ? 62 : 72;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:1200px;height:630px;overflow:hidden;font-family:-apple-system,"Segoe UI",Roboto,sans-serif}
  .bg{position:absolute;inset:0}.bg svg{width:100%;height:100%;display:block}
  .fade{position:absolute;inset:0;background:linear-gradient(100deg,rgba(250,248,244,.97) 0%,rgba(250,248,244,.93) 52%,rgba(250,248,244,.35) 82%,rgba(250,248,244,.1) 100%)}
  .box{position:absolute;left:72px;top:64px;right:250px;bottom:64px;display:flex;flex-direction:column}
  .chip{align-self:flex-start;font-size:24px;font-weight:600;color:${accent};background:#fff;border-radius:999px;padding:8px 20px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
  h1{margin:28px 0 0;font-size:${size}px;line-height:1.08;letter-spacing:-.02em;color:#1f1b17}
  p{margin:18px 0 0;font-size:28px;line-height:1.35;color:#4a443d}
  .brand{margin-top:auto;display:flex;align-items:center;gap:16px;font-size:28px;font-weight:700;color:#2b2622}
  .brand svg{width:52px;height:52px}
  .bar{position:absolute;left:0;right:0;bottom:0;height:10px;background:${accent}}
  </style></head><body>
  <div class="bg">${textureSvg(kind, { w: 1200, h: 630 })}</div><div class="fade"></div>
  <div class="box">${chip ? `<span class="chip">${esc(chip)}</span>` : ""}<h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ""}
  <div class="brand">${ICON_SVG}<span>${esc(domain)}</span></div></div><div class="bar"></div>
  </body></html>`;
}

const store = new Store();
const only = process.argv.find((a) => a.startsWith("--site="))?.slice(7);
const sites = store.listSites({ all: true }).filter((x) => !only || x.id === only);
const chrome = await openChrome();
try {
  for (const site of sites) {
    const accent = site.accent || "#ea580c";
    const ICON_SVG = ICON_TEMPLATE.replace(/#ea580c/g, accent);
    const iconDir = join(ROOT, "src/icons", site.id);
    await mkdir(iconDir, { recursive: true });
    await writeFile(join(iconDir, "favicon.svg"), ICON_SVG);
    const iconHtml = (s) => `<html><body style="margin:0"><div style="width:${s}px;height:${s}px">${ICON_SVG.replace("<svg ", `<svg width="${s}" height="${s}" `)}</div></body></html>`;
    const png = async (s) => chrome.shot(iconHtml(s), s, s, { transparent: true });
    await writeFile(join(iconDir, "favicon.ico"), ico([{ size: 16, data: await png(16) }, { size: 32, data: await png(32) }, { size: 48, data: await png(48) }]));
    for (const [name, s] of [["apple-touch-icon.png", 180], ["icon-192.png", 192], ["icon-512.png", 512], ["icon-120.png", 120]]) await writeFile(join(iconDir, name), await png(s));

    const dir = join(ROOT, "src/og", site.id);
    await mkdir(dir, { recursive: true });
    const base = { accent, domain: site.domain, ICON_SVG };
    const jobs = [{ ...base, file: "default.jpg", kind: site.texture || "plaster", chip: "Москва · Петербург · Нижний Новгород · Казань", title: site.shortTitle, sub: "Каталог мастеров и ИИ-подбор исполнителя под вашу задачу" }];
    const svc = store.siteMeta(site.id).serviceByKey;
    const articles = store.listArticles(site.id, { withDrafts: true });
    for (const [id, s] of Object.entries(site.sections || DEFAULT_SECTIONS)) {
      const pages = articles.filter((p) => p.section === id);
      if (!pages.length) continue;
      jobs.push({ ...base, file: `${id}.jpg`, kind: s.texture || site.texture || "plaster", chip: s.name, title: s.title, sub: s.lead.length < 110 ? s.lead : "" });
      for (const p of pages) jobs.push({ ...base, file: `${id}-${p.slug}.jpg`, kind: textureFor(p, svc), chip: s.name, title: p.h1 || p.title });
    }
    let made = 0;
    for (const j of jobs) {
      const f = join(dir, j.file);
      if (!FORCE && existsSync(f)) continue;
      await writeFile(f, await chrome.shot(ogHtml(j), 1200, 630, { format: "jpeg" }));
      made++;
    }
    console.log(`✓ ${site.id}: иконки, превью ${made} новых из ${jobs.length}`);
  }
} finally {
  await chrome.close();
}

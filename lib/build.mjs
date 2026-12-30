// Рендер публичных страниц сайта из базы → набор файлов в памяти (путь → содержимое).
// Сервер держит его в кэше и сбрасывает при любом изменении данных — сборки и деплоя для правок не нужно.
// exportStatic() пишет то же самое на диск (статическая копия для GitHub Pages).

import { SECTIONS as DEFAULT_SECTIONS } from "./content.mjs";
import { buildContent, sectionNav } from "./pages.mjs";
import { buildGeo, CITY_SEO } from "./geo.mjs";
import { readdirSync } from "node:fs";
import { readFile, writeFile, mkdir, rm, cp, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { textureSvg, KINDS } from "./textures.mjs";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { ROOT, PHOTOS_DIR } from "./db.mjs";
import { esc, rub, years, plural, phoneDigits } from "./util.mjs";

const path = (p) => fileURLToPath(new URL(p, ROOT));
const jsonForScript = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
const hue = (id) => ([...String(id)].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) * 47) % 360;
const initials = (name) => name.replace(/[«»"]/g, "").split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
const isUrl = (s) => /^https?:\/\//.test(s);
const photoUrl = (photo, root) => (isUrl(photo) ? photo : root + "photos/" + photo);

function avatar(c, root, cls = "") {
  if (c.photo) return `<img class="avatar ${cls}" src="${esc(photoUrl(c.photo, root))}" alt="${esc(c.name)}" loading="lazy">`;
  return `<div class="avatar ${cls}" style="background:hsl(${hue(c.id)} 55% 48%)" aria-hidden="true">${esc(initials(c.name))}</div>`;
}

/**
 * Где работает мастер, по городам: целый город и целые округа — одной меткой.
 * → [{city, name, labels: ["ЦАО", "Строгино", …], all: true|false}]
 */
function coverByCity(cover, m, refLabel) {
  const set = new Set(cover);
  const out = [];
  for (const city of m.cities) {
    const ids = m.cityAreas[city.id].filter((id) => set.has(id));
    if (!ids.length) continue;
    if (ids.length === m.cityAreas[city.id].length) { out.push({ city: city.id, name: city.name, labels: [refLabel(city.id)], all: true }); continue; }
    const left = new Set(ids), labels = [];
    for (const g of m.groups.filter((g) => g.city === city.id)) {
      const gi = m.groupAreas[g.id];
      if (gi.length && gi.every((id) => left.has(id))) { labels.push(g.short); gi.forEach((id) => left.delete(id)); }
    }
    for (const id of left) labels.push(m.areaById[id].name);
    out.push({ city: city.id, name: city.name, labels, all: false });
  }
  return out;
}

const GEO_CITIES = Object.entries(CITY_SEO).map(([id, c]) => ({ id, ...c }));

/** Оттенки акцентного цвета сайта: основной, тёмный (наведение, ссылки), светлый (фоны) */
function accentVars(hex = "#ea580c") {
  const n = parseInt(hex.slice(1), 16), rgb = [n >> 16, (n >> 8) & 255, n & 255];
  const mix = (t, k) => "#" + rgb.map((c) => Math.round(c + (t - c) * k).toString(16).padStart(2, "0")).join("");
  return `--accent:${hex};--accent-dark:${mix(0, 0.18)};--accent-soft:${mix(255, 0.92)}`;
}

const DEFAULT_WORDS = { one: "мастер", acc: "мастера", many: "мастеров", pl: "мастера", dat: "мастерам", Pl: "Мастера" };

function makePage(config, nav = [], { BASE_URL, ogNames = new Set(), geoUrls = {} } = {}) {
  const catalogLabel = config.catalogLabel || config.words?.Pl || "Мастера";
  const accent = config.accent && config.accent !== "#ea580c" ? `\n<style>:root{${accentVars(config.accent)}}</style>` : "";
  return function page({ title, description, canonical, root, head = "", body, scripts = "", noindex = false, footerExtra = "", ogType = "website", ogImage = "default", city = "", geoService = "" }) {
    const og = `${BASE_URL}/og/${ogNames.has(ogImage) ? ogImage : "default"}.jpg`;
    return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">${noindex ? '\n<meta name="robots" content="noindex, nofollow">' : ""}
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="${ogType}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:locale" content="ru_RU">
<meta property="og:site_name" content="${esc(config.shortTitle)}">
<meta property="og:image" content="${esc(og)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="${root}favicon.ico" sizes="any">
<link rel="icon" href="${root}favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="${root}apple-touch-icon.png">
<link rel="manifest" href="${root}manifest.webmanifest">
<meta name="theme-color" content="#2b2622">
<link rel="stylesheet" href="${root}assets/style.css">${accent}
${head}
</head>
<body data-root="${root}"${city ? ` data-city="${city}"` : ""}${geoService ? ` data-geo-service="${esc(geoService)}"` : ""}>
<header class="header">
  <div class="container header-inner">
    <a class="logo" href="${root}"><img src="${root}favicon.svg" alt="" width="28" height="28">${esc(config.shortTitle)}</a>
    <div class="geo-pick" id="geoPick">
      <button type="button" class="geo-btn" id="geoBtn" aria-haspopup="listbox" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/></svg><span id="geoName">${city ? esc(CITY_SEO[city].name) : "Город"}</span></button>
      <ul class="geo-menu" id="geoMenu" role="listbox" hidden>${GEO_CITIES.map((c) => `<li role="option" data-id="${c.id}" aria-selected="${c.id === city}"><a href="${root}${c.slug}/${geoService && geoUrls[geoService] ? geoUrls[geoService] + "/" : ""}">${esc(c.name)}</a></li>`).join("")}</ul>
    </div>
    ${nav.length ? `<nav class="header-nav" aria-label="Разделы"><a href="${root}">${esc(catalogLabel)}</a>${nav.map((n) => `<a href="${root}${n.id}/">${esc(n.name)}</a>`).join("")}</nav>` : `<span class="header-note">${esc(config.cities)}</span>`}
  </div>
</header>
${body}
<footer class="footer">
  <div class="container">
    <p>Цены ориентировочные — точную стоимость ${(config.words || DEFAULT_WORDS).one} называет после осмотра.</p>
    <p class="muted">Районы и станции метро: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> (ODbL).</p>${footerExtra}
  </div>
</footer>
<script>window.GEO_CITIES = ${jsonForScript(GEO_CITIES)};</script>
<script src="${root}assets/geo.js"></script>
${scripts}
</body>
</html>
`;
  };
}

/**
 * Все публичные файлы сайта: Map<путь, string|Buffer>. Общие файлы (стили, скрипты, фактуры, фото, иконки, превью)
 * сюда не входят — сервер отдаёт их напрямую (sharedFile), экспорт копирует сам.
 * @param {import("./db.mjs").Store} store
 * @param {string} siteId
 * @param {{staticOnly?: boolean, baseUrl?: string}} opts  staticOnly — без админки и редактирования (GitHub Pages)
 */
export async function renderSite(store, siteId, opts = {}) {
  const site = store.getSite(siteId);
  if (!site) throw new Error("Нет сайта " + siteId);
  const files = new Map();
  const vfs = { write: (p, data) => files.set(p.replace(/^\/+/, ""), data) };
  const stats = await buildInto(store, site, vfs, opts);
  return { files, stats };
}

// ------------------------------------------------------------------ общие файлы всех сайтов
const SHARED_ASSETS = ["style.css", "app.js", "calcs.js", "geo.js", "chat.js"];
const ICONS = ["favicon.ico", "favicon.svg", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-120.png"];
const texCache = new Map();
/**
 * Общий файл по адресу (для сервера): {file} — путь на диске, {data} — содержимое, null — не общий.
 * Иконки и превью — свои у каждого сайта (src/icons/<сайт>/, src/og/<сайт>/), иначе общие.
 */
export function sharedFile(siteId, p) {
  let m;
  if ((m = /^\/assets\/([\w.-]+)$/.exec(p)) && SHARED_ASSETS.includes(m[1])) return { file: path("src/" + m[1]) };
  if ((m = /^\/assets\/tex\/(\w+)\.svg$/.exec(p)) && KINDS[m[1]]) {
    if (!texCache.has(m[1])) texCache.set(m[1], textureSvg(m[1], { w: 1200, h: 520 }));
    return { data: texCache.get(m[1]), ext: ".svg" };
  }
  if ((m = /^\/panel\/([\w.-]+)$/.exec(p))) return { file: path("src/panel/" + m[1]) };
  if ((m = /^\/photos\/([\w.-]+)$/.exec(p))) return { file: join(PHOTOS_DIR, m[1]) };
  if ((m = /^\/og\/([\w.-]+\.jpg)$/.exec(p))) return { file: path(`src/og/${siteId}/${m[1]}`) };
  if ((m = /^\/([\w.-]+)$/.exec(p)) && ICONS.includes(m[1])) {
    const own = path(`src/icons/${siteId}/${m[1]}`);
    return { file: existsSync(own) ? own : path("src/icons/" + m[1]) };
  }
  return null;
}

/** Статическая копия сайта на диск (dist/): страницы + общие файлы */
export async function exportStatic(store, siteId, { staticOnly = true, baseUrl, quiet = false } = {}) {
  const OUT = path(`dist.tmp-${process.pid}-${Date.now()}`);
  try {
    const { files, stats } = await renderSite(store, siteId, { staticOnly, baseUrl });
    for (const [p, data] of files) { await mkdir(dirname(join(OUT, p)), { recursive: true }); await writeFile(join(OUT, p), data); }
    await mkdir(join(OUT, "assets/tex"), { recursive: true });
    for (const f of SHARED_ASSETS) if (f !== "chat.js" || !staticOnly) await cp(path("src/" + f), join(OUT, "assets", f));
    for (const k of Object.keys(KINDS)) await writeFile(join(OUT, "assets/tex", k + ".svg"), textureSvg(k, { w: 1200, h: 520 }));
    for (const f of ICONS) { const own = path(`src/icons/${siteId}/${f}`); await cp(existsSync(own) ? own : path("src/icons/" + f), join(OUT, f)); }
    if (existsSync(path(`src/og/${siteId}`))) await cp(path(`src/og/${siteId}`), join(OUT, "og"), { recursive: true });
    if (!staticOnly) await cp(path("src/panel"), join(OUT, "panel"), { recursive: true });
    await mkdir(join(OUT, "photos"), { recursive: true });
    for (const ph of stats.photos) if (existsSync(join(PHOTOS_DIR, ph))) await cp(join(PHOTOS_DIR, ph), join(OUT, "photos", ph));
    await writeFile(join(OUT, ".nojekyll"), "");
    const DIST = path("dist"), OLD = path(`dist.old-${process.pid}-${Date.now()}`);
    if (existsSync(DIST)) await rename(DIST, OLD);
    await rename(OUT, DIST);
    await rm(OLD, { recursive: true, force: true });
    if (!quiet) console.log(`✓ ${siteId}: ${stats.contractors} мастеров, ${files.size} страниц → dist/${staticOnly ? " (статическая версия)" : ""}`);
    return stats;
  } finally {
    await rm(OUT, { recursive: true, force: true });
  }
}

async function buildInto(store, site, out, { staticOnly = false, baseUrl, drafts = process.env.CONTENT_DRAFTS === "1" }) {
  const config = { ...site, cities: "Москва · Санкт-Петербург · Нижний Новгород · Казань" };
  const W = config.words = { ...DEFAULT_WORDS, ...(site.words || {}) };
  const BASE_URL = (baseUrl || site.baseUrl).replace(/\/$/, "");
  const BASE_PATH = new URL(BASE_URL).pathname.replace(/\/?$/, "/");
  const m = store.siteMeta(site.id);
  const { services, cities, groups, areas, metro, serviceByKey } = m;
  const contentPages = [];
  const sections = site.sections || DEFAULT_SECTIONS;
  contentPages.push(...store.listArticles(site.id, { withDrafts: drafts }).filter((p) => sections[p.section]));
  const nav = sectionNav(contentPages, sections);
  const ogDir = path(`src/og/${site.id}`);
  const ogNames = new Set(existsSync(ogDir) ? readdirSync(ogDir).filter((f) => f.endsWith(".jpg")).map((f) => f.slice(0, -4)) : []);
  const basePage = makePage(config, nav, { BASE_URL, ogNames, geoUrls: Object.fromEntries(services.map((x) => [x.key, x.slug])) });
  // Статическая копия (GitHub Pages) — зеркало для показа; в поиск идёт только основной сайт, чтобы не было дублей
  const page = staticOnly ? (o) => basePage({ ...o, noindex: true }) : basePage;

  const refLabel = (r) => store.refLabel(r);
  // На сайт попадают мастера с ценой хотя бы на одну его услугу; цены — только его услуг
  const contractors = store.listContractors({ onlyPublished: true })
    .map((c) => ({ ...c, cover: store.expand(c.areas), prices: Object.fromEntries(Object.entries(c.prices).filter(([k]) => serviceByKey[k])) }))
    .filter((c) => Object.keys(c.prices).length && c.cover.length);

  out.write("manifest.webmanifest", JSON.stringify({
    name: config.shortTitle, short_name: config.shortTitle, start_url: BASE_PATH, display: "browser", background_color: "#f6f5f2", theme_color: "#2b2622",
    icons: [{ src: "icon-192.png", sizes: "192x192", type: "image/png" }, { src: "icon-512.png", sizes: "512x512", type: "image/png" }],
  }));

  const photos = [];
  for (const c of contractors) {
    if (!c.photo || isUrl(c.photo)) continue;
    if (existsSync(join(PHOTOS_DIR, c.photo))) photos.push(c.photo);
    else c.photo = "";
  }

  for (const c of contractors) c.where = coverByCity(c.cover, m, refLabel);
  const catalogData = {
    words: W,
    services, cities, groups,
    areas: areas.map(({ id, name, city, group }) => ({ id, name, city, group })),
    metro: metro.map(({ name, city, area, colours }) => ({ name, city, area, colours })),
    contractors: contractors.map((c) => ({
      id: c.id, slug: c.slug, name: c.name, phone: c.phone, experience: c.experience, about: c.about,
      photo: c.photo ? photoUrl(c.photo, "") : "", cover: c.cover, prices: c.prices,
      where: Object.fromEntries(c.where.map((w) => [w.city, w.labels])), avatarHue: hue(c.id), initials: initials(c.name),
    })),
  };
  out.write("assets/data.js", `window.CATALOG = ${jsonForScript(catalogData)};\n`);

  const ownerLink = (root, id) => staticOnly ? "" :
    `<p class="owner-link">Это ваша визитка? <a href="${root}edit/${id ? `?id=${id}` : ""}">Редактировать</a></p>`;

  // --- Главная (каталог)
  // Виды работ — списком по разделам
  const serviceGroups = [...new Set(services.map((x) => x.group || "Другое"))];
  const serviceList = serviceGroups.map((g) => `
        <div class="svc-group">
          <div class="svc-title">${esc(g)}</div>
          ${services.filter((x) => (x.group || "Другое") === g).map((x) => `
          <label class="check"><input type="checkbox" name="svc" value="${esc(x.key)}"><span>${esc(x.name)}</span><small class="cnt" data-cnt="${esc(x.key)}"></small></label>`).join("")}
        </div>`).join("");
  const cityList = cities.map((c) => `<span>${esc(c.name)}</span>`).join(", ");

  const indexBody = `
<main class="container">
  <section class="hero">
    <h1>${esc(config.heroTitle || config.shortTitle)}</h1>
    <p>${contractors.length ? `${contractors.length} ${plural(contractors.length, W.one, W.acc, W.many)} · ` : ""}${esc(config.heroLead || "")}: ${cityList}</p>
  </section>
  <div class="layout">
    <aside class="filters" aria-label="Фильтры">
      <div class="field">
        <span>Город</span>
        <div class="seg" id="cityTabs" role="radiogroup" aria-label="Город">${cities.map((c) =>
          `<button type="button" role="radio" aria-checked="false" data-city="${esc(c.id)}">${esc(c.name)}</button>`).join("")}</div>
      </div>

      <div class="field place">
        <label for="placeQ">Район или метро</label>
        <input type="search" id="placeQ" placeholder="Начните вводить…" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="placeList" aria-autocomplete="list">
        <ul class="place-list" id="placeList" role="listbox" hidden></ul>
        <div class="chips" id="groupChips"></div>
        <div class="chips" id="selectedAreas"></div>
      </div>

      <fieldset class="field svc">
        <legend>Виды работ</legend>${serviceList}
      </fieldset>

      <label class="field">
        <span>Поиск по имени</span>
        <input type="search" id="q" placeholder="Имя или описание">
      </label>

      <button type="button" id="reset" class="btn btn-ghost">Сбросить фильтры</button>
    </aside>

    <section class="results">${staticOnly ? "" : `
      <section class="consult" id="consult" hidden aria-label="Консультант по подбору ${W.acc}" data-greeting="${esc(config.greeting || `Здравствуйте! Я помогу подобрать ${config.who || W.acc}. Расскажите своими словами, что нужно сделать и в каком городе — термины знать не обязательно.`)}"${config.starters?.length ? ` data-starters="${esc(JSON.stringify(config.starters))}"` : ""}>
        <div class="consult-head">
          <div>
            <h2>Подберу ${W.acc} под вашу задачу</h2>
            <p class="muted">Расскажите своими словами — уточню детали, объясню разницу между вариантами и покажу подходящих ${W.many}</p>
          </div>
          <button type="button" class="link" id="consultReset" hidden>Начать заново</button>
        </div>
        <div class="consult-log" id="consultLog" aria-live="polite"></div>
        <form class="consult-form" id="consultForm">
          <textarea id="consultInput" rows="1" maxlength="1500" placeholder="Опишите задачу…" aria-label="Ваше сообщение"></textarea>
          <button class="btn" id="consultSend" aria-label="Отправить">Отправить</button>
        </form>
        <p class="consult-note muted">Отвечает ИИ-консультант. Он может ошибаться — итоговую стоимость назовёт ${W.one} после осмотра.</p>
      </section>`}
      <p id="count" class="count"></p>
      <div id="list" class="grid"></div>
    </section>
  </div>
${nav.length ? `
  <section class="useful" aria-label="Полезное">
    <h2>Полезное перед ремонтом</h2>
    <div class="useful-grid">${nav.map((n) => `
      <div class="useful-col"><a class="card-tex" href="${n.id}/" style="display:block;background-image:url(assets/tex/${n.texture || config.texture || "plaster"}.svg)" aria-hidden="true" tabindex="-1"></a><h3><a href="${n.id}/">${esc(n.name)}</a></h3><ul>${n.pages.slice(0, 6).map((p) => `<li><a href="${n.id}/${p.slug}/">${esc(p.h1 || p.title)}</a></li>`).join("")}</ul>${n.pages.length > 6 ? `<p><a href="${n.id}/">Все материалы (${n.pages.length}) →</a></p>` : ""}</div>`).join("")}
    </div>
  </section>` : ""}
${contractors.length ? `
  <nav class="all-masters" aria-label="Все ${W.pl}">
    <h2>Все ${W.pl}</h2>
    <ul>${contractors.map((c) => `<li><a href="m/${c.slug}/">${esc(c.name)}</a></li>`).join("")}</ul>
  </nav>` : ""}
</main>`;

  out.write("index.html", page({
    title: config.title, description: config.description, canonical: BASE_URL + "/", root: "",
    head: `<script type="application/ld+json">${jsonForScript([
      { "@context": "https://schema.org", "@type": "WebSite", name: config.shortTitle, url: BASE_URL + "/", inLanguage: "ru" },
      { "@context": "https://schema.org", "@type": "Organization", name: config.shortTitle, url: BASE_URL + "/", logo: BASE_URL + "/icon-512.png",
        areaServed: cities.map((c) => ({ "@type": "City", name: c.name })) },
    ])}</script>`,
    body: indexBody,
    footerExtra: staticOnly ? "" : `\n    <p class="muted">Вы ${W.one} из каталога? <a href="edit/">Редактировать свою визитку</a></p>`,
    scripts: `<script src="assets/data.js"></script>\n<script src="assets/app.js"></script>${staticOnly ? "" : `\n<script src="assets/chat.js"></script>`}`,
  }));

  // --- Страницы мастеров
  for (const c of contractors) {
    const root = "../../";
    const url = `${BASE_URL}/m/${c.slug}/`;
    const own = services.filter((s) => c.prices[s.key]);
    const priceRows = own.map((s) =>
      `<tr><td>${esc(s.name)}</td><td class="num">${rub(c.prices[s.key])}<span class="muted"> / ${esc(s.unit)}</span></td></tr>`).join("");

    const whereHtml = c.where.map((w) =>
      `<div class="area-group"><b>${esc(w.name)}</b> ${w.all ? `<span class="muted">весь город</span>` : esc(w.labels.join(", "))}</div>`).join("");

    const minPrice = Math.min(...Object.values(c.prices));
    const servicesText = own.map((s) => s.name.toLowerCase()).join(", ");
    const summary = c.where.flatMap((w) => (w.all ? [w.name] : w.labels.map((l) => `${w.name}, ${l}`)));
    const description = `${c.name}: ${servicesText}. Опыт ${years(c.experience)}. ${c.where.map((w) => w.all ? w.name : `${w.name}: ${w.labels.slice(0, 5).join(", ")}`).join("; ")}. Цены от ${rub(minPrice)}.`;
    const digits = phoneDigits(c.phone) ?? c.phoneDigits;

    const jsonLd = {
      "@context": "https://schema.org",
      "@type": "HomeAndConstructionBusiness",
      name: c.name, url, telephone: c.phone, description: c.about,
      ...(c.photo && { image: isUrl(c.photo) ? c.photo : `${BASE_URL}/photos/${c.photo}` }),
      areaServed: summary.map((n) => ({ "@type": "Place", name: n })),
      makesOffer: own.map((s) => ({
        "@type": "Offer",
        itemOffered: { "@type": "Service", name: s.name },
        priceSpecification: { "@type": "UnitPriceSpecification", price: c.prices[s.key], priceCurrency: "RUB", unitText: s.unit },
      })),
    };

    const contacts = [
      `<a class="btn btn-lg" href="tel:+${digits}">📞 ${esc(c.phone)}</a>`,
      c.whatsapp && `<a class="btn btn-ghost" href="https://wa.me/${digits}" target="_blank" rel="noopener">WhatsApp</a>`,
      c.telegram && `<a class="btn btn-ghost" href="https://t.me/${esc(c.telegram)}" target="_blank" rel="noopener">Telegram</a>`,
    ].filter(Boolean).join("");

    const body = `
<main class="container master">
  <nav class="crumbs"><a href="${root}">← Все ${W.pl}</a></nav>
  <div class="master-grid">
    <section class="master-main">
      <div class="master-head">
        ${avatar(c, root, "xl")}
        <div>
          <h1>${esc(c.name)}</h1>
          <p class="muted">Опыт ${years(c.experience)} · цены от ${rub(minPrice)}</p>
        </div>
      </div>
      ${c.about ? `<p class="about">${esc(c.about).replace(/\n/g, "<br>")}</p>` : ""}
      <h2>Услуги и цены</h2>
      <table class="price-table"><tbody>${priceRows}</tbody></table>
    </section>
    <aside class="master-side">
      <div class="contact-box">${contacts}</div>
      <h2>Где работает</h2>
      <div class="areas-list">${whereHtml}</div>
      ${ownerLink(root, c.id)}
    </aside>
  </div>
</main>`;
    out.write(`m/${c.slug}/index.html`, page({
      title: `${c.name} — ${own.slice(0, 3).map((s) => s.name.toLowerCase()).join(", ")} | ${config.shortTitle}`,
      description, canonical: url, root,
      head: `<script type="application/ld+json">${jsonForScript([jsonLd, { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
        { "@type": "ListItem", position: 1, name: "Мастера", item: BASE_URL + "/" }, { "@type": "ListItem", position: 2, name: c.name }] }])}</script>`,
      body,
    }));
  }

  // --- Контентный раздел: советы, калькуляторы, декор, цены
  const content = await buildContent({ out, page, config, BASE_URL, staticOnly, meta: m, pages: contentPages });

  // --- Гео: города и «город × вид работ»
  const geo = await buildGeo({ out, page, config, BASE_URL, staticOnly, meta: m, contractors, avatar, contentPages: content.pages });

  // --- Админка и кабинет владельца (только при работе через сервер)
  if (!staticOnly) {
    const panelPage = (dir, title, script) => out.write(`${dir}/index.html`, page({
      title, description: title, canonical: `${BASE_URL}/${dir}/`, root: "../", noindex: true,
      head: `<link rel="stylesheet" href="../panel/panel.css">`,
      body: `<main class="container panel"><div id="app" class="panel-app"><p class="muted">Загрузка…</p></div></main>`,
      scripts: `<script src="../panel/editor.js"></script>\n${script === "admin.js" ? `<script src="../panel/content.js"></script>\n` : ""}<script src="../panel/${script}"></script>`,
    }));
    await panelPage("admin", "Админка — " + config.shortTitle, "admin.js");
    await panelPage("edit", "Редактирование визитки — " + config.shortTitle, "owner.js");
  }

  // --- Служебные файлы
  out.write("404.html", page({
    title: "Страница не найдена", description: config.description, canonical: BASE_URL + "/", root: BASE_PATH, noindex: true,
    body: `<main class="container"><section class="hero"><h1>Страница не найдена</h1><p><a href="${BASE_PATH}">Перейти в каталог ${W.many}</a></p></section></main>`,
  }));
  const today = new Date().toISOString().slice(0, 10);
  const day = (d) => (d || "").slice(0, 10) || undefined;
  const masterUrls = contractors.map((c) => ({ loc: `${BASE_URL}/m/${c.slug}/`, lastmod: day(c.updatedAt) }));
  const newest = [...content.urls, ...masterUrls].map((u) => u.lastmod).filter(Boolean).sort().pop() || today;
  out.write("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[{ loc: BASE_URL + "/", lastmod: newest }, ...content.urls, ...geo.urls, ...masterUrls]
    .map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`).join("\n")}
</urlset>
`);
  out.write("robots.txt", staticOnly ? "User-agent: *\nDisallow: /\n"
    : `User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /edit/\nDisallow: /api/\nSitemap: ${BASE_URL}/sitemap.xml\n`);

  return { contractors: contractors.length, photos };
}

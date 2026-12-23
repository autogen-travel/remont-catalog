// Сборка статического сайта: data/*.csv + src/* → dist/
// Запуск: node build.mjs   (зависимостей нет, нужен Node.js 20+)

import { readFile, writeFile, mkdir, rm, cp, access } from "node:fs/promises";
import { existsSync } from "node:fs";

const ROOT = new URL("./", import.meta.url);
const DIST = new URL("dist/", ROOT);
const path = (p) => new URL(p, ROOT);

const config = JSON.parse(await readFile(path("site.config.json"), "utf8"));
const BASE_URL = (process.env.BASE_URL || config.baseUrl).replace(/\/$/, "");
const BASE_PATH = new URL(BASE_URL).pathname.replace(/\/?$/, "/");

const LEAFLET = {
  css: `<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" integrity="sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=" crossorigin="">`,
  js: `<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" integrity="sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=" crossorigin=""></script>`,
};

// ---------------------------------------------------------------- helpers
const errors = [];
const warn = (msg) => console.warn("⚠ " + msg);

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const rub = (n) => n.toLocaleString("ru-RU").replace(/ /g, " ") + " ₽";
const norm = (s) => String(s).trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
const TR = { а:"a",б:"b",в:"v",г:"g",д:"d",е:"e",ё:"e",ж:"zh",з:"z",и:"i",й:"y",к:"k",л:"l",м:"m",н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ф:"f",х:"h",ц:"ts",ч:"ch",ш:"sh",щ:"sch",ъ:"",ы:"y",ь:"",э:"e",ю:"yu",я:"ya" };
const slugify = (s) => s.toLowerCase().split("").map((c) => TR[c] ?? c).join("").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const years = (n) => {
  const m10 = n % 10, m100 = n % 100;
  return `${n} ${m10 === 1 && m100 !== 11 ? "год" : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? "года" : "лет"}`;
};
const digits = (p) => p.replace(/\D/g, "");

/** CSV-парсер: кавычки, переносы строк в ячейках, разделитель ; или , (определяется по заголовку), BOM. */
function parseCSV(text) {
  text = text.replace(/^﻿/, "");
  const first = text.split(/\r?\n/, 1)[0];
  const sep = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ";" : ",";
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((c) => c.trim()));
  const keys = header.map((h) => h.trim());
  return body.map((r, i) => ({ __line: i + 2, ...Object.fromEntries(keys.map((k, j) => [k, (r[j] ?? "").trim()])) }));
}

// ---------------------------------------------------------------- data
const { groups, areas, source: areasSource } = JSON.parse(await readFile(path("data/areas.json"), "utf8"));
const geo = JSON.parse(await readFile(path("data/areas.geojson"), "utf8"));
const services = parseCSV(await readFile(path("data/services.csv"), "utf8"))
  .map(({ key, name, unit }) => ({ key, name, unit }));
const serviceByKey = Object.fromEntries(services.map((s) => [s.key, s]));

// Как можно указать район в таблице: имя района/города, сокращение округа, «Москва», «Подмосковье».
const areaById = Object.fromEntries(areas.map((a) => [a.id, a]));
const groupById = Object.fromEntries(groups.map((g) => [g.id, g]));
const aliases = new Map();
const addAlias = (name, ids) => aliases.set(norm(name), ids);
for (const a of areas) addAlias(a.name, [a.id]);
for (const g of groups) {
  const ids = areas.filter((a) => a.group === g.id).map((a) => a.id);
  addAlias(g.id, ids); addAlias(g.name, ids);
}
const moscowIds = areas.filter((a) => a.group !== "МО").map((a) => a.id);
for (const n of ["Москва", "вся Москва", "Moscow"]) addAlias(n, moscowIds);
for (const n of ["Подмосковье", "Московская область", "область"]) addAlias(n, areas.filter((a) => a.group === "МО").map((a) => a.id));
addAlias("Зеленоград", areas.filter((a) => a.group === "ЗелАО").map((a) => a.id));
addAlias("Новая Москва", areas.filter((a) => ["НАО", "ТАО"].includes(a.group)).map((a) => a.id));
addAlias("ТиНАО", areas.filter((a) => ["НАО", "ТАО"].includes(a.group)).map((a) => a.id));

function suggest(input) {
  const n = norm(input);
  const cand = [...aliases.keys()].filter((k) => k.includes(n.slice(0, 4)) || n.includes(k.slice(0, 4)));
  return cand.length ? ` Может быть: ${cand.slice(0, 3).join(", ")}?` : "";
}

const rows = parseCSV(await readFile(path("data/contractors.csv"), "utf8"));
const seenIds = new Set();
const BASE_COLUMNS = ["__line", "id", "name", "phone", "telegram", "whatsapp", "photo", "experience", "about", "areas"];
for (const k of Object.keys(rows[0] ?? {}))
  if (!BASE_COLUMNS.includes(k) && !serviceByKey[k]) warn(`contractors.csv: колонки «${k}» нет в services.csv — она будет проигнорирована`);
const contractors = [];

for (const r of rows) {
  const where = `contractors.csv, строка ${r.__line}`;
  const id = r.id || String(r.__line - 1);
  if (seenIds.has(id)) errors.push(`${where}: повторяется id «${id}»`);
  seenIds.add(id);
  if (!r.name) { errors.push(`${where}: не заполнено имя`); continue; }
  if (digits(r.phone || "").length < 10) errors.push(`${where}: некорректный телефон «${r.phone}»`);

  const cover = new Set();
  const areaLabels = (r.areas || "").split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  if (!areaLabels.length) errors.push(`${where}: не указаны районы`);
  for (const label of areaLabels) {
    const ids = aliases.get(norm(label));
    if (!ids) errors.push(`${where}: неизвестный район «${label}».${suggest(label)}`);
    else ids.forEach((x) => cover.add(x));
  }

  const prices = {};
  for (const s of services) {
    const raw = (r[s.key] || "").replace(/\s|₽|руб\.?/g, "").replace(",", ".");
    if (!raw) continue;
    const v = Number(raw);
    if (!Number.isFinite(v) || v <= 0) errors.push(`${where}: цена «${r[s.key]}» в колонке ${s.key} — не число`);
    else prices[s.key] = Math.round(v);
  }
  if (!Object.keys(prices).length) errors.push(`${where}: не указана ни одна цена`);

  let photo = "";
  if (r.photo) {
    if (/^https?:\/\//.test(r.photo)) photo = r.photo;
    else if (existsSync(path("data/photos/" + r.photo))) photo = "photos/" + r.photo;
    else warn(`${where}: нет файла data/photos/${r.photo}, будут показаны инициалы`);
  }

  contractors.push({
    id,
    slug: `${id}-${slugify(r.name)}`,
    name: r.name,
    phone: r.phone,
    telegram: (r.telegram || "").replace(/^@|^https?:\/\/t\.me\//, ""),
    whatsapp: /^(да|yes|1|\+)$/i.test(r.whatsapp || "да"),
    photo,
    experience: Number(r.experience) || 0,
    about: r.about,
    areasText: areaLabels,
    cover: [...cover],
    prices,
  });
}

if (errors.length) {
  console.error("\nОшибки в данных:\n" + errors.map((e) => "  • " + e).join("\n") + "\n");
  process.exit(1);
}

// ---------------------------------------------------------------- shared markup
const hue = (id) => ([...String(id)].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) * 47) % 360;
const initials = (name) => name.replace(/[«»"]/g, "").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

function avatar(c, root, cls = "") {
  if (c.photo) {
    const src = /^https?:/.test(c.photo) ? c.photo : root + c.photo;
    return `<img class="avatar ${cls}" src="${esc(src)}" alt="${esc(c.name)}" loading="lazy">`;
  }
  return `<div class="avatar ${cls}" style="background:hsl(${hue(c.id)} 55% 48%)" aria-hidden="true">${esc(initials(c.name))}</div>`;
}

/** Сворачивает список районов: целые округа — одной меткой. */
function coverSummary(cover) {
  const set = new Set(cover);
  const out = [];
  if (moscowIds.every((id) => set.has(id))) { out.push("Вся Москва"); moscowIds.forEach((id) => set.delete(id)); }
  for (const g of groups) {
    const ids = areas.filter((a) => a.group === g.id).map((a) => a.id);
    if (ids.every((id) => set.has(id)) && g.id !== "МО") { out.push(g.id); ids.forEach((id) => set.delete(id)); }
  }
  for (const id of set) out.push(areaById[id].name);
  return out;
}

function page({ title, description, canonical, root, head = "", body, scripts = "" }) {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:locale" content="ru_RU">
<link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🛠️</text></svg>">
${LEAFLET.css}
<link rel="stylesheet" href="${root}assets/style.css">
${head}
</head>
<body>
<header class="header">
  <div class="container header-inner">
    <a class="logo" href="${root}">🛠️ ${esc(config.shortTitle)}</a>
    <span class="header-note">Москва и ближайшее Подмосковье</span>
  </div>
</header>
${body}
<footer class="footer">
  <div class="container">
    <p>Цены ориентировочные — точную стоимость мастер называет после замера.</p>
    <p class="muted">Карта: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>. Границы районов: ${esc(areasSource)}.</p>
  </div>
</footer>
${LEAFLET.js}
${scripts}
</body>
</html>
`;
}

// ---------------------------------------------------------------- pages
await rm(DIST, { recursive: true, force: true });
await mkdir(new URL("assets/", DIST), { recursive: true });
await cp(path("src/style.css"), new URL("assets/style.css", DIST));
await cp(path("src/app.js"), new URL("assets/app.js", DIST));
await cp(path("src/map.js"), new URL("assets/map.js", DIST));
await cp(path("src/master.js"), new URL("assets/master.js", DIST));
if (existsSync(path("data/photos"))) await cp(path("data/photos"), new URL("photos/", DIST), { recursive: true });

const catalogData = {
  services, groups, areas,
  contractors: contractors.map(({ id, slug, name, phone, photo, experience, about, cover, prices }) => ({
    id, slug, name, phone, photo, experience, about, cover, prices,
    summary: coverSummary(cover),
    avatarHue: hue(id), initials: initials(name),
  })),
};
const jsonForScript = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
await writeFile(new URL("assets/data.js", DIST), `window.CATALOG = ${jsonForScript(catalogData)};\n`);
for (const f of geo.features) f.properties.name = areaById[f.properties.id]?.name ?? groupById[f.properties.id]?.name;
await writeFile(new URL("assets/geo.js", DIST), `window.AREAS_GEO = ${JSON.stringify(geo)};\n`);

// --- Главная (каталог)
const groupChips = groups.map((g) => `<button type="button" class="chip" data-group="${esc(g.id)}" title="${esc(g.name)}" aria-pressed="false">${esc(g.id)}</button>`).join("");
const areaOptions = groups.map((g) => `<optgroup label="${esc(g.name)}">${areas.filter((a) => a.group === g.id).map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("")}</optgroup>`).join("");

const indexBody = `
<main class="container">
  <section class="hero">
    <h1>Найдите мастера для ремонта рядом с домом</h1>
    <p>${contractors.length} исполнителей · ${areas.length - areas.filter((a) => a.group === "МО").length} районов Москвы и ${areas.filter((a) => a.group === "МО").length} городов Подмосковья</p>
  </section>

  <div class="layout">
    <aside class="filters" aria-label="Фильтры">
      <label class="field">
        <span>Вид работ</span>
        <select id="service"><option value="">Любой</option>${services.map((s) => `<option value="${esc(s.key)}">${esc(s.name)}</option>`).join("")}</select>
      </label>

      <label class="field" id="priceField" hidden>
        <span>Цена до: <b id="priceValue"></b></span>
        <input type="range" id="price" min="0" max="0" step="10">
      </label>

      <div class="field">
        <span>Где нужен ремонт</span>
        <select id="areaPick"><option value="">Выберите район или город…</option>${areaOptions}</select>
        <div class="chips" id="groupChips">${groupChips}</div>
        <div class="chips" id="selectedAreas"></div>
      </div>

      <label class="field">
        <span>Поиск</span>
        <input type="search" id="q" placeholder="Имя или описание">
      </label>

      <label class="field">
        <span>Сортировка</span>
        <select id="sort">
          <option value="experience">По опыту</option>
          <option value="price">По цене</option>
          <option value="name">По имени</option>
        </select>
      </label>

      <button type="button" id="reset" class="btn btn-ghost">Сбросить фильтры</button>
    </aside>

    <section class="results">
      <div class="map-wrap">
        <div class="map-head">
          <span>Нажмите на район на карте, чтобы добавить его в фильтр</span>
          <button type="button" id="mapToggle" class="link">Скрыть карту</button>
        </div>
        <div id="map" class="map"></div>
        <div class="legend"><span class="lg lg0"></span>нет мастеров <span class="lg lg1"></span>1–2 <span class="lg lg2"></span>3–5 <span class="lg lg3"></span>6+ <span class="lg lgs"></span>выбран</div>
      </div>
      <p id="count" class="count"></p>
      <div id="list" class="grid"></div>
    </section>
  </div>

  <nav class="all-masters" aria-label="Все мастера">
    <h2>Все мастера</h2>
    <ul>${contractors.map((c) => `<li><a href="m/${c.slug}/">${esc(c.name)}</a></li>`).join("")}</ul>
  </nav>
</main>`;

await writeFile(new URL("index.html", DIST), page({
  title: config.title,
  description: config.description,
  canonical: BASE_URL + "/",
  root: "",
  body: indexBody,
  scripts: `<script src="assets/data.js"></script>\n<script src="assets/geo.js"></script>\n<script src="assets/map.js"></script>\n<script src="assets/app.js"></script>`,
}));

// --- Страницы мастеров
for (const c of contractors) {
  const root = "../../";
  const url = `${BASE_URL}/m/${c.slug}/`;
  const priceRows = services.filter((s) => c.prices[s.key]).map((s) =>
    `<tr><td>${esc(s.name)}</td><td class="num">${rub(c.prices[s.key])}<span class="muted"> / ${esc(s.unit)}</span></td></tr>`).join("");

  const byGroup = groups.map((g) => {
    const list = c.cover.filter((id) => areaById[id].group === g.id).map((id) => areaById[id].name);
    if (!list.length) return "";
    const all = areas.filter((a) => a.group === g.id).length;
    return `<div class="area-group"><b title="${esc(g.name)}">${esc(g.id)}</b> ${list.length === all && g.id !== "МО" ? `<span class="muted">все районы (${all})</span>` : esc(list.join(", "))}</div>`;
  }).join("");

  const minPrice = Math.min(...Object.values(c.prices));
  const servicesText = services.filter((s) => c.prices[s.key]).map((s) => s.name.toLowerCase()).join(", ");
  const description = `${c.name}: ${servicesText}. Опыт ${years(c.experience)}. Районы: ${coverSummary(c.cover).slice(0, 6).join(", ")}. Цены от ${rub(minPrice)}.`;

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "HomeAndConstructionBusiness",
    name: c.name,
    url,
    telephone: c.phone,
    description: c.about,
    ...(c.photo && { image: /^https?:/.test(c.photo) ? c.photo : `${BASE_URL}/${c.photo}` }),
    areaServed: coverSummary(c.cover).map((n) => ({ "@type": "Place", name: n })),
    makesOffer: services.filter((s) => c.prices[s.key]).map((s) => ({
      "@type": "Offer",
      itemOffered: { "@type": "Service", name: s.name },
      priceSpecification: { "@type": "UnitPriceSpecification", price: c.prices[s.key], priceCurrency: "RUB", unitText: s.unit },
    })),
  };

  const contacts = [
    `<a class="btn btn-lg" href="tel:+${digits(c.phone)}">📞 ${esc(c.phone)}</a>`,
    c.whatsapp && `<a class="btn btn-ghost" href="https://wa.me/${digits(c.phone)}" target="_blank" rel="noopener">WhatsApp</a>`,
    c.telegram && `<a class="btn btn-ghost" href="https://t.me/${esc(c.telegram)}" target="_blank" rel="noopener">Telegram</a>`,
  ].filter(Boolean).join("");

  const body = `
<main class="container master">
  <nav class="crumbs"><a href="${root}">← Все мастера</a></nav>
  <div class="master-grid">
    <section class="master-main">
      <div class="master-head">
        ${avatar(c, root, "xl")}
        <div>
          <h1>${esc(c.name)}</h1>
          <p class="muted">Опыт ${years(c.experience)} · цены от ${rub(minPrice)}</p>
        </div>
      </div>
      <p class="about">${esc(c.about)}</p>
      <h2>Услуги и цены</h2>
      <table class="price-table"><tbody>${priceRows}</tbody></table>
    </section>
    <aside class="master-side">
      <div class="contact-box">${contacts}</div>
      <h2>Где работает</h2>
      <div class="areas-list">${byGroup}</div>
      <div id="masterMap" class="map map-sm"></div>
    </aside>
  </div>
</main>`;

  await mkdir(new URL(`m/${c.slug}/`, DIST), { recursive: true });
  await writeFile(new URL(`m/${c.slug}/index.html`, DIST), page({
    title: `${c.name} — ${servicesText.split(", ").slice(0, 3).join(", ")} | ${config.shortTitle}`,
    description,
    canonical: url,
    root,
    head: `<script type="application/ld+json">${jsonForScript(jsonLd)}</script>`,
    body,
    scripts: `<script>window.MASTER_COVER = ${jsonForScript(c.cover)}; window.MASTER_POINTS = ${jsonForScript(
      c.cover.map((id) => areaById[id]).filter((a) => a.point).map((a) => ({ id: a.id, name: a.name, center: a.center })))};</script>
<script src="${root}assets/geo.js"></script>
<script src="${root}assets/map.js"></script>
<script src="${root}assets/master.js"></script>`,
  }));
}

// --- Служебные файлы
await writeFile(new URL("404.html", DIST), page({
  // 404 открывается по любому адресу, поэтому пути — абсолютные от корня сайта
  title: "Страница не найдена", description: config.description, canonical: BASE_URL + "/", root: BASE_PATH,
  body: `<main class="container"><section class="hero"><h1>Страница не найдена</h1><p><a href="${BASE_PATH}">Перейти в каталог мастеров</a></p></section></main>`,
}));
const today = new Date().toISOString().slice(0, 10);
await writeFile(new URL("sitemap.xml", DIST), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[BASE_URL + "/", ...contractors.map((c) => `${BASE_URL}/m/${c.slug}/`)].map((u) => `  <url><loc>${esc(u)}</loc><lastmod>${today}</lastmod></url>`).join("\n")}
</urlset>
`);
await writeFile(new URL("robots.txt", DIST), `User-agent: *\nAllow: /\nSitemap: ${BASE_URL}/sitemap.xml\n`);
await writeFile(new URL(".nojekyll", DIST), "");

console.log(`✓ Собрано: ${contractors.length} мастеров, ${services.length} услуг, ${areas.length} районов → dist/`);

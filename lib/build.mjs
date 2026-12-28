// Сборка публичных страниц из БД → dist/
// Собирает во временную папку и подменяет dist/ целиком, чтобы сайт не «мигал» во время пересборки.

import { readFile, writeFile, mkdir, rm, cp, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { ROOT, PHOTOS_DIR } from "./db.mjs";
import { esc, rub, years, phoneDigits } from "./util.mjs";

const LEAFLET = {
  css: `<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" integrity="sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=" crossorigin="">
<link rel="stylesheet" href="https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.css" integrity="sha256-YU3qCpj/P06tdPBJGPax0bm6Q1wltfwjsho5TR4+TYc=" crossorigin="">`,
  js: `<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" integrity="sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=" crossorigin=""></script>
<script src="https://unpkg.com/leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js" integrity="sha256-Hk4dIpcqOSb0hZjgyvFOP+cEmDXUKKNE/tT542ZbNQg=" crossorigin=""></script>`,
};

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

/** Сворачивает список районов: целые округа — одной меткой. */
function coverSummary(cover, m) {
  const set = new Set(cover);
  const out = [];
  const moscowIds = m.areas.filter((a) => a.group !== "МО").map((a) => a.id);
  if (moscowIds.every((id) => set.has(id))) { out.push("Вся Москва"); moscowIds.forEach((id) => set.delete(id)); }
  for (const g of m.groups) {
    const ids = m.groupAreas[g.id];
    if (g.id !== "МО" && ids.length && ids.every((id) => set.has(id))) { out.push(g.id); ids.forEach((id) => set.delete(id)); }
  }
  for (const id of set) out.push(m.areaById[id].name);
  return out;
}

function makePage(config) {
  return function page({ title, description, canonical, root, head = "", body, scripts = "", leaflet = true, noindex = false, footerExtra = "" }) {
    return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">${noindex ? '\n<meta name="robots" content="noindex, nofollow">' : ""}
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:locale" content="ru_RU">
<link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🛠️</text></svg>">
${leaflet ? LEAFLET.css : ""}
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
    <p class="muted">Карта и районы: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> (ODbL).</p>${footerExtra}
  </div>
</footer>
${leaflet ? LEAFLET.js : ""}
${scripts}
</body>
</html>
`;
  };
}

/**
 * @param {import("./db.mjs").Store} store
 * @param {{staticOnly?: boolean, baseUrl?: string, quiet?: boolean}} opts
 *   staticOnly — без админки и редактирования (для GitHub Pages и других статических хостингов)
 */
export async function buildSite(store, opts = {}) {
  const OUT = path(`dist.tmp-${process.pid}-${Date.now()}`);
  try {
    return await buildInto(store, OUT, opts);
  } finally {
    await rm(OUT, { recursive: true, force: true });
  }
}

async function buildInto(store, OUT, { staticOnly = false, baseUrl, quiet = false }) {
  const config = JSON.parse(await readFile(path("site.config.json"), "utf8"));
  const BASE_URL = (baseUrl || process.env.BASE_URL || config.baseUrl).replace(/\/$/, "");
  const BASE_PATH = new URL(BASE_URL).pathname.replace(/\/?$/, "/");
  const page = makePage(config);

  const m = store.meta();
  const { services, groups, areas, areaById } = m;
  const contractors = store.listContractors({ onlyPublished: true }).map((c) => ({ ...c, cover: store.expand(c.areas) }))
    .filter((c) => Object.keys(c.prices).length && c.cover.length);

  const DIST = path("dist");
  const out = (p) => join(OUT, p);
  await mkdir(out("assets"), { recursive: true });
  for (const f of ["style.css", "app.js", "map.js", "master.js", ...(staticOnly ? [] : ["chat.js"])]) await cp(path("src/" + f), out("assets/" + f));
  if (!staticOnly) await cp(path("src/panel"), out("panel"), { recursive: true });

  // Фото: копируем только используемые
  await mkdir(out("photos"), { recursive: true });
  for (const c of contractors) {
    if (!c.photo || isUrl(c.photo)) continue;
    const src = join(PHOTOS_DIR, c.photo);
    if (existsSync(src)) await cp(src, out("photos/" + c.photo));
    else { if (!quiet) console.warn(`⚠ нет файла фото data/photos/${c.photo} (мастер ${c.id})`); c.photo = ""; }
  }

  const catalogData = {
    services, groups, areas,
    contractors: contractors.map((c) => ({
      id: c.id, slug: c.slug, name: c.name, phone: c.phone, experience: c.experience, about: c.about,
      photo: c.photo ? photoUrl(c.photo, "") : "", cover: c.cover, prices: c.prices,
      summary: coverSummary(c.cover, m), avatarHue: hue(c.id), initials: initials(c.name),
    })),
  };
  await writeFile(out("assets/data.js"), `window.CATALOG = ${jsonForScript(catalogData)};\n`);

  const ownerLink = (root, id) => staticOnly ? "" :
    `<p class="owner-link">Это ваша визитка? <a href="${root}edit/${id ? `?id=${id}` : ""}">Редактировать</a></p>`;

  // --- Главная (каталог)
  const groupChips = groups.map((g) => `<button type="button" class="chip" data-group="${esc(g.id)}" title="${esc(g.name)}" aria-pressed="false">${esc(g.id)}</button>`).join("");
  const areaOptions = groups.map((g) => `<optgroup label="${esc(g.name)}">${areas.filter((a) => a.group === g.id).map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("")}</optgroup>`).join("");
  const moCount = areas.filter((a) => a.group === "МО").length;

  const indexBody = `
<main class="container">
  <section class="hero">
    <h1>Найдите мастера для ремонта рядом с домом</h1>
    <p>${contractors.length} исполнителей · ${areas.length - moCount} районов Москвы и ${moCount} городов Подмосковья</p>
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

    <section class="results">${staticOnly ? "" : `
      <section class="consult" id="consult" hidden aria-label="Консультант по подбору мастера">
        <div class="consult-head">
          <div>
            <h2>Подберу мастера под вашу задачу</h2>
            <p class="muted">Расскажите своими словами — уточню детали, объясню разницу между вариантами и покажу подходящих исполнителей</p>
          </div>
          <button type="button" class="link" id="consultReset" hidden>Начать заново</button>
        </div>
        <div class="consult-log" id="consultLog" aria-live="polite"></div>
        <form class="consult-form" id="consultForm">
          <textarea id="consultInput" rows="1" maxlength="1500" placeholder="Опишите задачу…" aria-label="Ваше сообщение"></textarea>
          <button class="btn" id="consultSend" aria-label="Отправить">Отправить</button>
        </form>
        <p class="consult-note muted">Отвечает ИИ-консультант. Он может ошибаться — итоговую смету назовёт мастер после осмотра.</p>
      </section>
`}
      <div class="map-wrap collapsed">
        <div class="map-head">
          <span>Цифра на точке — сколько мастеров работает в районе. Нажмите на точку, чтобы выбрать район</span>
          <button type="button" id="mapToggle" class="link" aria-expanded="false">Показать карту</button>
        </div>
        <div id="map" class="map"></div>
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

  await writeFile(out("index.html"), page({
    title: config.title, description: config.description, canonical: BASE_URL + "/", root: "",
    body: indexBody,
    footerExtra: staticOnly ? "" : `\n    <p class="muted">Вы мастер из каталога? <a href="edit/">Редактировать свою визитку</a></p>`,
    scripts: `<script src="assets/data.js"></script>\n<script src="assets/map.js"></script>\n<script src="assets/app.js"></script>${staticOnly ? "" : `\n<script src="assets/chat.js"></script>`}`,
  }));

  // --- Страницы мастеров
  for (const c of contractors) {
    const root = "../../";
    const url = `${BASE_URL}/m/${c.slug}/`;
    const own = services.filter((s) => c.prices[s.key]);
    const priceRows = own.map((s) =>
      `<tr><td>${esc(s.name)}</td><td class="num">${rub(c.prices[s.key])}<span class="muted"> / ${esc(s.unit)}</span></td></tr>`).join("");

    const byGroup = groups.map((g) => {
      const list = c.cover.filter((id) => areaById[id].group === g.id).map((id) => areaById[id].name);
      if (!list.length) return "";
      const all = m.groupAreas[g.id].length;
      return `<div class="area-group"><b title="${esc(g.name)}">${esc(g.id)}</b> ${list.length === all && g.id !== "МО" ? `<span class="muted">все районы (${all})</span>` : esc(list.join(", "))}</div>`;
    }).join("");

    const minPrice = Math.min(...Object.values(c.prices));
    const servicesText = own.map((s) => s.name.toLowerCase()).join(", ");
    const summary = coverSummary(c.cover, m);
    const description = `${c.name}: ${servicesText}. Опыт ${years(c.experience)}. Районы: ${summary.slice(0, 6).join(", ")}. Цены от ${rub(minPrice)}.`;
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
      ${c.about ? `<p class="about">${esc(c.about).replace(/\n/g, "<br>")}</p>` : ""}
      <h2>Услуги и цены</h2>
      <table class="price-table"><tbody>${priceRows}</tbody></table>
    </section>
    <aside class="master-side">
      <div class="contact-box">${contacts}</div>
      <h2>Где работает</h2>
      <div class="areas-list">${byGroup}</div>
      <div id="masterMap" class="map map-sm"></div>
      ${ownerLink(root, c.id)}
    </aside>
  </div>
</main>`;

    await mkdir(out(`m/${c.slug}`), { recursive: true });
    await writeFile(out(`m/${c.slug}/index.html`), page({
      title: `${c.name} — ${own.slice(0, 3).map((s) => s.name.toLowerCase()).join(", ")} | ${config.shortTitle}`,
      description, canonical: url, root,
      head: `<script type="application/ld+json">${jsonForScript(jsonLd)}</script>`,
      body,
      scripts: `<script>window.MASTER_POINTS = ${jsonForScript(
        c.cover.map((id) => areaById[id]).map((a) => ({ id: a.id, name: a.name, group: a.group, center: a.center })))};</script>
<script src="${root}assets/map.js"></script>
<script src="${root}assets/master.js"></script>`,
    }));
  }

  // --- Админка и кабинет владельца (только при работе через сервер)
  if (!staticOnly) {
    const panelPage = (dir, title, script) => writeFile(out(`${dir}/index.html`), page({
      title, description: title, canonical: `${BASE_URL}/${dir}/`, root: "../", leaflet: false, noindex: true,
      head: `<link rel="stylesheet" href="../panel/panel.css">`,
      body: `<main class="container panel"><div id="app" class="panel-app"><p class="muted">Загрузка…</p></div></main>`,
      scripts: `<script src="../panel/editor.js"></script>\n<script src="../panel/${script}"></script>`,
    }));
    await mkdir(out("admin"), { recursive: true });
    await mkdir(out("edit"), { recursive: true });
    await panelPage("admin", "Админка — " + config.shortTitle, "admin.js");
    await panelPage("edit", "Редактирование визитки — " + config.shortTitle, "owner.js");
  }

  // --- Служебные файлы
  await writeFile(out("404.html"), page({
    title: "Страница не найдена", description: config.description, canonical: BASE_URL + "/", root: BASE_PATH, leaflet: false, noindex: true,
    body: `<main class="container"><section class="hero"><h1>Страница не найдена</h1><p><a href="${BASE_PATH}">Перейти в каталог мастеров</a></p></section></main>`,
  }));
  const today = new Date().toISOString().slice(0, 10);
  await writeFile(out("sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[BASE_URL + "/", ...contractors.map((c) => `${BASE_URL}/m/${c.slug}/`)].map((u) => `  <url><loc>${esc(u)}</loc><lastmod>${today}</lastmod></url>`).join("\n")}
</urlset>
`);
  await writeFile(out("robots.txt"), `User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /edit/\nDisallow: /api/\nSitemap: ${BASE_URL}/sitemap.xml\n`);
  await writeFile(out(".nojekyll"), "");

  // Подмена dist/ целиком
  const OLD = path(`dist.old-${process.pid}-${Date.now()}`);
  if (existsSync(DIST)) await rename(DIST, OLD);
  await rename(OUT, DIST);
  await rm(OLD, { recursive: true, force: true });

  if (!quiet) console.log(`✓ Собрано: ${contractors.length} мастеров, ${services.length} услуг, ${areas.length} районов → dist/${staticOnly ? " (статическая версия)" : ""}`);
  return { contractors: contractors.length };
}

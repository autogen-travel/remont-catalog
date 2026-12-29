// Сборка публичных страниц из БД → dist/
// Собирает во временную папку и подменяет dist/ целиком, чтобы сайт не «мигал» во время пересборки.

import { SECTIONS, loadSection } from "./content.mjs";
import { buildContent, sectionNav } from "./pages.mjs";
import { readFile, writeFile, mkdir, rm, cp, rename } from "node:fs/promises";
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

function makePage(config, nav = []) {
  return function page({ title, description, canonical, root, head = "", body, scripts = "", noindex = false, footerExtra = "", ogType = "website" }) {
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
<link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🛠️</text></svg>">
<link rel="stylesheet" href="${root}assets/style.css">
${head}
</head>
<body>
<header class="header">
  <div class="container header-inner">
    <a class="logo" href="${root}">🛠️ ${esc(config.shortTitle)}</a>
    ${nav.length ? `<nav class="header-nav" aria-label="Разделы"><a href="${root}">Мастера</a>${nav.map((n) => `<a href="${root}${n.id}/">${esc(n.name)}</a>`).join("")}</nav>` : `<span class="header-note">${esc(config.cities)}</span>`}
  </div>
</header>
${body}
<footer class="footer">
  <div class="container">
    <p>Цены ориентировочные — точную стоимость мастер называет после замера.</p>
    <p class="muted">Районы и станции метро: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> (ODbL).</p>${footerExtra}
  </div>
</footer>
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
  const contentPages = [];
  for (const s of Object.keys(SECTIONS)) contentPages.push(...await loadSection(fileURLToPath(ROOT), s, { withDrafts: process.env.CONTENT_DRAFTS === "1" }));
  const nav = sectionNav(contentPages);
  const basePage = makePage(config, nav);
  // Статическая копия (GitHub Pages) — зеркало для показа; в поиск идёт только основной сайт, чтобы не было дублей
  const page = staticOnly ? (o) => basePage({ ...o, noindex: true }) : basePage;

  const m = store.meta();
  const { services, cities, groups, areas, metro } = m;
  const refLabel = (r) => store.refLabel(r);
  const contractors = store.listContractors({ onlyPublished: true }).map((c) => ({ ...c, cover: store.expand(c.areas) }))
    .filter((c) => Object.keys(c.prices).length && c.cover.length);

  const DIST = path("dist");
  const out = (p) => join(OUT, p);
  await mkdir(out("assets"), { recursive: true });
  for (const f of ["style.css", "app.js", "calcs.js", ...(staticOnly ? [] : ["chat.js"])]) await cp(path("src/" + f), out("assets/" + f));
  if (!staticOnly) await cp(path("src/panel"), out("panel"), { recursive: true });

  // Фото: копируем только используемые
  await mkdir(out("photos"), { recursive: true });
  for (const c of contractors) {
    if (!c.photo || isUrl(c.photo)) continue;
    const src = join(PHOTOS_DIR, c.photo);
    if (existsSync(src)) await cp(src, out("photos/" + c.photo));
    else { if (!quiet) console.warn(`⚠ нет файла фото data/photos/${c.photo} (мастер ${c.id})`); c.photo = ""; }
  }

  for (const c of contractors) c.where = coverByCity(c.cover, m, refLabel);
  const catalogData = {
    services, cities, groups,
    areas: areas.map(({ id, name, city, group }) => ({ id, name, city, group })),
    metro: metro.map(({ name, city, area, colours }) => ({ name, city, area, colours })),
    contractors: contractors.map((c) => ({
      id: c.id, slug: c.slug, name: c.name, phone: c.phone, experience: c.experience, about: c.about,
      photo: c.photo ? photoUrl(c.photo, "") : "", cover: c.cover, prices: c.prices,
      where: Object.fromEntries(c.where.map((w) => [w.city, w.labels])), avatarHue: hue(c.id), initials: initials(c.name),
    })),
  };
  await writeFile(out("assets/data.js"), `window.CATALOG = ${jsonForScript(catalogData)};\n`);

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
    <h1>Штукатуры и маляры рядом с вами</h1>
    <p>${contractors.length ? `${contractors.length} ${plural(contractors.length, "мастер", "мастера", "мастеров")} · ` : ""}штукатурные и малярные работы: ${cityList}</p>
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
      <section class="consult" id="consult" hidden aria-label="Консультант по подбору мастера">
        <div class="consult-head">
          <div>
            <h2>Подберу мастера под вашу задачу</h2>
            <p class="muted">Расскажите своими словами — уточню детали, объясню разницу между вариантами и покажу подходящих мастеров</p>
          </div>
          <button type="button" class="link" id="consultReset" hidden>Начать заново</button>
        </div>
        <div class="consult-log" id="consultLog" aria-live="polite"></div>
        <form class="consult-form" id="consultForm">
          <textarea id="consultInput" rows="1" maxlength="1500" placeholder="Опишите задачу…" aria-label="Ваше сообщение"></textarea>
          <button class="btn" id="consultSend" aria-label="Отправить">Отправить</button>
        </form>
        <p class="consult-note muted">Отвечает ИИ-консультант. Он может ошибаться — итоговую смету назовёт мастер после осмотра.</p>
      </section>`}
      <p id="count" class="count"></p>
      <div id="list" class="grid"></div>
    </section>
  </div>
${nav.length ? `
  <section class="useful" aria-label="Полезное">
    <h2>Полезное перед ремонтом</h2>
    <div class="useful-grid">${nav.map((n) => `
      <div class="useful-col"><a class="card-tex" href="${n.id}/" style="display:block;background-image:url(assets/tex/${n.id === "dekor" ? "venetian" : n.id === "kalkulyator" ? "calc" : "plaster"}.svg)" aria-hidden="true" tabindex="-1"></a><h3><a href="${n.id}/">${esc(n.name)}</a></h3><ul>${n.pages.slice(0, 6).map((p) => `<li><a href="${n.id}/${p.slug}/">${esc(p.h1 || p.title)}</a></li>`).join("")}</ul>${n.pages.length > 6 ? `<p><a href="${n.id}/">Все материалы (${n.pages.length}) →</a></p>` : ""}</div>`).join("")}
    </div>
  </section>` : ""}
${contractors.length ? `
  <nav class="all-masters" aria-label="Все мастера">
    <h2>Все мастера</h2>
    <ul>${contractors.map((c) => `<li><a href="m/${c.slug}/">${esc(c.name)}</a></li>`).join("")}</ul>
  </nav>` : ""}
</main>`;

  await writeFile(out("index.html"), page({
    title: config.title, description: config.description, canonical: BASE_URL + "/", root: "",
    body: indexBody,
    footerExtra: staticOnly ? "" : `\n    <p class="muted">Вы мастер из каталога? <a href="edit/">Редактировать свою визитку</a></p>`,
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
      <div class="areas-list">${whereHtml}</div>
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
    }));
  }

  // --- Контентный раздел: советы, калькуляторы, декор, цены
  const content = await buildContent({ ROOT_DIR: fileURLToPath(ROOT), out: OUT, page, config, BASE_URL, staticOnly, meta: m });

  // --- Админка и кабинет владельца (только при работе через сервер)
  if (!staticOnly) {
    const panelPage = (dir, title, script) => writeFile(out(`${dir}/index.html`), page({
      title, description: title, canonical: `${BASE_URL}/${dir}/`, root: "../", noindex: true,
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
    title: "Страница не найдена", description: config.description, canonical: BASE_URL + "/", root: BASE_PATH, noindex: true,
    body: `<main class="container"><section class="hero"><h1>Страница не найдена</h1><p><a href="${BASE_PATH}">Перейти в каталог мастеров</a></p></section></main>`,
  }));
  const today = new Date().toISOString().slice(0, 10);
  await writeFile(out("sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[BASE_URL + "/", ...content.urls, ...contractors.map((c) => `${BASE_URL}/m/${c.slug}/`)].map((u) => `  <url><loc>${esc(u)}</loc><lastmod>${today}</lastmod></url>`).join("\n")}
</urlset>
`);
  await writeFile(out("robots.txt"), staticOnly ? "User-agent: *\nDisallow: /\n"
    : `User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /edit/\nDisallow: /api/\nSitemap: ${BASE_URL}/sitemap.xml\n`);
  await writeFile(out(".nojekyll"), "");

  // Подмена dist/ целиком
  const OLD = path(`dist.old-${process.pid}-${Date.now()}`);
  if (existsSync(DIST)) await rename(DIST, OLD);
  await rename(OUT, DIST);
  await rm(OLD, { recursive: true, force: true });

  if (!quiet) console.log(`✓ Собрано: ${contractors.length} мастеров, ${services.length} видов работ, ${cities.length} города, ${areas.length} районов → dist/${staticOnly ? " (статическая версия)" : ""}`);
  return { contractors: contractors.length };
}

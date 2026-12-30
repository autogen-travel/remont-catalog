// Гео-страницы: /moskva/ (город) и /moskva/shtukaturka-sten/ (город × вид работ).
// Всё строится из реальных данных каталога: мастера, их цены и районы.
// Страница открыта для поиска, только когда в ней достаточно мастеров (иначе — «пустой шаблон», это вредит сайту):
//   GEO_MIN_SERVICE (по умолчанию 3) — мастеров по виду работ в городе; GEO_MIN_CITY (5) — мастеров в городе.
// До порога страница работает для посетителей (подбор, консультант), но noindex и не в sitemap.

import { join } from "node:path";
import { esc, rub, years, plural } from "./util.mjs";
import { consultBlock } from "./pages.mjs";
import { textureFor } from "./textures.mjs";

/** Города: адрес раздела и падежи */
export const CITY_SEO = {
  msk: { slug: "moskva", name: "Москва", in: "в Москве", short: "Москва" },
  spb: { slug: "sankt-peterburg", name: "Санкт-Петербург", in: "в Санкт-Петербурге", short: "Петербург" },
  nn: { slug: "nizhniy-novgorod", name: "Нижний Новгород", in: "в Нижнем Новгороде", short: "Нижний Новгород" },
  kzn: { slug: "kazan", name: "Казань", in: "в Казани", short: "Казань" },
};

const MIN_SERVICE = Number(process.env.GEO_MIN_SERVICE ?? 3);
const MIN_CITY = Number(process.env.GEO_MIN_CITY ?? 5);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const jsonLd = (v) => `<script type="application/ld+json">${JSON.stringify(v).replace(/</g, "\\u003c")}</script>`;
const PIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';

/** Адреса гео-страниц — для ссылок из статей и шапки */
/** svc — вид работ из справочника (нужен slug); без него — страница города */
export const geoUrl = (cityId, svc) => `${CITY_SEO[cityId].slug}/${svc?.slug ? svc.slug + "/" : ""}`;

/**
 * @returns {{urls: {loc, lastmod}[], indexable: Set<string>}} indexable — «msk» и «msk|plaster_beacons», открытые для поиска
 */
export async function buildGeo({ out, page, config, BASE_URL, staticOnly, meta, contractors, avatar, contentPages }) {
  const { cities } = meta;
  const services = meta.services.filter((x) => x.slug);
  const catalogLabel = config.catalogLabel || "Мастера";
  const urls = [], indexable = new Set();
  const svcByKey = Object.fromEntries(services.map((s) => [s.key, s]));
  const crumbs = (items) => `<nav class="crumbs" aria-label="Навигация">${items.map(([t, u], i) =>
    i === items.length - 1 ? `<span>${esc(t)}</span>` : `<a href="${u}">${esc(t)}</a>`).join(" › ")}</nav>`;
  const crumbsLd = (items) => ({ "@context": "https://schema.org", "@type": "BreadcrumbList",
    itemListElement: items.map(([t, , abs], i) => ({ "@type": "ListItem", position: i + 1, name: t, ...(abs && { item: abs }) })) });
  const inCity = (c, cityId) => c.where.some((w) => w.city === cityId);
  const lastmodOf = (ms) => ms.map((c) => (c.updatedAt || "").slice(0, 10)).filter(Boolean).sort().pop();
  const masterCard = (c, cityId, root, key) => {
    const w = c.where.find((x) => x.city === cityId);
    const own = services.filter((s) => c.prices[s.key] != null);
    const shown = key ? [svcByKey[key], ...own.filter((s) => s.key !== key)].slice(0, 3) : own.slice(0, 3);
    return `<article class="geo-master">
      <a class="geo-master-head" href="${root}m/${esc(c.slug)}/">${avatar(c, root)}<span><b>${esc(c.name)}</b><span class="muted small">Опыт ${years(c.experience)}</span></span></a>
      <ul class="prices">${shown.map((s) => `<li${s.key === key ? ' class="active"' : ""}><span>${esc(s.name)}</span><b>${rub(c.prices[s.key])} / ${esc(s.unit)}</b></li>`).join("")}</ul>
      <p class="geo-master-where small muted">${PIN}${w?.all ? `Весь город` : esc((w?.labels || []).slice(0, 4).join(", ")) + ((w?.labels.length || 0) > 4 ? ` и ещё ${w.labels.length - 4}` : "")}</p>
      <a class="btn btn-ghost" href="${root}m/${esc(c.slug)}/">Контакты и цены</a>
    </article>`;
  };
  const topAreas = (ms, cityId) => {
    const cnt = new Map();
    for (const c of ms) for (const l of c.where.find((w) => w.city === cityId)?.labels || []) cnt.set(l, (cnt.get(l) || 0) + 1);
    return [...cnt].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([l]) => l);
  };
  const articlesFor = (key) => contentPages.filter((p) => p.service === key).slice(0, 4);
  const articleCards = (list, root) => list.length ? `<section class="related"><h2>Перед тем как звать мастера</h2><div class="content-cards">${list.map((p) =>
    `<a class="content-card" href="${root}${p.section}/${p.slug}/"><span class="card-tex" style="background-image:url(${root}assets/tex/${textureFor(p, meta.serviceByKey)}.svg)"></span><span class="card-body"><b>${esc(p.h1 || p.title)}</b><span class="muted small">${esc(p.lead || p.description)}</span></span></a>`).join("")}</div></section>` : "";

  for (const city of cities) {
    const C = CITY_SEO[city.id];
    if (!C) continue;
    const cityMasters = contractors.filter((c) => inCity(c, city.id)).sort((a, b) => b.experience - a.experience);
    const cityOpen = cityMasters.length >= MIN_CITY;
    if (cityOpen) indexable.add(city.id);
    const svcStats = services.map((s) => {
      const ms = cityMasters.filter((c) => c.prices[s.key] != null);
      const prices = ms.map((c) => c.prices[s.key]);
      return { s, ms, min: prices.length ? Math.min(...prices) : null, med: prices.length ? median(prices) : null, max: prices.length ? Math.max(...prices) : null, open: ms.length >= MIN_SERVICE };
    });

    // --- город × вид работ
    for (const st of svcStats) {
      const { s, ms } = st;
      const S = { ...s, h1: s.h1 || s.name, who: s.who || config.who, about: s.about || s.name.toLowerCase() };
      const root = "../../";
      const abs = `${BASE_URL}/${geoUrl(city.id, s)}`;
      if (st.open) indexable.add(city.id + "|" + s.key);
      const h1 = `${S.h1} ${C.in}`;
      const items = [[catalogLabel, root, BASE_URL + "/"], [C.name, `${root}${C.slug}/`, `${BASE_URL}/${C.slug}/`], [S.h1]];
      const priceLine = ms.length ? `${ms.length} ${plural(ms.length, "мастер", "мастера", "мастеров")} в каталоге · цены от ${rub(st.min)} за ${s.unit}` : "";
      const title = `${h1}${st.min ? ` — цены от ${rub(st.min)}/${s.unit}` : ""}, мастера | ${config.shortTitle}`;
      const description = ms.length
        ? `${S.h1} ${C.in}: ${ms.length} ${plural(ms.length, "мастер", "мастера", "мастеров")} с ценами от ${rub(st.min)} за ${s.unit}${st.med ? `, обычно около ${rub(st.med)}` : ""}. Районы работы, опыт и контакты. Бесплатный подбор исполнителя под вашу задачу.`
        : `${S.h1} ${C.in}: подберём ${S.who} под вашу задачу — опишите объём и состояние стен, консультант уточнит детали и подскажет, на что смотреть при выборе.`;
      const areas = topAreas(ms, city.id);
      const others = cities.filter((x) => x.id !== city.id && CITY_SEO[x.id]);
      const body = `
<main class="container content geo">
  <header class="page-hero" style="--tex:url(${root}assets/tex/${(s.texture || "plaster")}.svg)">
    <div class="page-hero-text">
      ${crumbs(items)}
      <a class="sec-chip" href="${root}${C.slug}/">${PIN}${esc(C.name)}</a>
      <h1>${esc(h1)}</h1>
      <p class="page-lead">${esc(S.about[0].toUpperCase() + S.about.slice(1))}.${ms.length ? "" : ` Опишите задачу — подберём ${esc(S.who)} ${esc(C.in)}.`}</p>
      ${priceLine ? `<p class="page-meta">${esc(priceLine)}</p>` : ""}
    </div>
  </header>
  ${ms.length ? `
  <section class="geo-list">
    <div class="geo-list-head"><h2>Мастера ${esc(C.in)}</h2><a href="${root}#c=${city.id}&s=${s.key}">Все с фильтрами по району и метро →</a></div>
    <div class="geo-masters">${ms.slice(0, 12).map((c) => masterCard(c, city.id, root, s.key)).join("")}</div>
  </section>
  ${ms.length >= MIN_SERVICE ? `
  <section class="geo-facts">
    <div class="geo-fact"><span class="muted small">Минимальная цена</span><b>${rub(st.min)}</b><span class="muted small">за ${esc(s.unit)}</span></div>
    <div class="geo-fact"><span class="muted small">Обычно</span><b>${rub(st.med)}</b><span class="muted small">медиана по ${ms.length} ${plural(ms.length, "мастеру", "мастерам", "мастерам")}</span></div>
    <div class="geo-fact"><span class="muted small">Максимальная</span><b>${rub(st.max)}</b><span class="muted small">за ${esc(s.unit)}</span></div>
    <p class="geo-facts-note small muted">По ценам мастеров из каталога. Итоговую смету мастер называет после осмотра: она зависит от состояния стен, толщины слоя и объёма.</p>
  </section>` : ""}
  ${areas.length ? `<section class="geo-areas"><h2>Где работают</h2><p>${areas.map((a) => `<span class="tag">${esc(a)}</span>`).join(" ")}</p></section>` : ""}` : ""}
  ${consultBlock({ root, whoPlural: config.whoPlural, who: config.who, service: s.key, serviceName: s.name, staticOnly, catalogHref: `${root}#c=${city.id}&s=${s.key}`,
    who: config.who, greeting: `Здравствуйте! Помогу найти ${S.who} ${C.in}. Опишите задачу своими словами: что за помещение, площадь, какие сейчас стены — подберу подходящих мастеров и подскажу, что уточнить.`,
    context: `страница «${h1}» (город ${C.name}, вид работ ${s.key})` })}
  ${articleCards(articlesFor(s.key), root)}
  <nav class="geo-links">
    <div><h2>${esc(S.h1)} в других городах</h2><p>${others.map((x) => `<a href="${root}${geoUrl(x.id, s)}">${esc(CITY_SEO[x.id].name)}</a>`).join("")}</p></div>
    <div><h2>Другие работы ${esc(C.in)}</h2><p>${svcStats.filter((x) => x.s.key !== s.key).map((x) => `<a href="${root}${geoUrl(city.id, x.s)}">${esc((x.s.h1 || x.s.name))}${x.ms.length ? ` <small>${x.ms.length}</small>` : ""}</a>`).join("")}</p></div>
  </nav>
</main>`;
      const ld = [crumbsLd(items), ms.length && {
        "@context": "https://schema.org", "@type": "Service", name: h1, serviceType: s.name, areaServed: { "@type": "City", name: C.name },
        ...(ms.length >= MIN_SERVICE && { offers: { "@type": "AggregateOffer", priceCurrency: "RUB", lowPrice: st.min, highPrice: st.max, offerCount: ms.length } }),
      }].filter(Boolean);
      out.write(join(C.slug, S.slug, "index.html"), page({
        title, description, canonical: abs, root, head: ld.map(jsonLd).join("\n"), body, noindex: !st.open, city: city.id, geoService: s.key, ogImage: "default",
        scripts: staticOnly ? "" : `<script src="${root}assets/chat.js"></script>`,
      }));
      if (st.open) urls.push({ loc: abs, lastmod: lastmodOf(ms) });
    }

    // --- город
    const root = "../";
    const abs = `${BASE_URL}/${C.slug}/`;
    const items = [[catalogLabel, root, BASE_URL + "/"], [C.name]];
    const body = `
<main class="container content geo">
  <header class="page-hero is-hub" style="--tex:url(${root}assets/tex/plaster.svg)">
    <div class="page-hero-text">
      ${crumbs(items)}
      <span class="sec-chip">${PIN}${esc(C.name)}</span>
      <h1>${esc(config.whoPlural || config.shortTitle)} ${esc(C.in)}</h1>
      <p class="page-lead">${cityMasters.length ? `${cityMasters.length} ${plural(cityMasters.length, "мастер", "мастера", "мастеров")} с ценами, районами работы и контактами.` : "Каталог наполняется."} Опишите задачу — подберём исполнителя ${esc(C.in)}.</p>
    </div>
  </header>
  <section class="geo-services">
    <h2>Виды работ</h2>
    <div class="geo-svc-grid">${svcStats.map((x) => `<a class="geo-svc" href="${x.s.slug}/"><b>${esc((x.s.h1 || x.s.name))}</b><span class="muted small">${x.ms.length ? `${x.ms.length} ${plural(x.ms.length, "мастер", "мастера", "мастеров")} · от ${rub(x.min)}/${esc(x.s.unit)}` : "подбор мастера"}</span></a>`).join("")}</div>
  </section>
  ${cityMasters.length ? `
  <section class="geo-list">
    <div class="geo-list-head"><h2>Мастера ${esc(C.in)}</h2><a href="${root}#c=${city.id}">Все с фильтрами по району и метро →</a></div>
    <div class="geo-masters">${cityMasters.slice(0, 12).map((c) => masterCard(c, city.id, root)).join("")}</div>
  </section>` : ""}
  ${consultBlock({ root, whoPlural: config.whoPlural, who: config.who, staticOnly, catalogHref: `${root}#c=${city.id}`,
    greeting: `Здравствуйте! Помогу подобрать ${config.who || "мастера"} ${C.in}. Опишите задачу своими словами — что нужно сделать и где, — подберу мастеров и подскажу, что уточнить.`,
    context: `страница города ${C.name}` })}
  <nav class="geo-links"><div><h2>Другие города</h2><p>${cities.filter((x) => x.id !== city.id && CITY_SEO[x.id]).map((x) => `<a href="${root}${geoUrl(x.id)}">${esc(CITY_SEO[x.id].name)}</a>`).join("")}</p></div></nav>
</main>`;
    out.write(join(C.slug, "index.html"), page({
      title: `${config.whoPlural || config.shortTitle} ${C.in} — цены и контакты | ${config.shortTitle}`,
      description: `${config.whoPlural || config.shortTitle} ${C.in}: ${cityMasters.length ? `${cityMasters.length} ${plural(cityMasters.length, "мастер", "мастера", "мастеров")}, ` : ""}${services.slice(0, 5).map((x) => (x.h1 || x.name).toLowerCase()).join(", ")}. Цены, районы работы, бесплатный подбор исполнителя.`,
      canonical: abs, root, head: jsonLd(crumbsLd(items)), body, noindex: !cityOpen, city: city.id, ogImage: "default",
      scripts: staticOnly ? "" : `<script src="${root}assets/chat.js"></script>`,
    }));
    if (cityOpen) urls.push({ loc: abs, lastmod: lastmodOf(cityMasters) });
  }
  return { urls, indexable };
}

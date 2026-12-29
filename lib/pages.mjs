// Сборка контентного раздела: /sovety/, /kalkulyator/, /dekor/ (+ /ceny/, когда будут данные)
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { esc } from "./util.mjs";
import { SECTIONS, loadSection, renderMarkdown, plainLead, splitLead, inline, readingMinutes } from "./content.mjs";
import { KINDS, textureSvg, textureFor } from "./textures.mjs";
import { CITY_SEO, SERVICE_SEO, geoUrl } from "./geo.mjs";
import { CALCS, calcHtml } from "../src/calcs.js";

const jsonLd = (v) => `<script type="application/ld+json">${JSON.stringify(v).replace(/</g, "\\u003c")}</script>`;

/** Значки разделов (линейные, 24×24) */
export const SECTION_ICON = {
  sovety: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.8V16h5v-.3c0-.7.4-1.4 1-1.8A6 6 0 0 0 12 3Z"/></svg>',
  kalkulyator: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M8.5 7.5h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01"/></svg>',
  dekor: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14.5 13.5 5a2.1 2.1 0 0 1 3 0l2.5 2.5a2.1 2.1 0 0 1 0 3L9.5 20H4v-5.5Z"/><path d="M12 6.5l5.5 5.5"/></svg>',
  ceny: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12V4h8l10 10-8 8L3 12Z"/><circle cx="7.5" cy="8.5" r="1.5"/></svg>',
};
const TROWEL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 21l6.5-6.5M9 9h11l-6 6H9V9Z"/><path d="M9 15 6 18"/></svg>';

const DEFAULT_STARTERS = {
  wallpaper: ["Поклеить обои в комнате", "Сначала снять старые обои", "Обои под покраску"],
  painting_walls: ["Покрасить стены", "Подготовить стены под покраску", "Сколько стоит покраска"],
  painting_ceiling: ["Покрасить потолок", "Выровнять и покрасить потолок"],
  plaster_beacons: ["Выровнять стены", "Стены сильно кривые", "Сколько стоит штукатурка"],
  plaster_machine: ["Механизированная штукатурка квартиры", "Новостройка, стены с нуля"],
  plaster_cement: ["Штукатурка в ванной под плитку", "Балкон или лоджия"],
  plaster_decor: ["Декоративная штукатурка в гостиной", "Хочу микроцемент в ванной", "Есть фото, как хочу"],
  decor_paint: ["Декоративная покраска стены", "Эффект шёлка"],
  putty_paint: ["Шпаклёвка под покраску", "Шпаклёвка под обои"],
  plaster_facade: ["Штукатурка фасада дома", "Мокрый фасад с утеплением"],
  slopes: ["Откосы на окнах"],
  demolition: ["Снять старую отделку", "Демонтаж штукатурки"],
};

/** Блок подбора мастера: консультант (если сервер) или ссылка на каталог */
export function consultBlock({ root, service, serviceName, title, context, starters, staticOnly, greeting: custom, catalogHref }) {
  const greeting = custom || (serviceName
    ? `Здравствуйте! Помогу найти мастера: ${serviceName.toLowerCase()}. Опишите задачу своими словами и город — подберу подходящих исполнителей из каталога и подскажу, что уточнить.`
    : "Здравствуйте! Помогу подобрать штукатура или маляра. Опишите задачу своими словами и город.");
  const chips = starters?.length ? starters : DEFAULT_STARTERS[service] || ["Выровнять стены", "Покрасить стены", "Поклеить обои"];
  const fallback = `
    <div class="podbor-fallback" id="consultFallback">
      <h2>Подберём мастера под вашу задачу</h2>
      <p>Штукатуры и маляры в Москве, Санкт-Петербурге, Нижнем Новгороде и Казани — с ценами и районами работы.</p>
      <a class="btn btn-lg" href="${catalogHref || root + (service ? `#s=${service}` : "")}">Открыть каталог мастеров</a>
    </div>`;
  if (staticOnly) return `<section class="podbor" id="podbor">${fallback}</section>`;
  return `<section class="podbor" id="podbor">${fallback}
    <section class="consult" id="consult" hidden aria-label="Подбор мастера" data-greeting="${esc(greeting)}" data-starters="${esc(JSON.stringify(chips))}" data-context="${esc(context)}" data-catalog="${catalogHref || root}">
      <div class="consult-head">
        <div>
          <h2>Подберём мастера под вашу задачу</h2>
          <p class="muted">Расскажите, что нужно сделать, — консультант уточнит детали и покажет подходящих мастеров${title ? "" : ""}</p>
        </div>
        <button type="button" class="link" id="consultReset" hidden>Начать заново</button>
      </div>
      <div class="consult-log" id="consultLog" aria-live="polite"></div>
      <form class="consult-form" id="consultForm">
        <textarea id="consultInput" rows="1" maxlength="1500" placeholder="Опишите задачу…" aria-label="Ваше сообщение"></textarea>
        <button class="btn" id="consultSend" aria-label="Отправить">Отправить</button>
      </form>
      <p class="consult-note muted">Отвечает ИИ-консультант. Итоговую смету назовёт мастер после осмотра.</p>
    </section>
  </section>`;
}

const ctaInline = (text, service) => `
<aside class="cta-inline">
  <span class="cta-ico">${TROWEL}</span>
  <p>${esc(text || "Не хотите разбираться сами? Опишите задачу — подберём мастера в вашем городе.")}</p>
  <a class="btn" href="#podbor">Подобрать мастера</a>
</aside>`;

/** Подсветка текущего раздела в оглавлении */
const TOC_JS = `<script>(() => {
  const links = [...document.querySelectorAll(".toc-side a")];
  if (!links.length || !("IntersectionObserver" in window)) return;
  const byId = new Map(links.map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
  const io = new IntersectionObserver((es) => {
    const top = es.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (top) links.forEach((a) => a.classList.toggle("is-active", a === byId.get(top.target.id)));
  }, { rootMargin: "0px 0px -70% 0px" });
  byId.forEach((_, id) => { const h = document.getElementById(id); if (h) io.observe(h); });
})();</script>`;
const DATE_FMT = { day: "numeric", month: "long", year: "numeric" };
const minutesWord = (n) => (n % 10 === 1 && n % 100 !== 11 ? "минута" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "минуты" : "минут");

export async function buildContent({ ROOT_DIR, out, page, config, BASE_URL, staticOnly, meta }) {
  const pages = [];
  for (const s of Object.keys(SECTIONS)) pages.push(...await loadSection(ROOT_DIR, s, { withDrafts: process.env.CONTENT_DRAFTS === "1" }));
  if (!pages.length) return { urls: [], pages };
  const svcName = (k) => meta.serviceByKey[k]?.name;
  const urlOf = (p) => `${p.section}/${p.slug}/`;
  const scripts = (root, hasCalc) => [
    hasCalc && `<script type="module" src="${root}assets/calcs.js"></script>`,
    !staticOnly && `<script src="${root}assets/chat.js"></script>`,
  ].filter(Boolean).join("\n");
  const crumbs = (root, items) => `<nav class="crumbs" aria-label="Навигация">${items.map(([t, u], i) =>
    i === items.length - 1 ? `<span>${esc(t)}</span>` : `<a href="${u}">${esc(t)}</a>`).join(" › ")}</nav>`;
  const crumbsLd = (items) => ({ "@context": "https://schema.org", "@type": "BreadcrumbList",
    itemListElement: items.map(([t, , abs], i) => ({ "@type": "ListItem", position: i + 1, name: t, ...(abs && { item: abs }) })) });
  // фактуры — отдельными SVG-файлами (кэшируются браузером)
  await mkdir(join(out, "assets", "tex"), { recursive: true });
  for (const k of Object.keys(KINDS)) await writeFile(join(out, "assets", "tex", `${k}.svg`), textureSvg(k, { w: 1200, h: 520 }));
  const tex = (root, kind) => `${root}assets/tex/${kind}.svg`;
  const card = (p, root, chip = true) => `<a class="content-card" href="${root}${urlOf(p)}">
    <span class="card-tex" style="background-image:url(${tex(root, textureFor(p))})">${chip ? `<span class="card-chip">${SECTION_ICON[p.section] || ""}${esc(SECTIONS[p.section].name)}</span>` : ""}</span>
    <span class="card-body"><b>${esc(p.h1 || p.title)}</b><span class="muted small">${esc(p.lead || p.description)}</span></span></a>`;

  const urls = [];
  for (const p of pages) p.lead = plainLead(p.body);

  // --- страницы
  for (const p of pages) {
    const root = "../../";
    const abs = `${BASE_URL}/${urlOf(p)}`;
    const sec = SECTIONS[p.section];
    const links = (u) => (u.startsWith("/") ? root + u.slice(1) : u);
    let hasCalc = !!p.calc;
    const { lead, rest } = splitLead(p.body);
    const { html, toc, faq } = renderMarkdown(rest, {
      links,
      directive: (name, arg) => {
        if (name === "cta") return ctaInline(arg, p.service);
        if (name === "calc") { hasCalc = true; return calcHtml(arg); }
        return "";
      },
    });
    const calcTop = p.calc && !/^::calc/m.test(p.body) ? calcHtml(p.calc) : "";
    const related = pages.filter((x) => x !== p)
      .map((x) => [x, (x.service && x.service === p.service ? 2 : 0) + (x.section === p.section ? 1 : 0) + (p.related?.includes(x.slug) ? 5 : 0)])
      .sort((a, b) => b[1] - a[1]).slice(0, 6).map(([x]) => x);
    const items = [["Мастера", root, BASE_URL + "/"], [sec.name, `${root}${p.section}/`, `${BASE_URL}/${p.section}/`], [p.h1 || p.title]];
    const ld = [
      crumbsLd(items),
      { "@context": "https://schema.org", "@type": p.calc ? "WebApplication" : "Article", headline: p.h1 || p.title, description: p.description,
        ...(p.calc ? { applicationCategory: "UtilitiesApplication", operatingSystem: "Any", offers: { "@type": "Offer", price: 0, priceCurrency: "RUB" } }
          : { datePublished: p.published || p.updated, dateModified: p.updated, author: { "@type": "Organization", name: config.shortTitle, url: BASE_URL + "/" },
              publisher: { "@type": "Organization", name: config.shortTitle, logo: { "@type": "ImageObject", url: BASE_URL + "/icon-512.png" } },
              image: `${BASE_URL}/og/${p.section}-${p.slug}.jpg`, mainEntityOfPage: abs }) },
      faq.length && { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) },
    ].filter(Boolean);

    const kind = textureFor(p);
    const isDecor = p.section === "dekor";
    const tocHtml = toc.length >= 3 ? `<ol>${toc.map((t) => `<li><a href="#${t.id}">${esc(t.text)}</a></li>`).join("")}</ol>` : "";
    const body = `
<main class="container content">
  <header class="page-hero${isDecor ? " is-decor" : ""}" style="--tex:url(${tex(root, kind)})">
    <div class="page-hero-text">
      ${crumbs(root, items)}
      <a class="sec-chip" href="${root}${p.section}/">${SECTION_ICON[p.section] || ""}${esc(sec.name)}</a>
      <h1>${esc(p.h1 || p.title)}</h1>
      ${lead ? `<p class="page-lead">${inline(lead, links)}</p>` : ""}
      <p class="page-meta">${p.updated ? `Обновлено ${new Date(p.updated).toLocaleDateString("ru-RU", DATE_FMT)}` : ""}${p.calc ? "" : ` · ${readingMinutes(p.body)} ${minutesWord(readingMinutes(p.body))} чтения`}</p>
    </div>
    ${isDecor ? `<span class="tex-label">Так выглядит фактура — иллюстрация</span>` : ""}
  </header>
  <div class="content-grid">
    <article class="prose">
      ${calcTop}
      ${tocHtml && !p.calc ? `<details class="toc toc-mobile"><summary>Содержание</summary>${tocHtml}</details>` : ""}
      ${html}
    </article>
    <aside class="content-side">
      ${tocHtml && !p.calc ? `<nav class="toc toc-side" aria-label="Содержание"><b>В этой статье</b>${tocHtml}</nav>` : ""}
      <div class="side-cta" style="--tex:url(${tex(root, "plasterDark")})">
        <b>Нужен мастер?</b>
        <p class="small">${p.service ? esc(svcName(p.service)) + " — " : ""}подберём исполнителя <span data-geo-in>в Москве, Петербурге, Нижнем Новгороде или Казани</span>.</p>
        <a class="btn" href="#podbor">Подобрать мастера</a>
      </div>
      ${SERVICE_SEO[p.service] ? `<nav class="side-geo" aria-label="Мастера по городам"><b>${esc(SERVICE_SEO[p.service].h1)} — мастера</b><p>${Object.keys(CITY_SEO).map((c) => `<a href="${root}${geoUrl(c, p.service)}" data-city-link="${c}">${esc(CITY_SEO[c].short)}</a>`).join("")}</p></nav>` : ""}
      ${related.length && (!tocHtml || p.calc) ? `<nav class="side-related"><b>Читайте также</b><ul>${related.slice(0, 5).map((x) => `<li><a href="${root}${urlOf(x)}">${esc(x.h1 || x.title)}</a></li>`).join("")}</ul></nav>` : ""}
    </aside>
  </div>
  ${consultBlock({ root, service: p.service, serviceName: svcName(p.service), title: p.title, context: `«${p.h1 || p.title}» (раздел «${sec.name}»${p.service ? `, вид работ ${p.service}` : ""})`, starters: p.starters?.split("|").map((x) => x.trim()).filter(Boolean), staticOnly })}
  ${related.length ? `<section class="related"><h2>Полезно по теме</h2><div class="content-cards">${related.map((x) => card(x, root)).join("")}</div></section>` : ""}
</main>`;
    await mkdir(join(out, p.section, p.slug), { recursive: true });
    await writeFile(join(out, p.section, p.slug, "index.html"), page({
      title: p.title + " | " + config.shortTitle, description: p.description, canonical: abs, root,
      head: ld.map(jsonLd).join("\n"), body, scripts: scripts(root, hasCalc) + (tocHtml && !p.calc ? TOC_JS : ""), ogType: "article", noindex: p.status !== "published", ogImage: `${p.section}-${p.slug}`,
    }));
    urls.push({ loc: abs, lastmod: (p.updated || "").slice(0, 10) || undefined });
  }

  // --- разделы
  for (const [id, sec] of Object.entries(SECTIONS)) {
    const list = pages.filter((p) => p.section === id);
    if (!list.length) continue;
    const root = "../";
    const items = [["Мастера", root, BASE_URL + "/"], [sec.name]];
    await mkdir(join(out, id), { recursive: true });
    await writeFile(join(out, id, "index.html"), page({
      title: sec.title + " | " + config.shortTitle, description: sec.lead, canonical: `${BASE_URL}/${id}/`, root,
      head: jsonLd(crumbsLd(items)),
      body: `
<main class="container content">
  <header class="page-hero is-hub" style="--tex:url(${tex(root, id === "dekor" ? "venetian" : id === "kalkulyator" ? "calc" : "plaster")})">
    <div class="page-hero-text">
      ${crumbs(root, items)}
      <span class="sec-chip">${SECTION_ICON[id] || ""}${list.length} ${list.length % 10 === 1 && list.length % 100 !== 11 ? "материал" : [2, 3, 4].includes(list.length % 10) && ![12, 13, 14].includes(list.length % 100) ? "материала" : "материалов"}</span>
      <h1>${esc(sec.title)}</h1>
      <p class="page-lead">${esc(sec.lead)}</p>
    </div>
  </header>
  <div class="content-cards">${list.map((p) => card(p, root, false)).join("")}</div>
  ${consultBlock({ root, title: sec.title, context: `раздел «${sec.name}»`, staticOnly })}
</main>`,
      scripts: scripts(root, false), ogImage: id,
    }));
    urls.push({ loc: `${BASE_URL}/${id}/`, lastmod: list.map((p) => String(p.updated || "").slice(0, 10)).filter(Boolean).sort().pop() });
  }
  return { urls, pages };
}

/** Навигация по разделам для шапки и главной */
export function sectionNav(pages) {
  return Object.entries(SECTIONS).filter(([id]) => pages.some((p) => p.section === id)).map(([id, s]) => ({ id, name: s.name, title: s.title, lead: s.lead, pages: pages.filter((p) => p.section === id) }));
}
export { CALCS, DEFAULT_STARTERS };

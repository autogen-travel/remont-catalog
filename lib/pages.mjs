// Сборка контентного раздела: /sovety/, /kalkulyator/, /dekor/ (+ /ceny/, когда будут данные)
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { esc } from "./util.mjs";
import { SECTIONS, loadSection, renderMarkdown, plainLead } from "./content.mjs";
import { CALCS, calcHtml } from "../src/calcs.js";

const jsonLd = (v) => `<script type="application/ld+json">${JSON.stringify(v).replace(/</g, "\\u003c")}</script>`;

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
function consultBlock({ root, service, serviceName, title, context, starters, staticOnly }) {
  const greeting = serviceName
    ? `Здравствуйте! Помогу найти мастера: ${serviceName.toLowerCase()}. Опишите задачу своими словами и город — подберу подходящих исполнителей из каталога и подскажу, что уточнить.`
    : "Здравствуйте! Помогу подобрать штукатура или маляра. Опишите задачу своими словами и город.";
  const chips = starters?.length ? starters : DEFAULT_STARTERS[service] || ["Выровнять стены", "Покрасить стены", "Поклеить обои"];
  const fallback = `
    <div class="podbor-fallback" id="consultFallback">
      <h2>Подберём мастера под вашу задачу</h2>
      <p>Штукатуры и маляры в Москве, Санкт-Петербурге, Нижнем Новгороде и Казани — с ценами и районами работы.</p>
      <a class="btn btn-lg" href="${root}${service ? `#s=${service}` : ""}">Открыть каталог мастеров</a>
    </div>`;
  if (staticOnly) return `<section class="podbor" id="podbor">${fallback}</section>`;
  return `<section class="podbor" id="podbor">${fallback}
    <section class="consult" id="consult" hidden aria-label="Подбор мастера" data-greeting="${esc(greeting)}" data-starters="${esc(JSON.stringify(chips))}" data-context="${esc(context)}" data-catalog="${root}">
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
  <p>${esc(text || "Не хотите разбираться сами? Опишите задачу — подберём мастера в вашем городе.")}</p>
  <a class="btn" href="#podbor">Подобрать мастера</a>
</aside>`;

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
  const card = (p, root) => `<a class="content-card" href="${root}${urlOf(p)}"><b>${esc(p.h1 || p.title)}</b><span class="muted small">${esc(p.lead || p.description)}</span></a>`;

  const urls = [];
  for (const p of pages) p.lead = plainLead(p.body);

  // --- страницы
  for (const p of pages) {
    const root = "../../";
    const abs = `${BASE_URL}/${urlOf(p)}`;
    const sec = SECTIONS[p.section];
    const links = (u) => (u.startsWith("/") ? root + u.slice(1) : u);
    let hasCalc = !!p.calc;
    const { html, toc, faq } = renderMarkdown(p.body, {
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
          : { datePublished: p.published || p.updated, dateModified: p.updated, author: { "@type": "Organization", name: config.shortTitle }, mainEntityOfPage: abs }) },
      faq.length && { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) },
    ].filter(Boolean);

    const body = `
<main class="container content">
  ${crumbs(root, items)}
  <div class="content-grid">
    <article class="prose">
      <h1>${esc(p.h1 || p.title)}</h1>
      ${p.updated ? `<p class="meta muted small">Обновлено ${new Date(p.updated).toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" })}</p>` : ""}
      ${calcTop}
      ${toc.length >= 3 && !p.calc ? `<nav class="toc" aria-label="Содержание"><b>Содержание</b><ol>${toc.map((t) => `<li><a href="#${t.id}">${esc(t.text)}</a></li>`).join("")}</ol></nav>` : ""}
      ${html}
    </article>
    <aside class="content-side">
      <div class="side-cta">
        <b>Нужен мастер?</b>
        <p class="small">${p.service ? esc(svcName(p.service)) + " — " : ""}подберём исполнителя в Москве, Петербурге, Нижнем Новгороде или Казани.</p>
        <a class="btn" href="#podbor">Подобрать мастера</a>
      </div>
      ${related.length ? `<nav class="side-related"><b>Читайте также</b><ul>${related.slice(0, 5).map((x) => `<li><a href="${root}${urlOf(x)}">${esc(x.h1 || x.title)}</a></li>`).join("")}</ul></nav>` : ""}
    </aside>
  </div>
  ${consultBlock({ root, service: p.service, serviceName: svcName(p.service), title: p.title, context: `«${p.h1 || p.title}» (раздел «${sec.name}»${p.service ? `, вид работ ${p.service}` : ""})`, starters: p.starters?.split("|").map((x) => x.trim()).filter(Boolean), staticOnly })}
  ${related.length ? `<section class="related"><h2>Полезно по теме</h2><div class="content-cards">${related.map((x) => card(x, root)).join("")}</div></section>` : ""}
</main>`;
    await mkdir(join(out, p.section, p.slug), { recursive: true });
    await writeFile(join(out, p.section, p.slug, "index.html"), page({
      title: p.title + " | " + config.shortTitle, description: p.description, canonical: abs, root,
      head: ld.map(jsonLd).join("\n"), body, scripts: scripts(root, hasCalc), ogType: "article", noindex: p.status !== "published",
    }));
    urls.push(abs);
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
  ${crumbs(root, items)}
  <section class="hero"><h1>${esc(sec.title)}</h1><p>${esc(sec.lead)}</p></section>
  <div class="content-cards">${list.map((p) => card(p, root)).join("")}</div>
  ${consultBlock({ root, title: sec.title, context: `раздел «${sec.name}»`, staticOnly })}
</main>`,
      scripts: scripts(root, false),
    }));
    urls.push(`${BASE_URL}/${id}/`);
  }
  return { urls, pages };
}

/** Навигация по разделам для шапки и главной */
export function sectionNav(pages) {
  return Object.entries(SECTIONS).filter(([id]) => pages.some((p) => p.section === id)).map(([id, s]) => ({ id, name: s.name, title: s.title, lead: s.lead, pages: pages.filter((p) => p.section === id) }));
}
export { CALCS };

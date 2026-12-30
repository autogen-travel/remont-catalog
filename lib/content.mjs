// Контентный раздел: страницы из content/<сайт>/<раздел>/<slug>.md
//
// Формат файла — «шапка» и Markdown:
//   ---
//   title: Какую шпаклёвку выбрать для стен        ← <title> и заголовок
//   h1: …                                           ← если отличается от title
//   description: …                                  ← meta description
//   query: какая шпаклевка для стен                 ← главный запрос (для отчётов)
//   service: putty_paint                            ← вид работ: контекст для подбора мастера
//   status: draft | published                       ← черновики не публикуются
//   updated: 2026-12-29
//   ---
//
// Markdown: ## и ### заголовки, абзацы, списки (- и 1.), таблицы, **жирный**, *курсив*, [ссылки](url),
// > примечания, картинки отдельной строкой ![подпись](/photos/a-….jpg), и директивы на отдельной строке:
//   ::cta Текст призыва             ← врезка «подберём мастера» с консультантом
//   ::calc oboi                      ← калькулятор из src/calcs.js
//   ::faq                            ← дальше вопросы «### Вопрос?» + ответ — размечаются как FAQ
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { esc } from "./util.mjs";

export const SECTIONS = {
  sovety: { name: "Советы", title: "Советы по штукатурке, шпаклёвке и покраске", lead: "Ответы на частые вопросы о выравнивании стен, материалах и подготовке под отделку — коротко и по делу." },
  kalkulyator: { name: "Калькуляторы", title: "Калькуляторы ремонта: материалы и стоимость работ", lead: "Посчитайте, сколько нужно штукатурки, шпаклёвки, грунта, краски и обоев, и во что обойдётся работа мастера." },
  dekor: { name: "Декор", title: "Декоративная штукатурка: виды и фактуры", lead: "Венецианская, микроцемент, шёлк, травертин, короед — как выглядят, где уместны, сколько стоят и как выбрать мастера." },
  ceny: { name: "Цены", title: "Цены на штукатурные и малярные работы", lead: "Сколько стоят работы штукатура и маляра в Москве, Санкт-Петербурге, Нижнем Новгороде и Казани." },
};

export function parseFrontmatter(src) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  if (!m) return { meta: {}, body: src };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^["'](.*)["']$/, "$1");
  }
  return { meta, body: src.slice(m[0].length) };
}

/** Все страницы раздела; черновики — только если withDrafts */
export async function loadSection(root, section, { withDrafts = false, site = "shtukaturka" } = {}) {
  const dir = join(root, "content", site, section);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of (await readdir(dir)).filter((f) => f.endsWith(".md")).sort()) {
    const { meta, body } = parseFrontmatter(await readFile(join(dir, f), "utf8"));
    if (meta.status !== "published" && !withDrafts) continue;
    out.push({ ...meta, slug: f.replace(/\.md$/, ""), section, body });
  }
  return out.sort((a, b) => (+a.order || 999) - (+b.order || 999) || a.title.localeCompare(b.title, "ru"));
}

// ---------- Markdown ----------
export const slugify = (s) => s.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

export function inline(s, links) {
  let out = esc(s);
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => {
    const href = links ? links(u) : u;
    const ext = /^https?:/.test(href);
    return `<a href="${href}"${ext ? ' target="_blank" rel="noopener"' : ""}>${t}</a>`;
  });
  return out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, "$1<em>$2</em>");
}

/**
 * Markdown → { html, toc:[{id,text}], faq:[{q,a}] }
 * directive(name, arg) → HTML для ::cta / ::calc; links(url) — переписать относительные ссылки
 */
export function renderMarkdown(src, { directive = () => "", links } = {}) {
  const lines = src.replace(/\r/g, "").split("\n");
  const html = [], toc = [], faq = [];
  let inFaq = false, curQ = null, qOpen = false;
  const closeQ = () => (qOpen ? ((qOpen = false), "</div></details>") : "");
  const flushQ = (answerHtml) => { if (curQ) { curQ.a += answerHtml; } };
  let i = 0;
  const push = (h, text) => { html.push(h); if (inFaq && curQ && text !== undefined) curQ.text += text + " "; };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m;
    if ((m = /^::(\w+)\s*(.*)$/.exec(line))) {
      if (m[1] === "faq") { inFaq = true; html.push(`<section class="faq"><h2 id="voprosy">Частые вопросы</h2>`); toc.push({ id: "voprosy", text: "Частые вопросы" }); }
      else html.push(directive(m[1], m[2].trim()));
      i++; continue;
    }
    if ((m = /^(#{2,3})\s+(.+)$/.exec(line))) {
      const level = m[1].length, text = m[2].trim();
      if (inFaq && level === 2) { html.push(closeQ() + `</section>`); inFaq = false; }
      const id = slugify(text);
      if (inFaq && level === 3) {
        html.push(closeQ());
        curQ = { q: text, text: "" }; faq.push(curQ); qOpen = true;
        html.push(`<details class="faq-item" id="${id}"><summary><h3>${inline(text, links)}</h3></summary><div class="faq-a">`);
      } else {
        if (level === 2) toc.push({ id, text });
        html.push(`<h${level} id="${id}">${inline(text, links)}</h${level}>`);
      }
      i++; continue;
    }
    if (/^\|.*\|\s*$/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(rows[0]);
      const body = rows.slice(/^\|[\s:|-]+\|$/.test(rows[1] || "") ? 2 : 1).map(cells);
      push(`<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th>${inline(c, links)}</th>`).join("")}</tr></thead><tbody>${
        body.map((r) => `<tr>${r.map((c) => `<td>${inline(c, links)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`,
      body.map((r) => r.join(" — ")).join("; "));
      continue;
    }
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items = [];
      while (i < lines.length && (/^\s*[-*]\s+/.test(lines[i]) || /^\s*\d+[.)]\s+/.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (/^\s{2,}\S/.test(lines[i]) && !/^\s*([-*]|\d+[.)])\s+/.test(lines[i])) items[items.length - 1] += " " + lines[i].trim();
        else items.push(lines[i].replace(/^\s*([-*]|\d+[.)])\s+/, ""));
        i++;
      }
      const tag = ordered ? "ol" : "ul";
      push(`<${tag}>${items.map((t) => `<li>${inline(t, links)}</li>`).join("")}</${tag}>`, items.join("; "));
      continue;
    }
    if ((m = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line))) {
      const src = links ? links(m[2]) : m[2];
      push(`<figure><img src="${esc(src)}" alt="${esc(m[1])}" loading="lazy">${m[1] ? `<figcaption>${esc(m[1])}</figcaption>` : ""}</figure>`, m[1]);
      i++; continue;
    }
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
      push(`<aside class="note">${inline(buf.join(" "), links)}</aside>`, buf.join(" "));
      continue;
    }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(#{2,3}\s|::|\||>|!\[|\s*[-*]\s|\s*\d+[.)]\s)/.test(lines[i])) buf.push(lines[i++].trim());
    push(`<p>${inline(buf.join(" "), links)}</p>`, buf.join(" "));
  }
  if (inFaq) html.push(closeQ() + `</section>`);
  flushQ("");
  return { html: html.join("\n"), toc, faq: faq.map((f) => ({ q: f.q, a: f.text.trim() })) };
}

/** Первый абзац без разметки — для описаний карточек */
export function plainLead(body, max = 180) {
  const p = body.split(/\n{2,}/).find((x) => x.trim() && !/^(#|::|\||>|-|\d+\.)/.test(x.trim())) || "";
  const t = p.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max).replace(/\s+\S*$/, "") + "…" : t;
}

/** Отделить вводный абзац (если тело с него начинается) — он уходит в шапку страницы */
export function splitLead(body) {
  const m = /^\s*((?:(?!#|::|\||>|\s*[-*]\s|\s*\d+[.)]\s)[^\n]+\n?)+)/.exec(body);
  if (!m) return { lead: "", rest: body };
  return { lead: m[1].replace(/\s+/g, " ").trim(), rest: body.slice(m[0].length) };
}

/** Минут чтения */
export const readingMinutes = (body) => Math.max(1, Math.round(body.split(/\s+/).length / 170));

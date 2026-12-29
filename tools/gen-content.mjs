// Черновики страниц через DeepSeek по плану content/plan.json → content/<раздел>/<slug>.md (status: draft)
//   node tools/gen-content.mjs                 — все страницы плана, которых ещё нет
//   node tools/gen-content.mjs slug1 slug2     — конкретные (перезапишет черновик, опубликованные не трогает)
//   --dry                                      — показать промпт первой страницы и выйти
// После генерации черновик вычитывается вручную и получает status: published.
import "../lib/env.mjs";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { parseFrontmatter } from "../lib/content.mjs";

const ROOT = new URL("../", import.meta.url);
const MODEL = process.env.WRITER_MODEL || "deepseek-v4-pro";
const API = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/$/, "");
const SITE = process.env.SITE || "shtukaturka"; // какой сайт сетки
const plan = JSON.parse(readFileSync(new URL(`content/${SITE}/plan.json`, ROOT), "utf8"));
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const DRY = process.argv.includes("--dry");

// --- семантика: все фразы с частотами
const phrases = new Map();
for (const line of readFileSync(new URL("data/semantics/queries.csv", ROOT), "utf8").trim().split("\n").slice(1)) {
  const m = line.match(/^("(?:[^"]|"")*"|[^;]*);(\d+);/);
  if (m && !line.endsWith(";1")) phrases.set(m[1].replace(/^"|"$/g, ""), +m[2]);
}
const extra = JSON.parse(readFileSync(new URL("data/semantics/extra.json", ROOT), "utf8"));
for (const group of [extra.calc, extra.decor]) for (const v of Object.values(group)) for (const [p, c] of v.top) phrases.set(p, Math.max(c, phrases.get(p) || 0));
const NOISE = /ваканс|работа |обучен|курс|зарплат|задач|авто|кузов|купить|леруа|петрович|озон|ozon|wildberries|вб |avito|авито/;
const stem = (w) => w.toLowerCase().replace(/ё/g, "е");
function queriesFor(item) {
  const groups = item.match.map((g) => g.split(" ").map(stem)); // [[все слова], [или другие]]
  return [...phrases].filter(([p]) => !NOISE.test(p) && groups.some((ws) => ws.every((w) => p.includes(w))))
    .sort((a, b) => b[1] - a[1]).slice(0, 45);
}

const knowledge = readFileSync(new URL("data/consultant/knowledge.md", ROOT), "utf8");
const siteMap = plan.map((p) => `- /${p.section}/${p.slug}/ — ${p.title}`).join("\n");

const SYSTEM = `Ты — опытный мастер-отделочник (штукатур-маляр, 20 лет практики) и редактор строительного справочника. Пишешь статьи для сайта «Штукатуры и маляры» (каталог мастеров в Москве, Санкт-Петербурге, Нижнем Новгороде и Казани).

Требования к тексту:
- Русский язык, живой и конкретный, как объяснял бы толковый мастер заказчику. Без канцелярита и воды: никаких «в современном мире», «не секрет, что», «важно отметить», «играет ключевую роль», «в заключение».
- Первый абзац (2–3 предложения) сразу даёт прямой ответ на главный вопрос страницы.
- Только проверяемые практические факты: толщины слоёв, расход в кг/м², время высыхания, температура, порядок работ, типичные ошибки. Если значение зависит от производителя — дай типичный диапазон и скажи, что точное значение на упаковке.
- Не выдумывай цены в рублях, статистику, исследования, ГОСТы с номерами, если не уверен на 100%. Про стоимость говори, из чего она складывается.
- Марки (Knauf, Волма, Ceresit, Sheetrock и т. п.) упоминай как примеры классов материалов, без рекламы и без «лучшая марка».
- Структура: разделы «## …», где уместно «### …». Хотя бы одна таблица сравнения или пошаговый список, если тема позволяет. Короткие абзацы.
- Ровно один раз, после второго или третьего раздела, вставь отдельной строкой директиву вида:
  ::cta <одно своё предложение-призыв, вытекающее из только что прочитанного раздела: какая проблема читателя → подберём мастера, который её решит. Не копируй формулировки из этой инструкции.>
- Один раздел «## Когда лучше позвать мастера» — честно: что реально сделать самому, а где ошибка дорого обходится. Без запугивания.
- В конце отдельной строкой «::faq», затем 3–5 вопросов в виде «### Вопрос?» и коротких ответов (2–4 предложения). Вопросы бери из списка реальных запросов.
- Естественно используй формулировки из списка запросов (главный запрос — в первом абзаце и одном подзаголовке), без переспама и без перечисления запросов.
- Вставь 2–4 внутренние ссылки Markdown на другие страницы сайта из списка ниже — только там, где это действительно полезно читателю, ссылки вида [текст](/sovety/slug/).
- Объём основного текста: ${"{words}"} слов.
- Не пиши заголовок H1 — он уже есть. Не пиши «Автор», «Источник», дисклеймеры.

Опорные цифры и факты — текст не должен им противоречить (если пишешь другое значение, оно должно быть в этих пределах):
- Гипсовая штукатурка: расход 8,5–9 кг/м² при слое 10 мм; раствор жизнеспособен 45–60 минут (схватывается быстро); слой за один проход 5–50 мм (местами до 80); высыхает около 7 дней при +20 °C и проветривании (ориентир «1 мм в сутки»). Только для помещений с нормальной влажностью.
- Цементная (цементно-песчаная) штукатурка: расход 15–18 кг/м² при 10 мм; раствор жизнеспособен 1,5–3 часа (дольше гипса); слой за проход обычно до 20–30 мм, толще — в несколько слоёв с армирующей сеткой; плитку класть по техлисту, как правило не раньше чем через 1–2 недели; полный набор прочности около 28 дней. Цементную на гипсовую не наносят.
- Машинного нанесения бывают и гипсовые (например, Knauf MP 75), и цементные смеси. Механизированную штукатурку выгодно заказывать от ~100 м² стен; станции нужны вода и 220 или 380 В.
- Шпаклёвка: стартовая гипсовая около 1–1,2 кг/м² на 1 мм; финишная около 1 кг/м² на 1 мм; финишный слой 0,5–1,5 мм; межслойная сушка гипсовой шпаклёвки — обычно от нескольких часов до суток. Под покраску — 2 финишных слоя и шлифовка, под обои достаточно одного.
- Грунтовка глубокого проникновения: 100–200 мл/м², сохнет 1–4 часа; бетоноконтакт: 300–400 г/м², сохнет до суток.
- Интерьерная водно-дисперсионная краска: 0,1–0,15 л/м² на слой, обычно 2 слоя, интервал между слоями — по банке (часто 1–4 часа).
- Обои: флизелиновые клеят с нанесением клея на стену, бумажные и виниловые на бумаге — клей на полотно; после поклейки 24–48 часов без сквозняков при +18…+23 °C; полное высыхание 1–2 суток (тяжёлые — дольше).
- Стеклохолст («паутинка») плотностью 25–50 г/м² — под покраску и шпаклёвку, против мелких трещин; стеклообои плотностью от ~100 г/м² — самостоятельное покрытие под покраску.
- Если не уверен в факте — не пиши его.

Формат ответа строго такой:
TITLE: <title страницы до 65 символов, с главным запросом в начале>
DESCRIPTION: <meta description 140–170 символов: суть ответа + польза>
H1: <заголовок страницы, может совпадать с title>
---
<текст статьи в Markdown>

Страницы сайта для внутренних ссылок:
${siteMap}

Справка для фактов (база знаний консультанта сайта; используй, но не копируй дословно):
${knowledge}`;

function userPrompt(item) {
  const qs = queriesFor(item);
  return `Страница: /${item.section}/${item.slug}/
Главный запрос: ${item.query}
Рабочий заголовок: ${item.title}
${item.calc ? `На странице над текстом стоит онлайн-калькулятор (${item.calc}). Текст объясняет, как пользоваться калькулятором, на чём основан расчёт (формула и нормы), что влияет на результат и как не ошибиться с закупкой. Не вставляй директиву ::calc.\n` : ""}Что раскрыть: ${item.brief}

Реальные запросы из Яндекс Вордстата (запросов в месяц) — страница должна закрывать эти потребности:
${qs.map(([p, c]) => `- ${p} (${c})`).join("\n")}`;
}

async function complete(system, user) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      // Поток: пока модель рассуждает, идут куски reasoning — соединение не простаивает и не рвётся
      const res = await fetch(API + "/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: MODEL, messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 24000, temperature: 0.6, stream: true, stream_options: { include_usage: true } }),
        signal: AbortSignal.timeout(600_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.json().catch(() => ({}))).error?.message}`);
      let text = "", finish = null, usage = null, buf = "";
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        buf += chunk;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith("data:") || line === "data: [DONE]") continue;
          const j = JSON.parse(line.slice(5));
          if (j.usage) usage = j.usage;
          const c = j.choices?.[0];
          if (c?.delta?.content) text += c.delta.content;
          if (c?.finish_reason) finish = c.finish_reason;
        }
      }
      if (finish !== "stop") throw new Error(`ответ оборвался (${finish})`);
      return { text, usage };
    } catch (e) {
      if (attempt === 4) throw e;
      console.error(`  повтор (${e.message})`);
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
}

const todo = plan.filter((p) => (args.length ? args.includes(p.slug) : !existsSync(new URL(`content/${SITE}/${p.section}/${p.slug}.md`, ROOT))));
if (DRY) { console.log(SYSTEM.replace("{words}", "1000–1500") + "\n\n=====\n\n" + userPrompt(todo[0])); process.exit(0); }

let queue = [...todo];
const CONCURRENCY = Number(process.env.GEN_CONCURRENCY) || 4;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (queue.length) {
    const item = queue.shift();
    const file = new URL(`content/${SITE}/${item.section}/${item.slug}.md`, ROOT);
    if (existsSync(file) && parseFrontmatter(readFileSync(file, "utf8")).meta.status === "published") { console.log(`= ${item.slug}: опубликован, пропускаю`); continue; }
    const t0 = Date.now();
    try {
      const { text, usage } = await complete(SYSTEM.replace("{words}", item.words || (item.calc ? "700–1000" : "1000–1500")), userPrompt(item));
      const m = /TITLE:\s*(.+)\n\s*DESCRIPTION:\s*(.+)\n\s*H1:\s*(.+)\n+---\n([\s\S]+)$/.exec(text.trim());
      if (!m) throw new Error("ответ не в формате:\n" + text.slice(0, 300));
      const [, title, description, h1, body] = m;
      const fm = { title: title.trim(), h1: h1.trim(), description: description.trim(), query: item.query, service: item.service || "", calc: item.calc || "",
        status: "draft", updated: new Date().toISOString().slice(0, 10), order: item.order || "", starters: item.starters || "" };
      mkdirSync(new URL(`content/${SITE}/${item.section}/`, ROOT), { recursive: true });
      writeFileSync(file, "---\n" + Object.entries(fm).filter(([, v]) => v !== "").map(([k, v]) => `${k}: ${v}`).join("\n") + "\n---\n\n" + body.trim() + "\n");
      console.log(`✓ ${item.section}/${item.slug} — ${body.split(/\s+/).length} слов, ${Math.round((Date.now() - t0) / 1000)} с, токены ${usage?.prompt_tokens}/${usage?.completion_tokens}`);
    } catch (e) {
      console.error(`✗ ${item.slug}: ${e.message}`);
    }
  }
}));

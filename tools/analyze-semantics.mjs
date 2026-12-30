// Разбор data/semantics/<сайт>/queries.csv по темам → data/semantics/<сайт>/facets.md
//   node tools/analyze-semantics.mjs --site=plitka
import { readFileSync, writeFileSync } from "node:fs";
const SITE = process.argv.find((a) => a.startsWith("--site="))?.split("=")[1] || process.env.SITE || "shtukaturka";
const { NOISE, FACETS } = await import(`./semantics/${SITE}.mjs`);
const DIR = new URL(`../data/semantics/${SITE}/`, import.meta.url);
const rows = readFileSync(new URL("queries.csv", DIR), "utf8").trim().split("\n").slice(1).map((l) => {
  const m = l.match(/^("(?:[^"]|"")*"|[^;]*);(\d+);([^;]*);/); return { p: m[1].replace(/^"|"$/g, ""), c: +m[2], s: m[3].split(","), assoc: l.endsWith(";1") };
}).filter((r) => !r.assoc && !NOISE.test(r.p));

let md = `# Семантика: что ищут клиенты\n\nИсточник: Вордстат, Россия, все устройства, последние 30 дней на ${new Date().toISOString().slice(0, 10)}. ` +
  `Учтены только прямые запросы (${rows.length} фраз), без похожих. Частоты вложенных фраз пересекаются, поэтому сумма — ориентир, а не точное число людей.\n`;
const fmt = (n) => n.toLocaleString("ru-RU");
for (const [title, facets] of Object.entries(FACETS)) {
  md += `\n## ${title}\n\n| Тема | Фраз | Сумма запросов | Примеры |\n|---|---|---|---|\n`;
  const res = Object.entries(facets).map(([name, re]) => {
    const hit = rows.filter((r) => re.test(r.p.toLowerCase()));
    return [name, hit.length, hit.reduce((a, r) => a + r.c, 0), hit.sort((a, b) => b.c - a.c).slice(0, 4).map((r) => `${r.p} (${fmt(r.c)})`).join("; ")];
  }).sort((a, b) => b[2] - a[2]);
  for (const [n, k, sum, ex] of res) md += `| ${n} | ${k} | ${fmt(sum)} | ${ex} |\n`;
}
// вопросы, которые клиенты задают поисковику
const QRE = /(^|\s)(какой|какая|какую|какие|каким|какой|нужно ли|надо ли|можно ли|что лучше|чем лучше|лучше ли|сколько|почему|зачем|чем отличается|отличие|разница|или(?=\s))/;
const qs = rows.filter((r) => QRE.test(r.p) && !/своими руками|как сделать|как наносить/.test(r.p)).sort((a, b) => b.c - a.c).slice(0, 120);
md += `\n## Вопросы клиентов (топ-120)\n\n| Запрос | В месяц | Вид работ |\n|---|---|---|\n` + qs.map((r) => `| ${r.p} | ${fmt(r.c)} | ${r.s.join(", ")} |`).join("\n") + "\n";
// по видам работ: доля «нанять» vs «сам»
const seeds = readFileSync(new URL("seeds.csv", DIR), "utf8").trim().split("\n").slice(1).map((l) => l.split(";"));
const I = FACETS["Намерение"];
md += `\n## Виды работ: зачем ищут\n\n| Вид работ | Спрос (зерно) | ${Object.keys(I).join(" | ")} |\n|---|---|${Object.keys(I).map(() => "---|").join("")}\n`;
const bySvc = {};
for (const [s, , t] of seeds) bySvc[s] = (bySvc[s] || 0) + +t;
for (const [svc, total] of Object.entries(bySvc).sort((a, b) => b[1] - a[1])) {
  const mine = rows.filter((r) => r.s.includes(svc)); const all = mine.reduce((a, r) => a + r.c, 0) || 1;
  const share = (re) => `${Math.round((100 * mine.filter((r) => re.test(r.p)).reduce((a, r) => a + r.c, 0)) / all)}%`;
  md += `| ${svc} | ${fmt(total)} | ${Object.values(I).map(share).join(" | ")} |\n`;
}
writeFileSync(new URL("facets.md", DIR), md);
console.log(md);

// Досбор семантики под контентный раздел: калькуляторы, цены по городам, фактуры декора → data/semantics/extra.json
import "../lib/env.mjs";
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
const CACHE = new URL("../tools/cache/wordstat/", import.meta.url); mkdirSync(CACHE, { recursive: true });
async function top(phrase, regions, n = 100) {
  const f = new URL(encodeURIComponent(phrase + "|" + (regions || []).join(",")) + `-${n}.json`, CACHE);
  if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
  for (let i = 0; i < 4; i++) {
    const r = await fetch("https://searchapi.api.cloud.yandex.net/v2/wordstat/topRequests", { method: "POST",
      headers: { Authorization: `Api-Key ${process.env.YANDEX_API_KEY}` }, body: JSON.stringify({ phrase, numPhrases: String(n), ...(regions && { regions }) }) });
    if (r.ok) { const j = await r.json(); writeFileSync(f, JSON.stringify(j)); await new Promise((s) => setTimeout(s, 250)); return j; }
    if (r.status !== 429 && r.status < 500) throw new Error(`${phrase}: ${r.status} ${await r.text()}`);
    await new Promise((s) => setTimeout(s, 2000 * (i + 1)));
  }
}
const CITIES = { msk: "213", spb: "2", nn: "47", kzn: "43" };
const PRICE = { plaster_beacons: "штукатурка стен цена", plaster_machine: "механизированная штукатурка цена", plaster_cement: "штукатурка ванной цена",
  plaster_ceiling: "штукатурка потолка цена", slopes: "штукатурка откосов цена", plaster_decor: "декоративная штукатурка цена", plaster_facade: "штукатурка фасада цена",
  putty_paint: "шпаклевка стен цена", putty_ceiling: "шпаклевка потолка цена", fiberglass: "поклейка стеклохолста цена", painting_walls: "покраска стен цена",
  painting_ceiling: "покраска потолка цена", decor_paint: "декоративная покраска цена", wallpaper: "поклейка обоев цена", demolition: "демонтаж штукатурки цена",
  _general: "штукатур", _general2: "маляр", _general3: "услуги маляра" };
const CALC = ["калькулятор штукатурки", "расход штукатурки", "калькулятор шпаклевки", "расход шпаклевки", "калькулятор обоев", "сколько нужно обоев", "расход грунтовки", "расход краски", "калькулятор краски", "калькулятор стоимости ремонта", "сколько стоит выровнять стены"];
const DECOR = ["венецианская штукатурка", "микроцемент", "декоративная штукатурка шелк", "травертин штукатурка", "короед", "декоративная штукатурка под бетон", "марморино", "фактурная штукатурка", "декоративная штукатурка виды", "декоративная штукатурка в ванной"];
const out = { prices: {}, calc: {}, decor: {} };
for (const [svc, q] of Object.entries(PRICE)) { out.prices[svc] = { phrase: q, total: (await top(q, null, 50)).totalCount, cities: {} };
  for (const [c, id] of Object.entries(CITIES)) { const d = await top(q, [id], 50); out.prices[svc].cities[c] = { total: d.totalCount, top: (d.results || []).slice(0, 15).map((r) => [r.phrase, +r.count]) }; } }
for (const q of CALC) { const d = await top(q, null, 100); out.calc[q] = { total: d.totalCount, top: (d.results || []).slice(0, 40).map((r) => [r.phrase, +r.count]) }; }
for (const q of DECOR) { const d = await top(q, null, 100); out.decor[q] = { total: d.totalCount, top: (d.results || []).slice(0, 40).map((r) => [r.phrase, +r.count]) }; }
writeFileSync(new URL("../data/semantics/extra.json", import.meta.url), JSON.stringify(out, null, 1));
console.log("Цены (Россия | Мск | СПб | НН | Казань):");
for (const [s, v] of Object.entries(out.prices)) console.log(s.padEnd(18), v.phrase.padEnd(36), [v.total, ...Object.values(v.cities).map((c) => c.total)].join(" | "));
console.log("\nКалькуляторы:"); for (const [q, v] of Object.entries(out.calc)) console.log(q.padEnd(32), v.total, "—", v.top.slice(1, 6).map((x) => x[0]).join("; "));
console.log("\nДекор:"); for (const [q, v] of Object.entries(out.decor)) console.log(q.padEnd(36), v.total);

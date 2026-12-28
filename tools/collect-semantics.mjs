// Сбор семантики из Вордстата по видам работ каталога → data/semantics/queries.csv
// node tools/collect-semantics.mjs [--limit 300]
import "../lib/env.mjs";
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";

const LIMIT = Number(process.argv[process.argv.indexOf("--limit") + 1]) || 300;
const OUT = new URL("../data/semantics/", import.meta.url);
const CACHE = new URL("../tools/cache/wordstat/", import.meta.url);
mkdirSync(OUT, { recursive: true }); mkdirSync(CACHE, { recursive: true });

// Зерна: как клиенты называют работу своими словами
export const SEEDS = {
  _general: ["штукатур", "маляр", "услуги штукатура", "услуги маляра", "штукатурно малярные работы", "выравнивание стен"],
  plaster_beacons: ["штукатурка по маякам", "штукатурка стен", "оштукатуривание стен"],
  plaster_machine: ["механизированная штукатурка", "машинная штукатурка"],
  plaster_cement: ["цементная штукатурка", "штукатурка ванной", "штукатурка санузла", "штукатурка балкона"],
  plaster_ceiling: ["штукатурка потолка", "выравнивание потолка"],
  slopes: ["штукатурка откосов", "откосы на окна"],
  plaster_decor: ["декоративная штукатурка", "венецианская штукатурка", "микроцемент"],
  plaster_facade: ["штукатурка фасада", "фасадная штукатурка", "мокрый фасад"],
  putty_paint: ["шпаклевка под покраску", "шпаклевка стен"],
  putty_wallpaper: ["шпаклевка под обои"],
  putty_ceiling: ["шпаклевка потолка"],
  fiberglass: ["стеклохолст", "малярный флизелин"],
  painting_walls: ["покраска стен"],
  painting_ceiling: ["покраска потолка"],
  decor_paint: ["декоративная покраска стен", "декоративная краска"],
  wallpaper: ["поклейка обоев", "обои под покраску"],
  demolition: ["снятие старой штукатурки", "снять старые обои", "снять краску со стен", "демонтаж штукатурки"],
};

async function top(phrase) {
  const f = new URL(encodeURIComponent(phrase) + `-${LIMIT}.json`, CACHE);
  if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
  for (let i = 0; i < 4; i++) {
    const r = await fetch("https://searchapi.api.cloud.yandex.net/v2/wordstat/topRequests", {
      method: "POST",
      headers: { Authorization: `Api-Key ${process.env.YANDEX_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phrase, numPhrases: String(LIMIT), ...(process.env.YANDEX_FOLDER_ID && { folderId: process.env.YANDEX_FOLDER_ID }) }),
    });
    if (r.ok) { const j = await r.json(); writeFileSync(f, JSON.stringify(j)); return j; }
    const t = await r.text();
    if (r.status !== 429 && r.status < 500) throw new Error(`${phrase}: ${r.status} ${t}`);
    await new Promise((s) => setTimeout(s, 2000 * (i + 1)));
  }
  throw new Error(`${phrase}: не удалось`);
}

const rows = new Map(); // phrase → {count, services:Set, seeds:Set, assoc}
const totals = [];
for (const [svc, seeds] of Object.entries(SEEDS)) {
  for (const seed of seeds) {
    const d = await top(seed);
    totals.push([svc, seed, d.totalCount]);
    for (const [list, assoc] of [[d.results, false], [d.associations, true]]) {
      for (const { phrase, count } of list || []) {
        const r = rows.get(phrase) || { count: Number(count), services: new Set(), seeds: new Set(), assoc };
        r.count = Math.max(r.count, Number(count)); r.services.add(svc); r.seeds.add(seed); r.assoc &&= assoc;
        rows.set(phrase, r);
      }
    }
    process.stderr.write(`${svc}: ${seed} — ${d.totalCount}, ${d.results?.length || 0} фраз\n`);
    await new Promise((s) => setTimeout(s, 300));
  }
}
const q = (s) => (/[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const list = [...rows].sort((a, b) => b[1].count - a[1].count);
writeFileSync(new URL("queries.csv", OUT), "phrase;count;services;seeds;associated\n" +
  list.map(([p, r]) => [p, r.count, [...r.services].join(","), [...r.seeds].join(","), r.assoc ? 1 : 0].map((x) => q(String(x))).join(";")).join("\n") + "\n");
writeFileSync(new URL("seeds.csv", OUT), "service;seed;total_30d\n" + totals.map((r) => r.join(";")).join("\n") + "\n");
console.log(`✓ ${list.length} фраз → data/semantics/queries.csv`);

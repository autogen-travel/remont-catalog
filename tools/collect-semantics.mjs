// Сбор семантики из Вордстата для сайта сетки → data/semantics/<сайт>/{queries.csv, seeds.csv, extra.json}
//   node tools/collect-semantics.mjs --site=plitka [--limit 300]
// Зерна, ценовые запросы и доп. группы — в tools/semantics/<сайт>.mjs. Ответы кешируются в tools/cache/wordstat/.
import "../lib/env.mjs";
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";

const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1] ?? d;
const SITE = arg("site", process.env.SITE || "shtukaturka");
const LIMIT = Number(arg("limit", 300));
const { SEEDS, PRICE = {}, EXTRA = {} } = await import(`./semantics/${SITE}.mjs`);
const OUT = new URL(`../data/semantics/${SITE}/`, import.meta.url);
const CACHE = new URL("../tools/cache/wordstat/", import.meta.url);
mkdirSync(OUT, { recursive: true }); mkdirSync(CACHE, { recursive: true });
const CITIES = { msk: "213", spb: "2", nn: "47", kzn: "43" };

export async function top(phrase, regions = null, n = LIMIT) {
  const f = new URL(encodeURIComponent(phrase + (regions ? "|" + regions.join(",") : "")) + `-${n}.json`, CACHE);
  if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
  for (let i = 0; i < 5; i++) {
    const r = await fetch("https://searchapi.api.cloud.yandex.net/v2/wordstat/topRequests", {
      method: "POST",
      headers: { Authorization: `Api-Key ${process.env.YANDEX_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phrase, numPhrases: String(n), ...(regions && { regions }), ...(process.env.YANDEX_FOLDER_ID && { folderId: process.env.YANDEX_FOLDER_ID }) }),
    });
    if (r.ok) { const j = await r.json(); writeFileSync(f, JSON.stringify(j)); await new Promise((s) => setTimeout(s, 300)); return j; }
    const t = await r.text();
    if (r.status !== 429 && r.status < 500) throw new Error(`${phrase}: ${r.status} ${t}`);
    await new Promise((s) => setTimeout(s, 2000 * (i + 1)));
  }
  throw new Error(`${phrase}: не удалось`);
}

// 1. Зерна по видам работ
const rows = new Map(); // phrase → {count, services:Set, seeds:Set, assoc}
const totals = [];
const add = (d, svc, seed) => {
  for (const [list, assoc] of [[d.results, false], [d.associations, true]]) {
    for (const { phrase, count } of list || []) {
      const r = rows.get(phrase) || { count: Number(count), services: new Set(), seeds: new Set(), assoc };
      r.count = Math.max(r.count, Number(count)); r.services.add(svc); r.seeds.add(seed); r.assoc &&= assoc;
      rows.set(phrase, r);
    }
  }
};
for (const [svc, seeds] of Object.entries(SEEDS)) {
  for (const seed of seeds) {
    const d = await top(seed);
    totals.push([svc, seed, d.totalCount]);
    add(d, svc, seed);
    process.stderr.write(`${svc}: ${seed} — ${d.totalCount}, ${d.results?.length || 0} фраз\n`);
  }
}

// 2. Цены: Россия и каждый город; 3. Доп. группы
const extra = { prices: {} };
for (const [svc, q] of Object.entries(PRICE)) {
  const all = await top(q, null, 50);
  extra.prices[svc] = { phrase: q, total: all.totalCount, cities: {} };
  for (const [c, id] of Object.entries(CITIES)) {
    const d = await top(q, [id], 50);
    extra.prices[svc].cities[c] = { total: d.totalCount, top: (d.results || []).slice(0, 15).map((r) => [r.phrase, +r.count]) };
  }
  process.stderr.write(`цена: ${q} — ${all.totalCount}\n`);
}
for (const [group, list] of Object.entries(EXTRA)) {
  extra[group] = {};
  for (const q of list) {
    const d = await top(q, null, 100);
    extra[group][q] = { total: d.totalCount, top: (d.results || []).slice(0, 40).map((r) => [r.phrase, +r.count]) };
    add({ results: d.results }, `_${group}`, q); // фразы доп. групп тоже идут в общий список
    process.stderr.write(`${group}: ${q} — ${d.totalCount}\n`);
  }
}

const q = (s) => (/[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const list = [...rows].sort((a, b) => b[1].count - a[1].count);
writeFileSync(new URL("queries.csv", OUT), "phrase;count;services;seeds;associated\n" +
  list.map(([p, r]) => [p, r.count, [...r.services].join(","), [...r.seeds].join(","), r.assoc ? 1 : 0].map((x) => q(String(x))).join(";")).join("\n") + "\n");
writeFileSync(new URL("seeds.csv", OUT), "service;seed;total_30d\n" + totals.map((r) => r.join(";")).join("\n") + "\n");
writeFileSync(new URL("extra.json", OUT), JSON.stringify(extra, null, 1));
console.log(`✓ ${SITE}: ${list.length} фраз → data/semantics/${SITE}/`);
console.log("\nЦены (Россия | Мск | СПб | НН | Казань):");
for (const v of Object.values(extra.prices)) console.log(v.phrase.padEnd(44), [v.total, ...Object.values(v.cities).map((c) => c.total)].join(" | "));
for (const [g, v] of Object.entries(extra)) if (g !== "prices") { console.log(`\n${g}:`); for (const [k, x] of Object.entries(v)) console.log(k.padEnd(44), x.total); }

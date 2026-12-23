// Скачивает районы Москвы и ближайшие города Подмосковья из OpenStreetMap
// и сохраняет справочник data/areas.json + упрощённые границы data/areas.geojson.
//
// Запуск (нужен только при обновлении справочника): node tools/fetch-areas.mjs
// Данные © участники OpenStreetMap, лицензия ODbL.

import { writeFile, readFile, mkdir } from "node:fs/promises";

const UA = "static-catalog-builder/1.0";
const OVERPASS = "https://overpass-api.de/api/interpreter";
const NOMINATIM = "https://nominatim.openstreetmap.org/lookup";

// Ближайшее Подмосковье: города, вплотную примыкающие к Москве или в 1–2 станциях от МКАД.
const OBLAST_CITIES = [
  "Химки", "Долгопрудный", "Лобня", "Мытищи", "Королёв", "Пушкино", "Щёлково",
  "Балашиха", "Реутов", "Люберцы", "Дзержинский", "Котельники", "Лыткарино",
  "Жуковский", "Видное", "Домодедово", "Подольск", "Красногорск", "Одинцово",
  "Апрелевка",
];

const OKRUG_SHORT = {
  "Центральный административный округ": "ЦАО",
  "Северный административный округ": "САО",
  "Северо-Восточный административный округ": "СВАО",
  "Восточный административный округ": "ВАО",
  "Юго-Восточный административный округ": "ЮВАО",
  "Южный административный округ": "ЮАО",
  "Юго-Западный административный округ": "ЮЗАО",
  "Западный административный округ": "ЗАО",
  "Северо-Западный административный округ": "СЗАО",
  "Зеленоградский административный округ": "ЗелАО",
  "Новомосковский административный округ": "НАО",
  "Троицкий административный округ": "ТАО",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function overpass(query, tries = 5) {
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(OVERPASS, {
        method: "POST",
        headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(query),
      });
      const text = await res.text();
      return JSON.parse(text);
    } catch (e) {
      console.warn(`overpass: попытка ${i} не удалась (${e.message.slice(0, 80)})`);
      await sleep(10_000 * i);
    }
  }
  throw new Error("Overpass недоступен");
}

async function nominatimGeometry(relIds) {
  const out = new Map();
  for (let i = 0; i < relIds.length; i += 50) {
    const chunk = relIds.slice(i, i + 50);
    const url = `${NOMINATIM}?format=geojson&polygon_geojson=1&polygon_threshold=0.0004&osm_ids=${chunk.map((id) => "R" + id).join(",")}`;
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    if (!res.ok) throw new Error(`nominatim ${res.status}`);
    const fc = await res.json();
    for (const f of fc.features) out.set(f.properties.osm_id, f.geometry);
    await sleep(1500); // правила Nominatim: не чаще 1 запроса в секунду
  }
  return out;
}

// --- геометрия: точка в полигоне ---
function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inGeometry(pt, g) {
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  return polys.some((p) => inRing(pt, p[0]) && !p.slice(1).some((h) => inRing(pt, h)));
}
const round = (g) => JSON.parse(JSON.stringify(g, (k, v) => (typeof v === "number" ? Math.round(v * 1e5) / 1e5 : v)));

const cleanName = (n) => n.replace(/^район\s+/, "").replace(/\s+район$/, "");

// Транслитерация для id/URL
const TR = { а:"a",б:"b",в:"v",г:"g",д:"d",е:"e",ё:"e",ж:"zh",з:"z",и:"i",й:"y",к:"k",л:"l",м:"m",н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ф:"f",х:"h",ц:"ts",ч:"ch",ш:"sh",щ:"sch",ъ:"",ы:"y",ь:"",э:"e",ю:"yu",я:"ya" };
const slug = (s) => s.toLowerCase().split("").map((c) => TR[c] ?? c).join("").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ---------------------------------------------------------------------------
console.log("1/3 Список округов и районов Москвы (Overpass)…");
// Overpass часто перегружен, поэтому удачный ответ кэшируется в tools/cache/.
// Чтобы скачать заново: удалите tools/cache/moscow.json.
const cacheFile = new URL("./cache/moscow.json", import.meta.url);
let mow;
try {
  mow = JSON.parse(await readFile(cacheFile, "utf8"));
  console.log("   (из кэша tools/cache/moscow.json)");
} catch {
  mow = await overpass(`[out:json][timeout:170];
    area["ISO3166-2"="RU-MOW"]->.a;
    rel(area.a)["boundary"="administrative"]["admin_level"~"^(5|8)$"];
    out tags center;`);
  await mkdir(new URL("./cache/", import.meta.url), { recursive: true });
  await writeFile(cacheFile, JSON.stringify(mow));
}
// Зеленоградский округ — эксклав, в выборку по area он не попадает: ищем отдельно.
if (!mow.elements.some((e) => e.tags.name === "Зеленоградский административный округ")) {
  const r = await (await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent("Зеленоградский административный округ")}`, { headers: { "User-Agent": UA } })).json();
  const rel = r.find((x) => x.osm_type === "relation");
  if (rel) mow.elements.push({ id: rel.osm_id, tags: { name: "Зеленоградский административный округ", admin_level: "5" } });
  await sleep(1200);
}

const okrugEls = mow.elements.filter((e) => OKRUG_SHORT[e.tags.name]);
const districtEls = mow.elements.filter((e) => e.tags.admin_level === "8" && e.tags["addr:region"] !== "Московская область");
console.log(`   округов: ${okrugEls.length}, районов: ${districtEls.length}`);

console.log("2/3 Города Подмосковья (Nominatim)…");
const cityEls = [];
for (const name of OBLAST_CITIES) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&country=Россия&state=${encodeURIComponent("Московская область")}&city=${encodeURIComponent(name)}`;
  const res = await (await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "ru" } })).json();
  const hit = res.find((r) => ["city", "town", "administrative"].includes(r.type) || r.class === "place");
  if (hit) cityEls.push({ tags: { name }, lat: +hit.lat, lon: +hit.lon });
  else console.warn("   не найден:", name);
  await sleep(1200);
}

console.log("3/3 Границы (Nominatim)…");
const geom = await nominatimGeometry([...okrugEls, ...districtEls].map((e) => e.id));

// --- сборка справочника ---
const okrugs = okrugEls.map((e) => ({
  id: slug(OKRUG_SHORT[e.tags.name]),
  short: OKRUG_SHORT[e.tags.name],
  name: e.tags.name,
  geom: geom.get(e.id),
}));

const districts = districtEls.map((e) => {
  const center = [e.center.lon, e.center.lat];
  const g = geom.get(e.id);
  // Округ определяем «голосованием»: центр + точки, чуть сдвинутые от вершин к центру
  // (сами вершины лежат на общей границе с соседним округом).
  const ring = g ? (g.type === "Polygon" ? g.coordinates[0] : g.coordinates[0][0]) : [];
  const step = Math.max(1, Math.floor(ring.length / 15));
  const probes = [center, ...ring.filter((_, i) => i % step === 0).map(([x, y]) => [x + (center[0] - x) * 0.1, y + (center[1] - y) * 0.1])];
  const votes = new Map();
  for (const p of probes) {
    const o = okrugs.find((o) => o.geom && inGeometry(p, o.geom));
    if (o) votes.set(o, (votes.get(o) ?? 0) + 1);
  }
  let okrug = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0];
  // Анклавы (например, район Восточный) могут выпасть из упрощённой границы округа —
  // тогда относим к округу с ближайшей вершиной.
  if (!okrug) {
    let best = Infinity;
    for (const o of okrugs) {
      const polys = o.geom.type === "Polygon" ? [o.geom.coordinates] : o.geom.coordinates;
      for (const p of polys) for (const [x, y] of p[0]) {
        const d = (x - center[0]) ** 2 + (y - center[1]) ** 2;
        if (d < best) { best = d; okrug = o; }
      }
    }
  }
  if (!okrug) console.warn("   без округа:", e.tags.name);
  const name = cleanName(e.tags.name);
  return { id: slug(name), name, okrug: okrug?.short ?? "?", center: [e.center.lat, e.center.lon].map((v) => +v.toFixed(5)), geom: g };
}).sort((a, b) => a.name.localeCompare(b.name, "ru"));

const cities = cityEls.map((e) => ({
  id: slug(e.tags.name), name: e.tags.name, okrug: "МО",
  center: [e.lat, e.lon].map((v) => +v.toFixed(5)),
})).sort((a, b) => a.name.localeCompare(b.name, "ru"));

const ids = [...districts, ...cities].map((d) => d.id);
const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
if (dup.length) throw new Error("Повторяющиеся id: " + dup.join(", "));

const areas = {
  source: "© OpenStreetMap contributors (ODbL), " + new Date().toISOString().slice(0, 10),
  groups: [
    ...okrugs.map(({ short, name }) => ({ id: short, name })).sort((a, b) =>
      Object.values(OKRUG_SHORT).indexOf(a.id) - Object.values(OKRUG_SHORT).indexOf(b.id)),
    { id: "МО", name: "Ближайшее Подмосковье" },
  ],
  areas: [
    ...districts.map(({ id, name, okrug, center }) => ({ id, name, group: okrug, center })),
    ...cities.map(({ id, name, okrug, center }) => ({ id, name, group: okrug, center, point: true })),
  ],
};

const geojson = {
  type: "FeatureCollection",
  features: [
    ...districts.filter((d) => d.geom).map((d) => ({ type: "Feature", properties: { id: d.id, kind: "district" }, geometry: round(d.geom) })),
    ...okrugs.filter((o) => o.geom).map((o) => ({ type: "Feature", properties: { id: o.short, kind: "okrug" }, geometry: round(o.geom) })),
  ],
};

await writeFile(new URL("../data/areas.json", import.meta.url), JSON.stringify(areas, null, 1));
await writeFile(new URL("../data/areas.geojson", import.meta.url), JSON.stringify(geojson));
const byGroup = Object.groupBy(areas.areas, (a) => a.group);
for (const g of areas.groups) console.log(`   ${g.id.padEnd(6)} ${byGroup[g.id]?.length ?? 0}`);
console.log("Готово: data/areas.json, data/areas.geojson");

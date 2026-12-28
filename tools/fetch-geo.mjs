// Справочник «Город → район → метро» из OpenStreetMap → data/geo.json
//
// Запуск (нужен только при обновлении справочника): node tools/fetch-geo.mjs
// Ответы Overpass кэшируются в tools/cache/geo-*.txt — чтобы скачать заново, удалите их.
// Данные © участники OpenStreetMap, лицензия ODbL.

import { writeFile, readFile, mkdir } from "node:fs/promises";

const UA = "geo-ref-builder/1.0";
const MIRRORS = [
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];

// Город: как найти его границу и районы в OSM
const CITIES = [
  { id: "msk", name: "Москва", area: '["name"="Москва"]["admin_level"="4"]', level: 8, okrugs: true },
  { id: "spb", name: "Санкт-Петербург", area: '["name"="Санкт-Петербург"]["admin_level"="4"]', level: 5 },
  { id: "nn", name: "Нижний Новгород", area: '["name"="Нижний Новгород"]["place"="city"]', level: 9 },
  { id: "kzn", name: "Казань", area: '["name"="Казань"]["place"="city"]', level: 9 },
];

const OKRUG_SHORT = {
  "Центральный административный округ": "ЦАО", "Северный административный округ": "САО",
  "Северо-Восточный административный округ": "СВАО", "Восточный административный округ": "ВАО",
  "Юго-Восточный административный округ": "ЮВАО", "Южный административный округ": "ЮАО",
  "Юго-Западный административный округ": "ЮЗАО", "Западный административный округ": "ЗАО",
  "Северо-Западный административный округ": "СЗАО", "Зеленоградский административный округ": "ЗелАО",
  "Новомосковский административный округ": "НАО", "Троицкий административный округ": "ТАО",
};

// Цвета линий в OSM бывают словами
const COLOURS = {
  red: "#e42313", green: "#4baf4f", darkgreen: "#03795f", blue: "#0072ba", lightblue: "#1ebcef",
  brown: "#8d5b2d", orange: "#f58631", purple: "#943e90", violet: "#943e90", yellow: "#ffcd1c",
  grey: "#a1a2a3", gray: "#a1a2a3", lime: "#b4d445", lightgreen: "#b4d445", teal: "#79cdcd",
  pink: "#de64a1", magenta: "#de64a1", black: "#333333",
};
const colour = (c) => {
  c = (c || "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(c)) return c;
  if (/^#[0-9a-f]{3}$/.test(c)) return "#" + [...c.slice(1)].map((x) => x + x).join("");
  return COLOURS[c] ?? "";
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cacheDir = new URL("./cache/", import.meta.url);

async function overpass(name, query) {
  const file = new URL(`geo-${name}.txt`, cacheDir);
  try { const t = await readFile(file, "utf8"); console.log(`   ${name}: из кэша`); return t; } catch {}
  for (let i = 0; i < 9; i++) {
    const url = MIRRORS[i % MIRRORS.length];
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(query),
        signal: AbortSignal.timeout(330_000),
      });
      const text = await res.text();
      if (!res.ok || !text.startsWith("@type")) throw new Error(`HTTP ${res.status}`);
      await mkdir(cacheDir, { recursive: true });
      await writeFile(file, text);
      return text;
    } catch (e) {
      console.warn(`   ${name}: ${new URL(url).host} не ответил (${e.message.slice(0, 60)}), пробую дальше…`);
      await sleep(3000 * (i + 1));
    }
  }
  throw new Error("Overpass недоступен");
}

// CSV Overpass: заголовок + строки «тип|id|…»
const rows = (text) => {
  const [head, ...lines] = text.trim().split("\n");
  const cols = head.split("|");
  return lines.map((l) => Object.fromEntries(l.split("|").map((v, i) => [cols[i], v])));
};

const TR = { а:"a",б:"b",в:"v",г:"g",д:"d",е:"e",ё:"e",ж:"zh",з:"z",и:"i",й:"y",к:"k",л:"l",м:"m",н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ф:"f",х:"h",ц:"ts",ч:"ch",ш:"sh",щ:"sch",ъ:"",ы:"y",ь:"",э:"e",ю:"yu",я:"ya" };
const slug = (s) => s.toLowerCase().split("").map((c) => TR[c] ?? c).join("").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// «район Кунцево» → «Кунцево»; «Можайский район» в Москве → «Можайский»; в других городах «Советский район» оставляем
const districtName = (n, city) => city === "msk" ? n.replace(/^район\s+/i, "").replace(/\s+район$/i, "").replace(/^поселение\s+/i, "") : n;

const cities = [];
for (const c of CITIES) {
  console.log(`${c.name}…`);
  const q = `[out:csv(::type,::id,name,network,colour;true;"|")][timeout:300];
area${c.area}->.city;
rel(area.city)["boundary"="administrative"]["admin_level"="${c.level}"]->.ds;
foreach.ds->.d(
  .d out;
  .d map_to_area->.a;
  nwr(area.a)["railway"="station"]["station"="subway"]["network"];
  out;
);`;
  const areas = [];
  let cur = null;
  for (const r of rows(await overpass(c.id, q))) {
    if (r["@type"] === "relation") {
      if (/сельское поселение/i.test(r.name)) { cur = null; continue; }
      cur = { osm: r["@id"], name: districtName(r.name, c.id), metro: [] };
      areas.push(cur);
    } else if (cur && r.name) {
      cur.metro.push({ name: r.name.trim(), colour: colour(r.colour) });
    }
  }

  // Москва: округа → районы (районы — subarea у границы округа)
  const groups = [];
  const groupOf = new Map();
  if (c.okrugs) {
    const oq = `[out:csv(::type,::id,name;true;"|")][timeout:200];
area${c.area}->.city;
rel(area.city)["boundary"="administrative"]["admin_level"="5"]->.os;
foreach.os->.o(.o out; rel(r.o:"subarea")["admin_level"="${c.level}"]; out;);`;
    let g = null;
    for (const r of rows(await overpass(c.id + "-okrugs", oq))) {
      const short = OKRUG_SHORT[r.name];
      if (short) { g = { id: `${c.id}-${slug(short)}`, short, name: r.name }; groups.push(g); }
      else if (g && !groupOf.has(r["@id"])) groupOf.set(r["@id"], g.id);
    }
    // Зеленоградский округ Overpass по границе Москвы не находит (эксклав) — его районы известны
    const zel = ["Крюково", "Матушкино", "Савёлки", "Силино", "Старое Крюково"];
    if (!groups.some((x) => x.short === "ЗелАО")) {
      const z = { id: `${c.id}-zelao`, short: "ЗелАО", name: "Зеленоградский административный округ" };
      groups.push(z);
      for (const a of areas) if (zel.includes(a.name)) groupOf.set(a.osm, z.id);
    }
    const order = Object.values(OKRUG_SHORT);
    groups.sort((a, b) => order.indexOf(a.short) - order.indexOf(b.short));
  }

  // Станция с одним названием на нескольких линиях — одна запись с несколькими цветами
  const seen = new Map();
  const out = areas.map((a) => {
    const metro = [];
    for (const s of a.metro) {
      const prev = seen.get(s.name);
      if (prev) { if (s.colour && !prev.colours.includes(s.colour)) prev.colours.push(s.colour); continue; }
      const m = { name: s.name, colours: s.colour ? [s.colour] : [] };
      seen.set(s.name, m);
      metro.push(m);
    }
    metro.sort((x, y) => x.name.localeCompare(y.name, "ru"));
    return { id: `${c.id}-${slug(a.name)}`, name: a.name, ...(c.okrugs && { group: groupOf.get(a.osm) ?? null }), metro };
  }).sort((x, y) => x.name.localeCompare(y.name, "ru"));

  const lost = out.filter((a) => c.okrugs && !a.group);
  if (lost.length) console.warn(`   ⚠ без округа: ${lost.map((a) => a.name).join(", ")}`);
  const ids = new Set(out.map((a) => a.id));
  if (ids.size !== out.length) throw new Error(`${c.name}: повторяются id районов`);
  console.log(`   районов: ${out.length}${groups.length ? `, округов: ${groups.length}` : ""}, станций метро: ${seen.size}`);
  cities.push({ id: c.id, name: c.name, groups, areas: out });
}

const today = new Date().toISOString().slice(0, 10);
await writeFile(new URL("../data/geo.json", import.meta.url),
  JSON.stringify({ source: `© OpenStreetMap contributors (ODbL), ${today}`, cities }, null, 1) + "\n");
console.log("✓ data/geo.json");

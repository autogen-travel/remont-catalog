// Хранилище на SQLite (встроенный модуль node:sqlite, Node.js 22.5+).
// Здесь схема, начальное заполнение справочников, проверка данных и все запросы.

import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { domainToASCII } from "node:url";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { norm, slugify, phoneDigits, formatPhone, parseCSV } from "./util.mjs";
import { readdirSync } from "node:fs";
import { parseFrontmatter } from "./content.mjs";

export const ROOT = new URL("../", import.meta.url);
export const PHOTOS_DIR = fileURLToPath(new URL("data/photos/", ROOT));
export const DEFAULT_DB = fileURLToPath(new URL("data/remont.db", ROOT));

const SCHEMA = `
-- Сайты сетки: один сервер, один код, у каждого сайта свой домен, свои виды работ, статьи и оформление
CREATE TABLE IF NOT EXISTS sites (
  id       TEXT PRIMARY KEY,         -- shtukaturka, plitka, tehnadzor
  domain   TEXT NOT NULL UNIQUE,     -- штукатуры-маляры.рф (кириллицей)
  base_url TEXT NOT NULL DEFAULT '', -- если пусто — https://<домен>
  config   TEXT NOT NULL DEFAULT '{}', -- JSON: названия, тексты, цвет, фактура
  sort     INTEGER NOT NULL DEFAULT 0,
  enabled  INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS services (
  key   TEXT PRIMARY KEY,
  name  TEXT NOT NULL,
  unit  TEXT NOT NULL,
  grp   TEXT NOT NULL DEFAULT '',    -- раздел в фильтре: «Штукатурные работы», «Малярные работы»…
  sort  INTEGER NOT NULL DEFAULT 0,
  site_id  TEXT NOT NULL DEFAULT 'shtukaturka', -- на каком сайте эта услуга (мастер попадает на сайт, если у него есть цена на услугу сайта)
  slug     TEXT NOT NULL DEFAULT '', -- адрес гео-страницы: /moskva/<slug>/
  h1       TEXT NOT NULL DEFAULT '', -- как ищут: «Штукатурка стен» → «Штукатурка стен в Москве»
  who      TEXT NOT NULL DEFAULT '', -- кого ищут (вин. падеж): «штукатура»
  about    TEXT NOT NULL DEFAULT '', -- одна фраза о работе
  texture  TEXT NOT NULL DEFAULT '', -- фактура обложки
  starters TEXT NOT NULL DEFAULT ''  -- подсказки консультанту через |
);
-- География: город → (округ, только в Москве) → район; станции метро привязаны к району
CREATE TABLE IF NOT EXISTS cities (
  id    TEXT PRIMARY KEY,            -- msk, spb, nn, kzn
  name  TEXT NOT NULL,
  sort  INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS area_groups (
  id      TEXT PRIMARY KEY,          -- msk-cao
  short   TEXT NOT NULL,             -- ЦАО
  name    TEXT NOT NULL,
  city_id TEXT NOT NULL REFERENCES cities(id),
  sort    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS areas (
  id       TEXT PRIMARY KEY,         -- msk-strogino, spb-nevskiy-rayon
  name     TEXT NOT NULL,
  city_id  TEXT NOT NULL REFERENCES cities(id),
  group_id TEXT REFERENCES area_groups(id)
);
CREATE TABLE IF NOT EXISTS metro (
  id      INTEGER PRIMARY KEY,
  name    TEXT NOT NULL,
  city_id TEXT NOT NULL REFERENCES cities(id),
  area_id TEXT NOT NULL REFERENCES areas(id),
  colours TEXT NOT NULL DEFAULT ''   -- цвета линий через запятую
);
CREATE TABLE IF NOT EXISTS contractors (
  id           INTEGER PRIMARY KEY,
  slug         TEXT NOT NULL UNIQUE,  -- адрес страницы /m/<slug>/, не меняется при переименовании
  name         TEXT NOT NULL,
  phone        TEXT NOT NULL,
  phone_digits TEXT NOT NULL,         -- 79001112233 — для входа по СМС
  telegram     TEXT NOT NULL DEFAULT '',
  whatsapp     INTEGER NOT NULL DEFAULT 1,
  photo        TEXT NOT NULL DEFAULT '',  -- имя файла в data/photos/ или https://…
  experience   INTEGER NOT NULL DEFAULT 0,
  about        TEXT NOT NULL DEFAULT '',
  published    INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS contractors_phone ON contractors(phone_digits);
-- Где работает: id района, id округа или id города целиком (тогда новые районы подхватятся сами)
CREATE TABLE IF NOT EXISTS contractor_areas (
  contractor_id INTEGER NOT NULL REFERENCES contractors(id) ON DELETE CASCADE,
  ref           TEXT NOT NULL,
  PRIMARY KEY (contractor_id, ref)
);
CREATE TABLE IF NOT EXISTS contractor_prices (
  contractor_id INTEGER NOT NULL REFERENCES contractors(id) ON DELETE CASCADE,
  service_key   TEXT NOT NULL REFERENCES services(key),
  price         INTEGER NOT NULL CHECK (price > 0),
  PRIMARY KEY (contractor_id, service_key)
);
CREATE TABLE IF NOT EXISTS otp_codes (
  id           INTEGER PRIMARY KEY,
  phone_digits TEXT NOT NULL,
  code_hash    TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS otp_phone ON otp_codes(phone_digits);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('admin', 'owner')),
  phone_digits TEXT,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);
-- Имитация отправки СМС: всё, что «отправили бы», пишется сюда
CREATE TABLE IF NOT EXISTS sms_outbox (
  id         INTEGER PRIMARY KEY,
  phone      TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Диалоги ИИ-консультанта с клиентами
CREATE TABLE IF NOT EXISTS chats (
  id            INTEGER PRIMARY KEY,
  token_hash    TEXT NOT NULL UNIQUE,     -- ключ диалога хранится у клиента (localStorage), здесь только хэш
  ip_hash       TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  user_turns    INTEGER NOT NULL DEFAULT 0,
  brief         TEXT,                     -- JSON: заявка, которую собрал консультант
  picks         TEXT,                     -- JSON: [{id, why}] — кого порекомендовал
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  context       TEXT,                     -- страница сайта, с которой начат диалог (статья, калькулятор)
  site_id       TEXT NOT NULL DEFAULT 'shtukaturka'
);
-- Сообщения в формате chat/completions (message — JSON целиком), строго в порядке добавления
CREATE TABLE IF NOT EXISTS chat_messages (
  id         INTEGER PRIMARY KEY,
  chat_id    INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  message    TEXT NOT NULL,
  is_turn    INTEGER NOT NULL DEFAULT 0,  -- 1 — сообщение, которое написал клиент (не результат инструмента)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS chat_messages_chat ON chat_messages(chat_id, id);
-- Статьи сайтов (советы, калькуляторы, декор…). Первичное наполнение — из content/<сайт>/<раздел>/<slug>.md,
-- дальше правятся в админке. Файл обновляет статью, только пока её никто не правил в админке (updated_by = 'seed').
CREATE TABLE IF NOT EXISTS articles (
  id          INTEGER PRIMARY KEY,
  site_id     TEXT NOT NULL,
  section     TEXT NOT NULL,
  slug        TEXT NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  h1          TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  query       TEXT NOT NULL DEFAULT '',  -- главный запрос
  service     TEXT NOT NULL DEFAULT '',  -- вид работ: контекст подбора мастера
  calc        TEXT NOT NULL DEFAULT '',  -- калькулятор над текстом
  starters    TEXT NOT NULL DEFAULT '',  -- подсказки консультанту через |
  sort        INTEGER NOT NULL DEFAULT 999,
  status      TEXT NOT NULL DEFAULT 'draft', -- draft | published
  body        TEXT NOT NULL DEFAULT '',  -- Markdown
  seed_hash   TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by  TEXT NOT NULL DEFAULT 'seed',
  UNIQUE (site_id, section, slug)
);
CREATE TABLE IF NOT EXISTS article_revisions (
  id         INTEGER PRIMARY KEY,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  data       TEXT NOT NULL,             -- JSON: все поля статьи до изменения
  saved_at   TEXT NOT NULL DEFAULT (datetime('now')),
  saved_by   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS article_revisions_article ON article_revisions(article_id, id);
CREATE TABLE IF NOT EXISTS audit_log (
  id            INTEGER PRIMARY KEY,
  at            TEXT NOT NULL DEFAULT (datetime('now')),
  actor         TEXT NOT NULL,
  contractor_id INTEGER,
  action        TEXT NOT NULL
);
`;

export const OTP_TTL_MS = 5 * 60_000;
export const OTP_RESEND_MS = 60_000;
export const OTP_MAX_ATTEMPTS = 5;
const SESSION_TTL = { admin: 12 * 3600_000, owner: 30 * 24 * 3600_000 };
const LIMITS = { name: 100, about: 2000, phone: 30 };

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export class Store {
  constructor(file = process.env.DB_PATH || DEFAULT_DB) {
    mkdirSync(dirname(file), { recursive: true });
    this.file = file;
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
    this.#migrate();
    this.db.exec(SCHEMA);
    this.#seedReference();
    this.#seedArticles();
    this.#meta = null;
  }

  #meta;

  /** Обновление схемы старых баз */
  #migrate() {
    const version = this.db.prepare("PRAGMA user_version").get().user_version;
    const hasTables = !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'services'").get();
    if (hasTables && version < 2) {
      // v2: каталог штукатуров и маляров, города Москва/СПб/НН/Казань без карты.
      // Старые мастера, услуги и районы не переносятся — удаляем (копия базы остаётся рядом).
      const backup = this.file.replace(/\.db$/, "") + `.before-v2-${Date.now()}.db`;
      this.db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
      this.db.exec(`PRAGMA foreign_keys = OFF;
        DROP TABLE IF EXISTS contractor_prices; DROP TABLE IF EXISTS contractor_areas; DROP TABLE IF EXISTS contractors;
        DROP TABLE IF EXISTS metro; DROP TABLE IF EXISTS areas; DROP TABLE IF EXISTS area_groups; DROP TABLE IF EXISTS cities;
        DROP TABLE IF EXISTS services; DELETE FROM sessions WHERE kind = 'owner';
        PRAGMA foreign_keys = ON;`);
      console.log(`ℹ База переведена на версию 2: мастера и старые справочники удалены. Копия прежней базы: ${backup}`);
    }
    if (version < 2) this.db.exec("PRAGMA user_version = 2");
    const chatCols = this.db.prepare("PRAGMA table_info(chats)").all().map((c) => c.name);
    if (chatCols.length && !chatCols.includes("context")) this.db.exec("ALTER TABLE chats ADD COLUMN context TEXT");
    if (chatCols.length && !chatCols.includes("site_id")) this.db.exec("ALTER TABLE chats ADD COLUMN site_id TEXT NOT NULL DEFAULT 'shtukaturka'");
    const svcCols = this.db.prepare("PRAGMA table_info(services)").all().map((c) => c.name);
    if (svcCols.length) for (const [col, def] of [["site_id", "'shtukaturka'"], ["slug", "''"], ["h1", "''"], ["who", "''"], ["about", "''"], ["texture", "''"], ["starters", "''"]])
      if (!svcCols.includes(col)) this.db.exec(`ALTER TABLE services ADD COLUMN ${col} TEXT NOT NULL DEFAULT ${def}`);
    if (svcCols.length && version < 3) {
      // v3: названия и адреса услуг по семантике Вордстата — только если их не меняли в админке
      for (const [key, col, from, to] of [
        ["tile_floor", "name", "Укладка плитки на пол", "Укладка плитки и керамогранита на пол"],
        ["tile_bathroom", "name", "Ванная под ключ (плиточные работы)", "Ремонт ванной под ключ (плитка)"],
        ["tile_bathroom", "slug", "vannaya-pod-klyuch", "remont-vannoy-pod-klyuch"], ["tile_bathroom", "h1", "Плитка в ванной под ключ", "Ремонт ванной под ключ"],
        ["tile_screed", "name", "Выравнивание пола под плитку", "Стяжка и выравнивание пола"],
        ["tile_screed", "slug", "vyravnivanie-pola", "styazhka-pola"], ["tile_screed", "h1", "Выравнивание пола под плитку", "Стяжка пола под плитку"],
      ]) this.db.prepare(`UPDATE services SET ${col} = ? WHERE key = ? AND ${col} = ?`).run(to, key, from);
      this.db.exec("PRAGMA user_version = 3");
    }
    const sql = this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chat_messages'").get()?.sql;
    if (sql && !sql.includes("'tool'")) {
      // Первая версия консультанта хранила сообщения в другом формате — откладываем их в сторону
      const n = this.db.prepare("SELECT count(*) AS n FROM chat_messages").get().n;
      this.db.exec(n ? "ALTER TABLE chat_messages RENAME TO chat_messages_v1" : "DROP TABLE chat_messages");
      this.db.exec("DROP INDEX IF EXISTS chat_messages_chat");
    }
  }

  /** Выполнить fn в транзакции */
  tx(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const r = fn(); this.db.exec("COMMIT"); return r; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  // ------------------------------------------------------------ справочники
  /** Первый запуск: справочники берутся из data/services.csv и data/geo.json, дальше живут в БД. */
  #seedReference() {
    const count = (t) => this.db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n;
    // Сайты и услуги: новые из файлов добавляются, а то, что уже есть в базе (могли поправить в админке), не трогаем —
    // только дописываем пустые поля
    const sites = JSON.parse(readFileSync(new URL("data/sites.json", ROOT), "utf8"));
    const insSite = this.db.prepare("INSERT OR IGNORE INTO sites (id, domain, config, sort) VALUES (?, ?, ?, ?)");
    const getCfg = this.db.prepare("SELECT config FROM sites WHERE id = ?");
    const setCfg = this.db.prepare("UPDATE sites SET config = ? WHERE id = ?");
    const fillCfg = (base, cur) => { // недостающие ключи — из файла, всё, что есть в базе, остаётся
      const out = { ...cur };
      for (const [k, v] of Object.entries(base)) out[k] = v && typeof v === "object" && !Array.isArray(v) && cur[k] && typeof cur[k] === "object" ? fillCfg(v, cur[k]) : (k in cur ? cur[k] : v);
      return out;
    };
    this.tx(() => sites.forEach(({ id, domain, sort, ...config }) => {
      insSite.run(id, domain, JSON.stringify(config), sort ?? 0);
      const cur = JSON.parse(getCfg.get(id).config || "{}"), next = JSON.stringify(fillCfg(config, cur));
      if (next !== JSON.stringify(cur)) setCfg.run(next, id);
    }));
    const rows = parseCSV(readFileSync(new URL("data/services.csv", ROOT), "utf8"));
    const insSvc = this.db.prepare(`INSERT OR IGNORE INTO services (key, name, unit, grp, sort, site_id, slug, h1, who, about, texture, starters)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const fill = this.db.prepare(`UPDATE services SET
      slug = CASE slug WHEN '' THEN ? ELSE slug END, h1 = CASE h1 WHEN '' THEN ? ELSE h1 END, who = CASE who WHEN '' THEN ? ELSE who END,
      about = CASE about WHEN '' THEN ? ELSE about END, texture = CASE texture WHEN '' THEN ? ELSE texture END,
      starters = CASE starters WHEN '' THEN ? ELSE starters END, sort = ? WHERE key = ?`); // порядок — как в файле
    this.tx(() => rows.forEach((r, i) => {
      insSvc.run(r.key, r.name, r.unit, r.group || "", i, r.site || "shtukaturka", r.slug || "", r.h1 || "", r.who || "", r.about || "", r.texture || "", r.starters || "");
      fill.run(r.slug || "", r.h1 || "", r.who || "", r.about || "", r.texture || "", r.starters || "", i, r.key);
    }));
    if (!count("cities")) {
      const { cities } = JSON.parse(readFileSync(new URL("data/geo.json", ROOT), "utf8"));
      const c = this.db.prepare("INSERT INTO cities (id, name, sort) VALUES (?, ?, ?)");
      const g = this.db.prepare("INSERT INTO area_groups (id, short, name, city_id, sort) VALUES (?, ?, ?, ?, ?)");
      const a = this.db.prepare("INSERT INTO areas (id, name, city_id, group_id) VALUES (?, ?, ?, ?)");
      const m = this.db.prepare("INSERT INTO metro (name, city_id, area_id, colours) VALUES (?, ?, ?, ?)");
      this.tx(() => cities.forEach((city, i) => {
        c.run(city.id, city.name, i);
        city.groups.forEach((x, j) => g.run(x.id, x.short, x.name, city.id, j));
        for (const x of city.areas) {
          a.run(x.id, x.name, city.id, x.group ?? null);
          x.metro.forEach((st) => m.run(st.name, city.id, x.id, st.colours.join(",")));
        }
      }));
    }
  }

  /** Справочники: услуги, города, округа, районы, метро (кэшируются в памяти). */
  meta() {
    if (this.#meta) return this.#meta;
    const all = (sql) => this.db.prepare(sql).all().map((r) => ({ ...r }));
    const services = all(`SELECT key, name, unit, grp AS "group", site_id AS site, slug, h1, who, about, texture, starters FROM services ORDER BY sort, name`)
      .map((x) => ({ ...x, starters: x.starters ? x.starters.split("|").map((t) => t.trim()).filter(Boolean) : [] }));
    const cities = all("SELECT id, name FROM cities ORDER BY sort");
    const groups = all("SELECT id, short, name, city_id AS city FROM area_groups ORDER BY sort");
    const areas = all("SELECT id, name, city_id AS city, group_id AS \"group\" FROM areas")
      .sort((a, b) => a.name.localeCompare(b.name, "ru"));
    const metro = all("SELECT id, name, city_id AS city, area_id AS area, colours FROM metro ORDER BY name")
      .map((x) => ({ ...x, colours: x.colours ? x.colours.split(",") : [] }));
    const by = (list, k = "id") => Object.fromEntries(list.map((x) => [x[k], x]));
    const areaById = by(areas), groupById = by(groups), cityById = by(cities), serviceByKey = by(services, "key");
    const cityAreas = Object.fromEntries(cities.map((c) => [c.id, areas.filter((a) => a.city === c.id).map((a) => a.id)]));
    const groupAreas = Object.fromEntries(groups.map((g) => [g.id, areas.filter((a) => a.group === g.id).map((a) => a.id)]));

    // Подписи мест, которые понимают импорт и консультант: по городам, чтобы «Советский район» в Казани
    // и в Нижнем не путались. Районы важнее одноимённых станций метро.
    const CITY_NAMES = {
      msk: ["Москва", "вся Москва", "Мск", "Moscow"],
      spb: ["Санкт-Петербург", "весь Санкт-Петербург", "Петербург", "СПб", "Питер"],
      nn: ["Нижний Новгород", "весь Нижний Новгород", "Нижний", "НН", "Н. Новгород"],
      kzn: ["Казань", "вся Казань"],
    };
    const cityAlias = new Map();
    for (const c of cities) for (const n of [c.name, ...(CITY_NAMES[c.id] ?? [])]) cityAlias.set(norm(n), c.id);
    const aliases = Object.fromEntries(cities.map((c) => [c.id, new Map()]));
    const add = (city, label, refs, weak = false) => {
      const k = norm(label);
      if (!weak || !aliases[city].has(k)) aliases[city].set(k, refs);
    };
    for (const m of metro) for (const n of [m.name, "м. " + m.name, "м " + m.name, "метро " + m.name]) add(m.city, n, [m.area], true);
    for (const a of areas) {
      const bare = a.name.replace(/\s+район$/i, "");
      for (const n of [a.name, bare, "район " + bare, bare + " район"]) add(a.city, n, [a.id]);
    }
    for (const g of groups) { add(g.city, g.short, [g.id]); add(g.city, g.name, [g.id]); }
    if (aliases.msk) {
      add("msk", "Зеленоград", ["msk-zelao"]);
      for (const n of ["Новая Москва", "ТиНАО"]) add("msk", n, groups.filter((g) => ["НАО", "ТАО"].includes(g.short)).map((g) => g.id));
    }

    this.#meta = { services, cities, groups, areas, metro, areaById, groupById, cityById, serviceByKey, cityAreas, groupAreas, cityAlias, aliases };
    return this.#meta;
  }

  /**
   * Место по подписи: «Строгино», «м. Пушкинская», «СЗАО», «Москва», «Казань: Советский район».
   * city — в каком городе искать (необязательно). → {refs, city} или {error, hints}
   */
  resolvePlace(label, city = null) {
    const m = this.meta();
    let text = String(label ?? "").trim();
    const pre = /^([^:]+):\s*(.+)$/.exec(text);
    if (pre && m.cityAlias.has(norm(pre[1]))) { city = m.cityAlias.get(norm(pre[1])); text = pre[2]; }
    if (m.cityAlias.has(norm(text))) {
      const c = m.cityAlias.get(norm(text));
      if (!city || city === c) return { refs: [c], city: c };
    }
    const k = norm(text);
    const where = city ? [city] : m.cities.map((c) => c.id);
    const hits = where.filter((c) => m.aliases[c]?.has(k));
    if (hits.length === 1) return { refs: m.aliases[hits[0]].get(k), city: hits[0] };
    if (hits.length > 1) return { error: `«${text}» есть в нескольких городах`, hints: hits.map((c) => `${m.cityById[c].name}: ${text}`) };
    const short = k.slice(0, 4);
    const hints = where.flatMap((c) => [...m.aliases[c].keys()].filter((x) => x.includes(short) || k.includes(x.slice(0, 4)))
      .map((x) => (city ? x : `${m.cityById[c].name}: ${x}`))).slice(0, 4);
    return { error: `Не нашли «${text}»${city ? ` в городе ${m.cityById[city].name}` : ""}`, hints };
  }

  /** Ссылки (города, округа, районы) → конкретные районы */
  expand(refs) {
    const { cityAreas, groupAreas, areaById } = this.meta();
    const out = new Set();
    for (const r of refs) (cityAreas[r] ?? groupAreas[r] ?? (areaById[r] ? [r] : [])).forEach((x) => out.add(x));
    return [...out];
  }

  /** Подпись ссылки для людей: «Вся Москва», «ЦАО», «Строгино» */
  refLabel(ref) {
    const m = this.meta();
    if (m.cityById[ref]) return ({ msk: "Вся Москва", spb: "Весь Санкт-Петербург", nn: "Весь Нижний Новгород", kzn: "Вся Казань" })[ref] ?? m.cityById[ref].name;
    return m.groupById[ref]?.short ?? m.areaById[ref]?.name ?? ref;
  }

  // ------------------------------------------------------------ статьи
  static ARTICLE_FIELDS = ["title", "h1", "description", "query", "service", "calc", "starters", "sort", "status", "body"];

  /** Статьи из content/<сайт>/<раздел>/*.md: новые добавляются; не тронутые в админке — обновляются из файла */
  #seedArticles() {
    const dir = new URL("content/", ROOT);
    if (!existsSync(dir)) return;
    const get = this.db.prepare("SELECT id, seed_hash, updated_by FROM articles WHERE site_id = ? AND section = ? AND slug = ?");
    const ins = this.db.prepare(`INSERT INTO articles (site_id, section, slug, title, h1, description, query, service, calc, starters, sort, status, body, seed_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const upd = this.db.prepare(`UPDATE articles SET title = ?, h1 = ?, description = ?, query = ?, service = ?, calc = ?, starters = ?, sort = ?, status = ?, body = ?,
      seed_hash = ?, updated_at = ? WHERE id = ?`);
    let added = 0, changed = 0;
    this.tx(() => {
      for (const site of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
        const siteDir = new URL(site.name + "/", dir);
        for (const section of readdirSync(siteDir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
          for (const f of readdirSync(new URL(section.name + "/", siteDir)).filter((f) => f.endsWith(".md"))) {
            const src = readFileSync(new URL(`${section.name}/${f}`, siteDir), "utf8");
            const hash = sha256(src).slice(0, 16);
            const { meta: m, body } = parseFrontmatter(src);
            const slug = f.replace(/\.md$/, "");
            const when = /^\d{4}-\d\d-\d\d$/.test(m.updated || "") ? `${m.updated} 00:00:00` : new Date().toISOString().slice(0, 19).replace("T", " ");
            const vals = [m.title || slug, m.h1 || "", m.description || "", m.query || "", m.service || "", m.calc || "", m.starters || "", Number(m.order) || 999,
              m.status === "published" ? "published" : "draft", body.trim() + "\n", hash];
            const row = get.get(site.name, section.name, slug);
            if (!row) { ins.run(site.name, section.name, slug, ...vals, when, when); added++; }
            else if (row.updated_by === "seed" && row.seed_hash !== hash) { upd.run(...vals, when, row.id); changed++; }
          }
        }
      }
    });
    if (added || changed) console.log(`ℹ Статьи из content/: добавлено ${added}, обновлено ${changed}`);
  }

  #articleRow(r) {
    return r && { id: r.id, site: r.site_id, section: r.section, slug: r.slug, title: r.title, h1: r.h1, description: r.description, query: r.query,
      service: r.service, calc: r.calc, starters: r.starters, order: r.sort, sort: r.sort, status: r.status, body: r.body,
      updated: r.updated_at.slice(0, 10), createdAt: r.created_at, updatedAt: r.updated_at, updatedBy: r.updated_by };
  }
  /** Статьи сайта (для рендера) */
  listArticles(siteId, { withDrafts = false } = {}) {
    return this.db.prepare(`SELECT * FROM articles WHERE site_id = ? ${withDrafts ? "" : "AND status = 'published'"} ORDER BY sort, title`).all(siteId).map((r) => this.#articleRow(r));
  }
  /** Список для админки — без текста */
  listArticlesBrief(siteId = null) {
    return this.db.prepare(`SELECT id, site_id, section, slug, title, h1, status, service, sort, updated_at, updated_by, length(body) AS chars,
        (SELECT count(*) FROM article_revisions v WHERE v.article_id = a.id) AS revisions
      FROM articles a ${siteId ? "WHERE site_id = ?" : ""} ORDER BY site_id, section, sort, title`).all(...(siteId ? [siteId] : []))
      .map((r) => ({ id: r.id, site: r.site_id, section: r.section, slug: r.slug, title: r.h1 || r.title, status: r.status, service: r.service, order: r.sort,
        updatedAt: r.updated_at, updatedBy: r.updated_by, words: Math.round(r.chars / 7), revisions: r.revisions }));
  }
  getArticle(id) { return this.#articleRow(this.db.prepare("SELECT * FROM articles WHERE id = ?").get(Number(id))); }

  validateArticle(input, siteId) {
    const errors = [];
    const str = (k, max) => String(input[k] ?? "").trim().slice(0, max);
    const v = {
      section: str("section", 40), slug: str("slug", 80).toLowerCase(), title: str("title", 200), h1: str("h1", 200), description: str("description", 400),
      query: str("query", 200), service: str("service", 60), calc: str("calc", 40), starters: str("starters", 500),
      sort: Number.isFinite(+input.order) && String(input.order ?? "").trim() !== "" ? Math.round(+input.order) : 999,
      status: input.status === "published" ? "published" : "draft", body: String(input.body ?? "").replace(/\r/g, "").slice(0, 200_000),
    };
    if (!v.body.endsWith("\n")) v.body += "\n";
    const site = this.getSite(siteId);
    if (!site) errors.push({ field: "site", message: "Нет такого сайта" });
    if (!/^[a-z0-9-]+$/.test(v.section) || (site?.sections && !site.sections[v.section])) errors.push({ field: "section", message: "Выберите раздел" });
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(v.slug)) errors.push({ field: "slug", message: "Адрес — латиница, цифры и дефисы, например kak-vybrat-plitku" });
    if (!v.title) errors.push({ field: "title", message: "Заполните title" });
    if (v.service && !this.siteMeta(siteId).serviceByKey[v.service]) errors.push({ field: "service", message: "Вид работ не с этого сайта" });
    if (v.status === "published" && v.body.trim().length < 200) errors.push({ field: "body", message: "Слишком короткий текст для публикации" });
    return { value: v, errors };
  }

  /** Создать (id = null) или сохранить статью; прежняя версия уходит в историю */
  saveArticle(id, siteId, v, actor) {
    return this.tx(() => {
      const dup = this.db.prepare("SELECT id FROM articles WHERE site_id = ? AND section = ? AND slug = ? AND id IS NOT ?").get(siteId, v.section, v.slug, id ? Number(id) : null);
      if (dup) return { error: { field: "slug", message: "Статья с таким адресом в этом разделе уже есть" } };
      if (!id) {
        const r = this.db.prepare(`INSERT INTO articles (site_id, section, slug, title, h1, description, query, service, calc, starters, sort, status, body, updated_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(siteId, v.section, v.slug, v.title, v.h1, v.description, v.query, v.service, v.calc, v.starters, v.sort, v.status, v.body, actor);
        return { id: Number(r.lastInsertRowid) };
      }
      const cur = this.db.prepare("SELECT * FROM articles WHERE id = ?").get(Number(id));
      if (!cur) return { error: { field: "", message: "Статья не найдена" } };
      const same = ["section", "slug", ...Store.ARTICLE_FIELDS].every((k) => String(cur[k]) === String(v[k]));
      if (same) return { id: cur.id, unchanged: true };
      this.db.prepare("INSERT INTO article_revisions (article_id, data, saved_by) VALUES (?, ?, ?)")
        .run(cur.id, JSON.stringify(Object.fromEntries(["section", "slug", ...Store.ARTICLE_FIELDS, "updated_at", "updated_by"].map((k) => [k, cur[k]]))), actor);
      this.db.prepare(`UPDATE articles SET section = ?, slug = ?, title = ?, h1 = ?, description = ?, query = ?, service = ?, calc = ?, starters = ?, sort = ?, status = ?, body = ?,
        updated_at = datetime('now'), updated_by = ? WHERE id = ?`).run(v.section, v.slug, v.title, v.h1, v.description, v.query, v.service, v.calc, v.starters, v.sort, v.status, v.body, actor, cur.id);
      // храним последние 50 версий
      this.db.prepare("DELETE FROM article_revisions WHERE article_id = ? AND id NOT IN (SELECT id FROM article_revisions WHERE article_id = ? ORDER BY id DESC LIMIT 50)").run(cur.id, cur.id);
      return { id: cur.id };
    });
  }
  deleteArticle(id) { return this.db.prepare("DELETE FROM articles WHERE id = ?").run(Number(id)).changes > 0; }
  listRevisions(articleId) {
    return this.db.prepare("SELECT id, saved_at, saved_by, data FROM article_revisions WHERE article_id = ? ORDER BY id DESC").all(Number(articleId))
      .map((r) => { const d = JSON.parse(r.data); return { id: r.id, savedAt: r.saved_at, savedBy: r.saved_by, title: d.h1 || d.title, status: d.status, words: Math.round(d.body.length / 7), data: d }; });
  }

  /** Сводка по сайтам для админки: статьи, услуги, мастера с ценами на услуги сайта, диалоги */
  siteStats() {
    const q = (sql) => Object.fromEntries(this.db.prepare(sql).all().map((r) => [r.site, r]));
    const art = q("SELECT site_id AS site, sum(status = 'published') AS published, sum(status = 'draft') AS drafts, max(updated_at) AS updated FROM articles GROUP BY site_id");
    const svc = q("SELECT site_id AS site, count(*) AS n FROM services GROUP BY site_id");
    const ms = q(`SELECT s.site_id AS site, count(DISTINCT p.contractor_id) AS total, count(DISTINCT CASE WHEN c.published = 1 THEN p.contractor_id END) AS published
      FROM contractor_prices p JOIN services s ON s.key = p.service_key JOIN contractors c ON c.id = p.contractor_id GROUP BY s.site_id`);
    const ch = q(`SELECT site_id AS site, count(*) AS total, sum(created_at >= datetime('now', '-30 days')) AS month, sum(brief IS NOT NULL AND created_at >= datetime('now', '-30 days')) AS leads
      FROM chats WHERE user_turns > 0 GROUP BY site_id`);
    return Object.fromEntries(this.listSites({ all: true }).map((x) => [x.id, {
      articles: art[x.id]?.published ?? 0, drafts: art[x.id]?.drafts ?? 0, articlesUpdated: art[x.id]?.updated ?? "",
      services: svc[x.id]?.n ?? 0, masters: ms[x.id]?.published ?? 0, mastersHidden: (ms[x.id]?.total ?? 0) - (ms[x.id]?.published ?? 0),
      chats30: ch[x.id]?.month ?? 0, leads30: ch[x.id]?.leads ?? 0,
    }]));
  }

  // ------------------------------------------------------------ сайты
  #sites = null;
  listSites({ all = false } = {}) {
    this.#sites ??= this.db.prepare("SELECT * FROM sites ORDER BY sort, id").all().map((r) => ({
      ...JSON.parse(r.config || "{}"), id: r.id, domain: r.domain, enabled: !!r.enabled,
      asciiDomain: domainToASCII(r.domain) || r.domain,
      baseUrl: (r.base_url || `https://${r.domain}`).replace(/\/$/, ""),
    }));
    return all ? this.#sites : this.#sites.filter((x) => x.enabled);
  }
  getSite(id) { return this.listSites({ all: true }).find((x) => x.id === id) ?? null; }
  /** Сайт по заголовку Host: домен (кириллица или punycode), <id>.localhost для разработки; иначе — первый сайт */
  siteForHost(host) {
    const h = String(host || "").toLowerCase().replace(/:\d+$/, "").replace(/^www\./, "");
    const sites = this.listSites();
    return sites.find((x) => x.asciiDomain === h || x.domain === h)
      ?? sites.find((x) => h === `${x.id}.localhost`)
      ?? sites[0];
  }
  updateSite(id, { domain, baseUrl, enabled, config }) {
    const cur = this.getSite(id);
    if (!cur) return null;
    const { id: _i, domain: _d, enabled: _e, asciiDomain: _a, baseUrl: _b, ...oldConfig } = cur;
    this.db.prepare("UPDATE sites SET domain = ?, base_url = ?, enabled = ?, config = ? WHERE id = ?")
      .run(domain ?? cur.domain, baseUrl ?? "", enabled === undefined ? +cur.enabled : +enabled, JSON.stringify({ ...oldConfig, ...(config || {}) }), id);
    this.#sites = null;
    return this.getSite(id);
  }
  /** Справочники для одного сайта: только его услуги */
  siteMeta(siteId) {
    const m = this.meta();
    m.bySite ??= {};
    if (m.bySite[siteId]) return m.bySite[siteId];
    const services = m.services.filter((x) => x.site === siteId);
    return (m.bySite[siteId] = { ...m, services, serviceByKey: Object.fromEntries(services.map((x) => [x.key, x])) });
  }

  // ------------------------------------------------------------ мастера
  #hydrate(rows) {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const ph = ids.map(() => "?").join(",");
    const areas = this.db.prepare(`SELECT contractor_id, ref FROM contractor_areas WHERE contractor_id IN (${ph})`).all(...ids);
    const prices = this.db.prepare(`SELECT contractor_id, service_key, price FROM contractor_prices WHERE contractor_id IN (${ph})`).all(...ids);
    const { cities, groups, areas: allAreas } = this.meta();
    const refOrder = new Map([...cities, ...groups, ...allAreas].map((x, i) => [x.id, i]));
    return rows.map((r) => ({
      id: r.id, slug: r.slug, name: r.name, phone: r.phone, phoneDigits: r.phone_digits,
      telegram: r.telegram, whatsapp: !!r.whatsapp, photo: r.photo, experience: r.experience,
      about: r.about, published: !!r.published, createdAt: r.created_at, updatedAt: r.updated_at, updatedBy: r.updated_by,
      areas: areas.filter((a) => a.contractor_id === r.id).map((a) => a.ref).sort((a, b) => (refOrder.get(a) ?? 1e9) - (refOrder.get(b) ?? 1e9)),
      prices: Object.fromEntries(prices.filter((p) => p.contractor_id === r.id).map((p) => [p.service_key, p.price])),
    }));
  }

  listContractors({ onlyPublished = false } = {}) {
    const rows = this.db.prepare(`SELECT * FROM contractors ${onlyPublished ? "WHERE published = 1" : ""} ORDER BY id`).all();
    return this.#hydrate(rows);
  }

  getContractor(id) {
    const row = this.db.prepare("SELECT * FROM contractors WHERE id = ?").get(Number(id));
    return row ? this.#hydrate([row])[0] : null;
  }

  findByPhone(digits) {
    return this.db.prepare("SELECT id, name, slug FROM contractors WHERE phone_digits = ? ORDER BY id").all(digits).map((r) => ({ ...r }));
  }

  /**
   * Проверка и нормализация данных визитки.
   * @param {object} input  {name, phone, telegram, whatsapp, experience, about, published, areas:[ref], prices:{key: price}}
   * @returns {{value: object, errors: string[]}}
   */
  validate(input) {
    const { serviceByKey, areaById, groupById, cityById } = this.meta();
    const errors = [];
    const str = (v) => String(v ?? "").trim();

    const name = str(input.name);
    if (!name) errors.push("Укажите имя или название бригады");
    if (name.length > LIMITS.name) errors.push(`Имя длиннее ${LIMITS.name} символов`);

    const digits = phoneDigits(input.phone);
    if (!digits || str(input.phone).length > LIMITS.phone) errors.push(`Некорректный телефон «${str(input.phone)}»`);

    const telegram = str(input.telegram).replace(/^@|^https?:\/\/t\.me\//i, "");
    if (telegram && !/^[A-Za-z0-9_]{4,32}$/.test(telegram)) errors.push("Ник в Telegram: 4–32 латинские буквы, цифры или _");

    const experience = str(input.experience) === "" ? 0 : Number(input.experience);
    if (!Number.isInteger(experience) || experience < 0 || experience > 70) errors.push("Опыт — целое число лет от 0 до 70");

    const about = str(input.about).replace(/\r\n/g, "\n");
    if (about.length > LIMITS.about) errors.push(`Описание длиннее ${LIMITS.about} символов`);

    const areas = [...new Set((Array.isArray(input.areas) ? input.areas : []).map(str).filter(Boolean))];
    const badAreas = areas.filter((r) => !areaById[r] && !groupById[r] && !cityById[r]);
    if (badAreas.length) errors.push("Неизвестные районы: " + badAreas.join(", "));
    if (!areas.length) errors.push("Выберите город и районы, где работаете");

    const prices = {};
    for (const [key, raw] of Object.entries(input.prices ?? {})) {
      if (raw === "" || raw == null) continue;
      if (!serviceByKey[key]) { errors.push(`Неизвестная услуга «${key}»`); continue; }
      const v = typeof raw === "number" ? raw : Number(String(raw).replace(/\s|₽|руб\.?/g, "").replace(",", "."));
      if (!Number.isFinite(v) || v <= 0 || v > 10_000_000) errors.push(`Цена «${serviceByKey[key].name}» — должно быть положительное число`);
      else prices[key] = Math.round(v);
    }
    if (!Object.keys(prices).length) errors.push("Укажите цену хотя бы для одной услуги");

    return {
      errors,
      value: {
        name, phone: formatPhone(input.phone), phoneDigits: digits, telegram,
        whatsapp: input.whatsapp === undefined ? true : !!input.whatsapp,
        experience, about, published: input.published === undefined ? true : !!input.published,
        areas, prices,
      },
    };
  }

  #writeRelations(id, v) {
    this.db.prepare("DELETE FROM contractor_areas WHERE contractor_id = ?").run(id);
    this.db.prepare("DELETE FROM contractor_prices WHERE contractor_id = ?").run(id);
    const a = this.db.prepare("INSERT INTO contractor_areas (contractor_id, ref) VALUES (?, ?)");
    const p = this.db.prepare("INSERT INTO contractor_prices (contractor_id, service_key, price) VALUES (?, ?, ?)");
    v.areas.forEach((r) => a.run(id, r));
    Object.entries(v.prices).forEach(([k, price]) => p.run(id, k, price));
  }

  /** Новая визитка. v — результат validate(). id можно задать явно (импорт). */
  create(v, actor, { id = null, photo = "" } = {}) {
    return this.tx(() => {
      const r = this.db.prepare(`INSERT INTO contractors
        (id, slug, name, phone, phone_digits, telegram, whatsapp, photo, experience, about, published, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, "tmp-" + randomBytes(6).toString("hex"), v.name, v.phone, v.phoneDigits, v.telegram, +v.whatsapp, photo,
          v.experience, v.about, +v.published, actor);
      const newId = Number(r.lastInsertRowid);
      this.db.prepare("UPDATE contractors SET slug = ? WHERE id = ?").run(`${newId}-${slugify(v.name)}`, newId);
      this.#writeRelations(newId, v);
      this.audit(actor, newId, "create");
      return newId;
    });
  }

  update(id, v, actor) {
    return this.tx(() => {
      this.db.prepare(`UPDATE contractors SET name = ?, phone = ?, phone_digits = ?, telegram = ?, whatsapp = ?,
        experience = ?, about = ?, published = ?, updated_at = datetime('now'), updated_by = ? WHERE id = ?`)
        .run(v.name, v.phone, v.phoneDigits, v.telegram, +v.whatsapp, v.experience, v.about, +v.published, actor, id);
      this.#writeRelations(id, v);
      this.audit(actor, id, "update");
    });
  }

  remove(id, actor) {
    const c = this.getContractor(id);
    if (!c) return null;
    this.tx(() => {
      this.db.prepare("DELETE FROM contractors WHERE id = ?").run(id);
      this.audit(actor, id, `delete «${c.name}»`);
    });
    return c;
  }

  /** Возвращает имя прежнего файла фото (чтобы удалить его с диска) */
  setPhoto(id, photo, actor) {
    const old = this.db.prepare("SELECT photo FROM contractors WHERE id = ?").get(id)?.photo ?? "";
    this.db.prepare("UPDATE contractors SET photo = ?, updated_at = datetime('now'), updated_by = ? WHERE id = ?").run(photo, actor, id);
    this.audit(actor, id, photo ? "photo upload" : "photo delete");
    return old;
  }

  photoInUse(file) {
    return !!this.db.prepare("SELECT 1 FROM contractors WHERE photo = ?").get(file);
  }

  audit(actor, contractorId, action) {
    this.db.prepare("INSERT INTO audit_log (actor, contractor_id, action) VALUES (?, ?, ?)").run(actor, contractorId, action);
  }

  // ------------------------------------------------------------ коды из СМС
  /** Новый код. {code} или {retryAfter} (сек), если запросили слишком рано. */
  createOtp(digits) {
    const now = Date.now();
    const last = this.db.prepare("SELECT created_at FROM otp_codes WHERE phone_digits = ? ORDER BY created_at DESC LIMIT 1").get(digits);
    if (last && now - last.created_at < OTP_RESEND_MS) return { retryAfter: Math.ceil((OTP_RESEND_MS - (now - last.created_at)) / 1000) };
    const code = String(randomInt(1000, 10000));
    this.tx(() => {
      this.db.prepare("DELETE FROM otp_codes WHERE phone_digits = ? OR expires_at < ?").run(digits, now);
      this.db.prepare("INSERT INTO otp_codes (phone_digits, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?)")
        .run(digits, sha256(digits + ":" + code), now, now + OTP_TTL_MS);
    });
    return { code };
  }

  /** true — код верный (код одноразовый). Иначе {error}. */
  verifyOtp(digits, code, masterCode) {
    code = String(code ?? "").trim();
    if (!/^\d{4}$/.test(code)) return { error: "Введите 4 цифры из СМС" };
    if (masterCode && code === masterCode) {
      this.db.prepare("DELETE FROM otp_codes WHERE phone_digits = ?").run(digits);
      return true;
    }
    const row = this.db.prepare("SELECT * FROM otp_codes WHERE phone_digits = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 1")
      .get(digits, Date.now());
    if (!row) return { error: "Код устарел или не запрашивался. Запросите новый" };
    if (row.attempts >= OTP_MAX_ATTEMPTS) return { error: "Слишком много попыток. Запросите новый код" };
    this.db.prepare("UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?").run(row.id);
    const ok = timingSafeEqual(Buffer.from(row.code_hash), Buffer.from(sha256(digits + ":" + code)));
    if (!ok) {
      const left = OTP_MAX_ATTEMPTS - row.attempts - 1;
      return { error: left > 0 ? `Неверный код. Осталось попыток: ${left}` : "Неверный код. Запросите новый" };
    }
    this.db.prepare("DELETE FROM otp_codes WHERE phone_digits = ?").run(digits);
    return true;
  }

  logSms(phone, text) {
    this.db.prepare("INSERT INTO sms_outbox (phone, text) VALUES (?, ?)").run(phone, text);
  }
  listSms(limit = 100) {
    return this.db.prepare("SELECT id, phone, text, created_at FROM sms_outbox ORDER BY id DESC LIMIT ?").all(limit).map((r) => ({ ...r }));
  }

  // ------------------------------------------------------------ диалоги консультанта
  createChat(ipHash = "", siteId = "shtukaturka") {
    const token = randomBytes(24).toString("base64url");
    const r = this.db.prepare("INSERT INTO chats (token_hash, ip_hash, site_id) VALUES (?, ?, ?)").run(sha256(token), ipHash, siteId);
    return { id: Number(r.lastInsertRowid), token };
  }
  getChatByToken(token) {
    if (!token || typeof token !== "string") return null;
    const r = this.db.prepare("SELECT * FROM chats WHERE token_hash = ?").get(sha256(token));
    return r ? this.#chatRow(r) : null;
  }
  getChat(id) {
    const r = this.db.prepare("SELECT * FROM chats WHERE id = ?").get(Number(id));
    return r ? this.#chatRow(r) : null;
  }
  #chatRow(r) {
    return {
      id: r.id, createdAt: r.created_at, updatedAt: r.updated_at, userTurns: r.user_turns,
      brief: r.brief ? JSON.parse(r.brief) : null, picks: r.picks ? JSON.parse(r.picks) : null,
      usage: { input: r.input_tokens, output: r.output_tokens, cacheRead: r.cache_read_tokens },
      context: r.context || "", site: r.site_id || "shtukaturka",
    };
  }
  setChatContext(chatId, context) {
    this.db.prepare("UPDATE chats SET context = ? WHERE id = ?").run(context, chatId);
  }
  /** История диалога для API — ровно в том виде, в каком сохраняли */
  chatMessages(chatId) {
    return this.db.prepare("SELECT message FROM chat_messages WHERE chat_id = ? ORDER BY id").all(chatId).map((r) => JSON.parse(r.message));
  }
  addChatMessage(chatId, message, { userTurn = false } = {}) {
    this.db.prepare("INSERT INTO chat_messages (chat_id, role, message, is_turn) VALUES (?, ?, ?, ?)").run(chatId, message.role, JSON.stringify(message), userTurn ? 1 : 0);
    this.db.prepare(`UPDATE chats SET updated_at = datetime('now')${userTurn ? ", user_turns = user_turns + 1" : ""} WHERE id = ?`).run(chatId);
  }
  /** u: {input — все входные токены, cacheRead — из них взято из кэша, output} */
  addChatUsage(chatId, u) {
    this.db.prepare(`UPDATE chats SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?,
      cache_read_tokens = cache_read_tokens + ? WHERE id = ?`).run(u.input, u.output, u.cacheRead, chatId);
  }
  setChatBrief(chatId, brief, picks) {
    this.db.prepare("UPDATE chats SET brief = ?, picks = ?, updated_at = datetime('now') WHERE id = ?")
      .run(JSON.stringify(brief), JSON.stringify(picks), chatId);
  }
  /** Сколько сообщений клиенты написали консультанту с момента since (ISO, UTC) — для суточного лимита */
  chatTurnsSince(since) {
    return this.db.prepare("SELECT count(*) AS n FROM chat_messages WHERE is_turn = 1 AND created_at >= ?").get(since).n;
  }
  listChats(limit = 200) {
    return this.db.prepare(`SELECT c.*, (SELECT message FROM chat_messages m WHERE m.chat_id = c.id AND m.is_turn = 1 ORDER BY m.id LIMIT 1) AS first
      FROM chats c WHERE c.user_turns > 0 ORDER BY c.updated_at DESC LIMIT ?`).all(limit)
      .map((r) => ({ ...this.#chatRow(r), first: r.first ? JSON.parse(r.first).content ?? "" : "" }));
  }

  // ------------------------------------------------------------ сессии
  createSession(kind, phoneDigits = null) {
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    this.db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
    this.db.prepare("INSERT INTO sessions (token_hash, kind, phone_digits, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .run(sha256(token), kind, phoneDigits, now, now + SESSION_TTL[kind]);
    return { token, maxAge: SESSION_TTL[kind] / 1000 };
  }
  getSession(token, kind) {
    if (!token) return null;
    const r = this.db.prepare("SELECT kind, phone_digits FROM sessions WHERE token_hash = ? AND kind = ? AND expires_at > ?")
      .get(sha256(token), kind, Date.now());
    return r ? { kind: r.kind, phoneDigits: r.phone_digits } : null;
  }
  deleteSession(token) {
    if (token) this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }
}

export const photosDirExists = () => existsSync(PHOTOS_DIR);

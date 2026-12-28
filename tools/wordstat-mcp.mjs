#!/usr/bin/env node
// MCP-сервер (stdio) для Яндекс Вордстата через Yandex AI Studio Search API.
// Без зависимостей. Подключение в Zed — см. README, раздел «Вордстат из Zed».
//
// Переменные (берутся из окружения или из .env в корне проекта):
//   YANDEX_API_KEY    — секрет API-ключа сервисного аккаунта (роль search-api.webSearch.user)
//   YANDEX_IAM_TOKEN  — вместо ключа можно IAM-токен (живёт до 12 ч)
//   YANDEX_FOLDER_ID  — идентификатор каталога (для сервисного аккаунта можно не указывать)
//   WORDSTAT_API_URL  — базовый адрес, по умолчанию https://searchapi.api.cloud.yandex.net
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ENV_FILE = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const API = (process.env.WORDSTAT_API_URL || "https://searchapi.api.cloud.yandex.net").replace(/\/+$/, "");
const FOLDER = process.env.YANDEX_FOLDER_ID || "";
const log = (...a) => console.error("[wordstat]", ...a);

// ---------- API ----------
function authHeader() {
  if (process.env.YANDEX_API_KEY) return `Api-Key ${process.env.YANDEX_API_KEY}`;
  if (process.env.YANDEX_IAM_TOKEN) return `Bearer ${process.env.YANDEX_IAM_TOKEN}`;
  throw new Error("Не задан ключ: укажите YANDEX_API_KEY (или YANDEX_IAM_TOKEN) в .env проекта или в env сервера в настройках Zed.");
}

async function call(method, body) {
  const payload = { ...body };
  if (FOLDER) payload.folderId = FOLDER;
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${API}/v2/wordstat/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: authHeader() },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30000),
      });
      const text = await res.text();
      let data;
      try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text }; }
      if (res.ok) return data;
      const msg = data.message || data.error?.message || text || res.statusText;
      const err = new Error(`Вордстат ответил ${res.status}: ${msg}`);
      if (res.status === 429 || res.status >= 500) { lastErr = err; await sleep(1000 * (attempt + 1)); continue; }
      throw err;
    } catch (e) {
      if (e.message?.startsWith("Вордстат ответил") || e.message?.startsWith("Не задан ключ")) throw e;
      lastErr = new Error(`Сеть: ${e.message}`);
      await sleep(1000 * (attempt + 1));
    }
  }
  throw lastErr;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- регионы ----------
let regionsCache;
async function regions() {
  if (regionsCache) return regionsCache;
  const data = await call("getRegionsTree", {});
  const byId = new Map();
  const list = [];
  const walk = (nodes, path) => {
    for (const n of nodes || []) {
      const item = { id: String(n.id), label: n.label, path };
      byId.set(item.id, item);
      list.push(item);
      walk(n.children, [...path, n.label]);
    }
  };
  walk(data.regions, []);
  regionsCache = { byId, list };
  return regionsCache;
}
const norm = (s) => String(s).toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();

async function findRegions(query, limit = 20) {
  const { list } = await regions();
  const q = norm(query);
  const scored = [];
  for (const r of list) {
    const l = norm(r.label);
    const score = l === q ? 0 : l.startsWith(q) ? 1 : l.includes(q) ? 2 : -1;
    if (score >= 0) scored.push([score, r.path.length, r]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return scored.slice(0, limit).map((x) => x[2]);
}

// Регион можно передать id («213») или названием («Москва»).
async function resolveRegions(input) {
  if (!input?.length) return { ids: undefined, labels: [] };
  const ids = [], labels = [];
  for (const raw of input) {
    const v = String(raw).trim();
    if (/^\d+$/.test(v)) {
      ids.push(v);
      const r = (await regions().catch(() => null))?.byId.get(v);
      labels.push(r ? `${r.label} (${v})` : v);
      continue;
    }
    const found = await findRegions(v, 5);
    const best = found[0];
    const exact = best && norm(best.label) === norm(v);
    if (!best) throw new Error(`Регион «${v}» не найден. Поищите через wordstat_find_region.`);
    if (!exact && found.length > 1)
      throw new Error(`Регион «${v}» неоднозначен: ${found.map((r) => `${r.label} (${r.id})`).join(", ")}. Передайте id.`);
    ids.push(best.id);
    labels.push(`${best.label} (${best.id})`);
  }
  return { ids, labels };
}

// ---------- форматирование ----------
const DEVICES = { all: "DEVICE_ALL", desktop: "DEVICE_DESKTOP", phone: "DEVICE_PHONE", tablet: "DEVICE_TABLET" };
const devicesParam = (d) => (d?.length ? d.map((x) => DEVICES[x] || x) : undefined);
const num = (s) => Number(s || 0).toLocaleString("ru-RU");
const pct = (s) => (s == null || s === "" ? "" : `${(Number(s) * (Number(s) <= 1 ? 100 : 1)).toFixed(3).replace(/\.?0+$/, "")}%`);
const fix = (s) => (s == null || s === "" ? "" : String(Math.round(Number(s) * 100) / 100));
const ymd = (d) => d.toISOString().slice(0, 10);
const filters = (labels, devices) =>
  [labels.length ? `регионы: ${labels.join(", ")}` : "регионы: все", devices?.length ? `устройства: ${devices.join(", ")}` : null]
    .filter(Boolean).join("; ");

function table(head, rows) {
  if (!rows.length) return "_нет данных_";
  return [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
}

// ---------- инструменты ----------
const devicesSchema = {
  type: "array",
  items: { type: "string", enum: ["all", "desktop", "phone", "tablet"] },
  description: "Устройства. По умолчанию все.",
};
const regionsSchema = {
  type: "array",
  items: { type: "string" },
  description: "Регионы: id («213») или названия («Москва», «Санкт-Петербург»). По умолчанию вся Россия.",
};

const TOOLS = [
  {
    name: "wordstat_top",
    description:
      "Топ запросов Вордстата за последние 30 дней: сколько раз искали фразу (все запросы, содержащие слова фразы) и какие запросы её содержат, плюс похожие запросы. Можно передать несколько фраз сразу. Поддерживает операторы Вордстата в фразе: \"кавычки\", !точная форма, +предлог, -минус слово, (a|b).",
    inputSchema: {
      type: "object",
      properties: {
        phrases: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20, description: "Ключевые фразы" },
        limit: { type: "integer", minimum: 1, maximum: 2000, description: "Сколько запросов вернуть на фразу (по умолчанию 50)" },
        regions: regionsSchema,
        devices: devicesSchema,
        associations: { type: "boolean", description: "Показывать похожие запросы (по умолчанию да)" },
      },
      required: ["phrases"],
    },
    async run({ phrases, limit = 50, regions: reg, devices, associations = true }) {
      const { ids, labels } = await resolveRegions(reg);
      const out = [`_${filters(labels, devices)}; период: последние 30 дней_`];
      for (const phrase of phrases) {
        const d = await call("topRequests", { phrase, numPhrases: String(limit), regions: ids, devices: devicesParam(devices) });
        out.push(`\n## «${phrase}» — ${num(d.totalCount)} показов в месяц`);
        out.push(table(["Запрос", "Показов"], (d.results || []).map((r) => [r.phrase, num(r.count)])));
        if (associations && d.associations?.length)
          out.push("\n**Похожие запросы**\n" + table(["Запрос", "Показов"], d.associations.map((r) => [r.phrase, num(r.count)])));
      }
      return out.join("\n");
    },
  },
  {
    name: "wordstat_dynamics",
    description: "Динамика числа запросов по фразе во времени (по месяцам, неделям или дням) с долей от всех запросов. Удобно для сезонности.",
    inputSchema: {
      type: "object",
      properties: {
        phrase: { type: "string" },
        period: { type: "string", enum: ["monthly", "weekly", "daily"], description: "По умолчанию monthly" },
        from: { type: "string", description: "Начало, ГГГГ-ММ-ДД. По умолчанию: 2 года назад для monthly, 6 месяцев для weekly, 60 дней для daily" },
        to: { type: "string", description: "Конец, ГГГГ-ММ-ДД. По умолчанию — последний завершённый период" },
        regions: regionsSchema,
        devices: devicesSchema,
      },
      required: ["phrase"],
    },
    async run({ phrase, period = "monthly", from, to, regions: reg, devices }) {
      const { ids, labels } = await resolveRegions(reg);
      const { fromDate, toDate } = periodRange(period, from, to);
      const d = await call("dynamics", {
        phrase, period: `PERIOD_${period.toUpperCase()}`, fromDate, toDate, regions: ids, devices: devicesParam(devices),
      });
      const fmt = period === "monthly" ? (s) => s.slice(0, 7) : (s) => s.slice(0, 10);
      const rows = (d.results || []).map((r) => [fmt(r.date), num(r.count), pct(r.share)]);
      return `## Динамика «${phrase}» (${period})\n_${filters(labels, devices)}; ${fromDate.slice(0, 10)} — ${toDate.slice(0, 10)}_\n\n` +
        table(["Период", "Запросов", "Доля"], rows);
    },
  },
  {
    name: "wordstat_regions",
    description: "Распределение запросов по фразе по регионам или городам за 30 дней: число запросов, доля и индекс региональной популярности (индекс больше 1 (или 100) — в регионе ищут чаще, чем в среднем по России).",
    inputSchema: {
      type: "object",
      properties: {
        phrase: { type: "string" },
        type: { type: "string", enum: ["all", "cities", "regions"], description: "cities — города, regions — субъекты РФ, all — всё. По умолчанию cities" },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Сколько строк показать (по умолчанию 30)" },
        devices: devicesSchema,
      },
      required: ["phrase"],
    },
    async run({ phrase, type = "cities", limit = 30, devices }) {
      const d = await call("regions", { phrase, region: `REGION_${type.toUpperCase()}`, devices: devicesParam(devices) });
      const names = await regions().catch(() => null);
      const rows = (d.results || [])
        .sort((a, b) => Number(b.count) - Number(a.count))
        .slice(0, limit)
        .map((r) => [names?.byId.get(String(r.region))?.label || r.region, r.region, num(r.count), pct(r.share), fix(r.affinityIndex)]);
      return `## Регионы по «${phrase}» (${type}, 30 дней)\n\n` + table(["Регион", "id", "Запросов", "Доля", "Affinity"], rows);
    },
  },
  {
    name: "wordstat_find_region",
    description: "Найти id региона Вордстата по названию (город, область, округ). Возвращает id и путь в дереве регионов.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Название или его часть, например «Казань» или «Нижегородская»" } },
      required: ["query"],
    },
    async run({ query }) {
      const found = await findRegions(query);
      return table(["id", "Регион", "Входит в"], found.map((r) => [r.id, r.label, r.path.join(" › ")]));
    },
  },
];

function periodRange(period, from, to) {
  const now = new Date();
  const utc = (y, m, d) => new Date(Date.UTC(y, m, d));
  const parse = (s) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`Дата «${s}» должна быть в формате ГГГГ-ММ-ДД`);
    return new Date(`${s}T00:00:00Z`);
  };
  let a, b;
  if (period === "monthly") {
    // месяцы: от первого числа до последнего дня последнего полного месяца
    b = to ? parse(to) : utc(now.getUTCFullYear(), now.getUTCMonth(), 0);
    b = utc(b.getUTCFullYear(), b.getUTCMonth() + 1, 0);
    a = from ? parse(from) : utc(b.getUTCFullYear() - 2, b.getUTCMonth() + 1, 1);
    a = utc(a.getUTCFullYear(), a.getUTCMonth(), 1);
  } else if (period === "weekly") {
    // недели: с понедельника по воскресенье
    const monday = (d) => utc(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    const thisMonday = monday(now);
    b = to ? parse(to) : utc(thisMonday.getUTCFullYear(), thisMonday.getUTCMonth(), thisMonday.getUTCDate() - 1);
    b = monday(b); b = utc(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate() + 6);
    a = monday(from ? parse(from) : utc(b.getUTCFullYear(), b.getUTCMonth() - 6, b.getUTCDate()));
  } else {
    b = to ? parse(to) : utc(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1);
    a = from ? parse(from) : utc(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate() - 59);
  }
  if (a > b) throw new Error("Начало периода позже конца");
  return { fromDate: `${ymd(a)}T00:00:00Z`, toDate: `${ymd(b)}T23:59:59Z` };
}

// ---------- MCP (JSON-RPC 2.0 по stdio, по строке на сообщение) ----------
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // уведомления (initialized, cancelled) ответа не требуют
  switch (method) {
    case "initialize":
      return reply(id, {
        protocolVersion: params?.protocolVersion || "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "wordstat", version: "1.0.0" },
        instructions:
          "Яндекс Вордстат: частотность и подсказки запросов (wordstat_top), сезонность (wordstat_dynamics), география спроса (wordstat_regions), id регионов (wordstat_find_region). Регионы можно задавать названиями.",
      });
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return fail(id, -32602, `Нет инструмента ${params?.name}`);
      try {
        const text = await tool.run(params.arguments || {});
        return reply(id, { content: [{ type: "text", text }] });
      } catch (e) {
        log(e.message);
        return reply(id, { content: [{ type: "text", text: `Ошибка: ${e.message}` }], isError: true });
      }
    }
    default:
      return fail(id, -32601, `Метод ${method} не поддерживается`);
  }
}

// CLI для быстрой проверки: node tools/wordstat-mcp.mjs top "штукатурка стен" --regions Москва
if (process.argv[2]) {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = {}; const pos = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith("--")) { const k = rest[i].slice(2); const v = rest[++i]; args[k] = ["regions", "devices", "phrases"].includes(k) ? v.split(",") : /^\d+$/.test(v) ? Number(v) : v; }
    else pos.push(rest[i]);
  }
  const tool = TOOLS.find((t) => t.name === `wordstat_${cmd}`);
  if (!tool) { console.error(`Команды: ${TOOLS.map((t) => t.name.replace("wordstat_", "")).join(", ")}`); process.exit(2); }
  if (cmd === "top") args.phrases ??= pos; else if (cmd === "find_region") args.query ??= pos.join(" "); else args.phrase ??= pos.join(" ");
  tool.run(args).then((t) => console.log(t), (e) => { console.error(e.message); process.exit(1); });
} else {
  let buf = "";
  const pending = new Set();
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { fail(null, -32700, "Parse error"); continue; }
      const p = handle(msg).catch((e) => { log(e.stack); if (msg.id !== undefined) fail(msg.id, -32603, e.message); });
      pending.add(p); p.finally(() => pending.delete(p));
    }
  });
  process.stdin.on("end", () => Promise.allSettled([...pending]).then(() => process.exit(0)));
  log("готов", process.env.YANDEX_API_KEY || process.env.YANDEX_IAM_TOKEN ? "" : "(ключ не задан)");
}

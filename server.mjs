// Сервер сетки сайтов: один процесс на все домены. Сайт определяется по Host, страницы рендерятся
// из базы в память и кэшируются до следующего изменения данных. Плюс API, админка, кабинет мастера.
// Запуск: npm start   →  http://localhost:8080
//
// Настройки — в файле .env (образец: .env.example) или в переменных окружения:
//   PORT            порт (8080)
//   ADMIN_PASSWORD  пароль админки (по умолчанию «admin» — обязательно поменять на сервере!)
//   MASTER_CODE     временный мастер-код вместо СМС (по умолчанию 1985; пустая строка — отключить)
//   DB_PATH         путь к базе (data/remont.db)
//   COOKIE_SECURE=1 ставить cookie только по HTTPS (включите за HTTPS-прокси)
//   HOST            адрес для прослушивания (127.0.0.1 — только локально, за nginx)
//   TRUST_PROXY=1   брать IP клиента из X-Real-IP (только за своим прокси)
//
// ИИ-консультант (DeepSeek):
//   DEEPSEEK_API_KEY    ключ API (platform.deepseek.com → API keys)
//   DEEPSEEK_MODEL      модель (deepseek-flash)
//   CHAT_PER_HOUR       сообщений в час с одного IP (40)
//   CHAT_DAILY_LIMIT    сообщений в сутки всем консультантом — защита бюджета (1000)
//   CHAT_ENABLED=0      выключить консультанта

import "./lib/env.mjs"; // первым: загружает .env
import { createServer } from "node:http";
import { readFile, writeFile, stat, unlink, mkdir } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { Store, PHOTOS_DIR } from "./lib/db.mjs";
import { renderSite, sharedFile } from "./lib/build.mjs";
import { phoneDigits, maskPhone, formatPhone, esc } from "./lib/util.mjs";
import { renderMarkdown } from "./lib/content.mjs";
import { calcHtml, CALCS } from "./src/calcs.js";
import { Consultant, consultantConfigured, hasConsultant, MODEL, LlmError } from "./lib/consultant.mjs";

const PORT = Number(process.env.PORT) || 8080;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin"; // пустая строка — тоже «admin», а не вход без пароля
const MASTER_CODE = process.env.MASTER_CODE ?? "1985";
const COOKIE_SECURE = process.env.COOKIE_SECURE === "1";
const HOST = process.env.HOST || undefined; // 127.0.0.1 — слушать только локально (за nginx)
const TRUST_PROXY = process.env.TRUST_PROXY === "1";
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;

const store = new Store();
// Консультант — у каждого сайта свой (инструкции data/consultant/<сайт>/prompt.md)
const consultants = new Map();
function consultantFor(siteId) {
  if (!consultantConfigured() || !hasConsultant(siteId)) return null;
  if (!consultants.has(siteId)) consultants.set(siteId, new Consultant(store, siteId));
  return consultants.get(siteId);
}
const siteOf = (req) => store.siteForHost(req.headers.host);
const CHAT_PER_HOUR = Number(process.env.CHAT_PER_HOUR) || 40;
const CHAT_DAILY_LIMIT = Number(process.env.CHAT_DAILY_LIMIT) || 1000;
const CHAT_MAX_TURNS = 40;      // сообщений клиента в одном диалоге
const CHAT_MAX_CHARS = 1500;    // длина одного сообщения

// ------------------------------------------------------------------ рендер сайтов
// Страницы сайта рендерятся целиком в память (~0,1 с) при первом запросе и живут в кэше до изменения данных.
// После изменения новая версия рендерится сразу; пока она готовится, посетители получают прежнюю.
const siteCache = new Map(); // id → {files, etags, version}
let dataVersion = 1;
const rendering = new Map(); // id → Promise
function renderCached(siteId) {
  const cur = siteCache.get(siteId);
  if (cur && cur.version === dataVersion) return cur;
  if (!rendering.has(siteId)) {
    const version = dataVersion;
    rendering.set(siteId, renderSite(store, siteId).then(({ files }) => {
      const v = { files, etags: new Map(), version };
      if (!siteCache.get(siteId) || siteCache.get(siteId).version <= version) siteCache.set(siteId, v);
      return v;
    }).finally(() => rendering.delete(siteId)));
  }
  return cur ?? rendering.get(siteId); // устаревшая версия — сразу, первая — дождаться
}
/** Данные изменились: сбросить кэш всех сайтов (мастера общие) и дождаться новых версий */
async function rebuild() {
  dataVersion++;
  await Promise.all(store.listSites().map(async (x) => {
    renderCached(x.id);
    try { await rendering.get(x.id); } catch (e) { console.error(`Ошибка рендера ${x.id}:`, e); }
  }));
}

// ------------------------------------------------------------------ HTTP-помощники
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".xml": "application/xml", ".txt": "text/plain; charset=utf-8",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
};

class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== "string" && !Buffer.isBuffer(body);
  res.writeHead(status, {
    "Content-Type": isJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function cookies(req) {
  return Object.fromEntries((req.headers.cookie ?? "").split(/;\s*/).filter(Boolean).map((c) => {
    const i = c.indexOf("=");
    return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))];
  }));
}
const setCookie = (name, value, maxAge) =>
  `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${COOKIE_SECURE ? "; Secure" : ""}`;

async function readJson(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const ch of req) {
    size += ch.length;
    if (size > limit) throw new HttpError(413, "Слишком большой запрос");
    chunks.push(ch);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new HttpError(400, "Некорректный JSON"); }
}

// За прокси (nginx) адрес клиента берём из X-Real-IP, который ставит сам прокси.
// Без TRUST_PROXY=1 заголовкам не верим: их может подделать любой клиент.
const ip = (req) => ((TRUST_PROXY && req.headers["x-real-ip"]) || req.socket.remoteAddress || "").trim();

// Простое ограничение частоты (в памяти): не больше max событий за windowMs на ключ
const buckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const list = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) throw new HttpError(429, "Слишком много попыток, попробуйте позже");
  list.push(now);
  buckets.set(key, list);
}

// ------------------------------------------------------------------ авторизация
function auth(req) {
  const c = cookies(req);
  const admin = store.getSession(c.adm_sid, "admin");
  const owner = store.getSession(c.own_sid, "owner");
  return { admin: !!admin, ownerPhone: owner?.phoneDigits ?? null, tokens: c };
}
function requireAdmin(a) { if (!a.admin) throw new HttpError(401, "Нужно войти в админку"); }
function canEdit(a, c) { return a.admin || (a.ownerPhone && a.ownerPhone === c.phoneDigits); }
function loadEditable(a, id) {
  const c = store.getContractor(id);
  if (!c) throw new HttpError(404, "Визитка не найдена");
  if (!canEdit(a, c)) throw new HttpError(403, "Нет доступа к этой визитке. Подтвердите номер телефона");
  return c;
}
const actorOf = (a) => (a.admin ? "admin" : `owner:${a.ownerPhone}`);
const safeEqual = (x, y) => {
  const h = (s) => createHash("sha256").update(String(s)).digest();
  return timingSafeEqual(h(x), h(y));
};

/** Для формы редактирования */
function editorView(c) {
  return {
    id: c.id, slug: c.slug, name: c.name, phone: c.phone, telegram: c.telegram, whatsapp: c.whatsapp,
    photo: c.photo ? (/^https?:/.test(c.photo) ? c.photo : "/photos/" + c.photo) : "",
    experience: c.experience, about: c.about, published: c.published,
    areas: c.areas, prices: c.prices, updatedAt: c.updatedAt, updatedBy: c.updatedBy,
  };
}

// ------------------------------------------------------------------ фото
async function savePhoto(c, dataUrl, actor) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? ""));
  if (!m) throw new HttpError(400, "Ожидается фото в формате JPEG");
  const buf = Buffer.from(m[1], "base64");
  if (buf.length > MAX_PHOTO_BYTES) throw new HttpError(413, "Фото больше 3 МБ");
  if (!(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) throw new HttpError(400, "Файл не похож на JPEG");
  await mkdir(PHOTOS_DIR, { recursive: true });
  const file = `c${c.id}-${randomBytes(6).toString("hex")}.jpg`;
  await writeFile(join(PHOTOS_DIR, file), buf);
  const old = store.setPhoto(c.id, file, actor);
  await removePhotoFile(old);
  return file;
}
async function removePhotoFile(file) {
  // удаляем только загруженные через сайт файлы (c<id>-<hex>.jpg), и только если больше никем не используются
  if (file && /^c\d+-[0-9a-f]{12}\.jpg$/.test(file) && !store.photoInUse(file)) await unlink(join(PHOTOS_DIR, file)).catch(() => {});
}

// ------------------------------------------------------------------ API
const routes = [];
// raw: обработчик сам пишет ответ (потоковая передача)
const route = (method, pattern, handler, { limit = 64 * 1024, raw = false } = {}) =>
  routes.push({ method, re: new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), handler, limit, raw });

route("GET", "/api/meta", () => {
  const { services, cities, groups, areas, metro } = store.meta();
  const sites = store.listSites({ all: true }).map((x) => ({ id: x.id, name: x.shortTitle, domain: x.domain, sections: x.sections || {} }));
  return { sites, calcs: Object.keys(CALCS), services, cities, groups, areas, metro: metro.map(({ name, area }) => ({ name, area })) };
});

route("GET", "/api/me", ({ a }) => ({
  admin: a.admin,
  owner: a.ownerPhone ? { phone: maskPhone(a.ownerPhone), contractors: store.findByPhone(a.ownerPhone) } : null,
  masterCodeEnabled: !!MASTER_CODE,
}));

// --- вход владельца по СМС (имитация отправки)
function resolvePhone(body) {
  if (body.contractorId != null) {
    const c = store.getContractor(body.contractorId);
    if (!c) throw new HttpError(404, "Визитка не найдена");
    return c.phoneDigits;
  }
  const d = phoneDigits(body.phone);
  if (!d) throw new HttpError(400, "Введите номер телефона полностью, например +7 900 123-45-67");
  if (!store.findByPhone(d).length) throw new HttpError(404, "С этим номером в каталоге нет визиток. Проверьте номер или напишите администратору");
  return d;
}

route("GET", "/api/public/contractors/:id", ({ params }) => {
  const c = store.getContractor(params.id);
  if (!c) throw new HttpError(404, "Визитка не найдена");
  return { id: c.id, name: c.name, phone: maskPhone(c.phoneDigits) };
});

route("POST", "/api/otp/send", ({ body, req }) => {
  rateLimit("otp-send:" + ip(req), 10, 3600_000);
  const digits = resolvePhone(body);
  const r = store.createOtp(digits);
  if (r.retryAfter) throw new HttpError(429, `Повторно отправить код можно через ${r.retryAfter} с`, { retryAfter: r.retryAfter });
  const text = `Код для входа в каталог мастеров: ${r.code}. Никому его не сообщайте.`;
  // TODO: здесь будет вызов СМС-шлюза. Пока — только журнал.
  store.logSms(formatPhone(digits), text);
  console.log(`[SMS → ${formatPhone(digits)}] ${text}`);
  return { ok: true, phone: maskPhone(digits), retryAfter: 60, simulated: true };
});

route("POST", "/api/otp/verify", ({ body, req, res }) => {
  rateLimit("otp-verify:" + ip(req), 30, 3600_000);
  const digits = resolvePhone(body);
  const r = store.verifyOtp(digits, body.code, MASTER_CODE);
  if (r !== true) throw new HttpError(400, r.error);
  const s = store.createSession("owner", digits);
  res.setHeader("Set-Cookie", setCookie("own_sid", s.token, s.maxAge));
  return { ok: true, contractors: store.findByPhone(digits) };
});

// --- админ
route("POST", "/api/admin/login", ({ body, req, res }) => {
  rateLimit("admin-login:" + ip(req), 10, 15 * 60_000);
  if (!safeEqual(body.password ?? "", ADMIN_PASSWORD)) throw new HttpError(401, "Неверный пароль");
  const s = store.createSession("admin");
  res.setHeader("Set-Cookie", setCookie("adm_sid", s.token, s.maxAge));
  return { ok: true };
});

route("POST", "/api/logout", ({ a, body, res }) => {
  const kinds = body.kind ? [body.kind] : ["admin", "owner"];
  const out = [];
  if (kinds.includes("admin")) { store.deleteSession(a.tokens.adm_sid); out.push(setCookie("adm_sid", "", 0)); }
  if (kinds.includes("owner")) { store.deleteSession(a.tokens.own_sid); out.push(setCookie("own_sid", "", 0)); }
  res.setHeader("Set-Cookie", out);
  return { ok: true };
});

route("GET", "/api/admin/contractors", ({ a }) => {
  requireAdmin(a);
  return store.listContractors().map((c) => ({
    id: c.id, slug: c.slug, name: c.name, phone: c.phone, published: c.published, photo: !!c.photo,
    areas: c.areas, services: Object.keys(c.prices).length, updatedAt: c.updatedAt, updatedBy: c.updatedBy,
  }));
});

route("GET", "/api/admin/sms", ({ a }) => { requireAdmin(a); return store.listSms(200); });

// --- визитки
route("GET", "/api/contractors/:id", ({ a, params }) => editorView(loadEditable(a, params.id)));

route("POST", "/api/contractors", async ({ a, body }) => {
  requireAdmin(a);
  const { value, errors } = store.validate(body);
  if (errors.length) throw new HttpError(422, "Проверьте поля", { errors });
  const id = store.create(value, "admin");
  await rebuild();
  return editorView(store.getContractor(id));
});

route("PUT", "/api/contractors/:id", async ({ a, params, body }) => {
  const c = loadEditable(a, params.id);
  const input = { ...body };
  if (!a.admin) {
    // Владелец не может сменить номер (он подтверждает владение) и скрыть/показать визитку
    input.phone = c.phone;
    input.published = c.published;
  }
  const { value, errors } = store.validate(input);
  if (errors.length) throw new HttpError(422, "Проверьте поля", { errors });
  store.update(c.id, value, actorOf(a));
  await rebuild();
  return editorView(store.getContractor(c.id));
});

route("DELETE", "/api/contractors/:id", async ({ a, params }) => {
  requireAdmin(a);
  const c = store.remove(Number(params.id), "admin");
  if (!c) throw new HttpError(404, "Визитка не найдена");
  await removePhotoFile(c.photo);
  await rebuild();
  return { ok: true };
});

route("POST", "/api/contractors/:id/photo", async ({ a, params, body }) => {
  const c = loadEditable(a, params.id);
  await savePhoto(c, body.dataUrl, actorOf(a));
  await rebuild();
  return editorView(store.getContractor(c.id));
}, { limit: 5 * 1024 * 1024 });

route("DELETE", "/api/contractors/:id/photo", async ({ a, params }) => {
  const c = loadEditable(a, params.id);
  const old = store.setPhoto(c.id, "", actorOf(a));
  await removePhotoFile(old);
  await rebuild();
  return editorView(store.getContractor(c.id));
});

// ------------------------------------------------------------------ ИИ-консультант
const chatBusy = new Set();
const hashIp = (req) => createHash("sha256").update("chat:" + ip(req)).digest("hex").slice(0, 16);

route("GET", "/api/chat/status", ({ req }) => ({ enabled: !!consultantFor(siteOf(req).id) }));

/** Сообщение клиента → ответ консультанта потоком (Server-Sent Events) */
route("POST", "/api/chat", async ({ req, res, body }) => {
  const site = siteOf(req);
  const consultant = consultantFor(site.id);
  if (!consultant) throw new HttpError(503, "Консультант пока не подключён");
  const text = String(body.text ?? "").trim();
  if (!text) throw new HttpError(400, "Напишите сообщение");
  if (text.length > CHAT_MAX_CHARS) throw new HttpError(400, `Сообщение слишком длинное — до ${CHAT_MAX_CHARS} символов`);

  let chat = store.getChatByToken(body.token);
  if (chat && chat.site !== site.id) chat = null; // диалог с другого сайта сетки — начинаем новый
  let token = chat ? body.token : null;
  if (chat && chat.userTurns >= CHAT_MAX_TURNS) throw new HttpError(429, "Диалог получился очень длинным. Начните новый — так консультант лучше вас поймёт");
  if (chat && chatBusy.has(chat.id)) throw new HttpError(409, "Подождите, консультант ещё отвечает");
  rateLimit("chat:" + ip(req), CHAT_PER_HOUR, 3600_000);
  const today = new Date().toISOString().slice(0, 10);
  if (store.chatTurnsSince(today) >= CHAT_DAILY_LIMIT) throw new HttpError(429, "Консультант сегодня перегружен. Попробуйте завтра или выберите мастера в каталоге ниже");
  if (!chat) { const c = store.createChat(hashIp(req), site.id); chat = store.getChat(c.id); token = c.token; }

  // Страница, с которой пишет клиент (статья, калькулятор): подсказка консультанту
  const context = String(body.context ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (context && context !== chat.context) { store.setChatContext(chat.id, context); chat.context = context; }

  chatBusy.add(chat.id);
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store",
    "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff",
  });
  const emit = (ev) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`); };
  emit({ type: "chat", token });
  try {
    await consultant.turn(chat, text, emit);
    emit({ type: "done" });
  } catch (e) {
    emit({ type: "error", message: chatErrorMessage(e) });
  } finally {
    chatBusy.delete(chat.id);
    res.end();
  }
}, { raw: true });

function chatErrorMessage(e) {
  if (!(e instanceof LlmError)) { console.error("ИИ-консультант:", e); return "Что-то пошло не так. Попробуйте отправить сообщение ещё раз"; }
  console.error(`ИИ-консультант: ${e.status ? "HTTP " + e.status + ": " : ""}${e.message}`);
  if (e.status === 401) console.error("  → ключ DEEPSEEK_API_KEY не подходит");
  if (e.status === 402) console.error("  → на счёте DeepSeek закончились деньги: platform.deepseek.com → Top up");
  if (e.status === 429 || e.status >= 500) return "Консультант сейчас перегружен. Попробуйте через минуту";
  if (e.status === 0) return "Нет связи с консультантом. Попробуйте ещё раз";
  if ([401, 402, 403].includes(e.status)) return "Консультант временно недоступен";
  return "Что-то пошло не так. Попробуйте отправить сообщение ещё раз";
}

/** Переписка для показа: текст клиента и консультанта + показанные карточки */
function chatTranscript(chatId, { forAdmin = false } = {}) {
  const out = [];
  const consultant = consultantFor(store.getChat(chatId)?.site);
  const args = (c) => { try { return JSON.parse(c.function.arguments); } catch { return {}; } };
  for (const m of store.chatMessages(chatId)) {
    if (m.role === "tool") continue;
    const text = (m.content ?? "").trim();
    if (text) {
      const last = out.at(-1);
      if (m.role === "assistant" && last?.role === "assistant") last.text += "\n\n" + text;
      else out.push({ role: m.role, text });
    }
    for (const c of m.tool_calls ?? []) {
      const input = args(c);
      if (c.function.name === "show_recommendations") {
        out.push({ role: "recs", cards: consultant && Array.isArray(input.picks) ? consultant.cards(input.picks, input.brief?.services ?? []) : [], ...(forAdmin && { brief: input.brief }) });
      } else if (forAdmin) out.push({ role: "tool", name: c.function.name, input });
    }
  }
  return out;
}

route("POST", "/api/chat/history", ({ body }) => {
  const chat = store.getChatByToken(body.token);
  if (!chat) throw new HttpError(404, "Диалог не найден");
  return { messages: chatTranscript(chat.id) };
});

route("GET", "/api/admin/chats", ({ a }) => { requireAdmin(a); return store.listChats(300); });
route("GET", "/api/admin/chats/:id", ({ a, params }) => {
  requireAdmin(a);
  const chat = store.getChat(params.id);
  if (!chat) throw new HttpError(404, "Диалог не найден");
  return { chat, messages: chatTranscript(chat.id, { forAdmin: true }) };
});

// ------------------------------------------------------------------ статьи и сайты (админка)
const articleSite = (a, siteId) => { requireAdmin(a); if (!store.getSite(siteId)) throw new HttpError(404, "Нет такого сайта"); return siteId; };
route("GET", "/api/admin/articles", ({ a, req }) => {
  requireAdmin(a);
  const site = new URL(req.url, "http://x").searchParams.get("site");
  return store.listArticlesBrief(site || null);
});
route("GET", "/api/admin/articles/:id", ({ a, params }) => {
  requireAdmin(a);
  const x = store.getArticle(params.id);
  if (!x) throw new HttpError(404, "Статья не найдена");
  return { ...x, url: store.getSite(x.site)?.baseUrl + `/${x.section}/${x.slug}/`, revisions: store.listRevisions(x.id).map(({ data, ...r }) => r) };
});
async function saveArticle(a, id, siteId, body) {
  const { value, errors } = store.validateArticle(body, siteId);
  if (errors.length) throw new HttpError(422, "Проверьте поля", { errors });
  const r = store.saveArticle(id, siteId, value, "admin");
  if (r.error) throw new HttpError(422, r.error.message, { errors: [r.error] });
  if (!r.unchanged) await rebuild();
  return r.id;
}
route("POST", "/api/admin/articles", async ({ a, body }) => {
  const siteId = articleSite(a, body.site);
  return { id: await saveArticle(a, null, siteId, body) };
}, { limit: 1024 * 1024 });
route("PUT", "/api/admin/articles/:id", async ({ a, params, body }) => {
  requireAdmin(a);
  const x = store.getArticle(params.id);
  if (!x) throw new HttpError(404, "Статья не найдена");
  await saveArticle(a, x.id, x.site, body);
  return { ok: true };
}, { limit: 1024 * 1024 });
route("DELETE", "/api/admin/articles/:id", async ({ a, params }) => {
  requireAdmin(a);
  if (!store.deleteArticle(params.id)) throw new HttpError(404, "Статья не найдена");
  await rebuild();
  return { ok: true };
});
route("GET", "/api/admin/articles/:id/revisions/:rev", ({ a, params }) => {
  requireAdmin(a);
  const r = store.listRevisions(params.id).find((x) => x.id === Number(params.rev));
  if (!r) throw new HttpError(404, "Версия не найдена");
  return r;
});
/** Предпросмотр текста: Markdown → HTML (калькуляторы и врезки — заглушками) */
route("POST", "/api/admin/preview", ({ a, body }) => {
  requireAdmin(a);
  const { html } = renderMarkdown(String(body.body ?? ""), {
    directive: (name, arg) => name === "cta" ? `<aside class="cta-inline"><p>${esc(arg || "Подберём мастера")}</p><a class="btn" href="#">Подобрать мастера</a></aside>`
      : name === "calc" ? (CALCS[arg] ? calcHtml(arg) : `<div class="alert alert-error">Нет калькулятора «${esc(arg)}»</div>`) : "",
  });
  return { html };
}, { limit: 1024 * 1024 });
/** Страница статьи целиком, как на сайте (в том числе черновик) */
const previewCache = new Map(); // site → {version, files}
route("GET", "/api/admin/articles/:id/page", async ({ a, params, res }) => {
  requireAdmin(a);
  const x = store.getArticle(params.id);
  if (!x) throw new HttpError(404, "Статья не найдена");
  let c = previewCache.get(x.site);
  if (!c || c.version !== dataVersion) { c = { version: dataVersion, ...(await renderSite(store, x.site, { drafts: true })) }; previewCache.set(x.site, c); }
  const html = c.files.get(`${x.section}/${x.slug}/index.html`);
  if (!html) throw new HttpError(404, "Страница не построена: проверьте раздел");
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
  res.end(html.replace("<head>", `<head><base href="/${x.section}/${x.slug}/">`));
}, { raw: true });
/** Картинка для статьи → /photos/a-<hex>.<ext> */
route("POST", "/api/admin/uploads", async ({ a, body }) => {
  requireAdmin(a);
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.dataUrl ?? ""));
  if (!m) throw new HttpError(400, "Нужна картинка JPEG, PNG или WebP");
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > 4 * 1024 * 1024) throw new HttpError(413, "Картинка больше 4 МБ");
  const ok = { jpeg: buf[0] === 0xff && buf[1] === 0xd8, png: buf[0] === 0x89 && buf[1] === 0x50, webp: buf.slice(8, 12).toString() === "WEBP" }[m[1]];
  if (!ok) throw new HttpError(400, "Файл не похож на картинку");
  await mkdir(PHOTOS_DIR, { recursive: true });
  const file = `a-${randomBytes(6).toString("hex")}.${m[1] === "jpeg" ? "jpg" : m[1]}`;
  await writeFile(join(PHOTOS_DIR, file), buf);
  return { url: "/photos/" + file };
}, { limit: 6 * 1024 * 1024 });

route("GET", "/api/admin/sites", ({ a }) => {
  requireAdmin(a);
  const stats = store.siteStats();
  return store.listSites({ all: true }).map((x) => ({ ...x, stats: stats[x.id], consultant: hasConsultant(x.id) }));
});
route("PUT", "/api/admin/sites/:id", async ({ a, params, body }) => {
  requireAdmin(a);
  const cur = store.getSite(params.id);
  if (!cur) throw new HttpError(404, "Нет такого сайта");
  const TEXT = ["title", "shortTitle", "description", "heroTitle", "heroLead", "who", "whoPlural", "greeting", "texture"];
  const config = {};
  for (const k of TEXT) if (k in body) config[k] = String(body[k] ?? "").trim().slice(0, 400);
  if ("accent" in body) {
    if (!/^#[0-9a-f]{6}$/i.test(body.accent)) throw new HttpError(422, "Цвет — в формате #0f766e", { errors: [{ field: "accent", message: "Цвет — в формате #0f766e" }] });
    config.accent = body.accent.toLowerCase();
  }
  if (body.sections && typeof body.sections === "object") {
    config.sections = {};
    for (const [id, s] of Object.entries(body.sections)) {
      if (!/^[a-z0-9-]+$/.test(id)) throw new HttpError(422, `Адрес раздела «${id}» — латиница, цифры, дефис`);
      config.sections[id] = Object.fromEntries(["name", "title", "lead", "texture"].map((k) => [k, String(s?.[k] ?? "").trim().slice(0, 400)]));
    }
  }
  if (config.texture === "") delete config.texture;
  store.updateSite(cur.id, { enabled: body.enabled === undefined ? undefined : !!body.enabled, config });
  await rebuild();
  return store.getSite(cur.id);
});

async function handleApi(req, res, pathname) {
  const r = routes.find((x) => x.method === req.method && x.re.test(pathname));
  if (!r) {
    const exists = routes.some((x) => x.re.test(pathname));
    throw new HttpError(exists ? 405 : 404, exists ? "Метод не поддерживается" : "Нет такого метода API");
  }
  if (req.method !== "GET") {
    // Защита от CSRF: браузер не пришлёт такой заголовок с чужого сайта без CORS-разрешения
    if (req.headers["x-requested-with"] !== "fetch") throw new HttpError(403, "Запрос отклонён");
  }
  const params = r.re.exec(pathname).groups ?? {};
  const body = req.method === "GET" ? {} : await readJson(req, r.limit);
  const result = await r.handler({ req, res, params, body, a: auth(req) });
  if (!r.raw) send(res, 200, result, { "Cache-Control": "no-store" });
}

// ------------------------------------------------------------------ страницы и файлы
const LONG_CACHE = /^\/(assets\/tex\/|og\/|favicon\.(ico|svg)$|apple-touch-icon\.png$|icon-\d+\.png$)/;
function respond(req, res, status, body, type, p) {
  const headers = { "Content-Type": type, "X-Content-Type-Options": "nosniff" };
  if (p.startsWith("/admin") || p.startsWith("/edit")) Object.assign(headers, { "X-Frame-Options": "DENY", "Cache-Control": "no-store" });
  else if (p.startsWith("/photos/")) headers["Cache-Control"] = "public, max-age=31536000, immutable";
  else if (LONG_CACHE.test(p)) headers["Cache-Control"] = "public, max-age=604800";
  else headers["Cache-Control"] = "no-cache";
  // ETag: при no-cache браузер переспрашивает и получает 304 вместо всего файла
  const etag = `"${createHash("sha1").update(body).digest("base64url").slice(0, 16)}"`;
  headers.ETag = etag;
  if (status === 200 && req.headers["if-none-match"] === etag) { res.writeHead(304, headers); return res.end(); }
  res.writeHead(status, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

async function servePage(req, res, pathname) {
  const p = normalize(pathname).replace(/\\/g, "/");
  if (p.includes("..")) return send(res, 403, "Forbidden");
  const site = siteOf(req);
  const shared = sharedFile(site.id, p);
  if (shared) {
    const body = shared.data ?? await readFile(shared.file).catch(() => null);
    if (body != null) return respond(req, res, 200, body, TYPES[shared.ext ?? extname(shared.file)] ?? "application/octet-stream", p);
  }
  const { files } = await renderCached(site.id);
  let key = p.replace(/^\//, "");
  if (key === "" || key.endsWith("/")) key += "index.html";
  else if (!files.has(key) && files.has(key + "/index.html")) { res.writeHead(301, { Location: pathname + "/" }); return res.end(); }
  const body = files.get(key);
  if (body != null) return respond(req, res, 200, body, TYPES[extname(key)] ?? "application/octet-stream", p);
  respond(req, res, 404, files.get("404.html") ?? "404", TYPES[".html"], p);
}

const server = createServer(async (req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, "http://x").pathname); }
  catch { return send(res, 400, "Bad request"); }
  try {
    if (pathname.startsWith("/api/")) await handleApi(req, res, pathname);
    else if (req.method === "GET" || req.method === "HEAD") await servePage(req, res, pathname);
    else send(res, 405, "Method not allowed");
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...e.extra });
    console.error(e);
    send(res, 500, { error: "Внутренняя ошибка сервера" });
  }
});

// ------------------------------------------------------------------ старт
if (!store.listContractors().length) console.log("ℹ База пуста. Загрузите мастеров: npm run import");
const sites = store.listSites();
await Promise.all(sites.map((x) => renderCached(x.id))); // прогрев: первые посетители не ждут рендера
server.listen(PORT, HOST, () => {
  console.log(`\nСайты (${sites.length}): ${sites.map((x) => `${x.shortTitle} — ${x.domain}`).join("; ")}`);
  console.log(`Локально: http://localhost:${PORT}/ — первый сайт, другие — http://<id>.localhost:${PORT}/ (${sites.map((x) => x.id).join(", ")})`);
  console.log(`Админка:  http://localhost:${PORT}/admin/`);
  if (ADMIN_PASSWORD === "admin") console.warn("⚠ Пароль админки «admin». Перед публикацией задайте свой в .env (ADMIN_PASSWORD).");
  if (MASTER_CODE) console.warn(`⚠ Включён мастер-код ${MASTER_CODE} вместо СМС (временный режим). Отключить: MASTER_CODE=""`);
  console.log("ℹ СМС не отправляются: коды пишутся в консоль и в «Журнал СМС» в админке.");
  if (!consultantConfigured()) return console.log("ℹ ИИ-консультант выключен: впишите DEEPSEEK_API_KEY в файл .env (образец — .env.example).\n");
  const withChat = sites.filter((x) => hasConsultant(x.id));
  console.log(`ℹ ИИ-консультант: DeepSeek ${MODEL}, не больше ${CHAT_DAILY_LIMIT} сообщений в сутки. Есть на сайтах: ${withChat.map((x) => x.id).join(", ") || "—"}` +
    (withChat.length < sites.length ? `; нет инструкций (data/consultant/<сайт>/prompt.md): ${sites.filter((x) => !hasConsultant(x.id)).map((x) => x.id).join(", ")}` : ""));
  const any = withChat[0] && consultantFor(withChat[0].id);
  if (any) any.check().then((problem) => console[problem ? "warn" : "log"](problem ? `⚠ ИИ-консультант: ${problem}\n` : "✓ Ключ DeepSeek работает, модель доступна.\n"));
});

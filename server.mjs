// Сервер каталога: публичные страницы (dist/), API, админка, редактирование визитки владельцем.
// Запуск: npm start   →  http://localhost:8080
//
// Переменные окружения:
//   PORT            порт (8080)
//   ADMIN_PASSWORD  пароль админки (по умолчанию «admin» — обязательно поменять на сервере!)
//   MASTER_CODE     временный мастер-код вместо СМС (по умолчанию 1985; пустая строка — отключить)
//   DB_PATH         путь к базе (data/remont.db)
//   BASE_URL        адрес сайта для sitemap/canonical
//   COOKIE_SECURE=1 ставить cookie только по HTTPS (включите за HTTPS-прокси)

import { createServer } from "node:http";
import { readFile, writeFile, stat, unlink, mkdir } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { Store, PHOTOS_DIR } from "./lib/db.mjs";
import { buildSite } from "./lib/build.mjs";
import { phoneDigits, maskPhone, formatPhone } from "./lib/util.mjs";

const PORT = Number(process.env.PORT) || 8080;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "admin";
const MASTER_CODE = process.env.MASTER_CODE ?? "1985";
const COOKIE_SECURE = process.env.COOKIE_SECURE === "1";
const DIST = fileURLToPath(new URL("./dist/", import.meta.url));
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;

const store = new Store();

// ------------------------------------------------------------------ пересборка сайта
// После каждого изменения пересобираем публичные страницы. Если во время сборки пришло
// ещё изменение — соберём ещё раз сразу после.
let building = null, again = false;
function rebuild() {
  if (building) { again = true; return building; }
  building = (async () => {
    do {
      again = false;
      try { await buildSite(store, { quiet: true }); }
      catch (e) { console.error("Ошибка сборки:", e); }
    } while (again);
    building = null;
  })();
  return building;
}

// ------------------------------------------------------------------ HTTP-помощники
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".xml": "application/xml", ".txt": "text/plain; charset=utf-8",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml",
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

const ip = (req) => (req.headers["x-forwarded-for"]?.split(",")[0] ?? req.socket.remoteAddress ?? "").trim();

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
const route = (method, pattern, handler, { limit = 64 * 1024 } = {}) =>
  routes.push({ method, re: new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), handler, limit });

route("GET", "/api/meta", () => {
  const { services, groups, areas } = store.meta();
  return { services, groups, areas: areas.map(({ id, name, group }) => ({ id, name, group })) };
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
  send(res, 200, result, { "Cache-Control": "no-store" });
}

// ------------------------------------------------------------------ статика
async function serveStatic(req, res, pathname) {
  const p = normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  let file = join(DIST, p);
  if (!file.startsWith(DIST)) return send(res, 403, "Forbidden");
  try {
    if ((await stat(file)).isDirectory()) {
      if (!pathname.endsWith("/")) { res.writeHead(301, { Location: pathname + "/" }); return res.end(); }
      file = join(file, "index.html");
    }
    const body = await readFile(file);
    const headers = { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "X-Content-Type-Options": "nosniff" };
    if (p.startsWith("/admin") || p.startsWith("/edit")) Object.assign(headers, { "X-Frame-Options": "DENY", "Cache-Control": "no-store" });
    else if (p.startsWith("/photos/")) headers["Cache-Control"] = "public, max-age=31536000, immutable";
    else headers["Cache-Control"] = "no-cache";
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    const body = await readFile(join(DIST, "404.html")).catch(() => "404");
    res.writeHead(404, { "Content-Type": TYPES[".html"] });
    res.end(body);
  }
}

const server = createServer(async (req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, "http://x").pathname); }
  catch { return send(res, 400, "Bad request"); }
  try {
    if (pathname.startsWith("/api/")) await handleApi(req, res, pathname);
    else if (req.method === "GET" || req.method === "HEAD") await serveStatic(req, res, pathname);
    else send(res, 405, "Method not allowed");
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...e.extra });
    console.error(e);
    send(res, 500, { error: "Внутренняя ошибка сервера" });
  }
});

// ------------------------------------------------------------------ старт
if (!store.listContractors().length) console.log("ℹ База пуста. Загрузите мастеров: npm run import");
await buildSite(store);
server.listen(PORT, () => {
  console.log(`\nКаталог:  http://localhost:${PORT}/`);
  console.log(`Админка:  http://localhost:${PORT}/admin/`);
  console.log(`Кабинет:  http://localhost:${PORT}/edit/`);
  if (!process.env.ADMIN_PASSWORD) console.warn("⚠ ADMIN_PASSWORD не задан — пароль админки «admin». На сервере обязательно задайте свой.");
  if (MASTER_CODE) console.warn(`⚠ Включён мастер-код ${MASTER_CODE} вместо СМС (временный режим). Отключить: MASTER_CODE=""`);
  console.log("ℹ СМС не отправляются: коды пишутся в консоль и в «Журнал СМС» в админке.\n");
});

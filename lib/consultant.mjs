// ИИ-консультант: выясняет у клиента, что нужно сделать, понятным языком,
// сам ищет мастеров в базе и показывает подходящих. Работает через API DeepSeek
// (OpenAI-совместимый /chat/completions), без сторонних библиотек.
//
// Как устроено:
//   • Инструкции (system) = data/consultant/<сайт>/prompt.md, куда подставляются справочники (услуги сайта, районы)
//     и data/consultant/<сайт>/knowledge.md. У каждого сайта сетки свой консультант; нет prompt.md — консультанта нет. Они идут первыми и не меняются — DeepSeek сам кэширует
//     такой общий префикс, повторные запросы дешевле.
//   • У модели два инструмента: search_contractors (поиск по базе) и show_recommendations
//     (показать клиенту выбранных мастеров и сохранить заявку).
//   • Переписка хранится в SQLite (chats, chat_messages) в формате сообщений API.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ROOT } from "./db.mjs";

const API_URL = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/$/, "");
export const MODEL = process.env.DEEPSEEK_MODEL || "deepseek-flash";
const MAX_TOOL_ROUNDS = 6;
const MAX_OUTPUT_TOKENS = Number(process.env.CHAT_MAX_TOKENS) || 4000;
const REQUEST_TIMEOUT_MS = 120_000;
const file = (siteId, name) => fileURLToPath(new URL(`data/consultant/${siteId}/${name}`, ROOT));
/** Есть ли у сайта инструкции консультанта */
export const hasConsultant = (siteId) => existsSync(file(siteId, "prompt.md"));

const rub = (n) => new Intl.NumberFormat("ru-RU").format(n) + " ₽";

export function consultantConfigured() {
  return process.env.CHAT_ENABLED !== "0" && !!process.env.DEEPSEEK_API_KEY;
}

/** Ошибка API DeepSeek: status — HTTP-код (0 — нет связи) */
export class LlmError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ------------------------------------------------------------------ инструкции
function buildSystem(store, siteId) {
  const { services, cities, groups, areas } = store.siteMeta(siteId);
  const read = (name) => (existsSync(file(siteId, name)) ? readFileSync(file(siteId, name), "utf8") : "");
  const names = (list) => list.map((a) => a.name).join(", ");
  const vars = {
    services: services.map((s) => `- ${s.key}: ${s.name} (цена за ${s.unit}; ${s.group})`).join("\n"),
    // Метро в промпт не кладём (сотни станций) — инструмент сам находит район по станции
    areas: cities.map((c) => {
      const gs = groups.filter((g) => g.city === c.id);
      const body = gs.length
        ? gs.map((g) => `  ${g.short}: ${names(areas.filter((a) => a.group === g.id))}`).join("\n")
        : "  " + names(areas.filter((a) => a.city === c.id));
      return `${c.name} (city: ${c.id}):\n${body}`;
    }).join("\n"),
    knowledge: read("knowledge.md"),
  };
  const prompt = read("prompt.md");
  if (!prompt) throw new Error(`Нет файла data/consultant/${siteId}/prompt.md с инструкциями консультанта`);
  return prompt.replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m);
}

// ------------------------------------------------------------------ инструменты
function buildTools(store, siteId) {
  const keys = store.siteMeta(siteId).services.map((s) => s.key);
  const fn = (name, description, parameters) => ({ type: "function", function: { name, description, parameters } });
  return [
    fn(
      "search_contractors",
      "Найти мастеров в базе каталога: кто работает в городе (и, если указан, в районе или у станции метро) и выполняет нужные виды работ. " +
        "Возвращает до 8 мастеров с ценами на запрошенные работы, опытом и описанием. Если в районе никого нет, вернёт мастеров из других районов того же города.",
      {
        type: "object",
        properties: {
          services: { type: "array", items: { type: "string", enum: keys }, minItems: 1, description: "Ключи видов работ из справочника" },
          city: { type: "string", enum: store.meta().cities.map((c) => c.id), description: "Город" },
          area: { type: "string", description: "Необязательно: район, округ Москвы (например «СЗАО») или станция метро («м. Пушкинская»). Пусто — весь город" },
        },
        required: ["services", "city"],
        additionalProperties: false,
      },
    ),
    fn(
      "show_recommendations",
      "Показать клиенту карточки выбранных мастеров (1–3) и сохранить заявку. Вызывай после search_contractors, только с id из его результатов.",
      {
        type: "object",
        properties: {
          picks: {
            type: "array", minItems: 1, maxItems: 3,
            items: {
              type: "object",
              properties: {
                id: { type: "integer", description: "id мастера из результатов поиска" },
                why: { type: "string", description: "Почему подходит — одно короткое предложение для клиента" },
              },
              required: ["id", "why"],
              additionalProperties: false,
            },
          },
          brief: {
            type: "object",
            description: "Заявка: всё, что выяснили. Неизвестное не выдумывай — оставь пустым.",
            properties: {
              summary: { type: "string", description: "Суть задачи в 1–2 предложениях простым языком" },
              for_master: { type: "string", description: "Техзадание для мастера профессиональным языком: работы, объёмы, материалы, особенности" },
              area: { type: "string" },
              services: { type: "array", items: { type: "string", enum: keys } },
              object: { type: "string", description: "Тип объекта и состояние: новостройка, вторичка, дом…" },
              volume: { type: "string", description: "Объёмы: площади, количество точек" },
              timing: { type: "string" },
              budget: { type: "string" },
              materials: { type: "string", description: "Кто покупает материалы, что уже выбрано" },
              open_questions: { type: "array", items: { type: "string" }, description: "Что мастеру уточнить у клиента или на осмотре" },
            },
            required: ["summary", "for_master", "area", "services"],
            additionalProperties: false,
          },
        },
        required: ["picks", "brief"],
        additionalProperties: false,
      },
    ),
  ];
}

// Проверка аргументов инструментов: модель может прислать что угодно
const isStr = (x, max = 4000) => typeof x === "string" && x.length <= max;
function validateSearch(input, keys) {
  if (!input || !Array.isArray(input.services) || !input.services.length || !input.services.every((k) => keys.has(k))) return "services: нужен непустой список ключей из справочника";
  if (!isStr(input.city, 10)) return "city: укажите город из справочника";
  if (input.area != null && !isStr(input.area, 100)) return "area: строка";
  return null;
}
function validateShow(input, keys) {
  const p = input?.picks, b = input?.brief;
  if (Array.isArray(p)) p.forEach((x) => { if (typeof x?.id === "string" && /^\d+$/.test(x.id)) x.id = Number(x.id); });
  if (!Array.isArray(p) || p.length < 1 || p.length > 3 || !p.every((x) => Number.isInteger(x?.id) && isStr(x.why, 500))) return "picks: 1–3 элемента {id, why}";
  if (!b || !isStr(b.summary) || !isStr(b.for_master) || !isStr(b.area, 200) || !Array.isArray(b.services) || !b.services.every((k) => keys.has(k))) return "brief: обязательны summary, for_master, area, services";
  for (const f of ["object", "volume", "timing", "budget", "materials"]) if (b[f] != null && !isStr(b[f], 1000)) return `brief.${f}: строка`;
  if (b.open_questions != null && !(Array.isArray(b.open_questions) && b.open_questions.every((q) => isStr(q, 500)))) return "brief.open_questions: список строк";
  return null;
}

// ------------------------------------------------------------------ запрос к API
/** Server-Sent Events → объекты из строк «data: {...}» */
async function* readSse(body) {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue; // пустые строки и «: keep-alive»
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      yield JSON.parse(data);
    }
  }
}

const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Сеть до API бывает нестабильной (часть соединений просто не устанавливается).
// Поэтому ждём заголовков ответа недолго и быстро пробуем снова — до начала ответа повтор безопасен.
const HEADERS_TIMEOUT_MS = Number(process.env.LLM_CONNECT_TIMEOUT_MS) || 7000;
const NET_RETRIES = Number(process.env.LLM_NET_RETRIES) || 8;

/** fetch с коротким ожиданием заголовков и повторами при сбое соединения */
async function fetchRetry(url, init, totalMs) {
  for (let attempt = 1; ; attempt++) {
    const headers = new AbortController();
    const timer = setTimeout(() => headers.abort(new Error("нет ответа за " + HEADERS_TIMEOUT_MS + " мс")), HEADERS_TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, signal: AbortSignal.any([headers.signal, AbortSignal.timeout(totalMs)]) });
    } catch (e) {
      if (attempt >= NET_RETRIES) throw e;
      await sleep(300);
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Один запрос к модели с потоковым ответом. onText получает куски текста по мере генерации.
 * Возвращает {message, finish, usage}; message — готовое сообщение ассистента для истории.
 * Сбои соединения повторяет (fetchRetry), перегрузку API — до 2 раз; всё это — пока не пришёл ответ.
 */
async function chatCompletion({ messages, tools }, onText) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetchRetry(API_URL + "/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: MODEL, messages, tools, tool_choice: "auto",
          max_tokens: MAX_OUTPUT_TOKENS, stream: true, stream_options: { include_usage: true },
        }),
      }, REQUEST_TIMEOUT_MS);
    } catch (e) {
      throw new LlmError(0, `Нет связи с ${API_URL}: ${e.cause?.code ?? e.cause?.message ?? e.message}`);
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (RETRY_STATUSES.has(res.status) && attempt < 2) { await sleep(1500 * (attempt + 1)); continue; }
      throw new LlmError(res.status, body.error?.message || `HTTP ${res.status}`);
    }

    let content = "", reasoning = "", finish = null, usage = null;
    const calls = []; // собираем вызовы инструментов из кусочков по index
    for await (const chunk of readSse(res.body)) {
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const d = choice.delta ?? {};
      if (d.reasoning_content) reasoning += d.reasoning_content;
      if (d.content) { content += d.content; onText(d.content); }
      for (const tc of d.tool_calls ?? []) {
        const c = (calls[tc.index ?? calls.length] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.function.name += tc.function.name;
        if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    const message = { role: "assistant", content: content || null };
    if (reasoning) message.reasoning_content = reasoning;
    const toolCalls = calls.filter(Boolean);
    if (toolCalls.length) message.tool_calls = toolCalls;
    return { message, finish, usage };
  }
}

/**
 * История для запроса. Рассуждения модели (reasoning_content, если модель думает) передаём обратно
 * только внутри текущего хода — пока она работает с инструментами; из прошлых ходов убираем.
 */
function forApi(history) {
  const lastUser = history.findLastIndex((m) => m.role === "user");
  return history.map((m, i) => {
    if (m.role !== "assistant" || !m.reasoning_content || i > lastUser) return m;
    const { reasoning_content, ...rest } = m;
    return rest;
  });
}

// ------------------------------------------------------------------ консультант
export class Consultant {
  constructor(store, siteId) {
    this.store = store;
    this.siteId = siteId;
    this.system = buildSystem(store, siteId);
    this.tools = buildTools(store, siteId);
    this.serviceKeys = new Set(store.siteMeta(siteId).services.map((s) => s.key));
  }

  /** Проверить при запуске, что ключ работает и модель доступна (GET /models) */
  async check() {
    try {
      const res = await fetchRetry(API_URL + "/models", { headers: { Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` } }, 60_000);
      if (res.status === 401) return "ключ DEEPSEEK_API_KEY не подходит (401)";
      if (!res.ok) return `не удалось получить список моделей (HTTP ${res.status})`;
      const ids = ((await res.json()).data ?? []).map((x) => x.id);
      if (ids.length && !ids.includes(MODEL)) return `модели «${MODEL}» нет среди доступных: ${ids.join(", ")}. Укажите одну из них в DEEPSEEK_MODEL`;
      return null;
    } catch (e) {
      return `нет связи с ${API_URL} (${e.cause?.code ?? e.message})`;
    }
  }

  /** Поиск мастеров для инструмента search_contractors */
  search({ services, city, area }) {
    const { store } = this;
    const m = store.siteMeta(this.siteId);
    if (!m.cityById[city]) return { error: `Города «${city}» нет. Доступны: ${m.cities.map((c) => `${c.id} (${c.name})`).join(", ")}` };
    let refs = [city];
    if (area?.trim()) {
      const r = store.resolvePlace(area, city);
      if (r.error) return { error: `${r.error}.${r.hints?.length ? " Похожие: " + r.hints.join(", ") + "." : ""} Уточните у клиента район или ближайшее метро, либо ищите по всему городу (без area).` };
      refs = r.refs;
    }
    const place = area?.trim() ? `${m.cityById[city].name}, ${area}` : m.cityById[city].name;
    const target = new Set(store.expand(refs));
    const all = store.listContractors({ onlyPublished: true }).map((c) => ({ ...c, cover: new Set(store.expand(c.areas)) }));
    const matches = (c) => services.filter((k) => c.prices[k]).length;
    const view = (c, note) => ({
      id: c.id, name: c.name, experience_years: c.experience,
      prices: Object.fromEntries(services.filter((k) => c.prices[k]).map((k) => [m.serviceByKey[k].name, `от ${rub(c.prices[k])} / ${m.serviceByKey[k].unit}`])),
      missing_services: services.filter((k) => !c.prices[k]).map((k) => m.serviceByKey[k].name),
      other_services: Object.keys(c.prices).filter((k) => !services.includes(k)).map((k) => m.serviceByKey[k]?.name).filter(Boolean),
      areas: c.areas.filter((r) => store.expand([r]).some((x) => m.areaById[x]?.city === city)).map((r) => store.refLabel(r)).join(", "),
      about: c.about.length > 400 ? c.about.slice(0, 400) + "…" : c.about,
      ...(note && { note }),
    });
    const rank = (a, b) => matches(b) - matches(a) || b.experience - a.experience;

    const here = all.filter((c) => matches(c) && [...target].some((x) => c.cover.has(x))).sort(rank);
    if (here.length) return { place, found: here.length, contractors: here.slice(0, 8).map((c) => view(c)) };
    if (refs[0] === city) return { place, found: 0, message: `В городе ${m.cityById[city].name} подходящих мастеров в каталоге пока нет.`, contractors: [] };

    // Никого в самом районе — сначала тот же округ (Москва), потом весь город
    const groupsOfTarget = new Set([...target].map((x) => m.areaById[x]?.group).filter(Boolean));
    const sameGroup = new Set([...groupsOfTarget].flatMap((g) => m.groupAreas[g]));
    const cityAll = new Set(m.cityAreas[city]);
    const near = (set) => all.filter((c) => matches(c) && [...set].some((x) => c.cover.has(x))).sort(rank);
    const byGroup = sameGroup.size ? near(sameGroup) : [];
    const nearby = byGroup.length ? byGroup : near(cityAll);
    return {
      place, found: 0,
      message: nearby.length
        ? `В самом районе подходящих мастеров нет. Вот мастера из ${byGroup.length ? "соседних районов того же округа" : "других районов города"}.`
        : `В городе ${m.cityById[city].name} подходящих мастеров в каталоге пока нет.`,
      contractors: nearby.slice(0, 5).map((c) => view(c, "работает в другом районе")),
    };
  }

  /** Карточки для клиента (то, что увидит в чате) */
  cards(picks, services) {
    const m = this.store.siteMeta(this.siteId);
    const out = [];
    for (const p of picks) {
      const c = this.store.getContractor(p.id);
      if (!c || !c.published) continue;
      out.push({
        id: c.id, name: c.name, url: `/m/${c.slug}/`, experience: c.experience, why: p.why,
        photo: c.photo ? (/^https?:/.test(c.photo) ? c.photo : "/photos/" + c.photo) : "",
        prices: services.filter((k) => c.prices[k]).map((k) => ({ name: m.serviceByKey[k].name, price: c.prices[k], unit: m.serviceByKey[k].unit })),
      });
    }
    return out;
  }

  runTool(chat, call, emit) {
    let input;
    try { input = JSON.parse(call.function.arguments || "{}"); }
    catch { return { error: "Аргументы — некорректный JSON. Повторите вызов с правильным JSON." }; }
    const name = call.function.name;
    if (name === "search_contractors") {
      const err = validateSearch(input, this.serviceKeys);
      if (err) return { error: err };
      emit({ type: "status", text: "Ищу мастеров…" });
      return this.search(input);
    }
    if (name === "show_recommendations") {
      const err = validateShow(input, this.serviceKeys);
      if (err) return { error: err };
      const cards = this.cards(input.picks, input.brief.services);
      if (!cards.length) return { error: "Ни один из указанных id не найден среди опубликованных мастеров. Используйте id из результатов search_contractors." };
      this.store.setChatBrief(chat.id, input.brief, input.picks.filter((p) => cards.some((c) => c.id === p.id)));
      emit({ type: "recs", cards });
      return { ok: true, shown: cards.map((c) => c.name), note: "Карточки показаны клиенту, заявка сохранена." };
    }
    return { error: `Неизвестный инструмент ${name}` };
  }

  /**
   * Один ход клиента: сохранить его сообщение, вызвать модель (с инструментами — сколько нужно раундов),
   * всё сохранить. emit(event) получает: {type:"text", text} — кусок ответа, {type:"status", text},
   * {type:"recs", cards}, {type:"break"} — начало нового абзаца после инструмента.
   */
  async turn(chat, userText, emit) {
    const { store } = this;
    store.addChatMessage(chat.id, { role: "user", content: userText }, { userTurn: true });

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const page = chat.context ? `\n\n# Откуда пришёл клиент\nКлиент пишет со страницы сайта: ${chat.context}. Учитывай тему страницы (не переспрашивай то, что из неё ясно), но не пересказывай её — переходи к задаче клиента. Если указан город, выбранный на сайте, считай его городом клиента и не спрашивай заново (но если клиент называет другой — верь клиенту).` : "";
      const messages = [{ role: "system", content: this.system + page }, ...forApi(store.chatMessages(chat.id))];
      const { message, finish, usage } = await chatCompletion({ messages, tools: this.tools }, (t) => emit({ type: "text", text: t }));
      if (usage) store.addChatUsage(chat.id, {
        input: usage.prompt_tokens ?? 0,
        output: usage.completion_tokens ?? 0,
        cacheRead: usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0,
      });

      if (finish === "content_filter") {
        emit({ type: "text", text: "\n\nИзвините, с этим я помочь не могу. Давайте вернёмся к вашему ремонту — что нужно сделать?" });
        return; // такой ответ в историю не пишем
      }
      // Оборванный вызов инструмента не выполняем и не сохраняем
      if (finish === "length" && message.tool_calls) throw new LlmError(-1, "Ответ модели оборвался на вызове инструмента (max_tokens)");
      if (finish === "insufficient_system_resource") throw new LlmError(503, "DeepSeek перегружен");

      store.addChatMessage(chat.id, message);
      if (!message.tool_calls) return;

      for (const call of message.tool_calls) {
        let r;
        try { r = this.runTool(chat, call, emit); }
        catch (e) { console.error("Ошибка инструмента", call.function.name, e); r = { error: "Внутренняя ошибка при поиске" }; }
        store.addChatMessage(chat.id, { role: "tool", tool_call_id: call.id, content: JSON.stringify(r) });
      }
      emit({ type: "break" });
    }
    emit({ type: "text", text: "Не получилось закончить подбор. Попробуйте описать задачу чуть подробнее." });
  }
}

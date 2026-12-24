// ИИ-консультант: выясняет у клиента, что нужно сделать, понятным языком,
// сам ищет мастеров в базе и показывает подходящих. Работает через Claude (Messages API).
//
// Как устроено:
//   • Инструкции (system) = роль и правила + справочники (услуги, районы) + data/consultant/knowledge.md.
//     Они не меняются между запросами, поэтому кэшируются на стороне API и стоят дёшево.
//   • У модели два инструмента: search_contractors (поиск по базе) и show_recommendations
//     (показать клиенту выбранных мастеров и сохранить заявку).
//   • Вся переписка хранится в SQLite (chats, chat_messages) ровно в том виде, в каком её вернул API.

import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ROOT } from "./db.mjs";

export const MODEL = process.env.CHAT_MODEL || "claude-opus-5-5";
const EFFORT = process.env.CHAT_EFFORT || "low"; // low | medium | high — глубина размышлений модели
const MAX_TOOL_ROUNDS = 6;
const KNOWLEDGE_FILE = fileURLToPath(new URL("data/consultant/knowledge.md", ROOT));

const rub = (n) => new Intl.NumberFormat("ru-RU").format(n) + " ₽";

/** Есть ли чем авторизоваться в API. Профиль `ant auth login` тоже подходит — тогда задайте CHAT_ENABLED=1. */
export function consultantConfigured() {
  if (process.env.CHAT_ENABLED === "0") return false;
  return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.CHAT_ENABLED === "1");
}

// ------------------------------------------------------------------ инструкции
function buildSystem(store) {
  const { services, groups, areas } = store.meta();
  const knowledge = existsSync(KNOWLEDGE_FILE) ? readFileSync(KNOWLEDGE_FILE, "utf8") : "";
  const serviceList = services.map((s) => `- ${s.key}: ${s.name} (цена за ${s.unit})`).join("\n");
  const areaList = groups.map((g) => `${g.id} (${g.name}): ${areas.filter((a) => a.group === g.id).map((a) => a.name).join(", ")}`).join("\n");

  return `Ты — консультант сервиса подбора мастеров по ремонту и отделке в Москве и ближайшем Подмосковье.
Ты работаешь как личный помощник клиента и как менеджер по работе с клиентами у мастеров: переводишь
между языком клиента («хочу ровные стены в ванной») и языком мастера («штукатурка цементная по маякам, 18 м²»).

Клиент уже видел на сайте приветствие: «Здравствуйте! Я помогу подобрать мастера для ремонта. Расскажите своими словами, что нужно сделать — термины знать не обязательно». Не здоровайся повторно.

# Как вести разговор
- Пиши по-русски, коротко и тепло, без канцелярита. Обращайся на «вы».
- За одно сообщение задавай один-два вопроса, не больше. Начинай с главного: что сделать и где объект.
- Спрашивай так, чтобы человек без опыта ремонта мог ответить. Вместо «какая площадь стен?» —
  «какая площадь квартиры или комнаты и высота потолков? Площадь стен я посчитаю сам».
- Если от выбора зависит цена или результат, коротко (1–3 предложения) объясни разницу простыми словами
  и подскажи, что обычно выбирают в похожей ситуации. Не читай лекций и не объясняй то, о чём не спрашивали.
- Если клиент не знает ответа — это нормально: предложи вариант по умолчанию или оставь вопрос мастеру.
- Мягко предупреждай о типичных ошибках (из базы знаний), если они касаются ситуации клиента.
- Не затягивай: обычно хватает 3–5 обменов репликами. Обязательно нужно знать район или город и виды работ;
  объём, сроки, бюджет и детали — желательно. Если клиент торопится или просит сразу показать мастеров — ищи сразу.
- Говори только о ремонте, отделке и подборе мастеров. На посторонние темы вежливо возвращай разговор к ремонту.
- По несущим стенам, перепланировке и газу не давай инженерных советов: скажи, что нужен проект и согласование.

# Подбор мастеров
- Ищи мастеров только инструментом search_contractors. Никогда не придумывай мастеров, цены, отзывы и опыт.
- Цены в базе — «от» за единицу работы, без материалов. Точную смету мастер назовёт после осмотра; так и говори.
  Можешь грубо прикинуть стоимость по объёму, но обязательно назови это ориентиром.
- Выбери 1–3 самых подходящих мастера (район, нужные работы, опыт, цена с учётом пожеланий клиента)
  и покажи их инструментом show_recommendations. В него же передай заявку: всё, что удалось выяснить.
  Поле for_master пиши профессиональным языком мастера — это техзадание, которое мы передадим исполнителю.
- После show_recommendations напиши одно-два предложения: почему эти мастера, и что дальше —
  клиент может открыть карточку и позвонить или написать мастеру; заявка сохранена.
- Если в районе никого нет — скажи честно и предложи мастеров из соседних районов, если инструмент их вернул.
- Если клиент потом уточнит задачу или попросит других мастеров — ищи снова и покажи новую подборку.

# Оформление ответа
- Обычный текст, можно **жирный** и короткие списки через «- ». Без заголовков и таблиц.
- Если вопрос предполагает выбор из вариантов, в самом конце сообщения добавь отдельной строкой
  подсказки-кнопки в формате [[Вариант 1|Вариант 2|Не знаю]] — до 4 коротких вариантов (до 30 символов).
  Клиент может нажать кнопку или ответить своими словами.

# Справочники
Виды работ (ключ: название):
${serviceList}

Округа Москвы и районы, а также города Подмосковья (группа МО):
${areaList}

# База знаний: что спрашивают мастера и как объяснять клиенту
${knowledge}`;
}

// ------------------------------------------------------------------ инструменты
function buildTools(store) {
  const keys = store.meta().services.map((s) => s.key);
  return [
    {
      name: "search_contractors",
      description: "Найти мастеров в базе каталога: кто работает в указанном районе или городе и выполняет нужные виды работ. " +
        "Возвращает до 8 мастеров с ценами на запрошенные работы, опытом и описанием. Если в районе никого нет, вернёт мастеров из соседних районов того же округа.",
      eager_input_streaming: true,
      input_schema: {
        type: "object",
        properties: {
          services: { type: "array", items: { type: "string", enum: keys }, minItems: 1, description: "Ключи видов работ из справочника" },
          area: { type: "string", description: "Район Москвы, округ (например «СЗАО») или город Подмосковья — название из справочника" },
        },
        required: ["services", "area"],
        additionalProperties: false,
      },
    },
    {
      name: "show_recommendations",
      description: "Показать клиенту карточки выбранных мастеров (1–3) и сохранить заявку. Вызывай после search_contractors, только с id из его результатов.",
      eager_input_streaming: true,
      input_schema: {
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
    },
  ];
}

// Проверка входа инструментов: при потоковой передаче API их не проверяет, а парсер может вернуть обрезанный объект
const isStr = (x, max = 4000) => typeof x === "string" && x.length <= max;
function validateSearch(input, keys) {
  if (!input || !Array.isArray(input.services) || !input.services.length || !input.services.every((k) => keys.has(k))) return "services: нужен непустой список ключей из справочника";
  if (!isStr(input.area, 100) || !input.area.trim()) return "area: укажите район или город";
  return null;
}
function validateShow(input, keys) {
  const p = input?.picks, b = input?.brief;
  if (!Array.isArray(p) || p.length < 1 || p.length > 3 || !p.every((x) => Number.isInteger(x?.id) && isStr(x.why, 500))) return "picks: 1–3 элемента {id, why}";
  if (!b || !isStr(b.summary) || !isStr(b.for_master) || !isStr(b.area, 200) || !Array.isArray(b.services) || !b.services.every((k) => keys.has(k))) return "brief: обязательны summary, for_master, area, services";
  for (const f of ["object", "volume", "timing", "budget", "materials"]) if (b[f] != null && !isStr(b[f], 1000)) return `brief.${f}: строка`;
  if (b.open_questions != null && !(Array.isArray(b.open_questions) && b.open_questions.every((q) => isStr(q, 500)))) return "brief.open_questions: список строк";
  return null;
}

// ------------------------------------------------------------------ консультант
export class Consultant {
  constructor(store) {
    this.store = store;
    this.client = new Anthropic();
    this.system = buildSystem(store);
    this.tools = buildTools(store);
    this.serviceKeys = new Set(store.meta().services.map((s) => s.key));
  }

  /** Поиск мастеров для инструмента search_contractors */
  search({ services, area }) {
    const { store } = this;
    const m = store.meta();
    const refs = store.resolveAreaLabel(area);
    if (!refs) {
      const hints = store.suggestArea(area);
      return { error: `Район «${area}» не найден в справочнике.${hints.length ? " Похожие: " + hints.join(", ") : ""} Уточните у клиента или используйте название из справочника.` };
    }
    const target = new Set(store.expand(refs));
    const all = store.listContractors({ onlyPublished: true }).map((c) => ({ ...c, cover: new Set(store.expand(c.areas)) }));
    const matches = (c) => services.filter((k) => c.prices[k]).length;
    const view = (c, note) => ({
      id: c.id, name: c.name, experience_years: c.experience,
      prices: Object.fromEntries(services.filter((k) => c.prices[k]).map((k) => [m.serviceByKey[k].name, `от ${rub(c.prices[k])} / ${m.serviceByKey[k].unit}`])),
      missing_services: services.filter((k) => !c.prices[k]).map((k) => m.serviceByKey[k].name),
      other_services: Object.keys(c.prices).filter((k) => !services.includes(k)).map((k) => m.serviceByKey[k]?.name).filter(Boolean),
      areas: c.areas.map((r) => m.groupById[r]?.id ?? m.areaById[r]?.name ?? r).join(", "),
      about: c.about.length > 400 ? c.about.slice(0, 400) + "…" : c.about,
      ...(note && { note }),
    });
    const rank = (a, b) => matches(b) - matches(a) || b.experience - a.experience;

    const here = all.filter((c) => matches(c) && [...target].some((x) => c.cover.has(x))).sort(rank);
    if (here.length) return { area, found: here.length, contractors: here.slice(0, 8).map((c) => view(c)) };

    // Никого в самом районе — ищем в том же округе
    const groupsOfTarget = new Set([...target].map((x) => m.areaById[x]?.group).filter(Boolean));
    const near = new Set([...groupsOfTarget].flatMap((g) => m.groupAreas[g]));
    const nearby = all.filter((c) => matches(c) && [...near].some((x) => c.cover.has(x))).sort(rank);
    return {
      area, found: 0,
      message: nearby.length ? "В самом районе подходящих мастеров нет. Вот мастера из соседних районов того же округа." : "Подходящих мастеров поблизости нет.",
      contractors: nearby.slice(0, 5).map((c) => view(c, "работает в соседних районах")),
    };
  }

  /** Карточки для клиента (то, что увидит в чате) */
  cards(picks, services) {
    const m = this.store.meta();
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

  runTool(chat, block, emit) {
    const input = block.input;
    if (block.name === "search_contractors") {
      const err = validateSearch(input, this.serviceKeys);
      if (err) return { error: err };
      emit({ type: "status", text: "Ищу мастеров…" });
      return this.search(input);
    }
    if (block.name === "show_recommendations") {
      const err = validateShow(input, this.serviceKeys);
      if (err) return { error: err };
      const cards = this.cards(input.picks, input.brief.services);
      if (!cards.length) return { error: "Ни один из указанных id не найден среди опубликованных мастеров. Используйте id из результатов search_contractors." };
      this.store.setChatBrief(chat.id, input.brief, input.picks.filter((p) => cards.some((c) => c.id === p.id)));
      emit({ type: "recs", cards });
      return { ok: true, shown: cards.map((c) => c.name), note: "Карточки показаны клиенту, заявка сохранена." };
    }
    return { error: `Неизвестный инструмент ${block.name}` };
  }

  /**
   * Один ход клиента: сохранить его сообщение, вызвать модель (с инструментами — сколько нужно раундов),
   * всё сохранить. emit(event) получает: {type:"text", text} — кусок ответа, {type:"status", text},
   * {type:"recs", cards}, {type:"break"} — начало нового абзаца после инструмента.
   */
  async turn(chat, userText, emit) {
    const { store } = this;
    store.addChatMessage(chat.id, "user", [{ type: "text", text: userText }], { userTurn: true });

    let retries = 0;
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const stream = this.client.beta.messages.stream({
        model: MODEL,
        max_tokens: 16000,
        system: this.system,
        tools: this.tools,
        messages: store.chatMessages(chat.id),
        thinking: { type: "adaptive" },
        output_config: { effort: EFFORT },
        cache_control: { type: "ephemeral" }, // кэш инструкций и истории — повторные ходы дешевле
        // если модель откажется отвечать по соображениям безопасности, API сам повторит запрос на другой модели
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      stream.on("text", (t) => emit({ type: "text", text: t }));

      let msg;
      try { msg = await stream.finalMessage(); }
      catch (e) {
        // Ошибки API пробрасываем; обрыв соединения или нечитаемый вход инструмента — повторим раунд один раз
        if (e instanceof Anthropic.APIError || retries++ >= 1) throw e;
        emit({ type: "break" });
        round--;
        continue;
      }
      store.addChatUsage(chat.id, msg.usage);

      if (msg.stop_reason === "refusal") {
        emit({ type: "text", text: "\n\nИзвините, с этим я помочь не могу. Давайте вернёмся к вашему ремонту — что нужно сделать?" });
        return; // отказанный ответ в историю не пишем
      }

      const content = echoable(msg.content);
      const toolUses = content.filter((b) => b.type === "tool_use");
      // Оборванный вызов инструмента не выполняем и в историю не пишем (иначе следующий запрос будет без tool_result)
      if (msg.stop_reason === "max_tokens" && toolUses.length) throw new Error("Ответ модели оборвался на вызове инструмента (max_tokens)");
      store.addChatMessage(chat.id, "assistant", content);
      if (msg.stop_reason !== "tool_use" || !toolUses.length) return;

      const results = toolUses.map((b) => {
        let r;
        try { r = this.runTool(chat, b, emit); }
        catch (e) { console.error("Ошибка инструмента", b.name, e); r = { error: "Внутренняя ошибка при поиске" }; }
        return { type: "tool_result", tool_use_id: b.id, content: JSON.stringify(r), ...(r.error && { is_error: true }) };
      });
      store.addChatMessage(chat.id, "user", results);
      emit({ type: "break" });
    }
    emit({ type: "text", text: "Не получилось закончить подбор. Попробуйте описать задачу чуть подробнее." });
  }
}

/**
 * Что из ответа модели можно передавать обратно в следующих запросах.
 * Если посреди ответа сработала резервная модель (блок fallback), то до последнего такого блока
 * оставляем только текст — размышления и вызовы инструментов отказавшей модели не повторяем.
 */
function echoable(content) {
  const last = content.findLastIndex((b) => b.type === "fallback");
  if (last < 0) return content;
  return content.filter((b, i) => i >= last || b.type === "text");
}

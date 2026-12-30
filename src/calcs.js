// Калькуляторы. Один модуль на сборку (рисует форму в HTML) и браузер (считает).
// Нормы расхода — типовые значения из техлистов производителей; на странице их можно поправить.

const ceil = Math.ceil;
const r1 = (x) => Math.round(x * 10) / 10;
const fmt = (x, d = 1) => Number(x).toLocaleString("ru-RU", { maximumFractionDigits: d });

/** Площадь стен комнаты минус проёмы */
function wallArea(v) {
  const perimeter = 2 * (v.length + v.width);
  return Math.max(0, perimeter * v.height - v.doors * 0.8 * 2.0 - v.windows * 1.2 * 1.4);
}
const roomFields = [
  { id: "length", label: "Длина комнаты", unit: "м", value: 4, step: 0.1, min: 0.5 },
  { id: "width", label: "Ширина комнаты", unit: "м", value: 3, step: 0.1, min: 0.5 },
  { id: "height", label: "Высота потолка", unit: "м", value: 2.7, step: 0.05, min: 2 },
  { id: "doors", label: "Дверей", unit: "шт", value: 1, step: 1, min: 0 },
  { id: "windows", label: "Окон", unit: "шт", value: 1, step: 1, min: 0 },
];
const areaField = { id: "area", label: "Или площадь стен сразу", unit: "м²", value: "", step: 0.5, min: 0, optional: true, hint: "Если знаете площадь — комнату можно не заполнять" };
const areaOf = (v) => (v.area > 0 ? v.area : wallArea(v));

export const CALCS = {
  oboi: {
    title: "Калькулятор обоев",
    service: "wallpaper",
    fields: [
      ...roomFields,
      { id: "rollWidth", label: "Ширина рулона", unit: "м", value: 1.06, options: [[0.53, "0,53 м"], [0.7, "0,70 м"], [1.06, "1,06 м"]] },
      { id: "rollLength", label: "Длина рулона", unit: "м", value: 10.05, options: [[10.05, "10,05 м"], [15, "15 м"], [25, "25 м"]] },
      { id: "rapport", label: "Раппорт (шаг рисунка)", unit: "см", value: 0, step: 1, min: 0, hint: "0 — без подгонки рисунка. Указан на этикетке" },
    ],
    compute(v) {
      const perimeter = 2 * (v.length + v.width);
      const stripLen = v.height + 0.1 + v.rapport / 100; // 10 см на подрезку
      const stripsPerRoll = Math.floor(v.rollLength / stripLen);
      // проёмы: дверь ~0,8 м, окно ~1,2 м ширины — над и под ними клеят обрезки, поэтому вычитаем половину
      const width = Math.max(0, perimeter - (v.doors * 0.8 + v.windows * 1.2) * 0.5);
      const strips = ceil(width / v.rollWidth);
      if (stripsPerRoll < 1) return { error: "Рулон короче высоты стены — проверьте размеры" };
      const rolls = ceil(strips / stripsPerRoll);
      return {
        main: `${rolls} ${plural(rolls, "рулон", "рулона", "рулонов")}`,
        rows: [["Периметр комнаты", `${fmt(perimeter)} м`], ["Полос нужно", strips], ["Полос из одного рулона", stripsPerRoll], ["Площадь стен (без проёмов)", `${fmt(wallArea(v))} м²`]],
        note: "Купите 1 рулон про запас из одной партии — оттенок разных партий отличается.",
        summary: `Посчитал обои: комната ${fmt(v.length)}×${fmt(v.width)} м, высота ${fmt(v.height)} м, стены ≈${fmt(wallArea(v), 0)} м², рулоны ${fmt(v.rollWidth, 2)}×${fmt(v.rollLength, 2)} м — нужно ${rolls} рулонов.`,
        area: wallArea(v),
      };
    },
  },

  kraska: {
    title: "Калькулятор краски",
    service: "painting_walls",
    fields: [
      ...roomFields, areaField,
      { id: "ceiling", label: "Красить потолок тоже", value: 0, options: [[0, "Нет, только стены"], [1, "Да, и потолок"]] },
      { id: "layers", label: "Слоёв", unit: "", value: 2, options: [[1, "1"], [2, "2 — обычно"], [3, "3 — тёмный цвет на светлом"]] },
      { id: "rate", label: "Расход на 1 слой", unit: "л/м²", value: 0.12, step: 0.01, min: 0.05, hint: "Смотрите на банке. Водоэмульсионная по шпаклёвке — 0,1–0,15" },
      { id: "can", label: "Объём банки", unit: "л", value: 9, options: [[0.9, "0,9 л"], [2.7, "2,7 л"], [4.5, "4,5 л"], [9, "9 л"], [10, "10 л"]] },
    ],
    compute(v) {
      const walls = areaOf(v);
      const ceilingArea = v.ceiling ? v.length * v.width : 0;
      const total = walls + ceilingArea;
      const litres = total * v.rate * v.layers * 1.1; // 10% на впитывание и потери
      const cans = ceil(litres / v.can);
      return {
        main: `${fmt(litres)} л`,
        rows: [["Площадь покраски", `${fmt(total)} м²`], ["Банок по " + fmt(v.can, 1) + " л", cans], ["Слоёв", v.layers]],
        note: "Учтён запас 10%. По свежей шпаклёвке без грунта краска уходит в 1,5 раза быстрее — грунтуйте.",
        summary: `Посчитал краску: ${fmt(total, 0)} м²${ceilingArea ? " (стены и потолок)" : " стен"}, ${v.layers} слоя — около ${fmt(litres)} л.`,
        area: total, services: v.ceiling ? ["painting_walls", "painting_ceiling"] : ["painting_walls"],
      };
    },
  },

  shtukaturka: {
    title: "Калькулятор штукатурки",
    service: "plaster_beacons",
    fields: [
      { ...areaField, label: "Площадь стен", value: 40, optional: false, hint: "" },
      { id: "thickness", label: "Средняя толщина слоя", unit: "мм", value: 15, step: 1, min: 5, hint: "По маякам обычно 10–20 мм; на кривых стенах больше" },
      { id: "type", label: "Смесь", value: 0, options: [[0, "Гипсовая (Ротбанд, Волма Слой и т. п.)"], [1, "Цементная (для ванной, балкона, фасада)"], [2, "Гипсовая машинного нанесения (МП 75 и т. п.)"]] },
      { id: "bag", label: "Мешок", unit: "кг", value: 30, options: [[25, "25 кг"], [30, "30 кг"]] },
    ],
    compute(v) {
      const rate = [0.9, 1.7, 0.95][v.type]; // кг на 1 м² при слое 1 мм
      const kg = v.area * v.thickness * rate * 1.05;
      const bags = ceil(kg / v.bag);
      const beacons = ceil(v.area / 1.5 / 3); // маяк 3 м каждые ~1,5 м ширины, высота ~3 м
      return {
        main: `${bags} ${plural(bags, "мешок", "мешка", "мешков")}`,
        rows: [["Смеси всего", `${fmt(kg, 0)} кг`], ["Расход", `${fmt(rate, 2)} кг/м² на 1 мм`], ["Маяков 3 м (примерно)", beacons]],
        note: "Средняя толщина — не максимальная: замерьте отклонения в нескольких точках. Запас 5% учтён.",
        summary: `Посчитал штукатурку: ${fmt(v.area, 0)} м² стен, слой ≈${v.thickness} мм, ${["гипсовая", "цементная", "гипсовая машинная"][v.type]} — около ${fmt(kg, 0)} кг.`,
        area: v.area, services: [["plaster_beacons", "plaster_cement", "plaster_machine"][v.type]],
      };
    },
  },

  shpaklevka: {
    title: "Калькулятор шпаклёвки",
    service: "putty_paint",
    fields: [
      { ...areaField, label: "Площадь стен", value: 40, optional: false, hint: "" },
      { id: "start", label: "Стартовый слой", unit: "мм", value: 2, step: 0.5, min: 0, hint: "0 — если стены уже оштукатурены ровно" },
      { id: "finish", label: "Финишный слой", unit: "мм", value: 1, step: 0.5, min: 0, hint: "Под обои — 1 слой, под покраску — 2 тонких" },
      { id: "startRate", label: "Расход стартовой", unit: "кг/м²·мм", value: 1.0, step: 0.05, min: 0.5 },
      { id: "finishRate", label: "Расход финишной", unit: "кг/м²·мм", value: 1.1, step: 0.05, min: 0.5, hint: "Готовые пасты в вёдрах — около 1,6–1,7" },
    ],
    compute(v) {
      const start = v.area * v.start * v.startRate * 1.1;
      const finish = v.area * v.finish * v.finishRate * 1.1;
      return {
        main: `${fmt(start + finish, 0)} кг`,
        rows: [["Стартовой", `${fmt(start, 0)} кг ≈ ${ceil(start / 25)} мешк. по 25 кг`], ["Финишной", `${fmt(finish, 0)} кг ≈ ${ceil(finish / 20)} мешк. по 20 кг`]],
        note: "Запас 10%. Под покраску нужна более ровная поверхность — обычно 2 финишных слоя и шлифовка.",
        summary: `Посчитал шпаклёвку: ${fmt(v.area, 0)} м², старт ${fmt(v.start)} мм + финиш ${fmt(v.finish)} мм — около ${fmt(start + finish, 0)} кг.`,
        area: v.area,
      };
    },
  },

  gruntovka: {
    title: "Калькулятор грунтовки",
    service: "putty_paint",
    fields: [
      { ...areaField, label: "Площадь", value: 40, optional: false, hint: "Стены и/или потолок" },
      { id: "kind", label: "Грунт", value: 0, options: [[0, "Глубокого проникновения — 0,1–0,2 л/м²"], [1, "Универсальный акриловый — 0,1 л/м²"], [2, "Бетоноконтакт — 0,3 кг/м²"]] },
      { id: "base", label: "Основание", value: 1, options: [[1, "Обычное (бетон, шпаклёвка)"], [1.5, "Сильно впитывающее (газобетон, старая штукатурка)"], [0.8, "Слабо впитывающее (ГКЛ, крашеное)"]] },
      { id: "layers", label: "Слоёв", value: 1, options: [[1, "1"], [2, "2"]] },
      { id: "can", label: "Тара", unit: "л", value: 10, options: [[5, "5 л"], [10, "10 л"], [20, "20 кг"]] },
    ],
    compute(v) {
      const rate = [0.15, 0.1, 0.3][v.kind];
      const q = v.area * rate * v.base * v.layers;
      const unit = v.kind === 2 ? "кг" : "л";
      return {
        main: `${fmt(q)} ${unit}`,
        rows: [["Расход", `${fmt(rate * v.base, 2)} ${unit}/м² на слой`], ["Тары", `${ceil(q / v.can)} × ${v.can} ${v.can === 20 ? "кг" : "л"}`]],
        note: "Перед следующим слоем или шпаклёвкой грунт должен высохнуть — обычно 1–4 часа, бетоноконтакт — до суток.",
        summary: `Посчитал грунтовку: ${fmt(v.area, 0)} м² — около ${fmt(q)} ${unit}.`,
        area: v.area,
      };
    },
  },

  // ---------- плитка (укладчики-плитки.рф) ----------
  plitka: {
    title: "Калькулятор плитки",
    service: "tile_floor",
    fields: [
      { id: "area", label: "Площадь облицовки", unit: "м²", value: 10, step: 0.1, min: 0.1, hint: "Пол — длина × ширина; стены — периметр × высота минус дверь" },
      { id: "tileL", label: "Длина плитки", unit: "см", value: 60, step: 0.5, min: 1 },
      { id: "tileW", label: "Ширина плитки", unit: "см", value: 30, step: 0.5, min: 1 },
      { id: "reserve", label: "Раскладка и запас", unit: "", value: 10, options: [[5, "Крупный формат прямо — 5%"], [10, "Прямо, вразбежку — 10%"], [15, "Диагональ, ёлочка — 15%"]] },
      { id: "perBox", label: "Плиток в коробке", unit: "шт", value: "", step: 1, min: 0, optional: true, hint: "Указано на коробке — посчитаем число коробок" },
    ],
    compute(v) {
      const tileArea = (v.tileL * v.tileW) / 10000;
      const net = v.area / tileArea;
      const pieces = ceil(net * (1 + v.reserve / 100));
      const boxes = v.perBox > 0 ? ceil(pieces / v.perBox) : 0;
      const m2 = (boxes ? boxes * v.perBox : pieces) * tileArea;
      return {
        main: `${pieces} ${plural(pieces, "плитка", "плитки", "плиток")}`,
        rows: [["Без запаса", `${ceil(net)} шт`], ["Запас на подрезку и бой", `${v.reserve}%`], ...(boxes ? [["Коробок", boxes]] : []), ["Купить, м²", `${fmt(m2, 2)} м²`]],
        note: "Берите плитку одной партии и одного калибра — оттенок и размер разных партий отличаются. Пару плиток оставьте на случай ремонта.",
        summary: `Посчитал плитку: ${fmt(v.area)} м², формат ${fmt(v.tileL)}×${fmt(v.tileW)} см, запас ${v.reserve}% — нужно ${pieces} шт (≈${fmt(m2, 1)} м²).`,
        area: v.area, services: [v.tileL >= 60 && v.tileW >= 60 || v.tileL >= 120 || v.tileW >= 120 ? "tile_large" : "tile_floor"],
      };
    },
  },

  "kley-dlya-plitki": {
    title: "Калькулятор плиточного клея",
    service: "tile_floor",
    fields: [
      { id: "area", label: "Площадь укладки", unit: "м²", value: 10, step: 0.1, min: 0.1 },
      { id: "comb", label: "Зуб гребёнки", unit: "мм", value: 8, options: [[4, "4 мм — мозаика"], [6, "6 мм — до 30 см"], [8, "8 мм — 30–40 см"], [10, "10 мм — 40–60 см"], [12, "12 мм — от 60 см"]] },
      { id: "both", label: "Клей и на плитку", value: 0, options: [[0, "Только на основание"], [1, "И на плитку тоже"]], hint: "Двойное нанесение — крупный формат, пол, улица" },
      { id: "bag", label: "Мешок", unit: "кг", value: 25, options: [[5, "5 кг"], [25, "25 кг"]] },
    ],
    compute(v) {
      // типичный расход цементного клея по гребёнке (техлисты: 6 мм ≈ 2,7, 8 мм ≈ 3,5, 10 мм ≈ 4,2 кг/м²)
      const rate = { 4: 1.8, 6: 2.7, 8: 3.5, 10: 4.2, 12: 5.2 }[v.comb] + (v.both ? 1 : 0);
      const kg = v.area * rate * 1.1;
      const bags = ceil(kg / v.bag);
      return {
        main: `${fmt(kg, 0)} кг`,
        rows: [["Расход", `≈${fmt(rate)} кг/м²`], [`Мешков по ${v.bag} кг`, bags], ["Запас", "10%"]],
        note: "Расход зависит от ровности основания: на кривой стене клея уходит заметно больше. Точная норма — в техлисте вашего клея.",
        summary: `Посчитал плиточный клей: ${fmt(v.area)} м², гребёнка ${v.comb} мм${v.both ? ", двойное нанесение" : ""} — около ${fmt(kg, 0)} кг (${bags} меш.).`,
        area: v.area,
      };
    },
  },

  zatirka: {
    title: "Калькулятор затирки",
    service: "tile_grout",
    fields: [
      { id: "area", label: "Площадь облицовки", unit: "м²", value: 10, step: 0.1, min: 0.1 },
      { id: "tileL", label: "Длина плитки", unit: "см", value: 30, step: 0.5, min: 1 },
      { id: "tileW", label: "Ширина плитки", unit: "см", value: 30, step: 0.5, min: 1 },
      { id: "thick", label: "Толщина плитки", unit: "мм", value: 8, step: 0.5, min: 2 },
      { id: "joint", label: "Ширина шва", unit: "мм", value: 2, step: 0.5, min: 0.5 },
      { id: "density", label: "Затирка", unit: "", value: 1.6, options: [[1.6, "Цементная"], [1.55, "Эпоксидная"]] },
      { id: "pack", label: "Упаковка", unit: "кг", value: 2, options: [[1, "1 кг"], [2, "2 кг"], [2.5, "2,5 кг"], [5, "5 кг"]] },
    ],
    compute(v) {
      const A = v.tileL * 10, B = v.tileW * 10; // мм
      const rate = ((A + B) / (A * B)) * v.thick * v.joint * v.density; // кг/м²
      const kg = v.area * rate * 1.1;
      const packs = ceil(kg / v.pack);
      return {
        main: `${fmt(kg, 1)} кг`,
        rows: [["Расход", `${fmt(rate, 2)} кг/м²`], [`Упаковок по ${fmt(v.pack)} кг`, packs], ["Запас", "10%"]],
        note: "Формула производителей: (A+B)/(A×B) × толщина × шов × плотность. Мелкая плитка и широкий шов резко увеличивают расход.",
        summary: `Посчитал затирку: ${fmt(v.area)} м², плитка ${fmt(v.tileL)}×${fmt(v.tileW)} см, шов ${fmt(v.joint)} мм — около ${fmt(kg, 1)} кг.`,
        area: v.area,
      };
    },
  },

  gidroizolyaciya: {
    title: "Калькулятор гидроизоляции ванной",
    service: "tile_waterproofing",
    fields: [
      { id: "length", label: "Длина санузла", unit: "м", value: 2.2, step: 0.05, min: 0.5 },
      { id: "width", label: "Ширина санузла", unit: "м", value: 1.7, step: 0.05, min: 0.5 },
      { id: "up", label: "Заход на стены по периметру", unit: "см", value: 20, step: 5, min: 10 },
      { id: "wet", label: "Стены мокрой зоны", unit: "м²", value: 3, step: 0.5, min: 0, hint: "Над ванной или в душевой — до 1,8–2 м в высоту" },
      { id: "rate", label: "Расход на 1 слой", unit: "кг/м²", value: 0.6, step: 0.05, min: 0.1, hint: "Смотрите техлист: обмазочная — обычно 0,4–1 кг/м² на слой" },
      { id: "layers", label: "Слоёв", unit: "", value: 2, options: [[2, "2 — стандарт"], [3, "3"]] },
    ],
    compute(v) {
      const floor = v.length * v.width;
      const perimeter = 2 * (v.length + v.width);
      const area = floor + perimeter * v.up / 100 + v.wet;
      const kg = area * v.rate * v.layers * 1.1;
      const tape = perimeter + 4 * v.up / 100 + (v.wet > 0 ? 2 * 1.8 : 0);
      return {
        main: `${fmt(kg, 1)} кг`,
        rows: [["Площадь гидроизоляции", `${fmt(area, 1)} м²`], ["Пол", `${fmt(floor, 1)} м²`], ["Лента в углы и примыкания", `≈${fmt(ceil(tape))} м`], ["Слоёв", v.layers]],
        note: "Сначала лента в углы, на стыки пола со стенами и манжеты на трубы, потом мастика слоями крест-накрест. Плитку — после полного высыхания по техлисту.",
        summary: `Посчитал гидроизоляцию: санузел ${fmt(v.length)}×${fmt(v.width)} м, площадь ≈${fmt(area, 1)} м², ${v.layers} слоя — около ${fmt(kg, 1)} кг мастики.`,
        area, services: ["tile_waterproofing", "tile_bathroom"],
      };
    },
  },
};

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
}

// ---------- HTML формы (сборка) ----------
const escH = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export function calcHtml(id) {
  const c = CALCS[id];
  if (!c) throw new Error(`Нет калькулятора ${id}`);
  const fields = c.fields.filter(Boolean).map((f) => {
    const control = f.options
      ? `<select name="${f.id}">${f.options.map(([v, t]) => `<option value="${v}"${v === f.value ? " selected" : ""}>${escH(t)}</option>`).join("")}</select>`
      : `<input type="number" name="${f.id}" value="${f.value}" step="${f.step ?? "any"}" min="${f.min ?? 0}" inputmode="decimal"${f.optional ? ' placeholder="—"' : ""}>`;
    return `<label class="calc-field"><span>${escH(f.label)}${f.unit ? ` <small>${escH(f.unit)}</small>` : ""}</span>${control}${f.hint ? `<small class="muted">${escH(f.hint)}</small>` : ""}</label>`;
  }).join("");
  return `<form class="calc" data-calc="${id}" data-service="${c.service}" onsubmit="return false">
  <div class="calc-fields">${fields}</div>
  <div class="calc-result" aria-live="polite"><noscript>Для расчёта включите JavaScript.</noscript></div>
</form>`;
}

// ---------- браузер ----------
if (typeof document !== "undefined") {
  for (const form of document.querySelectorAll("form.calc")) {
    const c = CALCS[form.dataset.calc];
    const out = form.querySelector(".calc-result");
    const run = () => {
      const v = {};
      for (const f of c.fields.filter(Boolean)) {
        const raw = form.querySelector(`[name="${f.id}"]`).value.replace(",", ".");
        v[f.id] = raw === "" ? (f.optional ? 0 : Number(f.value)) : Number(raw);
      }
      const r = c.compute(v);
      if (r.error) { out.innerHTML = `<p class="calc-error">${escH(r.error)}</p>`; return; }
      out.innerHTML = `<div class="calc-main">${escH(r.main)}</div>
        <table>${r.rows.map(([a, b]) => `<tr><td>${escH(a)}</td><td>${escH(b)}</td></tr>`).join("")}</table>
        <p class="muted small">${escH(r.note)}</p>
        <div class="calc-cta"><p><b>Не хотите делать сами?</b> Найдём мастера и узнаем точную цену работы.</p>
        <button type="button" class="btn" data-ask>Подобрать мастера под этот расчёт</button></div>`;
      out.querySelector("[data-ask]").onclick = () =>
        window.dispatchEvent(new CustomEvent("consult:ask", { detail: { text: r.summary + " Хочу найти мастера, который сделает работу. Сколько будет стоить?", services: r.services || [c.service] } }));
    };
    form.addEventListener("input", run);
    run();
  }
}

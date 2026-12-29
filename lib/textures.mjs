// Процедурные фактуры (SVG-фильтры): обложки страниц и образцы декоративных штукатурок.
// Без картинок — несколько килобайт на страницу, любой размер.

const uid = (s) => "t" + [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36);

/** Рельеф: шум → освещение (как свет вдоль стены) → тонировка */
function relief({ id, freq, oct = 3, seed = 1, surface = 2, light = "#fff", base, elev = 40, az = 225, type = "fractalNoise" }) {
  return `<filter id="${id}" x="-25%" y="-25%" width="150%" height="150%">
    <feTurbulence type="${type}" baseFrequency="${freq}" numOctaves="${oct}" seed="${seed}" result="n"/>
    <feDiffuseLighting in="n" lighting-color="${light}" surfaceScale="${surface}" result="l"><feDistantLight azimuth="${az}" elevation="${elev}"/></feDiffuseLighting>
    <feFlood flood-color="${base}" result="c"/>
    <feBlend in="l" in2="c" mode="multiply"/>
  </filter>`;
}

/**
 * Облака/мрамор: шум (с завихрением) → градиентная карта по цветам → мелкое зерно рельефом.
 * stops — цвета от тёмного к светлому; повторы цвета дают «прожилки».
 */
function cloud({ id, freq = "0.004", oct = 5, seed = 3, stops, warp = 0, grain = 0.6, grainFreq = "0.6" }) {
  const ch = (i) => stops.map((c) => hex(c)[i]).join(" ");
  return `<filter id="${id}" x="-25%" y="-25%" width="150%" height="150%" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency="${freq}" numOctaves="${oct}" seed="${seed}" result="n"/>
    ${warp ? `<feTurbulence type="fractalNoise" baseFrequency="0.008" numOctaves="2" seed="${seed + 5}" result="w"/>
    <feDisplacementMap in="n" in2="w" scale="${warp}" xChannelSelector="R" yChannelSelector="B" result="n2"/>` : ""}
    <feColorMatrix in="${warp ? "n2" : "n"}" type="matrix" values="1 0 0 0 0  1 0 0 0 0  1 0 0 0 0  0 0 0 0 1" result="g"/>
    <feComponentTransfer in="g" result="col"><feFuncR type="table" tableValues="${ch(0)}"/><feFuncG type="table" tableValues="${ch(1)}"/><feFuncB type="table" tableValues="${ch(2)}"/></feComponentTransfer>
    <feTurbulence type="fractalNoise" baseFrequency="${grainFreq}" numOctaves="2" seed="${seed}" result="gn"/>
    <feDiffuseLighting in="gn" lighting-color="#fff" surfaceScale="${grain}" result="gl"><feDistantLight azimuth="225" elevation="65"/></feDiffuseLighting>
    <feBlend in="col" in2="gl" mode="multiply"/>
  </filter>`;
}
const hex = (h) => [1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3));

/** Блеск шёлка: мягкие диагональные блики поверх рельефа */
const sheen = (id, c1, c2) => `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">
  <stop offset="0" stop-color="${c1}" stop-opacity="0"/><stop offset=".35" stop-color="${c2}" stop-opacity=".55"/>
  <stop offset=".5" stop-color="${c1}" stop-opacity="0"/><stop offset=".72" stop-color="${c2}" stop-opacity=".4"/><stop offset="1" stop-color="${c1}" stop-opacity="0"/></linearGradient>`;

/** Сетка поверх фактуры: швы плитки или линии чертежа */
const grid = (id, { size, stroke, width, opacity = 1, fine = 0, offset = false }) => `<pattern id="${id}" width="${offset ? size * 2 : size}" height="${size}" patternUnits="userSpaceOnUse">
  ${fine ? Array.from({ length: Math.round(size / fine) - 1 }, (_, i) => `<path d="M${(i + 1) * fine} 0V${size}M0 ${(i + 1) * fine}H${size}" stroke="${stroke}" stroke-width="${width / 3}" opacity="${opacity * 0.45}"/>`).join("") : ""}
  <path d="M0 0H${offset ? size * 2 : size}M0 0V${size}${offset ? `M${size} 0V${size}` : ""}" stroke="${stroke}" stroke-width="${width}" fill="none" opacity="${opacity}"/>
</pattern>`;

/** Описание фактур: id → функция(defsId) → {defs, overlay} */
export const KINDS = {
  plaster: (id) => ({ defs: relief({ id, freq: "0.035", oct: 4, surface: 1.2, base: "#efe6da" }) }),
  plasterDark: (id) => ({ defs: relief({ id, freq: "0.03", oct: 4, surface: 1.4, base: "#3a3632", light: "#cfc6bb" }) }),
  calc: (id) => ({ defs: relief({ id, freq: "0.04", oct: 3, surface: 1, base: "#e3ece6" }) }),
  venetian: (id) => ({ defs: cloud({ id, freq: "0.0035 0.006", seed: 4, warp: 140, grain: 0.3, stops: ["#cdb79c", "#efe5d6", "#e4d5c0", "#f6efe4", "#b89f80", "#efe6d8", "#f8f3ea"] }) + sheen(id + "s", "#fff", "#fff"), overlay: id + "s" }),
  marmorino: (id) => ({ defs: cloud({ id, freq: "0.005", seed: 11, warp: 90, grain: 1.1, grainFreq: "0.35", stops: ["#bdb6aa", "#e2ddd3", "#d3ccc0", "#ebe7df", "#c9c2b6", "#e6e1d8"] }) }),
  travertine: (id) => ({ defs: relief({ id, freq: "0.004 0.07", oct: 4, surface: 1.4, base: "#e6d6bd", elev: 60, seed: 5 }) }),
  microcement: (id) => ({ defs: cloud({ id, freq: "0.006", seed: 8, warp: 60, grain: 0.5, stops: ["#a19d96", "#bdb9b2", "#b0aca5", "#c8c4bd", "#aaa69f"] }) }),
  concrete: (id) => ({ defs: relief({ id, freq: "0.02", oct: 5, surface: 1.6, base: "#a9a7a2", elev: 50, seed: 2 }) }),
  silk: (id) => ({ defs: relief({ id, freq: "0.006 0.02", oct: 3, surface: 3, base: "#d9cbbb", elev: 35, seed: 9 }) + sheen(id + "s", "#fff", "#fffaf0"), overlay: id + "s" }),
  koroed: (id) => ({ defs: relief({ id, freq: "0.09 0.016", oct: 3, surface: 2.2, base: "#ece6db", elev: 40, seed: 6 }) }),
  relief: (id) => ({ defs: relief({ id, freq: "0.05", oct: 4, surface: 3.5, base: "#e8ddd0", elev: 30, seed: 12 }) }),
  tile: (id) => ({ defs: cloud({ id, freq: "0.003", seed: 21, warp: 40, grain: 0.15, stops: ["#dfe3e1", "#f1f3f2", "#e8ecea", "#f7f8f7", "#e2e6e4"] })
    + grid(id + "s", { size: 150, stroke: "#b9c0bc", width: 4 }), overlay: id + "s" }),
  blueprint: (id) => ({ defs: cloud({ id, freq: "0.004", seed: 31, warp: 30, grain: 0.2, stops: ["#1e4b8f", "#2a5ea8", "#245498", "#3166b0"] })
    + grid(id + "s", { size: 120, stroke: "#dbe7ff", width: 1.6, opacity: 0.55, fine: 24 }), overlay: id + "s" }),
  bath: (id) => ({ defs: cloud({ id, freq: "0.006", seed: 14, warp: 60, grain: 0.5, stops: ["#97a6a8", "#b6c3c4", "#a7b5b7", "#c3cfd0", "#a0afb1"] }) }),
};

/** SVG-фактура заданного вида. w/h — размер области (растягивается по контейнеру) */
export function textureSvg(kind, { w = 1200, h = 400, label = "" } = {}) {
  const make = KINDS[kind] || KINDS.plaster;
  const id = uid(kind + w + h);
  const { defs, overlay } = make(id);
  return `<svg class="texture" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${label || "Фактура"}" xmlns="http://www.w3.org/2000/svg">
  <defs>${defs}</defs>
  <rect x="-15%" y="-15%" width="130%" height="130%" filter="url(#${id})"/>${overlay ? `<rect width="100%" height="100%" fill="url(#${overlay})"/>` : ""}
</svg>`;
}

/** Какая фактура у страницы */
export const DECOR_TEXTURE = {
  "vidy-dekorativnoy-shtukaturki": "relief", "venecianskaya-shtukaturka": "venetian", mikrocement: "microcement",
  "dekorativnaya-shtukaturka-shelk": "silk", travertin: "travertine", koroed: "koroed", "fakturnaya-shtukaturka": "relief",
  "pod-beton": "concrete", marmorino: "marmorino", "dekorativnaya-shtukaturka-v-vannoy": "bath",
};
/** Фактура страницы: декор — по странице, остальное — по виду работ (services.texture), иначе штукатурка */
export const textureFor = (p, serviceByKey = {}) =>
  (p.section === "dekor" && DECOR_TEXTURE[p.slug]) || serviceByKey[p.service]?.texture || (p.section === "dekor" ? "relief" : "plaster");

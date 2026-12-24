// Общие мелкие функции для сборки, сервера и импорта.

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const rub = (n) => n.toLocaleString("ru-RU").replace(/ /g, " ") + " ₽";

export const norm = (s) => String(s).trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");

const TR = { а:"a",б:"b",в:"v",г:"g",д:"d",е:"e",ё:"e",ж:"zh",з:"z",и:"i",й:"y",к:"k",л:"l",м:"m",н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ф:"f",х:"h",ц:"ts",ч:"ch",ш:"sh",щ:"sch",ъ:"",ы:"y",ь:"",э:"e",ю:"yu",я:"ya" };
export const slugify = (s) => s.toLowerCase().split("").map((c) => TR[c] ?? c).join("").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "master";

export const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
export const years = (n) => `${n} ${plural(n, "год", "года", "лет")}`;

/** Телефон → только цифры в формате 7XXXXXXXXXX (для сравнения и ссылок). null, если не похоже на номер. */
export function phoneDigits(p) {
  let d = String(p ?? "").replace(/\D/g, "");
  if (d.length === 11 && d[0] === "8") d = "7" + d.slice(1);
  if (d.length === 10) d = "7" + d;
  return d.length >= 11 && d.length <= 15 ? d : null;
}

/** Красивый вид российского номера: +7 900 111-22-33 */
export function formatPhone(p) {
  const d = phoneDigits(p);
  if (!d) return String(p ?? "").trim();
  if (d.length === 11 && d[0] === "7") return `+7 ${d.slice(1, 4)} ${d.slice(4, 7)}-${d.slice(7, 9)}-${d.slice(9)}`;
  return "+" + d;
}

/** +7 900 ***-**-33 */
export function maskPhone(p) {
  const d = phoneDigits(p);
  if (!d) return "";
  if (d.length === 11 && d[0] === "7") return `+7 ${d.slice(1, 4)} ***-**-${d.slice(9)}`;
  return "+" + d.slice(0, 3) + "*".repeat(d.length - 5) + d.slice(-2);
}

/** CSV-парсер: кавычки, переносы строк в ячейках, разделитель ; или , (по заголовку), BOM. */
export function parseCSV(text) {
  text = text.replace(/^﻿/, "");
  const first = text.split(/\r?\n/, 1)[0];
  const sep = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ";" : ",";
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [header = [], ...body] = rows.filter((r) => r.some((c) => c.trim()));
  const keys = header.map((h) => h.trim());
  return body.map((r, i) => ({ __line: i + 2, ...Object.fromEntries(keys.map((k, j) => [k, (r[j] ?? "").trim()])) }));
}

// Импорт мастеров из CSV в базу: node tools/import-csv.mjs [файл.csv] [--replace]
//   по умолчанию — data/contractors.csv
//   строки с id, который уже есть в базе, обновляются; новые — добавляются
//   --replace — сначала удалить всех мастеров из базы
// Формат таблицы описан в README.md. При ошибках в данных ничего не записывается.

import "../lib/env.mjs";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Store, PHOTOS_DIR } from "../lib/db.mjs";
import { parseCSV } from "../lib/util.mjs";

const args = process.argv.slice(2);
const replace = args.includes("--replace");
const file = args.find((a) => !a.startsWith("--")) ?? new URL("../data/contractors.csv", import.meta.url).pathname;

const store = new Store();
const { serviceByKey } = store.meta();
const rows = parseCSV(await readFile(file, "utf8"));
const BASE = ["__line", "id", "name", "phone", "telegram", "whatsapp", "photo", "experience", "about", "areas", "published"];
for (const k of Object.keys(rows[0] ?? {}))
  if (!BASE.includes(k) && !serviceByKey[k]) console.warn(`⚠ колонки «${k}» нет в справочнике услуг — она будет проигнорирована`);

const errors = [];
const items = [];
const seen = new Set();
for (const r of rows) {
  const where = `строка ${r.__line}`;
  const id = r.id ? Number(r.id) : null;
  if (r.id && (!Number.isInteger(id) || id <= 0)) { errors.push(`${where}: id должен быть целым положительным числом`); continue; }
  if (id && seen.has(id)) errors.push(`${where}: повторяется id ${id}`);
  seen.add(id);

  // «Москва: Строгино, СЗАО, м. Пушкинская; Казань» — город перед двоеточием действует до «;»
  const refs = [];
  for (const part of (r.areas || "").split(/[;\n]/).map((x) => x.trim()).filter(Boolean)) {
    const pre = /^([^:]+):\s*(.*)$/.exec(part);
    const city = pre ? store.resolvePlace(pre[1]).city : null;
    if (pre && !city) { errors.push(`${where}: неизвестный город «${pre[1]}»`); continue; }
    const labels = (pre ? pre[2] : part).split(",").map((x) => x.trim()).filter(Boolean);
    if (pre && !labels.length) { refs.push(city); continue; }
    for (const label of labels) {
      const found = store.resolvePlace(label, city);
      if (found.refs) refs.push(...found.refs);
      else errors.push(`${where}: ${found.error}.${found.hints?.length ? ` Может быть: ${found.hints.join(", ")}?` : ""}`);
    }
  }

  const { value, errors: errs } = store.validate({
    name: r.name, phone: r.phone, telegram: r.telegram,
    whatsapp: !/^(нет|no|0|-)$/i.test(r.whatsapp || "да"),
    published: !/^(нет|no|0|-)$/i.test(r.published || "да"),
    experience: r.experience, about: r.about, areas: refs,
    prices: Object.fromEntries(Object.keys(serviceByKey).map((k) => [k, r[k] ?? ""])),
  });
  errs.filter((e) => !(e.startsWith("Выберите хотя бы один район") && (r.areas || "").trim()))
    .forEach((e) => errors.push(`${where}: ${e}`));

  let photo = (r.photo || "").trim();
  if (photo && !/^https?:\/\//.test(photo) && !existsSync(join(PHOTOS_DIR, photo))) {
    console.warn(`⚠ ${where}: нет файла data/photos/${photo} — фото не будет`);
    photo = "";
  }
  items.push({ id, value, photo });
}

if (errors.length) {
  console.error(`\nОшибки в ${file}:\n` + errors.map((e) => "  • " + e).join("\n") + "\n\nНичего не записано.");
  process.exit(1);
}

let created = 0, updated = 0;
if (replace) store.db.exec("DELETE FROM contractors");
for (const { id, value, photo } of items) {
  if (id && store.getContractor(id)) {
    store.update(id, value, "import");
    if (photo) store.setPhoto(id, photo, "import");
    updated++;
  } else {
    store.create(value, "import", { id, photo });
    created++;
  }
}
console.log(`✓ Импорт из ${file}: добавлено ${created}, обновлено ${updated}${replace ? " (база очищена перед импортом)" : ""}`);

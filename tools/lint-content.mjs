// Проверка страниц content/: битые ссылки, обязательные блоки, канцелярит, рубли и «проценты из воздуха»
//   node tools/lint-content.mjs [--drafts]   — по умолчанию все страницы
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { parseFrontmatter } from "../lib/content.mjs";

const ROOT = new URL("../", import.meta.url);
const SITE = process.env.SITE || "shtukaturka"; // какой сайт сетки
const SECTIONS = JSON.parse(readFileSync(new URL("data/sites.json", ROOT), "utf8")).find((x) => x.id === SITE).sections;
const planFile = new URL(`content/${SITE}/plan.json`, ROOT);
const plan = existsSync(planFile) ? JSON.parse(readFileSync(planFile, "utf8")) : [];
const known = new Set(plan.map((p) => `/${p.section}/${p.slug}/`));
const services = readFileSync(new URL("data/services.csv", ROOT), "utf8").trim().split("\n").slice(1).map((l) => l.split(";")).filter((r) => r[0] === SITE);
for (const c of ["moskva", "sankt-peterburg", "nizhniy-novgorod", "kazan"]) { known.add(`/${c}/`); for (const r of services) known.add(`/${c}/${r[5]}/`); }
for (const s of Object.keys(SECTIONS)) known.add(`/${s}/`);
known.add("/");
const BANNED = /в современном мире|не секрет|важно отметить|стоит отметить|играет (ключевую|важную) роль|в заключение|подводя итог|идеальн(ое|ый) решени|широкий ассортимент|высококачественн|уникальн/i;
let problems = 0;
for (const s of Object.keys(SECTIONS)) {
  const dir = new URL(`content/${SITE}/${s}/`, ROOT);
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".md"))) {
    const { meta, body } = parseFrontmatter(readFileSync(new URL(f, dir), "utf8"));
    if (process.argv.includes("--drafts") && meta.status === "published") continue;
    const out = [];
    const links = [...body.matchAll(/\]\((\/[^)\s]*)\)/g)].map((m) => m[1]);
    for (const l of links) if (!known.has(l)) out.push(`битая ссылка ${l}`);
    if (!/^::cta /m.test(body)) out.push("нет ::cta");
    if (!/^::faq/m.test(body)) out.push("нет ::faq");
    if ((body.match(/^::cta /gm) || []).length > 1) out.push("несколько ::cta");
    if (!/## Когда лучше позвать мастера/.test(body)) out.push("нет раздела «Когда лучше позвать мастера»");
    for (const m of body.matchAll(new RegExp(BANNED.source, "gi"))) out.push(`штамп: «${m[0]}»`);
    for (const m of body.matchAll(/[^\n]{0,40}(\d[\d\s]*(₽|руб))[^\n]{0,20}/g)) out.push(`цена: «${m[0].trim()}»`);
    for (const m of body.matchAll(/[^\n]{0,30}\b\d{2,3}\s?%[^\n]{0,20}/g)) if (!/запас|отлича/.test(m[0])) out.push(`процент: «${m[0].trim()}»`);
    if (!meta.description || meta.description.length < 110 || meta.description.length > 180) out.push(`description ${meta.description?.length ?? 0} символов`);
    if (meta.title?.length > 70) out.push(`title ${meta.title.length} символов`);
    const words = body.split(/\s+/).length;
    console.log(`${out.length ? "✗" : "✓"} ${s}/${f} [${meta.status}] ${words} слов, ссылок ${links.length}`);
    for (const o of out) console.log("    " + o);
    problems += out.length;
  }
}
process.exitCode = problems ? 1 : 0;

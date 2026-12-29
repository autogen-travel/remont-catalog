// Статическая копия сайта на диск (dist/): node build.mjs [--static] [--site=<id>]
//   --static  — без админки и редактирования (для GitHub Pages)
// Серверу сборка не нужна: он рендерит страницы из базы сам.
import "./lib/env.mjs";
import { Store } from "./lib/db.mjs";
import { exportStatic } from "./lib/build.mjs";

const store = new Store();
const site = process.argv.find((a) => a.startsWith("--site="))?.slice(7) || store.listSites()[0].id;
await exportStatic(store, site, { staticOnly: process.argv.includes("--static"), baseUrl: process.env.STATIC_BASE_URL || "https://autogen-travel.github.io/remont-catalog" });

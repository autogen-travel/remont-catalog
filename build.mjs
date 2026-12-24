// Сборка публичных страниц из базы данных: node build.mjs [--static]
//   --static  — без админки и редактирования (для GitHub Pages)
import "./lib/env.mjs";
import { Store } from "./lib/db.mjs";
import { buildSite } from "./lib/build.mjs";

const store = new Store();
await buildSite(store, { staticOnly: process.argv.includes("--static") });

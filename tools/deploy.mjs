// Публикация на GitHub Pages: собирает dist/ и пушит его в ветку gh-pages.
// Запуск: npm run deploy
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
const out = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8" }).trim();

const remote = out("git", ["remote", "get-url", "origin"]);
const rev = out("git", ["rev-parse", "--short", "HEAD"]);
const dirty = out("git", ["status", "--porcelain", "data", "src", "build.mjs", "site.config.json"]);

run("node", ["--disable-warning=ExperimentalWarning", "build.mjs", "--static"]);
run("git", ["init", "-q", "-b", "gh-pages"], dist);
run("git", ["add", "-A"], dist);
run("git", ["commit", "-q", "-m", `Сборка ${rev}${dirty ? " + локальные изменения" : ""}`], dist);
run("git", ["push", "-q", "--force", remote, "gh-pages"], dist);
console.log("✓ Опубликовано в ветку gh-pages. Сайт обновится через 1–2 минуты.");

// Публикация: npm run deploy
//   1. сервер (DEPLOY_SSH из .env, например root@1.2.3.4): забирает код из GitHub (main),
//      перезапускает сервис и проверяет, что он поднялся; если нет — откатывает на прошлую версию.
//      База и фото на сервере не трогаются — это рабочие данные, правки в админке идут там.
//   2. GitHub Pages: статическая витрина в ветку gh-pages.
// Флаги: --server — только сервер, --pages — только GitHub Pages.
import "../lib/env.mjs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
const out = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8" }).trim();
const args = process.argv.slice(2);
const onlyServer = args.includes("--server"), onlyPages = args.includes("--pages");

const remote = out("git", ["remote", "get-url", "origin"]);
const rev = out("git", ["rev-parse", "--short", "HEAD"]);

function deployServer() {
  const target = process.env.DEPLOY_SSH;
  const dir = process.env.DEPLOY_DIR || "/opt/remont";
  const service = process.env.DEPLOY_SERVICE || "remont";
  if (!target) return console.log("ℹ Сервер пропущен: впишите DEPLOY_SSH=root@адрес в .env");

  // Сервер берёт код из GitHub, поэтому всё должно быть закоммичено и отправлено
  if (out("git", ["status", "--porcelain", "--untracked-files=no"])) throw new Error("Есть незакоммиченные изменения — сначала git commit");
  run("git", ["fetch", "-q", "origin", "main"]);
  const head = out("git", ["rev-parse", "HEAD"]), pushed = out("git", ["rev-parse", "origin/main"]);
  if (head !== pushed) run("git", ["push", "-q", "origin", "HEAD:main"]); // не отправленные коммиты — отправим

  const script = `set -e
cd ${dir}
prev=$(git rev-parse HEAD)
for i in 1 2 3 4 5; do sudo -u remont git fetch -q origin main && break; echo "  повтор git fetch ($i)"; sleep 3; done
sudo -u remont git reset -q --hard ${head}
systemctl restart ${service}
ok=
for i in $(seq 1 20); do sleep 1; curl -sf -o /dev/null http://127.0.0.1:$(grep -oP '^PORT=\\K\\d+' .env || echo 8080)/api/chat/status && ok=1 && break; done
if [ -z "$ok" ]; then
  echo "✗ Сервис не поднялся, откат на $prev"; journalctl -u ${service} -n 30 --no-pager -o cat
  sudo -u remont git reset -q --hard $prev; systemctl restart ${service}; exit 1
fi
echo "✓ Сервер обновлён: $(git log -1 --format='%h %s')"`;
  for (let i = 1; ; i++) {
    try { return run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=10", target, script]); }
    catch (e) {
      if (i >= 3 || e.status !== 255) throw new Error("Деплой на сервер не удался"); // 255 — обрыв ssh, повторяем
      console.log(`  повтор ssh (${i})…`);
    }
  }
}

function deployPages() {
  const dirty = out("git", ["status", "--porcelain", "data", "src", "build.mjs", "site.config.json"]);
  run("node", ["--disable-warning=ExperimentalWarning", "build.mjs", "--static"]);
  run("git", ["init", "-q", "-b", "gh-pages"], dist);
  run("git", ["add", "-A"], dist);
  run("git", ["commit", "-q", "-m", `Сборка ${rev}${dirty ? " + локальные изменения" : ""}`], dist);
  run("git", ["push", "-q", "--force", remote, "gh-pages"], dist);
  console.log("✓ Опубликовано в ветку gh-pages. Сайт обновится через 1–2 минуты.");
}

try {
  if (!onlyPages) deployServer();
  if (!onlyServer) deployPages();
} catch (e) {
  console.error("✗ " + e.message);
  process.exit(1);
}

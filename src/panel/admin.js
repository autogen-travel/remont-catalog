// Админка сетки сайтов: мастера (общие), статьи и настройки сайтов (content.js), диалоги консультанта, журнал СМС.
(() => {
  const { api, mount, esc, meta, toast } = window.Editor;
  const app = document.getElementById("app");
  let editor = null;

  const leave = () => !editor?.isDirty() || confirm("Есть несохранённые изменения. Уйти без сохранения?");
  window.__editorDirty = () => editor?.isDirty();

  async function start() {
    const me = await api("GET", "/api/me");
    if (!me.admin) return loginView();
    addEventListener("hashchange", route);
    route();
  }

  function loginView() {
    app.innerHTML = `
      <div class="box box-narrow">
        <h1>Вход в админку</h1>
        <form class="stack" id="login">
          <label class="f">Пароль<input type="password" name="password" autocomplete="current-password" autofocus required></label>
          <button class="btn">Войти</button>
        </form>
      </div>`;
    app.querySelector("#login").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("POST", "/api/admin/login", { password: e.target.password.value });
        toast.dismiss();
        start();
      } catch (err) {
        toast.error(err.message);
        e.target.password.select();
      }
    });
  }

  function shell(active, inner) {
    app.innerHTML = `
      <div class="row row-between" style="margin-bottom:16px">
        <nav class="tabs">
          <a class="tab ${active === "list" ? "active" : ""}" href="#/">Мастера</a>
          <a class="tab ${active === "articles" ? "active" : ""}" href="#/articles">Статьи</a>
          <a class="tab ${active === "chats" ? "active" : ""}" href="#/chats">Диалоги</a>
          <a class="tab ${active === "sites" ? "active" : ""}" href="#/sites">Сайты</a>
          <a class="tab ${active === "sms" ? "active" : ""}" href="#/sms">Журнал СМС</a>
        </nav>
        <div class="row">
          <a class="btn btn-ghost btn-sm" href="/" target="_blank">Сайт ↗</a>
          <button class="btn btn-ghost btn-sm" id="logout">Выйти</button>
        </div>
      </div>
      <div id="view">${inner}</div>`;
    app.querySelector("#logout").addEventListener("click", async () => {
      if (!leave()) return;
      await api("POST", "/api/logout", { kind: "admin" });
      location.hash = "";
      toast("Вы вышли из админки");
      loginView();
    });
    return app.querySelector("#view");
  }

  let lastHash = location.hash;
  function route() {
    if (editor?.isDirty() && location.hash !== lastHash && !leave()) { history.replaceState(null, "", lastHash || "#/"); return; }
    lastHash = location.hash;
    editor = null;
    const full = location.hash.replace(/^#/, "") || "/";
    const [h, qs] = full.split("?");
    const q = new URLSearchParams(qs || "");
    app.classList.remove("wide");
    let m;
    if (h === "/articles") return content("articles", (v) => AdminContent.list(v, q));
    if (h === "/articles/new") return content("articles", (v) => AdminContent.edit(v, null, q));
    if ((m = /^\/articles\/(\d+)$/.exec(h))) return content("articles", (v) => AdminContent.edit(v, Number(m[1]), q));
    if (h === "/sites") return content("sites", (v) => AdminContent.sites(v));
    if ((m = /^\/sites\/([a-z0-9-]+)$/.exec(h))) return content("sites", (v) => AdminContent.site(v, m[1]));
    if (h === "/sms") return smsView();
    if (h === "/chats") return chatsView();
    if ((m = /^\/chats\/(\d+)$/.exec(h))) return chatView(Number(m[1]));
    if (h === "/new") return editView(null);
    if ((m = /^\/edit\/(\d+)$/.exec(h))) return editView(Number(m[1]));
    listView();
  }

  // ---------------- статьи и сайты (src/panel/content.js)
  async function content(tab, fn) {
    const view = shell(tab, `<p class="muted">Загрузка…</p>`);
    try { const ed = await fn(view); if (ed?.isDirty) editor = ed; }
    catch (err) { view.innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`; }
  }

  // ---------------- список
  let query = "";
  async function listView() {
    const view = shell("list", `<p class="muted">Загрузка…</p>`);
    const [list, mt] = await Promise.all([api("GET", "/api/admin/contractors"), meta()]);
    const areaName = Object.fromEntries(mt.areas.map((a) => [a.id, a.name]));
    const label = (refs) => {
      const names = refs.map((r) => areaName[r] ?? r);
      return names.slice(0, 5).join(", ") + (names.length > 5 ? ` +${names.length - 5}` : "");
    };
    view.innerHTML = `
      <div class="box">
        <div class="row row-between" style="margin-bottom:14px">
          <h1 style="margin:0">Мастера <span class="muted">${list.length}</span></h1>
          <div class="row">
            <input class="inp" type="search" id="q" placeholder="Поиск по имени или телефону" value="${esc(query)}" style="width:280px">
            <a class="btn" href="#/new">+ Добавить</a>
          </div>
        </div>
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr><th>#</th><th>Мастер</th><th>Районы</th><th>Услуг</th><th>Статус</th><th>Изменено</th></tr></thead>
          <tbody id="rows"></tbody>
        </table></div>
      </div>`;
    const rows = view.querySelector("#rows");
    const draw = () => {
      const q = query.trim().toLowerCase(), qd = q.replace(/\D/g, "");
      const items = list.filter((c) => !q || c.name.toLowerCase().includes(q) || (qd.length >= 3 && c.phone.replace(/\D/g, "").includes(qd)));
      rows.innerHTML = items.map((c) => `
        <tr data-id="${c.id}">
          <td class="muted">${c.id}</td>
          <td><b>${esc(c.name)}</b>${c.photo ? " 📷" : ""}<div class="muted">${esc(c.phone)}</div></td>
          <td class="muted">${esc(label(c.areas))}</td>
          <td>${c.services}</td>
          <td>${c.published ? '<span class="badge">в каталоге</span>' : '<span class="badge badge-off">скрыт</span>'}</td>
          <td class="muted">${esc(c.updatedAt)}<br>${esc(c.updatedBy.startsWith("owner") ? "владелец" : c.updatedBy)}</td>
        </tr>`).join("") || `<tr><td colspan="6" class="muted">Ничего не найдено</td></tr>`;
    };
    draw();
    view.querySelector("#q").addEventListener("input", (e) => { query = e.target.value; draw(); });
    rows.addEventListener("click", (e) => {
      const id = e.target.closest("[data-id]")?.dataset.id;
      if (id) location.hash = `#/edit/${id}`;
    });
  }

  // ---------------- редактирование
  async function editView(id) {
    const view = shell("list", "");
    view.innerHTML = `
      <p><a href="#/" class="muted">← Все мастера</a></p>
      <h1>${id ? "Редактирование визитки" : "Новая визитка"}</h1>
      <div id="ed"></div>`;
    try {
      editor = await mount(view.querySelector("#ed"), {
        id, mode: "admin",
        onCreated: (c) => { editor = null; location.hash = `#/edit/${c.id}`; },
        onDeleted: () => { editor = null; location.hash = "#/"; },
      });
    } catch (err) {
      view.querySelector("#ed").innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    }
  }

  // ---------------- диалоги консультанта
  const BRIEF_FIELDS = [["summary", "Суть"], ["for_master", "Для мастера"], ["area", "Где"], ["object", "Объект"], ["volume", "Объём"],
    ["timing", "Сроки"], ["budget", "Бюджет"], ["materials", "Материалы"]];
  function briefHtml(b, services) {
    if (!b) return `<p class="muted">Заявка ещё не собрана — консультант не дошёл до подбора.</p>`;
    const svc = (b.services ?? []).map((k) => services[k] ?? k).join(", ");
    return `<table class="tbl"><tbody>
      ${BRIEF_FIELDS.filter(([k]) => b[k]).map(([k, label]) => `<tr style="cursor:default"><th style="width:140px">${label}</th><td style="white-space:pre-wrap">${esc(b[k])}</td></tr>`).join("")}
      ${svc ? `<tr style="cursor:default"><th>Работы</th><td>${esc(svc)}</td></tr>` : ""}
      ${b.open_questions?.length ? `<tr style="cursor:default"><th>Уточнить</th><td><ul style="margin:0;padding-left:18px">${b.open_questions.map((q) => `<li>${esc(q)}</li>`).join("")}</ul></td></tr>` : ""}
    </tbody></table>`;
  }

  async function chatsView() {
    const view = shell("chats", `<p class="muted">Загрузка…</p>`);
    const [list, mt] = await Promise.all([api("GET", "/api/admin/chats"), meta()]);
    const siteName = Object.fromEntries(mt.sites.map((x) => [x.id, x.name]));
    view.innerHTML = `
      <div class="box">
        <h1>Диалоги <span class="muted">${list.length}</span></h1>
        <p class="hint" style="margin-top:-8px">Разговоры клиентов с ИИ-консультантом. Время — UTC.</p>
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr><th>#</th><th>Первое сообщение</th><th>Сайт</th><th>Откуда</th><th>Заявка</th><th>Сообщений</th><th>Обновлён</th></tr></thead>
          <tbody id="rows">${list.map((c) => `
            <tr data-id="${c.id}">
              <td class="muted">${c.id}</td>
              <td>${esc(c.first.length > 90 ? c.first.slice(0, 90) + "…" : c.first)}</td>
              <td class="muted">${esc(siteName[c.site] || c.site || "")}</td>
              <td class="muted">${esc(c.context ? c.context.replace(/^«([^»]+)».*$/, "$1") : "каталог")}</td>
              <td>${c.brief ? `<span class="badge">${esc(c.brief.area || "есть")}</span> ${c.picks?.length ?? 0} маст.` : '<span class="badge badge-off">нет</span>'}</td>
              <td>${c.userTurns}</td>
              <td class="muted">${esc(c.updatedAt)}</td>
            </tr>`).join("") || `<tr><td colspan="7" class="muted">Пока никто не писал консультанту</td></tr>`}</tbody>
        </table></div>
      </div>`;
    view.querySelector("#rows").addEventListener("click", (e) => {
      const id = e.target.closest("[data-id]")?.dataset.id;
      if (id) location.hash = `#/chats/${id}`;
    });
  }

  async function chatView(id) {
    const view = shell("chats", `<p class="muted">Загрузка…</p>`);
    const [{ chat, messages }, m] = await Promise.all([api("GET", `/api/admin/chats/${id}`), meta()]);
    const services = Object.fromEntries(m.services.map((s) => [s.key, s.name]));
    const cost = chat.usage;
    view.innerHTML = `
      <p><a href="#/chats" class="muted">← Все диалоги</a></p>
      <h1>Диалог №${chat.id}</h1>
      <div class="box">
        <h2>Заявка</h2>
        ${briefHtml(chat.brief, services)}
        <p class="hint">Сайт: ${esc(m.sites.find((x) => x.id === chat.site)?.name || chat.site)}</p>
        ${chat.context ? `<p class="hint">Пришёл со страницы: ${esc(chat.context)}</p>` : ""}
        <p class="hint">Создан ${esc(chat.createdAt)} UTC · сообщений клиента: ${chat.userTurns} · токены: вход ${cost.input}, из кэша ${cost.cacheRead}, выход ${cost.output}</p>
      </div>
      <div class="box stack">
        <h2>Переписка</h2>
        ${messages.map((x) => {
          if (x.role === "user") return `<div><div class="hint">Клиент</div><div style="white-space:pre-wrap">${esc(x.text)}</div></div>`;
          if (x.role === "assistant") return `<div><div class="hint">Консультант</div><div style="white-space:pre-wrap;color:var(--muted)">${esc(x.text)}</div></div>`;
          if (x.role === "recs") return `<div class="alert alert-ok">Показаны мастера: ${x.cards.map((c) => `<a href="#/edit/${c.id}">${esc(c.name)}</a>`).join(", ") || "—"}</div>`;
          return `<div class="hint">🔎 ${esc(x.name)}: ${esc(JSON.stringify(x.input))}</div>`;
        }).join("")}
      </div>`;
  }

  // ---------------- журнал СМС
  async function smsView() {
    const view = shell("sms", `<p class="muted">Загрузка…</p>`);
    const list = await api("GET", "/api/admin/sms");
    view.innerHTML = `
      <div class="box">
        <h1>Журнал СМС</h1>
        <div class="alert alert-info" style="margin-bottom:14px">СМС пока не отправляются по-настоящему — здесь видно, что ушло бы мастерам. Время — UTC.</div>
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr><th>Когда</th><th>Кому</th><th>Текст</th></tr></thead>
          <tbody>${list.map((s) => `<tr style="cursor:default"><td class="muted">${esc(s.created_at)}</td><td>${esc(s.phone)}</td><td>${esc(s.text)}</td></tr>`).join("")
            || `<tr><td colspan="3" class="muted">Пока пусто</td></tr>`}</tbody>
        </table></div>
      </div>`;
  }

  start().catch((e) => { app.innerHTML = `<div class="alert alert-error">${esc(e.message)}</div>`; });
})();

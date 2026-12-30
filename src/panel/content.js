// Админка: статьи всех сайтов сетки (список, редактор с предпросмотром, история версий) и настройки сайтов.
window.AdminContent = (() => {
  const { api, esc, toast, meta, resizePhoto } = window.Editor;
  const SITE_KEY = "adm_site";
  const fmtDate = (s) => (s || "").replace("T", " ").slice(0, 16).replace(/ 00:00$/, "");
  const who = (s) => (s === "seed" ? "из файла" : s === "admin" ? "админ" : s);

  async function sitePicker(current) {
    const m = await meta();
    const site = m.sites.find((x) => x.id === current) || m.sites[0];
    localStorage.setItem(SITE_KEY, site.id);
    return { m, site, html: `<div class="tabs site-tabs">${m.sites.map((x) => `<a class="tab ${x.id === site.id ? "active" : ""}" href="#/articles?site=${x.id}">${esc(x.name)}</a>`).join("")}</div>` };
  }
  const currentSite = (q) => q.get("site") || localStorage.getItem(SITE_KEY) || "";

  // ---------------- список статей
  let filter = { q: "", section: "", status: "" };
  async function list(view, q) {
    const { m, site, html: tabs } = await sitePicker(currentSite(q));
    const items = await api("GET", `/api/admin/articles?site=${site.id}`);
    const secs = site.sections;
    const svc = Object.fromEntries(m.services.map((s) => [s.key, s.name]));
    view.innerHTML = `
      ${tabs}
      <div class="box">
        <div class="row row-between" style="margin-bottom:14px">
          <h1 style="margin:0">Статьи <span class="muted">${items.length}</span></h1>
          <div class="row">
            <input class="inp" type="search" id="q" placeholder="Поиск по заголовку или адресу" value="${esc(filter.q)}" style="width:240px">
            <select class="inp" id="sec" style="width:auto"><option value="">Все разделы</option>${Object.entries(secs).map(([id, s]) => `<option value="${id}" ${filter.section === id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
            <select class="inp" id="st" style="width:auto"><option value="">Все</option><option value="published" ${filter.status === "published" ? "selected" : ""}>Опубликованы</option><option value="draft" ${filter.status === "draft" ? "selected" : ""}>Черновики</option></select>
            <a class="btn" href="#/articles/new?site=${site.id}">+ Статья</a>
          </div>
        </div>
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr><th>Статья</th><th>Раздел</th><th>Вид работ</th><th>Слов</th><th>Статус</th><th>Изменено</th></tr></thead>
          <tbody id="rows"></tbody>
        </table></div>
      </div>`;
    const draw = () => {
      const s = filter.q.trim().toLowerCase();
      const rows = items.filter((x) => (!filter.section || x.section === filter.section) && (!filter.status || x.status === filter.status)
        && (!s || x.title.toLowerCase().includes(s) || x.slug.includes(s)));
      view.querySelector("#rows").innerHTML = rows.map((x) => `
        <tr data-id="${x.id}">
          <td><b>${esc(x.title)}</b><div class="muted">/${esc(x.section)}/${esc(x.slug)}/</div></td>
          <td class="muted">${esc(secs[x.section]?.name || x.section)}</td>
          <td class="muted">${esc(svc[x.service] || "")}</td>
          <td class="muted">${x.words}</td>
          <td>${x.status === "published" ? '<span class="badge">опубликована</span>' : '<span class="badge badge-off">черновик</span>'}</td>
          <td class="muted">${esc(fmtDate(x.updatedAt))}<br>${esc(who(x.updatedBy))}</td>
        </tr>`).join("") || `<tr><td colspan="6" class="muted">${items.length ? "Ничего не найдено" : "На этом сайте пока нет статей"}</td></tr>`;
    };
    draw();
    view.querySelector("#q").addEventListener("input", (e) => { filter.q = e.target.value; draw(); });
    view.querySelector("#sec").addEventListener("change", (e) => { filter.section = e.target.value; draw(); });
    view.querySelector("#st").addEventListener("change", (e) => { filter.status = e.target.value; draw(); });
    view.querySelector("#rows").addEventListener("click", (e) => {
      const id = e.target.closest("[data-id]")?.dataset.id;
      if (id) location.hash = `#/articles/${id}`;
    });
  }

  // ---------------- редактор статьи
  const FIELDS = ["section", "slug", "title", "h1", "description", "query", "service", "calc", "starters", "order", "status", "body"];
  const translit = (s) => s.toLowerCase().replace(/ё/g, "е").split("").map((c) => ({ а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya" })[c] ?? c).join("")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70);

  /** → {isDirty} */
  async function edit(view, id, q) {
    const m = await meta();
    const x = id ? await api("GET", `/api/admin/articles/${id}`) : null;
    const site = m.sites.find((s) => s.id === (x?.site || currentSite(q))) || m.sites[0];
    const services = m.services.filter((s) => s.site === site.id);
    const calcs = m.calcs || [];
    const a = x || { section: Object.keys(site.sections)[0] || "", slug: "", title: "", h1: "", description: "", query: "", service: "", calc: "", starters: "", order: 999, status: "draft", body: "" };
    view.closest(".panel-app")?.classList.add("wide");
    view.innerHTML = `
      <p><a href="#/articles?site=${site.id}" class="muted">← Статьи · ${esc(site.name)}</a></p>
      <div class="row row-between" style="margin-bottom:12px">
        <h1 style="margin:0">${x ? esc(x.h1 || x.title) : "Новая статья"}</h1>
        <div class="row">
          ${x ? `<a class="btn btn-ghost btn-sm" href="/api/admin/articles/${x.id}/page" target="_blank">Страница целиком ↗</a>` : ""}
          ${x?.status === "published" ? `<a class="btn btn-ghost btn-sm" href="${esc(x.url)}" target="_blank">На сайте ↗</a>` : ""}
        </div>
      </div>
      <form id="af" class="art-grid" novalidate>
        <div class="stack">
          <div class="box stack">
            <div class="grid2">
              <label class="f">Раздел<select name="section">${Object.entries(site.sections).map(([k, s]) => `<option value="${k}">${esc(s.name)}</option>`).join("")}</select></label>
              <label class="f">Адрес (slug)<input name="slug" placeholder="kak-vybrat-plitku" pattern="[a-z0-9-]+"></label>
            </div>
            <label class="f"><span>Title — заголовок в поиске <span class="hint" id="cTitle"></span></span><input name="title" maxlength="200"></label>
            <label class="f">H1 — заголовок на странице, если отличается<input name="h1" maxlength="200"></label>
            <label class="f"><span>Description <span class="hint" id="cDesc"></span></span><textarea name="description" rows="2" style="min-height:60px" maxlength="400"></textarea></label>
            <details class="more"><summary>Ещё: запрос, вид работ, калькулятор, подсказки консультанту, порядок</summary>
              <div class="stack" style="margin-top:12px">
                <div class="grid2">
                  <label class="f">Главный запрос<input name="query"></label>
                  <label class="f">Вид работ (для подбора мастера)<select name="service"><option value="">—</option>${services.map((s) => `<option value="${s.key}">${esc(s.name)}</option>`).join("")}</select></label>
                  <label class="f">Калькулятор над текстом<select name="calc"><option value="">—</option>${calcs.map((c) => `<option value="${c}">${c}</option>`).join("")}</select></label>
                  <label class="f">Порядок в разделе<input name="order" type="number"></label>
                </div>
                <label class="f">Подсказки консультанту (через |)<input name="starters" placeholder="Положить плитку в ванной | Сколько стоит | Нужна гидроизоляция"></label>
              </div>
            </details>
          </div>
          <div class="box">
            <div class="md-bar" id="bar">
              <button type="button" data-ins="## ">H2</button><button type="button" data-ins="### ">H3</button>
              <button type="button" data-wrap="**">Ж</button><button type="button" data-wrap="*"><i>К</i></button>
              <button type="button" data-ins="- ">Список</button><button type="button" data-link>Ссылка</button>
              <button type="button" data-ins="| Колонка | Колонка |\n|---|---|\n| | |\n">Таблица</button>
              <button type="button" data-ins="> ">Примечание</button>
              <button type="button" data-ins="::cta Опишите задачу — подберём мастера\n">Призыв</button>
              <button type="button" data-ins="::faq\n\n### Вопрос?\n\nОтвет.\n">FAQ</button>
              <button type="button" data-img>Картинка</button><input type="file" accept="image/*" id="imgFile" hidden>
            </div>
            <textarea name="body" class="md" spellcheck="true"></textarea>
            <p class="hint" id="stats"></p>
          </div>
        </div>
        <div class="stack art-side">
          <div class="box preview-box"><div class="row row-between"><b>Предпросмотр</b><span class="hint">обновляется при наборе</span></div><div class="prose" id="pv"></div></div>
          ${x ? `<div class="box"><b>История версий</b>${x.revisions.length ? `<ul class="revs">${x.revisions.map((r) => `<li><span>${esc(fmtDate(r.savedAt))} · ${esc(who(r.savedBy))} · ${r.words} сл.${r.status === "published" ? "" : " · черновик"}</span><button type="button" class="link" data-rev="${r.id}">вернуть</button></li>`).join("")}</ul>` : `<p class="hint">Пока одна версия. Каждое сохранение кладёт прежний текст в историю.</p>`}
            <p class="hint">Создана ${esc(fmtDate(x.createdAt))}, изменена ${esc(fmtDate(x.updatedAt))} (${esc(who(x.updatedBy))})</p></div>` : ""}
        </div>
        <div class="savebar row row-between art-save">
          <label class="check"><input type="checkbox" name="published"> Опубликована</label>
          <div class="row">
            ${x ? `<button type="button" class="btn btn-danger btn-sm" id="del">Удалить</button>` : ""}
            <button class="btn" id="save">Сохранить</button>
          </div>
        </div>
      </form>`;
    const f = view.querySelector("#af");
    const set = (v) => {
      for (const k of FIELDS) if (f.elements[k]) f.elements[k].value = v[k] ?? "";
      f.elements.order.value = v.order ?? v.sort ?? 999;
      f.elements.published.checked = v.status === "published";
    };
    const get = () => ({ ...Object.fromEntries(FIELDS.filter((k) => f.elements[k]).map((k) => [k, f.elements[k].value])), status: f.elements.published.checked ? "published" : "draft" });
    set(a);
    let saved = JSON.stringify(get());
    const body = f.elements.body;

    // счётчики и SEO-подсказки
    const counter = (n, lo, hi) => `${n} симв.${n && (n < lo || n > hi) ? ` — лучше ${lo}–${hi}` : ""}`;
    const stats = () => {
      const t = body.value, words = t.split(/\s+/).filter(Boolean).length;
      const h2 = (t.match(/^## /gm) || []).length, links = (t.match(/\]\(\//g) || []).length;
      const warn = [!/^::faq/m.test(t) && "нет блока FAQ", !/^::cta/m.test(t) && "нет призыва ::cta", links < 2 && "меньше 2 внутренних ссылок", h2 < 3 && "меньше 3 разделов H2"].filter(Boolean);
      view.querySelector("#stats").textContent = `${words} слов · разделов ${h2} · внутренних ссылок ${links}${warn.length ? " · " + warn.join(", ") : ""}`;
      view.querySelector("#cTitle").textContent = counter(f.elements.title.value.length, 30, 65);
      view.querySelector("#cDesc").textContent = counter(f.elements.description.value.length, 120, 170);
    };
    // предпросмотр
    let pvTimer, pvSeq = 0;
    const preview = () => {
      clearTimeout(pvTimer);
      pvTimer = setTimeout(async () => {
        const seq = ++pvSeq;
        try {
          const { html } = await api("POST", "/api/admin/preview", { body: body.value });
          if (seq === pvSeq) view.querySelector("#pv").innerHTML = html;
        } catch (e) { view.querySelector("#pv").innerHTML = `<div class="alert alert-error">${esc(e.message)}</div>`; }
      }, 400);
    };
    f.addEventListener("input", (e) => { stats(); if (e.target === body) preview(); });
    stats(); preview();
    f.elements.title.addEventListener("change", () => { if (!f.elements.slug.value) f.elements.slug.value = translit(f.elements.title.value); });

    // панель разметки
    const insert = (before, after = "", placeholder = "") => {
      const { selectionStart: s, selectionEnd: e, value } = body;
      const sel = value.slice(s, e) || placeholder;
      const lineStart = !after && before.endsWith(" ") || before.includes("\n");
      const pre = lineStart && s > 0 && value[s - 1] !== "\n" ? "\n" : "";
      body.setRangeText(pre + before + sel + after, s, e, "end");
      body.focus(); body.dispatchEvent(new Event("input", { bubbles: true }));
    };
    view.querySelector("#bar").addEventListener("click", async (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.ins) insert(b.dataset.ins.replace(/\\n/g, "\n"));
      else if (b.dataset.wrap) insert(b.dataset.wrap, b.dataset.wrap, "текст");
      else if ("link" in b.dataset) { const u = prompt("Адрес ссылки (для своих страниц — /razdel/slug/)", "/"); if (u) insert("[", `](${u})`, "текст ссылки"); }
      else if ("img" in b.dataset) view.querySelector("#imgFile").click();
    });
    view.querySelector("#imgFile").addEventListener("change", async (e) => {
      const file = e.target.files[0]; e.target.value = "";
      if (!file) return;
      const t = toast.info("Загружаю картинку…");
      try {
        const dataUrl = await resizePhoto(file, 1600);
        const { url } = await api("POST", "/api/admin/uploads", { dataUrl });
        const alt = prompt("Подпись к картинке (что на ней)", "") ?? "";
        insert(`\n![${alt}](${url})\n`);
        t.update("Картинка добавлена");
      } catch (err) { t.update(err.message, { type: "error" }); }
    });

    // история версий
    view.querySelector(".revs")?.addEventListener("click", async (e) => {
      const rid = e.target.dataset.rev;
      if (!rid) return;
      const r = await api("GET", `/api/admin/articles/${x.id}/revisions/${rid}`);
      if (!confirm(`Подставить версию от ${fmtDate(r.savedAt)}? Текущий текст останется в истории после сохранения.`)) return;
      set({ ...r.data, order: r.data.sort });
      stats(); preview();
      toast("Версия подставлена — проверьте и сохраните");
    });

    // сохранение
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = view.querySelector("#save"); btn.disabled = true;
      f.querySelectorAll(".bad").forEach((el) => el.classList.remove("bad"));
      try {
        const v = get();
        if (x) await api("PUT", `/api/admin/articles/${x.id}`, v);
        else { const r = await api("POST", "/api/admin/articles", { ...v, site: site.id }); saved = JSON.stringify(v); location.hash = `#/articles/${r.id}`; toast("Статья создана"); return; }
        saved = JSON.stringify(v);
        toast(v.status === "published" ? "Сохранено — на сайте уже новая версия" : "Сохранено (черновик, на сайте не виден)");
        if (location.hash === `#/articles/${x.id}`) window.dispatchEvent(new HashChangeEvent("hashchange"));
      } catch (err) {
        (err.data?.errors || []).forEach((er) => f.elements[er.field]?.classList.add("bad"));
        toast.error(err.data?.errors?.length ? err.data.errors.map((er) => er.message).join(". ") : err.message);
      } finally { btn.disabled = false; }
    });
    view.querySelector("#del")?.addEventListener("click", async () => {
      if (!confirm("Удалить статью безвозвратно? Её история тоже удалится.")) return;
      await api("DELETE", `/api/admin/articles/${x.id}`);
      saved = JSON.stringify(get());
      toast("Статья удалена");
      location.hash = `#/articles?site=${site.id}`;
    });
    return { isDirty: () => JSON.stringify(get()) !== saved };
  }

  // ---------------- сайты: таблица и страница сайта
  const SITE_FIELDS = [["shortTitle", "Название (в шапке)"], ["title", "Title главной"], ["description", "Description главной", true], ["heroTitle", "Заголовок на главной"],
    ["heroLead", "Подзаголовок на главной"], ["who", "Кого ищут (вин. падеж): «плиточника»"], ["whoPlural", "Кто (мн. ч.): «Плиточники»"], ["greeting", "Приветствие консультанта на главной", true]];
  let siteQuery = "", siteSort = { key: "sort", dir: 1 };
  const SITE_COLS = [
    ["name", "Сайт", (s) => s.shortTitle.toLowerCase()], ["domain", "Домен", (s) => s.domain],
    ["articles", "Статей", (s) => s.stats.articles], ["services", "Услуг", (s) => s.stats.services],
    ["masters", "В каталоге", (s) => s.stats.masters], ["chats30", "Диалогов за 30 дн.", (s) => s.stats.chats30],
    ["leads30", "Заявок", (s) => s.stats.leads30], ["status", "Статус", (s) => (s.enabled ? 0 : 1)],
  ];
  async function sites(view) {
    const list = await api("GET", "/api/admin/sites");
    view.closest(".panel-app")?.classList.add("wide");
    view.innerHTML = `
      <div class="box">
        <div class="row row-between" style="margin-bottom:14px">
          <h1 style="margin:0">Сайты <span class="muted">${list.length}</span></h1>
          <input class="inp" type="search" id="q" placeholder="Поиск по названию или домену" value="${esc(siteQuery)}" style="width:280px">
        </div>
        <div class="tbl-wrap"><table class="tbl sites-tbl">
          <thead><tr>${SITE_COLS.map(([k, t]) => `<th data-sort="${k}" class="sortable">${t}<span class="sort-ind"></span></th>`).join("")}<th></th></tr></thead>
          <tbody id="rows"></tbody>
        </table></div>
        <p class="hint">Нажмите на строку, чтобы открыть настройки. «В каталоге» — опубликованные мастера с ценами на услуги сайта; «Заявок» — диалоги, где консультант собрал заявку.</p>
      </div>`;
    const draw = () => {
      const q = siteQuery.trim().toLowerCase();
      const get = SITE_COLS.find(([k]) => k === siteSort.key)?.[2] || ((s) => s.sort ?? 0);
      const rows = list.filter((s) => !q || s.shortTitle.toLowerCase().includes(q) || s.domain.includes(q) || s.id.includes(q))
        .sort((a, b) => { const x = get(a), y = get(b); return (x > y ? 1 : x < y ? -1 : 0) * siteSort.dir; });
      view.querySelectorAll("th[data-sort]").forEach((th) => { th.querySelector(".sort-ind").textContent = th.dataset.sort === siteSort.key ? (siteSort.dir > 0 ? " ↑" : " ↓") : ""; });
      view.querySelector("#rows").innerHTML = rows.map((s) => `
        <tr data-id="${s.id}">
          <td class="nowrap"><span class="swatch" style="background:${esc(s.accent || "#ea580c")}"></span><b>${esc(s.shortTitle)}</b><div class="muted">${esc(s.id)}</div></td>
          <td class="muted nowrap">${esc(s.domain)}</td>
          <td>${s.stats.articles}${s.stats.drafts ? `<span class="muted"> +${s.stats.drafts} черн.</span>` : ""}</td>
          <td>${s.stats.services}</td>
          <td>${s.stats.masters}${s.stats.mastersHidden ? `<span class="muted"> +${s.stats.mastersHidden} скрыто</span>` : ""}</td>
          <td>${s.stats.chats30}</td>
          <td>${s.stats.leads30}</td>
          <td>${s.enabled ? '<span class="badge">включён</span>' : '<span class="badge badge-off">выключен</span>'}${s.consultant ? "" : ' <span class="badge badge-off" title="Нет data/consultant/&lt;сайт&gt;/prompt.md">без консультанта</span>'}</td>
          <td class="nowrap"><a class="btn btn-ghost btn-sm" href="${esc(s.baseUrl)}/" target="_blank" data-stop>↗</a> <a class="btn btn-ghost btn-sm" href="#/articles?site=${s.id}" data-stop>Статьи</a></td>
        </tr>`).join("") || `<tr><td colspan="9" class="muted">Ничего не найдено</td></tr>`;
    };
    draw();
    view.querySelector("#q").addEventListener("input", (e) => { siteQuery = e.target.value; draw(); });
    view.querySelector("thead").addEventListener("click", (e) => {
      const k = e.target.closest("[data-sort]")?.dataset.sort;
      if (!k) return;
      siteSort = { key: k, dir: siteSort.key === k ? -siteSort.dir : (["name", "domain", "status"].includes(k) ? 1 : -1) };
      draw();
    });
    view.querySelector("#rows").addEventListener("click", (e) => {
      if (e.target.closest("[data-stop]")) return;
      const id = e.target.closest("[data-id]")?.dataset.id;
      if (id) location.hash = `#/sites/${id}`;
    });
  }

  async function site(view, id) {
    const s = (await api("GET", "/api/admin/sites")).find((x) => x.id === id);
    if (!s) { view.innerHTML = `<div class="alert alert-error">Нет такого сайта</div>`; return; }
    const secRow = (sid, x = {}) => `<tr data-sec="${esc(sid)}" style="cursor:default"><td><input class="inp" name="id" value="${esc(sid)}" placeholder="adres" ${sid ? "readonly" : ""}></td>
      <td><input class="inp" name="name" value="${esc(x.name)}"></td><td><input class="inp" name="title" value="${esc(x.title)}"></td>
      <td><textarea class="inp" name="lead" rows="2" style="min-height:50px">${esc(x.lead)}</textarea></td><td><input class="inp" name="texture" value="${esc(x.texture)}" style="width:110px"></td></tr>`;
    view.innerHTML = `
      <p><a href="#/sites" class="muted">← Все сайты</a></p>
      <div class="row row-between" style="margin-bottom:12px">
        <h1 style="margin:0"><span class="swatch swatch-lg" style="background:${esc(s.accent)}"></span>${esc(s.shortTitle)} <span class="muted">${esc(s.domain)}</span></h1>
        <div class="row"><a class="btn btn-ghost btn-sm" href="#/articles?site=${s.id}">Статьи (${s.stats.articles})</a><a class="btn btn-ghost btn-sm" href="${esc(s.baseUrl)}/" target="_blank">Открыть сайт ↗</a></div>
      </div>
      <form class="stack" id="sf">
        <div class="box stack">
          <h2>Тексты и оформление</h2>
          <div class="grid2">
            ${SITE_FIELDS.map(([k, label, ta]) => `<label class="f">${label}${ta ? `<textarea name="${k}" rows="2" style="min-height:60px">${esc(s[k])}</textarea>` : `<input name="${k}" value="${esc(s[k])}">`}</label>`).join("")}
            <label class="f">Цвет акцента<span class="row" style="flex-wrap:nowrap"><input type="color" id="accentPick" value="${esc(s.accent || "#ea580c")}" class="accent-pick"><input name="accent" value="${esc(s.accent)}" placeholder="#0f766e" style="flex:1"></span></label>
            <label class="f">Фактура обложек<input name="texture" value="${esc(s.texture)}" placeholder="tile, blueprint, plaster…"></label>
          </div>
        </div>
        <div class="box stack">
          <div class="row row-between"><h2 style="margin:0">Разделы статей</h2><button type="button" class="btn btn-ghost btn-sm" id="addSec">+ Раздел</button></div>
          <div class="tbl-wrap"><table class="tbl sec-tbl"><thead><tr><th>Адрес</th><th>Название</th><th>Заголовок</th><th>Описание</th><th>Фактура</th></tr></thead>
            <tbody id="secs">${Object.entries(s.sections || {}).map(([sid, x]) => secRow(sid, x)).join("")}</tbody></table></div>
          <p class="hint">Адрес раздела — часть ссылки: /${esc(Object.keys(s.sections || {})[0] || "sovety")}/. После создания его не меняют, чтобы не ломать ссылки.</p>
        </div>
        <div class="savebar row row-between">
          <label class="check"><input type="checkbox" name="enabled" ${s.enabled ? "checked" : ""}> Сайт включён</label>
          <button class="btn">Сохранить</button>
        </div>
      </form>`;
    const f = view.querySelector("#sf");
    const pick = view.querySelector("#accentPick");
    pick.addEventListener("input", () => { f.elements.accent.value = pick.value; });
    f.elements.accent.addEventListener("input", () => { if (/^#[0-9a-f]{6}$/i.test(f.elements.accent.value)) pick.value = f.elements.accent.value; });
    view.querySelector("#addSec").addEventListener("click", () => view.querySelector("#secs").insertAdjacentHTML("beforeend", secRow("")));
    const get = () => {
      const v = Object.fromEntries([...SITE_FIELDS.map(([k]) => k), "accent", "texture"].map((k) => [k, f.elements[k].value]));
      v.enabled = f.elements.enabled.checked;
      v.sections = Object.fromEntries([...f.querySelectorAll("[data-sec]")].map((tr) => [tr.querySelector("[name=id]").value.trim(),
        Object.fromEntries(["name", "title", "lead", "texture"].map((k) => [k, tr.querySelector(`[name=${k}]`).value]))]).filter(([k]) => k));
      return v;
    };
    let saved = JSON.stringify(get());
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const v = get();
        await api("PUT", `/api/admin/sites/${s.id}`, v);
        saved = JSON.stringify(v);
        f.querySelectorAll("[data-sec] [name=id]").forEach((i) => (i.readOnly = true));
        toast("Сохранено — сайт обновлён");
      } catch (err) { toast.error(err.message); }
    });
    return { isDirty: () => JSON.stringify(get()) !== saved };
  }

  return { list, edit, sites, site };
})();

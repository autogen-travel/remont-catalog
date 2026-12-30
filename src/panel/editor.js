// Общий редактор визитки (для админки и для владельца) + обёртка над API.
window.Editor = (() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /** Запрос к API. Ошибка → Error с полями status и data ({error, errors?}) */
  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: { "X-Requested-With": "fetch", ...(body !== undefined && { "Content-Type": "application/json" }) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error(data.error || `Ошибка ${res.status}`);
      e.status = res.status; e.data = data;
      throw e;
    }
    return data;
  }

  /**
   * Всплывающее уведомление. toast("Сохранено") / toast("Ошибка", {type: "error"}).
   * type: ok | error | info; html: true — текст уже экранирован (можно ссылки);
   * duration: мс, 0 — не скрывать само. Возвращает {close(), update(text, opts)}.
   */
  function toast(text, opts = {}) {
    let box = document.getElementById("toasts");
    if (!box) {
      box = document.createElement("div");
      box.id = "toasts";
      box.className = "toasts";
      box.setAttribute("aria-live", "polite");
      document.body.append(box);
    }
    const t = document.createElement("div");
    let timer;
    const close = () => {
      clearTimeout(timer);
      t.classList.add("toast-out");
      setTimeout(() => t.remove(), 200);
    };
    const update = (txt, o = {}) => {
      const type = o.type || "ok";
      t.className = `toast toast-${type}`;
      t.setAttribute("role", type === "error" ? "alert" : "status");
      t.innerHTML = `<span class="toast-ico" aria-hidden="true">${{ ok: "✓", error: "!", info: "…" }[type] || ""}</span>
        <div class="toast-body">${o.html ? txt : esc(txt)}</div>
        <button type="button" class="toast-x" aria-label="Закрыть">×</button>`;
      t.querySelector(".toast-x").onclick = close;
      clearTimeout(timer);
      const ms = o.duration ?? (type === "error" ? 7000 : 3500);
      if (ms) timer = setTimeout(close, ms);
      // успех делает прежние ошибки неактуальными
      if (type === "ok") box.querySelectorAll(".toast-error").forEach((x) => x !== t && x._close?.());
    };
    t._close = close;
    update(text, opts);
    // пока курсор над уведомлением — не скрываем
    t.addEventListener("mouseenter", () => clearTimeout(timer));
    t.addEventListener("mouseleave", () => { if (!t.classList.contains("toast-info")) timer = setTimeout(close, 2500); });
    box.append(t);
    [...box.querySelectorAll(".toast:not(.toast-out)")].slice(0, -3).forEach((x) => x._close?.());
    return { close, update };
  }
  toast.error = (text, o) => toast(text, { ...o, type: "error" });
  toast.info = (text, o) => toast(text, { duration: 0, ...o, type: "info" });
  toast.dismiss = () => document.querySelectorAll("#toasts .toast").forEach((x) => x._close?.());

  let metaPromise;
  const meta = () => (metaPromise ??= api("GET", "/api/meta"));

  /** Сжать фото в браузере: длинная сторона ≤ 1200px, JPEG. Заодно убираются EXIF/геометки. */
  async function resizePhoto(file, max = 1200) {
    if (!file.type.startsWith("image/")) throw new Error("Выберите файл изображения");
    let img;
    try { img = await createImageBitmap(file, { imageOrientation: "from-image" }); }
    catch {
      img = await new Promise((ok, fail) => {
        const i = new Image();
        i.onload = () => ok(i); i.onerror = () => fail(new Error("Не удалось прочитать изображение"));
        i.src = URL.createObjectURL(file);
      });
    }
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * k);
    canvas.height = Math.round(img.height * k);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  }

  const initials = (name) => (name || "?").replace(/[«»"]/g, "").split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

  /**
   * @param {HTMLElement} el
   * @param {{id?: number, mode: "admin"|"owner", onSaved?: (c)=>void, onDeleted?: ()=>void, onCreated?: (c)=>void}} opts
   */
  async function mount(el, opts) {
    el.innerHTML = `<p class="muted">Загрузка…</p>`;
    const m = await meta();
    const isAdmin = opts.mode === "admin";
    let c = opts.id ? await api("GET", `/api/contractors/${opts.id}`)
      : { id: null, name: "", phone: "", telegram: "", whatsapp: true, photo: "", experience: 0, about: "", published: true, areas: [], prices: {} };

    const groupAreas = Object.fromEntries(m.groups.map((g) => [g.id, m.areas.filter((a) => a.group === g.id).map((a) => a.id)]));
    const areaBy = Object.fromEntries(m.areas.map((a) => [a.id, a]));
    const groupBy = Object.fromEntries(m.groups.map((g) => [g.id, g]));
    const cityBy = Object.fromEntries(m.cities.map((x) => [x.id, x]));
    const metroOf = {};
    m.metro.forEach((st) => (metroOf[st.area] ??= []).push(st.name));
    let refs = new Set(c.areas);
    const cityOf = (r) => cityBy[r] ? r : (groupBy[r]?.city ?? areaBy[r]?.city);
    let pickCity = cityOf([...refs][0]) ?? m.cities[0].id;
    const refName = (r) => cityBy[r] ? `${cityBy[r].name} — весь город` : `${cityBy[cityOf(r)]?.name ?? ""}: ${groupBy[r]?.short ?? areaBy[r]?.name ?? r}`;
    let dirty = false;

    function render() {
      el.innerHTML = `
      <form class="stack" novalidate>
        <div class="box">
          <div class="photo-edit">
            <div id="ph">${photoHtml()}</div>
            <div class="stack" style="gap:8px">
              <div class="row">
                <label class="btn btn-ghost btn-sm" ${c.id ? "" : 'aria-disabled="true"'}>
                  📷 ${c.photo ? "Заменить фото" : "Загрузить фото"}
                  <input type="file" accept="image/*" id="photoFile" hidden ${c.id ? "" : "disabled"}>
                </label>
                ${c.photo ? `<button type="button" class="btn btn-danger btn-sm" id="photoDel">Удалить фото</button>` : ""}
              </div>
              <span class="hint">${c.id ? "JPG, PNG или HEIC с телефона — фото уменьшится автоматически" : "Фото можно добавить после первого сохранения"}</span>
            </div>
          </div>
        </div>

        <div class="box">
          <h2>Основное</h2>
          <div class="grid2">
            <label class="f">Имя или название бригады *
              <input name="name" value="${esc(c.name)}" maxlength="100" required></label>
            <label class="f">Телефон *
              <input name="phone" value="${esc(c.phone)}" ${isAdmin ? "" : "readonly"} inputmode="tel" placeholder="+7 900 123-45-67">
              ${isAdmin ? "" : `<span class="hint">Номер подтверждён по СМС. Чтобы сменить его, напишите администратору</span>`}</label>
            <label class="f">Telegram (ник без @)
              <input name="telegram" value="${esc(c.telegram)}" maxlength="40" placeholder="ivan_master"></label>
            <label class="f">Опыт, лет
              <input name="experience" type="number" min="0" max="70" value="${esc(c.experience)}"></label>
          </div>
          <div class="stack" style="margin-top:14px">
            <label class="check"><input type="checkbox" name="whatsapp" ${c.whatsapp ? "checked" : ""}> Есть WhatsApp на этом номере</label>
            ${isAdmin ? `<label class="check"><input type="checkbox" name="published" ${c.published ? "checked" : ""}> Показывать в каталоге</label>` : ""}
            <label class="f">О себе
              <textarea name="about" maxlength="2000" placeholder="Чем занимаетесь, опыт, гарантия, как работаете">${esc(c.about)}</textarea></label>
          </div>
        </div>

        <div class="box areas-pick">
          <h2>Где работаете *</h2>
          <p class="hint">Выберите город, затем весь город, округа или отдельные районы. Клиенты ищут и по метро — станции привязаны к районам</p>
          <div class="chips" id="cityPick" style="margin:10px 0">${m.cities.map((x) =>
            `<button type="button" class="chip" data-city="${esc(x.id)}" aria-pressed="${x.id === pickCity}">${esc(x.name)}${[...refs].some((r) => cityOf(r) === x.id) ? " ✓" : ""}</button>`).join("")}</div>
          <div class="row" style="margin:10px 0">
            <button type="button" class="btn btn-ghost btn-sm" id="allCity" aria-pressed="${refs.has(pickCity)}">${refs.has(pickCity) ? "✓ " : ""}Весь город</button>
            <button type="button" class="btn btn-ghost btn-sm" id="clearAreas">Очистить всё</button>
          </div>
          <div class="chips" id="groupChips">${m.groups.filter((g) => g.city === pickCity).map((g) =>
            `<button type="button" class="chip" data-g="${esc(g.id)}" title="${esc(g.name)}" aria-pressed="${refs.has(g.id)}" ${refs.has(pickCity) ? "disabled" : ""}>${esc(g.short)}</button>`).join("")}</div>
          <select class="inp" id="areaAdd" style="margin-top:12px" ${refs.has(pickCity) ? "disabled" : ""}>
            <option value="">+ Добавить район…</option>
            ${m.areas.filter((a) => a.city === pickCity).map((a) => {
              const covered = refs.has(a.id) || (a.group && refs.has(a.group));
              const st = (metroOf[a.id] ?? []).slice(0, 3).join(", ");
              return `<option value="${esc(a.id)}" ${covered ? "disabled" : ""}>${esc(a.name)}${st ? ` (м. ${esc(st)})` : ""}${a.group && refs.has(a.group) ? " — округ выбран" : ""}</option>`;
            }).join("")}
          </select>
          <div class="chips" id="areaChips" style="margin-top:12px">${[...refs].map((r) =>
            `<button type="button" class="chip chip-x" data-rm="${esc(r)}">${esc(refName(r))} ×</button>`).join("")}</div>
        </div>

        <div class="box">
          <h2>Услуги и цены *</h2>
          <p class="hint">Укажите цену за единицу. Пустое поле — эту услугу не оказываете</p>
          <table class="prices-edit"><tbody>
            ${m.services.map((s, i) => `${m.sites?.length > 1 && s.site !== m.services[i - 1]?.site ? `<tr class="site-grp"><th colspan="3">${esc(m.sites.find((x) => x.id === s.site)?.name || s.site)}</th></tr>` : ""}${s.group && (s.group !== m.services[i - 1]?.group || s.site !== m.services[i - 1]?.site) ? `<tr class="grp"><th colspan="3">${esc(s.group)}</th></tr>` : ""}<tr class="${c.prices[s.key] ? "on" : ""}">
              <td>${esc(s.name)}</td>
              <td style="text-align:right"><input name="price_${esc(s.key)}" inputmode="numeric" value="${esc(c.prices[s.key] ?? "")}" placeholder="—"></td>
              <td class="unit">₽ / ${esc(s.unit)}</td></tr>`).join("")}
          </tbody></table>
        </div>

        <div id="msg"></div>
        <div class="savebar row row-between">
          <div class="row">
            <button type="submit" class="btn" id="save">${c.id ? "Сохранить" : "Создать визитку"}</button>
            ${c.id && c.slug ? `<a class="btn btn-ghost" href="/m/${esc(c.slug)}/" target="_blank">Открыть на сайте ↗</a>` : ""}
          </div>
          ${isAdmin && c.id ? `<button type="button" class="btn btn-danger" id="del">Удалить визитку</button>` : ""}
        </div>
        ${c.updatedAt ? `<p class="hint">Изменено: ${esc(c.updatedAt)} UTC${c.updatedBy ? ` · ${esc(c.updatedBy.startsWith("owner") ? "владелец" : c.updatedBy === "admin" ? "администратор" : c.updatedBy)}` : ""}</p>` : ""}
      </form>`;
      bind();
    }

    function photoHtml() {
      return c.photo
        ? `<img class="avatar" src="${esc(c.photo)}" alt="">`
        : `<div class="avatar" style="background:#adb5bd">${esc(initials(c.name))}</div>`;
    }

    function collect() {
      const f = el.querySelector("form");
      const v = (n) => f.elements[n]?.value ?? "";
      return {
        name: v("name"), phone: v("phone"), telegram: v("telegram"), experience: v("experience"), about: v("about"),
        whatsapp: f.elements.whatsapp.checked,
        published: isAdmin ? f.elements.published.checked : c.published,
        areas: [...refs],
        prices: Object.fromEntries(m.services.map((s) => [s.key, v("price_" + s.key).trim()])),
      };
    }

    function show(target, kind, html) { el.querySelector(target).innerHTML = html ? `<div class="alert alert-${kind}">${html}</div>` : ""; }

    function rerenderKeep() {
      const draft = collect();
      Object.assign(c, draft, { prices: Object.fromEntries(Object.entries(draft.prices).filter(([, x]) => x !== "")) });
      render();
    }

    function setAreas(next) { refs = next; dirty = true; rerenderKeep(); }

    function bind() {
      const f = el.querySelector("form");
      f.addEventListener("input", (e) => { if (e.target.type !== "file") dirty = true; });
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = el.querySelector("#save");
        btn.disabled = true;
        show("#msg", "", "");
        const wait = toast.info("Сохраняю…");
        try {
          const saved = c.id ? await api("PUT", `/api/contractors/${c.id}`, collect()) : await api("POST", "/api/contractors", collect());
          const created = !c.id;
          c = saved; refs = new Set(c.areas); dirty = false;
          render();
          wait.update(created ? "Визитка создана. Теперь можно добавить фото." : `Сохранено, страница на сайте обновлена. <a href="/m/${esc(c.slug)}/" target="_blank">Посмотреть</a>`, { html: true });
          (created ? opts.onCreated : opts.onSaved)?.(c);
        } catch (err) {
          btn.disabled = false;
          const list = err.data?.errors;
          wait.update(list ? "Не сохранено: проверьте поля формы" : `Не сохранено: ${err.message}`, { type: "error" });
          if (list) show("#msg", "error", `Исправьте и сохраните ещё раз:<ul>${list.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`);
        }
      });

      el.querySelector("#cityPick").addEventListener("click", (e) => {
        const id = e.target.closest("[data-city]")?.dataset.city;
        if (id && id !== pickCity) { pickCity = id; rerenderKeep(); }
      });
      el.querySelector("#allCity").addEventListener("click", () => {
        const next = new Set(refs);
        if (next.has(pickCity)) next.delete(pickCity);
        else { [...next].filter((r) => cityOf(r) === pickCity).forEach((r) => next.delete(r)); next.add(pickCity); }
        setAreas(next);
      });
      el.querySelector("#groupChips").addEventListener("click", (e) => {
        const g = e.target.closest("[data-g]")?.dataset.g;
        if (!g) return;
        const next = new Set(refs);
        if (next.has(g)) next.delete(g);
        else { next.add(g); groupAreas[g].forEach((id) => next.delete(id)); }
        setAreas(next);
      });
      el.querySelector("#areaAdd").addEventListener("change", (e) => {
        if (e.target.value) setAreas(new Set([...refs, e.target.value]));
      });
      el.querySelector("#areaChips").addEventListener("click", (e) => {
        const r = e.target.closest("[data-rm]")?.dataset.rm;
        if (r) { const next = new Set(refs); next.delete(r); setAreas(next); }
      });
      el.querySelector("#clearAreas").addEventListener("click", () => setAreas(new Set()));

      el.querySelectorAll(".prices-edit input").forEach((inp) =>
        inp.addEventListener("input", () => inp.closest("tr").classList.toggle("on", inp.value.trim() !== "")));

      el.querySelector("#photoFile")?.addEventListener("change", async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (dirty && !confirm("Есть несохранённые изменения в форме. Загрузить фото и сбросить их?")) { e.target.value = ""; return; }
        const wait = toast.info("Загружаю фото…");
        try {
          const dataUrl = await resizePhoto(file);
          c = await api("POST", `/api/contractors/${c.id}/photo`, { dataUrl });
          refs = new Set(c.areas); dirty = false;
          render();
          wait.update("Фото обновлено");
          opts.onSaved?.(c);
        } catch (err) { wait.update(`Фото не загружено: ${err.message}`, { type: "error" }); e.target.value = ""; }
      });
      el.querySelector("#photoDel")?.addEventListener("click", async () => {
        if (!confirm("Удалить фото?")) return;
        if (dirty && !confirm("Есть несохранённые изменения в форме. Сбросить их?")) return;
        try {
          c = await api("DELETE", `/api/contractors/${c.id}/photo`);
          refs = new Set(c.areas); dirty = false;
          render();
          toast("Фото удалено");
          opts.onSaved?.(c);
        } catch (err) { toast.error(`Фото не удалено: ${err.message}`); }
      });
      el.querySelector("#del")?.addEventListener("click", async () => {
        if (!confirm(`Удалить визитку «${c.name}» насовсем?`)) return;
        try { await api("DELETE", `/api/contractors/${c.id}`); dirty = false; toast(`Визитка «${c.name}» удалена`); opts.onDeleted?.(); }
        catch (err) { toast.error(`Не удалено: ${err.message}`); }
      });
    }

    render();
    return { isDirty: () => dirty };
  }

  addEventListener("beforeunload", (e) => { if (window.__editorDirty?.()) { e.preventDefault(); e.returnValue = ""; } });

  return { api, mount, esc, meta, toast };
})();

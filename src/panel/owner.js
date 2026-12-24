// Кабинет владельца: подтверждение номера по СМС (пока имитация) → редактирование своей визитки.
(() => {
  const { api, mount, esc } = window.Editor;
  const app = document.getElementById("app");
  const params = new URLSearchParams(location.search);
  const wantedId = params.get("id") ? Number(params.get("id")) : null;
  let editor = null;
  window.__editorDirty = () => editor?.isDirty();

  async function start() {
    const me = await api("GET", "/api/me");
    if (!me.owner) return wantedId ? confirmCardView(me) : phoneView(me);

    const mine = me.owner.contractors;
    if (wantedId && !mine.some((c) => c.id === wantedId)) return foreignView(me);
    const id = wantedId ?? (mine.length === 1 ? mine[0].id : null);
    if (id) return editView(me, id);
    chooseView(me);
  }

  const testNote = (me) => me.masterCodeEnabled
    ? `<div class="alert alert-info">Тестовый режим: СМС не отправляются по-настоящему. Код виден администратору в журнале СМС; также работает временный мастер-код.</div>`
    : "";

  // Шаг 1а: пришли со страницы мастера — номер известен
  async function confirmCardView(me) {
    let card;
    try { card = await api("GET", `/api/public/contractors/${wantedId}`); }
    catch (e) { return phoneView(me, e.message); }
    app.innerHTML = `
      <div class="box box-narrow stack">
        <h1>Редактирование визитки</h1>
        <p>Чтобы изменить визитку <b>${esc(card.name)}</b>, подтвердите, что номер принадлежит вам.</p>
        <p>Отправим СМС с кодом на <b>${esc(card.phone)}</b></p>
        ${testNote(me)}
        <div id="err"></div>
        <button class="btn" id="send">Получить код</button>
        <p class="hint">Номер сменился? Напишите администратору каталога.</p>
      </div>`;
    app.querySelector("#send").addEventListener("click", () => sendCode(me, { contractorId: wantedId }, app.querySelector("#err"), app.querySelector("#send")));
  }

  // Шаг 1б: зашли напрямую — спрашиваем номер
  function phoneView(me, error = "") {
    app.innerHTML = `
      <div class="box box-narrow">
        <h1>Вход для мастеров</h1>
        <form class="stack" id="f">
          <p>Введите номер телефона, указанный в вашей визитке. Пришлём СМС с кодом.</p>
          <label class="f">Телефон<input name="phone" inputmode="tel" autocomplete="tel" placeholder="+7 900 123-45-67" autofocus required></label>
          ${testNote(me)}
          <div id="err">${error ? `<div class="alert alert-error">${esc(error)}</div>` : ""}</div>
          <button class="btn" id="send">Получить код</button>
        </form>
      </div>`;
    app.querySelector("#f").addEventListener("submit", (e) => {
      e.preventDefault();
      sendCode(me, { phone: e.target.phone.value }, app.querySelector("#err"), app.querySelector("#send"));
    });
  }

  async function sendCode(me, who, errEl, btn) {
    btn.disabled = true;
    errEl.innerHTML = "";
    try {
      const r = await api("POST", "/api/otp/send", who);
      codeView(me, who, r.phone, r.retryAfter);
    } catch (e) {
      // код уже отправляли недавно — всё равно даём ввести его
      if (e.status === 429 && e.data?.retryAfter) return codeView(me, who, null, e.data.retryAfter, e.message);
      btn.disabled = false;
      errEl.innerHTML = `<div class="alert alert-error">${esc(e.message)}</div>`;
    }
  }

  // Шаг 2: ввод кода
  function codeView(me, who, maskedPhone, retryAfter, note = "") {
    app.innerHTML = `
      <div class="box box-narrow">
        <h1>Введите код из СМС</h1>
        <form class="stack" id="f">
          <p>${maskedPhone ? `Код отправлен на <b>${esc(maskedPhone)}</b>.` : esc(note)} Он действует 5 минут.</p>
          <input class="inp code-input" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="4" pattern="\\d{4}" autofocus required>
          ${testNote(me)}
          <div id="err"></div>
          <button class="btn">Подтвердить</button>
          <button type="button" class="btn btn-ghost" id="resend" disabled></button>
        </form>
      </div>`;
    const resend = app.querySelector("#resend");
    let left = retryAfter;
    const tick = () => {
      resend.textContent = left > 0 ? `Отправить ещё раз через ${left} с` : "Отправить код ещё раз";
      resend.disabled = left > 0;
      if (left-- > 0) timer = setTimeout(tick, 1000);
    };
    let timer; tick();
    resend.addEventListener("click", () => { clearTimeout(timer); sendCode(me, who, app.querySelector("#err"), resend); });

    const f = app.querySelector("#f");
    f.code.addEventListener("input", () => {
      f.code.value = f.code.value.replace(/\D/g, "").slice(0, 4);
      if (f.code.value.length === 4) f.requestSubmit();
    });
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("POST", "/api/otp/verify", { ...who, code: f.code.value });
        clearTimeout(timer);
        start();
      } catch (err) {
        app.querySelector("#err").innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
        f.code.select();
      }
    });
  }

  function header(me) {
    return `<div class="row row-between" style="margin-bottom:16px">
      <span class="muted">Вы вошли по номеру ${esc(me.owner.phone)}</span>
      <button class="btn btn-ghost btn-sm" id="logout">Выйти</button>
    </div>`;
  }
  function bindLogout() {
    app.querySelector("#logout")?.addEventListener("click", async () => {
      if (editor?.isDirty() && !confirm("Есть несохранённые изменения. Выйти без сохранения?")) return;
      editor = null;
      await api("POST", "/api/logout", { kind: "owner" });
      start();
    });
  }

  function foreignView(me) {
    app.innerHTML = `${header(me)}
      <div class="box box-narrow stack">
        <h1>Это не ваша визитка</h1>
        <p>Эта визитка привязана к другому номеру телефона. Выйдите и войдите с номером, который указан в ней.</p>
        ${me.owner.contractors.length ? `<p>Ваши визитки: ${me.owner.contractors.map((c) => `<a href="?id=${c.id}">${esc(c.name)}</a>`).join(", ")}</p>` : ""}
      </div>`;
    bindLogout();
  }

  function chooseView(me) {
    app.innerHTML = `${header(me)}
      <div class="box box-narrow stack">
        <h1>Ваши визитки</h1>
        ${me.owner.contractors.map((c) => `<a class="btn btn-ghost" href="?id=${c.id}">${esc(c.name)}</a>`).join("") || "<p>С этим номером визиток нет.</p>"}
      </div>`;
    bindLogout();
  }

  async function editView(me, id) {
    if (!wantedId) history.replaceState(null, "", `?id=${id}`);
    app.innerHTML = `${header(me)}<h1>Моя визитка</h1><div id="ed"></div>`;
    bindLogout();
    try { editor = await mount(app.querySelector("#ed"), { id, mode: "owner" }); }
    catch (e) { app.querySelector("#ed").innerHTML = `<div class="alert alert-error">${esc(e.message)}</div>`; }
  }

  start().catch((e) => { app.innerHTML = `<div class="alert alert-error">${esc(e.message)}</div>`; });
})();

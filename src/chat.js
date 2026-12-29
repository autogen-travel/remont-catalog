// ИИ-консультант (главная и контентные страницы): переписка, потоковый ответ, подсказки-кнопки, карточки мастеров.
(() => {
  const box = document.getElementById("consult");
  if (!box) return;
  const log = document.getElementById("consultLog");
  const form = document.getElementById("consultForm");
  const input = document.getElementById("consultInput");
  const sendBtn = document.getElementById("consultSend");
  const resetBtn = document.getElementById("consultReset");
  const KEY = "consult_token";
  // На контентных страницах приветствие, подсказки и тема страницы задаются data-атрибутами блока
  const GREETING = box.dataset.greeting || "Здравствуйте! Я помогу подобрать штукатура или маляра. Расскажите своими словами, что нужно сделать и в каком городе — термины знать не обязательно.";
  const STARTERS = box.dataset.starters ? JSON.parse(box.dataset.starters) : ["Выровнять стены", "Подготовить стены под покраску", "Поклеить обои", "Штукатурка в ванной", "Декоративная штукатурка"];
  const CONTEXT = box.dataset.context || "";
  // город, выбранный на сайте, — консультанту, чтобы не переспрашивал
  const CITY_IN = { msk: "Москва", spb: "Санкт-Петербург", nn: "Нижний Новгород", kzn: "Казань" };
  const contextNow = () => {
    let city = "";
    try { city = CITY_IN[localStorage.getItem("city")] || ""; } catch {}
    return [CONTEXT, city && `город, выбранный на сайте: ${city}`].filter(Boolean).join("; ");
  };
  let token = localStorage.getItem(KEY);
  let busy = false;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rub = (n) => new Intl.NumberFormat("ru-RU").format(n) + " ₽";
  const hue = (id) => ([...String(id)].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) * 47) % 360; // как в каталоге
  const initials = (n) => n.replace(/[^\p{L}\s]/gu, " ").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

  // Подсказки-кнопки: модель пишет их в конце сообщения как [[Да|Нет|Не знаю]]
  const QUICK_RE = /\[\[([^\]]*)\]\]\s*$/;
  function splitQuick(text) {
    const m = QUICK_RE.exec(text);
    const options = m ? m[1].split("|").map((x) => x.trim()).filter(Boolean).slice(0, 4) : [];
    let body = m ? text.slice(0, m.index) : text;
    body = body.replace(/\[\[[^\]]*$/, ""); // пока идёт поток — прячем недописанные [[…
    return { body: body.trim(), options };
  }

  // Мини-разметка: абзацы, списки «- », **жирный**
  function md(text) {
    const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
    return text.split(/\n{2,}/).map((para) => {
      const lines = para.split("\n");
      if (lines.every((l) => /^\s*[-•]\s+/.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-•]\s+/, ""))}</li>`).join("")}</ul>`;
      return `<p>${lines.map(inline).join("<br>")}</p>`;
    }).join("");
  }

  const scroll = () => { log.scrollTop = log.scrollHeight; };
  function add(cls, html) {
    const el = document.createElement("div");
    el.className = cls;
    el.innerHTML = html;
    log.append(el);
    scroll();
    return el;
  }
  const removeQuick = () => log.querySelectorAll(".quick").forEach((q) => q.remove());

  function quick(options) {
    if (!options.length) return;
    const el = add("quick", options.map((o) => `<button type="button" class="chip">${esc(o)}</button>`).join(""));
    el.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && !busy) send(b.textContent); });
  }

  function recsHtml(cards) {
    return cards.map((c) => `
      <article class="rec">
        <div class="rec-head">
          ${c.photo ? `<img class="avatar" src="${esc(c.photo)}" alt="" loading="lazy">` : `<div class="avatar" style="background:hsl(${hue(c.id)} 55% 48%)">${esc(initials(c.name))}</div>`}
          <div><div class="rec-name">${esc(c.name)}</div>${c.experience ? `<div class="muted small">опыт ${c.experience} ${c.experience % 10 === 1 && c.experience % 100 !== 11 ? "год" : [2, 3, 4].includes(c.experience % 10) && ![12, 13, 14].includes(c.experience % 100) ? "года" : "лет"}</div>` : ""}</div>
        </div>
        <p class="rec-why">${esc(c.why)}</p>
        ${c.prices.length ? `<ul class="rec-prices">${c.prices.map((p) => `<li>${esc(p.name)}: от ${rub(p.price)} / ${esc(p.unit)}</li>`).join("")}</ul>` : ""}
        <a class="btn btn-ghost" href="${esc(c.url)}" target="_blank" rel="noopener">Открыть визитку</a>
      </article>`).join("");
  }

  function botMessage(text) {
    const { body, options } = splitQuick(text);
    if (body) add("msg msg-bot", md(body));
    return options;
  }

  function greet() {
    log.innerHTML = "";
    add("msg msg-bot", md(GREETING));
    quick(STARTERS);
  }

  async function restore() {
    if (!token) return greet();
    try {
      const res = await fetch("/api/chat/history", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "fetch" },
        body: JSON.stringify({ token }),
      });
      if (!res.ok) throw new Error();
      const { messages } = await res.json();
      if (!messages.length) return greet();
      log.innerHTML = "";
      add("msg msg-bot", md(GREETING));
      let options = [];
      for (const m of messages) {
        if (m.role === "user") add("msg msg-user", esc(m.text));
        else if (m.role === "assistant") options = botMessage(m.text);
        else if (m.role === "recs" && m.cards.length) add("recs", recsHtml(m.cards));
      }
      if (messages.at(-1).role !== "user") quick(options);
      resetBtn.hidden = false;
    } catch {
      token = null; localStorage.removeItem(KEY); greet();
    }
  }

  async function send(text) {
    text = text.trim();
    if (!text || busy) return;
    busy = true; sendBtn.disabled = true;
    removeQuick();
    add("msg msg-user", esc(text));
    input.value = ""; autosize();
    resetBtn.hidden = false;

    let bubble = add("msg msg-bot", `<span class="typing" aria-label="Консультант печатает"><i></i><i></i><i></i></span>`);
    let raw = "", status = null, options = [];
    const render = () => {
      const { body, options: o } = splitQuick(raw);
      options = o;
      if (body) bubble.innerHTML = md(body);
      if (status) bubble.insertAdjacentHTML("beforeend", `<div class="msg-status">${esc(status)}</div>`);
      scroll();
    };
    const fail = (message) => {
      if (!splitQuick(raw).body) bubble.remove();
      add("msg msg-error", esc(message));
    };

    try {
      const res = await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "fetch" },
        body: JSON.stringify({ token, text, ...(contextNow() && { context: contextNow() }) }),
      });
      if (!res.ok || !res.headers.get("content-type")?.includes("event-stream")) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Консультант не отвечает. Попробуйте ещё раз");
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "", finished = false;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (!line.startsWith("data: ")) continue;
          const ev = JSON.parse(line.slice(6));
          if (ev.type === "chat") { token = ev.token; localStorage.setItem(KEY, token); }
          else if (ev.type === "text") { raw += ev.text; render(); }
          else if (ev.type === "status") { status = ev.text; render(); }
          else if (ev.type === "break") { status = null; if (raw && !raw.endsWith("\n\n")) raw += "\n\n"; render(); }
          else if (ev.type === "recs") {
            if (!splitQuick(raw).body) bubble.remove(); else { status = null; render(); }
            add("recs", recsHtml(ev.cards));
            raw = ""; status = null;
            bubble = add("msg msg-bot", `<span class="typing"><i></i><i></i><i></i></span>`);
          }
          else if (ev.type === "error") { fail(ev.message); finished = true; }
          else if (ev.type === "done") finished = true;
        }
      }
      if (!finished) fail("Связь прервалась. Попробуйте отправить сообщение ещё раз");
      else if (!splitQuick(raw).body && bubble.isConnected && bubble.querySelector(".typing")) bubble.remove();
      else { status = null; render(); quick(options); }
    } catch (e) {
      fail(e.message || "Консультант не отвечает. Попробуйте ещё раз");
    } finally {
      busy = false; sendBtn.disabled = false;
      input.focus({ preventScroll: true });
    }
  }

  function autosize() {
    if (box.hidden) return;
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight + 2, 160) + "px";
    input.classList.toggle("scroll", input.scrollHeight > 160);
  }
  input.addEventListener("input", autosize);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); }
  });
  form.addEventListener("submit", (e) => { e.preventDefault(); send(input.value); });
  resetBtn.addEventListener("click", () => {
    if (busy || !confirm("Начать новый разговор? Текущий останется у нас как заявка.")) return;
    token = null; localStorage.removeItem(KEY); resetBtn.hidden = true; greet();
  });

  // Запрос из калькулятора или врезки: «подобрать мастера под этот расчёт»
  let enabledState = false;
  window.addEventListener("consult:ask", (e) => {
    if (!enabledState) { location.href = box.dataset.catalog || "/"; return; }
    box.scrollIntoView({ behavior: "smooth", block: "start" });
    send(e.detail.text);
  });

  fetch("/api/chat/status").then((r) => r.ok ? r.json() : { enabled: false }).then(({ enabled }) => {
    if (!enabled) return;
    enabledState = true;
    document.getElementById("consultFallback")?.remove();
    box.hidden = false;
    autosize();
    restore();
  }).catch(() => {});
})();

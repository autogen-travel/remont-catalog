// Каталог: фильтры (город → район или метро, виды работ, поиск) и список карточек.
(() => {
  const { services, cities, groups, areas, metro, contractors } = window.CATALOG;
  const W = window.CATALOG.words || { one: "мастер", acc: "мастера", many: "мастеров" };
  const $ = (id) => document.getElementById(id);
  const by = (list, k = "id") => Object.fromEntries(list.map((x) => [x[k], x]));
  const serviceBy = by(services, "key"), areaBy = by(areas), groupBy = by(groups), cityBy = by(cities);
  const groupAreas = Object.fromEntries(groups.map((g) => [g.id, areas.filter((a) => a.group === g.id).map((a) => a.id)]));
  const cityAreas = Object.fromEntries(cities.map((c) => [c.id, new Set(areas.filter((a) => a.city === c.id).map((a) => a.id))]));
  // Станция в выборе и в ссылке — «m:Название» (названия в пределах города не повторяются)
  const metroOf = {}, metroIdx = {}; // район → станции; «город|ключ» → станция
  metro.forEach((m) => { m.key = "m:" + m.name; (metroOf[m.area] ??= []).push(m); metroIdx[m.city + "|" + m.key] = m; });
  const station = (id) => metroIdx[state.city + "|" + id];
  for (const c of contractors) c.coverSet = new Set(c.cover);

  const els = {
    cityTabs: $("cityTabs"), placeQ: $("placeQ"), placeList: $("placeList"), groupChips: $("groupChips"),
    selected: $("selectedAreas"), svc: document.querySelectorAll('input[name="svc"]'),
    q: $("q"), reset: $("reset"), list: $("list"), count: $("count"),
  };

  // selection — id районов, id округов (msk-tsao) и станции метро (m:Сокол)
  const state = { city: "", services: new Set(), selection: new Set(), q: "" };

  // ---------- helpers ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rub = (n) => n.toLocaleString("ru-RU") + " ₽";
  const plural = (n, one, few, many) => {
    const m10 = n % 10, m100 = n % 100;
    return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
  };
  const years = (n) => `${n} ${plural(n, "год", "года", "лет")}`;
  const tel = (p) => "tel:+" + p.replace(/\D/g, "");
  const norm = (s) => s.toLowerCase().replace(/ё/g, "е").trim();
  const dots = (cs) => cs.map((c) => `<i class="line" style="background:${esc(c)}"></i>`).join("");

  /** Конкретные районы, покрытые выбором */
  function selectedLeaves() {
    const out = new Set();
    for (const id of state.selection) {
      if (groupAreas[id]) groupAreas[id].forEach((x) => out.add(x));
      else if (station(id)) out.add(station(id).area);
      else out.add(id);
    }
    return out;
  }

  // ---------- фильтрация ----------
  const inCity = (c) => c.cover.some((id) => cityAreas[state.city]?.has(id));
  function passesPlaceAndText(c) {
    if (!inCity(c)) return false;
    const leaves = selectedLeaves();
    if (leaves.size && ![...leaves].some((id) => c.coverSet.has(id))) return false;
    const q = norm(state.q);
    return !q || norm(c.name + " " + c.about).includes(q);
  }
  const hasServices = (c, keys) => [...keys].every((k) => c.prices[k] != null);
  const filtered = () => contractors.filter((c) => passesPlaceAndText(c) && hasServices(c, state.services))
    .sort((a, b) => b.experience - a.experience);

  // ---------- карточки ----------
  function avatar(c) {
    return c.photo
      ? `<img class="avatar" src="${esc(c.photo)}" alt="" loading="lazy">`
      : `<div class="avatar" style="background:hsl(${c.avatarHue} 55% 48%)" aria-hidden="true">${esc(c.initials)}</div>`;
  }

  function card(c) {
    const leaves = selectedLeaves();
    const chosen = services.filter((x) => state.services.has(x.key));
    const rest = services.filter((x) => c.prices[x.key] != null && !state.services.has(x.key));
    const top = [...chosen, ...rest];
    const more = top.length - 4;
    const matched = leaves.size ? c.cover.filter((id) => leaves.has(id)).map((id) => areaBy[id].name) : [];
    const hit = matched.length
      ? `<span class="tag tag-hit">📍 ${esc(matched.slice(0, 3).join(", "))}${matched.length > 3 ? ` +${matched.length - 3}` : ""}</span>` : "";
    const where = c.where[state.city] ?? [];
    const tags = where.slice(0, 4).map((n) => `<span class="tag">${esc(n)}</span>`).join("")
      + (where.length > 4 ? `<span class="tag">+${where.length - 4}</span>` : "");

    return `
    <article class="card">
      <a class="card-head" href="m/${c.slug}/">
        ${avatar(c)}
        <div>
          <h2 class="card-name">${esc(c.name)}</h2>
          <div class="muted small">Опыт ${years(c.experience)}</div>
        </div>
      </a>
      <ul class="prices">
        ${top.slice(0, 4).map((x) => `<li class="${state.services.has(x.key) ? "active" : ""}"><span>${esc(x.name)}</span><b>${rub(c.prices[x.key])}/${esc(x.unit)}</b></li>`).join("")}
        ${more > 0 ? `<li class="muted">…и ещё ${more} ${plural(more, "услуга", "услуги", "услуг")}</li>` : ""}
      </ul>
      <div class="tags">${hit}${tags}</div>
      <div class="card-actions">
        <a class="btn" href="${tel(c.phone)}">📞 Позвонить</a>
        <a class="btn btn-ghost" href="m/${c.slug}/">Подробнее</a>
      </div>
    </article>`;
  }

  // ---------- город ----------
  function setCity(id) {
    if (!cityBy[id] || id === state.city) return;
    state.city = id;
    state.selection = new Set();
    els.placeQ.value = "";
    closeList();
    try { localStorage.setItem("city", id); } catch {}
    window.dispatchEvent(new CustomEvent("geo:changed", { detail: id }));
    render();
  }
  window.addEventListener("geo:select", (e) => setCity(e.detail));

  // ---------- район или метро: подсказки ----------
  let options = [], active = -1;
  function suggest() {
    const q = norm(els.placeQ.value);
    if (!q) return closeList();
    const city = state.city;
    const starts = (s) => norm(s).startsWith(q) ? 0 : norm(s).includes(q) ? 1 : -1;
    const found = [];
    for (const g of groups) if (g.city === city) { const r = Math.min(...[g.short, g.name].map(starts).filter((x) => x >= 0)); if (r < 9) found.push({ id: g.id, rank: r, html: `<b>${esc(g.short)}</b> <span class="muted">${esc(g.name)}</span>` }); }
    for (const a of areas) if (a.city === city) {
      const r = starts(a.name);
      if (r >= 0) {
        const st = (metroOf[a.id] ?? []).slice(0, 4).map((m) => m.name).join(", ");
        found.push({ id: a.id, rank: r, html: `${esc(a.name)}${st ? ` <span class="muted">· м. ${esc(st)}</span>` : ""}` });
      }
    }
    for (const m of metro) if (m.city === city) {
      const r = starts(m.name);
      if (r >= 0) found.push({ id: m.key, rank: r + 0.5, html: `${dots(m.colours)}м. ${esc(m.name)} <span class="muted">· ${esc(areaBy[m.area].name)}</span>` });
    }
    options = found.filter((o) => !state.selection.has(o.id)).sort((a, b) => a.rank - b.rank).slice(0, 12);
    active = options.length ? 0 : -1;
    els.placeList.innerHTML = options.length
      ? options.map((o, i) => `<li role="option" id="po${i}" data-i="${i}" aria-selected="${i === active}">${o.html}</li>`).join("")
      : `<li class="muted none">Ничего не нашлось в городе ${esc(cityBy[city].name)}</li>`;
    els.placeList.hidden = false;
    els.placeQ.setAttribute("aria-expanded", "true");
    els.placeQ.setAttribute("aria-activedescendant", active >= 0 ? "po0" : "");
  }
  function closeList() {
    els.placeList.hidden = true; options = []; active = -1;
    els.placeQ.setAttribute("aria-expanded", "false");
    els.placeQ.removeAttribute("aria-activedescendant");
  }
  function moveActive(d) {
    if (!options.length) return;
    active = (active + d + options.length) % options.length;
    els.placeList.querySelectorAll("li").forEach((li, i) => li.setAttribute("aria-selected", i === active));
    els.placeQ.setAttribute("aria-activedescendant", "po" + active);
    els.placeList.children[active]?.scrollIntoView({ block: "nearest" });
  }
  function pick(i) {
    const o = options[i];
    if (!o) return;
    add(o.id);
    els.placeQ.value = "";
    closeList();
    els.placeQ.focus();
  }

  function add(id) {
    const sel = state.selection;
    if (groupAreas[id]) groupAreas[id].forEach((x) => sel.delete(x)); // округ поглощает свои районы
    sel.add(id);
    render();
  }
  function remove(id) { state.selection.delete(id); render(); }

  function renderPlaces() {
    const gs = groups.filter((g) => g.city === state.city);
    els.groupChips.innerHTML = gs.map((g) =>
      `<button type="button" class="chip" data-group="${esc(g.id)}" title="${esc(g.name)}" aria-pressed="${state.selection.has(g.id)}">${esc(g.short)}</button>`).join("");
    els.groupChips.hidden = !gs.length;
    els.selected.innerHTML = [...state.selection].filter((id) => !groupBy[id]).map((id) => {
      const label = station(id) ? `${dots(station(id).colours)}м. ${esc(station(id).name)}` : esc(areaBy[id]?.name ?? id);
      return `<button type="button" class="chip chip-on" data-remove="${esc(id)}" aria-label="Убрать ${esc(station(id)?.name ?? areaBy[id]?.name ?? "")}">${label} ×</button>`;
    }).join("");
    els.cityTabs.querySelectorAll("[data-city]").forEach((b) => b.setAttribute("aria-checked", b.dataset.city === state.city));
  }

  // Сколько мастеров с каждой услугой при выбранном городе и районе
  function renderServiceCounts() {
    const base = contractors.filter(passesPlaceAndText);
    els.svc.forEach((box) => {
      box.checked = state.services.has(box.value);
      const n = base.filter((c) => hasServices(c, new Set([...state.services, box.value]))).length;
      const cnt = document.querySelector(`[data-cnt="${box.value}"]`);
      if (cnt) cnt.textContent = n ? String(n) : "";
      box.closest(".check").classList.toggle("is-empty", !n && !box.checked);
    });
  }

  // ---------- URL (подборкой можно поделиться ссылкой) ----------
  function readUrl() {
    const p = new URLSearchParams(location.hash.slice(1));
    let saved = "";
    try { saved = localStorage.getItem("city") || ""; } catch {}
    const withMasters = cities.find((c) => contractors.some((x) => x.cover.some((id) => cityAreas[c.id].has(id))));
    state.city = [p.get("c"), saved].find((x) => cityBy[x]) ?? withMasters?.id ?? cities[0].id;
    state.services = new Set((p.get("s") || "").split(",").filter((k) => serviceBy[k]));
    state.selection = new Set((p.get("d") || "").split(",").filter((id) =>
      (areaBy[id]?.city ?? groupBy[id]?.city ?? station(id)?.city) === state.city));
    state.q = p.get("q") || "";
  }
  function writeUrl() {
    const p = new URLSearchParams();
    p.set("c", state.city);
    if (state.selection.size) p.set("d", [...state.selection].join(","));
    if (state.services.size) p.set("s", [...state.services].join(","));
    if (state.q) p.set("q", state.q);
    history.replaceState(null, "", "#" + p.toString());
  }

  // ---------- render ----------
  function render() {
    const items = filtered();
    const cityName = cityBy[state.city].name;
    const anyInCity = contractors.some(inCity);
    els.count.textContent = items.length
      ? `Найдено: ${items.length} ${plural(items.length, W.one, W.acc, W.many)}`
      : "";
    els.list.innerHTML = items.length
      ? items.map(card).join("")
      : anyInCity
        ? `<div class="empty">Под эти условия никого не нашлось.<br>Попробуйте соседние районы или уберите часть видов работ.</div>`
        : `<div class="empty">В городе ${esc(cityName)} ${W.many} пока нет — каталог наполняется.<br>Опишите задачу консультанту выше — он подскажет, что делать.</div>`;
    renderPlaces();
    renderServiceCounts();
    els.q.value = state.q;
    writeUrl();
  }

  // ---------- events ----------
  els.cityTabs.addEventListener("click", (e) => { const b = e.target.closest("[data-city]"); if (b) setCity(b.dataset.city); });
  els.cityTabs.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    const ids = cities.map((c) => c.id);
    const next = ids[(ids.indexOf(state.city) + (e.key === "ArrowRight" ? 1 : -1) + ids.length) % ids.length];
    setCity(next);
    els.cityTabs.querySelector(`[data-city="${next}"]`).focus();
  });
  els.placeQ.addEventListener("input", suggest);
  els.placeQ.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); if (els.placeList.hidden) suggest(); else moveActive(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); moveActive(-1); }
    else if (e.key === "Enter") { if (active >= 0) { e.preventDefault(); pick(active); } }
    else if (e.key === "Escape") closeList();
  });
  els.placeQ.addEventListener("blur", () => setTimeout(closeList, 150));
  els.placeList.addEventListener("mousedown", (e) => { const li = e.target.closest("[data-i]"); if (li) { e.preventDefault(); pick(+li.dataset.i); } });
  els.groupChips.addEventListener("click", (e) => {
    const b = e.target.closest("[data-group]");
    if (!b) return;
    state.selection.has(b.dataset.group) ? remove(b.dataset.group) : add(b.dataset.group);
  });
  els.selected.addEventListener("click", (e) => { const b = e.target.closest("[data-remove]"); if (b) remove(b.dataset.remove); });
  els.svc.forEach((box) => box.addEventListener("change", () => {
    box.checked ? state.services.add(box.value) : state.services.delete(box.value);
    render();
  }));
  els.q.addEventListener("input", () => { state.q = els.q.value; render(); });
  els.reset.addEventListener("click", () => {
    Object.assign(state, { services: new Set(), selection: new Set(), q: "" });
    els.placeQ.value = "";
    render();
  });

  readUrl(); render();
})();

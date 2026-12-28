// Каталог: фильтры, карта, список карточек.
(() => {
  const { services, groups, areas, contractors } = window.CATALOG;
  const $ = (id) => document.getElementById(id);
  const serviceBy = Object.fromEntries(services.map((s) => [s.key, s]));
  const areaBy = Object.fromEntries(areas.map((a) => [a.id, a]));
  const groupBy = Object.fromEntries(groups.map((g) => [g.id, g]));
  const groupAreas = Object.fromEntries(groups.map((g) => [g.id, areas.filter((a) => a.group === g.id).map((a) => a.id)]));
  for (const c of contractors) c.coverSet = new Set(c.cover);

  const els = {
    q: $("q"), service: $("service"), price: $("price"), priceField: $("priceField"), priceValue: $("priceValue"),
    areaPick: $("areaPick"), groupChips: $("groupChips"), selected: $("selectedAreas"),
    sort: $("sort"), reset: $("reset"), list: $("list"), count: $("count"),
    mapEl: $("map"), mapToggle: $("mapToggle"),
  };

  // selection — id районов/городов и/или id групп (ЦАО, МО…)
  const state = { q: "", service: "", maxPrice: null, selection: new Set(), sort: "experience" };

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

  /** Все конкретные районы, покрытые текущим выбором */
  function selectedLeaves() {
    const out = new Set();
    for (const id of state.selection) (groupAreas[id] ?? [id]).forEach((x) => out.add(x));
    return out;
  }

  // ---------- фильтрация ----------
  function passesBase(c) {
    const q = state.q.trim().toLowerCase();
    if (q && !(c.name + " " + c.about).toLowerCase().includes(q)) return false;
    if (state.service) {
      const p = c.prices[state.service];
      if (p == null) return false;
      if (state.maxPrice != null && p > state.maxPrice) return false;
    }
    return true;
  }

  function filtered() {
    const leaves = selectedLeaves();
    const res = contractors.filter((c) => passesBase(c) && (!leaves.size || [...leaves].some((id) => c.coverSet.has(id))));
    const minPrice = (c) => state.service ? c.prices[state.service] : Math.min(...Object.values(c.prices));
    const sorters = {
      experience: (a, b) => b.experience - a.experience,
      price: (a, b) => minPrice(a) - minPrice(b),
      name: (a, b) => a.name.localeCompare(b.name, "ru"),
    };
    return res.sort(sorters[state.sort] ?? sorters.experience);
  }

  // ---------- карточки ----------
  function avatar(c) {
    return c.photo
      ? `<img class="avatar" src="${esc(c.photo)}" alt="" loading="lazy">`
      : `<div class="avatar" style="background:hsl(${c.avatarHue} 55% 48%)" aria-hidden="true">${esc(c.initials)}</div>`;
  }

  function card(c) {
    const leaves = selectedLeaves();
    const s = state.service && serviceBy[state.service];
    const shown = services.filter((x) => c.prices[x.key]);
    const top = s ? [s, ...shown.filter((x) => x !== s)] : shown;
    const more = top.length - 4;
    // районы: сначала совпавшие с фильтром
    const matched = leaves.size ? c.cover.filter((id) => leaves.has(id)).map((id) => areaBy[id].name) : [];
    const areaText = matched.length
      ? `<span class="tag tag-hit">📍 ${esc(matched.slice(0, 3).join(", "))}${matched.length > 3 ? ` +${matched.length - 3}` : ""}</span>`
      : "";
    const summary = c.summary.slice(0, 4).map((n) => `<span class="tag">${esc(n)}</span>`).join("")
      + (c.summary.length > 4 ? `<span class="tag">+${c.summary.length - 4}</span>` : "");

    return `
    <article class="card">
      <a class="card-head" href="m/${c.slug}/">
        ${avatar(c)}
        <div>
          <h2 class="card-name">${esc(c.name)}</h2>
          <div class="muted small">Опыт ${years(c.experience)}</div>
        </div>
      </a>
      ${s ? `<div class="highlight">${esc(s.name)}: ${rub(c.prices[s.key])} / ${esc(s.unit)}</div>` : ""}
      <ul class="prices">
        ${top.slice(0, 4).map((x) => `<li class="${x === s ? "active" : ""}"><span>${esc(x.name)}</span><b>${rub(c.prices[x.key])}/${esc(x.unit)}</b></li>`).join("")}
        ${more > 0 ? `<li class="muted">…и ещё ${more} ${plural(more, "услуга", "услуги", "услуг")}</li>` : ""}
      </ul>
      <div class="tags">${areaText}${summary}</div>
      <div class="card-actions">
        <a class="btn" href="${tel(c.phone)}">📞 Позвонить</a>
        <a class="btn btn-ghost" href="m/${c.slug}/">Подробнее</a>
      </div>
    </article>`;
  }

  // ---------- карта ----------
  // Точка на каждый район/город, где есть подходящие мастера; число на точке — сколько их.
  // При отдалении точки группируются, на группе — число разных мастеров в этих районах.
  const amap = AreaMap.init(els.mapEl, {
    onClick: (id) => toggle(id),
    clusterLabel: (pts) => {
      const uniq = new Set(pts.flatMap((p) => p.masters));
      return {
        text: String(uniq.size),
        title: `${uniq.size} ${plural(uniq.size, "мастер", "мастера", "мастеров")} · ${pts.length} ${plural(pts.length, "район", "района", "районов")}`,
      };
    },
  });

  function updateMap() {
    if (!amap) return;
    const base = contractors.filter(passesBase);
    const leaves = selectedLeaves();
    const points = [];
    for (const a of areas) {
      const masters = base.filter((c) => c.coverSet.has(a.id)).map((c) => c.id);
      const selected = leaves.has(a.id);
      if (!masters.length && !selected) continue;
      const n = masters.length;
      points.push({
        id: a.id, name: a.name, group: a.group, center: a.center, masters, selected,
        muted: !n,
        text: String(n),
        title: `<b>${esc(a.name)}</b> · ${esc(a.group)}<br>${n ? `${n} ${plural(n, "мастер", "мастера", "мастеров")}` : "нет мастеров"}<br><span class="muted">${selected ? "нажмите, чтобы убрать из фильтра" : "нажмите, чтобы выбрать"}</span>`,
      });
    }
    amap.setPoints(points);
  }

  // Карта по умолчанию скрыта. Пока она скрыта, у неё нет размера, поэтому
  // при показе пересчитываем размер и заново вписываем выбранные районы.
  els.mapToggle.addEventListener("click", () => {
    const wrap = els.mapEl.parentElement;
    const hidden = wrap.classList.toggle("collapsed");
    els.mapToggle.textContent = hidden ? "Показать карту" : "Скрыть карту";
    els.mapToggle.setAttribute("aria-expanded", String(!hidden));
    if (hidden || !amap) return;
    amap.map.invalidateSize({ pan: false });
    const ids = [...selectedLeaves()];
    if (ids.length) amap.fit(ids, 11);
    else amap.map.setView([55.75, 37.62], 9);
  });

  // ---------- выбор районов ----------
  function toggle(id) {
    const sel = state.selection;
    const g = areaBy[id]?.group;
    if (g && sel.has(g)) {
      // клик по району внутри выбранного округа — снимаем только этот район
      sel.delete(g);
      groupAreas[g].forEach((x) => x !== id && sel.add(x));
    } else if (sel.has(id)) {
      sel.delete(id);
    } else {
      sel.add(id);
      // выбран округ — отдельные районы внутри него больше не нужны
      if (groupAreas[id]) groupAreas[id].forEach((x) => sel.delete(x));
      // выбраны все районы округа — сворачиваем в округ
      if (g && groupAreas[g].every((x) => sel.has(x))) { groupAreas[g].forEach((x) => sel.delete(x)); sel.add(g); }
    }
    render();
  }

  function renderSelection() {
    els.groupChips.querySelectorAll(".chip").forEach((b) => b.setAttribute("aria-pressed", state.selection.has(b.dataset.group)));
    els.selected.innerHTML = [...state.selection].filter((id) => areaBy[id]).map((id) =>
      `<button type="button" class="chip chip-on" data-remove="${esc(id)}">${esc(areaBy[id].name)} ×</button>`).join("");
  }

  // ---------- цена ----------
  function setupPrice() {
    if (!state.service) { els.priceField.hidden = true; state.maxPrice = null; return; }
    const ps = contractors.map((c) => c.prices[state.service]).filter(Boolean);
    const min = Math.min(...ps), max = Math.max(...ps);
    els.price.min = min; els.price.max = max;
    if (state.maxPrice == null || state.maxPrice > max || state.maxPrice < min) state.maxPrice = max;
    els.price.value = state.maxPrice;
    els.priceField.hidden = min === max;
    els.priceValue.textContent = `${rub(state.maxPrice)} / ${serviceBy[state.service].unit}`;
  }

  // ---------- URL (подборкой можно поделиться ссылкой) ----------
  function readUrl() {
    const p = new URLSearchParams(location.hash.slice(1));
    state.q = p.get("q") || "";
    state.service = serviceBy[p.get("s")] ? p.get("s") : "";
    state.maxPrice = p.get("p") ? +p.get("p") : null;
    state.selection = new Set((p.get("d") || "").split(",").filter((id) => areaBy[id] || groupBy[id]));
    state.sort = p.get("sort") || (state.service ? "price" : "experience");
  }
  function writeUrl() {
    const p = new URLSearchParams();
    if (state.q) p.set("q", state.q);
    if (state.service) p.set("s", state.service);
    if (state.service && state.maxPrice != null && state.maxPrice < +els.price.max) p.set("p", state.maxPrice);
    if (state.selection.size) p.set("d", [...state.selection].join(","));
    if (state.sort !== "experience") p.set("sort", state.sort);
    const h = p.toString();
    history.replaceState(null, "", h ? "#" + h : location.pathname);
  }

  function syncControls() {
    els.q.value = state.q;
    els.service.value = state.service;
    els.sort.value = state.sort;
    setupPrice();
  }

  // ---------- render ----------
  function render() {
    const items = filtered();
    els.count.textContent = items.length
      ? `Найдено: ${items.length} ${plural(items.length, "мастер", "мастера", "мастеров")}`
      : "";
    els.list.innerHTML = items.length
      ? items.map(card).join("")
      : `<div class="empty">Под эти условия никого не нашлось.<br>Попробуйте выбрать соседние районы или убрать ограничение по цене.</div>`;
    renderSelection();
    updateMap();
    writeUrl();
  }

  // ---------- events ----------
  els.q.addEventListener("input", () => { state.q = els.q.value; render(); });
  els.service.addEventListener("change", () => {
    state.service = els.service.value; state.maxPrice = null;
    state.sort = state.service ? "price" : "experience";
    syncControls(); render();
  });
  els.price.addEventListener("input", () => { state.maxPrice = +els.price.value; setupPrice(); render(); });
  els.sort.addEventListener("change", () => { state.sort = els.sort.value; render(); });
  els.areaPick.addEventListener("change", () => {
    const id = els.areaPick.value;
    if (id && !state.selection.has(id)) toggle(id);
    els.areaPick.value = "";
    if (id && amap) amap.fit([id], 13);
  });
  els.groupChips.addEventListener("click", (e) => {
    const b = e.target.closest("[data-group]");
    if (!b) return;
    toggle(b.dataset.group);
    if (state.selection.has(b.dataset.group)) amap?.fit(groupAreas[b.dataset.group]);
  });
  els.selected.addEventListener("click", (e) => {
    const b = e.target.closest("[data-remove]");
    if (b) toggle(b.dataset.remove);
  });
  els.reset.addEventListener("click", () => {
    Object.assign(state, { q: "", service: "", maxPrice: null, selection: new Set(), sort: "experience" });
    syncControls(); render();
    amap?.map.setView([55.75, 37.62], 9);
  });

  readUrl(); syncControls(); render();
})();

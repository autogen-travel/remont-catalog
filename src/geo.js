// Выбор города в шапке. Запоминается в браузере (тот же ключ «city», что у каталога).
// На гео-странице город задан самой страницей; выбор другого города ведёт на ту же услугу в новом городе (ссылки в меню).
// На остальных страницах выбор только подставляет город в тексты и ссылки — содержание статей не меняется.
(() => {
  const cities = window.GEO_CITIES || [];
  const byId = Object.fromEntries(cities.map((c) => [c.id, c]));
  const body = document.body;
  const btn = document.getElementById("geoBtn"), menu = document.getElementById("geoMenu"), nameEl = document.getElementById("geoName");
  if (!btn || !menu) return;
  const get = () => { try { return localStorage.getItem("city") || ""; } catch { return ""; } };
  const save = (id) => { try { localStorage.setItem("city", id); } catch {} };

  if (body.dataset.city) save(body.dataset.city);

  function apply(id) {
    const c = byId[id];
    nameEl.textContent = c ? c.name : "Город";
    menu.querySelectorAll("li").forEach((li) => li.setAttribute("aria-selected", String(li.dataset.id === id)));
    if (!c) return;
    document.querySelectorAll("[data-geo-in]").forEach((el) => { el.textContent = c.in; });
    // в списке городов (боковая колонка статьи) выбранный — первым и выделен
    document.querySelectorAll("[data-city-link]").forEach((a) => {
      a.classList.toggle("is-current", a.dataset.cityLink === id);
      if (a.dataset.cityLink === id) a.parentElement.prepend(a);
    });
  }
  apply(get());

  const open = (v) => { menu.hidden = !v; btn.setAttribute("aria-expanded", String(v)); };
  btn.addEventListener("click", (e) => { e.stopPropagation(); open(menu.hidden); });
  document.addEventListener("click", (e) => { if (!menu.contains(e.target)) open(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") open(false); });

  menu.addEventListener("click", (e) => {
    const li = e.target.closest("li[data-id]");
    if (!li) return;
    const id = li.dataset.id;
    save(id);
    // на гео-странице — переходим по ссылке (та же услуга в другом городе); в каталоге и статьях — остаёмся
    if (body.dataset.city) return;
    e.preventDefault();
    apply(id);
    open(false);
    window.dispatchEvent(new CustomEvent("geo:select", { detail: id }));
  });
  // каталог сам переключил город — синхронизируем шапку
  window.addEventListener("geo:changed", (e) => apply(e.detail));
})();

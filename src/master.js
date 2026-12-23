// Карта зоны работы на странице мастера.
(() => {
  const el = document.getElementById("masterMap");
  if (!el) return;
  const cover = new Set(window.MASTER_COVER);
  const m = AreaMap.init(el, { points: window.MASTER_POINTS });
  if (!m) return;
  m.restyle((id) => cover.has(id)
    ? { color: "#c2410c", weight: 1, fillColor: "#f97316", fillOpacity: 0.55 }
    : { color: "#adb5bd", weight: 0.5, fillColor: "#e9ecef", fillOpacity: 0.25 });
  const names = Object.fromEntries([
    ...(window.AREAS_GEO?.features ?? []).map((f) => [f.properties.id, f.properties.name]),
    ...window.MASTER_POINTS.map((p) => [p.id, p.name]),
  ]);
  m.tooltip((id) => names[id] + (cover.has(id) ? " — работает" : ""));
  m.fit([...cover]);
})();

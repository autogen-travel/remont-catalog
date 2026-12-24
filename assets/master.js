// Карта зоны работы на странице мастера: точки районов, где он работает.
(() => {
  const el = document.getElementById("masterMap");
  if (!el) return;
  const points = window.MASTER_POINTS;
  const plural = (n, one, few, many) => {
    const m10 = n % 10, m100 = n % 100;
    return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
  };
  const m = AreaMap.init(el, {
    clusterLabel: (pts) => ({
      text: String(pts.length),
      title: `${pts.length} ${plural(pts.length, "район", "района", "районов")}: ${pts.slice(0, 8).map((p) => p.name).join(", ")}${pts.length > 8 ? "…" : ""}`,
    }),
  });
  if (!m) return;
  m.setPoints(points);
  m.fit(points.map((p) => p.id), 11);
})();

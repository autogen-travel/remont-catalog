// Общий модуль карты (Leaflet): районы Москвы полигонами, города Подмосковья кружками.
window.AreaMap = (() => {
  const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  const CITY_RADIUS_M = 2800;

  /**
   * @param {HTMLElement} el
   * @param {{points: {id,name,center}[], onClick?: (id)=>void, scrollWheelZoom?: boolean}} opts
   */
  function init(el, opts) {
    if (!window.L) { el.innerHTML = '<p class="map-error">Карта не загрузилась</p>'; return null; }
    const map = L.map(el, { scrollWheelZoom: opts.scrollWheelZoom ?? false, zoomSnap: 0.25 })
      .setView([55.72, 37.62], 9.25);
    L.tileLayer(TILES, { attribution: ATTR, maxZoom: 18 }).addTo(map);

    const layers = new Map();
    const features = (window.AREAS_GEO?.features ?? []);

    L.geoJSON(features.filter((f) => f.properties.kind === "district"), {
      onEachFeature(f, layer) {
        layers.set(f.properties.id, layer);
        if (opts.onClick) layer.on("click", () => opts.onClick(f.properties.id));
      },
    }).addTo(map);

    // Границы округов — тонкими линиями поверх, без интерактива
    L.geoJSON(features.filter((f) => f.properties.kind === "okrug"), {
      style: { color: "#495057", weight: 1.6, fill: false, opacity: 0.55 },
      interactive: false,
    }).addTo(map);

    for (const p of opts.points ?? []) {
      const c = L.circle(p.center, { radius: CITY_RADIUS_M }).addTo(map);
      layers.set(p.id, c);
      if (opts.onClick) c.on("click", () => opts.onClick(p.id));
    }

    return {
      map,
      layers,
      /** style(id) → объект стиля Leaflet */
      restyle(style) { for (const [id, l] of layers) l.setStyle(style(id)); },
      tooltip(text) { for (const [id, l] of layers) l.bindTooltip(() => text(id), { sticky: true, direction: "top" }); },
      fit(ids, pad = 20) {
        const b = L.latLngBounds([]);
        for (const id of ids) { const l = layers.get(id); if (l) b.extend(l.getBounds()); }
        if (b.isValid()) map.fitBounds(b, { padding: [pad, pad], maxZoom: 12 });
      },
    };
  }

  return { init };
})();

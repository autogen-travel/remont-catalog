// Общий модуль карты: точка на каждый район/город, при отдалении точки собираются в группы
// (Leaflet + Leaflet.markercluster).
window.AreaMap = (() => {
  const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /**
   * @param {HTMLElement} el
   * @param {{onClick?: (id)=>void, label?: (point)=>string, clusterLabel?: (points)=>{text:string,title:string}}} opts
   */
  function init(el, opts = {}) {
    if (!window.L || !L.markerClusterGroup) { el.innerHTML = '<p class="map-error">Карта не загрузилась</p>'; return null; }
    const map = L.map(el, { scrollWheelZoom: false }).setView([55.75, 37.62], 9);
    L.tileLayer(TILES, { attribution: ATTR, maxZoom: 18 }).addTo(map);

    const cluster = L.markerClusterGroup({
      maxClusterRadius: 45,
      showCoverageOnHover: false,
      spiderfyOnMaxZoom: true,
      iconCreateFunction(c) {
        const pts = c.getAllChildMarkers().map((m) => m.options.point);
        const { text, title } = opts.clusterLabel?.(pts) ?? { text: String(pts.length), title: "" };
        const sel = pts.some((p) => p.selected);
        const size = text.length > 2 ? 46 : 40;
        return L.divIcon({
          html: `<span title="${esc(title)}">${esc(text)}</span>`,
          className: "pin-cluster" + (sel ? " is-selected" : ""),
          iconSize: [size, size],
        });
      },
    }).addTo(map);

    const markers = new Map();

    /** points: [{id, name, group, center, text?, title?, selected?, muted?}] */
    function setPoints(points) {
      cluster.clearLayers();
      markers.clear();
      const layers = points.map((p) => {
        const icon = L.divIcon({
          html: `<span>${esc(p.text ?? "")}</span>`,
          className: "pin" + (p.selected ? " is-selected" : "") + (p.muted ? " is-muted" : "") + (p.text ? "" : " pin-dot"),
          iconSize: p.text ? [30, 30] : [14, 14],
        });
        const m = L.marker(p.center, { icon, point: p, riseOnHover: true });
        m.bindTooltip(p.title ?? esc(p.name), { direction: "top", offset: [0, -12] });
        if (opts.onClick) m.on("click", () => opts.onClick(p.id));
        markers.set(p.id, m);
        return m;
      });
      cluster.addLayers(layers);
    }

    function fit(ids, maxZoom = 12) {
      const pts = ids.map((id) => markers.get(id)?.getLatLng()).filter(Boolean);
      if (pts.length === 1) map.setView(pts[0], Math.max(map.getZoom(), maxZoom));
      else if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom });
    }

    return { map, setPoints, fit };
  }

  return { init };
})();

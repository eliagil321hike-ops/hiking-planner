// Whole trails: search by name and select by clicking (D-087, owner 2026-12-20).
// A long trail (the Israel Trail, Kungsleden, national and regional trails) is found by name in the search box and
// can be clicked on the map; it is then drawn whole, in its own map colour, at every zoom – also zoomed far out,
// where the trail layer itself is hidden – until the next click somewhere else. No card (owner's choice).
// Data: data/trails/index.json (names, kind, length, bbox) and data/trails/<id>.json (the whole line), built with
// the OSM extract (fetch_osm_hiking.py write_trail_index). Trails loaded on demand abroad have no file: there the
// selection shows the parts of that trail already loaded on the map.

const FC = (features) => ({ type: 'FeatureCollection', features });
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function initTrailSelect(ctx, { base = 'data/trails/', fetchImpl = (...a) => fetch(...a) } = {}) {
  const { map } = ctx;
  let index = null, indexP = null, seq = 0;
  const geoms = new Map();
  ctx.results.trailSelected = null;

  function loadIndex() {
    indexP ??= fetchImpl(`${base}index.json`, { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : { trails: [] }))
      .then((j) => (index = j.trails ?? []))
      .catch(() => { indexP = null; return []; });
    return indexP;
  }

  function addLayers() {
    if (map.getSource('trail-selected')) return;
    map.addSource('trail-selected', { type: 'geojson', data: FC([]) });
    const before = map.getLayer('topo-hike-label') ? 'topo-hike-label' : undefined;   // above the trails, under routes
    const colour = map.getLayer('topo-hike-line') ? map.getPaintProperty('topo-hike-line', 'line-color') : '#8a5c9c';
    const w = (a, b, c) => ['interpolate', ['linear'], ['zoom'], 4, a, 10, b, 15, c];
    map.addLayer({ id: 'trail-selected-casing', type: 'line', source: 'trail-selected',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-opacity': 0.95, 'line-width': w(5, 8, 12) } }, before);
    map.addLayer({ id: 'trail-selected', type: 'line', source: 'trail-selected',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': colour, 'line-width': w(3, 5, 7.5) } }, before);
  }

  function clear() {
    seq++;
    map.getSource('trail-selected')?.setData(FC([]));
    ctx.results.trailSelected = null;
  }

  /** The parts of trail `id` loaded on the map now (for trails without a file, e.g. abroad). */
  function fromMap(id) {
    const lines = [];
    let props = null;
    for (const f of map.querySourceFeatures('osm-trails')) {
      if (f.properties.trail !== id) continue;
      props ??= f.properties;
      const g = f.geometry;
      if (g.type === 'LineString') lines.push(g.coordinates);
      else if (g.type === 'MultiLineString') lines.push(...g.coordinates);
    }
    return lines.length ? { geometry: { type: 'MultiLineString', coordinates: lines }, props } : null;
  }

  /** Select trail `id` (from the index or from a clicked section's properties). `fit`: zoom to the whole trail. */
  async function select(id, { fit = false, props = null } = {}) {
    const my = ++seq;
    await loadIndex();
    const entry = index?.find((e) => e.id === id) ?? null;
    let geometry = geoms.get(id) ?? null;
    if (!geometry && entry) {
      try {
        const r = await fetchImpl(`${base}${id}.json`);
        if (r.ok) { geometry = await r.json(); geoms.set(id, geometry); }
      } catch { /* falls back to the parts on the map */ }
    }
    let p = { kind: entry?.kind ?? props?.kind, color: props?.color ?? '', name: entry?.name ?? (props?.tn ?? props?.name ?? '').split('|')[0] };
    if (!geometry) {
      const part = fromMap(id);
      if (!part) return null;
      geometry = part.geometry;
      p = { ...p, kind: p.kind ?? part.props.kind, color: part.props.color ?? '' };
    }
    if (my !== seq) return null;   // a newer click or search won
    map.getSource('trail-selected')?.setData(FC([{ type: 'Feature', properties: p, geometry }]));
    ctx.results.trailSelected = { id, name: p.name, kind: p.kind, whole: Boolean(entry), lines: geometry.coordinates.length };
    if (fit && entry) {
      const [w, s, e, n] = entry.bbox;
      map.fitBounds([[w, s], [e, n]], { padding: 70, maxZoom: 14, duration: 1200 });
    }
    return ctx.results.trailSelected;
  }

  /** Trails whose name contains the query (all its words), best first; at most `limit`. */
  async function search(q, limit = 5) {
    const words = norm(q).split(/\s+/).filter(Boolean);
    if (!words.length || norm(q).length < 3) return [];
    const list = await loadIndex();
    const hits = [];
    for (const e of list) {
      const names = e.names.map(norm);
      const full = names.find((n) => words.every((w) => n.includes(w)));
      if (!full) continue;
      const score = (names.includes(norm(q)) ? 0 : full.startsWith(words[0]) ? 1 : 2);
      hits.push({ e, score });
    }
    hits.sort((a, b) => a.score - b.score);   // the index is already ordered by importance, then length
    return hits.slice(0, limit).map((h) => h.e);
  }

  // A click on a long trail selects the whole trail; a click anywhere else clears the selection.
  // Not while drawing a route or marking points (there a click adds a point), and not on a marked point.
  map.on('click', (e) => {
    if (e.defaultPrevented || ctx.routeLib?.isPlanning?.() || ctx.markers?.mode?.()) return;
    const box = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
    const own = ['mk-personal', 'route-marks'].filter((id) => map.getLayer(id));
    if (own.length && map.queryRenderedFeatures(box, { layers: own }).length) return;
    const layers = ['topo-hike-line', 'trail-selected'].filter((id) => map.getLayer(id));
    const hit = map.queryRenderedFeatures(box, { layers }).find((f) => f.properties.trail !== undefined && f.layer.id === 'topo-hike-line');
    if (hit) select(hit.properties.trail, { props: hit.properties });
    else if (map.queryRenderedFeatures(box, { layers: ['trail-selected'].filter((id) => map.getLayer(id)) }).length) { /* on the selected trail: keep */ }
    else clear();
  });

  ctx.trailSelect = { addLayers, select, clear, search, loadIndex };
  return ctx.trailSelect;
}

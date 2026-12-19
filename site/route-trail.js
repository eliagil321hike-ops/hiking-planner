// Item 18 (owner 2026-12-13): along the middle of the route line (and of every day line) a thin, smooth line shows
// the map trail the route runs on, in that trail's own map colour and dash pattern. Matching: trail-match.js.
//
// Trails come from the two sources the map draws them from: the OSM trails extract (`osm-trails`: Israel Trail,
// national, regional, marked trails) and the base map's `transportation` paths, footways and tracks. Their look is
// read from the map's own layers (topo-hike-line, topo-marked-line, topo-trails-*), so it always matches the map.
// One line layer (`route-trail`) above the route / day lines and below the point icons, handles and labels on top;
// under it a thin white halo (`route-trail-halo`) only where the inner colour is too close to the line under it.

import { matchRoute, splitByDays, needsHalo } from './trail-match.js';
import { FACTOR_3D } from './width3d.js';

const ZOOMS = [7, 10, 12, 14, 16];
/** Inner line width (px) at z7/10/12/14/16: about a quarter of the route line (3/4.25/5.8/8.5/13.3). */
export const INNER_W = [0.9, 1.2, 1.6, 2.2, 3];
/** The halo is this much wider than the inner line (≈ 0.75 px each side), white at 90 %. */
export const HALO_ADD = 1.5, HALO_OP = 0.9;
/** Opacity of the inner line on a dimmed day. */
export const DIM_INNER_OP = 0.4;
/** Which trail wins where several are within reach: the one the map draws on top. */
export const PRIO = { int: 7, national: 6, regional: 5, marked: 4, footway: 3, path: 2, track: 1 };
const DASH_KINDS = ['marked', 'path', 'track', 'footway'];
const zw = (w) => ['interpolate', ['linear'], ['zoom'], ...ZOOMS.flatMap((z, i) => [z, w[i]])];
const FC = (features) => ({ type: 'FeatureCollection', features });

/** Evaluates the simple colour expressions the trail layers use: a colour, or ['match', ['get', p], …, fallback]
 *  whose outputs are colours or ['get', p]. */
export function evalColor(expr, props) {
  if (typeof expr === 'string') return expr;
  if (!Array.isArray(expr)) return null;
  if (expr[0] === 'get') return props[expr[1]] ?? null;
  if (expr[0] === 'match' && Array.isArray(expr[1]) && expr[1][0] === 'get') {
    const v = props[expr[1][1]];
    for (let i = 2; i < expr.length - 1; i += 2) {
      const labels = Array.isArray(expr[i]) ? expr[i] : [expr[i]];
      if (labels.includes(v)) return evalColor(expr[i + 1], props);
    }
    return evalColor(expr.at(-1), props);
  }
  return null;
}

export function initRouteTrail(ctx) {
  const { map } = ctx;
  let segments = [], segSig = '', runs = [], days = null;
  let osmRef = null, baseCount = 0;
  const base = new Map();            // base-map paths / tracks seen so far (tiles come and go while panning)
  let timer = null, lastRun = 0;

  // ---------------------------------------------------------------- looks of the map's trails
  const paint = (id, p) => (map.getLayer(id) ? map.getPaintProperty(id, p) : undefined);
  function lookOf(key) {
    if (['int', 'kungsleden', 'national', 'regional'].includes(key)) return { color: evalColor(paint('topo-hike-line', 'line-color'), { kind: key }) ?? '#e3893f', dash: 'solid' };
    if (key.startsWith('marked:')) return { color: evalColor(paint('topo-marked-line', 'line-color'), { color: key.slice(7) }) ?? key.slice(7), dash: 'marked' };
    const id = { path: 'topo-trails-path', track: 'topo-trails-track', footway: 'topo-trails-footway' }[key];
    return { color: evalColor(paint(id, 'line-color'), {}) ?? '#5a5550', dash: key };
  }
  function dashExpr() {
    const e = ['match', ['get', 'dash']];
    const ids = { marked: 'topo-marked-line', path: 'topo-trails-path', track: 'topo-trails-track', footway: 'topo-trails-footway' };
    for (const k of DASH_KINDS) e.push(k, ['literal', paint(ids[k], 'line-dasharray') ?? [1, 0]]);
    e.push(['literal', [1, 0]]);
    return e;
  }

  // ---------------------------------------------------------------- layers
  const widths = () => {
    const k = map.getTerrain?.() ? FACTOR_3D : 1;   // D-069: lines are thinner in 3D; the halo keeps its rim
    return { inner: zw(INNER_W.map((w) => +(w * k).toFixed(3))), halo: zw(INNER_W.map((w) => +(w * k + HALO_ADD).toFixed(3))) };
  };
  function addLayers() {
    if (map.getSource('route-trail')) return;
    map.addSource('route-trail', { type: 'geojson', data: FC([]) });
    const before = map.getLayer('topo-poi-dot') ? 'topo-poi-dot' : undefined;   // above route / day lines, under point icons
    const w = widths();
    map.addLayer({ id: 'route-trail-halo', type: 'line', source: 'route-trail', filter: ['==', ['get', 'halo'], true],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-opacity': ['*', HALO_OP, ['get', 'op']], 'line-width': w.halo } }, before);
    map.addLayer({ id: 'route-trail', type: 'line', source: 'route-trail',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-opacity': ['get', 'op'], 'line-width': w.inner, 'line-dasharray': dashExpr() } }, before);
    map.on('terrain', () => {
      const x = widths();
      if (map.getLayer('route-trail')) { map.setPaintProperty('route-trail', 'line-width', x.inner); map.setPaintProperty('route-trail-halo', 'line-width', x.halo); }
    });
    map.on('idle', gatherAndRefresh);
    draw();
  }

  // ---------------------------------------------------------------- trails near the route
  function osmTrails() {
    const feats = ctx.results.topo?.osmTrailFeatures ?? [];
    return feats.map((f) => {
      const k = f.properties?.kind;
      const g = f.geometry;
      const lines = g?.type === 'MultiLineString' ? g.coordinates : g?.type === 'LineString' ? [g.coordinates] : [];
      return { key: k === 'marked' ? `marked:${f.properties.color}` : k, prio: PRIO[k] ?? 0, lines };
    }).filter((t) => t.prio && t.lines.length);
  }
  function gatherBase() {
    const src = ctx.results.topo?.baseSource;
    if (!src || !map.getSource(src)) return false;
    let added = false;
    let feats = [];
    try { feats = map.querySourceFeatures(src, { sourceLayer: 'transportation', filter: ['in', ['get', 'class'], ['literal', ['path', 'track']]] }); } catch { return false; }
    for (const f of feats) {
      const p = f.properties ?? {}, g = f.geometry;
      const lines = g?.type === 'MultiLineString' ? g.coordinates : g?.type === 'LineString' ? [g.coordinates] : [];
      if (!lines.length) continue;
      const key = p.class === 'track' ? 'track' : p.subclass === 'footway' ? 'footway' : 'path';
      const id = `${key}|${lines.map((l) => `${l[0]}|${l.at(-1)}|${l.length}`).join(';')}`;
      if (base.has(id)) continue;
      base.set(id, { key, prio: PRIO[key], lines });
      added = true;
    }
    if (base.size > 60000) base.clear();   // bounded memory; refilled from the tiles on screen
    return added;
  }
  function gatherAndRefresh() {
    if (!segments.some((s) => s.snapped)) return;
    const added = gatherBase();
    const osm = ctx.results.topo?.osmTrailFeatures ?? null;
    if (added || osm !== osmRef || base.size !== baseCount) schedule(true);
  }

  // ---------------------------------------------------------------- compute (throttled) and draw
  function schedule(force = false) {
    if (force) segSig = '';
    if (timer) return;
    const wait = Math.max(0, 150 - (performance.now() - lastRun));   // at most ~7 times a second
    timer = setTimeout(() => { timer = null; lastRun = performance.now(); compute(); }, wait);
  }
  function compute() {
    const sig = JSON.stringify(segments.map((s) => [s.snapped, s.geometry.length, s.geometry[0], s.geometry.at(-1)]));
    if (sig !== segSig) {
      segSig = sig;
      osmRef = ctx.results.topo?.osmTrailFeatures ?? null;
      if (segments.some((s) => s.snapped)) gatherBase();
      baseCount = base.size;
      const t0 = performance.now();
      runs = segments.some((s) => s.snapped) ? matchRoute(segments, [...osmTrails(), ...base.values()]) : [];
      ctx.results.routeTrail = { runs: runs.map((r) => ({ key: r.key, from: Math.round(r.from), to: Math.round(r.to) })), ms: Math.round(performance.now() - t0) };
    }
    draw();
  }
  function draw() {
    const src = map.getSource('route-trail');
    if (!src) return;
    const routeColor = ctx.routeLib?.color?.() ?? '#39ff14';
    const parts = splitByDays(runs, days);
    const feats = parts.map((p) => {
      const look = lookOf(p.key);
      const d = p.day === null ? null : days[p.day];
      const under = d ? d.color : routeColor;
      return { type: 'Feature', geometry: { type: 'LineString', coordinates: p.coords },
        properties: { key: p.key, color: look.color, dash: look.dash, halo: needsHalo(look.color, under), op: d?.dim ? DIM_INNER_OP : 1, day: p.day } };
    });
    src.setData(FC(feats));
    ctx.results.routeTrailDrawn = feats.map((f) => ({ key: f.properties.key, color: f.properties.color, dash: f.properties.dash, halo: f.properties.halo, op: f.properties.op, day: f.properties.day }));
  }

  // ---------------------------------------------------------------- hooks
  /** The route changed (route.js render): segments in order, snapped = routed along trails. */
  function setRoute(segs) {
    segments = segs.map((g) => ({ geometry: g.geometry, snapped: g.mode === 'snap' && g.status === 'ok' }));
    schedule();
  }
  /** The day lines drawn over the route (days.js): [{ from, to (m along the route), color, dim }] or null. */
  function setDays(list) {
    days = list?.length ? list : null;
    draw();
  }
  ctx.routeTrail = { addLayers, setRoute, setDays, refresh: () => schedule(true) };
  return ctx.routeTrail;
}

// Route builder UI (SPEC §8.2, Phase 3A). All editing logic lives in vendor/editor (packages/editor):
// commands with exact inverses, undo/redo, segment cache and the stale-response guard. This module only maps
// user input to commands, renders the editor state, keeps the draft, and shows stats + profile.
//
// Map interaction while planning: click = add point · drag a point = move · drag anywhere on the line (a long
// press on a touch screen) = insert a point there (D-094) · click a point then Delete = remove · Ctrl+Z / Ctrl+Y = undo / redo. Marked points (route marks, D-064)
// are the editor's waypoints with a symbol; they are created through markers.js.

import { renderProfile } from './profile.js';
import { statIcon } from './stat-icons.js';
import { pinImageId, isMarkIcon, PIN } from './marker-icons.js';
import { resampleLine, computeElevationStats, naismithSeconds } from './vendor/geo/index.js';
import {
  RouteEditor, addPoint, movePoint, insertPoint, deletePoint, setSegmentMode, reverseRoute, closeLoop,
  addWaypoint, editWaypoint, deleteWaypoint, clearRoute, segmentKey,
} from './vendor/editor/editor.js';
import { store } from './satellite.js';
import { loadPrefs, savePrefs } from './prefs.js';
import { cleanSplit, splitSignature } from './days-core.js';
import { parseGpx, importTrack, joinTracks, cutImported } from './gpx-import.js';   // D-092   // D-065 day split (kept with the route)
import { ROUTE_COLOR, ROUTE_COLORS, routeColorOf, migrateRouteMeta } from './route-colors.js';

const DRAFT_KEY = 'topo3d.draft';
// Route colours to choose from (owner, D-049; new palette 2026-12-13, route-colors.js): shown as dots only.
// The default stays fluorescent green; a colour of the old palette is mapped to its new colour when read.
export { ROUTE_COLOR, ROUTE_COLORS };
const META_KEY = 'topo3d.routeMeta';   // { name, color } of the route being edited
function routeColor() {
  try { return routeColorOf(JSON.parse(store.get(META_KEY) ?? '{}')?.color); } catch { return ROUTE_COLOR; }
}
const FC = (features) => ({ type: 'FeatureCollection', features });
const pt = (c, props = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: props });

export function initRoute(ctx) {
  const { map, sampler, samplingZoom, $, t, log, notify, fmtNumber } = ctx;
  const editor = new RouteEditor('foot-hiking');
  let planning = false;
  let selected = null;           // selected vertex index
  let drag = null;               // { kind: 'vertex'|'line', index, start, lngLat, touch }
  let statsSeq = 0;
  let samples = [];
  let drawProfile = null, lastSize = '';   // redraw of the elevation graph at its current size (D-054)
  let profileInto = null;   // D-066: the route graph drawn into another box (view mode)
  // My Routes (D-056): figures of the current line for saving; resolves when the figures are up to date.
  let lastFigures = null;
  const hoverMarker = new maplibregl.Marker({ color: '#2a241d', scale: 0.7 });

  // ---------------------------------------------------------------- layers
  function addRouteLayers() {
    const font = ctx.results.topo?.labelFont ?? ['Noto Sans Regular'];
    map.addSource('route', { type: 'geojson', data: FC([]), ...(ctx.router ? { attribution: ctx.router.attribution } : {}) });
    for (const id of ['route-handles', 'route-waypoints']) map.addSource(id, { type: 'geojson', data: FC([]) });
    // Segment styles differ by pattern, not only colour (SPEC §11): snap solid, free dashed,
    // pending dotted grey, error dotted red.
    // Owner request: a fluorescent route colour unlike any trail (red/brown/purple) or stream (blue) colour,
    // with a dark casing so it also stands out on satellite imagery.
    // Owner (D-062): point icons (campsites, water, …) are drawn above the route line so it never hides them;
    // only the route's handles and waypoints stay above the icons (they are what you drag and click).
    const underIcons = map.getLayer('topo-poi-dot') ? 'topo-poi-dot' : undefined;
    map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      // Owner (D-043): the planned route is the dominant line — wider than national trails at every zoom
      // (national z12/14/16: 6/9/15 px, casing 8.5/11.5/17.5). D-062: about 10 % thinner from z12 on.
      // Item 18 (2026-12-13): line and edge 15 % narrower; trails 18 % narrower (national 4.92/7.38/12.3), D-043 holds.
      paint: { 'line-color': '#0a1f0a', 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 5.1, 10, 6.8, 12, 8.3, 14, 11.1, 16, 15.8], 'line-opacity': 0.8 } }, underIcons);
    map.addLayer({ id: 'route-line', type: 'line', source: 'route', filter: ['==', ['get', 'status'], 'ok'],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': routeColor(), 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 3, 10, 4.25, 12, 5.8, 14, 8.5, 16, 13.3], 'line-dasharray': ['case', ['==', ['get', 'mode'], 'free'], ['literal', [2, 1.2]], ['literal', [1, 0]]] } }, underIcons);
    map.addLayer({ id: 'route-provisional', type: 'line', source: 'route', filter: ['!=', ['get', 'status'], 'ok'],
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': ['case', ['==', ['get', 'status'], 'error'], '#ff2d55', '#e8e8e8'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4, 14, 8, 16, 11], 'line-dasharray': [0.1, 1.6] } }, underIcons);
    map.addLayer({ id: 'route-points', type: 'circle', source: 'route-handles', filter: ['==', ['get', 'kind'], 'vertex'],
      paint: {
        'circle-radius': ['case', ['get', 'selected'], 9, 6.5],
        'circle-color': ['case', ['get', 'first'], routeColor(), '#ffffff'],
        'circle-stroke-color': ['case', ['get', 'selected'], '#ff2d55', '#0a1f0a'],
        'circle-stroke-width': 3,
      } });
    // Route marks (D-064): pins in the route colour with a dark frame + white ring, the pointer on the exact spot,
    // the body above the line; on top of everything so a line never hides them.
    map.addLayer({ id: 'route-marks', type: 'symbol', source: 'route-waypoints',
      layout: { 'icon-image': ['get', 'image'], 'icon-anchor': 'bottom', 'icon-offset': [0, (PIN.h - PIN.tipY - 1) * PIN.cssWidth / PIN.w],
        'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': ['get', 'order'] } });
    render();
  }

  // ---------------------------------------------------------------- render
  function render() {
    if (!map.getSource('route')) return;
    const s = editor.state;
    const segs = editor.segments();
    map.getSource('route').setData(FC(segs.map((g) => ({
      type: 'Feature', geometry: { type: 'LineString', coordinates: g.geometry }, properties: { status: g.status, mode: g.mode, index: g.index },
    }))));
    ctx.routeTrail?.setRoute(segs);   // item 18: the trail inside the route line follows
    map.getSource('route-handles').setData(FC(handleFeatures(segs)));
    const c = routeColor();
    map.getSource('route-waypoints').setData(FC(s.waypoints.filter((w) => w.icon).map((w, i) => pt([w.lon, w.lat],
      { id: w.id, name: w.name, icon: w.icon, image: pinImageId(isMarkIcon(w.icon) ? w.icon : 'general', c), order: i }))));
    renderErrors(segs);
    updateButtons();
  }

  // D-094: no handles in the middle of segments (the line itself is dragged). The joints where an imported track
  // was cut for a re-route stay hidden (D-093: only start and end, and the points the user placed).
  function handleFeatures(segs, movedIndex = null, movedTo = null) {
    const vs = editor.state.vertices, last = vs.length - 1;
    const out = [];
    vs.forEach((v, i) => {
      if (i !== 0 && i !== last && touchesImported(i, segs)) return;
      out.push(pt(i === movedIndex ? movedTo : [v.lon, v.lat], { kind: 'vertex', index: i, first: i === 0, selected: i === selected }));
    });
    return out;
  }

  function renderErrors(segs) {
    const box = $('seg-errors');
    box.innerHTML = '';
    for (const g of segs.filter((x) => x.status === 'error')) {
      const row = document.createElement('div');
      row.className = 'seg-error';
      row.innerHTML = `<span></span><button class="btn"></button>`;
      row.querySelector('span').textContent = t('route.segmentError', { n: g.index });
      const b = row.querySelector('button');
      b.textContent = t('route.toFree');
      b.addEventListener('click', () => editor.run(setSegmentMode(g.index, 'free', editor.state)));
      box.append(row);
    }
  }

  function updateButtons() {
    const n = editor.state.vertices.length;
    $('r-undo').disabled = !editor.canUndo;
    $('r-redo').disabled = !editor.canRedo;
    $('r-reverse').disabled = n < 2;
    $('r-loop').disabled = n < 2;
    $('r-delete').disabled = selected === null;
    $('r-clear').disabled = n === 0 && editor.state.waypoints.length === 0;
  }

  // ---------------------------------------------------------------- snap availability (router comes in 3B)
  function syncSnapAvailability() {
    const ok = !!ctx.router;
    const opt = $('seg-mode').querySelector('option[value="snap"]');
    opt.disabled = !ok;
    $('seg-mode').value = ok ? 'snap' : 'free';     // SPEC 8.2: snap is the default when routing is available
    $('snap-hint').hidden = ok;
    $('seg-toggle').disabled = !ok;
    syncSegToggle();
  }
  function syncSegToggle() {
    // Item 17 (2026-12-13): the button is "straight line"; pressed = straight-line mode on. The label stays
    // "straight line" (aria-pressed tells the state); the tooltip adds the state.
    const straight = $('seg-mode').value === 'free';
    $('seg-toggle').setAttribute('aria-pressed', String(straight));
    $('seg-toggle').title = t(straight ? 'route.straightOn' : 'route.straightOff');
    $('seg-toggle').setAttribute('aria-label', t('route.straight'));
  }
  // one button: snap to trails ↔ straight line (D-049); the hidden <select> keeps the value
  $('seg-toggle').addEventListener('click', () => {
    $('seg-mode').value = $('seg-mode').value === 'snap' ? 'free' : 'snap';
    $('seg-mode').dispatchEvent(new Event('change'));
    syncSegToggle();
  });
  ctx.onRouterChange = () => { syncSnapAvailability(); requestRoutes(); };
  syncSnapAvailability();
  const newMode = () => $('seg-mode').value;

  // ---------------------------------------------------------------- routing requests (3B hooks in here)
  const inflight = new Set();
  function requestRoutes() {
    if (!ctx.router) return;
    for (const r of editor.pendingRequests()) {
      if (inflight.has(r.key)) continue;
      inflight.add(r.key);
      ctx.router.route(r.from, r.to)
        .then((geometry) => editor.applyRouteResult(r.key, { geometry }))
        .catch((err) => editor.applyRouteResult(r.key, { error: err?.code ?? err?.message ?? 'ERROR' }))
        .finally(() => inflight.delete(r.key));
    }
  }

  // ---------------------------------------------------------------- changes → render, draft, stats, routing
  editor.onChange(() => {
    if (selected !== null && selected >= editor.state.vertices.length) selected = null;
    render();
    syncDock();
    saveDraft();
    requestRoutes();
    updateStats();
  });

  function saveDraft() {
    const s = editor.state;
    store.set(DRAFT_KEY, s.vertices.length || s.waypoints.length ? JSON.stringify(editor.toDraft()) : null);
  }
  function restoreDraft() {
    try {
      const d = JSON.parse(store.get(DRAFT_KEY) ?? 'null');
      if (d?.version === 1 && Array.isArray(d.state?.vertices) && (d.state.vertices.length || d.state.waypoints?.length)) {
        editor.load({ vertices: d.state.vertices, waypoints: (d.state.waypoints ?? []).filter((w) => w.icon) }, d.cache ?? {});
        notify(t('route.draftRestored'));
        ctx.results.draftRestored = true;
        setTimeout(() => { if ($('status').textContent === t('route.draftRestored')) notify(null); }, 6000);
      }
    } catch (e) { log(`draft not restored: ${e.message}`, 'fail'); }
  }

  // ---------------------------------------------------------------- planning mode + buttons
  function setPlanning(on) {
    if (on) ctx.viewMode?.exit?.();   // D-066: editing leaves view mode
    planning = on;
    if (on) ctx.markers?.setMode(null);
    $('plan-badge').hidden = !on;
    $('plan').setAttribute('aria-pressed', String(on));
    $('plan').title = t(on ? 'route.finish' : 'route.plan');
    $('plan').setAttribute('aria-label', $('plan').title);
    syncDock();
    map.getCanvas().style.cursor = on ? 'crosshair' : '';
    if (!on) selected = null;
    render();
  }
  $('plan').addEventListener('click', () => setPlanning(!planning));
  // "New route" (always visible): clear the current route as one undoable command and start drawing.
  // A saved, unchanged route is simply closed; unsaved work asks first (save / continue without saving / cancel).
  async function newRoute() {
    const s = editor.state;
    if (!(await guardUnsaved())) return false;
    selected = null;
    if (s.vertices.length || s.waypoints.length) editor.run(clearRoute(editor.state));
    setMeta({ name: '', savedId: null, savedSig: null, daySplits: null });
    setPlanning(true);
    return true;
  }
  // D-092: the "+" opens a menu (menus.js): draw a new route, or import a GPX file
  $('new-route-draw').addEventListener('click', async () => { ctx.menus?.closeAll(); if (await newRoute() && !expanded) setExpanded(true); });
  const escHtml = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const gpxInput = $('gpx-file');
  if (!globalThis.Capacitor?.isNativePlatform?.()) gpxInput.accept = '.gpx,application/gpx+xml';   // Android greys out unknown types: no filter in the app
  $('new-route-gpx').addEventListener('click', () => { ctx.menus?.closeAll(); gpxInput.value = ''; gpxInput.click(); });
  gpxInput.addEventListener('change', async () => {
    const f = gpxInput.files?.[0];
    if (!f) return;
    let g;
    try { g = parseGpx(await f.text()); } catch (e) {
      notify(t(e?.message === 'not-gpx' ? 'gpx.notGpx' : 'gpx.readError'));
      return;
    }
    if (!g.tracks.length) { notify(t('gpx.noTrack')); return; }
    const pick = g.tracks.length === 1 ? { pts: g.tracks[0].points, name: g.tracks[0].name } : await chooseTrack(g.tracks);
    if (!pick) return;
    await openImported({ name: (pick.name || g.name || f.name.replace(/\.gpx$/i, '')).slice(0, 80), pts: pick.pts, waypoints: g.waypoints });
  });
  /** A file with several tracks: pick one, or all of them one after another (our own day-by-day export). */
  function chooseTrack(tracks) {
    const dlg = $('gpx-dialog');
    const row = (v, label, n) => `<label class="gpx-opt"><input type="radio" name="trk" value="${v}" ${v === 'all' ? 'checked' : ''}><b>${escHtml(label)}</b><small>${t('gpx.points', { n })}</small></label>`;
    const total = tracks.reduce((a, x) => a + x.points.length, 0);
    dlg.innerHTML = `<form method="dialog" class="lib-form"><h2>${t('gpx.choose')}</h2><div class="gpx-list">
        ${row('all', t('gpx.all', { n: tracks.length }), total)}${tracks.map((x, i) => row(String(i), x.name || `${i + 1}`, x.points.length)).join('')}</div>
      <div class="lib-dlg-actions"><button type="submit" value="cancel" class="lib-btn">${t('lib.cancel')}</button>
        <button type="submit" value="ok" class="lib-btn primary">${t('gpx.open')}</button></div></form>`;
    return new Promise((resolve) => {
      dlg.addEventListener('close', () => {
        if (dlg.returnValue !== 'ok') return resolve(null);
        const v = dlg.querySelector('input[name=trk]:checked')?.value ?? 'all';
        resolve(v === 'all' ? { pts: joinTracks(tracks), name: '' } : { pts: tracks[+v].points, name: tracks[+v].name });
      }, { once: true });
      dlg.showModal();
    });
  }
  /** Open an imported track like a new, unsaved route (exact shape, free segments, marks, day split). */
  async function openImported({ name, pts, waypoints }) {
    if (!(await guardUnsaved())) return;
    ctx.viewMode?.exit?.();
    selected = null;
    const r = importTrack(pts, waypoints);
    editor.load({ vertices: r.vertices, waypoints: r.waypoints }, r.cache);
    setMeta({ name, savedId: null, savedSig: null, daySplits: r.daySplits });
    setPlanning(false);
    if (!expanded) setExpanded(true);
    let w = 180, s = 90, e = -180, n = -90;
    for (const [lon, lat] of pts) { w = Math.min(w, lon); e = Math.max(e, lon); s = Math.min(s, lat); n = Math.max(n, lat); }
    map.fitBounds([[w, s], [e, n]], { padding: { top: 90, bottom: 240, left: 80, right: 90 }, maxZoom: 15, duration: 900 });
    const msg = t('gpx.done', { name });
    notify(msg);
    setTimeout(() => { if ($('status').textContent === msg) notify(null); }, 6000);
    ctx.results.gpxImport = { name, points: pts.length, kept: r.kept, vertices: r.vertices.length, marks: r.waypoints.length, days: r.daySplits ? r.daySplits.lodgings.length + 1 : 1 };
  }
  ctx.isPlanning = () => planning;
  $('r-undo').addEventListener('click', () => editor.undo());
  $('r-redo').addEventListener('click', () => editor.redo());
  $('r-reverse').addEventListener('click', () => editor.run(reverseRoute()));
  $('r-loop').addEventListener('click', () => editor.run(closeLoop(newMode(), editor.state)));
  $('r-delete').addEventListener('click', deleteSelected);
  $('r-clear').addEventListener('click', () => {
    if (!confirm(t('route.clearConfirm'))) return;
    selected = null;
    editor.run(clearRoute(editor.state));   // one command: a single "undo" brings everything back
  });
  function deleteSelected() {
    if (selected === null) return;
    const i = selected;
    selected = null;
    editor.run(deletePoint(i, editor.state));
  }
  document.addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, textarea, select')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); editor.undo(); }
    else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); editor.redo(); }
    else if ((k === 'delete' || k === 'backspace') && planning && selected !== null) { e.preventDefault(); deleteSelected(); }
  });

  // ---------------------------------------------------------------- map input
  /** Vertex i is a joint of a track read from a file (moving it would re-route the whole track). */
  function touchesImported(i, segs = editor.segments()) {
    return segs.some((g) => g.imported && (g.index === i || g.index - 1 === i));
  }
  const hit = (e, layers) => map.queryRenderedFeatures(e.point, { layers: layers.filter((l) => map.getLayer(l)) })[0];
  /** What a press at `point` grabs while planning (D-094): a movable point, else the line; null for the map. */
  function grabAt(point, tol) {
    const box = [[point.x - tol, point.y - tol], [point.x + tol, point.y + tol]];
    const q = (id) => (map.getLayer(id) ? map.queryRenderedFeatures(box, { layers: [id] }) : []);
    const v = q('route-points')[0];
    if (v) return touchesImported(v.properties.index) ? null : { kind: 'vertex', index: v.properties.index };
    const l = q('route-casing').find((f) => Number.isInteger(f.properties.index));
    return l ? { kind: 'line', index: l.properties.index } : null;
  }
  /** A drag on segment `index` grabbed at `grab` and let go at `p`. */
  function lineDrag(index, grab, p) {
    const seg = editor.segments().find((g) => g.index === index);
    if (!seg?.imported) return insertPoint(index, p, editor.state);
    // D-094 (owner): on a track from a file only about a kilometre each side is re-routed; the rest keeps its shape.
    const { head, tail } = cutImported(seg.geometry, grab);
    const V = (c) => ({ lon: c[0], lat: c[1], mode: 'snap' });
    const ins = [...(head ? [V(head.at(-1))] : []), V(p), ...(tail ? [V(tail[0])] : [])];
    const prof = editor.profile;
    if (head) editor.applyRouteResult(segmentKey(head[0], head.at(-1), 'snap', prof), { geometry: head, imported: true });
    if (tail) editor.applyRouteResult(segmentKey(tail[0], tail.at(-1), 'snap', prof), { geometry: tail, imported: true });
    return {
      label: 'insert point',
      apply: (s) => ({ ...s, vertices: [...s.vertices.slice(0, index), ...ins, ...s.vertices.slice(index)] }),
      invert: (s) => ({ ...s, vertices: [...s.vertices.slice(0, index), ...s.vertices.slice(index + ins.length)] }),
    };
  }
  function startDrag(g, lngLat, touch) {
    drag = { ...g, start: lngLat, lngLat, moved: false, touch };
    map.getCanvas().style.cursor = 'grabbing';
  }
  function previewDrag(lngLat) {
    drag.moved = true;
    drag.lngLat = lngLat;
    const c = [lngLat.lng, lngLat.lat];
    const data = handleFeatures(editor.segments(), drag.kind === 'vertex' ? drag.index : null, c);
    if (drag.kind === 'line') data.push(pt(c, { kind: 'vertex', index: -1, first: false, selected: true }));
    map.getSource('route-handles').setData(FC(data));
  }
  function endDrag() {
    const d = drag;
    drag = null;
    map.getCanvas().style.cursor = 'crosshair';
    if (!d.moved) {                            // a click on a point: select it
      if (d.kind === 'vertex' && !d.touch) { selected = selected === d.index ? null : d.index; render(); }
      else render();
      return;
    }
    const p = [d.lngLat.lng, d.lngLat.lat];   // [lon, lat]
    if (d.kind === 'vertex') editor.run(movePoint(d.index, p, editor.state));
    else editor.run(lineDrag(d.index, [d.start.lng, d.start.lat], p));
    swallowClick = true;
  }

  map.on('mousedown', (e) => {
    if (!planning || e.originalEvent.button !== 0) return;
    const g = grabAt(e.point, 5);
    if (!g) return;
    e.preventDefault();                        // stop map panning while dragging
    startDrag(g, e.lngLat, false);
  });
  // Hover: the hit-test (a feature query on the GPU frame) runs at most every 50 ms, not on every mouse
  // event (perf review 2026-11-03); dragging always follows the mouse.
  let lastHover = 0;
  map.on('mousemove', (e) => {
    if (planning && !drag) {
      const now = performance.now();
      if (now - lastHover > 50) { lastHover = now; map.getCanvas().style.cursor = grabAt(e.point, 5) ? 'grab' : 'crosshair'; }
    }
    if (drag && !drag.touch) previewDrag(e.lngLat);
  });
  map.on('mouseup', () => { if (drag && !drag.touch) endDrag(); });

  // Touch (D-094): a point is dragged at once; the line after a long press (a long press elsewhere marks a point).
  const LINE_PRESS_MS = 450, SLOP_PX = 10;
  let press = null, lastLinePress = 0;
  const cancelPress = () => { if (press) clearTimeout(press.timer); press = null; };
  map.on('touchstart', (e) => {
    cancelPress();
    if (!planning || e.originalEvent.touches.length !== 1) return;
    const g = grabAt(e.point, 16);
    if (!g) return;
    if (g.kind === 'vertex') { e.preventDefault(); startDrag(g, e.lngLat, true); return; }
    const start = e.point, lngLat = e.lngLat;
    press = { start, timer: setTimeout(() => {
      press = null;
      lastLinePress = Date.now();
      map.dragPan.disable();
      navigator.vibrate?.(15);
      startDrag(g, lngLat, true);
      previewDrag(lngLat);
      drag.moved = false;
    }, LINE_PRESS_MS) };
  });
  map.on('touchmove', (e) => {
    if (press && (e.originalEvent.touches.length !== 1 || press.start.dist(e.point) > SLOP_PX)) cancelPress();
    if (drag?.touch) previewDrag(e.lngLat);
  });
  const touchEnd = () => {
    cancelPress();
    if (!drag?.touch) return;
    if (!map.dragPan.isEnabled()) map.dragPan.enable();
    endDrag();
  };
  map.on('touchend', touchEnd);
  map.on('touchcancel', touchEnd);
  /** For markers.js: a long press here belongs to the route (a drag), not to marking a point. */
  const grabsPress = (point) => planning && !!grabAt(point, 16);

  let swallowClick = false;
  map.on('click', (e) => {
    if (swallowClick) { swallowClick = false; return; }
    if (!planning) return;
    if (hit(e, ['route-points', 'route-marks'])) return;
    selected = null;
    editor.run(addPoint([e.lngLat.lng, e.lngLat.lat], newMode()));
  });

  // ---------------------------------------------------------------- route dock: figures + profile (D-049)
  const n0 = (v) => (v === null || v === undefined ? '—' : fmtNumber(Math.round(v)));
  const pair = (a, b) => `<div class="rd-pair">${a}${b}</div>`;
  const stat = (value, unit, label, cls = '') =>
    `<span class="rd-st ${cls}">${statIcon(cls)}<b>${value}</b><i>${unit}</i><small>${label}</small></span>`;
  async function updateStats() {
    const seq = ++statsSeq;
    const line = editor.geometry();
    const empty = line.length < 2;
    $('profile-box').classList.toggle('empty', empty);
    $('draw-hint').hidden = !empty;
    if (empty) {
      lastFigures = null;
      samples = [];
      $('stats').innerHTML = ''; $('rd-dist').textContent = '0'; $('profile').innerHTML = ''; $('pill-stats').innerHTML = '';
      hoverMarker.remove();
      ctx.onRouteFigures?.();   // D-065
      return;
    }
    const t0 = performance.now();
    const pts = resampleLine(line, 20);
    let elevs;
    try { elevs = await sampler.elevations(pts.map((s) => s.point)); }
    catch (err) {
      if (seq === statsSeq) { notify(t('error.elevation', { message: err.message })); log(`elevation sampling failed: ${err.message}`, 'fail'); }
      return;
    }
    if (seq !== statsSeq) return; // a newer edit exists: drop this stale result
    const ms = Math.round(performance.now() - t0);
    samples = pts.map((s, i) => ({ ...s, elevation: elevs[i] }));
    const st = computeElevationStats(elevs, { stepM: 20 });
    const dist = pts.at(-1).distance;
    const km = fmtNumber(dist / 1000, { maximumFractionDigits: dist < 10_000 ? 2 : 1 });
    const provisional = editor.segments().some((s) => s.provisional);
    const warn = [st.incomplete && t('stats.incomplete'), provisional && t('stats.provisional')].filter(Boolean);
    $('rd-dist').textContent = km;
    // owner (D-049): no walking time; ascent | descent, then max | min
    $('stats').innerHTML =
      pair(stat(n0(st.ascent), t('unit.m'), t('stats.ascent'), 'up'), stat(n0(st.descent), t('unit.m'), t('stats.descent'), 'down')) +
      pair(stat(n0(st.max), t('unit.m'), t('stats.max'), 'max'), stat(n0(st.min), t('unit.m'), t('stats.min'), 'min')) +
      warn.map((w) => `<div class="rd-warn">${t('stats.warning')}: ${w}</div>`).join('');
    $('stats').title = `${t('stats.source')}: ${t('stats.sourceValue', { z: samplingZoom })} · ${ms} ms`;
    lastFigures = { seq, line, distance: dist, ascent: st.ascent, descent: st.descent, min: st.min, max: st.max,
      profile: samples.map((p) => [p.point[0], p.point[1], Math.round(p.distance * 10) / 10, p.elevation === null ? null : Math.round(p.elevation * 10) / 10]) };
    $('pill-stats').innerHTML = `<b>${km}</b><i>${t('unit.km')}</i><span class="up">${statIcon('up', 15)}${n0(st.ascent)}</span><span class="down">${statIcon('down', 15)}${n0(st.descent)}</span>`;
    drawProfile = () => renderProfile($('profile'), samples, (i) => hoverMarker.setLngLat(samples[i].point).addTo(map), { smoothed: st.smoothed, min: st.min, max: st.max, compact: true });
    if (expanded) drawProfile();
    profileInto = (el, hover) => renderProfile(el, samples, (i) => hover?.(samples[i].point), { smoothed: st.smoothed, min: st.min, max: st.max, compact: true });   // D-066
    ctx.onRouteFigures?.();   // D-065
  }
  // The graph is drawn for the size of its box; redraw whenever that box changes (panel shown, window resized,
  // the figures column grows), otherwise an old drawing is stretched or cut (owner screenshot, 2026-11-02).
  new ResizeObserver(() => {
    const p = $('profile'), size = `${p.clientWidth}x${p.clientHeight}`;
    if (size === lastSize || !p.clientWidth) return;
    lastSize = size;
    if (expanded && drawProfile) drawProfile();   // directly: a rAF can starve while the map renders
  }).observe($('profile'));

  // Dock visibility (owner, D-049): no route button — the dock is shown while editing or while a route exists
  // ("מסלול חדש" opens it); inside, the panel can be hidden (tool bar + pill stay).
  let expanded = loadPrefs().profileExpanded !== false;
  const hasRoute = () => editor.state.vertices.length > 0 || editor.state.waypoints.length > 0;
  function syncDock() {
    const open = planning || hasRoute();
    $('route-dock').hidden = !open;
    $('profile-box').hidden = !expanded;
    $('route-pill').hidden = expanded || editor.geometry().length < 2;
    $('profile-toggle').setAttribute('aria-expanded', String(expanded));
    document.body.classList.toggle('dock-open', open);
    if (!open && ctx.markers?.mode() === 'route') ctx.markers.setMode(null);   // route marking needs a route (D-064)
    if (!expanded || !open) { hoverMarker.remove(); $('color-pop').hidden = true; }
    document.body.classList.toggle('dock-panel', open && expanded);
    requestAnimationFrame(() => {
      const root = document.documentElement.style;
      root.setProperty('--dock-h', `${open ? $('route-dock').offsetHeight + 12 : 0}px`);
      // the bottom-left scale/credits only move up for the full-width data panel, not for the corner tool bar
      root.setProperty('--panel-h', `${open && expanded ? $('profile-box').offsetHeight + 8 : 0}px`);
    });
  }
  function setExpanded(on) {
    expanded = on; savePrefs({ profileExpanded: on }); syncDock();
    if (on && samples.length) updateStats();
  }
  $('profile-toggle').addEventListener('click', () => setExpanded(false));
  $('route-pill').addEventListener('click', () => setExpanded(true));
  ctx.routeDock = { setExpanded, isOpen: () => !$('route-dock').hidden, isExpanded: () => expanded };

  // Route name (click to edit) and colour (dots), kept with the draft in this browser.
  function getMeta() { try { return JSON.parse(store.get(META_KEY) ?? '{}') ?? {}; } catch { return {}; } }
  { // design update D (2026-12-13): the draft's colour from the old palette → its new colour, still "saved"
    const m = getMeta(), m2 = migrateRouteMeta(m);
    if (m2 !== m) store.set(META_KEY, JSON.stringify(m2));
  }
  function setMeta(patch) {
    const m = { ...getMeta(), ...patch };
    store.set(META_KEY, JSON.stringify(m));
    applyMeta();
  }
  function applyMeta() {
    syncSaved();
    const m = getMeta();
    const name = $('route-name');
    if (document.activeElement !== name) name.textContent = m.name || t('route.defaultName');
    name.classList.toggle('placeholder', !m.name);
    const c = routeColor();
    $('route-color').style.setProperty('--c', c);
    if (map.getLayer('route-line')) {
      map.setPaintProperty('route-line', 'line-color', c);
      map.setPaintProperty('route-points', 'circle-color', ['case', ['get', 'first'], c, '#ffffff']);
      render();   // route marks take the new colour
    }
    $('color-pop').querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.color === c)));
    ctx.results.routeMeta = { name: m.name ?? '', color: c };
  }
  const nameEl = $('route-name');
  nameEl.addEventListener('focus', () => { if (!getMeta().name) nameEl.textContent = ''; });
  nameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); nameEl.blur(); } if (e.key === 'Escape') { nameEl.textContent = getMeta().name ?? ''; nameEl.blur(); } });
  nameEl.addEventListener('blur', () => setMeta({ name: nameEl.textContent.trim().slice(0, 80) }));
  for (const c of ROUTE_COLORS) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'color-dot'; b.dataset.color = c; b.style.setProperty('--c', c); b.setAttribute('role', 'option');
    b.addEventListener('click', () => { setMeta({ color: c }); $('color-pop').hidden = true; });
    $('color-pop').append(b);
  }
  $('route-color').addEventListener('click', (e) => { e.stopPropagation(); $('color-pop').hidden = !$('color-pop').hidden; });
  document.addEventListener('click', (e) => { if (!$('color-pop').contains(e.target)) $('color-pop').hidden = true; });

  // ---------------------------------------------------------------- My Routes link (D-056)
  // The route on the map may be linked to a saved route (savedId). "Saved" means: the editor state, name and
  // colour are exactly what was last saved (savedSig). Nothing is saved automatically.
  // D-065: a day split counts too, only when there is one (a route without days compares exactly as before)
  const daySplits = () => cleanSplit(getMeta().daySplits);
  const signature = () => { const d = daySplits(); return JSON.stringify(d ? [editor.state, getMeta().name ?? '', routeColor(), splitSignature(d)] : [editor.state, getMeta().name ?? '', routeColor()]); };
  const isDirty = () => hasRoute() && getMeta().savedSig !== signature();
  function syncSaved() {
    const m = getMeta(), chip = $('rd-saved');
    if (!chip) return;
    const state = !hasRoute() ? 'none' : isDirty() ? (m.savedId ? 'changed' : 'unsaved') : 'saved';
    chip.dataset.state = state;
    chip.textContent = state === 'none' ? '' : t(`lib.state.${state}`);
    chip.hidden = state === 'none';
    $('r-save').classList.toggle('attn', state === 'unsaved' || state === 'changed');
    ctx.results.savedState = state;
  }
  editor.onChange(syncSaved);
  async function guardUnsaved() {
    if (!isDirty()) return true;
    return ctx.library ? ctx.library.confirmUnsaved() : confirm(t('route.newConfirm'));
  }
  addEventListener('beforeunload', (e) => { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });
  async function snapshot() {
    if (editor.geometry().length < 2) return null;
    // wait until the figures belong to the current line (elevation sampling is asynchronous)
    for (let i = 0; i < 150 && lastFigures?.seq !== statsSeq; i++) await new Promise((ok) => setTimeout(ok, 100));
    const f = lastFigures, d = editor.toDraft();
    if (!f || f.seq !== statsSeq) throw new Error('figures-not-ready');
    return { name: getMeta().name || '', color: routeColor(), editor: d, geometry: editor.geometry().map((p) => [p[0], p[1]]),
      profile: f.profile, stats: { distance: f.distance, ascent: f.ascent, descent: f.descent, min: f.min, max: f.max },
      ...(daySplits() ? { daySplits: daySplits() } : {}) };
  }
  function markSaved(rec) {
    setMeta({ name: rec.name, savedId: rec.id });
    setMeta({ savedSig: signature() });
  }
  /** Show a saved route (never shown automatically): load it into the editor, fit the view, show the panel. */
  function openSaved(rec, { edit = false } = {}) {
    ctx.viewMode?.exit?.();   // D-066: view mode starts again only through ctx.viewMode.enter
    selected = null;
    editor.load({ vertices: rec.editor.state.vertices, waypoints: (rec.editor.state.waypoints ?? []).filter((w) => w.icon) }, rec.editor.cache ?? {});
    setMeta({ name: rec.name, color: routeColorOf(rec.color), savedId: rec.id, daySplits: cleanSplit(rec.daySplits) });
    setMeta({ savedSig: signature() });
    setPlanning(edit);
    if (!expanded) setExpanded(true);
    const b = rec.bbox;
    if (b) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top: 90, bottom: 240, left: 80, right: 90 }, maxZoom: 15, duration: 900 });
  }
  // D-066 view mode: close the shown (saved) route without starting a new one
  async function closeRoute() {
    if (!(await guardUnsaved())) return false;
    selected = null;
    const s = editor.state;
    if (s.vertices.length || s.waypoints.length) editor.run(clearRoute(editor.state));
    setMeta({ name: '', savedId: null, savedSig: null, daySplits: null });
    setPlanning(false);
    return true;
  }
  ctx.routeLib = { hasRoute, isDirty, snapshot, markSaved, openSaved, guardUnsaved, closeRoute, drawProfileInto: (el, hover) => profileInto?.(el, hover), linkedId: () => getMeta().savedId ?? null,
    unlink: () => setMeta({ savedId: null, savedSig: null }),
    color: routeColor, setPlanning, isPlanning: () => planning, grabsPress, linePressAt: () => lastLinePress, dockOpen: () => !$('route-dock').hidden,
    routeMarks: () => editor.state.waypoints.filter((w) => w.icon),
    addRouteMark: (w) => editor.run(addWaypoint({ note: '', ...w })),
    editRouteMark: (id, patch) => editor.run(editWaypoint(id, patch, editor.state)),
    deleteRouteMark: (id) => editor.run(deleteWaypoint(id, editor.state)),
    startRoute: () => { if (!planning && !hasRoute()) setPlanning(true); },
    // D-065 day split
    daySplits, setDaySplits: (d) => setMeta({ daySplits: d ? cleanSplit(d) : null }),
    figures: () => (lastFigures && lastFigures.seq === statsSeq ? lastFigures : null),
    name: () => getMeta().name || t('route.defaultName') };

  syncDock();
  applyMeta();
  updateStats();

  restoreDraft();
  globalThis.__topo3d && (globalThis.__topo3d.editor = editor);
  return { addRouteLayers, editor, setPlanning, newRoute };
}

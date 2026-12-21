// Entry point: loads the configuration, creates the map, and wires the modules together.
// Globals from <script> tags: maplibregl, mlcontour.
//   layers.js      layer switches, exaggeration, panel
//   background.js  map style: topographic / satellite / hybrid 3D
//   view3d.js      2D / 3D button
//   search.js      place search (Nominatim)
//   route.js       drawing a line, stats, profile
//   devtools.js    Phase 0 tests, loaded only with ?dev=1

import { applyI18n, t, fmtNumber, mapLocale } from './i18n.js';
import { loadPrefs, savePrefs } from './prefs.js';
import { createPerf } from './perf.js';
import { createDemSampler } from './dem-sampler.js';
import { applyTopo3d } from './topo3d.js';
import { initLayers, layerHelpers } from './layers.js';
import { initBackground } from './background.js';
import { initRoute } from './route.js';
import { initMenus } from './menus.js';
import { createOrsRouter } from './router.js';
import { createLocalRouter, createHybridRouter } from './local-router.js';
import { initView3d } from './view3d.js';
import { initNavLift } from './nav-lift.js';
import { installThin3d } from './width3d.js';
import { initSearch } from './search.js';
import { initTrailSelect } from './trail-select.js';
import { initLibrary } from './library.js';
import { initMarkers } from './markers.js';
import { initDays } from './days.js';
import { initView } from './view.js';
import { initRouteTrail } from './route-trail.js';
import { initCloud } from './cloud.js';   // item 18: the trail inside the route line

const BUILD = '__BUILD__'; // replaced by CI (scripts/stamp_build.sh) with the commit id
const perf = createPerf();
perf.mark('script-start');
applyI18n();

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const DEV = params.has('dev');
const results = { encoding: null, engineCheck: null, demZoomProbe: null, features: null, toggles: [], topo: null };

/** Developer log (visible only with ?dev=1; always in the console). */
function log(html, cls) {
  (cls === 'fail' ? console.warn : console.info)('[topo3d]', html.replace(/<[^>]+>/g, ''));
  if (!DEV) return;
  const div = document.createElement('div');
  if (cls) div.className = cls;
  div.innerHTML = html;
  $('test-out').prepend(div);
}

/** User-facing status line in the panel; null clears it. */
function notify(text) {
  $('status').hidden = !text;
  $('status').textContent = text ?? '';
  delete $('status').dataset.source;   // callers may tag their own message to clear only that one later
}
// D-069 (owner, 2026-11-08): a tap anywhere on the screen closes the notification (a new one shown by that tap stays)
document.addEventListener('pointerdown', () => { if (!$('status').hidden) notify(null); }, true);

// ---------------------------------------------------------------- configuration and libraries
const overlay = await (await fetch('./styles/topo3d.json', { cache: 'no-cache' })).json();
// D-078 (A1): inside the Android app the OSM extract (built by the Pages deploy, not in the repository) is read
// from the live site; the website itself keeps its relative paths.
if (globalThis.Capacitor?.isNativePlatform?.() && overlay.osmExtract?.loader) {
  const live = 'https://eliagil321hike-ops.github.io/hiking-planner/';
  overlay.osmExtract.loader.index = live + overlay.osmExtract.loader.index;
  overlay.osmExtract.loader.base = live + overlay.osmExtract.loader.base;
}
const demMaxzoom = Number(params.get('demz')) || overlay.dem.maxzoomDefault;
const samplingZoom = Math.max(demMaxzoom, overlay.dem.samplingZoom ?? demMaxzoom);
const DEM = { urlTemplate: overlay.dem.tiles, encoding: overlay.dem.encoding, tileSize: overlay.dem.tileSize };

if (typeof maplibregl === 'undefined' || typeof mlcontour === 'undefined') {
  notify(t('error.libs'));
  throw new Error(t('error.libs'));
}

// Hebrew needs the RTL text plugin (official MapLibre example, checked 2026-11-01).
maplibregl.setRTLTextPlugin('https://unpkg.com/@mapbox/mapbox-gl-rtl-text@0.3.0/dist/mapbox-gl-rtl-text.js', true);

const demSource = new mlcontour.DemSource({
  url: DEM.urlTemplate,
  encoding: DEM.encoding,
  maxzoom: demMaxzoom,
  worker: true,
  cacheSize: 100,
  timeoutMs: 10_000,
});
demSource.setupMaplibre(maplibregl);
const contourTiles = demSource.contourProtocolUrl({
  thresholds: overlay.contours.thresholds,
  elevationKey: overlay.contours.elevationKey,
  levelKey: overlay.contours.levelKey,
  contourLayer: overlay.contours.contourLayer,
  extent: 4096,
  buffer: 1,
});
const sampler = createDemSampler({ ...DEM, zoom: samplingZoom, fallbackMinZoom: Math.min(12, samplingZoom) });

// ---------------------------------------------------------------- map
// Camera: the URL hash wins (shared views); otherwise the last remembered view; otherwise Meron.
const lastCam = !location.hash && loadPrefs().camera;
const cam = { ...overlay.camera, ...(lastCam && Array.isArray(lastCam.center) ? lastCam : {}) };
const map = new maplibregl.Map({
  container: 'map',
  style: overlay.base,
  center: cam.center,
  zoom: cam.zoom,
  pitch: cam.pitch,
  bearing: cam.bearing,
  locale: mapLocale(),
  maxPitch: cam.maxPitch,
  hash: true, // camera in the URL: a view can be shared and reproduced exactly
  attributionControl: false, // added bottom-left beside the scale (D-053)
  // ?pr=1 renders fewer pixels on high-DPI screens (performance experiment, D-013)
  ...(Number(params.get('pr')) > 0 ? { pixelRatio: Number(params.get('pr')) } : {}),
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
// "Center on me": asks for location permission only when pressed, one fix, no tracking (SPEC 8.1).
const geolocate = new maplibregl.GeolocateControl({
  positionOptions: { enableHighAccuracy: true, timeout: 15_000 },
  trackUserLocation: false,
  showAccuracyCircle: true,
  fitBoundsOptions: { maxZoom: 14 },
});
map.addControl(geolocate, 'top-right');
geolocate.on('error', () => notify(t('error.location')));
geolocate.on('geolocate', () => notify(null));
// Remember the last view (saved after each move; a URL hash still overrides it).
map.on('moveend', () => {
  const c = map.getCenter();
  savePrefs({ camera: { center: [+c.lng.toFixed(5), +c.lat.toFixed(5)], zoom: +map.getZoom().toFixed(2), pitch: +map.getPitch().toFixed(1), bearing: +map.getBearing().toFixed(1) } });
});
map.on('error', (e) => log(`map error: ${e.error?.message ?? e.error ?? e}`, 'fail'));

// ---------------------------------------------------------------- modules
const ctx = {
  BUILD, DEV, map, overlay, results, perf, log, notify, t, fmtNumber, $,
  sampler, DEM, demMaxzoom, samplingZoom,
  state: { exaggeration: overlay.terrain.exaggeration },
};
Object.assign(ctx, layerHelpers(ctx));
initLayers(ctx);
const view = initView3d(ctx);
map.addControl(view.control, 'top-right');
installThin3d(map);   // D-069: route and day lines thinner in 3D (draped lines look wide and soft when tilted)
const background = initBackground(ctx);
ctx.applyBackground = background.applyBackground;
// Routing (snap to trails): openrouteservice with the owner's embedded key (D-027).
if (overlay.routing?.embeddedKey) {
  ctx.router = createOrsRouter({ key: overlay.routing.embeddedKey, profile: overlay.routing.profile });
}
// D-083 (A6 stage 1): the walking network on the device first (no key, works offline where its tiles were used),
// openrouteservice outside the network's area or when it finds no path. Inside the app the tiles come from the
// live site, like the OSM extract (D-078).
{
  const base = (globalThis.Capacitor?.isNativePlatform?.() ? 'https://eliagil321hike-ops.github.io/hiking-planner/' : '') + 'data/routing/';
  ctx.router = createHybridRouter({ local: createLocalRouter({ base }), remote: ctx.router ?? null });
}
const route = initRoute(ctx);
const menus = initMenus(ctx);
ctx.menus = menus;
initLibrary(ctx);   // My Routes (D-056)
initMarkers(ctx);   // personal points + route marks (D-064)
initNavLift(ctx);   // D-091: map buttons in the bottom right corner clear the panels under them
initCloud(ctx);     // A2 (D-089): accounts + sync of My Routes, folders and points (after library and markers)
initDays(ctx);      // day split (D-065)
initRouteTrail(ctx);   // item 18 (2026-12-13): the map trail drawn inside the route / day lines
initView(ctx);      // view mode (D-066), after initDays: it follows the route figures after the days screen
// D-087: whole trails – search by name, click to select (data from the OSM extract; the live site inside the app)
initTrailSelect(ctx, { base: (globalThis.Capacitor?.isNativePlatform?.() ? 'https://eliagil321hike-ops.github.io/hiking-planner/' : '') + 'data/trails/' });
initSearch(ctx);

// Test/debug handle (used by scripts/e2e_test.py).
globalThis.__topo3d = { map, results, ctx, editor: route.editor, menus };

map.on('load', () => {
  perf.mark('style-loaded');
  try {
    results.topo = applyTopo3d(map, overlay, { contourTiles, demMaxzoom });
  } catch (e) {
    log(`Topo3D overlay failed: ${e.message}`, 'fail');
    throw e;
  }
  ctx.trailSelect.addLayers();   // D-087: a selected whole trail, above the trails and under the route
  route.addRouteLayers();
  ctx.markers.addLayers();   // marked points above everything (D-064)
  ctx.days.addLayers();      // day split layers, shown only on the days screen (D-065)
  ctx.routeTrail.addLayers();   // item 18: above the route and day lines, under the point icons
  // Map credits start folded (an ⓘ button), so they never cover the map above the route dock.
  document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
  ctx.applyGroupsFromUI(); // remembered layer switches and opacities (prefs.js)
  view.applyTerrain();     // remembered 2D/3D and exaggeration
  background.start();
  // Horizon haze like the FATMAP references (sky spec: GL JS ≥ 4.5, checked 2026-11-01).
  if (overlay.sky) map.setSky(Object.fromEntries(Object.entries(overlay.sky).filter(([k]) => !k.startsWith('$'))));
  map.once('idle', () => perf.mark('first-idle'));
});

// D-077 (A1): installable desktop app – shell service worker, update notice (not inside the Android app)
import('./pwa.js').then((m) => m.initPwa(ctx)).catch((e) => log(`pwa: ${e.message}`));
// D-078 (A1): inside the Android app only – back button, GPX to the share sheet
if (globalThis.Capacitor?.isNativePlatform?.()) import('./native.js').then((m) => m.initNative(ctx)).catch((e) => log(`native: ${e.message}`));
// A3 (D-088): offline region packs (Android app only; the button stays hidden on the website)
if (globalThis.Capacitor?.isNativePlatform?.()) import('./offline.js').then((m) => { ctx.offline = m.initOffline(ctx); }).catch((e) => log(`offline: ${e.message}`));

if (DEV) {
  const { initDevtools } = await import('./devtools.js');
  initDevtools(ctx);
}

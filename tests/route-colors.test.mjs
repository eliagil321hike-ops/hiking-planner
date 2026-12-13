// Design update D (2026-12-13): new route / day palettes; saved routes with an old colour open with the mapped colour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROUTE_COLOR, ROUTE_COLORS, OLD_ROUTE_COLORS, routeColorOf, migrateRouteMeta } from '../site/route-colors.js';
import { DAY_COLORS } from '../site/days-core.js';
import { createLibrary, memoryAdapter } from '../site/library-store.js';

const lin = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
export const luminance = (hex) => { const [r, g, b] = rgb(hex).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const saturation = (hex) => {   // HSL saturation
  const c = rgb(hex), mx = Math.max(...c), mn = Math.min(...c), l = (mx + mn) / 2;
  return mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * l - 1));
};

test('route palette: order, default neon green', () => {
  assert.deepEqual(ROUTE_COLORS.map((c) => c.toUpperCase()), ['#39FF14', '#00E5FF', '#FFE500', '#FF85E8', '#FFAA1A', '#C4A1FF']);
  assert.equal(ROUTE_COLOR, ROUTE_COLORS[0]);
});
test('day palette: order, day 2 neon green', () => {
  assert.deepEqual(DAY_COLORS, ['#3DB8FF', '#39FF14', '#FF85E8', '#FFE500', '#C4A1FF', '#FFAA1A', '#00E5FF', '#00FFB0']);
});
for (const c of new Set([...ROUTE_COLORS, ...DAY_COLORS].map((x) => x.toUpperCase()))) {
  test(`${c}: 100 % saturated, luminance ≥ 0.42`, () => {
    assert.ok(Math.abs(saturation(c) - 1) < 1e-9, `saturation ${saturation(c)}`);
    assert.ok(luminance(c) >= 0.42, `luminance ${luminance(c).toFixed(3)}`);
  });
}

test('old → new colour mapping', () => {
  assert.equal(routeColorOf('#ff2bd6'), '#ff85e8');
  assert.equal(routeColorOf('#ff6a00'), '#ffaa1a');
  assert.equal(routeColorOf('#7c4dff'), '#c4a1ff');
  for (const same of ['#39ff14', '#00e5ff', '#ffe500']) assert.equal(routeColorOf(same), same);
  assert.equal(routeColorOf('#FF2BD6'), '#ff85e8', 'hex case ignored');
  for (const c of ROUTE_COLORS) assert.equal(routeColorOf(c), c);
  assert.equal(Object.keys(OLD_ROUTE_COLORS).length, 3);
  assert.equal(routeColorOf(undefined), ROUTE_COLOR);
});

test('library records with old colours are read with the mapped colour', async () => {
  const adapter = memoryAdapter();
  const lib = createLibrary(adapter);
  const base = { folderId: null, editor: { version: 1, profile: 'foot-hiking', state: { vertices: [{ lon: 35, lat: 33, mode: null }, { lon: 35.01, lat: 33.01, mode: 'free' }], waypoints: [] }, cache: {} },
    geometry: [[35, 33], [35.01, 33.01]], profile: [], stats: { distance: 1, ascent: 0, descent: 0, min: 0, max: 0 }, bbox: [35, 33, 35.01, 33.01] };
  const want = { '#ff2bd6': '#ff85e8', '#ff6a00': '#ffaa1a', '#7c4dff': '#c4a1ff', '#39ff14': '#39ff14', '#00e5ff': '#00e5ff', '#ffe500': '#ffe500' };
  const ids = {};
  for (const old of Object.keys(want)) ids[old] = (await lib.createRoute({ ...base, name: old, color: old })).id;
  for (const [old, neu] of Object.entries(want)) assert.equal((await lib.getRoute(ids[old])).color, neu, `getRoute ${old}`);
  const listed = Object.fromEntries((await lib.listRoutes()).map((r) => [r.name, r.color]));
  for (const [old, neu] of Object.entries(want)) assert.equal(listed[old], neu, `listRoutes ${old}`);
  // the stored record is untouched until it is written again
  assert.equal((await adapter.get('routes', ids['#ff2bd6'])).color, '#ff2bd6');
  await lib.renameRoute(ids['#ff2bd6'], 'renamed');
  assert.equal((await adapter.get('routes', ids['#ff2bd6'])).color, '#ff85e8');
});

test('current draft: old colour mapped, a saved route stays saved', () => {
  const state = { vertices: [{ lon: 35, lat: 33, mode: null }], waypoints: [] };
  for (const [old, neu] of Object.entries(OLD_ROUTE_COLORS)) {
    const meta = { name: 'x', color: old, savedId: 'id1', savedSig: JSON.stringify([state, 'x', old]) };
    const m = migrateRouteMeta(meta);
    assert.equal(m.color, neu);
    assert.equal(m.savedSig, JSON.stringify([state, 'x', neu]));
    assert.equal(m.savedId, 'id1');
  }
  const unchanged = { name: 'y', color: '#00e5ff', savedSig: 'z' };
  assert.equal(migrateRouteMeta(unchanged), unchanged);
  assert.deepEqual(migrateRouteMeta({ color: '#7c4dff' }), { color: '#c4a1ff' });
  assert.equal(migrateRouteMeta({}).color, undefined);
});

test('day badge numbers are dark and readable on every day colour (≥ 4.5:1)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../site/days.js', import.meta.url), 'utf8');
  const m = src.match(/id: 'days-badge-n'[\s\S]*?'text-color': '(#[0-9a-fA-F]{6})'/);
  assert.ok(m, 'badge text colour not found');
  const ratio = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const c of DAY_COLORS) assert.ok(ratio(m[1], c) >= 4.5, `${m[1]} on ${c}: ${ratio(m[1], c).toFixed(2)}`);
});

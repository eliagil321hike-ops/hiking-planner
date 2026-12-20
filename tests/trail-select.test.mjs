// D-087: whole-trail search and selection (site/trail-select.js) with a fake map and fake data files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initTrailSelect } from '../site/trail-select.js';

const INDEX = { version: 7, trails: [
  { id: 1, name: 'שביל ישראל', names: ['שביל ישראל', 'Israel National Trail'], kind: 'int', km: 1050, bbox: [34.2, 29.5, 35.6, 33.2] },
  { id: 2, name: 'Kungsleden', names: ['Kungsleden'], kind: 'kungsleden', km: 440, bbox: [14.9, 65.8, 18.8, 68.4] },
  { id: 3, name: 'Södra Kungsleden', names: ['Södra Kungsleden'], kind: 'national', km: 340, bbox: [12.2, 61.1, 13.6, 63.3] },
] };
const LINE = { type: 'MultiLineString', coordinates: [[[18.8, 68.35], [18.6, 68.29]]] };

function fakeMap(rendered = []) {
  const handlers = {}, data = { current: null }, fitted = [];
  const map = {
    on: (ev, fn) => { handlers[ev] = fn; },
    getSource: (id) => (id === 'trail-selected' ? { setData: (d) => { data.current = d; } } : null),
    getLayer: (id) => ['topo-hike-line', 'trail-selected'].includes(id),
    getPaintProperty: () => '#8b1e2b',
    addSource() {}, addLayer() {},
    fitBounds: (b) => fitted.push(b),
    queryRenderedFeatures: (_box, { layers }) => rendered.filter((f) => layers.includes(f.layer.id)),
    querySourceFeatures: () => [],
  };
  return { map, handlers, data, fitted };
}
const fetchImpl = async (u) => {
  if (u.endsWith('index.json')) return new Response(JSON.stringify(INDEX));
  if (u.endsWith('/2.json')) return new Response(JSON.stringify(LINE));
  return new Response('', { status: 404 });
};
const ctxOf = (map, extra = {}) => ({ map, results: {}, ...extra });

test('search: by any name, case/accents ignored, exact name first', async () => {
  const { map } = fakeMap();
  const ts = initTrailSelect(ctxOf(map), { base: 'x/', fetchImpl });
  assert.deepEqual((await ts.search('kungsleden')).map((e) => e.id), [2, 3]);
  assert.deepEqual((await ts.search('Sodra')).map((e) => e.id), [3], 'ö matches o');
  assert.deepEqual((await ts.search('israel trail')).map((e) => e.id), [1], 'all words, any order of names');
  assert.deepEqual((await ts.search('שביל ישראל')).map((e) => e.id), [1]);
  assert.deepEqual(await ts.search('ku'), [], 'at least 3 letters');
});

test('select from search: whole line drawn, map fitted to the trail', async () => {
  const { map, data, fitted } = fakeMap();
  const ctx = ctxOf(map);
  const ts = initTrailSelect(ctx, { base: 'x/', fetchImpl });
  await ts.select(2, { fit: true });
  assert.equal(data.current.features[0].properties.kind, 'kungsleden');
  assert.deepEqual(data.current.features[0].geometry, LINE);
  assert.deepEqual(fitted[0], [[14.9, 65.8], [18.8, 68.4]]);
  assert.deepEqual(ctx.results.trailSelected, { id: 2, name: 'Kungsleden', kind: 'kungsleden', whole: true, lines: 1 });
});

test('click: a long trail selects it; elsewhere clears; not while drawing a route', async () => {
  const section = { layer: { id: 'topo-hike-line' }, properties: { trail: 2, kind: 'kungsleden', name: 'Kungsleden Etapp 1' } };
  const m = fakeMap([section]);
  const ctx = ctxOf(m.map, { routeLib: { isPlanning: () => false }, markers: { mode: () => null } });
  initTrailSelect(ctx, { base: 'x/', fetchImpl });
  m.handlers.click({ point: { x: 10, y: 10 } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctx.results.trailSelected?.id, 2);
  const empty = fakeMap([]);
  const ctx2 = ctxOf(empty.map, { routeLib: { isPlanning: () => false }, markers: { mode: () => null } });
  const ts2 = initTrailSelect(ctx2, { base: 'x/', fetchImpl });
  await ts2.select(2);
  empty.handlers.click({ point: { x: 10, y: 10 } });
  assert.equal(ctx2.results.trailSelected, null, 'click elsewhere clears');
  const plan = fakeMap([section]);
  const ctx3 = ctxOf(plan.map, { routeLib: { isPlanning: () => true }, markers: { mode: () => null } });
  initTrailSelect(ctx3, { base: 'x/', fetchImpl });
  plan.handlers.click({ point: { x: 10, y: 10 } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctx3.results.trailSelected, null, 'drawing a route: the click is a route point');
});

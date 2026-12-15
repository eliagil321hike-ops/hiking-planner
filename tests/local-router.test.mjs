// Unit tests for local routing (D-083): scripts/routing_tiles.py builds tiles from a tiny network, then
// site/local-router.js routes over them through a fake fetch (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalRouter, createHybridRouter } from '../site/local-router.js';

const dir = mkdtempSync(join(tmpdir(), 'routing-'));
const way = (highway, coords, extra = {}) => JSON.stringify({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: { highway, ...extra } });
// P (35.08, 33.05) → Q (35.12, 33.05) crosses the tile edge at 35.1. Straight: a main road (factor 4);
// round: a path over (35.10, 33.06), ~25 % longer but much "cheaper" for walking → the path must win.
writeFileSync(join(dir, 'walk.geojsonseq'), [
  way('primary', [[35.08, 33.05], [35.10, 33.05], [35.12, 33.05]]),
  way('path', [[35.08, 33.05], [35.10, 33.06]]),
  way('path', [[35.10, 33.06], [35.12, 33.05]]),
  way('footway', [[35.09, 33.07], [35.11, 33.07]], { foot: 'no' }),             // not walkable → not in the data
  way('track', [[35.30, 33.30], [35.31, 33.30]]),                                // an island, not connected
  way('path', [[35.08, 33.05], [35.08, 33.05]]),                                 // zero length → dropped
].map((l) => `\x1e${l}`).join('\n'));
execFileSync('python3', ['scripts/routing_tiles.py', join(dir, 'out'), 'test1', `israel=${join(dir, 'walk.geojsonseq')}@2026-12-13T00:00:00Z`], { stdio: 'pipe' });

function fakeFetch() {
  const calls = [];
  const fn = async (u) => {
    const path = new URL(u).pathname.replace(/^\/data\/routing\//, '');
    calls.push(path);
    const file = join(dir, 'out', path);
    if (!existsSync(file)) return new Response('no', { status: 404 });
    return new Response(readFileSync(file));
  };
  return { fn, calls };
}
const near = (p, q, m = 5) => Math.hypot((p[0] - q[0]) * 93_000, (p[1] - q[1]) * 111_000) < m;

test('builder: index lists the tiles on both sides of the tile edge; foot=no left out', () => {
  const idx = JSON.parse(readFileSync(join(dir, 'out/index.json'), 'utf8'));
  assert.equal(idx.format, 1);
  assert.equal(idx.version, 'test1');
  assert.deepEqual(idx.tiles, ['350_330', '351_330', '353_333'].sort());
  assert.equal(idx.regions[0].name, 'israel');
  assert.equal(idx.regions[0].edges, 4, 'road + 2 paths + island; foot=no and zero length dropped');
});

test('route follows the path, not the main road, across two tiles; snaps onto the line', async () => {
  const f = fakeFetch();
  const r = createLocalRouter({ base: 'http://x/data/routing/', fetchImpl: f.fn, cache: null });
  const g = await r.route([35.0801, 33.0502], [35.1199, 33.0501]);
  assert.ok(near(g[0], [35.0801, 33.0502], 25), `start snapped onto the nearest line: ${g[0]}`);
  assert.ok(near(g.at(-1), [35.1199, 33.0501], 15), `end: ${g.at(-1)}`);
  assert.ok(g.some((p) => near(p, [35.10, 33.06])), 'passes the path corner');
  assert.ok(!g.some((p) => near(p, [35.10, 33.05])), 'does not take the main road');
  assert.ok(f.calls.includes('t/350_330.bin') || f.calls.some((c) => c.startsWith('t/350_330.bin')));
  assert.ok(r.covers([35.08, 33.05]) && !r.covers([34.0, 31.0]));
});

test('a point in the middle of a line routes along it (same edge)', async () => {
  const r = createLocalRouter({ base: 'http://x/data/routing/', fetchImpl: fakeFetch().fn, cache: null });
  const g = await r.route([35.302, 33.3001], [35.308, 33.2999]);
  assert.equal(g.length, 2);
  assert.ok(near(g[0], [35.302, 33.30]) && near(g[1], [35.308, 33.30]));
});

test('not connected → NO_PATH; far from any path → NO_PATH; no data → NO_DATA', async () => {
  const r = createLocalRouter({ base: 'http://x/data/routing/', fetchImpl: fakeFetch().fn, cache: null });
  await assert.rejects(r.route([35.08, 33.05], [35.305, 33.30]), (e) => e.code === 'NO_PATH');
  await assert.rejects(r.route([35.08, 33.05], [35.08, 33.02]), (e) => e.code === 'NO_PATH', '3 km from any path');
  const none = createLocalRouter({ base: 'http://x/nothing/', fetchImpl: async () => new Response('', { status: 404 }), cache: null });
  await assert.rejects(none.route([35.08, 33.05], [35.12, 33.05]), (e) => e.code === 'NO_DATA');
});

test('tiles are kept: a second route in the same area downloads nothing; offline uses the kept copies', async () => {
  const store = new Map();
  store.set('http://x/data/routing/t/350_330.bin?v=old', new Response('x'));
  const cache = { open: async () => ({ match: async (u) => store.get(u)?.clone(), put: async (u, res) => { store.set(u, res); },
    keys: async () => [...store.keys()].map((url) => ({ url })), delete: async (r) => store.delete(r.url) }) };
  const f = fakeFetch();
  const r1 = createLocalRouter({ base: 'http://x/data/routing/', fetchImpl: f.fn, cache });
  await r1.route([35.08, 33.05], [35.12, 33.05]);
  const tilesFetched = f.calls.filter((c) => c.startsWith('t/')).length;
  assert.ok(tilesFetched >= 2);
  const offline = async () => { throw new TypeError('Failed to fetch'); };
  const r2 = createLocalRouter({ base: 'http://x/data/routing/', fetchImpl: offline, cache });
  const g = await r2.route([35.08, 33.05], [35.12, 33.05]);
  assert.ok(g.some((p) => near(p, [35.10, 33.06])), 'routed offline from the kept tiles');
  assert.ok(![...store.keys()].some((u) => u.endsWith('v=old')), 'tiles of an older build removed');
});

test('hybrid: local inside the data, openrouteservice outside it or when local finds nothing', async () => {
  const local = createLocalRouter({ base: 'http://x/data/routing/', fetchImpl: fakeFetch().fn, cache: null });
  const asked = [];
  const remote = { name: 'openrouteservice', profile: 'foot-hiking', attribution: 'ors', route: async (a, b) => { asked.push([a, b]); return [a, b]; } };
  const h = createHybridRouter({ local, remote });
  await h.route([35.08, 33.05], [35.12, 33.05]);
  assert.equal(h.last, 'local');
  assert.equal(asked.length, 0);
  await h.route([34.0, 31.0], [34.01, 31.01]);
  assert.equal(h.last, 'openrouteservice', 'outside the data');
  await h.route([35.08, 33.05], [35.305, 33.30]);
  assert.equal(h.last, 'openrouteservice', 'local NO_PATH → remote');
  assert.equal(h.attribution, 'ors');
  const only = createHybridRouter({ local, remote: null });
  await assert.rejects(only.route([34.0, 31.0], [34.01, 31.01]), (e) => e.code === 'NO_PATH');
});

test('offline with only some tiles kept: routes over the kept ones; nothing kept under the points → NETWORK', async () => {
  // Kept: index + tile 351_330 only. The margin around the route also wants 350_330 (never downloaded).
  const store = new Map();
  const put = (u, file) => store.set(u, new Response(readFileSync(join(dir, 'out', file))));
  put('http://x/data/routing/index.json', 'index.json');
  put('http://x/data/routing/t/351_330.bin?v=test1', 't/351_330.bin');
  const cache = { open: async () => ({ match: async (u) => store.get(u)?.clone(), put: async () => {}, keys: async () => [], delete: async () => true }) };
  const offline = async () => { throw new TypeError('Failed to fetch'); };
  const r = createLocalRouter({ base: 'http://x/data/routing/', fetchImpl: offline, cache });
  const g = await r.route([35.1005, 33.0598], [35.1195, 33.0502]);
  assert.ok(near(g[0], [35.1005, 33.0598], 25) && near(g.at(-1), [35.1195, 33.0502], 25), 'routed inside the kept tile');
  const none = createLocalRouter({ base: 'http://x/data/routing/', fetchImpl: offline, cache });
  await assert.rejects(none.route([35.3005, 33.3001], [35.3095, 33.2999]), (e) => e.code === 'NETWORK', 'both points in a tile never downloaded');
});

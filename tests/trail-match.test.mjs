// Item 18 (2026-12-13): the trail drawn inside the route line — matching the route to map trails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchRoute, snappedChains, smooth, splitByDays, needsHalo, contrast, MATCH } from '../site/trail-match.js';

// local metres → lon/lat around 33°N 35.4°E
const LAT0 = 33, LON0 = 35.4, KY = 6371008.8 * Math.PI / 180, KX = KY * Math.cos(LAT0 * Math.PI / 180);
const ll = ([x, y]) => [LON0 + x / KX, LAT0 + y / KY];
const line = (...pts) => pts.map(ll);
const seg = (geometry, snapped = true) => ({ geometry, snapped });

test('route along a trail 3 m off its centre: one run over the whole route', () => {
  const runs = matchRoute([seg(line([0, 3], [500, 3]))], [{ key: 'path', prio: 2, lines: [line([-50, 0], [600, 0])] }]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].key, 'path');
  assert.ok(runs[0].from < 1 && runs[0].to > 499, `${runs[0].from}–${runs[0].to}`);
});

test('a trail further than 10 m is not matched; one at 9 m is', () => {
  const far = matchRoute([seg(line([0, 12], [300, 12]))], [{ key: 'path', prio: 2, lines: [line([0, 0], [300, 0])] }]);
  assert.equal(far.length, 0);
  const near = matchRoute([seg(line([0, 9], [300, 9]))], [{ key: 'path', prio: 2, lines: [line([0, 0], [300, 0])] }]);
  assert.equal(near.length, 1);
  assert.equal(MATCH.maxDist, 10);
});

test('a crossing trail is not taken (direction must agree)', () => {
  const runs = matchRoute([seg(line([0, 0], [400, 0]))], [{ key: 'track', prio: 1, lines: [line([200, -300], [200, 300])] }]);
  assert.deepEqual(runs, []);
});

test('the trail the map draws on top wins: Israel Trail over a marked trail on the same path', () => {
  const runs = matchRoute([seg(line([0, 0], [400, 0]))], [
    { key: 'marked:#d32f2f', prio: 4, lines: [line([0, 1], [400, 1])] },
    { key: 'int', prio: 7, lines: [line([0, 2], [400, 2])] }]);
  assert.deepEqual(runs.map((r) => r.key), ['int']);
});

test('route that leaves one trail for another: two runs, switching near the junction', () => {
  const runs = matchRoute([seg(line([0, 0], [300, 0], [300, 300]))], [
    { key: 'marked:#1e63c4', prio: 4, lines: [line([-20, 0], [305, 0])] },
    { key: 'track', prio: 1, lines: [line([300, -5], [300, 320])] }]);
  assert.deepEqual(runs.map((r) => r.key), ['marked:#1e63c4', 'track']);
  assert.ok(Math.abs(runs[0].to - 300) < 15 && Math.abs(runs[1].from - 300) < 15, `${runs[0].to} ${runs[1].from}`);
});

test('straight-line (free) segments get no inner line; distances count the whole route', () => {
  const t = [{ key: 'path', prio: 2, lines: [line([-10, 0], [1000, 0])] }];
  const runs = matchRoute([seg(line([0, 0], [200, 0]), false), seg(line([200, 0], [400, 0]))], t);
  assert.equal(runs.length, 1);
  assert.ok(Math.abs(runs[0].from - 200) < 1 && Math.abs(runs[0].to - 400) < 1, `${runs[0].from}–${runs[0].to}`);
});

test('the inner line uses the route geometry (sits in the route line, not on the tile coordinates)', () => {
  const route = line([0, 4], [100, 4], [200, 4]);
  const [r] = matchRoute([seg(route)], [{ key: 'path', prio: 2, lines: [line([-10, 0], [210, 0])] }]);
  for (const p of r.coords) assert.ok(Math.abs((p[1] - LAT0) * KY - 4) < 0.01, 'on the route');
});

test('no trail near the route: no runs; empty inputs', () => {
  assert.deepEqual(matchRoute([seg(line([0, 0], [100, 0]))], []), []);
  assert.deepEqual(matchRoute([], [{ key: 'path', prio: 2, lines: [line([0, 0], [10, 0])] }]), []);
});

test('consecutive snapped segments form one chain; a free one breaks it', () => {
  const c = snappedChains([seg(line([0, 0], [100, 0])), seg(line([100, 0], [200, 0])), seg(line([200, 0], [300, 0]), false), seg(line([300, 0], [400, 0]))]);
  assert.equal(c.length, 2);
  assert.equal(c[0].coords.length, 3);
  assert.ok(Math.abs(c[1].dist[0] - 300) < 1.5);   // geodesic (ellipsoid) vs the sphere used here: 0.2 %
});

test('smoothing: a short gap between the same trail is filled, a short stray run dropped', () => {
  const ds = Array.from({ length: 40 }, (_, i) => i * 4);
  const lab = ds.map((d) => (d >= 60 && d < 76 ? null : 'a'));
  lab[30] = 'b';   // 4 m of another trail
  smooth(lab, ds);
  assert.ok(lab.every((x) => x === 'a'), lab.join(','));
  const lab2 = ds.map((d) => (d < 12 ? 'c' : null));
  smooth(lab2, ds);
  assert.ok(lab2.every((x) => x === null));
});

test('runs are cut at day boundaries', () => {
  const runs = [{ key: 'path', from: 0, to: 300, coords: line([0, 0], [300, 0]) }];
  const parts = splitByDays(runs, [{ from: 0, to: 100 }, { from: 100, to: 400 }]);
  assert.deepEqual(parts.map((p) => [p.day, Math.round(p.from), Math.round(p.to)]), [[0, 0, 100], [1, 100, 300]]);
  const x = (parts[0].coords.at(-1)[0] - LON0) * KX;
  assert.ok(Math.abs(x - 100) < 1, `boundary at ${x}`);
  assert.equal(splitByDays(runs, null)[0].day, null);
});

test('halo rule: below 1.5:1 only', () => {
  assert.ok(needsHalo('#c4a447', '#3DB8FF'));   // marked yellow on day 1 blue, 1.09:1
  assert.ok(needsHalo('#e3893f', '#FF85E8'));   // Israel Trail on pink, 1.23:1
  assert.ok(!needsHalo('#5a5550', '#39FF14'));  // path on neon green
  assert.ok(!needsHalo('#e3893f', '#39FF14'));  // Israel Trail on neon green, 1.77:1
  assert.ok(Math.abs(contrast('#000000', '#ffffff') - 21) < 1e-9);
});

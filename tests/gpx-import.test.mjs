// D-092: GPX import (site/gpx-import.js): reading files, thinning, joining day tracks, marks and lodgings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGpx, importTrack, joinTracks, simplifyIdx, thin, distM, MAX_VERTICES } from '../site/gpx-import.js';
import { routeToGpx, pointsToGpx } from '../site/gpx.js';

// a wiggly line ~6 km long, 1200 points
const line = Array.from({ length: 1200 }, (_, i) => [35.2 + i * 0.00005, 32.8 + Math.sin(i / 40) * 0.002, 300 + i * 0.1]);

test('reads tracks, routes and waypoints; entities, CDATA and namespace prefixes', () => {
  const g = parseGpx(`<?xml version="1.0"?><gpx:gpx xmlns:gpx="http://www.topografix.com/GPX/1/1"><gpx:metadata><gpx:name>Trip &amp; Co</gpx:name></gpx:metadata>
    <gpx:wpt lat="32.8" lon="35.2"><gpx:ele>310</gpx:ele><gpx:name><![CDATA[Ein <Gev>]]></gpx:name><gpx:sym>Drinking Water</gpx:sym></gpx:wpt>
    <gpx:trk><gpx:name>Day 1</gpx:name><gpx:trkseg><gpx:trkpt lat="32.8" lon="35.2"><gpx:ele>300</gpx:ele><gpx:name>pt</gpx:name></gpx:trkpt><gpx:trkpt lat='32.81' lon='35.21'/></gpx:trkseg></gpx:trk>
    <gpx:rte><gpx:name>R</gpx:name><gpx:rtept lat="1" lon="2"/><gpx:rtept lat="1.1" lon="2.1"/></gpx:rte></gpx:gpx>`);
  assert.equal(g.name, 'Trip & Co');
  assert.deepEqual(g.tracks.map((t) => [t.name, t.points.length]), [['Day 1', 2], ['R', 2]]);
  assert.deepEqual(g.tracks[0].points[0], [35.2, 32.8, 300]);
  assert.equal(g.tracks[0].points[1][2], null);
  assert.deepEqual(g.waypoints[0], { name: 'Ein <Gev>', lon: 35.2, lat: 32.8, ele: 310, sym: 'drinking water' });
});

test('not a GPX file is refused; a track of one point is skipped', () => {
  assert.throws(() => parseGpx('<kml></kml>'), /not-gpx/);
  assert.equal(parseGpx('<gpx><trk><trkseg><trkpt lat="1" lon="1"/></trkseg></trk></gpx>').tracks.length, 0);
});

test('thinning keeps the shape: no original point more than the tolerance off the edit line', () => {
  const { idx, tol } = thin(line);
  assert.ok(idx.length >= 2 && idx.length <= MAX_VERTICES, `${idx.length}`);
  assert.equal(idx[0], 0); assert.equal(idx.at(-1), line.length - 1);
  const again = simplifyIdx(line, tol);
  assert.deepEqual(again, idx);
  // every dropped point lies near the kept polyline
  const kept = idx.map((i) => line[i]);
  for (let i = 0; i < line.length; i += 37) {
    const d = Math.min(...kept.map((k) => distM(k, line[i])), ...kept.slice(1).map((k, j) => {
      const a = kept[j], b = k, t = Math.max(0, Math.min(1, ((line[i][0] - a[0]) * (b[0] - a[0]) + (line[i][1] - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1)));
      return distM(line[i], [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }));
    assert.ok(d <= tol + 0.5, `point ${i}: ${d.toFixed(1)} m > ${tol} m`);
  }
});

test('our own export comes back: edit points free, marks with their symbol, day split from the lodgings', () => {
  const profile = line.map(([lon, lat, e], i) => [lon, lat, i * 5, e]);
  const rec = { name: 'טרק', updatedAt: '2026-12-21T10:00:00Z', profile,
    editor: { state: { vertices: [], waypoints: [{ id: 'w1', lon: line[300][0], lat: line[300][1], name: 'מעיין', icon: 'spring', note: '' }] } },
    daySplits: { version: 1, lodgings: [{ lon: line[600][0], lat: line[600][1], name: 'חניון לילה' }] } };
  const g = parseGpx(routeToGpx(rec));
  assert.equal(g.tracks.length, 2);                                   // one track per day
  const pts = joinTracks(g.tracks);
  assert.equal(pts.length, line.length);                              // the shared boundary point counted once
  const r = importTrack(pts, g.waypoints, { newId: () => 'x' });
  assert.equal(r.vertices[0].mode, null);
  assert.ok(r.vertices.slice(1).every((v) => v.mode === 'free'));
  assert.deepEqual(r.waypoints.map((w) => [w.name, w.icon]), [['מעיין', 'spring']]);
  assert.deepEqual(r.daySplits.lodgings.map((l) => l.name), ['חניון לילה']);
});

test('waypoints far from the track are left out; unknown symbols become "general"', () => {
  const far = { name: 'elsewhere', lon: 34, lat: 31, ele: null, sym: 'tent' };
  const odd = { name: 'x', lon: line[10][0], lat: line[10][1], ele: null, sym: 'flag, blue' };
  const r = importTrack(line, [far, odd]);
  assert.deepEqual(r.waypoints.map((w) => [w.name, w.icon]), [['x', 'general']]);
  assert.equal(r.daySplits, null);
  assert.ok(pointsToGpx([]).includes('<gpx'));
});

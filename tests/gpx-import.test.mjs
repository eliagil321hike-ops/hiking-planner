// D-092: GPX import (site/gpx-import.js): reading files, thinning, joining day tracks, marks and lodgings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGpx, importTrack, joinTracks, simplifyIdx, distM } from '../site/gpx-import.js';
import { RouteEditor } from '../site/vendor/editor/editor.js';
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

test('D-093: only a start and an end; the line is the file line exactly, kept through a save', () => {
  const r = importTrack(line, []);
  assert.deepEqual(r.vertices.map((v) => v.mode), [null, 'snap']);
  const ed = new RouteEditor('foot-hiking');
  ed.load({ vertices: r.vertices, waypoints: [] }, r.cache);
  const segs = ed.segments();
  assert.equal(segs.length, 1); assert.equal(segs[0].status, 'ok'); assert.equal(segs[0].imported, true);
  assert.deepEqual(ed.geometry(), line.map((p) => [p[0], p[1]]));
  assert.equal(ed.pendingRequests().length, 0);                       // nothing to route
  const d = JSON.parse(JSON.stringify(ed.toDraft()));                  // saved with the route
  const ed2 = new RouteEditor('foot-hiking');
  ed2.load(d.state, d.cache);
  assert.equal(ed2.segments()[0].imported, true);
  assert.equal(ed2.geometry().length, line.length);
});

test('a very long track is reduced within 1 m; repeated points dropped', () => {
  const long = Array.from({ length: 12000 }, (_, i) => [10 + i * 0.00002, 60 + Math.sin(i / 50) * 0.001]);
  const r = importTrack([long[0], ...long], []);
  const g = Object.values(r.cache)[0].geometry;
  assert.ok(g.length <= 12000 && g.length >= 2);
  const idx = simplifyIdx(long, 1);
  assert.ok(idx.length < long.length);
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
  assert.equal(r.vertices.length, 2);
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

test('D-094: a drag on an imported track keeps the file shape beyond about 1 km each side', async () => {
  const { cutImported, distM } = await import('../site/gpx-import.js');
  const line = Array.from({ length: 401 }, (_, i) => [18 + i * 0.0005, 67]);   // ~8.7 km east, ~21.7 m a step
  const grab = line[200];
  const { head, tail } = cutImported(line, grab, 1000);
  assert.ok(head && tail);
  assert.deepEqual(head[0], line[0]);
  assert.deepEqual(tail.at(-1), line.at(-1));
  const before = distM(head.at(-1), grab), after = distM(grab, tail[0]);
  assert.ok(before >= 1000 && before < 1030, `head cut ${before}`);
  assert.ok(after >= 1000 && after < 1030, `tail cut ${after}`);
  const nearStart = cutImported(line, line[10], 1000);
  assert.equal(nearStart.head, null);
  assert.ok(nearStart.tail);
  const nearEnd = cutImported(line, line[395], 1000);
  assert.equal(nearEnd.tail, null);
  assert.ok(nearEnd.head);
});

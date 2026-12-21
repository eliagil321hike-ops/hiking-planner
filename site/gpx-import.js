// GPX import (D-092, D-093). The "+" menu → "ייבוא GPX": a file's track keeps its exact shape and shows as a clean
// line with only a start and an end point (D-093, like Komoot); it can be split into days, extended and saved. Waypoints become route marks;
// lodgings written by our own export (type "lodging") become the day split again.
// Pure functions (no DOM): a small tolerant reader is enough for GPX 1.0 / 1.1 from apps and devices.

import { isMarkIcon } from './marker-icons.js';
import { SPLIT_VERSION, cleanSplit } from './days-core.js';
import { segmentKey } from './vendor/editor/editor.js';

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unesc = (s) => String(s ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => (e[0] === '#'
    ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()] ?? m)).trim();
// elements may carry a namespace prefix (gpx:trkpt)
const tagRe = (name, flags = 'g') => new RegExp(`<(?:\\w+:)?${name}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}\\s*>)`, flags);
const child = (body, name) => { const m = tagRe(name, '').exec(body ?? ''); return m ? unesc(m[2]) : ''; };
const attr = (attrs, name) => { const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`).exec(attrs); return m ? Number(m[1]) : NaN; };
// a track's own name, not the name of a point inside it
const ownName = (body) => child(String(body ?? '').replace(tagRe('(?:trkseg|rtept|trkpt)'), ''), 'name');

function points(body, name) {
  const out = [];
  for (const m of String(body ?? '').matchAll(tagRe(name))) {
    const lat = attr(m[1], 'lat'), lon = attr(m[1], 'lon');
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const e = Number.parseFloat(child(m[2], 'ele'));
    out.push([lon, lat, Number.isFinite(e) ? e : null]);
  }
  return out;
}

/** GPX text → { name, tracks: [{ name, points: [[lon, lat, ele|null]] }], waypoints: [{ name, lon, lat, ele, sym }] }. */
export function parseGpx(text) {
  const src = String(text ?? '');
  if (!/<(?:\w+:)?gpx\b/i.test(src)) throw new Error('not-gpx');
  const meta = tagRe('metadata', '').exec(src);
  const tracks = [];
  for (const m of src.matchAll(tagRe('trk'))) {
    const pts = points(m[2], 'trkpt');
    if (pts.length >= 2) tracks.push({ name: ownName(m[2]), points: pts });
  }
  for (const m of src.matchAll(tagRe('rte'))) {
    const pts = points(m[2], 'rtept');
    if (pts.length >= 2) tracks.push({ name: ownName(m[2]), points: pts });
  }
  const waypoints = [];
  for (const m of src.matchAll(tagRe('wpt'))) {
    const lat = attr(m[1], 'lat'), lon = attr(m[1], 'lon');
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const e = Number.parseFloat(child(m[2], 'ele'));
    waypoints.push({ name: child(m[2], 'name').slice(0, 80), lon, lat, ele: Number.isFinite(e) ? e : null,
      sym: (child(m[2], 'type') || child(m[2], 'sym')).toLowerCase() });
  }
  return { name: (meta ? child(meta[2], 'name') : '') || tracks[0]?.name || '', tracks, waypoints };
}

// ---------------------------------------------------------------- geometry
const R = 6371008.8, rad = Math.PI / 180;
export function distM(a, b) {
  const dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
// distance (m) of p from segment a–b, in a local flat frame (fine at track scale)
function segDist(p, a, b) {
  const k = Math.cos(a[1] * rad) * R * rad, m = R * rad;
  const ax = 0, ay = 0, bx = (b[0] - a[0]) * k, by = (b[1] - a[1]) * m, px = (p[0] - a[0]) * k, py = (p[1] - a[1]) * m;
  const L = bx * bx + by * by;
  const t = L ? Math.max(0, Math.min(1, ((px - ax) * bx + (py - ay) * by) / L)) : 0;
  return Math.hypot(px - t * bx, py - t * by);
}
/** Douglas–Peucker (iterative): the indexes kept so no dropped point is more than tol metres off the line. */
export function simplifyIdx(pts, tol) {
  if (pts.length <= 2) return pts.map((_, i) => i);
  const keep = new Uint8Array(pts.length); keep[0] = 1; keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let best = -1, bi = -1;
    for (let i = s + 1; i < e; i++) { const d = segDist(pts[i], pts[s], pts[e]); if (d > best) { best = d; bi = i; } }
    if (best > tol) { keep[bi] = 1; stack.push([s, bi], [bi, e]); }
  }
  const out = [];
  keep.forEach((k, i) => { if (k) out.push(i); });
  return out;
}
/** Tracks one after another (each starting where the previous ended, as in our day-by-day export) → one line. */
export function joinTracks(tracks) {
  const out = [];
  for (const t of tracks) {
    const p = t.points;
    if (out.length && distM(out[out.length - 1], p[0]) < 1) out.push(...p.slice(1)); else out.push(...p);
  }
  return out;
}

const SYM = { lodging: 'lodging', campsite: 'tent', camp: 'tent', tent: 'tent', 'drinking water': 'tap', water: 'tap',
  spring: 'spring', 'scenic area': 'viewpoint', viewpoint: 'viewpoint', 'parking area': 'parking', parking: 'parking',
  summit: 'peak', peak: 'peak', shelter: 'shelter', ruins: 'ruins', waterfall: 'waterfall', picnic: 'picnic', 'picnic area': 'picnic' };
const iconOf = (sym) => { const k = SYM[sym] ?? sym; return isMarkIcon(k) ? k : 'general'; };

/**
 * A track (points) + the file's waypoints → what the route editor loads (D-093, owner: "no points at all, only a
 * start and an end"): two vertices, start and end, joined by ONE segment whose geometry is the file's line exactly
 * (stored like a routed segment, marked imported). { vertices, cache, waypoints (marks near the line), daySplits|null, kept }.
 */
export const MAX_LINE_POINTS = 5000;
export function importTrack(pts, waypoints = [], { newId = () => Math.random().toString(36).slice(2, 10), near = 300, profile = 'foot-hiking' } = {}) {
  if (!Array.isArray(pts) || pts.length < 2) throw new Error('no-track');
  let line = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]).map((p) => [p[0], p[1]]);
  if (line.length > MAX_LINE_POINTS) line = simplifyIdx(line, 1).map((i) => line[i]);   // within 1 m: keeps the size sane
  if (line.length < 2) throw new Error('no-track');
  const a = line[0], b = line.at(-1);
  const vertices = [{ lon: a[0], lat: a[1], mode: null }, { lon: b[0], lat: b[1], mode: 'snap' }];
  const cache = { [segmentKey(a, b, 'snap', profile)]: { geometry: line, imported: true } };
  const closeToLine = (w) => { for (let i = 1; i < pts.length; i++) if (segDist([w.lon, w.lat], pts[i - 1], pts[i]) <= near) return true; return false; };
  const lodgings = [], marks = [];
  for (const w of waypoints) {
    if (!closeToLine(w)) continue;                       // a point of another trip in the same file
    if ((SYM[w.sym] ?? w.sym) === 'lodging') lodgings.push({ lon: w.lon, lat: w.lat, name: w.name, manual: true });
    else marks.push({ id: newId(), lon: w.lon, lat: w.lat, name: w.name, note: '', icon: iconOf(w.sym), ele: w.ele, source: null });
  }
  const daySplits = lodgings.length ? cleanSplit({ version: SPLIT_VERSION, lodgings }) : null;
  return { vertices, cache, waypoints: marks, daySplits, kept: line.length };
}

/**
 * D-094: dragging an imported track at `grab` re-routes only about `span` metres on each side; the rest keeps the
 * file's exact shape. Returns the kept head (start … A) and tail (B … end) of `line`, each null when the grab is
 * within `span` of that end (then that side is re-routed up to the route's own end).
 */
export function cutImported(line, grab, span = 1000) {
  let k = 0, best = Infinity;
  for (let i = 0; i + 1 < line.length; i++) {
    const d = segDist(grab, line[i], line[i + 1]);
    if (d < best) { best = d; k = i; }
  }
  let i0 = k, acc = distM(grab, line[k]);
  while (i0 > 0 && acc < span) { acc += distM(line[i0 - 1], line[i0]); i0--; }
  let i1 = k + 1, acc1 = distM(grab, line[k + 1]);
  while (i1 < line.length - 1 && acc1 < span) { acc1 += distM(line[i1], line[i1 + 1]); i1++; }
  const head = i0 > 0 && acc >= span ? line.slice(0, i0 + 1) : null;
  const tail = i1 < line.length - 1 && acc1 >= span ? line.slice(i1) : null;
  return { head, tail };
}

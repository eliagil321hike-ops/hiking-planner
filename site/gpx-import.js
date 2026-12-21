// GPX import (D-092, owner 2026-12-21: "1א 2א"). The "+" menu → "ייבוא GPX": a file's track keeps its exact shape.
// It is thinned to edit points that stay within a few metres of the line and joined by straight ("free")
// segments, so the route can be edited, split into days and saved like a drawn one. Waypoints become route marks;
// lodgings written by our own export (type "lodging") become the day split again.
// Pure functions (no DOM): a small tolerant reader is enough for GPX 1.0 / 1.1 from apps and devices.

import { isMarkIcon } from './marker-icons.js';
import { SPLIT_VERSION, cleanSplit } from './days-core.js';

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
export const TOL_START = 5, TOL_MAX = 40, MAX_VERTICES = 150;
/** Thin a track: 5 m first; a long track gets a wider tolerance (up to 40 m) until it has at most 150 edit points. */
export function thin(pts) {
  let tol = TOL_START, idx = simplifyIdx(pts, tol);
  while (idx.length > MAX_VERTICES && tol < TOL_MAX) { tol = Math.min(TOL_MAX, tol * 1.5); idx = simplifyIdx(pts, tol); }
  return { idx, tol };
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
 * A track (points) + the file's waypoints → what the route editor loads:
 * { vertices, waypoints (route marks near the line), daySplits|null, kept, tol }.
 */
export function importTrack(pts, waypoints = [], { newId = () => Math.random().toString(36).slice(2, 10), near = 300 } = {}) {
  if (!Array.isArray(pts) || pts.length < 2) throw new Error('no-track');
  const { idx, tol } = thin(pts);
  const vertices = idx.map((i, k) => ({ lon: pts[i][0], lat: pts[i][1], mode: k === 0 ? null : 'free' }));
  const closeToLine = (w) => { for (let i = 1; i < pts.length; i++) if (segDist([w.lon, w.lat], pts[i - 1], pts[i]) <= near) return true; return false; };
  const lodgings = [], marks = [];
  for (const w of waypoints) {
    if (!closeToLine(w)) continue;                       // a point of another trip in the same file
    if ((SYM[w.sym] ?? w.sym) === 'lodging') lodgings.push({ lon: w.lon, lat: w.lat, name: w.name, manual: true });
    else marks.push({ id: newId(), lon: w.lon, lat: w.lat, name: w.name, note: '', icon: iconOf(w.sym), ele: w.ele, source: null });
  }
  const daySplits = lodgings.length ? cleanSplit({ version: SPLIT_VERSION, lodgings }) : null;
  return { vertices, waypoints: marks, daySplits, kept: idx.length, tol };
}

// Item 18 (owner 2026-12-13): which map trail each snapped part of the route runs on.
// Pure functions (no map, no DOM) so they are unit-tested in node (tests/trail-match.test.mjs).
//
// Method: the route's snapped parts are walked every STEP metres. At each sample the map trails within MAX_DIST
// metres whose direction agrees with the route's (within MAX_ANGLE, so a crossing trail is not taken) are found;
// the one the map draws on top wins (highest priority), then the nearest. The labels are smoothed (short gaps
// between the same trail filled, short stray runs dropped) and cut into runs. A run's line is the ROUTE's own
// geometry between its start and end distance, so the inner line sits exactly in the middle of the route line and
// is as smooth as the route (no steps from map-tile coordinates).

import { geodesicDistance, interpolate } from './vendor/geo/index.js';

export const MATCH = { maxDist: 10, step: 4, maxAngle: 35, gapFill: 30, minRun: 25 };

const R = 6371008.8, RAD = Math.PI / 180;

/** Distance (m) from point p to segment ab, all in local metres [x, y]. */
function distSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
/** Undirected angle (deg, 0–90) between two direction vectors. */
function angle(u, v) {
  const lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1]);
  if (!lu || !lv) return 0;
  const c = Math.abs((u[0] * v[0] + u[1] * v[1]) / (lu * lv));
  return Math.acos(Math.min(1, c)) / RAD;
}

/**
 * The route as chains of consecutive snapped segments, with distances along the whole route (the same distances
 * as the route's profile: editor.geometry() measured with geodesicDistance).
 * @param segments [{ geometry: [[lon, lat], …], snapped: boolean }] in route order
 * @returns [{ coords: [[lon, lat]], dist: [m along the route] }]
 */
export function snappedChains(segments) {
  const chains = [];
  let cum = 0, cur = null, prev = null;
  for (const s of segments) {
    const g = s.geometry ?? [];
    const pts = [], ds = [];
    g.forEach((p, i) => {
      if (i === 0 && prev) { pts.push(p); ds.push(cum); return; }   // joint with the previous segment
      if (prev) cum += geodesicDistance(prev, p);
      prev = p; pts.push(p); ds.push(cum);
    });
    if (!g.length) continue;
    if (s.snapped && g.length >= 2) {
      if (cur) { cur.coords.push(...pts.slice(1)); cur.dist.push(...ds.slice(1)); }
      else { cur = { coords: pts.slice(), dist: ds.slice() }; chains.push(cur); }
    } else cur = null;
  }
  return chains;
}

/**
 * Match the route to map trails.
 * @param segments  [{ geometry, snapped }] the route's segments in order (snapped = routed along trails)
 * @param trails    [{ key, prio, lines: [[[lon, lat], …], …] }] map trails; `key` names the trail's look
 * @returns runs [{ key, from, to, coords }] (from / to: metres along the route)
 */
export function matchRoute(segments, trails, opts = {}) {
  const o = { ...MATCH, ...opts };
  const chains = snappedChains(segments);
  if (!chains.length || !trails.length) return [];
  // local metric projection around the route
  let lat0 = 0, n = 0, w = 180, e = -180, s = 90, nn = -90;
  for (const c of chains) for (const p of c.coords) { lat0 += p[1]; n++; w = Math.min(w, p[0]); e = Math.max(e, p[0]); s = Math.min(s, p[1]); nn = Math.max(nn, p[1]); }
  lat0 /= n;
  const ky = R * RAD, kx = R * RAD * Math.cos(lat0 * RAD);
  const P = (p) => [p[0] * kx, p[1] * ky];
  const pad = (o.maxDist + 5) / ky, padX = (o.maxDist + 5) / kx;
  w -= padX; e += padX; s -= pad; nn += pad;
  // grid of trail segments near the route
  const CELL = 40, grid = new Map();
  const cellKey = (i, j) => `${i},${j}`;
  for (let t = 0; t < trails.length; t++) {
    for (const line of trails[t].lines) {
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        if (Math.max(a[0], b[0]) < w || Math.min(a[0], b[0]) > e || Math.max(a[1], b[1]) < s || Math.min(a[1], b[1]) > nn) continue;
        const pa = P(a), pb = P(b);
        const i0 = Math.floor(Math.min(pa[0], pb[0]) / CELL), i1 = Math.floor(Math.max(pa[0], pb[0]) / CELL);
        const j0 = Math.floor(Math.min(pa[1], pb[1]) / CELL), j1 = Math.floor(Math.max(pa[1], pb[1]) / CELL);
        if ((i1 - i0 + 1) * (j1 - j0 + 1) > 400) continue;   // a very long straight piece far off: not a trail we run on
        const seg = { t, a: pa, b: pb };
        for (let ci = i0; ci <= i1; ci++) for (let cj = j0; cj <= j1; cj++) {
          const k = cellKey(ci, cj);
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push(seg);
        }
      }
    }
  }
  const runs = [];
  for (const c of chains) {
    // samples every `step` m along the chain (and its last point), with the route's direction there
    const samples = [], start = c.dist[0], end = c.dist.at(-1);
    let i = 1;
    for (let d = start; ; d = Math.min(end, d + o.step)) {
      while (i < c.dist.length - 1 && c.dist[i] < d) i++;
      let k = i;
      while (k < c.dist.length - 1 && c.dist[k] - c.dist[k - 1] <= 0) k++;   // skip repeated points
      const a = P(c.coords[k - 1]), b = P(c.coords[k]), len = c.dist[k] - c.dist[k - 1];
      const f = len > 0 ? Math.min(1, Math.max(0, (d - c.dist[k - 1]) / len)) : 0;
      samples.push({ d, p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], dir: [b[0] - a[0], b[1] - a[1]] });
      if (d >= end) break;
    }
    // label each sample with the best trail
    const lab = samples.map(({ p, dir }) => {
      const ci = Math.floor(p[0] / CELL), cj = Math.floor(p[1] / CELL);
      let best = null, bestPrio = -Infinity, bestD = Infinity;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        for (const sg of grid.get(cellKey(ci + di, cj + dj)) ?? []) {
          const dd = distSeg(p, sg.a, sg.b);
          if (dd > o.maxDist) continue;
          if (angle(dir, [sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]]) > o.maxAngle) continue;
          const pr = trails[sg.t].prio ?? 0;
          if (pr > bestPrio || (pr === bestPrio && dd < bestD)) { best = trails[sg.t].key; bestPrio = pr; bestD = dd; }
        }
      }
      return best;
    });
    const ds = samples.map((x) => x.d);
    smooth(lab, ds, o);
    // runs: sample i stands for [midpoint to the previous sample, midpoint to the next]
    for (let r = 0; r < lab.length;) {
      let j = r;
      while (j + 1 < lab.length && lab[j + 1] === lab[r]) j++;
      if (lab[r] !== null) {
        const from = r === 0 ? ds[0] : (ds[r - 1] + ds[r]) / 2;
        const to = j === lab.length - 1 ? ds[j] : (ds[j] + ds[j + 1]) / 2;
        if (to > from) runs.push({ key: lab[r], from, to, coords: slice(c, from, to) });
      }
      r = j + 1;
    }
  }
  return runs;
}

/** In place: fill short gaps between the same trail; drop short stray runs. */
export function smooth(lab, ds, o = MATCH) {
  const runsOf = () => {
    const r = [];
    for (let i = 0; i < lab.length;) { let j = i; while (j + 1 < lab.length && lab[j + 1] === lab[i]) j++; r.push([i, j]); i = j + 1; }
    return r;
  };
  const last = ds.length - 1;
  const len = (i, j) => (j === last ? ds[j] : (ds[j] + ds[j + 1]) / 2) - (i === 0 ? ds[0] : (ds[i - 1] + ds[i]) / 2);
  // 1. a short gap (no trail, or another trail) between two runs of the same trail belongs to that trail
  for (const [i, j] of runsOf()) {
    if (i === 0 || j === lab.length - 1) continue;
    if (lab[i - 1] !== null && lab[i - 1] === lab[j + 1] && lab[i] !== lab[i - 1] && len(i, j) <= o.gapFill) for (let k = i; k <= j; k++) lab[k] = lab[i - 1];
  }
  // 2. a short run of a trail on its own (a crossing, a nearby parallel path) is dropped
  for (const [i, j] of runsOf()) {
    if (lab[i] !== null && len(i, j) < o.minRun) for (let k = i; k <= j; k++) lab[k] = null;
  }
  return lab;
}

/** The chain's line between two distances along the route (interpolated ends, original vertices between). */
export function slice(chain, from, to) {
  const { coords, dist } = chain, out = [];
  const at = (d) => {
    let i = 1;
    while (i < dist.length - 1 && dist[i] < d) i++;
    const d0 = dist[i - 1], d1 = dist[i];
    return d1 > d0 ? interpolate(coords[i - 1], coords[i], Math.min(1, Math.max(0, (d - d0) / (d1 - d0)))) : coords[i];
  };
  out.push(at(from));
  for (let i = 0; i < coords.length; i++) if (dist[i] > from && dist[i] < to) out.push(coords[i]);
  out.push(at(to));
  return out;
}

/** Cut runs at day boundaries: [{ from, to, … }] → each piece gets `day` (index of the day it lies in). */
export function splitByDays(runs, days) {
  if (!days?.length) return runs.map((r) => ({ ...r, day: null }));
  const out = [];
  for (const r of runs) {
    days.forEach((d, k) => {
      const a = Math.max(r.from, d.from), b = Math.min(r.to, d.to);
      if (b - a > 0.5) out.push({ ...r, from: a, to: b, day: k, coords: sliceCoords(r, a, b) });
    });
  }
  return out;
}
// a run's own line between two distances (its coords span from → to evenly enough: measured along it)
function sliceCoords(r, a, b) {
  if (a <= r.from && b >= r.to) return r.coords;
  const dist = [r.from];
  for (let i = 1; i < r.coords.length; i++) dist.push(dist[i - 1] + geodesicDistance(r.coords[i - 1], r.coords[i]));
  const scale = dist.at(-1) > r.from ? (r.to - r.from) / (dist.at(-1) - r.from) : 1;
  const chain = { coords: r.coords, dist: dist.map((d) => r.from + (d - r.from) * scale) };
  return slice(chain, a, b);
}

// ---------------------------------------------------------------- contrast (WCAG relative luminance)
const lin = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
/** Relative luminance of #rrggbb. */
export function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Contrast ratio of two #rrggbb colours. */
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
/** Halo rule: an inner line below 1.5:1 against the line under it gets a thin white halo. */
export const HALO_BELOW = 1.5;
export const needsHalo = (inner, under) => contrast(inner, under) < HALO_BELOW;

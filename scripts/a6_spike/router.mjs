// A6 feasibility: route on the device over the walking network (graph.json from build_graph.py).
// A* with a binary heap; cost = length × class factor; heuristic = straight-line distance × the smallest factor.
// Same interface idea as site/router.js: route(from, to) → [[lon, lat], …]. Spike only (docs/a6).
// Usage: node router.mjs graph.json pairs.json out.json
import { readFileSync, writeFileSync } from 'node:fs';

const R = 6371008.8, RAD = Math.PI / 180;
function hav(lon1, lat1, lon2, lat2) {
  const dla = (lat2 - lat1) * RAD, dlo = (lon2 - lon1) * RAD;
  const h = Math.sin(dla / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dlo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function loadGraph(g) {
  const t0 = performance.now();
  const n = g.nodes.length / 2, m = g.edges.length / 4;
  const lon = new Float64Array(n), lat = new Float64Array(n);
  for (let i = 0; i < n; i++) { lon[i] = g.nodes[2 * i] / 1e6; lat[i] = g.nodes[2 * i + 1] / 1e6; }
  const factor = g.classes.map((c) => c[1]);
  const deg = new Int32Array(n + 1);
  for (let e = 0; e < m; e++) { deg[g.edges[4 * e] + 1]++; deg[g.edges[4 * e + 1] + 1]++; }
  for (let i = 0; i < n; i++) deg[i + 1] += deg[i];
  const fill = deg.slice(0, n), to = new Int32Array(2 * m), eid = new Int32Array(2 * m), cost = new Float32Array(2 * m);
  for (let e = 0; e < m; e++) {
    const u = g.edges[4 * e], v = g.edges[4 * e + 1], c = factor[g.edges[4 * e + 2]] * g.edges[4 * e + 3] / 10;
    to[fill[u]] = v; eid[fill[u]] = e; cost[fill[u]++] = c;
    to[fill[v]] = u; eid[fill[v]] = e; cost[fill[v]++] = c;
  }
  // grid for the nearest node (0.01°)
  const grid = new Map();
  for (let i = 0; i < n; i++) {
    const k = `${Math.floor(lon[i] * 100)},${Math.floor(lat[i] * 100)}`;
    let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(i);
  }
  const minF = Math.min(...factor);
  // every edge's segments in 0.01° cells, so a point can snap onto the path itself (not only a junction)
  const segGrid = new Map();
  for (let e = 0; e < m; e++) {
    const pts = edgePoints({ g, lon, lat }, e);
    for (let k = 0; k + 1 < pts.length; k++) {
      const x0 = Math.floor(Math.min(pts[k][0], pts[k + 1][0]) * 100), x1 = Math.floor(Math.max(pts[k][0], pts[k + 1][0]) * 100);
      const y0 = Math.floor(Math.min(pts[k][1], pts[k + 1][1]) * 100), y1 = Math.floor(Math.max(pts[k][1], pts[k + 1][1]) * 100);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const key = `${x},${y}`; let a = segGrid.get(key); if (!a) segGrid.set(key, (a = [])); a.push(e, k);
      }
    }
  }
  return { n, lon, lat, off: deg, to, eid, cost, grid, segGrid, factor, minF, g, loadMs: performance.now() - t0 };
}

function edgePoints(G, e) {
  const u = G.g.edges[4 * e], v = G.g.edges[4 * e + 1], fl = G.g.geom[e], pts = [[G.lon[u], G.lat[u]]];
  for (let i = 0; i < fl.length; i += 2) pts.push([fl[i] / 1e6, fl[i + 1] / 1e6]);
  pts.push([G.lon[v], G.lat[v]]);
  return pts;
}
const lineLen = (pts) => { let L = 0; for (let i = 0; i + 1 < pts.length; i++) L += hav(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]); return L; };

/** Closest point on any path within maxM: the edge, and the two pieces of it towards u and towards v. */
function snap(G, p, maxM = 500) {
  const k = Math.cos(p[1] * RAD) * 111320, kl = 110540;
  let best = null;
  const gx = Math.floor(p[0] * 100), gy = Math.floor(p[1] * 100);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    const a = G.segGrid.get(`${gx + dx},${gy + dy}`) ?? [];
    for (let i = 0; i < a.length; i += 2) {
      const e = a[i], s = a[i + 1], pts = edgePoints(G, e);
      const ax = pts[s][0] * k, ay = pts[s][1] * kl, bx = pts[s + 1][0] * k, by = pts[s + 1][1] * kl;
      const px = p[0] * k, py = p[1] * kl, dxs = bx - ax, dys = by - ay, L = dxs * dxs + dys * dys;
      const t = L ? Math.max(0, Math.min(1, ((px - ax) * dxs + (py - ay) * dys) / L)) : 0;
      const d = Math.hypot(px - ax - t * dxs, py - ay - t * dys);
      if (d <= maxM && (!best || d < best.dist)) best = { e, s, t, dist: d, pts };
    }
  }
  if (!best) return null;
  const { e, s, t, pts } = best;
  const q = [pts[s][0] + t * (pts[s + 1][0] - pts[s][0]), pts[s][1] + t * (pts[s + 1][1] - pts[s][1])];
  const toU = [q, ...pts.slice(0, s + 1).reverse()], toV = [q, ...pts.slice(s + 1)];
  const f = G.factor[G.g.edges[4 * e + 2]];
  return { e, q, dist: best.dist, u: G.g.edges[4 * e], v: G.g.edges[4 * e + 1], toU, toV, cu: lineLen(toU) * f, cv: lineLen(toV) * f, lu: lineLen(toU), lv: lineLen(toV) };
}

function nearest(G, p, maxM = 500) {
  let best = -1, bd = Infinity;
  const gx = Math.floor(p[0] * 100), gy = Math.floor(p[1] * 100);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    for (const i of G.grid.get(`${gx + dx},${gy + dy}`) ?? []) {
      const d = hav(p[0], p[1], G.lon[i], G.lat[i]);
      if (d < bd) { bd = d; best = i; }
    }
  }
  return bd <= maxM ? { node: best, dist: bd } : null;
}

export function route(G, from, to, opts = {}) {
  const t0 = performance.now();
  const a = snap(G, from, opts.snapM), b = snap(G, to, opts.snapM);
  if (!a || !b) return { error: 'NO_NEARBY_PATH', ms: performance.now() - t0 };
  const n = G.n, gs = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), via = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  const heap = [], hk = [];
  const push = (i, k) => { heap.push(i); hk.push(k); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (hk[p] <= hk[c]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; [hk[p], hk[c]] = [hk[c], hk[p]]; c = p; } };
  const pop = () => { const top = heap[0]; const li = heap.pop(), lk = hk.pop(); if (heap.length) { heap[0] = li; hk[0] = lk; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let s = c; if (l < heap.length && hk[l] < hk[s]) s = l; if (r < heap.length && hk[r] < hk[s]) s = r; if (s === c) break; [heap[s], heap[c]] = [heap[c], heap[s]]; [hk[s], hk[c]] = [hk[c], hk[s]]; c = s; } } return top; };
  const H = (i) => hav(G.lon[i], G.lat[i], b.q[0], b.q[1]) * G.minF;
  // start: the snapped point leads to both ends of its edge
  for (const [w, c] of [[a.u, a.cu], [a.v, a.cv]]) if (c < gs[w]) { gs[w] = c; prev[w] = -2; push(w, c + H(w)); }
  // goal: reaching either end of the target edge, then along it to the snapped point
  const tail = new Map([[b.u, b.cu], [b.v, b.cv]]);
  let best = Infinity, bestEnd = -1, settled = 0;
  if (a.e === b.e) {   // both on the same edge: straight along it
    const f = G.factor[G.g.edges[4 * a.e + 2]];
    const same = Math.abs(a.lu - b.lu) * f;
    best = same; bestEnd = -3;
  }
  while (heap.length) {
    const u = pop();
    if (done[u]) continue;
    if (gs[u] + H(u) >= best) break;
    done[u] = 1; settled++;
    if (tail.has(u) && gs[u] + tail.get(u) < best) { best = gs[u] + tail.get(u); bestEnd = u; }
    for (let k = G.off[u]; k < G.off[u + 1]; k++) {
      const v = G.to[k], nd = gs[u] + G.cost[k];
      if (nd < gs[v]) { gs[v] = nd; prev[v] = u; via[v] = G.eid[k]; push(v, nd + H(v)); }
    }
  }
  if (bestEnd === -1) return { error: 'NO_PATH', settled, ms: performance.now() - t0 };
  let coords, length, edges = [a.e];
  if (bestEnd === -3) {   // the stretch of the shared edge between the two snapped points
    const pts = edgePoints(G, a.e), cum = [0];
    for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + hav(pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1]));
    const [lo, hi] = [Math.min(a.lu, b.lu), Math.max(a.lu, b.lu)];
    const inner = pts.filter((_, k) => cum[k] > lo && cum[k] < hi);
    coords = a.lu <= b.lu ? [a.q, ...inner, b.q] : [a.q, ...inner.reverse(), b.q];
    length = hi - lo;
  } else {
    const chain = [];
    let v = bestEnd;
    while (prev[v] !== -2) { chain.push([prev[v], v, via[v]]); v = prev[v]; }
    chain.reverse();
    const first = v;                                         // the end of the start edge the walk leaves from
    edges = [a.e, ...chain.map((c) => c[2]), b.e];
    coords = (first === a.u ? a.toU : a.toV).slice();        // snapped start → first junction
    length = first === a.u ? a.lu : a.lv;
    for (const [u, w, e] of chain) {
      const pts = edgePoints(G, e);
      if (G.g.edges[4 * e] !== u) pts.reverse();
      coords.push(...pts.slice(1));
      length += G.g.edges[4 * e + 3] / 10;
    }
    const last = (bestEnd === b.u ? b.toU : b.toV).slice().reverse();   // last junction → snapped end
    coords.push(...last.slice(1));
    length += bestEnd === b.u ? b.lu : b.lv;
  }
  return { coords, length, edges, settled, snapM: [a.dist, b.dist], ms: performance.now() - t0 };
}

if (process.argv[1]?.endsWith('router.mjs')) {
  const [graphPath, pairsPath, outPath] = process.argv.slice(2);
  const tRead = performance.now();
  const g = JSON.parse(readFileSync(graphPath, 'utf8'));
  const parseMs = performance.now() - tRead;
  const G = loadGraph(g);
  const pairs = JSON.parse(readFileSync(pairsPath, 'utf8'));
  const out = { parseMs, loadMs: G.loadMs, nodes: G.n, routes: [] };
  for (const p of pairs) {
    const o = { snapM: p.snapM ?? 500 };
    route(G, p.from, p.to, o);                    // warm-up
    const r = route(G, p.from, p.to, o);
    out.routes.push({ id: p.id, name: p.name, ...r });
    console.log(p.id, p.name, r.error ?? `${(r.length / 1000).toFixed(2)} km, ${r.ms.toFixed(1)} ms, settled ${r.settled}`);
  }
  writeFileSync(outPath, JSON.stringify(out));
}

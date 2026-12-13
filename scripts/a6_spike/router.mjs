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
  return { n, lon, lat, off: deg, to, eid, cost, grid, minF, g, loadMs: performance.now() - t0 };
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

export function route(G, from, to) {
  const t0 = performance.now();
  const a = nearest(G, from), b = nearest(G, to);
  if (!a || !b) return { error: 'NO_NEARBY_PATH', ms: performance.now() - t0 };
  const n = G.n, gs = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), via = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  const heap = [], hk = [];
  const push = (i, k) => { heap.push(i); hk.push(k); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (hk[p] <= hk[c]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; [hk[p], hk[c]] = [hk[c], hk[p]]; c = p; } };
  const pop = () => { const top = heap[0]; const li = heap.pop(), lk = hk.pop(); if (heap.length) { heap[0] = li; hk[0] = lk; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let s = c; if (l < heap.length && hk[l] < hk[s]) s = l; if (r < heap.length && hk[r] < hk[s]) s = r; if (s === c) break; [heap[s], heap[c]] = [heap[c], heap[s]]; [hk[s], hk[c]] = [hk[c], hk[s]]; c = s; } } return top; };
  const H = (i) => hav(G.lon[i], G.lat[i], G.lon[b.node], G.lat[b.node]) * G.minF;
  gs[a.node] = 0; push(a.node, H(a.node));
  let settled = 0;
  while (heap.length) {
    const u = pop();
    if (done[u]) continue;
    done[u] = 1; settled++;
    if (u === b.node) break;
    for (let k = G.off[u]; k < G.off[u + 1]; k++) {
      const v = G.to[k], nd = gs[u] + G.cost[k];
      if (nd < gs[v]) { gs[v] = nd; prev[v] = u; via[v] = G.eid[k]; push(v, nd + H(v)); }
    }
  }
  if (!done[b.node]) return { error: 'NO_PATH', settled, ms: performance.now() - t0 };
  // rebuild the line with each edge's geometry, in walking direction
  const chain = [];
  for (let v = b.node; v !== a.node; v = prev[v]) chain.push([prev[v], v, via[v]]);
  chain.reverse();
  const coords = [[G.lon[a.node], G.lat[a.node]]];
  let length = 0;
  for (const [u, v, e] of chain) {
    const flat = G.g.geom[e], pts = [];
    for (let i = 0; i < flat.length; i += 2) pts.push([flat[i] / 1e6, flat[i + 1] / 1e6]);
    if (G.g.edges[4 * e] !== u) pts.reverse();
    for (const p of pts) coords.push(p);
    coords.push([G.lon[v], G.lat[v]]);
    length += G.g.edges[4 * e + 3] / 10;
  }
  return { coords, length, settled, snapM: [a.dist, b.dist], ms: performance.now() - t0 };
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
    route(G, p.from, p.to);                       // warm-up
    const r = route(G, p.from, p.to);
    out.routes.push({ id: p.id, name: p.name, ...r });
    console.log(p.id, p.name, r.error ?? `${(r.length / 1000).toFixed(2)} km, ${r.ms.toFixed(1)} ms, settled ${r.settled}`);
  }
  writeFileSync(outPath, JSON.stringify(out));
}

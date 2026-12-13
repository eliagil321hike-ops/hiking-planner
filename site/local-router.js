// Local routing (D-083, A6 stage 1): snap to trails on the device, without a key and without a routing server.
// The walking network comes from OpenStreetMap as 0.1° tiles (scripts/routing_tiles.py, built by the deploy);
// only the tiles around a route are downloaded, and each tile is kept in the browser's Cache Storage, so a route
// drawn again in the same area works without network (also inside the Android app).
// Same interface as site/router.js: route(from, to) → [[lon, lat], …] or a RoutingError.
// Cost = length × class factor (paths 1.0 … trunk roads 8.0, index.json "classes"); A* search; points snap onto
// the nearest path within maxSnapM (500 m) – onto the line itself, not only onto junctions.
import { RoutingError } from './router.js';

const RAD = Math.PI / 180;
function hav(lon1, lat1, lon2, lat2) {
  const dla = (lat2 - lat1) * RAD, dlo = (lon2 - lon1) * RAD;
  const h = Math.sin(dla / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dlo / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const TILE = 0.1;
const tileKey = (x, y) => `${x}_${y}`;
const tx = (lon) => Math.floor(lon / TILE + 1e-9);

/** Decode one tile file (format 1, see scripts/routing_tiles.py). */
export function decodeTile(buf, x, y) {
  const b = new Uint8Array(buf);
  if (b[0] !== 0x54 || b[1] !== 0x33 || b[2] !== 0x52 || b[3] !== 0x31) throw new Error('routing tile: bad header');
  let i = 4;
  const u = () => { let n = 0, s = 1, c; do { c = b[i++]; n += (c & 0x7f) * s; s *= 128; } while (c & 0x80); return n; };
  const z = () => { const n = u(); return n % 2 ? -(n + 1) / 2 : n / 2; };
  const nn = u(), nodes = new Int32Array(2 * nn);
  let px = Math.round(x * TILE * 1e6), py = Math.round(y * TILE * 1e6);
  for (let k = 0; k < nn; k++) { px += z(); py += z(); nodes[2 * k] = px; nodes[2 * k + 1] = py; }
  const ne = u(), edges = [];
  let gid = 0;
  for (let k = 0; k < ne; k++) {
    gid += z();
    const a = u(), c = u(), cls = b[i++], len = u() / 10, m = u();
    const inner = new Int32Array(2 * m);
    let qx = nodes[2 * a], qy = nodes[2 * a + 1];
    for (let j = 0; j < m; j++) { qx += z(); qy += z(); inner[2 * j] = qx; inner[2 * j + 1] = qy; }
    edges.push({ gid, u: [nodes[2 * a], nodes[2 * a + 1]], v: [nodes[2 * c], nodes[2 * c + 1]], cls, len, inner });
  }
  return edges;
}

async function gunzip(buf) {
  const b = new Uint8Array(buf);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;                     // already plain (a server decoded it)
  const s = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(s).arrayBuffer();
}

/** The network loaded so far, growing tile by tile (kept for the session). */
function createGraph(factors) {
  const id = new Map();                 // "lon,lat" (1e-6) → node number
  const lon = [], lat = [], adj = [];   // adj[node] = [edge, …]
  const E = { u: [], v: [], cls: [], len: [], inner: [] };
  const byGid = new Map();
  const tileEdges = new Map();          // tile key → [edge, …] (for snapping)
  const node = (p) => {
    const k = `${p[0]},${p[1]}`;
    let n = id.get(k);
    if (n === undefined) { n = lon.length; id.set(k, n); lon.push(p[0] / 1e6); lat.push(p[1] / 1e6); adj.push([]); }
    return n;
  };
  function addTile(key, edges) {
    const list = [];
    for (const e of edges) {
      let k = byGid.get(e.gid);
      if (k === undefined) {
        k = E.u.length; byGid.set(e.gid, k);
        const a = node(e.u), b = node(e.v);
        E.u.push(a); E.v.push(b); E.cls.push(e.cls); E.len.push(e.len); E.inner.push(e.inner);
        adj[a].push(k); if (b !== a) adj[b].push(k);
      }
      list.push(k);
    }
    tileEdges.set(key, list);
  }
  function points(e) {
    const pts = [[lon[E.u[e]], lat[E.u[e]]]], f = E.inner[e];
    for (let i = 0; i < f.length; i += 2) pts.push([f[i] / 1e6, f[i + 1] / 1e6]);
    pts.push([lon[E.v[e]], lat[E.v[e]]]);
    return pts;
  }
  const cost = (e) => E.len[e] * factors[E.cls[e]];
  return { addTile, points, cost, lon, lat, adj, E, tileEdges, has: (k) => tileEdges.has(k), factors };
}

const lineLen = (pts) => { let L = 0; for (let i = 0; i + 1 < pts.length; i++) L += hav(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]); return L; };

/** The closest point on a loaded path within maxM metres. */
function snap(G, p, maxM) {
  const k = Math.cos(p[1] * RAD) * 111320, kl = 110540;
  const px = p[0] * k, py = p[1] * kl;
  let best = null;
  const seen = new Set();
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    for (const e of G.tileEdges.get(tileKey(tx(p[0]) + dx, tx(p[1]) + dy)) ?? []) {
      if (seen.has(e)) continue;
      seen.add(e);
      const pts = G.points(e);
      for (let s = 0; s + 1 < pts.length; s++) {
        const ax = pts[s][0] * k, ay = pts[s][1] * kl, sx = pts[s + 1][0] * k - ax, sy = pts[s + 1][1] * kl - ay, L = sx * sx + sy * sy;
        const t = L ? Math.max(0, Math.min(1, ((px - ax) * sx + (py - ay) * sy) / L)) : 0;
        const d = Math.hypot(px - ax - t * sx, py - ay - t * sy);
        if (d <= maxM && (!best || d < best.dist)) best = { e, s, t, dist: d, pts };
      }
    }
  }
  if (!best) return null;
  const { e, s, t, pts } = best;
  const q = [pts[s][0] + t * (pts[s + 1][0] - pts[s][0]), pts[s][1] + t * (pts[s + 1][1] - pts[s][1])];
  const toU = [q, ...pts.slice(0, s + 1).reverse()], toV = [q, ...pts.slice(s + 1)];
  const f = G.factors[G.E.cls[e]], lu = lineLen(toU), lv = lineLen(toV);
  return { e, q, dist: best.dist, u: G.E.u[e], v: G.E.v[e], toU, toV, lu, lv, cu: lu * f, cv: lv * f, f };
}

/** A* between two snapped points over the loaded network → coordinates, or null when not connected. */
export function search(G, a, b, maxSettled = 3_000_000) {
  const n = G.lon.length, minF = Math.min(...G.factors);
  const gs = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), via = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  const heap = [], hk = [];
  const push = (i, k) => { heap.push(i); hk.push(k); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (hk[p] <= hk[c]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; [hk[p], hk[c]] = [hk[c], hk[p]]; c = p; } };
  const pop = () => { const top = heap[0]; const li = heap.pop(), lk = hk.pop(); if (heap.length) { heap[0] = li; hk[0] = lk; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let s = c; if (l < heap.length && hk[l] < hk[s]) s = l; if (r < heap.length && hk[r] < hk[s]) s = r; if (s === c) break; [heap[s], heap[c]] = [heap[c], heap[s]]; [hk[s], hk[c]] = [hk[c], hk[s]]; c = s; } } return top; };
  const H = (i) => hav(G.lon[i], G.lat[i], b.q[0], b.q[1]) * minF;
  for (const [w, c] of [[a.u, a.cu], [a.v, a.cv]]) if (c < gs[w]) { gs[w] = c; prev[w] = -2; push(w, c + H(w)); }
  const tail = new Map([[b.u, b.cu]]);
  if (!tail.has(b.v) || b.cv < tail.get(b.v)) tail.set(b.v, b.cv);
  let best = Infinity, bestEnd = -1, settled = 0;
  if (a.e === b.e) { best = Math.abs(a.lu - b.lu) * a.f; bestEnd = -3; }
  while (heap.length) {
    const x = pop();
    if (done[x]) continue;
    if (gs[x] + H(x) >= best || ++settled > maxSettled) break;
    done[x] = 1;
    if (tail.has(x) && gs[x] + tail.get(x) < best) { best = gs[x] + tail.get(x); bestEnd = x; }
    for (const e of G.adj[x]) {
      const y = G.E.u[e] === x ? G.E.v[e] : G.E.u[e], nd = gs[x] + G.cost(e);
      if (nd < gs[y]) { gs[y] = nd; prev[y] = x; via[y] = e; push(y, nd + H(y)); }
    }
  }
  if (bestEnd === -1) return null;
  if (bestEnd === -3) {   // both points on one edge: the stretch between them
    const pts = G.points(a.e), cum = [0];
    for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + hav(pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1]));
    const lo = Math.min(a.lu, b.lu), hi = Math.max(a.lu, b.lu);
    const inner = pts.filter((_, k) => cum[k] > lo && cum[k] < hi);
    return a.lu <= b.lu ? [a.q, ...inner, b.q] : [a.q, ...inner.reverse(), b.q];
  }
  const chain = [];
  let v = bestEnd;
  while (prev[v] !== -2) { chain.push([prev[v], via[v]]); v = prev[v]; }
  chain.reverse();
  const coords = (v === a.u ? a.toU : a.toV).slice();
  for (const [x, e] of chain) {
    const pts = G.points(e);
    if (G.E.u[e] !== x) pts.reverse();
    coords.push(...pts.slice(1));
  }
  coords.push(...(bestEnd === b.u ? b.toU : b.toV).slice().reverse().slice(1));
  return coords;
}

/**
 * @param {object} o
 * @param {string} o.base       folder of index.json and t/ (site-relative, or the live site inside the app)
 * @param {Function} [o.fetchImpl]
 * @param {object|null} [o.cache]  Cache Storage (default: globalThis.caches when present)
 */
export function createLocalRouter({ base = 'data/routing/', fetchImpl = (...a) => fetch(...a), cache, maxTiles = 900 } = {}) {
  const caches = cache === undefined ? globalThis.caches ?? null : cache;
  const CACHE = 'topo3d-routing-v1';
  let index = null, indexP = null, tiles = null, G = null;
  const loading = new Map();
  const url = (p) => new URL(p, new URL(base, globalThis.location?.href ?? 'http://localhost/')).href;

  async function cached(u, { networkFirst }) {
    const store = caches ? await caches.open(CACHE).catch(() => null) : null;
    if (store && !networkFirst) { const hit = await store.match(u).catch(() => null); if (hit) return hit; }
    try {
      const res = await fetchImpl(u, { cache: 'no-cache' });
      if (!res.ok) throw new RoutingError('SERVER', `routing data HTTP ${res.status}`);
      if (store) store.put(u, res.clone()).catch(() => {});
      return res;
    } catch (e) {
      const hit = store && await store.match(u).catch(() => null);
      if (hit) return hit;
      throw e instanceof RoutingError ? e : new RoutingError('NETWORK', e.message);
    }
  }

  /** index.json: network first (a new build replaces it), the kept copy when offline. null = no local data. */
  function ready() {
    indexP ??= (async () => {
      try {
        const res = await cached(url('index.json'), { networkFirst: true });
        const j = await res.json();
        if (j.format !== 1 || !Array.isArray(j.tiles)) throw new Error('unknown routing data format');
        index = j; tiles = new Set(j.tiles); G = createGraph(j.classes.map((c) => c[1]));
        prune(j.version);
        return index;
      } catch { indexP = null; return null; }          // tried again on the next route
    })();
    return indexP;
  }

  /** Kept tiles of an older build are removed (a new build replaces every tile; ids differ between builds). */
  async function prune(version) {
    try {
      const store = caches && await caches.open(CACHE);
      if (!store) return;
      for (const req of await store.keys()) {
        const v = new URL(req.url).searchParams.get('v');
        if (v !== null && v !== version) await store.delete(req);
      }
    } catch { /* keeping old copies is harmless */ }
  }

  function loadTile(key) {
    if (G.has(key)) return Promise.resolve();
    let p = loading.get(key);
    if (!p) {
      const [x, y] = key.split('_').map(Number);
      p = cached(url(`t/${key}.bin?v=${encodeURIComponent(index.version)}`), { networkFirst: false })
        .then((r) => r.arrayBuffer()).then(gunzip)
        .then((buf) => G.addTile(key, decodeTile(buf, x, y)))
        .finally(() => loading.delete(key));
      loading.set(key, p);
    }
    return p;
  }

  function tilesAround(from, to, margin) {
    const x0 = tx(Math.min(from[0], to[0]) - margin), x1 = tx(Math.max(from[0], to[0]) + margin);
    const y0 = tx(Math.min(from[1], to[1]) - margin), y1 = tx(Math.max(from[1], to[1]) + margin);
    const out = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) if (tiles.has(tileKey(x, y))) out.push(tileKey(x, y));
    return out;
  }
  const near = (p) => tilesAround(p, p, 0.01);

  return {
    name: 'local',
    ready,
    /** Is there local data for this point? (after ready) */
    covers: (p) => !!tiles && tiles.has(tileKey(tx(p[0]), tx(p[1]))),
    async route(from, to) {
      if (!(await ready())) throw new RoutingError('NO_DATA', 'no local routing data');
      const span = Math.max(Math.abs(from[0] - to[0]), Math.abs(from[1] - to[1]));
      for (const margin of [Math.max(0.05, span * 0.3), Math.max(0.15, span)]) {
        const need = [...new Set([...tilesAround(from, to, margin), ...near(from), ...near(to)])];
        if (need.length > maxTiles) throw new RoutingError('TOO_FAR', `${need.length} tiles`);
        // Offline, tiles never downloaded fail: route over the tiles that are there (kept ones) instead of giving up.
        const missing = (await Promise.allSettled(need.map(loadTile))).filter((r) => r.status === 'rejected');
        const a = snap(G, from, index.maxSnapM), b = snap(G, to, index.maxSnapM);
        if (!a || !b) throw missing.length ? missing[0].reason : new RoutingError('NO_PATH', 'no path near the point');
        const coords = search(G, a, b);
        if (coords) return coords;
        if (missing.length) throw missing[0].reason;      // maybe connected through a tile that is not here
      }
      throw new RoutingError('NO_PATH', 'not connected');
    },
    stats: () => ({ tiles: G?.tileEdges.size ?? 0, nodes: G?.lon.length ?? 0, edges: G?.E.u.length ?? 0 }),
  };
}

/**
 * Local first; openrouteservice where there is no local data or no local path (D-083).
 * `remote` may be null (no key): then only the local network is used.
 */
export function createHybridRouter({ local, remote = null }) {
  return {
    name: remote ? `local+${remote.name}` : 'local',
    profile: remote?.profile ?? 'foot',
    attribution: remote?.attribution ?? '',
    last: null,                                   // which engine answered the last request (tests/diagnostics)
    async route(from, to) {
      const idx = await local.ready();
      if (idx && local.covers(from) && local.covers(to)) {
        try {
          const g = await local.route(from, to);
          this.last = 'local';
          return g;
        } catch (e) {
          if (!remote) throw e;
        }
      }
      if (!remote) throw new RoutingError('NO_PATH', 'outside the local routing area');
      const g = await remote.route(from, to);
      this.last = remote.name;
      return g;
    },
  };
}

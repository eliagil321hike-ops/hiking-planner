// D-083 check: the site's own router (site/local-router.js) on the real tiles, read from disk.
// Usage: node bench.mjs <routing dir> <out.json> <pairs.json>... ; compares with the A6 spike (docs/a6/summary.json).
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLocalRouter } from '../../site/local-router.js';

const [dir, outPath, ...pairFiles] = process.argv.slice(2);
const pairs = pairFiles.flatMap((f) => JSON.parse(readFileSync(f, 'utf8')));
const spike = existsSync('docs/a6/summary.json') ? JSON.parse(readFileSync('docs/a6/summary.json', 'utf8')).routes : [];
const RAD = Math.PI / 180;
const km = (c) => { let L = 0; for (let i = 1; i < c.length; i++) { const [a, b] = [c[i - 1], c[i]]; const h = Math.sin((b[1] - a[1]) * RAD / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin((b[0] - a[0]) * RAD / 2) ** 2; L += 2 * 6371.0088 * Math.asin(Math.sqrt(h)); } return L; };
let bytes = 0;
const fetchImpl = async (u) => {
  const p = join(dir, new URL(u).pathname.replace(/^\/data\/routing\//, ''));
  if (!existsSync(p)) return new Response('', { status: 404 });
  const b = readFileSync(p); bytes += b.length; return new Response(b);
};
const out = [];
for (const p of pairs) {
  const r = createLocalRouter({ base: 'http://x/data/routing/', fetchImpl, cache: null });
  bytes = 0;
  const t0 = performance.now();
  let coords = null, error = null;
  try { coords = await r.route(p.from, p.to); } catch (e) { error = e.code ?? e.message; }
  const cold = performance.now() - t0, got = bytes;
  const t1 = performance.now();
  if (coords) await r.route(p.from, p.to);
  const warm = performance.now() - t1;
  const s = spike.find((x) => x.id === p.id);
  const row = { id: p.id, name: p.name, error, km: coords ? +km(coords).toFixed(2) : null, spike_km: s?.local_km ?? null, ors_km: s?.ors_km ?? null,
    cold_ms: Math.round(cold), warm_ms: +warm.toFixed(1), downloaded_KB: Math.round(got / 1024), ...r.stats() };
  out.push(row);
  console.log(JSON.stringify(row));
}
writeFileSync(outPath, JSON.stringify(out, null, 1));

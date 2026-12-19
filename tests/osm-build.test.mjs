// The browser rules (site/osm-build.js) must give exactly what the build-time extract (scripts/
// fetch_osm_hiking.py) gives, so Israel (pre-built) and areas abroad (loaded on demand) look the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { build } from '../site/osm-build.js';

const FIXTURE = new URL('./fixtures/overpass-sample.json', import.meta.url);

test('browser and build-time OSM rules produce identical features', () => {
  const py = JSON.parse(execFileSync('python3', ['-c', `
import json, sys; sys.path.insert(0, 'scripts')
import fetch_osm_hiking as f
t, p, _ = f.build(json.load(open(${JSON.stringify(FIXTURE.pathname)}, encoding='utf-8')))
print(json.dumps({'trails': t, 'pois': p}, ensure_ascii=False))`], { encoding: 'utf8' }));
  const js = build(JSON.parse(readFileSync(FIXTURE, 'utf8')));
  assert.ok(js.trails.length > 0 && js.pois.length > 0);
  assert.deepEqual(JSON.parse(JSON.stringify(js)), py);
});

test('Kungsleden (D-085): the summer trail and its stages, not the winter route or Södra Kungsleden – same in both', () => {
  const rel = (id, tags, members = [{ type: 'way', ref: id * 10, role: '', geometry: [{ lat: 68.35, lon: 18.78 }, { lat: 68.30, lon: 18.70 }] }]) => ({ type: 'relation', id, tags: { type: 'route', route: 'hiking', ...tags }, members });
  const data = { elements: [
    rel(1, { type: 'superroute', name: 'Kungsleden (sommar)', network: 'nwn' }, [{ type: 'relation', ref: 2, role: '' }]),
    rel(2, { name: 'Kungsleden (sommar): Ammarnäs - Aigert Fjällstuga', network: 'nwn' }),
    rel(3, { name: 'Kungsleden (vinter)', network: 'nwn' }),
    rel(4, { name: 'Södra Kungsleden', network: 'nwn' }),
    rel(5, { name: 'Padjelantaleden', network: 'rwn' }),
    rel(6, { name: 'Etapp 3', network: 'lwn' }),
  ] };
  data.elements.push({ type: 'relation', id: 7, tags: { type: 'superroute', route: 'hiking', name: 'Kungsleden', network: 'nwn' }, members: [{ type: 'relation', ref: 6, role: '' }] });
  const js = build(data);
  const kind = Object.fromEntries(js.trails.map((f) => [f.id, f.properties.kind]));
  assert.equal(kind[2], 'kungsleden', 'a stage');
  assert.equal(kind[3], 'national', 'winter route');
  assert.equal(kind[4], 'national', 'Södra Kungsleden');
  assert.equal(kind[5], 'regional');
  assert.equal(kind[6], 'kungsleden', 'a stage with its own name inherits the parent');
  const py = JSON.parse(execFileSync('python3', ['-c', `
import json, sys; sys.path.insert(0, 'scripts')
import fetch_osm_hiking as f
t, p, _ = f.build(json.loads(sys.stdin.read()))
print(json.dumps({'trails': t, 'pois': p}, ensure_ascii=False))`], { encoding: 'utf8', input: JSON.stringify(data) }));
  assert.deepEqual(JSON.parse(JSON.stringify(js)), py);
});

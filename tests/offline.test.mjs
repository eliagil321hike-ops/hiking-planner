// A3 (D-088): the single files an offline pack keeps (site/offline.js packUrls / fontStacks).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { packUrls, fontStacks, byCountry, GLYPH_RANGES } from '../site/offline.js';

const style = {
  sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' }, dem: { type: 'raster-dem', tiles: ['https://x/{z}'] } },
  sprite: 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm',
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  layers: [
    { id: 'a', layout: { 'text-font': ['Noto Sans Regular'] } },
    { id: 'b', layout: { 'text-font': ['step', ['zoom'], ['literal', ['Noto Sans Regular']], 10, ['literal', ['Noto Sans Bold', 'Noto Sans Italic']]] } },
    { id: 'c', layout: { 'text-field': '{name}' } },
  ],
};

test('font stacks: literal arrays and arrays inside expressions, each once', () => {
  assert.deepEqual(fontStacks(style), [['Noto Sans Regular'], ['Noto Sans Bold', 'Noto Sans Italic']]);
});

test('style files: style, TileJSON, 4 sprite files, glyph ranges per font stack (encoded like a request URL)', () => {
  const u = packUrls({ bbox: [18, 67, 19, 68], styleUrl: 'https://tiles.openfreemap.org/styles/liberty', style });
  assert.ok(u.includes('https://tiles.openfreemap.org/styles/liberty'));
  assert.ok(u.includes('https://tiles.openfreemap.org/planet'));
  assert.ok(!u.some((x) => x.startsWith('https://x/')), 'raster tile templates are not single files');
  assert.equal(u.filter((x) => x.includes('/sprites/')).length, 4);
  assert.ok(u.includes('https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/1280-1535.pbf'), 'Hebrew range');
  assert.ok(u.includes('https://tiles.openfreemap.org/fonts/Noto%20Sans%20Bold,Noto%20Sans%20Italic/256-511.pbf'));
  assert.equal(u.filter((x) => x.includes('/fonts/')).length, 2 * GLYPH_RANGES.length);
});

test('OSM cells, routing tiles and trails: only those around the pack', () => {
  const osm = { indexUrl: 'https://s/data/osm/index.json', base: 'https://s/data/osm/', index: { cell: 0.5, cells: { '134_36': 1, '135_37': 1, '63_70': 1, '134_30': 1 } } };
  const routing = { base: 'https://s/data/routing/', index: { version: 'v 1', tiles: ['185_675', '170_660', '351_330', '100_675'] } };
  const trails = { base: 'https://s/data/trails/', index: { trails: [{ id: 'kl', bbox: [15, 65.8, 18.9, 68.4] }, { id: 'int', bbox: [34.2, 29.5, 35.6, 33.3] }] } };
  const u = packUrls({ bbox: [17.8, 67.7, 19.2, 68.5], styleUrl: 'https://st', style: {}, osm, routing, trails });
  assert.ok(u.includes('https://s/data/osm/index.json'));
  assert.ok(u.includes('https://s/data/osm/134_36.json') && u.includes('https://s/data/osm/135_37.json'));   // 67–68° N, 18–19° E
  assert.ok(!u.includes('https://s/data/osm/63_70.json') && !u.includes('https://s/data/osm/134_30.json'));   // Israel; 15° E
  assert.ok(u.includes('https://s/data/routing/index.json'));
  assert.ok(u.includes('https://s/data/routing/t/185_675.bin?v=v%201'));                // 18.5° E 67.5° N (inside + margin)
  assert.ok(!u.some((x) => /t\/(170_660|351_330|100_675)\.bin/.test(x)));
  assert.ok(u.includes('https://s/data/trails/kl.json') && !u.includes('https://s/data/trails/int.json'));
});

test('packs by country: groups in catalog order, and every country has a heading in both languages', () => {
  const g = byCountry([{ id: 'a', country: 'israel' }, { id: 'b', country: 'sweden' }, { id: 'c', country: 'sweden' }]);
  assert.deepEqual(g.map(([c, ps]) => [c, ps.map((p) => p.id)]), [['israel', ['a']], ['sweden', ['b', 'c']]]);
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
  const i18n = read('../site/i18n.js');
  for (const c of Object.keys(JSON.parse(read('../scripts/offline_packs/packs.json')).countries)) {
    assert.equal(i18n.split(`'off.country.${c}':`).length - 1, 2, c);
  }
});

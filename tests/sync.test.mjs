// A2 (D-089): the sync engine (site/sync.js) and the cloud format (site/cloud-codec.js), with a fake cloud that
// applies the same rules as firebase/firestore.rules for routes (create at rev 1, update only at stored rev + 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLibrary, memoryAdapter } from '../site/library-store.js';
import { createSync, syncedAdapter, metaStore } from '../site/sync.js';
import { encodeRoute, decodeRoute, CHUNK } from '../site/cloud-codec.js';

function fakeStorage() { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; }

/** One shared cloud (several devices talk to it). */
function fakeCloud() {
  const data = { routes: new Map(), folders: new Map(), points: new Map() }, chunks = new Map();
  let clock = 1000;
  const remote = {
    online: true,
    calls: 0,
    check() { this.calls++; if (!this.online) { const e = new Error('offline'); e.offline = true; throw e; } },
    async list(s) { this.check(); return [...data[s].entries()].map(([id, d]) => ({ id, ...structuredClone(d) })); },
    async header(s, id) { this.check(); const d = data[s].get(id); return d ? { id, ...structuredClone(d) } : null; },
    async chunks(id, n) { this.check(); return Array.from({ length: n }, (_, i) => chunks.get(`${id}/${i}`)); },
    async putRoute(id, enc, { rev }) {
      this.check();
      const old = data.routes.get(id);
      if ((!old && rev !== 1) || (old && rev !== old.rev + 1)) return 'conflict';      // the rules' compare-and-set
      const at = ++clock;
      data.routes.set(id, { ...enc.header, rev, createdAtMs: old?.createdAtMs ?? at, updatedAtMs: at });
      enc.chunks.forEach((c, i) => chunks.set(`${id}/${i}`, c));
      return { updatedAtMs: at };
    },
    async putSimple(s, id, d) { this.check(); const at = ++clock; data[s].set(id, { ...d, createdAt: at, updatedAt: at, updatedAtMs: at }); return { updatedAtMs: at }; },
    async remove(s, id) { this.check(); data[s].delete(id); },
  };
  return { data, remote };
}

/** One device: its own IndexedDB stand-in, sync bookkeeping and library for user `uid`. */
function device(cloud, uid = 'alice', inner = memoryAdapter()) {
  const meta = metaStore(fakeStorage(), uid);
  const sync = createSync({ inner, remote: cloud.remote, meta, uid, toIso: (ms) => new Date(ms).toISOString() });
  const lib = createLibrary(syncedAdapter(inner, meta), { userId: uid });
  return { inner, meta, sync, lib };
}

const routeData = (name, n = 3) => ({
  name, folderId: null, color: '#128ABA',
  editor: { state: { vertices: Array.from({ length: n }, (_, i) => ({ lon: 35 + i / 100, lat: 31 + i / 100 })) } },
  geometry: Array.from({ length: n }, (_, i) => [35 + i / 100, 31 + i / 100]),
  stats: { distance: 1234, ascent: 50, descent: 40, min: 100, max: 160 }, bbox: [35, 31, 35.1, 31.1], thumb: 'data:image/jpeg;base64,AAAA',
});

test('codec: a route survives encode → decode exactly; a big route is split into chunks; checksum is checked', async () => {
  const rec = { id: 'r1', userId: 'alice', schema: 1, createdAt: 'x', updatedAt: 'y', ...routeData('מסלול') };
  const enc = await encodeRoute(rec);
  assert.equal(enc.header.chunks, 1);
  assert.equal(enc.header.days, 0);
  const back = await decodeRoute(enc.header, enc.chunks);
  const { userId, ...rest } = rec;
  assert.deepEqual(back, rest);
  // random coordinates do not compress: > 700 kB gzip → several chunks
  const big = { ...rec, geometry: Array.from({ length: 60_000 }, () => [Math.random(), Math.random()]) };
  const e2 = await encodeRoute(big);
  assert.ok(e2.header.chunks > 1 && e2.chunks.every((c) => c.length <= CHUNK));
  assert.deepEqual((await decodeRoute(e2.header, e2.chunks)).geometry.length, 60_000);
  const bad = e2.chunks.map((c) => c.slice()); bad[0][10] ^= 1;
  await assert.rejects(decodeRoute(e2.header, bad), /checksum/);
});

test('a route, folder and point saved on device A appear on device B', async () => {
  const cloud = fakeCloud();
  const A = device(cloud), B = device(cloud);
  const f = await A.lib.createFolder('צפון');
  const r = await A.lib.createRoute({ ...routeData('מירון'), folderId: f.id });
  await A.lib.createPoint({ name: 'מעיין', icon: 'water', lon: 35.4, lat: 33, ele: 400, source: { key: 'n1', name: 'עין' } });
  await A.sync.syncNow();
  assert.equal(A.sync.pending(), 0);
  await B.sync.syncNow();
  const br = await B.lib.getRoute(r.id);
  assert.equal(br.name, 'מירון');
  assert.equal(br.folderId, f.id);
  assert.deepEqual(br.editor, r.editor);
  assert.deepEqual((await B.lib.listFolders()).map((x) => x.name), ['צפון']);
  const [p] = await B.lib.listPoints();
  assert.equal(p.name, 'מעיין'); assert.deepEqual(p.source, { key: 'n1', name: 'עין' }); assert.equal(p.ele, 400);
});

test('edits and deletes travel both ways; a second run with nothing new changes nothing', async () => {
  const cloud = fakeCloud();
  const A = device(cloud), B = device(cloud);
  const r = await A.lib.createRoute(routeData('א'));
  const r2 = await A.lib.createRoute(routeData('ב'));
  await A.sync.syncNow(); await B.sync.syncNow();
  await B.lib.renameRoute(r.id, 'א חדש');
  await B.lib.deleteRoute(r2.id);
  await B.sync.syncNow(); await A.sync.syncNow();
  assert.equal((await A.lib.getRoute(r.id)).name, 'א חדש');
  assert.equal(await A.lib.getRoute(r2.id), null);
  assert.equal(cloud.data.routes.get(r.id).rev, 2);
  const before = A.sync.stats.pushed + A.sync.stats.pulled;
  await A.sync.syncNow();
  assert.equal(A.sync.stats.pushed + A.sync.stats.pulled, before);
});

test('both devices changed the same route offline: both versions are kept', async () => {
  const cloud = fakeCloud();
  const A = device(cloud), B = device(cloud);
  const r = await A.lib.createRoute(routeData('מקור'));
  await A.sync.syncNow(); await B.sync.syncNow();
  await A.lib.renameRoute(r.id, 'גרסת A');
  await B.lib.renameRoute(r.id, 'גרסת B');
  await A.sync.syncNow();            // A first: the cloud has A's version (rev 2)
  await B.sync.syncNow();            // B: conflict → B keeps A's version under the id + its own as a copy
  const names = (await B.lib.listRoutes()).map((x) => x.name).sort();
  assert.deepEqual(names, ['גרסת A', 'גרסת B (עותק מהמכשיר)']);
  await A.sync.syncNow();
  assert.deepEqual((await A.lib.listRoutes()).map((x) => x.name).sort(), names);
  assert.equal(B.sync.stats.conflicts, 1);
});

test('offline: writes wait and go up on the next run; nothing is lost or deleted', async () => {
  const cloud = fakeCloud();
  const A = device(cloud);
  cloud.remote.online = false;
  const r = await A.lib.createRoute(routeData('בלי רשת'));
  await assert.rejects(A.sync.syncNow(), /offline/);
  assert.equal(A.sync.pending(), 1);
  assert.ok(await A.lib.getRoute(r.id));
  cloud.remote.online = true;
  await A.sync.syncNow();
  assert.equal(A.sync.pending(), 0);
  assert.equal(cloud.data.routes.size, 1);
});

test('deleted on another device but edited here meanwhile: the edit is uploaded again, not deleted', async () => {
  const cloud = fakeCloud();
  const A = device(cloud), B = device(cloud);
  const r = await A.lib.createRoute(routeData('x'));
  await A.sync.syncNow(); await B.sync.syncNow();
  await A.lib.deleteRoute(r.id); await A.sync.syncNow();
  await B.lib.renameRoute(r.id, 'x ערוך');
  await B.sync.syncNow();
  assert.equal((await B.lib.getRoute(r.id)).name, 'x ערוך');
  assert.equal(cloud.data.routes.get(r.id).rev, 1);
});

test('first sign-in: the routes saved before (no account) move into the account and up to the cloud', async () => {
  const cloud = fakeCloud();
  const inner = memoryAdapter();
  const local = createLibrary(inner);                       // signed out: userId "local"
  await local.createRoute(routeData('ישן'));
  await local.createFolder('תיקייה');
  const A = device(cloud, 'alice', inner);
  assert.equal(await A.sync.adoptLocal(), 2);
  await A.sync.syncNow();
  assert.equal(cloud.data.routes.size, 1);
  assert.equal(cloud.data.folders.size, 1);
  assert.equal((await A.lib.listRoutes())[0].name, 'ישן');
  assert.equal((await local.listRoutes()).length, 0);       // now the account's, still on the device
  assert.equal((await inner.all('routes')).length, 1);
});

test('another user on the same device sees only their own records', async () => {
  const cloud = fakeCloud(), cloudB = fakeCloud();
  const inner = memoryAdapter();
  const A = device(cloud, 'alice', inner);
  await A.lib.createRoute(routeData('של אליס'));
  const B = device(cloudB, 'bob', inner);
  assert.equal((await B.lib.listRoutes()).length, 0);
  await B.sync.syncNow();
  assert.equal(cloudB.data.routes.size, 0);                 // bob's sync never uploads alice's route
});

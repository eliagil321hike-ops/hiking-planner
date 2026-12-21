// A2 (D-089): the site's sync (site/sync.js + site/cloud-remote.js) against the Firestore emulator with the real
// rules (firestore.rules): two devices of one user, a conflict, a big route in chunks, and two users kept apart.
//   cd firebase && npm install && npm test
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import { createLibrary, memoryAdapter } from '../../site/library-store.js';
import { createSync, syncedAdapter, metaStore } from '../../site/sync.js';
import { firestoreRemote, timestampToIso } from '../../site/cloud-remote.js';

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-topo3d',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
  });
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => { await fs.setDoc(fs.doc(c.firestore(), 'meta/userCount'), { count: 0 }); });
});

function storage() { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; }
async function signUp(db, uid) {
  const b = fs.writeBatch(db);
  b.set(fs.doc(db, 'users', uid), { displayName: uid, avatarUrl: null, createdAt: fs.serverTimestamp() });
  b.update(fs.doc(db, 'meta/userCount'), { count: fs.increment(1) });
  await b.commit();
}
function device(uid) {
  const db = env.authenticatedContext(uid).firestore();
  const inner = memoryAdapter(), meta = metaStore(storage(), uid);
  const sync = createSync({ inner, remote: firestoreRemote({ db, uid, fs }), meta, uid, toIso: timestampToIso });
  return { db, sync, lib: createLibrary(syncedAdapter(inner, meta), { userId: uid }) };
}
const route = (name, n = 4) => ({
  name, folderId: null, color: '#128ABA',
  editor: { state: { vertices: Array.from({ length: n }, (_, i) => ({ lon: 18 + i / 100, lat: 67 + i / 100 })) } },
  geometry: Array.from({ length: n }, (_, i) => [18 + i / 100, 67 + i / 100]),
  stats: { distance: 5000, ascent: 300, descent: 200, min: 400, max: 700 }, bbox: [18, 67, 18.1, 67.1], thumb: null,
});

test('emulator: two devices of one user stay the same (routes, folders, points, edits, deletes)', async () => {
  const A = device('alice'), B = device('alice');
  await signUp(A.db, 'alice');
  const f = await A.lib.createFolder('שוודיה');
  const r = await A.lib.createRoute({ ...route('קונגסלדן'), folderId: f.id });
  const p = await A.lib.createPoint({ name: 'בקתה', icon: 'hut', lon: 18.5, lat: 67.9, ele: 600, source: null });
  await A.sync.syncNow();
  assert.deepEqual(A.sync.stats.errors, []);
  await B.sync.syncNow();
  assert.deepEqual(B.sync.stats.errors, []);
  assert.equal((await B.lib.getRoute(r.id)).name, 'קונגסלדן');
  assert.equal((await B.lib.listFolders())[0].name, 'שוודיה');
  assert.equal((await B.lib.listPoints())[0].name, 'בקתה');
  await B.lib.renameRoute(r.id, 'קונגסלדן צפון');
  await B.lib.deletePoint(p.id);
  await B.sync.syncNow();
  await A.sync.syncNow();
  assert.deepEqual([...A.sync.stats.errors, ...B.sync.stats.errors], []);
  assert.equal((await A.lib.getRoute(r.id)).name, 'קונגסלדן צפון');
  assert.equal((await A.lib.listPoints()).length, 0);
});

test('emulator: both devices edited one route → the rules refuse the stale save and both versions are kept', async () => {
  const A = device('alice'), B = device('alice');
  await signUp(A.db, 'alice');
  const r = await A.lib.createRoute(route('מקור'));
  await A.sync.syncNow(); await B.sync.syncNow();
  await A.lib.renameRoute(r.id, 'A'); await B.lib.renameRoute(r.id, 'B');
  await A.sync.syncNow(); await B.sync.syncNow(); await A.sync.syncNow();
  const names = (await A.lib.listRoutes()).map((x) => x.name).sort();
  assert.deepEqual(names, ['A', 'B (עותק מהמכשיר)']);
  assert.deepEqual((await B.lib.listRoutes()).map((x) => x.name).sort(), names);
});

test('emulator: a route over 700 kB is stored in chunks and read back whole', async () => {
  const A = device('alice'), B = device('alice');
  await signUp(A.db, 'alice');
  const big = { ...route('ארוך'), geometry: Array.from({ length: 70_000 }, () => [Math.random() * 10, Math.random() * 10]) };
  const r = await A.lib.createRoute(big);
  await A.sync.syncNow();
  assert.deepEqual(A.sync.stats.errors, []);
  await B.sync.syncNow();
  assert.equal((await B.lib.getRoute(r.id)).geometry.length, 70_000);
});

test('emulator: without a profile (no sign-up) nothing is saved; another user reads nothing', async () => {
  const A = device('alice');
  await A.lib.createRoute(route('x'));
  await A.sync.syncNow();
  assert.ok(A.sync.stats.errors.length >= 1);
  assert.equal(A.sync.pending(), 1);                         // kept on the device, tried again later
  await signUp(A.db, 'alice');
  await A.sync.syncNow();
  assert.equal(A.sync.pending(), 0);
  const B = device('bob');
  await signUp(B.db, 'bob');
  await B.sync.syncNow();
  assert.equal((await B.lib.listRoutes()).length, 0);
});

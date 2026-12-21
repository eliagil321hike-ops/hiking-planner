// A2 (D-089): keeps the signed-in user's library (routes, folders, personal points) the same on every device.
// Local first: the library keeps reading and writing this device's IndexedDB, so everything works offline; this
// module copies changes to the cloud and back when there is a connection. Nothing is ever deleted from the device
// because of a sync error, and an edit is never lost:
//  - every local write marks the record "dirty"; a sync pushes it (routes: compare-and-set on `rev`, firestore.rules)
//  - a record changed on another device since this one last synced is pulled
//  - both changed (a route): the cloud copy is kept under the record's id and this device's copy is saved as a new
//    route "… (עותק מהמכשיר)", so both versions stay
//  - deleted on another device: deleted here too, unless it was edited here meanwhile (then it is uploaded again)
// The remote side is injected (cloud.js → Firestore; tests → a fake), so the logic is tested without a network.

import { encodeRoute, decodeRoute, encodeFolder, encodePoint, decodeSimple } from './cloud-codec.js';
import { newId } from './library-store.js';

export const STORES = ['folders', 'routes', 'points'];

/** Sync bookkeeping per user: { routes: { id: { rev, at, dirty, deleted } }, folders: …, points: … } */
export function metaStore(storage, uid) {
  const key = `topo3d.sync.${uid}`;
  let m;
  try { m = JSON.parse(storage.getItem(key) ?? 'null'); } catch { m = null; }
  m ??= {};
  for (const s of STORES) m[s] ??= {};
  return {
    get: (s, id) => m[s][id] ?? null,
    set: (s, id, v) => { if (v) m[s][id] = v; else delete m[s][id]; storage.setItem(key, JSON.stringify(m)); },
    dirtyCount: () => STORES.reduce((n, s) => n + Object.values(m[s]).filter((x) => x.dirty).length, 0),
    raw: () => m,
  };
}

/**
 * The library's adapter while signed in: reads and writes `inner` (IndexedDB) and marks what changed.
 * `onChange` is called after each write (cloud.js schedules a sync).
 */
export function syncedAdapter(inner, meta, onChange) {
  return {
    persistent: inner.persistent,
    all: (s) => inner.all(s),
    get: (s, id) => inner.get(s, id),
    async put(s, o) {
      await inner.put(s, o);
      meta.set(s, o.id, { ...(meta.get(s, o.id) ?? { rev: 0, at: 0 }), dirty: true, deleted: false });
      onChange?.(s, o.id);
    },
    async del(s, id) {
      await inner.del(s, id);
      const m = meta.get(s, id);
      if (m && (m.rev || m.at)) meta.set(s, id, { ...m, dirty: true, deleted: true });
      else meta.set(s, id, null);                       // never reached the cloud: nothing to delete there
      onChange?.(s, id);
    },
  };
}

/**
 * One sync engine for one signed-in user.
 * @param {object} o
 * @param {object} o.inner   the device store (IndexedDB adapter)
 * @param {object} o.remote  cloud API (cloud.js firestoreRemote): list, header, chunks, putRoute, putSimple, remove
 * @param {object} o.meta    metaStore(...)
 * @param {string} o.uid
 * @param {(t: any) => string} o.toIso   cloud timestamp → ISO string
 */
export function createSync({ inner, remote, meta, uid, toIso = (x) => new Date(x).toISOString(), log = () => {} }) {
  let running = null, again = false;
  const stats = { runs: 0, pushed: 0, pulled: 0, deletedHere: 0, deletedThere: 0, conflicts: 0, errors: [], last: null };
  const mine = (o) => o && o.userId === uid;

  async function pullRoute(id, head) {
    const chunks = await remote.chunks(id, head.chunks);
    const rec = await decodeRoute(head, chunks);
    await inner.put('routes', { ...rec, id, userId: uid });
    meta.set('routes', id, { rev: head.rev, at: head.updatedAtMs, dirty: false, deleted: false });
    stats.pulled++;
  }
  async function pullSimple(s, id, head) {
    await inner.put(s, { ...decodeSimple(s, id, head, toIso), userId: uid });
    meta.set(s, id, { rev: 0, at: head.updatedAtMs, dirty: false, deleted: false });
    stats.pulled++;
  }

  async function pushRoute(rec, head) {
    const m = meta.get('routes', rec.id);
    const enc = await encodeRoute(rec);
    if (head && m?.rev && head.rev !== m.rev) return 'conflict';          // changed on another device meanwhile
    if (head && !m?.rev) return 'conflict';                               // exists there, never synced here
    const rev = head ? head.rev + 1 : 1;
    const res = await remote.putRoute(rec.id, enc, { rev, head });
    if (res === 'conflict') return 'conflict';
    meta.set('routes', rec.id, { rev, at: res?.updatedAtMs ?? Date.now(), dirty: false, deleted: false });
    stats.pushed++;
    return 'ok';
  }
  async function pushSimple(s, rec, head) {
    const data = s === 'folders' ? encodeFolder(rec) : encodePoint(rec);
    const res = await remote.putSimple(s, rec.id, data, { head });
    meta.set(s, rec.id, { rev: 0, at: res?.updatedAtMs ?? Date.now(), dirty: false, deleted: false });
    stats.pushed++;
  }

  /** Both sides changed a route: keep the cloud copy under the id, this device's copy as a new route. */
  async function keepBoth(local, head) {
    stats.conflicts++;
    const copy = { ...local, id: newId(), name: `${local.name} (עותק מהמכשיר)`.slice(0, 80), updatedAt: new Date().toISOString() };
    await inner.put('routes', copy);
    meta.set('routes', copy.id, { rev: 0, at: 0, dirty: true, deleted: false });
    if (head) await pullRoute(local.id, head);
    else { await inner.del('routes', local.id); meta.set('routes', local.id, null); }
    await pushRoute(copy, null);
  }

  async function syncStore(s) {
    const cloud = new Map((await remote.list(s)).map((h) => [h.id, h]));
    const local = new Map((await inner.all(s)).filter(mine).map((r) => [r.id, r]));
    const ids = new Set([...cloud.keys(), ...local.keys(), ...Object.keys(meta.raw()[s])]);
    for (const id of ids) {
      const L = local.get(id), C = cloud.get(id), M = meta.get(s, id);
      try {
        if (M?.deleted) {                                   // deleted here
          if (C) { await remote.remove(s, id, C); stats.deletedThere++; }
          meta.set(s, id, null);
          continue;
        }
        if (L && (!M || M.dirty)) {                         // new or changed here
          if (s === 'routes') {
            if ((await pushRoute(L, C ?? null)) === 'conflict') {
              const H = C ?? (await remote.header(s, id));
              // Refused with nothing in the cloud: not a conflict (e.g. no profile yet). Keep it here, retry later.
              if (!H) throw Object.assign(new Error('write refused'), { code: 'permission-denied' });
              await keepBoth(L, H);
            }
          } else {
            await pushSimple(s, L, C ?? null);              // folders and points: the last edit wins
          }
          continue;
        }
        if (L && M && !C) {                                 // deleted on another device
          await inner.del(s, id); meta.set(s, id, null); stats.deletedHere++;
          continue;
        }
        if (C && (!L || !M || (s === 'routes' ? C.rev !== M.rev : C.updatedAtMs > M.at))) {   // new or changed there
          if (s === 'routes') await pullRoute(id, C); else await pullSimple(s, id, C);
          continue;
        }
        if (!L && !C && M) meta.set(s, id, null);
      } catch (e) {
        stats.errors.push(`${s}/${id}: ${e?.code ?? e?.message ?? e}`);
        log(`sync ${s}/${id}: ${e?.message ?? e}`);
        if (e?.offline) throw e;                            // no network: stop this run, try again later
      }
    }
  }

  /** Copy this device's not-signed-in library (userId "local") into the account: records are re-stamped, not deleted. */
  async function adoptLocal(localUser = 'local') {
    let n = 0;
    for (const s of STORES) {
      for (const r of await inner.all(s)) {
        if (r.userId !== localUser) continue;
        await inner.put(s, { ...r, userId: uid });
        meta.set(s, r.id, { rev: 0, at: 0, dirty: true, deleted: false });
        n++;
      }
    }
    return n;
  }

  async function run() {
    stats.runs++;
    stats.errors = [];
    for (const s of STORES) await syncStore(s);
    stats.last = new Date().toISOString();
    return stats;
  }

  /** Run a sync; a request during a run starts one more run right after it. */
  function syncNow() {
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        do { again = false; await run(); } while (again);
        return stats;
      } finally { running = null; }
    })();
    return running;
  }

  return { syncNow, adoptLocal, stats, isRunning: () => Boolean(running), pending: () => meta.dirtyCount() };
}

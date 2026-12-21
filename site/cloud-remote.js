// A2 (D-089): the cloud side of the sync (site/sync.js) on Cloud Firestore, in the layout firebase/firestore.rules
// allows: users/{uid}/routes/{id} (+ chunks/{i}), users/{uid}/folders/{id}, users/{uid}/points/{id}.
// `fs` = the Firestore functions (modular SDK): the site passes the ones loaded from gstatic, the emulator tests
// (firebase/tests) the npm package's, so the same code is tested against the real rules.

/** Firestore error → is it "no connection"? (then the sync stops and tries again later) */
export const isOffline = (e) => e?.code === 'unavailable' || e?.code === 'deadline-exceeded' || (typeof navigator !== 'undefined' && navigator.onLine === false);

export function firestoreRemote({ db, uid, fs }) {
  const { collection, doc, getDoc, getDocs, writeBatch, serverTimestamp, Bytes } = fs;
  const col = (s) => collection(db, 'users', uid, s);
  const ref = (s, id) => doc(db, 'users', uid, s, id);
  const chunkRef = (id, i) => doc(db, 'users', uid, 'routes', id, 'chunks', String(i));
  const ms = (t) => (t?.toMillis ? t.toMillis() : 0);
  const wrap = async (fn) => {
    try { return await fn(); } catch (e) { if (isOffline(e)) e.offline = true; throw e; }
  };
  const row = (d) => ({ id: d.id, ...d.data(), updatedAtMs: ms(d.data().updatedAt) });

  return {
    list: (s) => wrap(async () => (await getDocs(col(s))).docs.map(row)),
    header: (s, id) => wrap(async () => { const d = await getDoc(ref(s, id)); return d.exists() ? row(d) : null; }),
    chunks: (id, n) => wrap(() => Promise.all(Array.from({ length: n }, async (_, i) => {
      const d = await getDoc(chunkRef(id, i));
      if (!d.exists()) throw Object.assign(new Error(`chunk ${i} missing`), { code: 'route-incomplete' });
      return d.data().data.toUint8Array();
    }))),
    /** Header + chunks in one batch; `head` = the stored header (update) or null (create). */
    putRoute: (id, enc, { rev, head }) => wrap(async () => {
      const b = writeBatch(db);
      b.set(ref('routes', id), { ...enc.header, rev, createdAt: head ? head.createdAt : serverTimestamp(), updatedAt: serverTimestamp() });
      enc.chunks.forEach((c, i) => b.set(chunkRef(id, i), { data: Bytes.fromUint8Array(c), rev }));
      for (let i = enc.chunks.length; i < (head?.chunks ?? 0); i++) b.delete(chunkRef(id, i));
      try { await b.commit(); } catch (e) {
        if (e?.code === 'permission-denied') return 'conflict';     // rev moved on (another device saved first)
        throw e;
      }
      return { updatedAtMs: Date.now() };
    }),
    putSimple: (s, id, data, { head }) => wrap(async () => {
      const b = writeBatch(db);
      b.set(ref(s, id), { ...data, createdAt: head ? head.createdAt : serverTimestamp(), updatedAt: serverTimestamp() });
      await b.commit();
      return { updatedAtMs: Date.now() };
    }),
    remove: (s, id, head) => wrap(async () => {
      const b = writeBatch(db);
      if (s === 'routes') for (let i = 0; i < (head?.chunks ?? 0); i++) b.delete(chunkRef(id, i));
      b.delete(ref(s, id));
      await b.commit();
    }),
  };
}

/** Timestamp → ISO string (local records keep ISO dates). */
export const timestampToIso = (t) => (t?.toDate ? t.toDate().toISOString() : new Date().toISOString());

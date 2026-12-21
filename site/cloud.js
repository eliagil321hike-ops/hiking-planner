// A2 (D-089): accounts – sign in with Google, the account menu, and the sync of My Routes, folders and personal
// points between devices (site/sync.js). The owner and up to CLOUD.maxUsers friends; each sees only their own data
// (firebase/firestore.rules). Local first: the device keeps working offline and the sync catches up later.
//  - Website / desktop app: Google's sign-in window (signInWithPopup).
//  - Android app: Android's own account picker through the Capacitor Firebase Authentication plugin (Google blocks
//    its sign-in pages inside app WebViews); the plugin returns a Google ID token, the web SDK signs in with it.
// The last signed-in user is remembered on the device, so their routes show at once, also offline, before Firebase
// has loaded.

import { CLOUD } from './cloud-config.js';
import { createSync, syncedAdapter, metaStore } from './sync.js';
import { firestoreRemote, timestampToIso } from './cloud-remote.js';

const USER_KEY = 'topo3d.cloudUser';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function initCloud(ctx) {
  const { $, t, notify } = ctx;
  const out = (ctx.results.cloud = { configured: Boolean(CLOUD.firebase), signedIn: null, sync: null, events: [] });
  const btn = $('btn-account'), menu = $('menu-account');
  if (!CLOUD.firebase || !btn) return out;
  btn.hidden = false;
  const native = Boolean(globalThis.Capacitor?.isNativePlatform?.());
  const nativeAuth = () => globalThis.Capacitor?.Plugins?.FirebaseAuthentication;

  let fb = null, fbP = null;                // Firebase modules + app objects, loaded on demand
  let user = null;                          // { uid, name, email, photo }
  let engine = null, timer = null, status = 'idle', lastError = null;
  const log = (m) => { out.events.push(m); ctx.log?.(`cloud: ${m}`); };

  // ---------------------------------------------------------------- Firebase (www.gstatic.com, pinned version)
  function load() {
    fbP ??= (async () => {
      const base = `https://www.gstatic.com/firebasejs/${CLOUD.sdk}/`;
      const [app, auth, store] = await Promise.all(['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'].map((f) => import(base + f)));
      const a = app.initializeApp(CLOUD.firebase);
      const authObj = auth.getAuth(a);
      const db = store.initializeFirestore(a, {});           // memory cache: the device store is IndexedDB (library)
      const emu = new URLSearchParams(location.search).get('emu');   // tests: ?emu=127.0.0.1 (Auth + Firestore emulators)
      if (emu) { auth.connectAuthEmulator(authObj, `http://${emu}:9099`, { disableWarnings: true }); store.connectFirestoreEmulator(db, emu, 8080); }
      fb = { app: a, auth, store, authObj, db };
      return fb;
    })().catch((e) => { fbP = null; throw e; });
    return fbP;
  }

  // ---------------------------------------------------------------- user ↔ library
  function remembered() { try { return JSON.parse(localStorage.getItem(USER_KEY) ?? 'null'); } catch { return null; } }
  function remember(u) { if (u) localStorage.setItem(USER_KEY, JSON.stringify(u)); else localStorage.removeItem(USER_KEY); }

  /** Point the library at this user's records (synced) or back at the device's own (signed out). */
  function useUser(u) {
    user = u;
    out.signedIn = u ? { uid: u.uid, name: u.name } : null;
    clearInterval(timer); timer = null;
    const lib = ctx.library;
    if (!u) { engine = null; lib?.setStore(null, null); render(); return; }
    const inner = lib.deviceAdapter();
    const meta = metaStore(localStorage, u.uid);
    engine = createSync({ inner, meta, uid: u.uid, log, toIso: timestampToIso,
      remote: lazyRemote(u.uid) });
    lib.setStore(syncedAdapter(inner, meta, () => schedule(1500)), u.uid);
    timer = setInterval(() => schedule(0), 5 * 60_000);
    render();
  }
  /** The Firestore side, created on first use (Firebase may still be loading, or offline). */
  function lazyRemote(uid) {
    let r = null;
    const get = async () => {
      if (r) return r;
      const f = await load();
      if (!f.authObj.currentUser || f.authObj.currentUser.uid !== uid) throw Object.assign(new Error('not signed in'), { offline: true });
      r = firestoreRemote({ db: f.db, uid, fs: f.store });
      return r;
    };
    return new Proxy({}, { get: (_, k) => async (...a) => (await get())[k](...a) });
  }

  let pending = null;
  function schedule(ms) {
    clearTimeout(pending);
    pending = setTimeout(() => syncNow(), ms);
  }
  async function syncNow() {
    if (!engine) return null;
    if (navigator.onLine === false) { status = 'offline'; render(); return null; }
    status = 'syncing'; render();
    try {
      const s = await engine.syncNow();
      status = s.errors.length ? 'error' : 'ok';
      lastError = s.errors[0] ?? null;
      out.sync = { ...s, pending: engine.pending() };
      if (s.pulled || s.deletedHere) { ctx.library?.reload?.(); ctx.markers?.reload?.(); }
      if (s.conflicts) notify(t('acc.conflict'));
    } catch (e) {
      status = e?.offline ? 'offline' : 'error';
      lastError = e?.message ?? String(e);
      out.sync = { error: lastError, pending: engine?.pending() };
    }
    render();
    return out.sync;
  }

  // ---------------------------------------------------------------- sign-in / sign-out / delete
  /** First sign-in of this Google account: profile + the shared account counter, in one write (rules). */
  async function ensureProfile(f, u) {
    const { doc, getDoc, writeBatch, serverTimestamp, increment } = f.store;
    if ((await getDoc(doc(f.db, 'users', u.uid))).exists()) return 'ok';
    const b = writeBatch(f.db);
    b.set(doc(f.db, 'users', u.uid), { displayName: (u.name || u.email || '').slice(0, 200), avatarUrl: u.photo ?? null, createdAt: serverTimestamp() });
    b.update(doc(f.db, 'meta/userCount'), { count: increment(1) });
    try { await b.commit(); return 'new'; } catch (e) {
      const c = (await getDoc(doc(f.db, 'meta/userCount')).catch(() => null))?.data()?.count;
      if (c != null && c >= CLOUD.maxUsers) return 'full';
      throw e;
    }
  }

  async function signIn() {
    try {
      status = 'signing'; render();
      const f = await load();
      let cred;
      if (native) {
        const plugin = nativeAuth();
        if (!plugin) { notify(t('acc.nativeSoon')); status = 'idle'; render(); return; }
        const res = await plugin.signInWithGoogle({ skipNativeAuth: true });
        const token = res?.credential?.idToken;
        if (!token) throw new Error('no Google token');
        cred = await f.auth.signInWithCredential(f.authObj, f.auth.GoogleAuthProvider.credential(token));
      } else {
        cred = await f.auth.signInWithPopup(f.authObj, new f.auth.GoogleAuthProvider());
      }
      const g = cred.user;
      const u = { uid: g.uid, name: g.displayName ?? '', email: g.email ?? '', photo: g.photoURL ?? null };
      const prof = await ensureProfile(f, u);
      if (prof === 'full') {
        await f.auth.signOut(f.authObj);
        status = 'idle'; render();
        notify(t('acc.full', { n: CLOUD.maxUsers }));
        return;
      }
      remember(u);
      useUser(u);
      const moved = await engine.adoptLocal();          // routes saved before signing in move into the account
      if (moved) { ctx.library?.reload?.(); notify(t('acc.moved', { n: moved })); }
      out.events.push(`signed in (${prof}), moved ${moved}`);
      await syncNow();
    } catch (e) {
      status = 'idle'; render();
      if (/popup-closed|cancel/i.test(String(e?.code ?? e?.message))) return;
      log(`sign-in: ${e?.code ?? e?.message}`);
      notify(t('acc.signInFailed'));
    }
  }

  async function signOut() {
    if (engine?.pending()) {
      await syncNow();
      if (engine?.pending() && !confirm(t('acc.signOutPending', { n: engine.pending() }))) return;
    }
    try { const f = await load(); await f.auth.signOut(f.authObj); if (native) await nativeAuth()?.signOut?.(); } catch { /* signed out locally anyway */ }
    remember(null);
    useUser(null);
  }

  /** Delete the cloud data and the account. This device keeps the routes (as "not signed in" again). */
  async function deleteAccount() {
    if (!user || !confirm(t('acc.deleteConfirm'))) return;
    try {
      const f = await load();
      const { doc, collection, getDocs, writeBatch, increment } = f.store;
      for (const s of ['routes', 'folders', 'points']) {
        for (const d of (await getDocs(collection(f.db, 'users', user.uid, s))).docs) {
          const b = writeBatch(f.db);
          if (s === 'routes') for (let i = 0; i < (d.data().chunks ?? 0); i++) b.delete(doc(f.db, 'users', user.uid, 'routes', d.id, 'chunks', String(i)));
          b.delete(d.ref);
          await b.commit();
        }
      }
      const b = writeBatch(f.db);
      b.delete(doc(f.db, 'users', user.uid));
      b.update(doc(f.db, 'meta/userCount'), { count: increment(-1) });
      await b.commit();
      // keep this device's copies, signed out
      const inner = ctx.library.deviceAdapter();
      for (const s of ['routes', 'folders', 'points']) for (const r of await inner.all(s)) if (r.userId === user.uid) await inner.put(s, { ...r, userId: 'local' });
      localStorage.removeItem(`topo3d.sync.${user.uid}`);
      try { await f.authObj.currentUser?.delete(); } catch { /* needs a recent sign-in: the auth record holds no data */ }
      await f.auth.signOut(f.authObj).catch(() => {});
      remember(null);
      useUser(null);
      notify(t('acc.deleted'));
    } catch (e) {
      log(`delete: ${e?.code ?? e?.message}`);
      notify(t('acc.deleteFailed'));
    }
  }

  // ---------------------------------------------------------------- menu
  const avatar = (u, size) => (u?.photo
    ? `<img class="acc-avatar" src="${esc(u.photo)}" alt="" width="${size}" height="${size}" referrerpolicy="no-referrer">`
    : `<span class="acc-avatar acc-initial" style="width:${size}px;height:${size}px">${esc((u?.name || u?.email || '?').trim()[0] ?? '?')}</span>`);
  function statusText() {
    const n = engine?.pending() ?? 0;
    if (status === 'syncing') return t('acc.syncing');
    if (status === 'offline') return n ? t('acc.offlinePending', { n }) : t('acc.offline');
    if (status === 'error') return t('acc.error');
    if (n) return t('acc.pending', { n });
    return out.sync?.last ? t('acc.synced', { time: new Date(out.sync.last).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }) }) : t('acc.ready');
  }
  function render() {
    btn.innerHTML = user ? avatar(user, 28) : '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20c1.3-4 4.3-6 7.5-6s6.2 2 7.5 6"/></svg>';
    btn.classList.toggle('acc-on', Boolean(user));
    btn.title = user ? `${user.name || user.email} · ${statusText()}` : t('acc.signIn');
    btn.setAttribute('aria-label', btn.title);
    if (!user) {
      menu.innerHTML = `<header class="popover-head"><strong>${t('acc.title')}</strong></header>
        <p class="acc-text">${t('acc.why')}</p>
        <button type="button" class="acc-google" data-act="signin" ${status === 'signing' ? 'disabled' : ''}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#4285F4" d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4a4.6 4.6 0 0 1-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3z"/><path fill="#34A853" d="M12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3.1v2.6A10 10 0 0 0 12 22z"/><path fill="#FBBC05" d="M6.4 14c-.2-.6-.3-1.3-.3-2s.1-1.4.3-2V7.4H3.1a10 10 0 0 0 0 9.2L6.4 14z"/><path fill="#EA4335" d="M12 6c1.5 0 2.8.5 3.8 1.5l2.9-2.9A10 10 0 0 0 3.1 7.4L6.4 10C7.2 7.7 9.4 6 12 6z"/></svg>
          <span>${status === 'signing' ? t('acc.signingIn') : t('acc.google')}</span></button>
        <p class="acc-small">${t('acc.privacy')}</p>`;
      return;
    }
    menu.innerHTML = `<header class="popover-head"><strong>${t('acc.title')}</strong></header>
      <div class="acc-user">${avatar(user, 40)}<div><b>${esc(user.name)}</b><small>${esc(user.email)}</small></div></div>
      <p class="acc-status acc-${status}" role="status">${statusText()}</p>
      ${status === 'error' && lastError ? `<p class="acc-small">${esc(lastError)}</p>` : ''}
      <button type="button" class="btn" data-act="sync" ${status === 'syncing' ? 'disabled' : ''}>${t('acc.syncNow')}</button>
      <button type="button" class="btn" data-act="signout">${t('acc.signOut')}</button>
      <details class="advanced"><summary>${t('acc.more')}</summary>
        <p class="acc-small">${t('acc.privacy')}</p>
        <button type="button" class="btn danger" data-act="delete">${t('acc.delete')}</button></details>`;
  }
  menu.addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'signin') signIn();
    else if (a === 'sync') syncNow();
    else if (a === 'signout') signOut();
    else if (a === 'delete') deleteAccount();
  });
  window.addEventListener('online', () => schedule(500));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(1000); });

  // ---------------------------------------------------------------- start
  const saved = remembered();
  if (saved?.uid) {
    useUser(saved);                         // this user's routes at once (offline too)
    load().then((f) => f.auth.onAuthStateChanged(f.authObj, (g) => {
      if (g && g.uid === saved.uid) { schedule(300); return; }
      if (!g && user?.uid === saved.uid) { log('session ended'); remember(null); useUser(null); notify(t('acc.sessionEnded')); }
    })).catch((e) => { status = 'offline'; render(); log(`firebase not loaded: ${e?.message}`); });
  } else {
    render();
  }

  Object.assign(out, { signIn, signOut, syncNow, deleteAccount, user: () => user, engine: () => engine });
  ctx.cloud = out;
  return out;
}

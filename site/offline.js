// A3 (D-088): offline region packs – the "Offline maps" screen. Only inside the Android app, where the native
// plugin OfflinePacks (app/android …/OfflinePacksPlugin.java) downloads a pack's map and DEM files and keeps the
// single files the app needs offline; the WebView then reads map tiles from the pack and, without internet, the
// kept files (PackWebViewClient.java). The website never shows this screen.
// Catalog: offline/packs.json (built by .github/workflows/offline-packs.yml; the live site's copy when newer).

const LIVE = 'https://eliagil321hike-ops.github.io/hiking-planner/';
// Glyph ranges kept for offline labels: Latin + Latin Extended (Swedish, Sami), Hebrew, Arabic (places in and around
// Israel without a Hebrew name; the RTL plugin shapes them into the presentation forms 64256+ and 65024+),
// punctuation. A range missing offline takes all labels of its map tile with it. Others (e.g. CJK) are not needed.
export const GLYPH_RANGES = ['0-255', '256-511', '512-767', '1280-1535', '1536-1791', '8192-8447', '64256-64511', '65024-65279'];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const inBox = ([w, s, e, n], lon, lat, m = 0) => lon >= w - m && lon <= e + m && lat >= s - m && lat <= n + m;
const boxesMeet = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
/** URL-encode a font stack the way a request URL carries it (spaces as %20, commas kept). */
const encStack = (fonts) => fonts.map((f) => encodeURIComponent(f)).join(',');

/** Font stacks used by the style's symbol layers (arrays of font names, inside expressions too). */
export function fontStacks(style) {
  const out = new Map();
  const walk = (v) => {
    if (!Array.isArray(v)) return;
    if (v.length && v.every((x) => typeof x === 'string' && / /.test(x))) { out.set(v.join(','), v); return; }
    v.forEach(walk);
  };
  for (const l of style?.layers ?? []) walk(l.layout?.['text-font']);
  return [...out.values()];
}

/**
 * Every single file a pack needs offline, besides its map and DEM tiles (pure; unit-tested).
 * @param {object} o
 * @param {number[]} o.bbox            west, south, east, north
 * @param {string} o.styleUrl          base style URL; o.style its JSON (sources, sprite, glyphs, layers)
 * @param {object} [o.osm]             { indexUrl, base, index } – the OSM extract (data/osm)
 * @param {object} [o.routing]         { base, index } – walking-network tiles (data/routing)
 * @param {object} [o.trails]          { base, index } – whole long trails (data/trails)
 */
export function packUrls({ bbox, styleUrl, style, osm, routing, trails }) {
  const urls = new Set([styleUrl]);
  for (const s of Object.values(style?.sources ?? {})) if (s.url && /^https:/.test(s.url)) urls.add(s.url);   // TileJSON
  for (const sp of [].concat(style?.sprite ?? []).map((x) => (typeof x === 'string' ? x : x.url))) {
    for (const suf of ['.json', '.png', '@2x.json', '@2x.png']) urls.add(sp + suf);
  }
  if (style?.glyphs) {
    for (const fonts of fontStacks(style)) {
      for (const r of GLYPH_RANGES) urls.add(style.glyphs.replace('{fontstack}', encStack(fonts)).replace('{range}', r));
    }
  }
  if (osm?.index) {
    urls.add(osm.indexUrl);
    const size = osm.index.cell ?? 0.5;
    for (const key of Object.keys(osm.index.cells ?? {})) {
      const [i, j] = key.split('_').map(Number);          // i = latitude row, j = longitude column
      const cell = [j * size, i * size, (j + 1) * size, (i + 1) * size];
      if (boxesMeet(cell, [bbox[0] - size, bbox[1] - size, bbox[2] + size, bbox[3] + size])) urls.add(`${osm.base}${key}.json`);
    }
  }
  if (routing?.index) {
    urls.add(`${routing.base}index.json`);
    const v = encodeURIComponent(routing.index.version);
    for (const key of routing.index.tiles ?? []) {
      const [x, y] = key.split('_').map(Number);          // 0.1° tiles: x = lon / 0.1, y = lat / 0.1
      if (inBox(bbox, (x + 0.5) * 0.1, (y + 0.5) * 0.1, 0.2)) urls.add(`${routing.base}t/${key}.bin?v=${v}`);
    }
  }
  if (trails?.index) {
    urls.add(`${trails.base}index.json`);
    for (const tr of trails.index.trails ?? []) if (tr.bbox && boxesMeet(tr.bbox, bbox)) urls.add(`${trails.base}${tr.id}.json`);
  }
  return [...urls];
}

/** The catalog's packs by country, in catalog order: [[country, packs], …] (pure; unit-tested). */
export function byCountry(packs) {
  const m = new Map();
  for (const p of packs) { if (!m.has(p.country)) m.set(p.country, []); m.get(p.country).push(p); }
  return [...m];
}

// sizes are isolated left-to-right (U+2066 … U+2069), so "544 MB" keeps its order inside Hebrew text
const fmtBytes = (b) => `\u2066${b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`}\u2069`;

export function initOffline(ctx) {
  const plugin = globalThis.Capacitor?.Plugins?.OfflinePacks;
  const out = (ctx.results.offline = { available: Boolean(plugin), catalog: null, installs: [] });
  const btn = ctx.$('btn-offline');
  if (!plugin || !btn) return out;
  const { t, $ } = ctx;
  btn.hidden = false;
  const panel = $('offline-panel');
  let catalog = null, state = null, busy = {}, lastError = {};

  async function loadCatalog() {
    const read = async (u) => { try { const r = await fetch(u, { cache: 'no-cache' }); return r.ok ? r.json() : null; } catch { return null; } };
    const [local, live] = await Promise.all([read('./offline/packs.json'), read(`${LIVE}offline/packs.json`)]);
    catalog = [local, live].filter(Boolean).sort((a, b) => String(b.built).localeCompare(String(a.built)))[0] ?? { packs: [] };
    out.catalog = { built: catalog.built, packs: catalog.packs.length };
  }
  async function refresh() { state = await plugin.list(); out.state = state; render(); }

  plugin.addListener('progress', (e) => {
    busy[e.id] = e;
    const bar = panel.querySelector(`[data-pack="${CSS.escape(e.id)}"] .off-prog i`);
    const txt = panel.querySelector(`[data-pack="${CSS.escape(e.id)}"] .off-meta-p`);
    if (bar) bar.style.width = `${Math.round((100 * e.done) / Math.max(1, e.total))}%`;
    if (txt) txt.textContent = e.phase === 'map' ? t('off.progMap', { done: fmtBytes(e.done), total: fmtBytes(e.total) }) : t('off.progData', { done: e.done, total: e.total });
    else render();
  });

  /** Every single file for `pack`: the current style and the OSM extract / routing / trail indexes. */
  async function urlsFor(pack) {
    const j = async (u) => { const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };
    const styleUrl = ctx.overlay.base;
    const style = ctx.map.getStyle();                       // the merged style: its fonts include the Topo3D labels
    const base = await j(styleUrl).catch(() => ({}));
    style.sprite ??= base.sprite; style.glyphs ??= base.glyphs;
    const loader = ctx.overlay.osmExtract?.loader;
    const opt = (p) => p.catch(() => null);
    const [osmIndex, routingIndex, trailsIndex] = await Promise.all([
      loader ? opt(j(loader.index)) : null, opt(j(`${LIVE}data/routing/index.json`)), opt(j(`${LIVE}data/trails/index.json`))]);
    return packUrls({
      bbox: pack.bbox, styleUrl, style,
      osm: osmIndex && { indexUrl: loader.index, base: loader.base, index: osmIndex },
      routing: routingIndex && { base: `${LIVE}data/routing/`, index: routingIndex },
      trails: trailsIndex && { base: `${LIVE}data/trails/`, index: trailsIndex },
    });
  }

  async function install(pack) {
    if (state && !state.online) { ctx.notify(t('off.needNet')); return; }
    const free = state?.free ?? Infinity;
    if (pack.bytes * 1.05 > free) { ctx.notify(t('off.noSpace', { size: fmtBytes(pack.bytes) })); return; }
    delete lastError[pack.id];
    busy[pack.id] = { id: pack.id, phase: 'map', done: 0, total: pack.bytes };
    render();
    const t0 = performance.now();
    try {
      const urls = await urlsFor(pack);
      await plugin.install({ pack, urls });
      out.installs.push({ id: pack.id, ok: true, urls: urls.length, s: Math.round((performance.now() - t0) / 1000) });
      ctx.notify(t('off.done', { name: pack.name?.he ?? pack.id }));
    } catch (e) {
      const msg = String(e?.message ?? e);
      out.installs.push({ id: pack.id, ok: false, error: msg });
      if (!/cancel/.test(msg)) { lastError[pack.id] = msg; ctx.notify(t('off.failed')); }
    }
    delete busy[pack.id];
    await refresh();
  }

  async function removePack(id) {
    const p = catalog.packs.find((x) => x.id === id);
    if (!confirm(t('off.confirmDelete', { name: p?.name?.he ?? id }))) return;
    await plugin.remove({ id });
    delete busy[id];
    await refresh();
  }

  function render() {
    if (panel.hidden || !catalog || !state) return;
    const have = new Map(state.packs.map((p) => [p.id, p]));
    const used = state.packs.reduce((s, p) => s + p.bytes, 0) + (state.keptBytes ?? 0);
    const chips = `<span class="off-chip">${t('off.chipMap')}</span><span class="off-chip">${t('off.chipDem')}</span><span class="off-chip">${t('off.chipTrails')}</span><span class="off-chip">${t('off.chipRouting')}</span>`;
    const card = (p) => {
      const h = have.get(p.id), b = busy[p.id];
      const installed = h?.complete && h.pack?.files?.every((f, i) => f.sha256 === p.files[i]?.sha256);
      const outdated = h?.complete && !installed;
      let side, extra = '';
      if (b) {
        side = `<button type="button" class="off-btn ghost" data-act="cancel">${t('off.cancel')}</button>`;
        extra = `<div class="off-prog"><i style="width:${Math.round((100 * b.done) / Math.max(1, b.total))}%"></i></div>`;
      } else if (installed) {
        side = `<span class="off-ok">✓ ${t('off.saved')}</span><button type="button" class="off-btn ghost" data-act="delete">${t('off.delete')}</button>`;
      } else if (outdated) {
        side = `<button type="button" class="off-btn" data-act="install">${t('off.update')}</button><button type="button" class="off-btn ghost" data-act="delete">${t('off.delete')}</button>`;
      } else {
        side = `<button type="button" class="off-btn" data-act="install">${h ? t('off.resume') : t('off.download')}</button>`;
      }
      const meta = b ? `<span class="off-meta-p">${t('off.starting')}</span>`
        : `${esc(p.sub?.he ?? '')} · ${fmtBytes(p.bytes)}${installed && h.pack?.installed ? ` · ${t('off.savedOn', { d: new Date(h.pack.installed).toLocaleDateString('he-IL') })}` : ''}`;
      return `<article class="off-card" data-pack="${esc(p.id)}">
        <div class="off-body"><h3>${esc(p.name?.he ?? p.id)}</h3><p class="off-meta">${meta}</p>
          <div class="off-chips">${chips}</div>${lastError[p.id] ? `<p class="off-err">${t('off.failed')} (${esc(lastError[p.id])})</p>` : ''}</div>
        <div class="off-side">${side}</div>${extra}</article>`;
    };
    panel.innerHTML = `
      <header class="lib-head"><h2>${t('off.title')}</h2>
        <span class="off-net ${state.online ? 'on' : 'off'}">${state.online ? t('off.online') : t('off.offline')}</span>
        <button type="button" class="lib-x" data-act="close" aria-label="${t('lib.close')}" title="${t('lib.close')}">✕</button></header>
      <p class="off-store">${t('off.storage', { used: fmtBytes(used), free: fmtBytes(state.free) })}</p>
      <p class="off-hint">${t('off.hint')}</p>
      ${byCountry(catalog.packs).map(([c, ps]) => `<h4 class="off-country">${esc(t(`off.country.${c}`))}</h4>${ps.map(card).join('')}`).join('') || `<p class="off-hint">${t('off.noCatalog')}</p>`}
      <p class="off-hint small">${t('off.credits')}</p>`;
  }

  panel.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const id = b.closest('[data-pack]')?.dataset.pack;
    const pack = catalog?.packs.find((p) => p.id === id);
    if (b.dataset.act === 'close') close();
    else if (b.dataset.act === 'install' && pack) install(pack);
    else if (b.dataset.act === 'cancel') plugin.cancel({ id });
    else if (b.dataset.act === 'delete') removePack(id);
  });
  function close() { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
  async function open() {
    ctx.menus?.closeAll?.();
    panel.hidden = false;
    btn.setAttribute('aria-expanded', 'true');   // native.js: the back button sees an open screen and closes it
    panel.innerHTML = `<header class="lib-head"><h2>${t('off.title')}</h2></header><p class="off-hint">…</p>`;
    await Promise.all([catalog ? null : loadCatalog(), refresh()]);
    render();
  }
  btn.addEventListener('click', open);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden && !document.querySelector('dialog[open]')) close(); });
  ctx.map.on('click', () => { if (!panel.hidden) close(); });
  out.open = open;
  out.isOpen = () => !panel.hidden;
  out.close = close;
  return out;
}

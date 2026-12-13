// Route colours (design update D, owner-approved 2026-12-13). Every route and day colour is fully saturated (100 %)
// with relative luminance ≥ 0.42, far from every map and trail colour (trails ≤ 0.35, map colours ≤ 75 % saturation);
// the dark edge under the line separates the bright line from a light map. Day colours: days-core.js (DAY_COLORS).
// Written in lower case so a colour saved before this change (#39ff14, #00e5ff, #ffe500) is the same string.

/** The default route colour: neon green. */
export const ROUTE_COLOR = '#39ff14';
/** Route colours offered by the colour picker, in this order. */
export const ROUTE_COLORS = ['#39ff14', '#00e5ff', '#ffe500', '#ff85e8', '#ffaa1a', '#c4a1ff'];
/** Colours of the earlier palette (D-049) → their new colour. A saved route keeps a matching colour. */
export const OLD_ROUTE_COLORS = { '#ff2bd6': '#ff85e8', '#ff6a00': '#ffaa1a', '#7c4dff': '#c4a1ff' };

/** The colour a stored route is drawn in: a current colour as is, an old one mapped to its new colour, anything
 *  else (missing or unknown) the default. Hex case is ignored. */
export function routeColorOf(c) {
  const k = typeof c === 'string' ? c.trim().toLowerCase() : '';
  if (ROUTE_COLORS.includes(k)) return k;
  return OLD_ROUTE_COLORS[k] ?? ROUTE_COLOR;
}

/** The meta of the route being edited ({ name, color, savedId, savedSig, … }) with an old colour mapped to its new
 *  colour. Its "saved" signature (savedSig: JSON [state, name, colour, …]) gets the same colour, so a route that
 *  was saved stays "saved". Returns the same object when nothing changes. */
export function migrateRouteMeta(meta) {
  if (!meta || typeof meta.color !== 'string') return meta;
  const old = meta.color, color = routeColorOf(old);
  if (color === old) return meta;
  let savedSig = meta.savedSig;
  if (typeof savedSig === 'string') {
    try { const a = JSON.parse(savedSig); if (Array.isArray(a) && a[2] === old) { a[2] = color; savedSig = JSON.stringify(a); } } catch { /* keep */ }
  }
  return { ...meta, color, ...(savedSig !== undefined ? { savedSig } : {}) };
}

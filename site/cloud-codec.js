// A2 (D-089): how library records are stored in Firestore (firebase/firestore.rules). Pure functions, no Firebase:
// unit-tested in Node (tests/cloud-codec.test.mjs).
//   route  → header (the list data the rules check) + the whole record as gzip JSON in chunks of ≤ 700,000 bytes
//   folder → { name }          point → { name, icon, lon, lat, ele, source }
// Timestamps (createdAt / updatedAt) are added by the caller: the rules want the server's time.

export const CHUNK = 700_000;
export const MAX_CHUNKS = 12;
const STAT_KEYS = ['distance', 'ascent', 'descent', 'min', 'max'];

async function streamBytes(bytes, stream) {
  const out = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}
export const gzip = (bytes) => streamBytes(bytes, new CompressionStream('gzip'));
export const gunzip = (bytes) => streamBytes(bytes, new DecompressionStream('gzip'));

export async function sha256Hex(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class CloudCodecError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/** Fields of a local route record that are kept in the cloud (userId and sync data stay on the device). */
function routeBody(rec) {
  const { userId, ...rest } = rec;
  return rest;
}

/** Route record → { header (without timestamps and rev), chunks: Uint8Array[] }. */
export async function encodeRoute(rec) {
  const raw = new TextEncoder().encode(JSON.stringify(routeBody(rec)));
  const z = await gzip(raw);
  const chunks = [];
  for (let i = 0; i < z.length; i += CHUNK) chunks.push(z.subarray(i, i + CHUNK));
  if (!chunks.length) chunks.push(new Uint8Array(0));
  if (chunks.length > MAX_CHUNKS) throw new CloudCodecError('route-too-big');
  const stats = {};
  for (const k of STAT_KEYS) if (Number.isFinite(rec.stats?.[k])) stats[k] = rec.stats[k];
  const bbox = Array.isArray(rec.bbox) && rec.bbox.length === 4 && rec.bbox.every(Number.isFinite) ? rec.bbox : null;
  const thumb = typeof rec.thumb === 'string' && rec.thumb.length <= 300_000 ? rec.thumb : null;
  const header = {
    name: String(rec.name ?? '').slice(0, 80) || 'מסלול',
    description: '',
    folderId: rec.folderId ?? null,
    color: typeof rec.color === 'string' && rec.color.length <= 16 ? rec.color : '#128ABA',
    stats, bbox, thumb,
    days: Array.isArray(rec.daySplits?.lodgings) ? Math.min(366, rec.daySplits.lodgings.length + 1) : 0,
    schemaVersion: 1,
    deletedAt: null,
    chunks: chunks.length,
    bytes: z.length,
    sha256: await sha256Hex(z),
  };
  return { header, chunks };
}

/** Header + chunk bytes (in order) → the route record (without userId). Checks size and checksum. */
export async function decodeRoute(header, chunkBytes) {
  const total = chunkBytes.reduce((s, c) => s + c.length, 0);
  if (chunkBytes.length !== header.chunks || total !== header.bytes) throw new CloudCodecError('route-incomplete');
  const z = new Uint8Array(total);
  let o = 0;
  for (const c of chunkBytes) { z.set(c, o); o += c.length; }
  if ((await sha256Hex(z)) !== header.sha256) throw new CloudCodecError('route-checksum');
  return JSON.parse(new TextDecoder().decode(await gunzip(z)));
}

export const encodeFolder = (f) => ({ name: String(f.name ?? '').slice(0, 80) || 'תיקייה' });

export function encodePoint(p) {
  const src = p.source && typeof p.source.key === 'string' ? { key: p.source.key.slice(0, 200), name: p.source.name == null ? null : String(p.source.name).slice(0, 200) } : null;
  return { name: String(p.name ?? '').slice(0, 80) || 'נקודה', icon: String(p.icon ?? '').slice(0, 40), lon: p.lon, lat: p.lat,
    ele: Number.isFinite(p.ele) ? p.ele : null, source: src };
}

/** A cloud folder / point document → the local record fields (timestamps as ISO strings). */
export function decodeSimple(store, id, data, toIso) {
  const base = { schema: 1, id, createdAt: toIso(data.createdAt), updatedAt: toIso(data.updatedAt) };
  if (store === 'folders') return { ...base, name: data.name };
  const out = { ...base, name: data.name, icon: data.icon, lon: data.lon, lat: data.lat };
  if (data.ele != null) out.ele = data.ele;
  if (data.source) out.source = data.source;
  return out;
}

package io.github.eliagil321hikeops.topo3d;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * A3 (D-088): what is stored on the phone for offline use, in the app's private files (not the WebView's caches,
 * which Android may clear):
 *   files/packs/<id>/pack.json            the catalog entry of an installed pack (+ installed date)
 *   files/packs/<id>/<id>-base.pmtiles    base map (OpenMapTiles schema), served for OpenFreeMap tile URLs
 *   files/packs/<id>/<id>-dem.pmtiles     DEM (terrarium webp), served for Mapterhorn tile URLs
 *   files/netcache/<sha1>.bin + .json     single files kept for offline (style, sprites, glyphs, OSM extract cells,
 *                                         trail files, routing tiles …), each with the packs that asked for it
 * Map tiles inside a pack are always read from the pack (also online: faster, and works with a weak signal).
 * Kept single files are used only when the phone has no validated internet connection.
 */
final class OfflineStore {
    private static final String TAG = "Topo3dOffline";
    static final Pattern BASE_TILE = Pattern.compile("^https://tiles\\.openfreemap\\.org/planet/[^/]+/(\\d+)/(\\d+)/(\\d+)\\.pbf(?:\\?.*)?$");
    static final Pattern DEM_TILE = Pattern.compile("^https://tiles\\.mapterhorn\\.com/(\\d+)/(\\d+)/(\\d+)\\.webp(?:\\?.*)?$");

    final File packsDir, cacheDir;
    private final Context ctx;
    private volatile List<PMTiles> base = new ArrayList<>(), dem = new ArrayList<>();
    final Map<String, Integer> stats = new HashMap<>();

    OfflineStore(Context ctx) {
        this.ctx = ctx.getApplicationContext();
        packsDir = new File(ctx.getFilesDir(), "packs");
        cacheDir = new File(ctx.getFilesDir(), "netcache");
        packsDir.mkdirs(); cacheDir.mkdirs();
        reload();
    }

    synchronized void reload() {
        List<PMTiles> nb = new ArrayList<>(), nd = new ArrayList<>();
        File[] dirs = packsDir.listFiles();
        if (dirs != null) for (File d : dirs) {
            if (!new File(d, "pack.json").exists()) continue;      // incomplete download
            File[] fs = d.listFiles();
            if (fs == null) continue;
            for (File f : fs) {
                try {
                    if (f.getName().endsWith("-base.pmtiles")) nb.add(new PMTiles(f));
                    else if (f.getName().endsWith("-dem.pmtiles")) nd.add(new PMTiles(f));
                } catch (IOException e) { Log.w(TAG, "pack file unreadable: " + f, e); }
            }
        }
        List<PMTiles> ob = base, od = dem;
        base = nb; dem = nd;
        for (PMTiles p : ob) p.close();
        for (PMTiles p : od) p.close();
    }

    void count(String k) { synchronized (stats) { Integer v = stats.get(k); stats.put(k, v == null ? 1 : v + 1); } }

    /** A map tile from an installed pack: {bytes or empty, mime, HTTP status}; null when no pack covers it. */
    Object[] tile(String url) {
        Matcher m = BASE_TILE.matcher(url);
        boolean isBase = m.matches();
        if (!isBase) { m = DEM_TILE.matcher(url); if (!m.matches()) return null; }
        int z = Integer.parseInt(m.group(1));
        long x = Long.parseLong(m.group(2)), y = Long.parseLong(m.group(3));
        for (PMTiles p : isBase ? base : dem) {
            if (!p.covers(z, x, y)) continue;
            try {
                byte[] b = p.tile(z, x, y);
                if (b != null) { count(isBase ? "base" : "dem"); return new Object[]{b, isBase ? "application/x-protobuf" : "image/webp", 200}; }
            } catch (IOException e) { Log.w(TAG, "tile read failed " + url, e); }
        }
        // inside a pack but not stored = an empty vector tile (sea, nothing mapped)
        if (isBase) for (PMTiles p : base) if (p.covers(z, x, y)) { count("base-empty"); return new Object[]{new byte[0], "application/x-protobuf", 200}; }
        // DEM deeper than the pack (the elevation sampler asks z13 first): offline, "no tile at this zoom" (404), so
        // the sampler falls back to the pack's z12 instead of failing; online the network may have it
        if (!isBase && !online()) for (PMTiles p : dem) {
            if (z > p.maxZoom && p.covers(p.maxZoom, x >> (z - p.maxZoom), y >> (z - p.maxZoom))) { count("dem-deeper"); return new Object[]{new byte[0], "image/webp", 404}; }
        }
        return null;
    }

    boolean online() {
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            Network n = cm.getActiveNetwork();
            NetworkCapabilities c = n == null ? null : cm.getNetworkCapabilities(n);
            return c != null && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        } catch (Exception e) { return true; }
    }

    static String sha1(String s) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-1").digest(s.getBytes(StandardCharsets.UTF_8));
            StringBuilder b = new StringBuilder();
            for (byte x : d) b.append(String.format("%02x", x));
            return b.toString();
        } catch (Exception e) { throw new RuntimeException(e); }
    }

    /** Files are found by the decoded URL, so "Noto%20Sans" from the WebView and "Noto Sans" match. */
    static String key(String url) { return sha1(android.net.Uri.decode(url)); }
    File bodyOf(String url) { return new File(cacheDir, key(url) + ".bin"); }
    File metaOf(String url) { return new File(cacheDir, key(url) + ".json"); }

    /** A kept single file: {bytes, mime}; null when not kept. */
    Object[] cached(String url) {
        File b = bodyOf(url), m = metaOf(url);
        if (!b.exists() || !m.exists()) return null;
        try {
            JSONObject meta = new JSONObject(readText(m));
            count("file");
            return new Object[]{readBytes(b), meta.optString("type", "application/octet-stream")};
        } catch (Exception e) { return null; }
    }

    /** Keep `body` for `url`, owned by pack `owner` (several packs may own one file). */
    synchronized void keep(String url, byte[] body, String type, String owner) throws IOException {
        File m = metaOf(url);
        JSONObject meta;
        try { meta = m.exists() ? new JSONObject(readText(m)) : new JSONObject(); } catch (Exception e) { meta = new JSONObject(); }
        try {
            meta.put("url", url).put("type", type == null ? "application/octet-stream" : type).put("bytes", body.length);
            JSONArray owners = meta.optJSONArray("owners");
            if (owners == null) owners = new JSONArray();
            boolean has = false;
            for (int i = 0; i < owners.length(); i++) if (owner.equals(owners.optString(i))) has = true;
            if (!has) owners.put(owner);
            meta.put("owners", owners);
        } catch (Exception e) { throw new IOException(e); }
        File tmp = new File(cacheDir, key(url) + ".part");
        try (FileOutputStream o = new FileOutputStream(tmp)) { o.write(body); }
        if (!tmp.renameTo(bodyOf(url))) throw new IOException("rename failed");
        writeText(m, meta.toString());
    }

    /** Remove pack `id`: its folder, and every kept file no other pack still owns. Returns bytes freed. */
    synchronized long remove(String id) {
        long freed = 0;
        File d = new File(packsDir, id);
        File[] fs = d.listFiles();
        if (fs != null) for (File f : fs) { freed += f.length(); f.delete(); }
        d.delete();
        File[] metas = cacheDir.listFiles((dir, name) -> name.endsWith(".json"));
        if (metas != null) for (File m : metas) {
            try {
                JSONObject meta = new JSONObject(readText(m));
                JSONArray owners = meta.optJSONArray("owners"), keepO = new JSONArray();
                if (owners != null) for (int i = 0; i < owners.length(); i++) if (!id.equals(owners.optString(i))) keepO.put(owners.optString(i));
                if (keepO.length() == 0) {
                    File b = new File(cacheDir, m.getName().replace(".json", ".bin"));
                    freed += b.length() + m.length();
                    b.delete(); m.delete();
                } else if (owners != null && keepO.length() != owners.length()) {
                    meta.put("owners", keepO); writeText(m, meta.toString());
                }
            } catch (Exception e) { Log.w(TAG, "netcache meta " + m, e); }
        }
        reload();
        return freed;
    }

    static long sizeOf(File f) {
        if (f.isFile()) return f.length();
        long s = 0; File[] fs = f.listFiles();
        if (fs != null) for (File x : fs) s += sizeOf(x);
        return s;
    }

    static byte[] readBytes(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) { return readAll(in); }
    }
    static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        for (int n; (n = in.read(buf)) > 0; ) o.write(buf, 0, n);
        return o.toByteArray();
    }
    static String readText(File f) throws IOException { return new String(readBytes(f), StandardCharsets.UTF_8); }
    static void writeText(File f, String s) throws IOException {
        try (FileOutputStream o = new FileOutputStream(f)) { o.write(s.getBytes(StandardCharsets.UTF_8)); }
    }
}

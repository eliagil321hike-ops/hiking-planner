package io.github.eliagil321hikeops.topo3d;

import android.os.StatFs;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * A3 (D-088): offline region packs, called from site/offline.js as Capacitor.Plugins.OfflinePacks.
 *   list()                        installed packs, kept files, free space, online state, serve counters
 *   install({pack, urls})         download the pack's files (resumable, sha256 checked), then keep `urls`
 *                                 (single files: style, glyphs, OSM extract cells, routing tiles …); events "progress"
 *   cancel({id})                  stop a running install (the partial file stays for resuming)
 *   remove({id})                  delete a pack and the kept files only it needed
 */
@CapacitorPlugin(name = "OfflinePacks")
public class OfflinePacksPlugin extends Plugin {
    private static final String TAG = "Topo3dOffline";
    private OfflineStore store;
    private final ExecutorService jobs = Executors.newSingleThreadExecutor();
    private final Map<String, AtomicBoolean> cancels = new ConcurrentHashMap<>();

    @Override
    public void load() {
        store = new OfflineStore(getContext());
        bridge.setWebViewClient(new PackWebViewClient(bridge, store));
    }

    @PluginMethod
    public void list(PluginCall call) {
        JSObject r = new JSObject();
        JSArray packs = new JSArray();
        File[] dirs = store.packsDir.listFiles();
        if (dirs != null) for (File d : dirs) {
            File pj = new File(d, "pack.json");
            JSObject p = new JSObject();
            p.put("id", d.getName());
            p.put("bytes", OfflineStore.sizeOf(d));
            p.put("complete", pj.exists());
            p.put("running", cancels.containsKey(d.getName()));
            if (pj.exists()) try { p.put("pack", new JSObject(OfflineStore.readText(pj))); } catch (Exception ignored) {}
            packs.put(p);
        }
        r.put("packs", packs);
        r.put("keptBytes", OfflineStore.sizeOf(store.cacheDir));
        StatFs fs = new StatFs(getContext().getFilesDir().getPath());
        r.put("free", fs.getAvailableBytes());
        r.put("total", fs.getTotalBytes());
        r.put("online", store.online());
        JSObject s = new JSObject();
        synchronized (store.stats) { for (Map.Entry<String, Integer> e : store.stats.entrySet()) s.put(e.getKey(), e.getValue()); }
        r.put("served", s);
        call.resolve(r);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        AtomicBoolean c = cancels.get(call.getString("id", ""));
        if (c != null) c.set(true);
        call.resolve();
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String id = call.getString("id");
        if (id == null || !id.matches("[a-z0-9-]+")) { call.reject("bad id"); return; }
        AtomicBoolean c = cancels.get(id);
        if (c != null) c.set(true);
        jobs.execute(() -> {
            JSObject r = new JSObject();
            r.put("freed", store.remove(id));
            call.resolve(r);
        });
    }

    @PluginMethod
    public void install(PluginCall call) {
        JSObject pack = call.getObject("pack");
        JSONArray urls = call.getArray("urls");
        String id = pack == null ? null : pack.getString("id");
        if (id == null || !id.matches("[a-z0-9-]+")) { call.reject("bad pack"); return; }
        if (cancels.containsKey(id)) { call.reject("already running"); return; }
        AtomicBoolean cancel = new AtomicBoolean(false);
        cancels.put(id, cancel);
        call.setKeepAlive(true);
        jobs.execute(() -> {
            try {
                runInstall(id, pack, urls == null ? new JSONArray() : urls, cancel);
                JSObject r = new JSObject(); r.put("id", id);
                call.resolve(r);
            } catch (Exception e) {
                Log.w(TAG, "install " + id, e);
                call.reject(cancel.get() ? "cancelled" : String.valueOf(e.getMessage()));
            } finally {
                cancels.remove(id);
                bridge.releaseCall(call);
            }
        });
    }

    private void progress(String id, String phase, long done, long total) {
        JSObject e = new JSObject();
        e.put("id", id); e.put("phase", phase); e.put("done", done); e.put("total", total);
        notifyListeners("progress", e);
    }

    private void runInstall(String id, JSObject pack, JSONArray urls, AtomicBoolean cancel) throws Exception {
        File dir = new File(store.packsDir, id);
        dir.mkdirs();
        new File(dir, "pack.json").delete();           // incomplete until the end (an update re-installs)
        store.reload();
        JSONArray files = pack.getJSONArray("files");
        long total = 0;
        for (int i = 0; i < files.length(); i++) total += files.getJSONObject(i).getLong("bytes");
        AtomicLong done = new AtomicLong(0);
        for (int i = 0; i < files.length(); i++) {
            JSONObject f = files.getJSONObject(i);
            String name = f.getString("name");
            if (!name.matches("[a-z0-9-]+\\.pmtiles")) throw new IOException("bad file name " + name);
            File out = new File(dir, name);
            if (out.exists() && out.length() == f.getLong("bytes") && sha256(out).equals(f.getString("sha256"))) {
                done.addAndGet(out.length());
                progress(id, "map", done.get(), total);
                continue;
            }
            out.delete();
            File part = new File(dir, name + ".part");
            final long totalF = total;
            download(f.getString("url"), part, f.getLong("bytes"), cancel, (n) -> progress(id, "map", done.get() + n, totalF));
            if (!sha256(part).equals(f.getString("sha256"))) { part.delete(); throw new IOException("checksum mismatch " + name); }
            if (!part.renameTo(out)) throw new IOException("rename failed " + name);
            done.addAndGet(out.length());
        }
        // single files for offline use (owned by this pack); a failure of one file does not stop the pack
        int failed = 0;
        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            Future<?>[] fs = new Future<?>[urls.length()];
            AtomicLong n = new AtomicLong(0);
            int count = urls.length();
            for (int i = 0; i < count; i++) {
                String u = urls.getString(i);
                fs[i] = pool.submit(() -> {
                    if (cancel.get()) throw new IOException("cancelled");
                    fetchAndKeep(u, id);
                    progress(id, "data", n.incrementAndGet(), count);
                    return null;
                });
            }
            for (Future<?> f : fs) {
                try { f.get(); } catch (Exception e) { failed++; Log.w(TAG, "keep failed", e); }
            }
        } finally { pool.shutdownNow(); }
        if (cancel.get()) throw new IOException("cancelled");
        JSONObject meta = new JSONObject(pack.toString());
        meta.put("installed", System.currentTimeMillis());
        meta.put("keptFiles", urls.length() - failed);
        meta.put("keptFailed", failed);
        OfflineStore.writeText(new File(dir, "pack.json"), meta.toString());
        store.reload();
    }

    interface Progress { void at(long bytes); }

    private static HttpURLConnection open(String url, long from) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(20000);
        c.setReadTimeout(60000);
        c.setInstanceFollowRedirects(true);          // GitHub release assets redirect to their storage host
        c.setRequestProperty("User-Agent", "Topo3D-app (offline packs)");
        if (from > 0) c.setRequestProperty("Range", "bytes=" + from + "-");
        return c;
    }

    /** Download `url` to `part`, resuming a partial file; retries a broken connection a few times. */
    private void download(String url, File part, long expected, AtomicBoolean cancel, Progress p) throws IOException {
        IOException last = null;
        for (int attempt = 0; attempt < 6; attempt++) {
            if (cancel.get()) throw new IOException("cancelled");
            long have = part.exists() ? part.length() : 0;
            if (have == expected) return;
            if (have > expected) { part.delete(); have = 0; }
            HttpURLConnection c = null;
            try {
                c = open(url, have);
                int code = c.getResponseCode();
                if (code == 200 && have > 0) { have = 0; }           // server ignored the range: start over
                else if (code != 200 && code != 206) throw new IOException("HTTP " + code + " for " + url);
                try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(part, have > 0)) {
                    byte[] buf = new byte[65536];
                    long pos = have, lastReport = 0;
                    for (int n; (n = in.read(buf)) > 0; ) {
                        if (cancel.get()) throw new IOException("cancelled");
                        out.write(buf, 0, n);
                        pos += n;
                        if (pos - lastReport > 512 * 1024) { p.at(pos); lastReport = pos; }
                    }
                    p.at(pos);
                }
                if (part.length() == expected) return;
                last = new IOException("incomplete " + part.length() + "/" + expected);
            } catch (IOException e) {
                if (cancel.get()) throw e;
                last = e;
                try { Thread.sleep(2000L * (attempt + 1)); } catch (InterruptedException ie) { throw new IOException("interrupted"); }
            } finally { if (c != null) c.disconnect(); }
        }
        throw last != null ? last : new IOException("download failed");
    }

    private void fetchAndKeep(String url, String owner) throws IOException {
        if (!url.startsWith("https://")) throw new IOException("not https: " + url);
        IOException last = null;
        for (int attempt = 0; attempt < 3; attempt++) {
            HttpURLConnection c = null;
            try {
                c = open(url, 0);
                int code = c.getResponseCode();
                if (code == 404) throw new IOException("404 " + url);
                if (code != 200) throw new IOException("HTTP " + code + " " + url);
                byte[] body;
                try (InputStream in = c.getInputStream()) { body = OfflineStore.readAll(in); }
                store.keep(url, body, c.getContentType(), owner);
                return;
            } catch (IOException e) {
                last = e;
                if (e.getMessage() != null && e.getMessage().startsWith("404")) break;
            } finally { if (c != null) c.disconnect(); }
        }
        throw last;
    }

    static String sha256(File f) throws IOException {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            try (InputStream in = new FileInputStream(f)) {
                byte[] buf = new byte[1 << 16];
                for (int n; (n = in.read(buf)) > 0; ) md.update(buf, 0, n);
            }
            StringBuilder b = new StringBuilder();
            for (byte x : md.digest()) b.append(String.format("%02x", x));
            return b.toString();
        } catch (java.security.NoSuchAlgorithmException e) { throw new IOException(e); }
    }
}

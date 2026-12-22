"""D-078 (A1): open the APK on an Android emulator and check it from inside the WebView (CI, wip/a1 only).

Needs adb (the emulator runner) and websocket-client. The debug build allows WebView debugging, so the page is
reached over the DevTools protocol. A release build does not (then only the screenshot and logcat are kept).
Writes <out>/emulator.png, <out>/emulator-back.png and <out>/emulator.json.
Usage: python3 scripts/apk_smoke.py <apk> <out_dir>
"""
import glob
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

PKG = "io.github.eliagil321hikeops.topo3d"


def sh(*a, check=True, **kw):
    r = subprocess.run(list(a), capture_output=True, text=True, **kw)
    if check and r.returncode:
        raise RuntimeError(f"{a}: {r.stderr or r.stdout}")
    return r.stdout


def adb(*a, **kw):
    return sh("adb", *a, **kw)


def screenshot(path):
    with open(path, "wb") as f:
        f.write(subprocess.run(["adb", "exec-out", "screencap", "-p"], capture_output=True).stdout)


class Page:
    """Minimal DevTools client: Runtime.evaluate on the app's WebView."""

    def __init__(self):
        self.pids = []
        self.connect()
        self.n = 0

    def connect(self):
        import websocket
        pid = adb("shell", "pidof", PKG).strip()
        self.pids.append(pid)
        adb("forward", "tcp:9222", f"localabstract:webview_devtools_remote_{pid}")
        for _ in range(30):
            try:
                targets = json.load(urllib.request.urlopen("http://127.0.0.1:9222/json", timeout=5))
                page = next(t for t in targets if t.get("type") == "page")
                break
            except Exception:
                time.sleep(2)
        else:
            raise RuntimeError("no WebView page to debug")
        self.ws = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=60, suppress_origin=True)

    def js(self, expr):
        try:
            return self._js(expr)
        except Exception:   # the DevTools link to the emulator's WebView sometimes drops: reconnect once
            time.sleep(3)
            self.connect()
            return self._js(expr)

    def _js(self, expr):
        self.n += 1
        self.ws.send(json.dumps({"id": self.n, "method": "Runtime.evaluate",
                                 "params": {"expression": expr, "awaitPromise": True, "returnByValue": True}}))
        while True:
            m = json.loads(self.ws.recv())
            if m.get("id") == self.n:
                r = m.get("result", {})
                if "exceptionDetails" in r:
                    return {"error": r["exceptionDetails"].get("text")}
                return r.get("result", {}).get("value")

    def wait(self, expr, secs=120):
        end = time.time() + secs
        while time.time() < end:
            if self.js(expr):
                return True
            time.sleep(2)
        return False


def main(apk, out):
    out = Path(out); out.mkdir(parents=True, exist_ok=True)
    res = {"apk": Path(apk).name, "android": adb("shell", "getprop", "ro.build.version.release").strip()}
    pkg = adb("shell", "dumpsys", "package", "com.google.android.webview")
    res["webview"] = (re.search(r"versionName=(\S+)", pkg) or [None, None])[1]
    adb("install", "-r", apk)
    adb("logcat", "-c")
    adb("shell", "monkey", "-p", PKG, "-c", "android.intent.category.LAUNCHER", "1")
    time.sleep(25)
    res["running"] = bool(adb("shell", "pidof", PKG, check=False).strip())
    try:
        p = Page()
        res["mapLoaded"] = p.wait("!!window.__topo3d?.map?.loaded?.()", 150)
        time.sleep(10)
        res["inside"] = p.js("""(async () => {
            const r = window.__topo3d.results, m = window.__topo3d.map;
            localStorage.setItem('topo3d.apkcheck', 'ok');
            const idb = await new Promise((ok) => { const q = indexedDB.open('topo3d-apkcheck', 1); q.onsuccess = () => ok('ok'); q.onerror = () => ok('error'); });
            const live = await fetch('https://eliagil321hike-ops.github.io/hiking-planner/data/osm/index.json').then((x) => x.status).catch((e) => 'error ' + e.message);
            return { native: r.native, pwa: r.pwa, origin: location.origin, viewport: document.querySelector('meta[name=viewport]').content,
              terrain: !!m.getTerrain(), layers: m.getStyle().layers.length, background: r.background,
              localStorage: localStorage.getItem('topo3d.apkcheck'), indexedDB: idb, osmIndexFromLiveSite: live,
              osmIndexPath: window.__topo3d.ctx?.overlay?.osmExtract?.loader?.index ?? null,
              inner: [innerWidth, innerHeight], dpr: devicePixelRatio,
              fatal: document.getElementById('fatal')?.textContent ?? null };
          })()""")
        screenshot(out / "emulator.png")
        # Back button: open the map-style menu, press back → the menu closes (the site's own Escape)
        p.js("document.getElementById('btn-style').click()")
        time.sleep(1)
        opened = p.js("document.getElementById('btn-style').getAttribute('aria-expanded')")
        adb("shell", "input", "keyevent", "4")
        time.sleep(2)
        res["back"] = {"menuOpened": opened, "afterBack": p.js("document.getElementById('btn-style').getAttribute('aria-expanded')"),
                       "handled": p.js("window.__topo3d.results.native?.back ?? null"),
                       "stillRunning": bool(adb("shell", "pidof", PKG, check=False).strip())}
        screenshot(out / "emulator-back.png")
        # Location: nothing asked before the button; pressing "center on me" asks Android's permission once
        perms = lambda: adb("shell", "dumpsys", "package", PKG, check=False)
        granted = lambda: "ACCESS_FINE_LOCATION: granted=true" in perms() or "ACCESS_COARSE_LOCATION: granted=true" in perms()
        top = lambda: adb("shell", "dumpsys", "activity", "activities", check=False)
        res["location"] = {"askedBeforePress": "permissioncontroller" in top().split("mResumedActivity")[-1][:400].lower(), "grantedBefore": granted()}
        p.js("document.querySelector('.maplibregl-ctrl-geolocate').click()")
        time.sleep(4)
        resumed = [l for l in top().splitlines() if "mResumedActivity" in l or "topResumedActivity" in l]
        res["location"]["dialogAfterPress"] = any("permissioncontroller" in l.lower() for l in resumed)
        screenshot(out / "emulator-location.png")
        # answer the system dialog with "Don't allow" (a back press could reach the app and close it)
        adb("shell", "uiautomator", "dump", "/sdcard/ui.xml", check=False)
        ui = adb("shell", "cat", "/sdcard/ui.xml", check=False)
        m = re.search(r'resource-id="com\.android\.permissioncontroller:id/permission_deny_button"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', ui) \
            or re.search(r'text="Don.t allow"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', ui)
        if m:
            x1, y1, x2, y2 = map(int, m.groups())
            adb("shell", "input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))
        res["location"]["denied"] = bool(m)
        time.sleep(3)
        res["location"]["appStillRunning"] = bool(adb("shell", "pidof", PKG, check=False).strip())
        res["location"]["tapped"] = m.groups() if m else None
        res["location"]["activities"] = [l.strip()[:200] for l in top().splitlines() if "topo3d" in l][:8]
        res["location"]["am"] = [l[-250:] for l in adb("logcat", "-d", "-s", "ActivityManager:*", "ActivityTaskManager:*", check=False).splitlines()
                                 if "topo3d" in l and "Slow operation" not in l][-15:]
        screenshot(out / "emulator-after-deny.png")
        # GPX: the personal-points export goes to Android's share sheet
        # the share sheet stays open until someone closes it, so the call is not awaited
        p.js("void import('./gpx.js').then((m) => m.downloadText('<gpx/>', 'topo3d-check.gpx')); true")
        time.sleep(5)
        resumed = [l for l in top().splitlines() if "mResumedActivity" in l or "topResumedActivity" in l]
        res["gpxShare"] = {"chooserShown": any(("chooser" in l.lower() or "resolver" in l.lower()) for l in resumed),
                           "resumed": [l.strip()[:160] for l in resumed[:2]],
                           "fileInAppCache": "topo3d-check.gpx" in adb("shell", "run-as", PKG, "ls", "cache", check=False)}
        screenshot(out / "emulator-share.png")
        adb("shell", "input", "keyevent", "4")   # closes the share sheet
        time.sleep(2)
        res["gpxShare"]["appStillRunning"] = bool(adb("shell", "pidof", PKG, check=False).strip())
        # A2 (D-089): the native Google sign-in plugin is there and the account button shows (no Google account on the emulator)
        res["account"] = p.js("""({ plugin: !!Capacitor.Plugins.FirebaseAuthentication && Capacitor.isPluginAvailable('FirebaseAuthentication'),
            button: !document.getElementById('btn-account').hidden, configured: window.__topo3d.ctx.results.cloud.configured })""")
        res["offline"] = offline_check(p, out)
    except Exception as e:  # keep what we have
        res["error"] = str(e)
        screenshot(out / "emulator.png")
    crash = adb("logcat", "-d", "-b", "crash", check=False) + adb("logcat", "-d", "-s", "AndroidRuntime:E", "ActivityManager:I", check=False)
    res["crash"] = [l[-400:] for l in crash.splitlines() if re.search(r"FATAL|Exception|at |Caused by|Process .*topo3d.*(died|crash)|Force", l)][:60]
    try:
        res["appProcesses"] = p.pids   # more than one different pid = the app restarted during the check
    except NameError:
        pass
    log = adb("logcat", "-d", "-s", "Capacitor/Console:*", "chromium:*", "Capacitor:*", check=False)
    res["consoleErrors"] = [l[-300:] for l in log.splitlines() if re.search(r"\b(E|ERROR)\b|Uncaught|error", l)][:40]
    (out / "emulator.json").write_text(json.dumps(res, ensure_ascii=False, indent=2))
    print(json.dumps(res, ensure_ascii=False, indent=2))


# Offline check, per pack: map centre, two route points on forest or desert paths, a point for elevation and icons.
SPOTS = {
    "hogakusten": {"route": [[18.40, 63.10], [18.47, 63.12]], "ele": [18.40, 63.10], "icons": [18.45, 63.11]},   # Skuleskogen
    "israel": {"centre": [35.40, 32.96], "route": [[35.395, 32.955], [35.41, 32.975]], "ele": [35.411, 32.998], "icons": [35.40, 32.96]},   # Mount Meron
}


def offline_check(p, out):
    """A3 (D-088): download a pack (OFFLINE_PACK, else the smallest), turn on airplane mode, reopen the app over that area and check that
    the map, DEM and kept files are served from the phone. Writes <out>/emulator-offline*.png."""
    r = {}
    try:
        # an earlier step (location dialog, share sheet) can leave the app closed: start it again for this check
        if not adb("shell", "pidof", PKG, check=False).strip():
            r["restarted"] = True
            adb("shell", "monkey", "-p", PKG, "-c", "android.intent.category.LAUNCHER", "1")
            time.sleep(25)
            p.connect()
            p.wait("!!window.__topo3d?.map?.loaded?.()", 150)
            time.sleep(5)
        r["opened"] = p.js("window.__topo3d.ctx.offline?.open?.().then(() => window.__topo3d.results.offline.catalog)")
        p.js("document.getElementById('status').hidden = true")
        time.sleep(3)
        packs = p.js("window.__topo3d.ctx.offline ? [...document.querySelectorAll('#offline-panel [data-pack]')].map((e) => e.dataset.pack) : null")
        r["packsShown"] = packs
        screenshot(out / "emulator-offline-list.png")
        pick = p.js("""fetch('./offline/packs.json').then((x) => x.json()).then((c) => c.packs.find((x) => x.id === '%s') ?? c.packs.slice().sort((a, b) => a.bytes - b.bytes)[0])""" % os.environ.get("OFFLINE_PACK", ""))
        if not pick or not isinstance(pick, dict):
            r["error"] = "no catalog"; return r
        r["pack"] = {"id": pick["id"], "bytes": pick["bytes"], "bbox": pick["bbox"]}
        t0 = time.time()
        p.js(f"document.querySelector('#offline-panel [data-pack=\"{pick['id']}\"] [data-act=install]').click()")
        time.sleep(8)
        screenshot(out / "emulator-offline-progress.png")
        r["installed"] = p.wait(f"(window.__topo3d.results.offline.installs || []).some((i) => i.id === '{pick['id']}')", 900)
        r["install"] = p.js("window.__topo3d.results.offline.installs")
        r["installSeconds"] = round(time.time() - t0)
        r["listOnline"] = p.js("Capacitor.Plugins.OfflinePacks.list()")
        time.sleep(3)
        p.js("document.getElementById('status').hidden = true; document.querySelector(`#offline-panel [data-pack='%s']`)?.scrollIntoView()" % pick["id"])
        time.sleep(1)
        screenshot(out / "emulator-offline-saved.png")
        # airplane mode, then reopen the app over the pack (centre, zoom 12, tilted)
        adb("shell", "cmd", "connectivity", "airplane-mode", "enable", check=False)
        adb("shell", "svc", "wifi", "disable", check=False); adb("shell", "svc", "data", "disable", check=False)
        time.sleep(8)
        w, s_, e, n = pick["bbox"]
        spot = SPOTS.get(pick["id"], {})
        lon, lat = spot.get("centre", [(w + e) / 2, (s_ + n) / 2])
        route = spot.get("route", [[lon - 0.03, lat - 0.01], [lon + 0.03, lat + 0.01]])
        ele, icons = spot.get("ele", [lon, lat]), spot.get("icons", [lon, lat])
        p.js(f"localStorage.removeItem('topo3d.prefs'); location.replace(location.origin + '/#12/{lat:.4f}/{lon:.4f}/0/50'); location.reload(); true")
        time.sleep(15)
        p.connect()
        r["mapLoadedOffline"] = p.wait("!!window.__topo3d?.map?.loaded?.()", 120)
        p.wait("window.__topo3d.map.areTilesLoaded()", 60)
        time.sleep(8)
        r["afterOffline"] = p.js("""(async () => {
            const m = window.__topo3d.map, ctx = window.__topo3d.ctx;
            const l = await Capacitor.Plugins.OfflinePacks.list();
            const feats = m.queryRenderedFeatures().length;
            const srcs = {}; for (const f of m.queryRenderedFeatures()) srcs[f.source] = (srcs[f.source] || 0) + 1;
            let route = null;
            try {
              const g = await ctx.router.route(...__ROUTE__);
              const pts = Array.isArray(g) ? g : (g.coordinates ?? g.geometry?.coordinates ?? []);
              route = { engine: ctx.router.last, points: pts.length, first: pts[0] ?? null, last: pts[pts.length - 1] ?? null };
            } catch (e) { route = { error: String(e.message || e) }; }
            const ele = await Promise.resolve(ctx.sampler.elevationAt(__ELE__)).catch((e) => "error " + e.message);
            const kept = await Promise.all(['https://eliagil321hike-ops.github.io/hiking-planner/data/routing/index.json',
              'https://eliagil321hike-ops.github.io/hiking-planner/data/trails/index.json'].map((u) => fetch(u).then((x) => x.status).catch((e) => String(e.message))));
            const l2 = await Capacitor.Plugins.OfflinePacks.list();
            return { online: l.online, keptIndexes: kept, servedAfter: l2.served, served: l.served, renderedFeatures: feats, bySource: srcs, terrain: !!m.getTerrain(),
                     zoom: m.getZoom(), center: m.getCenter(), route, elevation: ele ?? null,
                     libs: [typeof maplibregl, typeof mlcontour], status: document.getElementById('status').textContent };
          })()""".replace("__ROUTE__", json.dumps(route)).replace("__ELE__", json.dumps(ele)))
        screenshot(out / "emulator-offline-map.png")
        # icons offline: zoom 15 near the spot (huts, shelters, parking, viewpoints); missing sprite images counted
        p.js("""(() => { const m = window.__topo3d.map; window.__missing = [];
            m.on('styleimagemissing', (e) => window.__missing.push(e.id));
            m.jumpTo({ center: __ICONS__, zoom: 13, pitch: 0, bearing: 0 }); return true; })()""".replace("__ICONS__", json.dumps(icons)))
        time.sleep(6)
        p.wait("window.__topo3d.map.areTilesLoaded()", 60)
        # go to a real place with icons: the first base-map POI (shelter, hut, parking, viewpoint…) or app POI in view
        r["iconTarget"] = p.js("""(() => {
            const m = window.__topo3d.map;
            const want = /shelter|hut|camp|parking|viewpoint|drinking|information|attraction/;
            const pts = m.queryRenderedFeatures().filter((f) => f.geometry.type === 'Point' && f.layer.type === 'symbol');
            const f = pts.find((x) => want.test(JSON.stringify(x.properties))) ?? pts[0];
            if (!f) return null;
            m.jumpTo({ center: f.geometry.coordinates, zoom: 15 });
            return { layer: f.layer.id, props: f.properties, at: f.geometry.coordinates, symbolsAtZ13: pts.length };
          })()""")
        time.sleep(6)
        p.wait("window.__topo3d.map.areTilesLoaded()", 60)
        time.sleep(6)
        r["icons"] = p.js("""(() => {
            const m = window.__topo3d.map, by = {};
            for (const f of m.queryRenderedFeatures()) {
              if (f.layer.type !== 'symbol') continue;
              const icon = f.layer.layout?.['icon-image'] != null;
              const k = f.layer.id + (icon ? ' (icon)' : ' (text)');
              by[k] = (by[k] || 0) + 1;
            }
            return { zoom: m.getZoom(), symbols: by, missingImages: [...new Set(window.__missing)].slice(0, 20),
                     osmPois: m.getSource('osm-pois') ? 'source present' : null };
          })()""")
        r["servedAtZ15"] = p.js("Capacitor.Plugins.OfflinePacks.list().then((l) => l.served)")
        screenshot(out / "emulator-offline-z15.png")
    except Exception as ex:
        r["error"] = str(ex)
    finally:
        adb("shell", "cmd", "connectivity", "airplane-mode", "disable", check=False)
        adb("shell", "svc", "wifi", "enable", check=False); adb("shell", "svc", "data", "enable", check=False)
    return r


if __name__ == "__main__":
    apks = glob.glob(sys.argv[1]) if "*" in sys.argv[1] else [sys.argv[1]]
    main(apks[0], sys.argv[2])

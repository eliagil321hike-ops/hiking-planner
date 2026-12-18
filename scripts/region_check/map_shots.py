"""Screenshots of the site at given views (D-085 check). Usage: map_shots.py <site_dir> <out_dir> <views.json>
views.json: [{"id": "...", "view": "zoom/lat/lon"}, …]. Also writes <out_dir>/shots.json with the trail kinds
rendered in each view (from the map's own features)."""
import functools, http.server, json, sys, threading
from playwright.sync_api import sync_playwright

SITE, OUT, VIEWS = sys.argv[1], sys.argv[2], json.load(open(sys.argv[3]))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=SITE))
threading.Thread(target=srv.serve_forever, daemon=True).start()
port = srv.server_address[1]
res = []
with sync_playwright() as pw:
    b = pw.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    ctx = b.new_context(viewport={"width": 1200, "height": 800}, service_workers="block")
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    for v in VIEWS:
        z, lat, lon = v["view"].split("/")
        page.goto(f"http://127.0.0.1:{port}/#{z}/{lat}/{lon}/0/0", wait_until="domcontentloaded", timeout=180_000)
        page.wait_for_function("() => window.__topo3d?.map?.loaded?.()", timeout=180_000)
        page.wait_for_timeout(6000)
        page.evaluate("() => new Promise((r) => { const m = window.__topo3d.map; if (m.loaded()) r(); else m.once('idle', r); setTimeout(r, 30000); })")
        page.wait_for_timeout(2000)
        if v.get("variant"):   # {"color": "#..", "width": 1.6}: Kungsleden drawn differently, for comparison only
            page.evaluate("""(o) => { const m = window.__topo3d.map;
              const widen = (e) => e.map((x, i) => (i > 3 && i % 2 === 0) ? ['case', ['==', ['get', 'kind'], 'kungsleden'], ['*', o.width, x], x] : x);
              for (const id of ['topo-hike-line', 'topo-hike-casing']) m.setPaintProperty(id, 'line-width', widen(m.getPaintProperty(id, 'line-width')));
              const c = m.getPaintProperty('topo-hike-line', 'line-color').slice(); c[c.indexOf('kungsleden') + 1] = o.color;
              m.setPaintProperty('topo-hike-line', 'line-color', c); }""", v["variant"])
            page.evaluate("() => new Promise((r) => { const m = window.__topo3d.map; m.once('idle', r); m.triggerRepaint(); setTimeout(r, 15000); })")
            page.wait_for_timeout(1500)
        kinds = page.evaluate("""() => { const m = window.__topo3d.map; const f = m.getLayer('topo-hike-line') ? m.queryRenderedFeatures({ layers: ['topo-hike-line'] }) : [];
          const c = {}; for (const x of f) c[x.properties.kind] = (c[x.properties.kind] || 0) + 1;
          const names = [...new Set(f.filter((x) => x.properties.kind === 'kungsleden').map((x) => x.properties.name))].slice(0, 6);
          return { counts: c, kungsleden_names: names }; }""")
        page.screenshot(path=f"{OUT}/{v['id']}.png", timeout=180_000)
        res.append({"id": v["id"], "view": v["view"], **kinds})
        print(res[-1], flush=True)
    res.append({"page_errors": errs})
    b.close()
srv.shutdown()
json.dump(res, open(f"{OUT}/shots.json", "w"), indent=1, ensure_ascii=False)

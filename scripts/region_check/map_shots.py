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
    base_style = json.load(open(f"{SITE}/styles/topo3d.json", encoding="utf-8"))

    def styled(variant):
        """The map style as shipped, with Kungsleden drawn in another colour / width (comparison only)."""
        st = json.loads(json.dumps(base_style))
        for l in st["layers"]:
            if l["id"] == "topo-hike-line" and variant.get("color"):
                c = l["paint"]["line-color"]; c[c.index("kungsleden") + 1] = variant["color"]
            if l["id"] in ("topo-hike-line", "topo-hike-casing") and variant.get("width"):
                e = l["paint"]["line-width"]
                for k in range(4, len(e), 2):   # each stop: ["match", kind, "regional", a, b] → add kungsleden
                    m = e[k]; e[k] = m[:4] + ["kungsleden", round(m[4] * variant["width"], 3)] + m[4:]
        return json.dumps(st)

    for v in VIEWS:
        page.unroute("**/styles/topo3d.json*")
        if v.get("variant"):
            body = styled(v["variant"])
            def serve(b):
                return lambda route: route.fulfill(status=200, content_type="application/json", body=b)
            page.route("**/styles/topo3d.json*", serve(body))
        z, lat, lon = v["view"].split("/")
        page.goto(f"http://127.0.0.1:{port}/?shot={v['id']}#{z}/{lat}/{lon}/0/0", wait_until="domcontentloaded", timeout=180_000)
        page.wait_for_function("() => window.__topo3d?.map?.loaded?.()", timeout=180_000)
        page.wait_for_timeout(6000)
        page.evaluate("() => new Promise((r) => { const m = window.__topo3d.map; if (m.loaded()) r(); else m.once('idle', r); setTimeout(r, 30000); })")
        page.wait_for_timeout(2000)
        if v.get("variant"):
            applied = page.evaluate("() => JSON.stringify(window.__topo3d.map.getPaintProperty('topo-hike-line', 'line-color'))")
            print("variant applied:", v["variant"].get("color", "teal") in applied, flush=True)
        if v.get("select"):   # D-087: search a trail by name and select it (as the search list does)
            page.evaluate("""async (q) => { const ts = window.__topo3d.ctx.trailSelect; const hit = (await ts.search(q))[0];
                if (hit) await ts.select(hit.id, { fit: true }); }""", v["select"])
            page.wait_for_timeout(2500)
            if v.get("zoom"):
                page.evaluate("(z) => window.__topo3d.map.jumpTo({ zoom: z })", v["zoom"])
            page.evaluate("() => new Promise((r) => { const m = window.__topo3d.map; m.once('idle', r); m.triggerRepaint(); setTimeout(r, 20000); })")
            page.wait_for_timeout(1500)
            print("selected:", page.evaluate("() => window.__topo3d.results.trailSelected"), flush=True)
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

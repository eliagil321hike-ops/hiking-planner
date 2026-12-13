"""D-083 check: the real site (site/ with the built data/routing) in headless Chromium, openrouteservice blocked.
Draws three sample routes with the mouse in snap mode, then goes offline and adds one more point near the first
route (its tiles are kept → it must still snap). Screenshots + results.json into <out_dir>.
Usage: python shots.py <site_dir> <out_dir>"""
import functools
import http.server
import json
import sys
import threading
import time

from playwright.sync_api import sync_playwright

SITE, OUT = sys.argv[1], sys.argv[2]
CASES = [
    {"id": "meron", "view": "13.6/32.997/35.4125", "pts": [[35.395, 33.004], [35.43, 32.99]]},
    {"id": "ein-gedi", "view": "14.5/31.465/35.384", "pts": [[35.3800, 31.4700], [35.3880, 31.4600]]},
    {"id": "carmel", "view": "13.4/32.68/34.9858", "pts": [[34.9665, 32.67], [35.005, 32.69]]},
]


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def main():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    port = srv.server_address[1]
    ors, routing_files, results = [], [], {"cases": []}
    with sync_playwright() as pw:
        b = pw.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        ctx = b.new_context(viewport={"width": 1200, "height": 800}, service_workers="block")
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        ctx.route("https://api.heigit.org/**", lambda r: (ors.append(r.request.url), r.abort()))
        page.on("request", lambda r: routing_files.append(r.url) if "/data/routing/" in r.url else None)

        def wait_routed(timeout=60):
            t0 = time.time()
            while time.time() - t0 < timeout:
                st = page.evaluate("() => window.__topo3d.editor.segments().map(s => s.status)")
                if st and all(s != "pending" for s in st):
                    return st, round(time.time() - t0, 2)
                page.wait_for_timeout(200)
            return page.evaluate("() => window.__topo3d.editor.segments().map(s => s.status)"), None

        def click_at(lonlat):
            n = page.evaluate("() => window.__topo3d.editor.state.vertices.length")
            xy = page.evaluate("(p) => { const q = window.__topo3d.map.project(p); return [q.x, q.y]; }", lonlat)
            box = page.locator("#map").bounding_box()
            page.mouse.click(box["x"] + xy[0], box["y"] + xy[1])
            page.wait_for_timeout(1200)          # apart from the next click (no double click)
            if page.evaluate("() => window.__topo3d.editor.state.vertices.length") == n:
                print(f"click at {lonlat} ({xy}) added no point", flush=True)

        for i, c in enumerate(CASES):
            z, lat, lon = c["view"].split("/")
            page.goto(f"http://127.0.0.1:{port}/#{z}/{lat}/{lon}/0/0", wait_until="domcontentloaded", timeout=180_000)
            page.wait_for_function("() => window.__topo3d?.map?.loaded?.()", timeout=180_000)
            page.evaluate("() => new Promise((r) => { const m = window.__topo3d.map; if (m.loaded()) r(); else m.once('idle', r); setTimeout(r, 20000); })")
            page.wait_for_timeout(1500)
            page.evaluate("() => window.__topo3d.editor.load({ vertices: [], waypoints: [] }, {})")   # no leftover draft
            if not page.evaluate("() => window.__topo3d.ctx.routeLib.isPlanning()"):
                page.evaluate("() => document.querySelector('#plan').click()")
            mode = page.evaluate("() => document.querySelector('#seg-mode').value")
            n0 = len(routing_files)
            o0 = len(ors)
            for p in c["pts"]:
                click_at(p)
            st, secs = wait_routed()
            geom = page.evaluate("() => window.__topo3d.editor.geometry().length")
            engine = page.evaluate("() => window.__topo3d.ctx.router.last")
            page.wait_for_timeout(3000)
            page.screenshot(path=f"{OUT}/{c['id']}.png", timeout=180_000)
            results["cases"].append({"id": c["id"], "mode": mode, "segments": st, "seconds": secs, "points": geom,
                                     "engine": engine, "tile_requests": len(routing_files) - n0,
                                     "ors_requests": len(ors) - o0})
            print(results["cases"][-1], flush=True)

        # offline: one more point a little further along the last route's area (tiles already kept)
        ctx.set_offline(True)
        last = CASES[-1]["pts"][-1]
        click_at([last[0] + 0.004, last[1] + 0.003])
        st, secs = wait_routed(30)
        results["offline"] = {"segments": st, "seconds": secs, "engine": page.evaluate("() => window.__topo3d.ctx.router.last")}
        print("offline", results["offline"], flush=True)
        page.wait_for_timeout(1500)
        page.screenshot(path=f"{OUT}/offline.png", timeout=180_000)
        ctx.set_offline(False)
        results["ors_requests"] = len(ors)
        results["page_errors"] = errors
        b.close()
    srv.shutdown()
    json.dump(results, open(f"{OUT}/results.json", "w"), indent=1)


if __name__ == "__main__":
    main()

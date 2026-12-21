"""A2 (D-089): accounts end to end in a real browser against the Firebase Auth + Firestore emulators.

Two browser contexts = two devices of one Google account (the Auth emulator's sign-in window stands in for Google's):
  device A: signs in (a route saved before signing in moves into the account), saves a route, a folder and a point
  device B: signs in with the same account and gets all of it; renames the route → A gets the new name
  a third account (another person) sees none of it.
Run inside the emulators (.github/workflows/rules.yml):
  cd firebase && npx firebase emulators:exec --only auth,firestore --project demo-topo3d "python3 ../scripts/cloud_e2e.py OUT_DIR"
Writes OUT_DIR/cloud-e2e.json and screenshots.
"""
import functools
import http.server
import json
import re
import shutil
import socketserver
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "docs/a2"); OUT.mkdir(parents=True, exist_ok=True)
PROJECT = "demo-topo3d"
RES = {"checks": {}}


def check(name, ok, detail=None):
    RES["checks"][name] = {"ok": bool(ok), **({"detail": detail} if detail is not None else {})}
    print(("PASS " if ok else "FAIL ") + name, detail if detail is not None else "", flush=True)


def seed_counter():
    # emulator admin access ("Bearer owner") bypasses the rules: the counter the owner creates in the console
    body = json.dumps({"fields": {"count": {"integerValue": "0"}}}).encode()
    req = urllib.request.Request(f"http://127.0.0.1:8080/v1/projects/{PROJECT}/databases/(default)/documents/meta?documentId=userCount",
                                 data=body, method="POST", headers={"Authorization": "Bearer owner", "Content-Type": "application/json"})
    urllib.request.urlopen(req).read()


def serve_site():
    tmp = Path(tempfile.mkdtemp()) / "site"
    shutil.copytree(ROOT / "site", tmp)
    cfg, n = re.subn(r"^  firebase: .*,$", f"  firebase: {{ apiKey: 'demo-key', authDomain: '{PROJECT}.firebaseapp.com', projectId: '{PROJECT}', appId: 'demo-app' }},",
                     (ROOT / "site/cloud-config.js").read_text(), flags=re.M)
    assert n == 1, "site/cloud-config.js: expected one `firebase:` line"
    (tmp / "cloud-config.js").write_text(cfg)
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(tmp))
    handler.log_message = lambda *a: None
    srv = socketserver.ThreadingTCPServer(("127.0.0.1", 8765), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return "http://127.0.0.1:8765/?emu=127.0.0.1"


ROUTE_JS = """(name) => window.__topo3d.ctx.library.lib().createRoute({ name, folderId: null, color: '#128ABA',
  editor: { state: { vertices: [{ lon: 18.8, lat: 68.35 }, { lon: 18.6, lat: 68.29 }] } },
  geometry: [[18.8, 68.35], [18.7, 68.32], [18.6, 68.29]], stats: { distance: 7000, ascent: 120, descent: 80, min: 380, max: 520 },
  bbox: [18.6, 68.29, 18.8, 68.35], thumb: null }).then((r) => r.id)"""


def open_app(ctx, url):
    page = ctx.new_page()
    page.on("pageerror", lambda e: RES.setdefault("pageErrors", []).append(str(e)[:300]))
    page.goto(url)
    page.wait_for_function("window.__topo3d?.ctx?.cloud", timeout=90_000)
    return page


def sign_in(page, email, name, existing=False):
    if not page.is_visible("#btn-account"):
        print("account button:", page.evaluate("""(() => { const e = document.getElementById('btn-account'), r = e.getBoundingClientRect(), cs = getComputedStyle(e);
          return { hidden: e.hidden, box: [r.x, r.y, r.width, r.height], display: cs.display, html: e.innerHTML.length,
                   parent: getComputedStyle(e.parentElement).display, cols: getComputedStyle(e.parentElement).gridTemplateAreas }; })()"""), flush=True)
        page.screenshot(path=str(OUT / f"no-account-button-{name}.png"))
    page.click("#btn-account")
    with page.expect_popup() as pop:
        page.click("#menu-account [data-act=signin]")
    p = pop.value
    p.on("requestfailed", lambda r: print("sign-in window request failed:", r.url[:200], r.failure, flush=True))
    p.wait_for_load_state()
    try:
        if existing:
            p.get_by_text(email).first.click()
        else:
            p.click("#add-account-button")
            p.fill("#email-input", email)
            p.fill("#display-name-input", name)
            p.click("#sign-in")
    except Exception:
        print("sign-in window:", p.url, p.title(), p.inner_text("body")[:600], flush=True)
        p.screenshot(path=str(OUT / f"signin-window-{name}.png"))
        raise
    page.wait_for_function("window.__topo3d.ctx.results.cloud.signedIn", timeout=30_000)


def synced(page, timeout=40):
    page.evaluate("window.__topo3d.ctx.cloud.syncNow()")   # don't rely on the change timer
    time.sleep(1)
    end = time.time() + timeout
    while time.time() < end:
        s = page.evaluate("window.__topo3d.ctx.results.cloud.sync")
        if s and s.get("pending") == 0 and not s.get("error") and not page.evaluate("window.__topo3d.ctx.cloud.engine()?.isRunning()"):
            return s
        time.sleep(1)
    return page.evaluate("window.__topo3d.ctx.results.cloud.sync")


def main():
    seed_counter()
    url = serve_site()
    with sync_playwright() as pw:
        b = pw.chromium.launch(args=["--use-gl=swiftshader", "--enable-unsafe-swiftshader"])
        A = open_app(b.new_context(viewport={"width": 1280, "height": 860}), url)
        check("account button shown", A.is_visible("#btn-account"))
        before = A.evaluate(ROUTE_JS, "נשמר לפני ההתחברות")
        sign_in(A, "hiker@example.com", "Hiker")
        s = synced(A)
        check("route saved before sign-in moved into the account and up", s and s.get("pushed", 0) >= 1, s)
        rid = A.evaluate(ROUTE_JS, "אביסקו")
        A.evaluate("window.__topo3d.ctx.library.lib().createFolder('שוודיה')")
        A.evaluate("window.__topo3d.ctx.library.lib().createPoint({ name: 'בקתה', icon: 'hut', lon: 18.7, lat: 68.3, ele: 450, source: null })")
        s = synced(A)
        check("device A synced", s and s.get("pending") == 0 and not s.get("errors"), s)
        A.click("#btn-account"); A.click("#btn-account")
        A.screenshot(path=str(OUT / "cloud-account-menu.png"))

        B = open_app(b.new_context(viewport={"width": 420, "height": 860}), url)
        sign_in(B, "hiker@example.com", "Hiker", existing=True)
        synced(B)
        names = B.evaluate("window.__topo3d.ctx.library.lib().listRoutes().then((r) => r.map((x) => x.name).sort())")
        check("device B got both routes", names == sorted(["אביסקו", "נשמר לפני ההתחברות"]), names)
        check("device B got the folder", B.evaluate("window.__topo3d.ctx.library.lib().listFolders().then((f) => f.map((x) => x.name))") == ["שוודיה"])
        check("device B got the point", B.evaluate("window.__topo3d.ctx.library.lib().listPoints().then((p) => p.map((x) => x.name))") == ["בקתה"])
        B.evaluate(f"window.__topo3d.ctx.library.lib().renameRoute('{rid}', 'אביסקו–קבנקייסה')")
        synced(B)
        A.evaluate("window.__topo3d.ctx.cloud.syncNow()")
        synced(A)
        check("rename on B reached A", A.evaluate(f"window.__topo3d.ctx.library.lib().getRoute('{rid}').then((r) => r?.name)") == "אביסקו–קבנקייסה")
        B.click("#btn-account")
        B.screenshot(path=str(OUT / "cloud-phone-size-menu.png"))

        C = open_app(b.new_context(), url)
        sign_in(C, "friend@example.com", "Friend")
        synced(C)
        check("another person sees nothing of it", C.evaluate("window.__topo3d.ctx.library.lib().listRoutes().then((r) => r.length)") == 0)
        C.evaluate("window.__topo3d.ctx.cloud.signOut()")
        check("sign-out returns to the device's own library", C.evaluate("window.__topo3d.ctx.results.cloud.signedIn") is None)
        RES["events"] = {"A": A.evaluate("window.__topo3d.ctx.results.cloud.events"), "B": B.evaluate("window.__topo3d.ctx.results.cloud.events")}
        b.close()
    RES["ok"] = all(c["ok"] for c in RES["checks"].values())
    (OUT / "cloud-e2e.json").write_text(json.dumps(RES, ensure_ascii=False, indent=2))
    print(json.dumps(RES, ensure_ascii=False, indent=2))
    sys.exit(0 if RES["ok"] else 1)


if __name__ == "__main__":
    main()

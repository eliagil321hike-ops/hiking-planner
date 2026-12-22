# PROGRESS

## Offline map of Israel (D-095, 2026-12-22, branch claude/project-thread-2p5fs8 – not on main until the owner merges the PR)
- Pack "israel" built by offline-packs.yml (run 51028005221) into release offline-israel-1: base 126 MB + DEM 108 MB.
  Files checked against the catalog's sha256; tiles sampled at 12 places (Hermon, Meron, Jerusalem, Dead Sea, Mitzpe
  Ramon, Eilat, Petra, Irbid, Taba and others): names, roads and heights as expected, also across the borders.
- Emulator (Android 14, release APK, run 51030690070): installed in 32 s (422 kept files, none failed), then airplane mode over
  Mount Meron: map, 3D, contours, trails and icons drawn, local routing answered (145 points), elevation 1182 m.
- Unit tests 120/120.
- Next: owner merges; the APK built from main has the Israel heading.

## A2 accounts and sync between devices (D-089, 2026-12-21, branch a1-app – not on main until the owner approves a PR)
- Owner set up the Firebase project topo3d-hiking (Spark): Google sign-in, consent screen in production with the
  site's domain and privacy page, Firestore me-west1 with the rules and meta/userCount. Web app registered; config in
  site/cloud-config.js. Android sign-in waits for google-services.json.
- Checked (CI "Firestore rules tests", run 50831064522): rules + emulator sync 25/25; browser e2e 9/9 (route saved
  before sign-in moves into the account; device B gets routes, folder and point; rename on B reaches A; a second
  account sees nothing; sign-out returns to the device library). Unit tests 112/112.
- Fixed on the way: a refused first write was taken for a conflict and duplicated the route; the signed-in account
  button had zero width (its initial was hidden as a toolbar label); account button placed in the phone layout.

## A3 offline region packs for Sweden in the Android app (D-088, 2026-12-21, branch a1-app – not on main until the owner approves a PR)
- Owner chose: region packs, DEM as today (z12), files in GitHub Releases. Packs built by offline-packs.yml (run
  50805425038) into release offline-sweden-1: Kungsleden+Sarek 544 MB, Jämtland 115 MB, Härjedalen 95 MB, High Coast
  25 MB. Java PMTiles reader checked against the python reader on the High Coast files (61 base + 53 DEM tiles equal).
- Unit tests 107/107 (3 new: kept-file list). Emulator (Android 14, release APK, runs 50809087605 + 50810842489): High Coast pack
  installed in 8 s (150 kept files), then airplane mode + reload over the pack: map 10 base / 42 DEM tiles and 21
  kept files served from the phone, 3D terrain on, contours and OSM trails drawn, local routing answered (Skuleskogen, 200 points), elevation 192 m from the pack (the sampler
  falls back to z12). Signed APK: Android run 50810842489. Screenshots docs/a1/emulator-offline-*.png.
- Next: owner's phone test (download Jämtland or Kungsleden on Wi-Fi, airplane mode, open the area), then a PR.

## A3 spike – offline packs for Sweden (2026-12-21, branch a1-app, nothing on the site)
- Owner chose option A (offline Sweden: region packs with map, DEM, trails, routing). Spike only: sizes, no app code.
- Workflow offline-check.yml (run 50800329689), results docs/offline/: base map = planetiler 0.11.2 OpenMapTiles schema
  (same schema as OpenFreeMap, so the style keeps working), Sweden z0–14 1.76 GB, 937,815 tiles, built in 10 min from
  the OSM France mirror (Geofabrik refused the runner). DEM = Mapterhorn planet.pmtiles (terrarium webp, ends at z12;
  Sweden's source Lantmäteriet Markhöjdmodell CC0). Sweden DEM z10 274 MB, z11 799 MB, z12 3.3 GB.
- Packs (base z14 + DEM z12): Kungsleden+Sarek 121+449 MB, Abisko–Kebnekaise 10+53, Sarek 18+81, Jämtland 48+74,
  Härjedalen 38+61, High Coast 10+16. Real DEM extract Kebnekaise 51 MB in 7 s.
- Found: planetiler's default languages have no name:he (Sweden unaffected: names fall back to name).
- Sketch of the Maps screen: docs/offline/maps-screen-sketch.png. Next: owner chooses DEM quality and hosting.

## Whole trails: search by name, click to select (D-087, 2026-12-20, branch a1-app – not on the site yet)
- Owner chose: all long trails, the whole trail is selected, no card. Search lists trails first; click selects;
  shown at every zoom until a click elsewhere. Unit tests 101/101; browser tests 3 of 3 green (run 50671643767)
  after moving the test's click-elsewhere point off a panel. Sweden check: 363 long trails, index 3.9 MB;
  screenshots docs/sweden/select-kungsleden-*.png. PR #6 merged; LIVE 2026-12-21 (deploy 50770831685: trail index
  2,338 long trails, 7.6 MB; routing 4 of 4). Signed APK: Android run 50782738621.

## Sweden region + Kungsleden in teal (D-085, 2026-12-19, branch a1-app – not on the site until the owner approves a PR)
- Owner chose: all of Sweden as a region; Kungsleden dark red #8b1e2b, 1.6× the Israel Trail width (after teal
  screenshots blended with rivers).
- Unit tests 98/98. Sweden check (CI): 31 Kungsleden stages found; Sweden map data ~16 MB, routing ~83 MB; Kungsleden
  routes Abisko–Abiskojaure 13.7 km, Kebnekaise–Singi 25.7 km. Final screenshots docs/sweden/final-*.png.
- 2026-12-19: the site's browser tests now fail 1–3 different tests per run (elevation graph after resize, cancelling
  a personal point, search box) – also on main's unchanged code (tmp/main-tests run 50473626806), so the test
  environment changed (Playwright/Chromium are not pinned). Deploys need green tests → fix before the Sweden PR.
- D-086 (owner: "fix"): same version passed on other runs → timing; three checks now wait for the state; deploy test
  job limited to 150 min. Fixed 6 checks in all (4 fixed pauses → waits, route-save race, width lookup by kind).
  Final: 4 of 4 full browser-test runs green on a1-app (run 50540789757). Temporary branches tmp/a1-tests, tmp/main-tests could not be deleted from here (like tmp/ors-check).
  PR #5 merged by the owner; LIVE 2026-12-20: deploy 50548341867 (2nd attempt; 1st failed on GitHub artifact
  metadata) – 4 of 4 routing regions, 15,483 tiles, 177.5 MB; Sweden 2,785 trails; Kungsleden 31 stages. Signed APK:
  Android run 50619257169.

## Local routing in the site (D-083, A6 stage 1, 2026-12-13 – LIVE 2026-12-13: PR #3 merged by the owner, main 9020d1d, Pages CI 49144141702 test + deploy success; routing tiles built fresh for 3 of 3 regions, 7,835 tiles, 94.7 MB)
- Owner chose "both": own router in the site now, BRouter on the phone later if needed.
- Walking-network tiles for Israel, Georgia, Norway (95 MB, built in the deploy); router in the browser with tile cache;
  openrouteservice only outside the tiles or when no local path. Unit tests 70/70; site browser tests pass with it
  (CI run 49119953405); results docs/a6/stage1/.
- Touched existing files (reason): `site/app.js` (use the hybrid router), `scripts/osm_source_geofabrik.sh` (also
  export the walking network from the same download), `.github/workflows/pages.yml` (build or copy the tiles).
- Site check (CI, openrouteservice blocked; docs/a6/stage1/results.json + PNGs): Meron, Ein Gedi, Carmel snapped by the
  local router (0 requests to openrouteservice, 3–5 tiles each); offline, a new point near Carmel snapped from the kept
  tiles. No page errors.
- Owner approved the screenshots (2026-12-13); PR #3 merged by the owner. Next: owner's check on the site and the phone.
- 2026-12-13 owner's phone test offline: a long new segment failed → fix on a1-app (fe3b46e; check run 49165463547 ok).
- 2026-12-14 weekly deploy published without routing tiles (Geofabrik down + copy of live tiles refused) → since then
  the site uses openrouteservice. Fix on a1-app (patient Geofabrik, slow copy with waits, Actions cache). Waiting for
  the owner's merge of PR #4 (opened 2026-12-15).
- 2026-12-15 PR #4 merged; deploy 49526135709 live on the 3rd attempt (1st: Geofabrik refused + GitHub artifact error;
  2nd: built 3/3 but duplicate github-pages artifacts; old artifacts deleted, 3rd: built 3/3, 7,835 tiles, deployed).
  Tiles kept in the Actions cache. Signed APK: Android run 49593474507. Owner's airplane-mode retest on the phone 2026-12-15: works (A6 stage 1 done).

## A6 feasibility spike – routing on the device (D-082, 2026-12-13, branch a1-app, no site change)
- Walking network for Israel 12.3 MB gzip in 342 tiles; JS router 1–37 ms per route; 11 routes compared with ORS (docs/a6).
- Next: owner decides whether to build it (design to be shown first).

## W12 groundwork in A1 (D-084, numbered D-081 on the branch, 2026-12-13, branch a1-app – not on the site until the owner approves a PR)
- Touched: `site/i18n.js` (new `en` dictionary with A1's two strings; UI language unchanged), `site/manifest.webmanifest`
  (lang en, dir ltr, English description), `scripts/pwa_test.py` (expects en/ltr). Desktop-app test: all passed.

## Design update: items 4, 17, 18 + new route/day colours (D-081, 2026-12-13, branch design-4-17-18 – NOT merged, waits for the owner's test)
Brief approved by the owner 2026-12-13. Branch from main 41398fc. Merge only after the owner approves; then a pull request.

Touched existing files (each with the reason):
- `site/index.html`: item 4, the `#btn-style` icon path (layers). Item 17, the `#seg-toggle` icon (arrow), its
  i18n keys and default `aria-pressed="false"`.
- `site/style.css`: item 17, the dashed-icon rule removed. Pressed `#seg-toggle` (= straight line on) filled `--c-turq` with a white icon.
- `site/route.js`: item 17, `syncSegToggle` (`aria-pressed` = straight line on, label "קו ישר", tooltip with state).
  Item 18, route line / casing widths, one `ctx.routeTrail.setRoute(segs)` call in `render`. D: palette moved to
  route-colors.js (re-exported), colour read through `routeColorOf`, the draft meta migrated once at start.
- `site/days.js`: item 18, `DAY_W` / `CASE_W` = the route widths and edge. The 3D edge keeps D-074's rule (day × 0.5 +
  the 2D rim). One `setDays` call in `drawDays`, `setDays(null)` in `clearAmbient` and `close`.
- `site/days-core.js`: D, `DAY_COLORS`.
- `site/styles/topo3d.json`: item 18, `topo-hike-line` / `topo-hike-casing` widths × 0.82 (+ comments).
- `site/library-store.js`: D, `listRoutes` / `getRoute` return the mapped colour.
- `site/library.js`: thumbnails hide the two new layers (as they hide the handles), so saved previews look as before.
- `site/topo3d.js`: one line, the OSM trail features kept on the report (not enumerable) for matching.
- `site/app.js`: import + `initRouteTrail(ctx)` + `ctx.routeTrail.addLayers()` after the day layers.
- `site/i18n.js`: 3 Hebrew keys (`route.straight*`) and an `en` dictionary with the new/changed texts (W12).
- `scripts/e2e_test.py`: the D-043 check compared the route at z16 with the literal 15 (the old national width). It now
  reads the national width from the map. The check itself is unchanged.
- `DECISIONS.md` (D-081), `PROGRESS.md`.
New: `site/route-colors.js`, `site/trail-match.js`, `site/route-trail.js`, `tests/route-colors.test.mjs`,
`tests/trail-match.test.mjs`, `docs/d18/*` (screenshots + measured values).

Screenshots (`docs/d18/`, fixtures: no real tiles here; base-map paths/tracks/footways served as real vector tiles,
OSM marked trails and the Israel Trail from a fixture extract, the router returns lines along the trails):
overview-z15 · trail-red / trail-blue / trail-green / trail-black (marked) · trail-path (unmarked) · trail-track ·
trail-int (Israel Trail) · footway · straight-line (dashed free segment, no inner line) · days-two-one-dimmed and
days-closeup-z16 (two days, day 2 dimmed with its inner line) · satellite · tilted-3d · closeup-z16, closeup-z18-diag,
closeup-z16-arc, closeup-z18-arc (curved trail) · topbar (layers icon) · button-straight-off / -on.
Measured (harness-result.json / harness-extra.json): see the criteria table.

| Criterion | Status | Evidence |
| --- | --- | --- |
| 4: layers icon on the map-style button; nothing else in the top bar changed | **PASS (automated)** | index.html: only the icon path of `#btn-style` changed (diff); label/title "סגנון מפה" unchanged (harness-extra.json `styleBtn`); e2e menu checks pass; docs/d18/topbar.png |
| 17: arrow icon; turquoise + white while straight-line mode is on, normal when off; modes as before; aria-pressed and tooltips in he + en | **PASS (automated)** | harness-extra.json: off → pressed false, transparent, `#203449` icon, mode snap; on → pressed true, rgb(37,143,145) + white, mode free, also on hover; off again → as before. Label "קו ישר", tooltip "קו ישר: פועל" / "קו ישר: כבוי (צמוד לשבילים)"; English in i18n `en` (the site shows Hebrew only, so English was not displayed); e2e snap default + straight-line fallback pass; button-straight-off/-on.png |
| 18: measured widths at z12/14/16 (route, day lines, trail kinds) | **PASS (automated)** | read from the live map (harness-result.json): route 5.8/8.5/13.3, edge 8.3/11.1/15.8; day lines and day edge identical; Israel Trail + national 4.92/7.38/12.3 (casing 6.97/9.43/14.35), regional 3.28/4.92/7.38 (casing 5.33/6.97/9.43); marked, paths, tracks unchanged. 3D: all × 0.5, day edge = day × 0.5 + 2D rim |
| 18: inner line follows the right trail with its colour/dashes; screenshots | **PASS (automated, fixtures)** / owner check on the real map pending | matched runs: red, blue, green, black marked, footways, path, track, Israel Trail in that order, 3 ms (harness-result.json). Screenshots in docs/d18 (list above). Unit tests 12/12 (distance ≤ 10 m, crossings ignored, priority, free segments, day cuts, halo rule) |
| 18: no jagged or pixelated edges in the close-up; dragging stays smooth | **PASS (fixtures)** / owner's look pending | closeup-z16*.png, closeup-z18-*.png (2× pixels, straight and curved): smooth edges, round joins. Drag: 0 redraws of the route or inner line while the mouse moves, 3 after release (harness-extra.json). No FPS number: this machine renders WebGL in software |
| D: all route and day colours ≥ 0.42 luminance, 100 % saturation; old saved colours open mapped | **PASS (automated)** | tests/route-colors.test.mjs 13/13: luminance and saturation computed for all 10 colours (values in D-081); library records (getRoute, listRoutes, rewritten on rename) and the current draft (meta + "saved" signature) |
| All existing unit and e2e tests pass; manual check of route building, days, library, GPX | **PASS (automated)**, see note | unit: geo 31/31, editor 18/18, tests 89/89 (64 existing + 25 new); smoke 17/17; desktop-app test 11/11; e2e 156/156 incl. route building, save/load, library, GPX, day split, view mode, layers/3D. Two expected values updated because of the brief (D-043 z16 literal 15 → the drawn national width; third palette dot #00e5ff → #ffe500). Manual check = the harness runs above + these e2e sections; the owner's own check on the live map is still needed |
| DECISIONS.md | **DONE** | D-081 |

**Note on the e2e here.** In this container the unmodified e2e fails on main and on this branch alike at the same step
("My Routes": three clicks in 3D add only one or two route points). Cause measured: with terrain on, SwiftShader's
handle hit-test reports a hit, so the click is not added. Code I didn't touch, and CI passes it. The numbers above come
from a local-only copy (not committed) that waits 1.5 s between those clicks and turns 3D off just before that step,
the same on both: main 156/156, branch 156/156. CI runs the real script on the merge.

**Follow-up (owner, 2026-12-13):** day-badge numbers dark #0a1f0a (were white, 1.28–2.21:1 on the new colours; now
7.8–13.6:1), `site/days.js` one paint line + a unit test (unit 90/90); docs/d18/days-*.png refreshed.
APK of this branch for the owner's phone test: Android run 49135521979 (manual, branch design-4-17-18), **release**
`topo3d-release-be02946-v27.apk`, signed CN=Topo3D SHA-256 bac83ee4…8350aaa5 (the owner's key, updates the installed
app); emulator check pass (Android 14: app runs, map + 3D loaded, back button, location, GPX share sheet, no console
errors; docs/a1/emulator.json committed by the run, 69171f6). Download kept until 2027-01-12.

**Found, not changed** (outside the brief, owner to decide, details in D-081): the lodging label never used a day colour; marked-yellow #c4a447 has luminance 0.387 (> 0.35);
SPEC-WEB.md has no W10–W13; tilted 3D screenshots at 60° are blank in this container's software WebGL (45° shown).

## Branch a1-app (D-080, 2026-12-13)
- Created from main 9cb3ad7. `.github/workflows/android.yml`: push trigger also on `a1-app` (manual run already
  allowed on any branch). Work for after the owner's phone test goes here; merge to main only via an approved PR.
- Release key in GitHub Secrets (owner, 2026-12-13); first signed release APK: run 49109411249 (v22), certificate = the owner's key. Session copies of the key deleted.
- Owner's phone (2026-12-13): **Samsung Galaxy A37, One UI 9.0, Android 17**. Release APK installed on the phone and as the desktop app on the computer (owner, 2026-12-13).
  Phone check (owner): safe area correct on Android 17 (toolbar below the status bar, panel above the gesture bar; screenshot), map + 3D load, Hebrew labels, looks like the site; rotate/tilt **smooth once loaded** (owner's judgement – no FPS number measured yet).
  Also on the phone (owner, 2026-12-13): routing snaps to trails (no red segments); GPX export opens Android's share sheet; back button closes a menu, and with nothing open leaves the app (asks first about an unsaved route); "center on me" asks the location permission on the first press, then centres.
  Desktop app (owner, 2026-12-13, screenshot): own window with icon and title, RTL correct, **opened with the internet disconnected**; the last draft was restored and drawn with its day colours and lodgings; the map showed too, from the browser's own HTTP cache (not guaranteed – A3).
  Esri key rotated (owner, 2026-12-13): secondary API key generated in the same API key credentials item (privileges:
  Basemap Styles + Static basemap tiles only; the item has no referrer restriction, so it also works in the APK),
  typed on the phone and the desktop app, satellite sharp on both; the old key (expiry 30.1.2027) revoked.
  **A1 done** (owner's checks above). Not measured: an FPS number and memory on the phone – the owner judged rotate/tilt
  smooth once loaded and left the number optional. Next: A2 (cloud storage, docs/accounts-plan.md) or the per-device
  routing key, as the owner chooses.

## Routing works again: new openrouteservice address (D-079, 2026-11-29 – LIVE 2026-11-29, commit 4a3f0b3 + test fix b7a8193, Pages CI 46252878356; local e2e 156/156; snapshot snapshot/site-before-d079)
- `site/router.js`: base `https://api.heigit.org/openrouteservice` (old host answers 410 since 2026-11-24).
- `scripts/e2e_test.py`, `scripts/pwa_test.py`: fixtures routed on the new host.
- First CI run 46247683714 stopped the deploy: `pwa_test.py` waited only 30 s for a reload on the slow CI machine; reloads now wait up to 3 min (test only).

## A1 – one app on the computer and the phone, install only (D-076, D-077, D-078, 2026-11-23 – LIVE 2026-11-24, commit 37b65df, Pages CI 45274928231 incl. pwa_test 11/11, APK run 45281126715 (debug: release key not yet in Secrets), snapshot snapshot/site-before-a1)
Part 1 – plan: `docs/accounts-plan.md` rewritten for one owner (W10), everything marked A2; Google WebView block
(2021-09-30) and the Capacitor Firebase Authentication plugin (8.6.0, Apache-2.0, 2026-10-31) recorded with dates.
Part 4 – Esri key: removed from `site/styles/topo3d.json`; EOX until a key is typed on the device. Rotation: README.
Part 3 – desktop app: manifest, icons, `sw.js`, `pwa.js`; `scripts/pwa_test.py` 11/11.
Part 2 – Android app: `app/` (Capacitor 8.6.0), `site/native.js`, CI build + emulator check (all checks pass,
`docs/a1/emulator.json`).

Touched existing files (all hooks, listed with the reason):
- `site/styles/topo3d.json` – Esri `embeddedKey`/`embeddedKeyNote` removed, comment (D-076).
- `site/background.js` – no key on the device → EOX + notice (D-076).
- `site/i18n.js` – two strings: `bg.keyFallback`, `app.update`.
- `site/index.html` – head only: manifest, icon, apple-touch-icon, theme-color (D-077).
- `site/app.js` – three hooks: start `pwa.js`; inside the app start `native.js`; inside the app read the OSM extract
  from the live site (D-077, D-078).
- `site/gpx.js` – `downloadText` asks the app's save hook first (D-078); the website downloads as before.
- `site/style.css` – one new section at the end (`.app-update`).
- `scripts/e2e_test.py` – service workers blocked in its browser (their requests bypass the fixtures); satellite
  check now: EOX without a key, Esri with a typed key (D-076).
- `scripts/browser_smoke_test.py` – "embedded key present" became "no embedded key" (D-076).
- `.github/workflows/pages.yml` – one test line: `scripts/pwa_test.py` (the deploy job is unchanged).
- `README.md` – A1 sections (desktop app, Android app, key/secrets/download/install, satellite key + rotation).
New: `site/sw.js`, `site/pwa.js`, `site/native.js`, `site/manifest.webmanifest`, `site/icons/*`, `app/**`,
`scripts/{app_web.sh,make_icons.py,make_android_icons.py,pwa_test.py,apk_smoke.py}`,
`.github/workflows/android.yml`, `docs/accounts-plan.md`, `docs/a1/*`.

Tested: unit 64/64; smoke test pass; desktop app test 11/11 (local); Android emulator check pass (CI run on
wip/a1); full e2e 156/156 (local, 2026-11-23; the first run's one failure was the test reading a redacted URL). Not tested yet (needs the owner): the owner's phone (model, Android version, FPS while
rotating/tilting, memory, GPS, large font), Chrome/Edge "Install" on the owner's computer, a release-signed APK
(needs the key in GitHub Secrets).
Next step after A1: A2 (cloud storage, `docs/accounts-plan.md`).

## Current phase
**Phase 3 (web) — route builder.** Phase 2 approved by the owner ("2 אושר", D-025).

## Phase 3 criteria (SPEC §12 Phase 3)
| Criterion | Status | Evidence |
| --- | --- | --- |
| A 20-point route with snapped and free segments can be created and edited | **PASS (automated)** | editor unit test (20 points, move/delete/insert/reverse); e2e add/drag/delete/insert |
| Undo/redo restore exact prior states | **PASS (automated)** | editor test over every command type; e2e buttons + Ctrl+Z/Y |
| Reverse test with mixed modes | **PASS (automated)** | editor test incl. [_, snap, free] → [_, free, snap] (D-025) |
| Routing failure never silently becomes free mode | **PASS (automated)** | editor test; e2e: fake ORS 404 → segment snap/error, explicit switch button |
| Late responses cannot overwrite newer edits | **PASS (automated)** | editor test (stale key cached, not rendered; reused after undo) |
| Draft survives app restart | **PASS (automated)** | e2e reload restores the exact state + notice |
| Real snapping with openrouteservice foot-hiking on the live site | Pending | owner check |
| Owner fixes D-028–D-043 (streams, POIs, colour, toolbar, profile, icons, national/regional/marked trails) | **PASS (automated)** | e2e 77/77 (fixtures); real OSM extract built in CI; owner check pending |

## Phase 2 (closed, owner: approved)

## Phase 2 criteria (SPEC 8.1 for the website)
| Criterion | Status | Evidence |
| --- | --- | --- |
| Pan/zoom/rotate/tilt, 3D with adjustable exaggeration, layer switches keep the camera | **PASS** | Phase 0/1 owner runs; e2e |
| Location only when the user asks; one fix; center-on-me | **PASS (automated)** | e2e: 0 calls at load and after reload, 1 getCurrentPosition on click, 0 watchPosition, map centred |
| Remembered preferences | **PASS (automated)** | e2e: layer switch, exaggeration, last view after reload |
| Attribution visible and correct for every source | **PASS (automated)** for presence | e2e; real OpenFreeMap text to be checked by owner |
| Controls visible (not under the panel), Hebrew control texts | **PASS (automated)** | e2e (bug found and fixed, D-024) |
| Owner confirms on the live site (incl. location on his computer) | Pending | |

## Phase 1 (closed, owner: works)
Live site: https://eliagil321hike-ops.github.io/hiking-planner/ · repo: github.com/eliagil321hike-ops/hiking-planner

## Phase 1 criteria (SPEC-WEB W6)
| Criterion | Status | Evidence |
| --- | --- | --- |
| End-to-end test with the real MapLibre build, local and in CI before deploy | **PASS** | `scripts/e2e_test.py` 17/17 locally; CI step "Browser tests" green on b32e47c |
| Code split into modules, behaviour unchanged | **PASS (automated)** | app/layers/background/route/devtools/i18n; e2e 17/17 after the split |
| All UI text from one i18n file, Hebrew default, RTL | **PASS (automated)** | `site/i18n.js`; e2e checks text, `lang=he`, `dir=rtl` |
| Phase 0 tests hidden by default, shown with `?dev=1` | **PASS (automated)** | e2e checks both |
| Leftovers removed, docs updated | **PASS** | Windows server scripts, standalone build, Android ignores removed (D-023) |
| Deploy green; owner confirms the site works as before | **PASS** | owner: "עובד" |

## Phase 0 result (closed, D-022)
Passed: site deployed; encoding check on real tiles (Meron 1,202.5 m, coast 4.5 m, Dead Sea −432 m, negative
control detected, engine Δ −1.3 m); hillshade/contours readable; labels/trails legible tilted; owner verdicts:
topo "looks great", 3D satellite "satisfied". Open: FPS ≥ 30 in 3D (owner's Intel HD 4400: ~26 fps with
stutters; to be measured on newer hardware, D-014); Mapterhorn hosted-tile terms.

## How to verify
```bash
cd packages/geo && node --test "test/**/*.test.ts"       # 31/31
python3 scripts/browser_smoke_test.py                       # 16/16
python3 scripts/e2e_test.py                                 # 77/77
cd packages/editor && node --test "test/**/*.test.ts"    # 18/18
node --test "tests/*.test.mjs"                              # 13/13 (router, slope/aspect, OSM rules)
```

## Known limits of the agent workspace
Cannot reach unpkg, OpenFreeMap, Mapterhorn or Esri: real tiles/rendering are verified by the owner;
the e2e test uses the real MapLibre build (from GitHub releases) with fixture style and synthetic DEM.

## Design A2 (D-051, 2026-11-02)
- Owner picked sketch A, darker variant A2 (text/icons Dark Text, 1.9px icons, clear frames, Deep Blue panel
  toggles), then owner tweaks: no top bar, rounder corners, icon-only top-left, no layers menu (D-052).
  Built on wip/a2-redesign: unit 30/30 (incl. new contrast test), smoke all PASS, e2e 87/87 locally.
  Owner approved ("תעלה"); merged to main and deployed (CI test + deploy green, 2026-11-02).

## My Routes (D-056, 2026-11-02)
- Library of saved routes (cards, folders, manual save, open, edit original or copy, previews), stored in this
  browser. Owner approved design + publishing. Before merging: unit 38/38, smoke all PASS, e2e 101/101.
  Restore point: branch snapshot/site-before-my-routes.

## Review of the 2026-11-02 work (done 2026-11-03)
**State checked.** main = fe56cd2 = the live site (CI test + deploy green 2026-11-02 21:06 UTC; the deploy log lists
library*.js, thumbnail.js and the fonts). The live URL itself is not reachable from the agent workspace: the owner's
look on the real map and on a phone is still the final check.
**Tests on main, fresh run:** unit 38/38, packages geo 31/31 + editor 18/18, smoke 17/17, e2e 101/101.

**Found and fixed on branch wip/review-fixes (not merged, owner to approve):**
1. Saving a route moved the user's view: the preview picture fits the map to the route (flat, north up) and never
   put the view back. Now the centre, zoom, tilt and bearing come back; new e2e check (not run against the old
   code; there the view after saving is flat and fitted to the route, so it should fail).
2. The "route saved" message was hidden behind the library panel → messages above it.
3. On a phone the library covered the map-control column (top right) → it leaves that column free.

**Performance (branch wip/perf, on top of the fixes, not merged):** MapLibre scripts deferred + early connections
to unpkg / OpenFreeMap / Mapterhorn (the page paints before ~800 kB of JS is parsed); DEM tile cache bounded to
64 tiles (it kept every tile ever touched, ~1 MB each) and a failed tile download is retried instead of failing for
the rest of the visit; the handle hover test runs at most every 50 ms instead of on every mouse event. Unit tests
for the cache (fail on the old code). wip/perf: unit 40/40, smoke 17/17, e2e 102/102.

**Not fixed, to decide:**
- OSM data on the live site is still from 2026-07-15: the weekly refresh (2026-11-02 02:56 UTC) hit Overpass
  502/504 and its time budget, and kept the old files rather than deploy a partial set (by design). Next weekly
  run 2026-11-09. Proposal: refresh area by area over several runs and keep each fresh part.
- style.css has grown in layers (D-038 → D-055 each overriding the last; some rules for the old top-left controls
  are dead). A cleanup pass would make later small fixes safer.
- Number display (owner, 2026-11-03): sketch sent (proportional figures without the wide mono comma; larger
  ascent/descent icons; peak/valley icons for max/min), waiting for approval.

**Lessons (how the work is done):**
- Never edit files that a running e2e serves: one e2e run was spoiled that way → separate git worktrees per branch.
- Software WebGL starves in-page timing (requestAnimationFrame, Playwright's "stable" check), worst in a tilted 3D
  view: tests wait by polling from Python and keep the view flat; app code that must run (graph redraw) does not
  depend on requestAnimationFrame.
- Context was lost twice during long turns; work was recovered from git and the session log. Commit each step.
- A git tag push is refused by the proxy here; restore points are branches (snapshot/site-before-my-routes).

## Release 2026-11-03 (owner approved)
- Route figures (D-057, sketch A), style sheet cleanup (D-058), the three review fixes and the performance work.
  Before merging: unit 40/40, smoke 17/17, e2e 103/103. Restore point: branch snapshot/site-before-1103.
- Found while merging: a stray `.cache` link had slipped into the perf branch → removed, `.cache` now ignored as a
  link too. e2e: the reload with an unsaved route takes ~57 s on this machine → wait up to 180 s.

## OSM data from Geofabrik (D-060, 2026-11-03, merged 2026-11-03)
- Weekly refresh no longer depends on Overpass: Geofabrik Israel file + osmium, same output, Overpass as fallback.
- Unit 40/40 (2 new), geo 31/31, editor 18/18; smoke/e2e not run (nothing in site/ changed; CI runs them on merge).
- Dry run on the real file green twice (59 s; OSM 2026-11-02). Inside Israel & Palestine counts match the live
  data; outside the old box (Jordan Trail, Wadi Rum) is no longer pre-built → owner decision (D-060).

## New points, worldwide regions, route under icons (D-061, D-062, 2026-11-03, merged 2026-11-03)
- Waterfalls, pools, ruins (owner-approved sketch); Georgia + Norway pre-built like Israel; coverage by real borders
  (fixes the D-060 box problem); route line under the point icons and ~10 % thinner (owner screenshot).
- Tests: unit 46/46, geo 31/31, editor 18/18, smoke 17/17, e2e 105/105 (latest commit e2d429a).
- Real-data dry run (osm-check, green): Israel 329 waterfalls / 72 pools / 2,684 ruins; Georgia 214 trails,
  8,565 points; Norway 2,946 trails, 27,454 points; all cells ≈ 25 MB (Pages limit 1 GB). Norway's 1.3 GB download
  took 15 min → the weekly refresh takes ~20 min. A few pool names are doubtful (e.g. "בריכת הקצינים"); Norway's
  pools are mostly lake bathing spots (Badeplass).
- Owner approved publishing (2026-11-03 14:20). Merged on top of the 2026-11-03 release; decisions renumbered
  D-057/58/59 → D-060/61/62 (main had used D-057/D-058). Restore point: branch snapshot/site-before-osm-regions.
  The push changes EXTRACT_VERSION (3 → 4), so the deploy fetches fresh data itself (no manual run needed).
- **Live 2026-11-03** (run 41634979444: test + deploy green): OSM data 2026-11-02 21:21 UTC for Israel, Georgia and
  Norway (Norway download 570 s); 464 cells, 25 MB; site/data 50 MB in all. Merged code: unit 48/48, geo 31/31,
  editor 18/18, smoke 17/17 locally; e2e in CI. Owner's look on the real map is the final check.

## Gevim fix (D-063, 2026-11-03)
- Pools now include `natural=waterhole` (how Israeli gevim are tagged). Unit 48/48; published with CI tests.

## Marked points (D-064, 2026-11-03, owner approved, live 2026-11-03 – CI run 41677917703 tests + deploy success)
- Built from the approved sketches on wip/markers. Unit 53/53, editor 18/18, smoke pass, full e2e 124 pass / 0 fail (19 new
  checks). Phone fixes after real screenshots: points menu height, edit button in "my points".
- Restore point before publishing: branch snapshot/site-before-markers (removing old waypoints from saved routes cannot be undone).

## Day split (D-065, 2026-11-05; approved and released 2026-11-06)
- New files: site/days-core.js, site/days.js, site/days-profile.js, tests/days.test.mjs.
- Existing files touched (hooks only):
  - site/index.html – "save" moved with the new days button into its own small bar above the route tool bar
    (owner request); the days panel, chips bar, graph and dialog elements added at the end of the body.
  - site/app.js – import + `initDays(ctx)`; `ctx.days.addLayers()` after the route layers.
  - site/route.js – the split kept in the route meta (cleared by "new route", read when a saved route opens);
    included in the "saved/changed" signature only when a split exists; added to the save snapshot only when it
    exists; `ctx.onRouteFigures` call after the figures update; `routeLib` gains `daySplits`, `setDaySplits`,
    `figures`, `name`.
  - site/library-store.js – `daySplits` accepted as a route field; a save without it removes an old one.
  - site/library.js – "N days" tag on the card (owner approved).
  - site/gpx.js – a route with a split exports a track per day + lodging waypoints; without one the file is
    byte-for-byte the same as before (checked against the published gpx.js).
  - site/i18n.js – new `days.*` texts only. site/style.css – new D-065 section only.
  - scripts/e2e_test.py – new "day split (D-065)" section (17 checks); existing checks unchanged.
- Tests (2026-11-06, wip/days): unit 62/62, editor 18/18, smoke 17 PASS, full e2e 141 PASS / 0 FAIL (all existing
  checks for building, save/load, library, layers and GPX export still pass). Not verifiable here: day colours on
  the satellite layer (no satellite tiles offline).
- 2026-11-06: button renamed "חלוקה למקטעים" with the owner-chosen icon (unit 62/62, editor 18/18, smoke 17 PASS,
  title and icon checked in the browser). Restore point: branch snapshot/site-before-days.
- LIVE 2026-11-06: main 22a184f, CI run 42197357110 – test success, deploy success.

## View mode (D-066, 2026-11-07; owner approved, live 2026-11-07 – main 26ce581, CI run 42353906605 test + deploy success;
   restore point: branch snapshot/site-before-view)
- The library card's main button is now "צפייה" (eye) instead of "פתח" (owner, option 2); "ערוך" unchanged.
- View: no route tool bars; bar with name, figures, graph toggle, "עריכה", X. Split routes in segment colours
  (read-only), legend chips, graph without handles. See DECISIONS D-066.
- Existing files touched (hooks): site/route.js, site/days.js, site/days-profile.js, site/library.js,
  site/index.html, site/app.js, site/i18n.js, site/style.css; scripts/e2e_test.py ("open" steps now use the eye;
  new view checks vmShown, vmGraph, vmLodgeFixed, vmClosed, vmEdit).
- Tests (2026-11-07, wip/view): unit 62/62, editor 18/18, smoke 17 PASS, full e2e 146 PASS / 0 FAIL (all existing
  checks incl. building, save/load, library, layers/3D, GPX, day split, plus the 5 view checks).

## Side bar without "מחק נקודה" on desktop (D-067, 2026-11-07, live – commit 3550b9d, CI run 42363985233; snapshot/site-before-no-x)
- site/style.css only (new D-067 rule). Checked in the browser: bar top 151 → 187 px at 920×600 (clear of the map
  buttons), Delete key still deletes the selected point, phone keeps the button.

## Days view: folding panels, casing under day lines (D-070, 2026-11-08, branch wip/days-ui – LIVE 2026-11-15, commit 5d9bfd7, CI run 43754593446, snapshot snapshot/site-before-d070)
- Existing files touched (hooks only): site/days.js (casing layer in addLayers, `route-casing` in ROUTE_OWN, fold
  button / strip / profile button, padding from real sizes), site/days-core.js (DAY_COLORS – owner palette choice),
  site/style.css (new D-070 section + `.dm-warn`), site/i18n.js (7 strings), scripts/e2e_test.py (D-070 checks; the
  D-065 checks open the profile first, since a 1280×800 window now starts with it folded).
- Checked (harness, 1366×657 = a 1366×768 window): default profile folded on a small screen; summary folds by keyboard
  (focus kept, aria-expanded, label), strip shows days / km / "!"; profile folds to its title; fit to day inside the
  free area; lodging dragged on the map with the profile folded; casing visible in all-days, focused, dimmed,
  dragging, tilted 3D; remembered after reload; storage blocked → folding still works in memory.
- Screenshots (fixtures: no real tiles here; light / contours / dark / trails simulated with the site's own paints):
  docs/d068/before-1366.png (before + after), after-1366-folded.png, after-folded-warning.png,
  contrast-before-after.png, palette.png, casing-options.png. Owner to check on the real map after publishing.
- Tests: unit 62/62, editor 18/18, full e2e – see the release note below when published.

## Phone top row; tap closes notifications (D-071, 2026-11-08, branch wip/phone-toast – LIVE 2026-11-15, commit 5d9bfd7, CI run 43754593446, snapshot snapshot/site-before-d070)
- site/style.css (new D-071 rule), site/app.js (one listener after `notify`). Checked at 412×820 while editing:
  toolbar rows [8, 60] (was [8, 16, 60, 112]), search at 60 px, notification at 124 px under it; a tap on the map
  hides it. Owner approved the screenshot (phone-compare).

## Day casing in 3D follows the thinner day line (D-074, 2026-11-14, branch wip/days-merge – LIVE 2026-11-15, commit 5d9bfd7, CI run 43754593446, snapshot snapshot/site-before-d070)
- site/days.js: casing width in 3D = day line × FACTOR_3D + 3 px (option C); widths checked in 2D → 3D → 2D → 3D.

## Day boundary drag in the profile always gets the press (D-073, 2026-11-09, branch wip/days-always – LIVE 2026-11-15, commit 5d9bfd7, CI run 43754593446, snapshot snapshot/site-before-d070)
- site/style.css: one added rule; the hover line and readout of the days profile no longer take clicks.
- Checked: pointer events logged in the browser – before, the press went to the hover line and the lodging stayed (153→153);
  after, it goes to the boundary handle and the lodging moves (153→170, manual).

## Split routes always in day colours (D-072, 2026-11-08, branch wip/days-always – LIVE 2026-11-15, commit 5d9bfd7, CI run 43754593446, snapshot snapshot/site-before-d070)
- site/days.js only (`renderAmbient` / `clearAmbient` / `drawDays` – the map part of `render` moved into `drawDays`
  unchanged; lodgings fixed outside the screen); scripts/e2e_test.py (D-072 checks, D-065 build expectation).
- Checked in the browser: after "back to building" the 3 days stay coloured with numbers and lodgings, editing points on
  top (computer and phone screenshots approved by the owner).

## Next task
Owner tests route building with real snapping on the live site → Phase 4 (elevation & statistics: reference
routes, profile ↔ map marker sync) → Phase 5 (browser storage: saved routes list) → Phase 6 (GPX).

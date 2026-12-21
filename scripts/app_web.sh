#!/usr/bin/env bash
# A1 (D-078): the Android app's web content = the site/ folder, copied into app/www and stamped with a build id
# like the Pages deploy (scripts/stamp_build.sh). The OSM extract (site/data, built by the deploy) is not
# copied: inside the app it is read from the live site over the network (app.js, D-078).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="${1:-${GITHUB_SHA:-local}}"; BUILD="${BUILD::7}"
rm -rf "$HERE/app/www"
cp -r "$HERE/site" "$HERE/app/www"
rm -rf "$HERE/app/www/data"
bash "$HERE/scripts/stamp_build.sh" "$HERE/app/www" "$BUILD"
# Inside the app the page stays inside the safe area (status bar, camera cut-out, gesture bar): the SystemBars
# plugin pads the WebView ("native" insets) and the page asks for "contain" instead of the website's "cover",
# so no control sits under a system bar. The website's own file is unchanged (D-078).
sed -i 's/viewport-fit=cover/viewport-fit=contain/' "$HERE/app/www/index.html"
grep -q 'viewport-fit=contain' "$HERE/app/www/index.html" || { echo "viewport not adapted" >&2; exit 1; }
# A3 (D-088): the map libraries ship inside the app (the website loads them from unpkg), so the app starts and
# draws offline packs without network. Same pinned versions as site/index.html and app.js, from the npm registry.
V="$HERE/app/www/vendor/lib"; mkdir -p "$V"
fetch_pkg() {  # <tarball path on the registry> <file inside the package> <target name>
  curl -fsSL --retry 3 "https://registry.npmjs.org/$1" | tar -xzO "package/$2" > "$V/$3"
  [ -s "$V/$3" ] || { echo "vendor $3 failed" >&2; exit 1; }
}
fetch_pkg maplibre-gl/-/maplibre-gl-5.24.0.tgz dist/maplibre-gl.js maplibre-gl.js
fetch_pkg maplibre-gl/-/maplibre-gl-5.24.0.tgz dist/maplibre-gl.css maplibre-gl.css
fetch_pkg maplibre-contour/-/maplibre-contour-0.1.0.tgz dist/index.min.js maplibre-contour.js
fetch_pkg @mapbox/mapbox-gl-rtl-text/-/mapbox-gl-rtl-text-0.3.0.tgz dist/mapbox-gl-rtl-text.js mapbox-gl-rtl-text.js
sed -i 's#https://unpkg.com/maplibre-gl@5.24.0/dist/maplibre-gl.css#vendor/lib/maplibre-gl.css#; s#https://unpkg.com/maplibre-gl@5.24.0/dist/maplibre-gl.js#vendor/lib/maplibre-gl.js#; s#https://unpkg.com/maplibre-contour@0.1.0/dist/index.min.js#vendor/lib/maplibre-contour.js#' "$HERE/app/www/index.html"
sed -i 's#https://unpkg.com/@mapbox/mapbox-gl-rtl-text@0.3.0/dist/mapbox-gl-rtl-text.js#./vendor/lib/mapbox-gl-rtl-text.js#' "$HERE/app/www/app.js"
if grep -q 'unpkg.com/maplibre' "$HERE/app/www/index.html" || grep -q 'unpkg.com/@mapbox' "$HERE/app/www/app.js"; then echo "vendoring left an unpkg URL" >&2; exit 1; fi
echo "app/www ready (build $BUILD)"

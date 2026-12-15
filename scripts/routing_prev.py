"""D-083: copy the live site's local-routing tiles (index.json + t/*.bin) into <out_dir>, for deploys that do not
rebuild them (same OSM extract version) or whose rebuild failed. All or nothing: on any missing tile the folder is
removed and the exit code is 1 (the site then simply uses openrouteservice).
Usage: routing_prev.py <live base url ending in data/routing/> <out_dir> <expected format>"""
import json
import os
import shutil
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor


def get(url):
    with urllib.request.urlopen(url, timeout=60) as r:
        return r.read()


def main(base, out, fmt):
    try:
        idx = json.loads(get(base + "index.json"))
    except Exception as e:  # noqa: BLE001
        print(f"no live routing data: {e}", file=sys.stderr)
        return 1
    if idx.get("format") != fmt:
        print(f"live routing data has format {idx.get('format')}, wanted {fmt}", file=sys.stderr)
        return 1
    os.makedirs(f"{out}/t", exist_ok=True)

    def one(k):
        # GitHub Pages limits fast request bursts (2026-12-14: 4,752 of 7,835 tiles refused with 16 at once and quick
        # retries): few at a time, waits that grow between tries.
        for wait in (0, 2, 5, 10, 20, 40, 60):
            time.sleep(wait)
            try:
                b = get(f"{base}t/{k}.bin?v={idx['version']}")
                with open(f"{out}/t/{k}.bin", "wb") as f:
                    f.write(b)
                return len(b)
            except Exception:  # noqa: BLE001
                continue
        return None

    with ThreadPoolExecutor(4) as ex:
        sizes = list(ex.map(one, idx["tiles"]))
    if any(s is None for s in sizes):
        print(f"{sum(s is None for s in sizes)} live tiles could not be copied", file=sys.stderr)
        shutil.rmtree(out, ignore_errors=True)
        return 1
    with open(f"{out}/index.json", "w") as f:
        json.dump(idx, f, separators=(",", ":"))
    print(f"copied live routing data {idx['version']}: {len(sizes)} tiles, {sum(sizes) / 1e6:.1f} MB", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2], int(sys.argv[3])))

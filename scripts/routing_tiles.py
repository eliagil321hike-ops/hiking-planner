"""Local routing data (D-083, A6 stage 1): the walking network from OpenStreetMap, cut into 0.1° tiles that the
site/app downloads only where a route is drawn (site/local-router.js). Built by the Pages deploy from the same
Geofabrik files as the OSM extract (scripts/osm_source_geofabrik.sh writes <region>-walk.geojsonseq).

Usage: routing_tiles.py <out_dir> <version> <region>=<walk.geojsonseq>[@<osm_base>] ...
Writes <out_dir>/index.json and <out_dir>/t/<x>_<y>.bin (gzip). Data © OpenStreetMap contributors, ODbL.

Network rules = the A6 spike (D-082): highway types and cost factors below (a metre of main road "costs" more, as in
openrouteservice foot-hiking), no areas, no foot=no, no private/no access unless foot is allowed. A way is split at
every point shared with another way (junctions); each piece is one edge, simplified to 2 m.

Tile file (before gzip), all integers in 1e-6 degrees, varints (LEB128; "z" = zigzag for signed):
  b"T3R1", nodes: count, then (z dlon, z dlat) from the previous node (first from the tile's corner);
  edges: count, then per edge: z dgid (from the previous edge's id), u, v (node numbers in this tile), class (1 byte),
  length in decimetres, number of inner points, then (z dlon, z dlat) per inner point from the previous point (from u).
An edge is written to the tiles of both its ends, so a tile holds every edge that touches its junctions; the edge id
(gid) lets the router keep one copy. Edges ids are unique within one build (index.json "version")."""
import gzip
import json
import math
import os
import sys
import time
from collections import defaultdict

CLASSES = [
    ("path", 1.0), ("footway", 1.0), ("track", 1.0), ("bridleway", 1.0), ("steps", 1.2), ("pedestrian", 1.1),
    ("cycleway", 1.2), ("living_street", 1.2), ("residential", 1.3), ("service", 1.3), ("unclassified", 1.3),
    ("road", 1.3), ("tertiary", 1.6), ("secondary", 2.5), ("primary", 4.0), ("trunk", 8.0),
]
CLS = {h: i for i, (h, _) in enumerate(CLASSES)}
for _h in ("tertiary_link", "secondary_link", "primary_link", "trunk_link"):
    CLS[_h] = CLS[_h.replace("_link", "")]
FOOT_OK = {"yes", "designated", "permissive"}
HIGHWAYS = sorted(CLS)          # for osmium tags-filter (osm_source_geofabrik.sh keeps the same list)
TILE = 100_000                  # 0.1° in 1e-6 degrees
FORMAT = 1


def walkable(p):
    h = p.get("highway")
    if h not in CLS or p.get("area") == "yes" or p.get("foot") == "no":
        return None
    if p.get("access") in ("private", "no") and p.get("foot") not in FOOT_OK:
        return None
    return CLS[h]


def hav(a, b):
    R = 6371008.8
    la1, la2 = math.radians(a[1] / 1e6), math.radians(b[1] / 1e6)
    dla, dlo = la2 - la1, math.radians((b[0] - a[0]) / 1e6)
    h = math.sin(dla / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(dlo / 2) ** 2
    return 2 * R * math.asin(min(1.0, math.sqrt(h)))


def simplify(pts, tol=2.0):
    """Douglas-Peucker in metres; pts are (lonI, latI)."""
    if len(pts) < 3:
        return pts
    k = math.cos(math.radians(pts[0][1] / 1e6)) * 0.11132
    xy = [(p[0] * k, p[1] * 0.11054) for p in pts]
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        ax, ay = xy[i]; bx, by = xy[j]; dx, dy = bx - ax, by - ay; L = dx * dx + dy * dy
        best, bi = -1.0, -1
        for m in range(i + 1, j):
            px, py = xy[m]
            t = 0 if L == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L))
            d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
            if d > best:
                best, bi = d, m
        if best > tol * tol:
            keep[bi] = True
            stack += [(i, bi), (bi, j)]
    return [p for p, k2 in zip(pts, keep) if k2]


def uvar(n, out):
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return


def zvar(n, out):
    uvar((n << 1) if n >= 0 else ((-n << 1) - 1), out)


def read_ways(path):
    """Yield (class, [(lonI, latI), …]) for each walkable way."""
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip().lstrip("\x1e")
            if not line:
                continue
            ft = json.loads(line)
            g = ft.get("geometry") or {}
            if g.get("type") != "LineString":
                continue
            c = walkable(ft.get("properties") or {})
            if c is None:
                continue
            pts = []
            for x, y in g["coordinates"]:
                p = (round(x * 1e6), round(y * 1e6))
                if not pts or p != pts[-1]:
                    pts.append(p)
            if len(pts) >= 2:
                yield c, pts


def tile_of(p):
    return (p[0] // TILE, p[1] // TILE)


def encode_tile(key, edges):
    """edges: [(gid, u, v, cls, len_dm, inner)] with u, v, inner as (lonI, latI)."""
    edges.sort(key=lambda e: e[0])
    nodes = sorted({e[1] for e in edges} | {e[2] for e in edges})
    idx = {p: i for i, p in enumerate(nodes)}
    out = bytearray(b"T3R1")
    uvar(len(nodes), out)
    prev = (key[0] * TILE, key[1] * TILE)
    for p in nodes:
        zvar(p[0] - prev[0], out); zvar(p[1] - prev[1], out); prev = p
    uvar(len(edges), out)
    pg = 0
    for gid, u, v, c, ldm, inner in edges:
        zvar(gid - pg, out); pg = gid
        uvar(idx[u], out); uvar(idx[v], out); out.append(c); uvar(ldm, out); uvar(len(inner), out)
        prev = u
        for q in inner:
            zvar(q[0] - prev[0], out); zvar(q[1] - prev[1], out); prev = q
    return gzip.compress(bytes(out), 9, mtime=0)


def build_region(path, gid0, tiles, stats):
    t0 = time.time()
    use = defaultdict(int)          # point → how many ways use it (ends count twice) → junctions
    nways = 0
    for _c, pts in read_ways(path):
        nways += 1
        use[pts[0]] += 2
        use[pts[-1]] += 2
        for p in pts[1:-1]:
            use[p] += 1
    gid = gid0
    km = 0.0
    for c, pts in read_ways(path):
        start = 0
        for i in range(1, len(pts)):
            if i == len(pts) - 1 or use[pts[i]] >= 2:
                seg = pts[start:i + 1]
                L = sum(hav(seg[k], seg[k + 1]) for k in range(len(seg) - 1))
                if L > 0:
                    inner = simplify(seg)[1:-1]
                    e = (gid, seg[0], seg[-1], c, max(1, round(L * 10)), inner)
                    gid += 1
                    km += L / 1000
                    ta, tb = tile_of(seg[0]), tile_of(seg[-1])
                    tiles[ta].append(e)
                    if tb != ta:
                        tiles[tb].append(e)
                start = i
    stats.update(ways=nways, junction_points=sum(1 for v in use.values() if v >= 2), edges=gid - gid0,
                 km=round(km), seconds=round(time.time() - t0))
    return gid


def main(out_dir, version, specs):
    os.makedirs(f"{out_dir}/t", exist_ok=True)
    tiles = defaultdict(list)
    regions = []
    gid = 0
    for spec in specs:
        name, rest = spec.split("=", 1)
        path, _, osm_base = rest.partition("@")
        if not os.path.exists(path):
            print(f"[{name}] no walking network file ({path}); skipped", file=sys.stderr)
            continue
        st = {}
        gid = build_region(path, gid, tiles, st)
        regions.append({"name": name, "osm_base": osm_base, **st})
        print(f"[{name}] {st}", file=sys.stderr)
    if not tiles:
        print("no tiles built", file=sys.stderr)
        return 1
    sizes = []
    for key, edges in tiles.items():
        blob = encode_tile(key, edges)
        with open(f"{out_dir}/t/{key[0]}_{key[1]}.bin", "wb") as f:
            f.write(blob)
        sizes.append(len(blob))
    sizes.sort()
    index = {"format": FORMAT, "version": version, "tile": 0.1, "classes": CLASSES, "maxSnapM": 500,
             "attribution": "© OpenStreetMap contributors (ODbL)", "regions": regions,
             "tiles": sorted(f"{k[0]}_{k[1]}" for k in tiles),
             "bytes": sum(sizes), "tileBytes": {"median": sizes[len(sizes) // 2], "p90": sizes[int(len(sizes) * 0.9)],
                                               "max": sizes[-1]}}
    with open(f"{out_dir}/index.json", "w") as f:
        json.dump(index, f, separators=(",", ":"))
    print(f"routing tiles: {len(sizes)} tiles, {sum(sizes) / 1e6:.1f} MB, median {index['tileBytes']['median']} B, "
          f"max {sizes[-1]} B", file=sys.stderr)
    return 0


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "--highways":
        print(",".join(HIGHWAYS))
        sys.exit(0)
    if len(sys.argv) < 4:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    sys.exit(main(sys.argv[1], sys.argv[2], sys.argv[3:]))

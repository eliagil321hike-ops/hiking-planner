"""A6 feasibility (owner 2026-12-13): a walking network for Israel, built from OpenStreetMap, small enough for the
site/app to route on the device. Input: GeoJSON-seq of ways from `osmium export` (highway types below).
Output: graph.json (for the JS router) + sizes.json (whole network and per 0.1° tile, raw/gzip, binary estimate).
Not used by the site; spike only (docs/a6)."""
import gzip
import json
import math
import struct
import sys
from collections import defaultdict

# class index → highway values; factor = how much a metre "costs" (ORS foot-hiking also prefers paths and tracks)
CLASSES = [
    ("path", 1.0), ("footway", 1.0), ("track", 1.0), ("bridleway", 1.0), ("steps", 1.2), ("pedestrian", 1.1),
    ("cycleway", 1.2), ("living_street", 1.2), ("residential", 1.3), ("service", 1.3), ("unclassified", 1.3),
    ("road", 1.3), ("tertiary", 1.6), ("secondary", 2.5), ("primary", 4.0), ("trunk", 8.0),
]
CLS = {h: i for i, (h, _) in enumerate(CLASSES)}
for h in ("tertiary_link", "secondary_link", "primary_link", "trunk_link"):
    CLS[h] = CLS[h.replace("_link", "")]
FOOT_OK = {"yes", "designated", "permissive"}
TILE = 0.1


def walkable(p):
    h = p.get("highway")
    if h not in CLS or p.get("area") == "yes":
        return None
    if p.get("foot") == "no":
        return None
    if p.get("access") in ("private", "no") and p.get("foot") not in FOOT_OK:
        return None
    return CLS[h]


def hav(a, b):
    R = 6371008.8
    la1, la2 = math.radians(a[1]), math.radians(b[1])
    dla, dlo = la2 - la1, math.radians(b[0] - a[0])
    h = math.sin(dla / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(dlo / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def simplify(pts, tol=2.0):
    if len(pts) < 3:
        return pts
    k = math.cos(math.radians(pts[0][1])) * 111320.0
    xy = [(p[0] * k, p[1] * 110540.0) for p in pts]
    keep = [False] * len(pts); keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        ax, ay = xy[i]; bx, by = xy[j]; dx, dy = bx - ax, by - ay; L = dx * dx + dy * dy
        best, bi = -1, -1
        for m in range(i + 1, j):
            px, py = xy[m]
            t = 0 if L == 0 else max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L))
            d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
            if d > best:
                best, bi = d, m
        if best > tol * tol:
            keep[bi] = True; stack += [(i, bi), (bi, j)]
    return [p for p, k2 in zip(pts, keep) if k2]


def varint(n, out):
    n = (n << 1) ^ (n >> 63)                     # zigzag
    while True:
        b = n & 0x7F; n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b); return


def main(src, out_dir):
    ways = []
    with open(src, encoding="utf-8") as f:
        for line in f:
            line = line.strip().lstrip("\x1e")
            if not line:
                continue
            ft = json.loads(line)
            g = ft.get("geometry") or {}
            if g.get("type") != "LineString":
                continue
            props = ft.get("properties") or {}
            c = walkable(props)
            if c is None:
                continue
            pts = [(round(x, 7), round(y, 7)) for x, y in g["coordinates"]]
            if len(pts) >= 2:
                ways.append((c, pts, props.get("@id")))
    use = defaultdict(int)
    for _, pts, _w in ways:
        use[pts[0]] += 2; use[pts[-1]] += 2
        for p in pts[1:-1]:
            use[p] += 1
    node_id, nodes = {}, []
    def nid(p):
        if p not in node_id:
            node_id[p] = len(nodes); nodes.append(p)
        return node_id[p]
    edges = []          # (u, v, cls, length_m, interior points)
    edge_way = []
    for c, pts, wid in ways:
        start = 0
        for i in range(1, len(pts)):
            if use[pts[i]] >= 2 or i == len(pts) - 1:
                seg = pts[start:i + 1]
                L = sum(hav(seg[k], seg[k + 1]) for k in range(len(seg) - 1))
                if L > 0:
                    edges.append((nid(seg[0]), nid(seg[-1]), c, L, simplify(seg)[1:-1])); edge_way.append(wid)
                start = i
    # graph.json for the router (spike format, not optimised)
    g = {"classes": CLASSES,
         "nodes": [v for p in nodes for v in (round(p[0] * 1e6), round(p[1] * 1e6))],
         "edges": [v for e in edges for v in (e[0], e[1], e[2], round(e[3] * 10))],
         "geom": [[v for p in e[4] for v in (round(p[0] * 1e6), round(p[1] * 1e6))] for e in edges]}
    raw = json.dumps(g, separators=(",", ":")).encode()
    open(f"{out_dir}/graph.json", "wb").write(raw)
    json.dump(edge_way, open(f"{out_dir}/edge_way.json", "w"))
    # binary estimate per tile: nodes as varint deltas, edges as (u,v local/global ids varint, cls, len), geometry deltas
    tiles = defaultdict(bytearray)
    for (u, v, c, L, inner) in edges:
        p = nodes[u]
        key = (math.floor(p[0] / TILE), math.floor(p[1] / TILE))
        b = tiles[key]
        prev = (round(p[0] * 1e6), round(p[1] * 1e6))
        for q in [nodes[u]] + inner + [nodes[v]]:
            cur = (round(q[0] * 1e6), round(q[1] * 1e6))
            varint(cur[0] - prev[0], b); varint(cur[1] - prev[1], b); prev = cur
        b.append(c); varint(round(L * 10), b); varint(len(inner), b)
    sizes = sorted((len(b), len(gzip.compress(bytes(b), 9)), k) for k, b in tiles.items())
    total_bin = sum(s[0] for s in sizes); total_gz = sum(s[1] for s in sizes)
    km = sum(e[3] for e in edges) / 1000
    by_cls = defaultdict(float)
    for e in edges:
        by_cls[CLASSES[e[2]][0]] += e[3] / 1000
    res = {"ways": len(ways), "nodes": len(nodes), "edges": len(edges), "km": round(km),
           "km_by_class": {k: round(v) for k, v in sorted(by_cls.items(), key=lambda kv: -kv[1])},
           "graph_json_MB": round(len(raw) / 1e6, 1), "graph_json_gzip_MB": round(len(gzip.compress(raw, 6)) / 1e6, 1),
           "binary_MB": round(total_bin / 1e6, 1), "binary_gzip_MB": round(total_gz / 1e6, 1),
           "tiles": len(sizes), "tile_gzip_KB": {"median": round(sizes[len(sizes) // 2][1] / 1e3),
                                                  "p90": round(sizes[int(len(sizes) * 0.9)][1] / 1e3),
                                                  "max": round(sizes[-1][1] / 1e3)}}
    json.dump(res, open(f"{out_dir}/sizes.json", "w"), indent=1)
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])

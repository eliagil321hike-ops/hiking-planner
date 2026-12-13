"""A6 feasibility: compare the local router (local.json from router.mjs) with openrouteservice foot-hiking
(the site's routing today, api.heigit.org) on the same pairs. Writes docs/a6/summary.json, summary.md, pair-XX.png.
Spike only."""
import json
import math
import sys
import urllib.request

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt


def hav(a, b):
    R = 6371008.8
    la1, la2 = math.radians(a[1]), math.radians(b[1])
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(math.radians(b[0] - a[0]) / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def length(c):
    return sum(hav(c[i], c[i + 1]) for i in range(len(c) - 1))


def resample(c, step=10.0):
    out = [c[0]]
    for i in range(len(c) - 1):
        d = hav(c[i], c[i + 1]); n = max(1, int(d // step))
        for k in range(1, n + 1):
            t = k / n; out.append((c[i][0] + t * (c[i + 1][0] - c[i][0]), c[i][1] + t * (c[i + 1][1] - c[i][1])))
    return out


def near_share(a, b, tol=30.0):
    """Share of line a (sampled every 10 m) lying within tol metres of line b."""
    pa, pb = resample(a), resample(b, 10.0)
    cell = {}
    for p in pb:
        cell.setdefault((int(p[0] * 2000), int(p[1] * 2000)), []).append(p)
    hit = 0
    for p in pa:
        gx, gy = int(p[0] * 2000), int(p[1] * 2000)
        if any(hav(p, q) <= tol for dx in (-1, 0, 1) for dy in (-1, 0, 1) for q in cell.get((gx + dx, gy + dy), [])):
            hit += 1
    return hit / len(pa)


def ors(key, frm, to):
    body = json.dumps({"coordinates": [frm, to], "radiuses": [500, 500]}).encode()
    req = urllib.request.Request("https://api.heigit.org/openrouteservice/v2/directions/foot-hiking/geojson", data=body,
                                 headers={"Authorization": key, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            j = json.load(r)
        return j["features"][0]["geometry"]["coordinates"], None
    except urllib.error.HTTPError as e:
        return None, f"HTTP {e.code}: {e.read()[:200]!r}"


def way_tags(geojsonseq, ids):
    """Tags of the given OSM ways (from the filtered export), to see why the routers differ."""
    want, found = set(ids), {}
    if not want:
        return found
    with open(geojsonseq, encoding="utf-8") as f:
        for line in f:
            ft = json.loads(line.strip().lstrip("\x1e") or "null") if line.strip() else None
            if ft and ft.get("properties", {}).get("@id") in want:
                found[ft["properties"]["@id"]] = {k: v for k, v in ft["properties"].items() if not k.startswith("@")}
    return found


def main(key, pairs_path, local_path, graph_path, out, edge_way_path=None, geojsonseq=None):
    pairs = {p["id"]: p for p in json.load(open(pairs_path))}
    local = json.load(open(local_path))
    g = json.load(open(graph_path))
    nodes = g["nodes"]
    rows = []
    for r in local["routes"]:
        p = pairs[r["id"]]
        oc, err = ors(key, p["from"], p["to"])
        if not oc and "coords" in r:   # ORS found no road near the typed point: give it the point the local router snapped to
            oc, err2 = ors(key, r["coords"][0], r["coords"][-1])
            if oc:
                err = None
            else:
                err = f"{err} / at the snapped points: {err2}"
        row = {"id": r["id"], "name": p["name"], "local_ms": round(r.get("ms", 0), 1), "settled": r.get("settled")}
        if "coords" in r:
            row["local_km"] = round(r["length"] / 1000, 2)
        else:
            row["local_error"] = r.get("error")
        if oc:
            row["ors_km"] = round(length(oc) / 1000, 2)
        else:
            row["ors_error"] = err
        if "coords" in r and oc:
            row["length_ratio"] = round(r["length"] / length(oc), 2)
            row["local_on_ors"] = round(near_share(r["coords"], oc), 2)
            row["ors_on_local"] = round(near_share(oc, r["coords"]), 2)
            if edge_way_path and row["local_on_ors"] < 0.9:
                ew = json.load(open(edge_way_path)) if not hasattr(main, "_ew") else main._ew
                main._ew = ew
                only = []
                for e in r.get("edges", []):
                    fl = g["geom"][e]; u, v = g["edges"][4 * e], g["edges"][4 * e + 1]
                    pts = [(nodes[2 * u] / 1e6, nodes[2 * u + 1] / 1e6)] + [(fl[i] / 1e6, fl[i + 1] / 1e6) for i in range(0, len(fl), 2)] + [(nodes[2 * v] / 1e6, nodes[2 * v + 1] / 1e6)]
                    if length(pts) > 150 and near_share(pts, oc) < 0.2 and ew[e] not in only:
                        only.append(ew[e])
                row["local_only_ways"] = only[:12]
        rows.append(row)
        # picture: network nearby (grey), ORS (red dashed), local (green)
        fig, ax = plt.subplots(figsize=(6, 6), dpi=110)
        allc = (r.get("coords") or []) + (oc or []) + [p["from"], p["to"]]
        x0, x1 = min(c[0] for c in allc) - 0.004, max(c[0] for c in allc) + 0.004
        y0, y1 = min(c[1] for c in allc) - 0.004, max(c[1] for c in allc) + 0.004
        E = g["edges"]
        for e in range(len(E) // 4):
            u, v, cls = E[4 * e], E[4 * e + 1], E[4 * e + 2]
            ux, uy, vx, vy = nodes[2 * u] / 1e6, nodes[2 * u + 1] / 1e6, nodes[2 * v] / 1e6, nodes[2 * v + 1] / 1e6
            if not ((x0 <= ux <= x1 and y0 <= uy <= y1) or (x0 <= vx <= x1 and y0 <= vy <= y1)):
                continue
            pts = [(ux, uy)]
            fl = g["geom"][e]
            pts += [(fl[i] / 1e6, fl[i + 1] / 1e6) for i in range(0, len(fl), 2)]
            pts.append((nodes[2 * v] / 1e6, nodes[2 * v + 1] / 1e6))
            if not any(x0 <= q[0] <= x1 and y0 <= q[1] <= y1 for q in pts):
                continue
            ax.plot([q[0] for q in pts], [q[1] for q in pts], color="#bbbbbb" if cls < 12 else "#e0b070", lw=0.6 if cls < 12 else 1.2, zorder=1)
        if oc:
            ax.plot([c[0] for c in oc], [c[1] for c in oc], color="#d33", lw=3, ls="--", label=f"openrouteservice {row.get('ors_km')} km", zorder=3)
        if "coords" in r:
            ax.plot([c[0] for c in r["coords"]], [c[1] for c in r["coords"]], color="#1a8a3a", lw=2, label=f"local {row.get('local_km')} km", zorder=4)
        ax.plot(*p["from"], "ko"); ax.plot(*p["to"], "ks")
        ax.set_xlim(x0, x1); ax.set_ylim(y0, y1); ax.set_aspect(1 / math.cos(math.radians((y0 + y1) / 2)))
        ax.set_title(f"{r['id']}. {p['name']}", fontsize=9); ax.legend(fontsize=7, loc="best"); ax.set_xticks([]); ax.set_yticks([])
        fig.tight_layout(); fig.savefig(f"{out}/pair-{r['id']:02d}.png"); plt.close(fig)
        print(row)
    if geojsonseq:
        ids = [w for row in rows for w in row.get("local_only_ways", [])]
        tags = way_tags(geojsonseq, ids)
        for row in rows:
            row["local_only_ways"] = [{"id": w, **tags.get(w, {})} for w in row.get("local_only_ways", [])]
    summary = {"graph_parse_ms": round(local["parseMs"]), "graph_load_ms": round(local["loadMs"]), "nodes": local["nodes"], "routes": rows}
    json.dump(summary, open(f"{out}/summary.json", "w"), indent=1, ensure_ascii=False)
    with open(f"{out}/summary.md", "w") as f:
        f.write("| # | route | local km | ORS km | ratio | local on ORS | ORS on local | local ms |\n|---|---|---|---|---|---|---|---|\n")
        for w in rows:
            f.write(f"| {w['id']} | {w['name']} | {w.get('local_km', w.get('local_error'))} | {w.get('ors_km', w.get('ors_error'))} | "
                    f"{w.get('length_ratio', '')} | {w.get('local_on_ors', '')} | {w.get('ors_on_local', '')} | {w['local_ms']} |\n")


if __name__ == "__main__":
    main(*sys.argv[1:8])

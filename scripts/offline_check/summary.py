"""Markdown table from dem-sizes.json and base-sizes.json (largest size number each dry run reported)."""
import json, os, sys
d = sys.argv[1]
def load(n):
    p = os.path.join(d, n)
    return json.load(open(p)) if os.path.exists(p) else []
def mb(row):
    v = max(row['bytes'].values()) if row['bytes'] else None
    return f"{v/1e6:,.0f} MB" if v else f"? (exit {row['exit']})"
print('| Pack | Layer | Max zoom | Size |\n| --- | --- | --- | --- |')
for label, rows in (('base map', load('base-sizes.json')), ('DEM', load('dem-sizes.json'))):
    for r in rows:
        print(f"| {r['name']} | {label} | {r['maxzoom']} | {mb(r)} |")

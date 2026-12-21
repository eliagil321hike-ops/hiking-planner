"""Run `pmtiles extract --dry-run` for every region and zoom; keep the CLI's own text and the numbers it reports.
Usage: extract_sizes.py SOURCE REGIONS.json OUT.json ZOOM[,ZOOM...]"""
import json, re, subprocess, sys, time

src, regions_path, out_path, zooms = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
regions = json.load(open(regions_path))['regions']
UNITS = {'b': 1, 'kb': 1e3, 'kib': 1024, 'mb': 1e6, 'mib': 1024**2, 'gb': 1e9, 'gib': 1024**3, 'tb': 1e12, 'tib': 1024**4}
rows = []
for r in regions:
    for z in zooms.split(','):
        cmd = ['pmtiles', 'extract', src, '/tmp/dry.pmtiles', f'--bbox={r["bbox"]}', f'--maxzoom={z}', '--dry-run']
        t = time.time()
        p = subprocess.run(cmd, capture_output=True, text=True)
        text = (p.stdout + p.stderr).strip()
        sizes = {}
        for line in text.splitlines():
            m = re.search(r'([\d.,]+)\s*([KMGT]i?B|B)\b', line, re.I)
            if m and re.search(r'size|transfer|archive', line, re.I):
                sizes[line.strip()[:80]] = float(m.group(1).replace(',', '')) * UNITS[m.group(2).lower()]
        rows.append({'region': r['id'], 'name': r['name'], 'maxzoom': int(z), 'seconds': round(time.time() - t, 1),
                     'exit': p.returncode, 'bytes': sizes, 'cli': text[-1200:]})
        print(r['id'], z, sizes or text[-300:], flush=True)
json.dump(rows, open(out_path, 'w'), indent=1, ensure_ascii=False)

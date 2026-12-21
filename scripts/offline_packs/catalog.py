"""A3 (D-088): write site/offline/packs.json (the catalog the app reads) from the pack list and the built files.
Usage: catalog.py PACKS.json BUILD_DIR OUT.json REPO
For every pack: base.pmtiles and dem.pmtiles in BUILD_DIR/<id>-base.pmtiles / <id>-dem.pmtiles (size + sha256)."""
import hashlib, json, os, sys, time

packs_path, build, out, repo = sys.argv[1:5]
cfg = json.load(open(packs_path))
rel = cfg['release']
def sha(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''):
            h.update(b)
    return h.hexdigest()
packs = []
for p in cfg['packs']:
    files = []
    for kind in ('base', 'dem'):
        name = f"{p['id']}-{kind}.pmtiles"
        path = os.path.join(build, name)
        files.append({'kind': kind, 'name': name, 'bytes': os.path.getsize(path), 'sha256': sha(path),
                      'url': f'https://github.com/{repo}/releases/download/{rel}/{name}'})
    packs.append({**{k: p[k] for k in ('id', 'name', 'sub', 'bbox')}, 'country': cfg['country'], 'files': files,
                  'bytes': sum(f['bytes'] for f in files)})
doc = {'format': 1, 'release': rel, 'built': time.strftime('%Y-%m-%d'), 'packs': packs}
os.makedirs(os.path.dirname(out), exist_ok=True)
json.dump(doc, open(out, 'w'), ensure_ascii=False, indent=1)
for p in packs:
    print(p['id'], f"{p['bytes']/1e6:.0f} MB", [f"{f['kind']} {f['bytes']/1e6:.0f} MB" for f in p['files']])

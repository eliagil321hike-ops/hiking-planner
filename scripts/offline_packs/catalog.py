"""A3 (D-088, D-095): write site/offline/packs.json (the catalog the app reads) after a build of one country's packs.
Usage: catalog.py PACKS.json COUNTRY BUILD_DIR CATALOG.json REPO
For every pack of COUNTRY: BUILD_DIR/<id>-base.pmtiles and <id>-dem.pmtiles (size + sha256). The packs of the other
countries stay in the catalog as they are; countries and packs follow the order of PACKS.json."""
import hashlib, json, os, sys, time


def sha(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''):
            h.update(b)
    return h.hexdigest()


def main(packs_path, country, build, out, repo):
    countries = json.load(open(packs_path))['countries']
    rel = countries[country]['release']
    built = []
    for p in countries[country]['packs']:
        files = []
        for kind in ('base', 'dem'):
            name = f"{p['id']}-{kind}.pmtiles"
            path = os.path.join(build, name)
            files.append({'kind': kind, 'name': name, 'bytes': os.path.getsize(path), 'sha256': sha(path),
                          'url': f'https://github.com/{repo}/releases/download/{rel}/{name}'})
        built.append({**{k: p[k] for k in ('id', 'name', 'sub', 'bbox')}, 'country': country, 'files': files,
                      'bytes': sum(f['bytes'] for f in files)})
    old = json.load(open(out))['packs'] if os.path.exists(out) else []
    packs = [p for c in countries for p in (built if c == country else [x for x in old if x['country'] == c])]
    os.makedirs(os.path.dirname(out) or '.', exist_ok=True)
    with open(out, 'w') as f:
        json.dump({'format': 1, 'built': time.strftime('%Y-%m-%d'), 'packs': packs}, f, ensure_ascii=False, indent=1)
    for p in built:
        print(p['id'], f"{p['bytes']/1e6:.0f} MB", [f"{f['kind']} {f['bytes']/1e6:.0f} MB" for f in p['files']])


if __name__ == '__main__':
    main(*sys.argv[1:6])

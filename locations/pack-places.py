"""Split the place list so the picker opens on the largest places and fetches the rest after.

    python3 locations/pack-places.py FULL_PLACES.gz FULL_REGIONS.gz

FULL_PLACES.gz has pipeline/places.py's format, one row per place, largest first. FULL_REGIONS.gz
is [[name, country, water, west, south, east, north, rings]], rings in hundredths of a degree.
Writes places.gz (the first FIRST places), locations/places-more.gz (all others) and
locations/regions.gz. Nothing is lost or reordered: world.js rebuilds the same values.
Columns, whole thousandths and ring steps only make the files smaller.
"""
import gzip
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
FIRST = 32000


def pack(rows, zones, source):
    areas = {}
    index = [areas.setdefault((r[4], r[5], r[6]), len(areas)) for r in rows]
    out = dict(source=source, areas=[[cc, state, zones[z]] for cc, state, z in areas], names=[r[0] for r in rows],
               lat=[round(r[1] * 1000) for r in rows], lon=[round(r[2] * 1000) for r in rows],
               meters=[r[3] for r in rows], area=index)
    # The browser divides by 1000, which must give back exactly the coordinates in shared links.
    assert all(a / 1000 == r[1] and b / 1000 == r[2] for a, b, r in zip(out["lat"], out["lon"], rows))
    return out


def steps(ring):
    return ring[:2] + [ring[i] - ring[i - 2] for i in range(2, len(ring))]


def write(path, data):
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    path.write_bytes(gzip.compress(body, 9, mtime=0))
    print(path.name, path.stat().st_size)


if __name__ == "__main__":
    full, regions = (json.loads(gzip.decompress(Path(p).read_bytes())) for p in sys.argv[1:3])
    for path, rows in ((HERE.parent / "places.gz", full["places"][:FIRST]),
                       (HERE / "places-more.gz", full["places"][FIRST:])):
        write(path, pack(rows, full["zones"], full["source"]))
    write(HERE / "regions.gz", [r[:7] + [[steps(ring) for ring in r[7]]] for r in regions])

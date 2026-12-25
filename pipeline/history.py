"""Publish each place's history to R2: how many meteors every evening had there.

    python3 pipeline/history.py [--dry-run]

Run by .github/workflows/global.yml after global_update.py, with the same settings. The picker
(locations/highlights.js) lists a place's busiest nights from one small file instead of opening
thousands of evenings. The counts are the heatmap's, so they are estimates.

    v1/history/index.json.gz     {"dates", "north", "rev", "made", "old"}. 10-minute cache
    v1/history/<rev>/<n>.gz      36 cells, 3 bytes per cell and evening: the count (uint16,
                                 little-endian) and the brightest fireball's magnitude times -10

Every strip changes whenever an evening is added, so each set gets its own folder, named by its
contents. The index is replaced last. Old sets are deleted KEEP later, when no open page needs
them. At most one set is made per EVERY, about 40,000 writes a month of the free million.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import json
from pathlib import Path
import sys

sys.path[:0] = [str(Path(__file__).resolve().parent)]
import global_tiles  # noqa: E402
import r2  # noqa: E402

FOLDER = r2.PREFIX + "history/"
INDEX = FOLDER + "index.json.gz"
NORTH, ROWS, COLUMNS, WIDE = 65, 126, 360, 36       # the grid global_tiles.py writes
CELLS = ROWS * COLUMNS
EVERY, KEEP = timedelta(hours=20), timedelta(days=2)


def strips(grids):
    """The files of one set, from [evening's unpacked grid]."""
    count = len(grids)
    for at in range(0, CELLS, WIDE):
        out = bytearray(3 * WIDE * count)
        for k, data in enumerate(grids):
            out[3 * k::3 * count] = data[2 * at:2 * (at + WIDE):2]
            out[3 * k + 1::3 * count] = data[2 * at + 1:2 * (at + WIDE):2]
            out[3 * k + 2::3 * count] = data[2 * CELLS + at:2 * CELLS + at + WIDE]
        yield gzip.compress(bytes(out), 9, mtime=0)


def run(bucket, usage_now, apply=True, now=None, log=print):
    """Returns the new index, or None when there was nothing to do."""
    now = now or datetime.now(timezone.utc)
    evenings = r2.read_state(bucket)[0]["evenings"]
    wanted = {d: e["grid"] for d, e in sorted(evenings.items()) if e.get("settled") and "grid" in e}
    body, _ = bucket.get(INDEX)
    old = json.loads(gzip.decompress(body)) if body else None
    rev = hashlib.sha256(json.dumps(wanted).encode()).hexdigest()[:12]
    if not wanted or old and (old["rev"] == rev or now - datetime.fromisoformat(old["made"]) < EVERY):
        log("History: nothing to do.")
        return None

    def grid(item):
        data, _ = bucket.get(f"{r2.PREFIX}{item[0]}/grid.{item[1]}.gz")
        data = gzip.decompress(data or b"")
        if global_tiles.digest(data) != item[1] or len(data) != 3 * CELLS:
            raise r2.Failed(f"{item[0]}: its grid is missing or not {ROWS} by {COLUMNS}")
        return data

    with ThreadPoolExecutor(16) as pool:
        files = list(strips(list(pool.map(grid, wanted.items()))))
        size = sum(map(len, files))
        log(f"History: {len(wanted)} evenings, {len(files)} files, {size / 1e6:.1f} MB")
        if not apply:
            return None
        problem = r2.over_budget(usage_now()["used"], 2 * (len(files) + 1), size)
        if problem:
            raise r2.Failed("History not sent, to stay inside the free allowance: " + problem)
        list(pool.map(lambda n: bucket.put(f"{FOLDER}{rev}/{n}.gz", files[n], r2.FOREVER), range(len(files))))
        # A set that comes back into use (rev again) must not be deleted later.
        past = [p for p in (old["old"] + [dict(rev=old["rev"], until=(now + KEEP).isoformat())] if old else [])
                if p["rev"] != rev]
        gone = [p for p in past if datetime.fromisoformat(p["until"]) <= now]
        index = dict(dates=list(wanted), north=NORTH, rev=rev, made=now.isoformat(),
                     old=[p for p in past if p not in gone])
        bucket.put(INDEX, gzip.compress(json.dumps(index, separators=(",", ":")).encode(), 9, mtime=0), r2.BRIEFLY)
        list(pool.map(bucket.delete, [f"{FOLDER}{p['rev']}/{n}.gz" for p in gone for n in range(len(files))]))
    log("History sent.")
    return index


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dry-run", action="store_true", help="build it, but send nothing")
    args = parser.parse_args()
    try:
        run(r2.Bucket.from_environment(), r2.current_usage, not args.dry_run)
    except r2.Failed as error:
        print("FAILED:", error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

"""Build static, location-independent GMN trajectory tiles. Python 3.9+, standard library only.

    python3 pipeline/global_tiles.py 2026-08-12 2026-12-12 2026-12-13 2026-12-14

nights/ holds one place's nights. This holds every place's: for each evening, all of
GMN's trajectories, split by where on Earth each meteor began, so a browser downloads
only the tiles near its observer. global-night.js turns them into a night for any
{date, lat, lon, heightKm, timeZone, name}.

Layout: <output>/<evening>/index.json.gz and <output>/<evening>/<tile>.<hash>.json.gz
Files are gzipped JSON, opened in the browser. A tile's name includes a hash of its
contents, so a tile never changes once published and can be cached forever; only the
small index changes when GMN revises a night. pipeline/r2.py uploads them.

- A tile spans 10° of latitude, and 10° of longitude (20° poleward of 40°). It is named
  by its south-west corner, such as 30_-110.
- A tile's evening runs 24 h from about solar noon at the tile's center:
  12:00 UTC on the evening's date, minus center longitude / 15 rounded to whole hours.
  A local night therefore sits inside one evening's tile although it crosses UTC
  midnight. Consecutive evenings meet exactly, so nothing is stored twice.
- Tile columns are the 28 values of a nights/ row (see trim.trim), stored as whole
  numbers (SCALES) and as differences where that compresses better.

- <evening>/grid.<hash>.gz is the map's grid of counts (coverage.py). The index's "grid" gives its
  hash and bounds. coverage.<hash>.gz is the same without the rows north of 60°N, for older readers.

Rows are parsed and rejected exactly as in trim.collect (trim.trim, the US0009 fault,
the -10 limit, position checks), and the newest source wins when an ID repeats.
"""
import argparse
from datetime import date, datetime, time, timedelta
import gzip
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "pipeline")]
import coverage  # noqa: E402
import trim  # noqa: E402

FORMAT = 2
DAY = timedelta(days=1)
MICRO = timedelta(microseconds=1)
# Column -> 10^places. Everything else is stored as it is. global-night.js has the same table.
SCALES = {3: 4, 4: 4, 5: 2, 6: 4, 7: 4, 8: 2, 9: 2, 10: 2, 11: 2, 12: 2, 13: 2, 14: 2,
          18: 3, 19: 3, 20: 4, 21: 4, 22: 3, 23: 4, 24: 4, 25: 3, 26: 3, 27: 3}
# When only some evenings are built, places near the date line also need the tile
# evening before or after. Those evenings hold only these tiles ("edge" in the index).
EDGE_LONGITUDE = 150


def pack(data):
    """(gzipped JSON, short hash of the JSON). The hash ignores how gzip packed it."""
    text = json.dumps(data, separators=(",", ":"), allow_nan=False).encode()
    return gzip.compress(text, 9, mtime=0), digest(text)


def digest(text):
    return hashlib.sha256(text).hexdigest()[:12]


def unpack(path):
    return json.loads(gzip.decompress(Path(path).read_bytes()))


def write(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".part")
    temp.write_bytes(body)
    temp.replace(path)


def tile_of(lat, lon):
    south = min(80, math.floor(lat / 10) * 10)
    width = 10 if -45 < south + 5 < 45 else 20
    return south, min(180 - width, math.floor(lon / width) * width), width


def tile_noon(evening, west, width):
    """When this evening begins for a tile, in UTC."""
    hours = math.floor((west + width / 2) / 15 + 0.5)
    return datetime.combine(evening, time(12), trim.UTC) - timedelta(hours=hours)


def tile_evening(when, west, width):
    return (when - (tile_noon(date(2000, 1, 1), west, width) - datetime(2000, 1, 1, tzinfo=trim.UTC))).date()


def parse(line, log):
    """(when, row) for one source line with row[1] unset, or None. Mirrors trim.collect."""
    def drop(reason):
        log[reason] = log.get(reason, 0) + 1
    col = [c.strip() for c in line.split(";")]
    if len(col) < 4:
        return drop("short line")
    try:
        when = datetime.fromisoformat(col[trim.TIME])
    except ValueError:
        return drop("bad time")
    if when.tzinfo is None:
        when = when.replace(tzinfo=trim.UTC)
    try:
        if len(col) != 86 or not col[trim.ID]:
            raise ValueError("malformed trajectory")
        row = trim.trim(col, when, when)
        if (row[9] <= 0 or abs(row[3]) > 90 or abs(row[6]) > 90 or abs(row[4]) > 180
                or abs(row[7]) > 180 or row[5] < 0 or row[8] < 0):
            raise ValueError("invalid timing or position")
        stations = set(col[trim.STATION_IDS].split(","))
        if row[10] < trim.IMPLAUSIBLE_PEAK or any(
                station in stations and first <= when.date() < until and row[10] < limit
                for station, first, until, limit in trim.PHOTOMETRY_FAULTS):
            raise ValueError("implausible magnitude")
        json.dumps(row, allow_nan=False)
    except (ValueError, OverflowError) as error:
        text = str(error).lower()
        return drop(text if text in ("malformed trajectory", "invalid timing or position",
                                     "invalid shower code", "implausible magnitude")
                    else "unreadable number")
    return when, row


def collect(paths, evenings, log):
    """{(evening, (south, west, width)): {id: (when, row)}} from GMN summaries."""
    tiles, where = {}, {}
    wanted = {str(d + timedelta(days=i)) for d in evenings for i in (-1, 0, 1, 2)}
    for path in sorted(paths, key=trim.source_time):
        trim.check_header(path)
        with path.open(errors="replace") as f:
            for line in f:
                if line.startswith("#") or not line.strip():
                    continue
                parts = line.split(";", 3)
                if len(parts) == 4 and parts[trim.TIME].strip()[:10] not in wanted:
                    continue
                parsed = parse(line, log)
                if not parsed:
                    continue
                when, row = parsed
                tile = tile_of(row[3], row[4])
                key = tile_evening(when, *tile[1:]), tile
                previous = where.get(row[0])
                if previous is not None:
                    old = tiles[previous].pop(row[0])
                    reason = "repeated" if old == (when, row) else "revised"
                    log[reason] = log.get(reason, 0) + 1
                tiles.setdefault(key, {})[row[0]] = (when, row)
                where[row[0]] = key
    return {k: v for k, v in tiles.items() if v and k[0] in evenings}


def encode(rows, start):
    """Columns for one tile. rows is [(when, row)] in time order."""
    cols = [[row[i] for _, row in rows] for i in range(28)]
    for i, places in SCALES.items():
        cols[i] = [None if v is None else round(v * 10 ** places) for v in cols[i]]
    for i in (6, 7, 8):      # where it ended, relative to where it began
        cols[i] = [b - a for a, b in zip(cols[i - 3], cols[i])]
    # Microseconds since the previous meteor; the first since the tile's evening began.
    elapsed = [(when - start) // MICRO for when, _ in rows]
    cols[1] = [b - a for a, b in zip([0] + elapsed, elapsed)]
    # A GMN ID is its UTC second plus a short suffix. "!" marks one that is not.
    cols[0] = [key[15:] if key[:15] == when.strftime("%Y%m%d%H%M%S_") else "!" + key
               for key, (when, _) in zip(cols[0], rows)]
    return cols


def extent(rows, west, width):
    """[south, north, west, east, highest km] over both ends of every path, rounded
    outward. Longitudes continue past ±180 where a path crosses the date line."""
    middle = west + width / 2
    lats, lons, tops = [], [], []
    for _, r in rows:
        lats += (r[3], r[6])
        lons += (r[4], r[7] - 360 * math.floor((r[7] - middle) / 360 + 0.5))
        tops += (r[5], r[8])
    down = lambda v: math.floor(v * 10) / 10
    up = lambda v: math.ceil(v * 10) / 10
    return [down(min(lats)), up(max(lats)), down(min(lons)), up(max(lons)), math.ceil(max(tops))]


def months(evening):
    """GMN months holding any tile's part of this evening (UTC evening to evening + 1)."""
    return {(evening + timedelta(days=i)).strftime("%Y%m") for i in (0, 1)}


def build(evenings, sources, output, catalog, log=print, edges=True):
    """Write every evening. sources is {"YYYYMM": path to GMN's monthly summary}, or
    {evening: [GMN's daily summaries]} for one evening with edges=False (global_update.py).
    edges=False (global_archive.py) leaves out the edge evenings and allows empty ones."""
    evenings = set(evenings)
    everything = {e + timedelta(days=i) for e in evenings for i in (-1, 0, 1)}
    # An edge evening whose month is not at hand is skipped; the adapter then says so.
    daily = not all(isinstance(k, str) for k in sources)
    if daily and (edges or evenings != sources.keys() or len(evenings) != 1):
        raise ValueError("Daily files build one evening at a time, without edges")
    # Without edges it is only read for the coverage grid, which needs just the part of it
    # that lies in the evenings' own files.
    everything = {e for e in everything if not edges or e in evenings or months(e) <= sources.keys()}
    missing = set() if daily else {m for e in evenings for m in months(e)} - sources.keys()
    if missing:
        raise ValueError("Missing source months: " + " ".join(sorted(missing)))
    aside = {}
    # Each run of neighbouring months together, so an ID repeated across them is seen.
    paths = set(*sources.values()) if daily else {sources[m] for e in (everything if edges else evenings) for m in months(e)}
    tiles = collect(paths, everything, aside)
    grids = coverage.grids(sorted(evenings), tiles)
    for evening in sorted(everything):
        edge = evening not in evenings
        if edge and not edges:
            continue
        folder, listing, codes = output / str(evening), {}, set()
        old = folder / "index.json.gz"
        if edge and old.exists() and "edge" not in unpack(old):
            continue      # already built in full
        # Nights ending after this are not settled yet (trim.SETTLE). No tile's evening
        # runs past the cap, so a settled index stays the same when GMN's file is newer.
        through = min([trim.source_time(p) - trim.SETTLE for p in (paths if daily else map(sources.get, months(evening)))]
                      + [datetime.combine(evening + 2 * DAY, time(0), trim.UTC)])
        for (day, (south, west, width)), found in sorted(tiles.items()):
            if day != evening or edge and abs(west + width / 2) < EDGE_LONGITUDE:
                continue
            rows = sorted(found.values(), key=lambda pair: pair[0])      # ties keep GMN's order
            name = f"{south}_{west}"
            body, key = pack(dict(format=FORMAT, evening=str(evening), tile=name, count=len(rows),
                                  columns=encode(rows, tile_noon(evening, west, width))))
            path = folder / f"{name}.{key}.json.gz"
            if not path.exists():
                write(path, body)
            listing[name] = [len(rows)] + extent(rows, west, width) + [key]
            codes |= {row[2] for _, row in rows if row[2]}
        if not listing and not edge and edges:
            raise ValueError(f"No trajectories for {evening}")
        index = dict(format=FORMAT, evening=str(evening), through=through.replace(microsecond=0).isoformat(),
                     tiles=listing, showers={c: catalog[c] for c in sorted(codes) if c in catalog})
        if edge:
            index["edge"] = EDGE_LONGITUDE
        else:
            body = grids[evening]
            old_body = coverage.legacy(body)
            index["grid"] = dict(hash=digest(body), **coverage.GRID)
            index["coverage"] = digest(old_body)
            for name, data in ((f"grid.{digest(body)}.gz", body), (f"coverage.{digest(old_body)}.gz", old_body)):
                if not (folder / name).exists():
                    write(folder / name, gzip.compress(data, 9, mtime=0))
        write(old, pack(index)[0])
        keep = {"index.json.gz"} | {f"{name}.{v[-1]}.json.gz" for name, v in listing.items()}
        if not edge:
            keep |= {f"grid.{index['grid']['hash']}.gz", f"coverage.{index['coverage']}.gz"}
        for path in folder.glob("*.gz"):
            if path.name not in keep:
                path.unlink()
        log(evening, "edge" if edge else "", len(listing), "tiles,", sum(v[0] for v in listing.values()), "trajectories")
    log("Rows set aside:", aside or "none")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("evenings", nargs="+", type=date.fromisoformat)
    parser.add_argument("--cache", type=Path, default=ROOT.parent / "Meteor Replay cache",
                        help="GMN monthly files; a missing month is downloaded here")
    parser.add_argument("--output", type=Path, default=ROOT / "global-nights")
    args = parser.parse_args()
    needs = sorted({m for e in args.evenings for m in months(e)})
    sources = {m: trim.fetch(args.cache, trim.GMN + "traj_summary_monthly_" + m + ".txt") for m in needs}
    build(args.evenings, sources, args.output, trim.names(trim.fetch(args.cache, trim.MDC)))


if __name__ == "__main__":
    main()

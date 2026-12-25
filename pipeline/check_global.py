"""Check global-night.js against GMN's own files, place by place. Needs the GMN cache.

    python3 -B pipeline/check_global.py

For every place and evening, trim.py itself (moved to that place) reads GMN's monthly
file and builds the night. The adapter's night must equal it exactly: same meteors,
same order, same 28 values, same times. Albuquerque must also equal the published
nights/ files. Prints what each night costs to download.
"""
import argparse
from datetime import date
import json
from pathlib import Path
import sys
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "pipeline")]
import adapter  # noqa: E402
import trim  # noqa: E402

EVENINGS = ("2026-08-12", "2026-12-12", "2026-12-13", "2026-12-14")
PLACES = (
    ("Albuquerque, NM", 35.08, -106.65, 1.6, "America/Denver"),
    ("Phoenix", 33.45, -112.07, 0.33, "America/Phoenix"),
    ("New York", 40.71, -74.01, 0.01, "America/New_York"),
    ("London", 51.51, -0.13, 0.02, "Europe/London"),
    ("Sydney", -33.87, 151.21, 0.02, "Australia/Sydney"),
)


def move(place):
    """Point trim.py at another place."""
    _, lat, lon, height, zone = place
    trim.LAT, trim.LON, trim.ZONE = lat, lon, ZoneInfo(zone)
    trim.ME = trim.xyz(lat, lon, height)
    trim.UP = (trim.cos(trim.radians(lat)) * trim.cos(trim.radians(lon)),
                                    trim.cos(trim.radians(lat)) * trim.sin(trim.radians(lon)),
                                    trim.sin(trim.radians(lat)))


def expected(place, evenings, sources, catalog):
    """The nights trim.py builds for a place, straight from GMN's files."""
    move(place)
    found = {}
    for month in sorted({e[:7] for e in evenings}):
        days = [date.fromisoformat(e) for e in evenings if e.startswith(month)]
        nights, failed, _ = trim.collect([sources[m] for m in trim.months_needed(days)], days, settle=trim.SETTLE)
        if failed:
            raise ValueError(failed)
        for day, night in nights.items():
            codes = sorted({row[2] for row in night["meteors"] if row[2]})
            night["showers"] = {c: catalog[c] for c in codes if c in catalog}
            found[str(day)] = night
    return found


def request(place, evening):
    name, lat, lon, height, zone = place
    return dict(date=evening, lat=lat, lon=lon, heightKm=height, timeZone=zone, name=name)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cache", type=Path, default=ROOT.parent / "Meteor Replay cache")
    parser.add_argument("--tiles", type=Path, default=ROOT / "global-nights")
    args = parser.parse_args()
    sources = {e[:4] + e[5:7]: args.cache / f"traj_summary_monthly_{e[:4] + e[5:7]}.txt" for e in EVENINGS}
    catalog = trim.names(args.cache / trim.MDC.rsplit("/", 1)[1])
    size = lambda path: Path(path).stat().st_size
    print("place, evening, visible / above horizon, files, gzip KB, sunset-sunrise local")
    bad = 0
    for place in PLACES:
        truth = expected(place, EVENINGS, sources, catalog)
        answers = adapter.load([request(place, e) for e in EVENINGS], args.tiles)
        for evening, answer in zip(EVENINGS, answers):
            if "night" not in answer:
                print("FAILED", place[0], evening, answer)
                bad += 1
                continue
            night = answer["night"]
            observer = night.pop("observer")
            wanted = {k: v for k, v in request(place, evening).items() if k != "date"}
            problems = [] if observer == wanted else ["observer"]
            problems += [k for k in truth[evening] if night.get(k) != truth[evening][k]]
            problems += ["keys"] if night.keys() != truth[evening].keys() else []
            if place[0].startswith("Albuquerque"):
                published = json.loads((ROOT / "nights" / f"{evening}.json").read_text())
                problems += ["published " + k for k in published if night.get(k) != published[k]]
            entry = trim.summary(night)
            print(f"{'ok ' if not problems else 'BAD'} {place[0]:16} {evening} "
                  f"{entry['meteors']:5} / {len(night['meteors']):5}  {len(answer['files']):2} files "
                  f"{sum(map(size, answer['files'])) / 1000:6.0f} KB  {entry['sunset']}-{entry['sunrise']}", *problems)
            bad += bool(problems)
    print("All nights match." if not bad else f"{bad} nights differ.")
    return bad


if __name__ == "__main__":
    sys.exit(bool(main()))

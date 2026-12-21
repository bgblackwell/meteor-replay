"""Build the Albuquerque prototype. Python 3.9+, standard library only."""
import argparse
import calendar
import csv
from datetime import date, datetime, timedelta, timezone
import json
import math
from math import radians, degrees, sin, cos, tan, acos
from pathlib import Path
import shutil
import re
from urllib.request import urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
ZONE = ZoneInfo("America/Denver")
UTC = timezone.utc
LAT, LON = 35.08, -106.65
DATES = ("2026-01-22", "2026-08-12", "2026-12-09", "2026-12-13", "2026-12-15")
GMN = "https://globalmeteornetwork.org/data/traj_summary_data/monthly/"
MDC = "https://iaumdc.astro.sk/downloads/lists_shw_data/streamfulldata.txt"


def solar(day, rising):
    """NOAA fractional-year approximation, standard horizon, nearest minute UTC.
    https://gml.noaa.gov/grad/solcalc/solareqns.PDF
    """
    midnight = datetime(day.year, day.month, day.day, tzinfo=UTC)
    minutes = 720 - 4 * LON
    for _ in range(3):
        g = math.tau / (365 + calendar.isleap(day.year)) * (
            day.timetuple().tm_yday - 1 + (minutes - 720) / 1440)
        eq = 229.18 * (0.000075 + 0.001868*cos(g) - 0.032077*sin(g)
                       - 0.014615*cos(2*g) - 0.040849*sin(2*g))
        dec = (0.006918 - 0.399912*cos(g) + 0.070257*sin(g) - 0.006758*cos(2*g)
               + 0.000907*sin(2*g) - 0.002697*cos(3*g) + 0.00148*sin(3*g))
        angle = degrees(acos(cos(radians(90.833)) / (cos(radians(LAT))*cos(dec))
                             - tan(radians(LAT))*tan(dec)))
        minutes = 720 - 4 * (LON + (angle if rising else -angle)) - eq
    return midnight + timedelta(minutes=round(minutes))


def bounds(day, fixed=False):
    noon = datetime(day.year, day.month, day.day, 12, tzinfo=ZONE).astimezone(UTC)
    if fixed:
        return noon, noon + timedelta(hours=5), noon + timedelta(hours=19)
    return noon, solar(day, False), solar(day + timedelta(days=1), True)


def xyz(lat, lon, height):
    lat, lon = radians(lat), radians(lon)
    e2 = 0.00669438
    n = 6378.137 / math.sqrt(1 - e2*sin(lat)**2)
    return ((n+height)*cos(lat)*cos(lon), (n+height)*cos(lat)*sin(lon),
            (n*(1-e2)+height)*sin(lat))


ME = xyz(LAT, LON, 1.6)
UP = (cos(radians(LAT))*cos(radians(LON)), cos(radians(LAT))*sin(radians(LON)), sin(radians(LAT)))


def above(row):
    # Up is linear along the WGS84 chord. The second-highest of the 29
    # samples is one step from the higher endpoint. Brightness stays in JS.
    def up(point):
        return sum((x-y)*z for x, y, z in zip(point, ME, UP))
    a, b = up(xyz(*row[3:6])), up(xyz(*row[6:9]))
    return 27*max(a, b) + min(a, b) > 0


def fetch(cache, url):
    path = cache / url.rsplit("/", 1)[1]
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(".part")
        with urlopen(url, timeout=120) as src, temp.open("wb") as dst:
            shutil.copyfileobj(src, dst)
            if src.headers.get("Content-Length") and dst.tell() != int(src.headers["Content-Length"]):
                raise ValueError("Incomplete download: " + url)
        temp.replace(path)
    return path


def names(path):
    result = {}
    with path.open(encoding="utf-8", errors="replace") as f:
        for fields in csv.reader((line for line in f if line.startswith('"')), delimiter="|"):
            if len(fields) > 6 and fields[3].strip() and fields[6].strip():
                result.setdefault(fields[3].strip(), fields[6].strip())
    if result.get("GEM") != "Geminids":
        raise ValueError("Unexpected IAU catalog")
    return result


def source_time(path):
    with path.open() as f:
        _, sep, stamp = f.readline().partition("generated on ")
        if not sep or " UTC" not in stamp:
            raise ValueError("Missing GMN generation time in " + str(path))
        instant = datetime.fromisoformat(stamp.split(" UTC")[0])
        return instant if instant.tzinfo else instant.replace(tzinfo=UTC)


def records(paths, day, fixed=False):
    noon, start, end = bounds(day, fixed)
    # Each GMN month is in UTC. Both ends can be on the following UTC day.
    prefixes = tuple(d.isoformat() for d in (start.date(), end.date()))
    rows = {}
    skipped = 0
    if not paths:
        raise ValueError("No source files")
    ordered = sorted(paths, key=source_time)
    if source_time(ordered[-1]) < end:
        raise ValueError("Latest summary predates sunrise for " + str(day))
    for path in ordered:
        header = False
        with path.open(errors="replace") as f:
            for line in f:
                if line.startswith("#") and "Unique trajectory" in line:
                    columns = [c.strip() for c in line.split(";")]
                    header = (len(columns) == 86 and columns[LAT1] == "LatBeg"
                              and columns[DURATION] == "Duration" and columns[PEAK_MAG] == "Peak")
                    if not header:
                        raise ValueError("Unexpected GMN schema in " + str(path))
                if line.startswith("#") or not line.strip():
                    continue
                parts = line.split(";", 3)
                if len(parts) < 4:
                    skipped += 1
                    continue
                stamp = parts[TIME].strip()
                if not stamp.startswith(prefixes):
                    continue
                try:
                    when = datetime.fromisoformat(stamp)
                    if when.tzinfo is None:
                        when = when.replace(tzinfo=UTC)
                    if not start <= when < end:
                        continue
                    col = [c.strip() for c in line.split(";")]
                    if len(col) != 86 or not col[ID]:
                        raise ValueError("Malformed trajectory")
                    row = trim(col, when, noon)
                    if (row[9] <= 0 or abs(row[3]) > 90 or abs(row[6]) > 90
                            or abs(row[4]) > 180 or abs(row[7]) > 180
                            or row[5] < 0 or row[8] < 0):
                        raise ValueError("Invalid timing or position")
                    # Rounding to centiseconds must not place a row at sunrise.
                    row[1] = min(row[1], (end - noon).total_seconds() - 0.01)
                    json.dumps(row, allow_nan=False)
                except (ValueError, OverflowError):
                    skipped += 1
                    continue
                rows[row[0]] = row
        if not header:
            raise ValueError("Missing GMN header in " + str(path))
    if not rows:
        raise ValueError("No valid source observations for " + str(day))
    events = sorted((r for r in rows.values() if above(r)), key=lambda r: r[1])
    print(day, start.astimezone(ZONE).strftime("%H:%M"), end.astimezone(ZONE).strftime("%H:%M"),
          len(rows), "global,", len(events), "above horizon,", skipped, "invalid")
    return dict(date=str(day), start=noon.isoformat(), dusk=int((start-noon).total_seconds()),
                dawn=int((end-noon).total_seconds()), meteors=events)

# Column numbers in the raw file, counting from 0.
ID, TIME, SHOWER = 0, 2, 4
LAT1, LON1, HT1 = 63, 65, 67        # where it lit up
LAT2, LON2, HT2 = 69, 71, 73        # where it went dark
DURATION, PEAK_MAG, PEAK_HT = 75, 76, 77
# Extras for the details panel. These came later, so they go after the first 12 values.
RA_GEO, DEC_GEO = 7, 9              # radiant: the spot in the sky it came from, Earth's pull removed
A, E, INCL, PERI, NODE = 23, 25, 27, 29, 31   # its orbit around the Sun
Q_NEAR, Q_FAR, TISSERAND = 37, 43, 49         # closest and farthest from the Sun; Tisserand vs Jupiter
ELEV = 57                           # how high the radiant stood, = the angle it came in at
V_INIT, V_AVG = 59, 61              # km/s at the top, and on average
MASS_KG, STATIONS, STATION_IDS = 79, 84, 85   # mass is kept in grams


def maybe(text, places):
    """A number, or None if the file left it empty. Extras never cost a meteor its place."""
    try:
        value = float(text)
        return round(value, places) if math.isfinite(value) else None
    except ValueError:
        return None


def grams(text):
    """Mass in grams, to 3 significant figures: the measurement is not finer than that."""
    kg = maybe(text, 12)
    return None if kg is None or kg < 0 else float(f"{kg * 1000:.3g}")

def trim(col, when, noon):
    num = lambda i, places: round(float(col[i]), places)
    code = "" if col[SHOWER] == "..." else col[SHOWER]
    if not re.fullmatch(r"[A-Za-z0-9]{0,12}", code):
        raise ValueError("Invalid shower code")
    return [
        col[ID],
        round((when - noon).total_seconds(), 2),
        code,
        num(LAT1, 4), num(LON1, 4), num(HT1, 2),
        num(LAT2, 4), num(LON2, 4), num(HT2, 2),
        num(DURATION, 2), num(PEAK_MAG, 2), num(PEAK_HT, 2),
        maybe(col[V_INIT], 2), maybe(col[V_AVG], 2), maybe(col[ELEV], 2),
        grams(col[MASS_KG]), int(col[STATIONS]) if col[STATIONS].isdigit() else None, col[STATION_IDS],
        maybe(col[RA_GEO], 3), maybe(col[DEC_GEO], 3),
        maybe(col[A], 4), maybe(col[E], 4), maybe(col[INCL], 3), maybe(col[Q_NEAR], 4),
        maybe(col[Q_FAR], 4), maybe(col[PERI], 3), maybe(col[NODE], 3), maybe(col[TISSERAND], 3),
    ]


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT.parent / "Meteor Replay cache")
    parser.add_argument("--beta1-fixture", type=Path, metavar="FILE",
                        help="Write the original fixed-window test JSON from the beta-1 git tag, then exit")
    parser.add_argument("--output", type=Path, default=ROOT / "nights")
    parser.add_argument("--include-test-nights", action="store_true",
                        help="Add leap day, New Year and DST cases to a separate QA output folder")
    args = parser.parse_args()
    if args.include_test_nights and args.output.resolve() == (ROOT / "nights").resolve():
        parser.error("Use --output with a separate QA folder for test nights")
    if args.beta1_fixture:
        import subprocess
        original = subprocess.check_output(["git", "show", "beta-1:night.js"], cwd=ROOT, text=True)
        rows = [json.loads(line.rstrip(",")) for line in original.splitlines() if line.startswith("[")]
        events = [row for row in rows if 18000 <= row[1] < 68400 and above(row)]
        if len(events) != 6942:
            raise ValueError("Unexpected Beta 1 horizon count")
        write(args.beta1_fixture, dict(date="2026-12-13", start="2026-12-13T19:00:00+00:00",
                                      dusk=18000, dawn=68400, showers={"GEM": "Geminids"}, meteors=events))
        return
    catalog = names(fetch(args.cache, MDC))
    years = {}
    dates = DATES
    if args.include_test_nights:
        dates += ("2024-02-29", "2025-12-31", "2026-03-07", "2026-10-31")
    for key in sorted(dates):
        day = date.fromisoformat(key)
        _, start, end = bounds(day)
        sources = {GMN + dt.strftime("traj_summary_monthly_%Y%m.txt") for dt in (start, end)}
        data = records([fetch(args.cache, url) for url in sorted(sources)], day)
        codes = sorted({row[2] for row in data["meteors"] if row[2]})
        data["showers"] = {c: catalog[c] for c in codes if c in catalog}
        print("Missing shower codes:", set(codes) - catalog.keys())
        write(args.output / (key + ".json"), data)
        years.setdefault(day.year, []).append(key)
    for year, dates in years.items():
        write(args.output / (str(year) + ".json"), dates)
    write(args.output / "years.json", sorted(map(str, years)))


if __name__ == "__main__":
    main()

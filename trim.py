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
import time
import re
from urllib.request import urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
ZONE = ZoneInfo("America/Denver")
UTC = timezone.utc
LAT, LON = 35.08, -106.65
DATES = ("2026-01-22", "2026-08-12", "2026-12-09", "2026-12-13", "2026-12-15")
GMN = "https://globalmeteornetwork.org/data/traj_summary_data/monthly/"
# GMN's monthly trajectory summaries begin with December 2018.
GMN_START = date(2018, 12, 1)
# Photometry checks. GMN cameras saturate well before -10, so a brighter peak is a
# calibration error. Near Albuquerque, station US0009 reported impossible peaks (down to
# -24) from Sep 2021 to Mar 2023. In that window 20% of its trajectories peaked brighter
# than -4, against 0.7% for every other station nearby, so those are set aside rather than
# shown as false fireballs. Found during the 2019-2024 backfill.
IMPLAUSIBLE_PEAK = -10
PHOTOMETRY_FAULTS = (("US0009", date(2021, 9, 1), date(2023, 4, 1), -4),)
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
        for attempt in range(4):  # GMN's server sometimes stalls; retry with backoff
            try:
                with urlopen(url, timeout=120) as src, temp.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
                    if src.headers.get("Content-Length") and dst.tell() != int(src.headers["Content-Length"]):
                        raise ValueError("Incomplete download: " + url)
                break
            except (OSError, ValueError):
                if attempt == 3:
                    raise
                time.sleep(10 * 2 ** attempt)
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


def night_of(when):
    """Albuquerque evening date: local noon to the next local noon."""
    local = when.astimezone(ZONE)
    return local.date() - timedelta(days=local.hour < 12)


def source_month(path):
    match = re.fullmatch(r"traj_summary_monthly_(\d{6})\.txt", path.name)
    return match and match[1]


def check_header(path):
    source_time(path)
    with path.open(errors="replace") as f:
        for line in f:
            if not line.strip():
                continue
            if not line.startswith("#"):
                break
            if "Unique trajectory" in line:
                columns = [c.strip() for c in line.split(";")]
                if (len(columns) == 86 and columns[LAT1] == "LatBeg"
                        and columns[DURATION] == "Duration" and columns[PEAK_MAG] == "Peak"):
                    return
                break
    raise ValueError("Unexpected or missing GMN schema in " + str(path))


def collect(paths, days, fixed=False, settle=timedelta(0)):
    """Read each source once and split it into evenings.

    Returns ({day: night or None}, {day: reason}, log). The newest source wins when
    a trajectory ID repeats. A schema change anywhere stops the whole build.
    """
    windows = {day: bounds(day, fixed) for day in days}
    prefixes = {d.date().isoformat() for _, s, e in windows.values() for d in (s, e)}
    if not paths:
        raise ValueError("No source files")
    ordered = sorted(paths, key=source_time)
    generated = {path: source_time(path) for path in ordered}
    rows = {day: {} for day in days}
    where = {}
    log = {}
    count = lambda reason: log.__setitem__(reason, log.get(reason, 0) + 1)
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
                    count("short line")
                    continue
                stamp = parts[TIME].strip()
                if stamp[:10] not in prefixes:
                    continue
                try:
                    when = datetime.fromisoformat(stamp)
                except ValueError:
                    count("bad time")
                    continue
                if when.tzinfo is None:
                    when = when.replace(tzinfo=UTC)
                day = night_of(when)
                if day not in windows:
                    continue
                noon, start, end = windows[day]
                if not start <= when < end:
                    continue
                try:
                    col = [c.strip() for c in line.split(";")]
                    if len(col) != 86 or not col[ID]:
                        raise ValueError("malformed trajectory")
                    row = trim(col, when, noon)
                    if (row[9] <= 0 or abs(row[3]) > 90 or abs(row[6]) > 90
                            or abs(row[4]) > 180 or abs(row[7]) > 180
                            or row[5] < 0 or row[8] < 0):
                        raise ValueError("invalid timing or position")
                    stations = set(col[STATION_IDS].split(","))
                    if row[10] < IMPLAUSIBLE_PEAK or any(
                            station in stations and first <= when.date() < until and row[10] < limit
                            for station, first, until, limit in PHOTOMETRY_FAULTS):
                        raise ValueError("implausible magnitude")
                    # Rounding to centiseconds must not place a row at sunrise.
                    row[1] = min(row[1], (end - noon).total_seconds() - 0.01)
                    json.dumps(row, allow_nan=False)
                except (ValueError, OverflowError) as error:
                    text = str(error).lower()
                    count(text if text in ("malformed trajectory", "invalid timing or position",
                                           "invalid shower code", "implausible magnitude")
                          else "unreadable number")
                    continue
                previous = where.get(row[0])
                if previous is not None:
                    old = rows[previous].pop(row[0])
                    count("revised" if old != row else "repeated")
                rows[day][row[0]] = row
                where[row[0]] = day
        if not header:
            raise ValueError("Missing GMN header in " + str(path))
    nights, failed = {}, {}
    for day, (noon, start, end) in windows.items():
        months = {start.strftime("%Y%m"), end.strftime("%Y%m")}
        named = [p for p in ordered if source_month(p)]
        relevant = [p for p in named if source_month(p) in months] if named else ordered
        if named and {source_month(p) for p in relevant} != months:
            failed[day] = "missing source month"
        elif max(generated[p] for p in relevant) < end + settle:
            failed[day] = "Latest summary predates sunrise for " + str(day)
        elif not rows[day]:
            failed[day] = "No valid source observations for " + str(day)
        else:
            events = sorted((r for r in rows[day].values() if above(r)), key=lambda r: r[1])
            nights[day] = dict(date=str(day), start=noon.isoformat(),
                               dusk=int((start-noon).total_seconds()),
                               dawn=int((end-noon).total_seconds()), meteors=events)
            log.setdefault("global", {})[str(day)] = len(rows[day])
    return nights, failed, log


def records(paths, day, fixed=False):
    nights, failed, log = collect(paths, [day], fixed)
    if day in failed:
        raise ValueError(failed[day])
    data = nights[day]
    print(day, log["global"][str(day)], "global,", len(data["meteors"]), "above horizon")
    return data


# ---------- What a person in Albuquerque could see (mirrors sky.js) ----------
STEPS, FAINTEST = 28, 5.5


def look(point):
    d = [x - y for x, y in zip(point, ME)]
    km = math.sqrt(sum(v*v for v in d))
    return degrees(math.asin(sum(v*u for v, u in zip(d, UP)) / km)), km


def airmass(altitude):
    return 1 / (sin(radians(altitude)) + 0.50572 * (altitude + 6.07995) ** -1.6364)


def visible_mag(row):
    """Brightest apparent magnitude along the path, or None if the viewer drops it."""
    la1, lo1, h1, la2, lo2, h2, peak_mag, peak_ht = row[3:9] + row[10:12]
    a, b = xyz(la1, lo1, h1), xyz(la2, lo2, h2)
    peak_at = max(0, min(1, (h1 - peak_ht) / ((h1 - h2) or 1)))
    mags = []
    for i in range(STEPS + 1):
        s = i / STEPS
        altitude, km = look([v + (w - v) * s for v, w in zip(a, b)])
        if altitude <= 0:
            continue
        drop = max(1.5, 4 - peak_mag)
        x = (peak_at - s) / peak_at if s < peak_at else (s - peak_at) / ((1 - peak_at) or 1)
        mags.append(peak_mag + drop * x * x + 5 * math.log10(km / 100) + 0.2 * airmass(altitude))
    if len(mags) < 2 or min(mags) > FAINTEST:
        return None
    return min(mags)


# A night gets a fireball marker when its brightest meteor, as seen from Albuquerque,
# reaches this apparent magnitude. About one night a month in 2025 and 2026.
FIREBALL = -4.5


def summary(data, candidates=None):
    visible = [(m, row) for row in data["meteors"] for m in [visible_mag(row)] if m is not None]
    if candidates is not None:
        collect_featured(data, visible, candidates)
    seen = [(m, row[1]) for m, row in visible]
    noon = datetime.fromisoformat(data["start"])
    local = lambda seconds: (noon + timedelta(seconds=seconds)).astimezone(ZONE)
    night = dict(meteors=len(seen), brightest=round(min(seen)[0], 1) if seen else None,
                 sunset=local(data["dusk"]).strftime("%H:%M"),
                 sunrise=local(data["dawn"]).strftime("%H:%M"))
    if seen and night["brightest"] <= FIREBALL:
        at = local(min(seen)[1])
        night["fireball"] = f"{at.hour % 12 or 12}:{at:%M:%S} {'AM' if at.hour < 12 else 'PM'}"
    return night


# Shower peaks, worked out for any year. Each shower peaks when the Sun reaches the same
# solar longitude (J2000) every year. Values from the IMO Working List of Visual Meteor
# Showers (https://www.imo.net/resources/calendar/). The peak is shown on the evening
# before the sunrise closest to it, like a "morning of maximum" in observing guides.
SHOWER_PEAKS = (
    ("Quadrantids", 283.15), ("Lyrids", 32.32), ("Eta Aquariids", 45.5),
    ("Southern Delta Aquariids", 127.0), ("Perseids", 140.0), ("Draconids", 195.4),
    ("Orionids", 208.0), ("Leonids", 235.27), ("Geminids", 262.2), ("Ursids", 270.7),
)


def solar_longitude(t):
    """Apparent solar longitude in degrees, referred to J2000 (Meeus, ch. 25; ~0.01 deg)."""
    T = (t.timestamp() / 86400 + 2440587.5 - 2451545) / 36525
    M = radians(357.52911 + 35999.05029*T - 0.0001537*T*T)
    C = ((1.914602 - 0.004817*T - 0.000014*T*T) * sin(M) + (0.019993 - 0.000101*T) * sin(2*M)
         + 0.000289 * sin(3*M))
    true = 280.46646 + 36000.76983*T + 0.0003032*T*T + C
    apparent = true - 0.00569 - 0.00478 * sin(radians(125.04 - 1934.136*T))
    return (apparent - 1.397*T) % 360          # precession back to J2000


def peak_instant(year, longitude):
    ahead = lambda t: (solar_longitude(t) - longitude + 180) % 360 - 180 < 0
    t = datetime(year, 1, 1, tzinfo=UTC)
    while not (ahead(t) and not ahead(t + timedelta(days=1))):
        t += timedelta(days=1)
    lo, hi = t, t + timedelta(days=1)
    while hi - lo > timedelta(seconds=30):
        mid = lo + (hi - lo) / 2
        lo, hi = (mid, hi) if ahead(mid) else (lo, mid)
    return lo


def peak_evening(instant):
    day = night_of(instant)
    return min((day - timedelta(days=1), day, day + timedelta(days=1)),
               key=lambda d: abs(bounds(d)[2] - instant))


def peaks(year):
    found = {}
    for name, longitude in SHOWER_PEAKS:
        evening = peak_evening(peak_instant(year, longitude))
        # No marker before GMN data begins: there is nothing to replay.
        if evening.year == year and evening >= GMN_START:
            found[str(evening)] = name
    return dict(sorted(found.items()))


# Optional editorial overrides. Exclude evening keys, or pin a qualifying
# shower evening / fireball trajectory ID. Pins still obey spacing and caps.
FEATURED_EXCLUDE = set()
FEATURED_SHOWERS = set()
FEATURED_FIREBALLS = {}  # award key -> GMN trajectory ID


def sky_span(row):
    """Angular separation of the first and last above-horizon samples."""
    a, b = xyz(*row[3:6]), xyz(*row[6:9])
    rays = []
    for i in range(STEPS + 1):
        ray = [v + (w-v)*(i/STEPS) - origin for v, w, origin in zip(a, b, ME)]
        if sum(v*u for v, u in zip(ray, UP)) > 0:
            rays.append(ray)
    first, last = rays[0], rays[-1]
    cosine = sum(x*y for x, y in zip(first, last)) / (math.hypot(*first)*math.hypot(*last))
    return degrees(acos(max(-1, min(1, cosine))))


def collect_featured(data, visible, candidates):
    streams = {}
    for mag, row in visible:
        if row[2]:
            streams[row[2]] = streams.get(row[2], 0) + 1
        if mag <= FIREBALL:
            at = (datetime.fromisoformat(data["start"]) + timedelta(seconds=row[1])).astimezone(ZONE)
            candidates.append(dict(date=data["date"], id=row[0], mag=mag,
                                   time=f"{at.hour % 12 or 12}:{at:%M:%S} {'AM' if at.hour < 12 else 'PM'}",
                                   seconds=row[9], degrees=sky_span(row)))
    if len(visible) >= 500 and streams:
        code = min(streams, key=lambda c: (-streams[c], c))
        if streams[code] * 4 >= len(visible) and code in data["showers"]:
            candidates.append(dict(date=data["date"], code=code, name=data["showers"][code],
                                   count=len(visible), matched=streams[code]))


def featured_picks(candidates, exclude=None, pinned_showers=None, pinned_fires=None):
    exclude = FEATURED_EXCLUDE if exclude is None else exclude
    pinned_showers = FEATURED_SHOWERS if pinned_showers is None else pinned_showers
    pinned_fires = FEATURED_FIREBALLS if pinned_fires is None else pinned_fires
    picks, winners, fires = [], {}, []

    def free(candidate):
        day = date.fromisoformat(candidate["date"])
        return all(abs((day - date.fromisoformat(p["date"])).days) > 1 for p in picks)

    for c in candidates:
        if c["date"] in exclude:
            continue
        if "code" in c:
            key = (c["date"] not in pinned_showers, -c["count"], c["date"])
            if c["code"] not in winners or key < winners[c["code"]][0]:
                winners[c["code"]] = (key, c)
        elif c["mag"] <= FIREBALL:
            fires.append(c)
    for _, c in sorted(winners.values(), key=lambda pair: pair[0]):
        if free(c):
            picks.append(c)
        if len(picks) == 6:
            break
    if not set(pinned_showers).issubset({p["date"] for p in picks}):
        raise ValueError("Missing or conflicting featured shower override")
    awards = [
        ("brightest", lambda f: f["mag"] <= -6, lambda f: -f["mag"]),
        ("longest", lambda f: f["seconds"] >= 3, lambda f: f["seconds"]),
        ("widest", lambda f: f["degrees"] >= 30, lambda f: f["degrees"]),
        ("combined", lambda f: f["seconds"] >= 2 and f["degrees"] >= 30,
         lambda f: f["seconds"] * f["degrees"]),
    ]
    for award, qualifies, score in awards:
        choices = [f for f in fires if free(f) and qualifies(f) and
                   (award not in pinned_fires or pinned_fires[award] == f["id"])]
        if choices:
            f = min(choices, key=lambda f: (-score(f), f["mag"], f["date"], f["id"]))
            picks.append(dict(f, award=award, degrees=round(f["degrees"], 2), mag=round(f["mag"], 1)))
    if not set(pinned_fires).issubset({p.get("award") for p in picks}):
        raise ValueError("Missing or conflicting featured fireball override")
    return picks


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
    """Replace a file only once the new text is complete, and only if it changed."""
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, separators=(",", ":"), allow_nan=False) + "\n"
    if path.exists() and path.read_text() == text:
        return
    temp = path.with_name(path.name + ".part")
    temp.write_text(text)
    temp.replace(path)


def evenings(year, now):
    """Every evening of a year whose sunrise has passed by at least SETTLE."""
    day = max(date(year, 1, 1), GMN_START)
    while day.year == year and bounds(day)[2] + SETTLE <= now:
        yield day
        day += timedelta(days=1)


# GMN keeps solving trajectories for a while after each night. Wait this long
# after sunrise before a night counts as complete.
SETTLE = timedelta(hours=24)


def write_indexes(folder):
    """Rebuild each year's index from the night files actually present."""
    years, candidates = {}, []
    for path in sorted(folder.glob("????-??-??.json")):
        data = json.loads(path.read_text())
        years.setdefault(path.stem[:4], {})[path.stem] = summary(data, candidates)
    picks = featured_picks(candidates)
    for year, nights in years.items():
        write(folder / (year + ".json"), dict(nights=nights, peaks=peaks(int(year))))
    write(folder / "years.json", sorted(years))
    write(folder / "featured.json", picks)
    return years


def months_needed(days):
    """The GMN months whose monthly summaries cover these evenings."""
    return sorted({dt.strftime("%Y%m") for d in days for dt in bounds(d)[1:]})


def build(days, sources, output, catalog, allow_drops=False, log=print):
    """Write every evening in days.

    sources is {"YYYYMM": path} for GMN monthly summaries, read one calendar month of
    evenings at a time from the one or two months it needs; or {day: [paths]} for
    other GMN summaries (such as daily files), read one evening at a time.
    Returns ({day: "new" | "revised" | "same"}, {day: reason kept or skipped}).
    """
    # Check every source before writing anything, so a changed file stops the build cleanly.
    files = {p for v in sources.values() for p in (v if isinstance(v, list) else [v])}
    for path in files:
        check_header(path)
    monthly = all(isinstance(k, str) for k in sources)
    batches = {}
    for day in days:
        batches.setdefault((day.year, day.month) if monthly else day, []).append(day)
    failures, totals, written = {}, {}, {}
    for key in sorted(batches):
        group = sorted(batches[key])
        paths = [sources[m] for m in months_needed(group)] if monthly else sources[key]
        nights, failed, counts = collect(paths, group, settle=SETTLE)
        failures.update(failed)
        for reason, n in counts.items():
            if reason != "global":
                totals[reason] = totals.get(reason, 0) + n
        for day, data in sorted(nights.items()):
            codes = sorted({row[2] for row in data["meteors"] if row[2]})
            data["showers"] = {c: catalog[c] for c in codes if c in catalog}
            missing = set(codes) - catalog.keys()
            log(day, counts["global"][str(day)], "global,", len(data["meteors"]), "above horizon",
                "· unnamed showers " + " ".join(sorted(missing)) if missing else "")
            target = output / (str(day) + ".json")
            before = target.read_text() if target.exists() else None
            if before is not None and not allow_drops:
                count = len(json.loads(before)["meteors"])
                if count >= 20 and len(data["meteors"]) < count / 2:
                    failures[day] = f"source now has {len(data['meteors'])} rows, file has {count}"
                    continue
            write(target, data)
            written[day] = "new" if before is None else "same" if target.read_text() == before else "revised"
    log("Rows set aside:", totals or "none")
    return written, failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT.parent / "Meteor Replay cache")
    parser.add_argument("--beta1-fixture", type=Path, metavar="FILE",
                        help="Write the original fixed-window test JSON from the beta-1 git tag, then exit")
    parser.add_argument("--output", type=Path, default=ROOT / "nights")
    parser.add_argument("--year", type=int, action="append", default=[],
                        help="Build every complete evening of this year (repeatable). "
                             "Default: every year already built, plus the current year")
    parser.add_argument("--allow-drops", action="store_true",
                        help="Replace a night even if the new source has under half its meteors")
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
    days = {date.fromisoformat(key) for key in DATES}
    if args.include_test_nights:
        days |= {date.fromisoformat(k) for k in ("2024-02-29", "2025-12-31", "2026-03-07", "2026-10-31")}
    now = datetime.now(UTC)
    # With no --year, refresh every year already built plus the current one.
    listed = args.output / "years.json"
    built = set(map(int, json.loads(listed.read_text()))) if listed.exists() else set()
    for year in args.year or sorted(built | {now.astimezone(ZONE).year}):
        days |= set(evenings(year, now))
    needs = months_needed(days)
    sources = {m: fetch(args.cache, GMN + "traj_summary_monthly_" + m + ".txt") for m in needs}
    written, failures = build(days, sources, args.output, catalog, args.allow_drops)
    for day, reason in sorted(failures.items()):
        print("KEPT EXISTING FILE, NOT REBUILT:", day, reason)
    years = write_indexes(args.output)
    print("Indexed:", {y: len(n) for y, n in years.items()})


if __name__ == "__main__":
    main()

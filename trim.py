"""Trim raw Global Meteor Network files down to what the sky view needs.

Run:  python3 trim.py
In:   raw/traj_summary_*.txt   (86 columns per meteor, one meteor per line)
Out:  night.js                 (28 values per meteor, one night, whole planet)

Raw files: https://globalmeteornetwork.org/data/traj_summary_data/daily/
Data credit: Global Meteor Network, CC BY 4.0
"""
import glob
import json
from datetime import datetime, timezone

# One "night" = local noon to local noon in Albuquerque (UTC-7).
START = datetime(2026, 12, 13, 19, tzinfo=timezone.utc)
END = datetime(2026, 12, 14, 19, tzinfo=timezone.utc)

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
        return round(float(text), places)
    except ValueError:
        return None


def grams(text):
    """Mass in grams, to 3 significant figures: the measurement is not finer than that."""
    kg = maybe(text, 12)
    return None if kg is None else float(f"{kg * 1000:.3g}")

meteors = {}                        # keyed by ID, so duplicates collapse
skipped = 0
for path in sorted(glob.glob("raw/traj_summary_*.txt")):
    for line in open(path, errors="replace"):
        if line.startswith("#") or ";" not in line:
            continue                # header or blank line
        col = [c.strip() for c in line.split(";")]
        when = datetime.fromisoformat(col[TIME]).replace(tzinfo=timezone.utc)
        if not START <= when < END:
            continue
        try:
            num = lambda i, places: round(float(col[i]), places)
            meteors[col[ID]] = [
                col[ID],
                round((when - START).total_seconds(), 2),
                "" if col[SHOWER] == "..." else col[SHOWER],   # "" = sporadic
                num(LAT1, 4), num(LON1, 4), num(HT1, 2),
                num(LAT2, 4), num(LON2, 4), num(HT2, 2),
                num(DURATION, 2), num(PEAK_MAG, 2), num(PEAK_HT, 2),
                maybe(col[V_INIT], 2), maybe(col[V_AVG], 2), maybe(col[ELEV], 2),
                grams(col[MASS_KG]), int(col[STATIONS]), col[STATION_IDS],
                maybe(col[RA_GEO], 3), maybe(col[DEC_GEO], 3),
                maybe(col[A], 4), maybe(col[E], 4), maybe(col[INCL], 3), maybe(col[Q_NEAR], 4),
                maybe(col[Q_FAR], 4), maybe(col[PERI], 3), maybe(col[NODE], 3), maybe(col[TISSERAND], 3),
            ]
        except ValueError:          # a missing value: leave the meteor out
            skipped += 1

rows = sorted(meteors.values(), key=lambda m: m[1])
with open("night.js", "w") as f:
    f.write(f'const NIGHT = {{start: "{START.isoformat()}", meteors: [\n')
    f.write(",\n".join(json.dumps(r, separators=(",", ":")) for r in rows))
    f.write("\n]};\n")
print(f"{len(rows)} meteors kept, {skipped} skipped for missing values")

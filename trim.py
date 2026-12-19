"""Trim raw Global Meteor Network files down to what the sky view needs.

Run:  python3 trim.py
In:   raw/traj_summary_*.txt   (86 columns per meteor, one meteor per line)
Out:  night.js                 (12 values per meteor, one night, whole planet)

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
            ]
        except ValueError:          # a missing value: leave the meteor out
            skipped += 1

rows = sorted(meteors.values(), key=lambda m: m[1])
with open("night.js", "w") as f:
    f.write(f'const NIGHT = {{start: "{START.isoformat()}", meteors: [\n')
    f.write(",\n".join(json.dumps(r, separators=(",", ":")) for r in rows))
    f.write("\n]};\n")
print(f"{len(rows)} meteors kept, {skipped} skipped for missing values")

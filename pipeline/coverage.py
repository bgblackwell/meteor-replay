"""How many meteors a person could see from each place on Earth on one evening, for the map.

Cells are one degree apart from 60°N to 60°S and 180°W to 179°E, at sea level. A cell
counts the meteors the viewer would show there (global-night.js's night, less those
sky.js finds fainter than 5.5): from that cell's sunset to its next sunrise, on the
evening's date by the cell's nautical time zone (longitude / 15, rounded).

The file is gzip of 43,560 little-endian unsigned 16-bit counts, north to south and then
west to east, followed by 43,560 bytes in the same order: the brightest fireball's
apparent magnitude times -10, or 0 where none reached -4.5 (trim.FIREBALL).

coverage.js does the counting in node or macOS's own engine. Pure Python is far too slow.
"""
from array import array
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

import adapter

HERE = Path(__file__).resolve().parent
NORTH, WEST, ROWS, COLUMNS = 60, -180, 121, 360
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def grids(evenings, tiles):
    """{evening: file body}. tiles is global_tiles.collect()'s answer and should hold the
    evenings before and after too, which places near the date line need."""
    meteors = [[(when - EPOCH).total_seconds() * 1000] + row[3:9] + row[10:12]
               for found in tiles.values() for when, row in found.values()]
    with tempfile.TemporaryDirectory() as folder:
        asked, script = Path(folder) / "input.json", Path(folder) / "run.js"
        asked.write_text(json.dumps(dict(evenings=[str(e) for e in evenings], meteors=meteors)))
        script.write_text(f"const ARGS = {json.dumps([str(asked)])};\n" + (HERE / "coverage.js").read_text())
        out = subprocess.run([adapter.engine(), str(script)], capture_output=True, text=True)
    lines = out.stdout.splitlines()
    if out.returncode or len(lines) != len(evenings):
        raise RuntimeError(out.stderr or out.stdout[-2000:])
    found = {}
    for evening, line in zip(evenings, lines):
        day, counts, fireballs = json.loads(line)
        if day != str(evening) or len(counts) != ROWS * COLUMNS or len(fireballs) != ROWS * COLUMNS:
            raise RuntimeError("Coverage is out of order")
        counts = array("H", counts)
        if sys.byteorder == "big":
            counts.byteswap()
        found[evening] = counts.tobytes() + bytes(fireballs)
    return found


def read(body):
    """(counts, fireballs) from an unpacked file."""
    counts = array("H", body[:2 * ROWS * COLUMNS])
    if sys.byteorder == "big":
        counts.byteswap()
    return counts, body[2 * ROWS * COLUMNS:]

"""Tests for the coverage grid against global-night.js. Standard library only.

    python3 -B -m unittest pipeline/test_coverage.py
"""
from datetime import date
import gzip
import math
from pathlib import Path
import random
import sys
import unittest

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import adapter  # noqa: E402
import coverage  # noqa: E402
import global_tiles  # noqa: E402
import test_global  # noqa: E402
import trim  # noqa: E402


def cell(evening, lat, lon):
    hours = int((lon / 15 + 0.5) // 1)
    zone = "Etc/GMT" + ("" if not hours else f"{-hours:+d}")
    return dict(date=str(evening), lat=lat, lon=lon, heightKm=0, timeZone=zone, name="Cell")


def up_at(lat, lon):
    lat, lon = math.radians(lat), math.radians(lon)
    return math.cos(lat) * math.cos(lon), math.cos(lat) * math.sin(lon), math.sin(lat)


class Coverage(unittest.TestCase):
    def test_cells_equal_the_adapter(self):
        keep = trim.ME, trim.UP
        self.addCleanup(lambda: [setattr(trim, k, v) for k, v in zip(("ME", "UP"), keep)])
        test_global.GlobalNights.setUpClass()
        self.addCleanup(test_global.GlobalNights.tearDownClass)
        tiles, rng = test_global.GlobalNights.tiles, random.Random(3)
        cells = [(lat, lon) for lat in (60, 35, 0, -34, -60) for lon in (-180, -179, -107, 0, 151, 172, 179)]
        cells += [(rng.randint(-60, 60), rng.randint(-180, 179)) for _ in range(60)]
        for evening in (date(2022, 11, 30), date(2022, 12, 1)):
            index = global_tiles.unpack(tiles / str(evening) / "index.json.gz")
            body = gzip.decompress((tiles / str(evening) / f"coverage.{index['coverage']}.gz").read_bytes())
            self.assertEqual(global_tiles.digest(body), index["coverage"])
            counts, fireballs = coverage.read(body)
            self.assertEqual((len(counts), len(fireballs)), (121 * 360, 121 * 360))
            browser, *answers = adapter.load([{"coverage": str(evening)}] + [cell(evening, *c) for c in cells], tiles)
            self.assertEqual(browser["coverage"], dict(counts=list(counts), fireballs=list(fireballs)))
            wrong = []
            for (lat, lon), answer in zip(cells, answers):
                trim.ME = trim.xyz(lat, lon, 0)
                trim.UP = up_at(lat, lon)
                seen = [m for m in map(trim.visible_mag, answer["night"]["meteors"]) if m is not None]
                k = (60 - lat) * 360 + lon + 180
                brightest = min(seen, default=0)
                expected = len(seen), round(-10 * brightest) if brightest <= trim.FIREBALL else 0
                if (counts[k], fireballs[k]) != expected:
                    wrong.append((lat, lon, counts[k], fireballs[k], expected))
            self.assertEqual(wrong, [])
            self.assertGreater(max(counts), 10)
            self.assertGreater(max(fireballs), 45)

        codes = [a.get("code") for a in adapter.load([{"coverage": d} for d in ("2022-11-27", "2022-12-09")], tiles)]
        self.assertEqual(codes, ["NOT_BUILT", "NOT_BUILT"])          # an edge evening, and none


if __name__ == "__main__":
    unittest.main()

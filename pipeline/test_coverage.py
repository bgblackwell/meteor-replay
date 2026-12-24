"""Tests for the coverage grid against global-night.js. Standard library only.

    python3 -B -m unittest pipeline/test_coverage.py
"""
from datetime import date, datetime, timedelta
import gzip
import json
import math
from pathlib import Path
import random
import shutil
import sys
import tempfile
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


def grid_of(tiles, evening):
    """(index, counts, fireballs) of the new file, checked against its name."""
    index = global_tiles.unpack(tiles / str(evening) / "index.json.gz")
    body = gzip.decompress((tiles / str(evening) / f"grid.{index['grid']['hash']}.gz").read_bytes())
    assert global_tiles.digest(body) == index["grid"]["hash"]
    return (index, *coverage.read(body))


class Coverage(unittest.TestCase):
    def differences(self, tiles, evening, cells):
        """Cells whose count or fireball is not what the adapter and trim.visible_mag give."""
        keep = trim.ME, trim.UP
        _, counts, fireballs = grid_of(tiles, evening)
        answers, wrong = adapter.load([cell(evening, *c) for c in cells], tiles), []
        for (lat, lon), answer in zip(cells, answers):
            trim.ME, trim.UP = trim.xyz(lat, lon, 0), up_at(lat, lon)
            seen = [m for m in map(trim.visible_mag, answer["night"]["meteors"]) if m is not None]
            k = (65 - lat) * 360 + lon + 180
            brightest = min(seen, default=0)
            expected = len(seen), round(-10 * brightest) if brightest <= trim.FIREBALL else 0
            if (counts[k], fireballs[k]) != expected:
                wrong.append((lat, lon, counts[k], fireballs[k], expected))
        trim.ME, trim.UP = keep
        return wrong

    def test_midsummer_at_the_north_edge(self):
        with tempfile.TemporaryDirectory() as folder:
            rng, rows = random.Random(5), []
            for n in range(4000):
                when = datetime(2022, 6, 19, 12, tzinfo=test_global.UTC) + timedelta(seconds=rng.randrange(4 * 86400))
                rows.append(test_global.line(f"{when:%Y%m%d%H%M%S}_{n:05d}", when, round(rng.uniform(58, 70), 4),
                                             round(rng.uniform(-180, 180), 4), round(rng.uniform(-7, 2), 2)))
            sources = {"202206": test_global.summary(folder, "202206", "2022-07-10 00:00:00", rows)}
            # Nights at the edge can run into the next evening, so one more is built than compared.
            evenings, tiles = [date(2022, 6, 20), date(2022, 6, 21), date(2022, 6, 22)], Path(folder) / "tiles"
            global_tiles.build(evenings, sources, tiles, {}, log=lambda *a: None)
            cells = [(lat, lon) for lat in (65, 64, 62, 60) for lon in range(-180, 180, 24)]
            for evening in evenings[:2]:
                self.assertEqual(self.differences(tiles, evening, cells), [])
                _, counts, _ = grid_of(tiles, evening)
                self.assertGreater(sum(counts[:360]), 100)            # 65°N has a night, two hours long

    def test_old_and_new_files(self):
        test_global.GlobalNights.setUpClass()
        self.addCleanup(test_global.GlobalNights.tearDownClass)
        with tempfile.TemporaryDirectory() as folder:
            tiles, evening = Path(folder) / "tiles", "2022-11-30"
            shutil.copytree(test_global.GlobalNights.tiles, tiles)
            index, counts, fireballs = grid_of(tiles, evening)
            old = gzip.decompress((tiles / evening / f"coverage.{index['coverage']}.gz").read_bytes())
            self.assertEqual((len(old), global_tiles.digest(old)), (3 * 121 * 360, index["coverage"]))
            self.assertEqual([list(part) for part in coverage.read(old)],
                             [list(counts[5 * 360:]), list(fireballs[5 * 360:])])
            path = tiles / evening / "index.json.gz"

            def answer(**changes):
                path.write_bytes(gzip.compress(json.dumps({**index, **changes}).encode()))
                return adapter.load([{"coverage": evening}], tiles)[0]
            new = answer()["coverage"]
            self.assertEqual({k: v for k, v in new.items() if k not in ("date", "counts", "fireballs")}, coverage.GRID)
            before = answer(grid=None)["coverage"]                    # an evening published before this change
            self.assertEqual({k: v for k, v in before.items() if k not in ("date", "counts", "fireballs")}, coverage.LEGACY)
            self.assertEqual(before["counts"], new["counts"][5 * 360:])
            self.assertEqual(answer(grid=dict(index["grid"], north=66))["code"], "UNAVAILABLE")
            self.assertEqual(answer(grid=dict(index["grid"], rows=121, north=60))["code"], "UNAVAILABLE")

    def test_cells_equal_the_adapter(self):
        test_global.GlobalNights.setUpClass()
        self.addCleanup(test_global.GlobalNights.tearDownClass)
        tiles, rng = test_global.GlobalNights.tiles, random.Random(3)
        cells = [(lat, lon) for lat in (65, 63, 60, 35, 0, -34, -60) for lon in (-180, -179, -107, 0, 151, 172, 179)]
        cells += [(rng.randint(-60, 65), rng.randint(-180, 179)) for _ in range(60)]
        for evening in (date(2022, 11, 29), date(2022, 11, 30)):
            _, counts, fireballs = grid_of(tiles, evening)
            self.assertEqual((len(counts), len(fireballs)), (126 * 360, 126 * 360))
            browser = adapter.load([{"coverage": str(evening)}], tiles)[0]["coverage"]
            self.assertEqual((browser["counts"], browser["fireballs"]), (list(counts), list(fireballs)))
            self.assertEqual(self.differences(tiles, evening, cells), [])
            self.assertGreater(max(counts), 10)
            self.assertGreater(max(fireballs), 45)

        codes = [a.get("code") for a in adapter.load([{"coverage": d} for d in ("2022-11-27", "2022-12-09")], tiles)]
        self.assertEqual(codes, ["NOT_BUILT", "NOT_BUILT"])          # an edge evening, and none


if __name__ == "__main__":
    unittest.main()

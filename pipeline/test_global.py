"""Tests for the global tiles and global-night.js, offline. Standard library only.

    python3 -B -m unittest pipeline/test_global.py

Builds tiles from made-up GMN files covering the whole Earth, then compares the
adapter's nights with the ones trim.py builds for the same places from the same files.
Needs node or macOS (see adapter.py).
"""
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
import random
import sys
import tempfile
import unittest
from unittest import mock
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import adapter  # noqa: E402
import check_global  # noqa: E402
import global_tiles  # noqa: E402
import trim  # noqa: E402

UTC = timezone.utc
HEADER = [""] * 86
HEADER[0], HEADER[63], HEADER[75], HEADER[76] = "# Unique trajectory", "LatBeg", "Duration", "Peak"
CATALOG = {"GEM": "Geminids", "PER": "Perseids"}
# The month boundary is on purpose: these nights read two GMN files.
EVENINGS = [date(2022, 11, 29), date(2022, 11, 30), date(2022, 12, 1)]
BUILT = [date(2022, 11, 28)] + EVENINGS      # far-north nights reach into the evening before
PLACES = [
    ("Albuquerque", 35.08, -106.65, 1.6, "America/Denver"), ("London", 51.51, -0.13, 0.02, "Europe/London"),
    ("Sydney", -33.87, 151.21, 0.02, "Australia/Sydney"), ("Quito", -0.18, -78.47, 2.85, "America/Guayaquil"),
    ("Auckland", -36.85, 174.76, 0.0, "Pacific/Auckland"), ("Honolulu", 21.31, -157.86, 0.0, "Pacific/Honolulu"),
    ("Suva", -18.14, 178.44, 0.0, "Pacific/Fiji"), ("Kathmandu", 27.7, 85.3, 1.4, "Asia/Kathmandu"),
    ("Reykjavik", 64.15, -21.94, 0.0, "Atlantic/Reykjavik"), ("Pago Pago", -14.28, -170.7, 0.0, "Pacific/Pago_Pago"),
]


def line(key, when, lat, lon, mag=1.0, code="...", stations="AU0001,AU0002", lat2=None, lon2=None):
    cols = ["0.12345"] * 86
    cols[0], cols[2], cols[4] = key, when.replace(tzinfo=None).isoformat(sep=" ", timespec="microseconds"), code
    lat2, lon2 = lat + 0.3 if lat2 is None else lat2, lon + 0.4 if lon2 is None else lon2
    cols[63:75:2] = [str(v) for v in (lat, lon, 105.123, lat2, (lon2 + 180) % 360 - 180, 88.5)]
    cols[75:80] = ["0.51", str(mag), "95.25", "", "1.2345e-05"]
    cols[23], cols[84], cols[85] = "nan", "2", stations
    return ";".join(cols)


def summary(folder, month, generated, lines):
    path = Path(folder) / f"traj_summary_monthly_{month}.txt"
    path.write_text(f"# Summary generated on {generated} UTC\n" + ";".join(HEADER) + "\n" + "\n".join(lines) + "\n")
    return path



# These scenarios were timed around a 24-hour settling period. Pin it so they keep
# testing the same edges; the jobs themselves use trim.SETTLE, shared with the site.
_settle = mock.patch.object(trim, "SETTLE", timedelta(hours=24))
setUpModule, tearDownModule = _settle.start, _settle.stop

class GlobalNights(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temp.name)
        rng = random.Random(7)
        months = {"202211": [], "202212": []}
        first = datetime(2022, 11, 28, tzinfo=UTC)
        for n in range(9000):
            when = first + timedelta(microseconds=rng.randrange(6 * 86400 * 10**6))
            if n % 2:    # half of them near a place, so horizons are well exercised
                _, lat, lon, _, _ = rng.choice(PLACES)
                lat, lon = lat + rng.uniform(-14, 14), (lon + rng.uniform(-25, 25) + 180) % 360 - 180
            else:
                lat, lon = rng.uniform(-85, 85), rng.uniform(-180, 180)
            key = when.strftime("%Y%m%d%H%M%S_") + f"{n:05d}"
            months[when.strftime("%Y%m")].append(line(key, when, round(lat, 5), round(lon, 5),
                                                      round(rng.uniform(-7, 4), 2), rng.choice(("GEM", "PER", "ZZZ", "..."))))
        noon = datetime(2022, 11, 30, 19, tzinfo=UTC)          # Albuquerque's
        cls.at = noon + timedelta(hours=10)
        cls.special = {
            "20221201050000_twice": [("202211", 1.0), ("202212", 0.5)],     # the newer file wins
        }
        near = lambda key, mag, **k: line(key, cls.at, 35.2, -106.5, mag, **k)
        months["202211"].append(near("20221201050000_twice", 1.0))
        months["202212"] += [near("20221201050000_twice", 0.5), near("odd-id", 1.0),
                             near("20221201050000_fault", -5.0, stations="US0009,US0001"),
                             near("20221201050000_other", -5.0), near("20221201050000_toobr", -10.5),
                             near("20221201050000_tie_a", 1.0), near("20221201050000_atieb", 1.0)]
        # A path across the date line, seen from both sides, with exact-tie seconds.
        months["202212"].append(line("20221201100000_dline", datetime(2022, 12, 1, 10, 0, 0, 125000, tzinfo=UTC),
                                     -20.0, 179.9, lat2=-20.1, lon2=180.4))
        cls.sources = {"202211": summary(cls.root, "202211", "2022-12-10 00:00:00", months["202211"]),
                       "202212": summary(cls.root, "202212", "2023-01-10 00:00:00", months["202212"])}
        cls.tiles = cls.root / "tiles"
        global_tiles.build(BUILT, cls.sources, cls.tiles, CATALOG, log=lambda *a: None)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def ask(self, *requests):
        return adapter.load(list(requests), self.tiles)

    def test_matches_trim_everywhere(self):
        keep = trim.LAT, trim.LON, trim.ZONE, trim.ME, trim.UP
        self.addCleanup(lambda: [setattr(trim, k, v) for k, v in zip(("LAT", "LON", "ZONE", "ME", "UP"), keep)])
        for place in PLACES:
            answers = self.ask(*(check_global.request(place, str(e)) for e in EVENINGS))
            check_global.move(place)
            nights, failed, _ = trim.collect(list(self.sources.values()), EVENINGS, settle=trim.SETTLE)
            self.assertFalse(failed)
            for evening, answer in zip(EVENINGS, answers):
                with self.subTest(place=place[0], evening=evening):
                    night, wanted = answer["night"], nights[evening]
                    self.assertGreater(len(wanted["meteors"]), 5)
                    self.assertEqual(sorted(night["meteors"]), sorted(wanted["meteors"]))
                    self.assertEqual([r[1] for r in night["meteors"]], sorted(r[1] for r in night["meteors"]))
                    self.assertEqual([night[k] for k in ("date", "start", "dusk", "dawn")],
                                     [wanted[k] for k in ("date", "start", "dusk", "dawn")])
                    self.assertEqual(night["showers"], CATALOG)

    def test_rules(self):
        night = self.ask(check_global.request(PLACES[0], "2022-11-30"))[0]["night"]
        rows = {r[0]: r for r in night["meteors"]}
        self.assertEqual(rows["20221201050000_twice"][10], 0.5)
        self.assertEqual(rows["20221201050000_twice"][1], 36000)
        self.assertIn("odd-id", rows)
        self.assertIn("20221201050000_other", rows)
        self.assertFalse({"20221201050000_fault", "20221201050000_toobr"} & rows.keys())
        ids = [r[0] for r in night["meteors"]]
        self.assertLess(ids.index("20221201050000_tie_a"), ids.index("20221201050000_atieb"))
        self.assertIsNone(rows["odd-id"][20])

    def test_date_line(self):
        # The same meteor belongs to different local evenings on either side.
        fiji, samoa = self.ask(check_global.request(PLACES[6], "2022-12-01"),
                               check_global.request(("Niue", -19.05, -169.9, 0, "Pacific/Niue"), "2022-11-30"))
        for answer in (fiji, samoa):
            self.assertIn("20221201100000_dline", {r[0] for r in answer["night"]["meteors"]})
        # Clock dates a day away from the Sun's: Apia is UTC+13 and Kiritimati UTC+14.
        for place in (("Apia", -13.83, -171.77, 0, "Pacific/Apia"), ("Kiritimati", 1.87, -157.4, 0, "Pacific/Kiritimati")):
            night = self.ask(check_global.request(place, "2022-11-30"))[0]["night"]
            self.assertEqual(datetime.fromisoformat(night["start"]).astimezone(ZoneInfo(place[4])).isoformat()[:19],
                             "2022-11-30T12:00:00")
            self.assertTrue(17 <= 12 + night["dusk"] / 3600 <= 20, night["dusk"])
            self.assertTrue(28 <= 12 + night["dawn"] / 3600 <= 31, night["dawn"])

    def test_failures(self):
        good = check_global.request(PLACES[0], "2022-11-30")
        cases = [({"date": "2022-02-30"}, "BAD_REQUEST"), ({"lat": 91}, "BAD_REQUEST"), ({"lon": None}, "BAD_REQUEST"),
                 ({"timeZone": "Mars/Base"}, "BAD_REQUEST"), ({"name": " "}, "BAD_REQUEST"),
                 ({"date": "2022-11-20"}, "NOT_BUILT"), ({"date": "2022-12-02"}, "NOT_BUILT"),
                 ({"lat": 78.2, "lon": 15.6, "timeZone": "Arctic/Longyearbyen"}, "NO_SUNSET"),
                 ({"lat": -78, "lon": 0, "timeZone": "UTC"}, "NO_SUNSET")]
        for (change, code), answer in zip(cases, self.ask(*({**good, **change} for change, _ in cases))):
            with self.subTest(change=change):
                self.assertEqual(answer.get("code"), code, answer.get("message"))

    def test_unsettled_and_damaged(self):
        with tempfile.TemporaryDirectory() as folder:
            early = dict(self.sources)
            early["202212"] = summary(folder, "202212", "2022-12-02 01:00:00", ["\n"])
            tiles = Path(folder) / "tiles"
            global_tiles.build([EVENINGS[1]], early, tiles, CATALOG, log=lambda *a: None)
            request = check_global.request(PLACES[0], "2022-11-30")
            self.assertEqual(adapter.load([request], tiles)[0].get("code"), "NOT_SETTLED")
            global_tiles.build([EVENINGS[1]], self.sources, tiles, CATALOG, log=lambda *a: None)
            files = [Path(f) for f in adapter.load([request], tiles)[0]["files"] if "index" not in f]
            wrong = global_tiles.unpack(files[0])
            wrong["count"] += 1
            for body in (b"", files[0].read_bytes()[:-20], global_tiles.pack(wrong)[0]):
                files[0].write_bytes(body)
                self.assertEqual(adapter.load([request], tiles)[0].get("code"), "UNAVAILABLE")

    def test_rebuild_is_identical(self):
        with tempfile.TemporaryDirectory() as folder:
            global_tiles.build(BUILT, self.sources, Path(folder), CATALOG, log=lambda *a: None)
            read = lambda root: {str(p.relative_to(root)): p.read_bytes() for p in Path(root).rglob("*.json.gz")}
            self.assertEqual(read(folder), read(self.tiles))
            # Building one evening must not cut its built neighbours down to edge tiles.
            global_tiles.build([EVENINGS[1]], self.sources, Path(folder), CATALOG, log=lambda *a: None)
            self.assertEqual(read(folder), read(self.tiles))

    def test_names_follow_contents(self):
        """A revision renames only the tiles it changes, and a newer GMN file with the same
        rows changes nothing, so browsers and the uploader can trust the names."""
        with tempfile.TemporaryDirectory() as folder:
            read = lambda root: {str(p.relative_to(root)) for p in Path(root).rglob("*.json.gz")}
            text = self.sources["202212"].read_text()
            sources, tiles = dict(self.sources), Path(folder) / "tiles"
            sources["202212"] = Path(folder) / self.sources["202212"].name
            sources["202212"].write_text(text.replace("2023-01-10", "2023-01-11"))
            global_tiles.build(BUILT, sources, tiles, CATALOG, log=lambda *a: None)
            for name in read(tiles):
                self.assertEqual((tiles / name).read_bytes(), (self.tiles / name).read_bytes())
            sources["202212"].write_text(text.replace("20221201050000_tie_a", "20221201050000_tie_b"))
            global_tiles.build(BUILT, sources, tiles, CATALOG, log=lambda *a: None)
            self.assertEqual(len(read(tiles) - read(self.tiles)), 1)
            self.assertEqual(len(read(self.tiles) - read(tiles)), 1)


if __name__ == "__main__":
    unittest.main()

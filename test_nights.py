"""Offline regression checks for Albuquerque evening dates and GMN ingestion."""
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import trim


class Nights(unittest.TestCase):
    def test_solar(self):
        # USNO one-day API, 35.08 N 106.65 W. Sunset and next sunrise
        # in local civil time, with the offset for each event separately.
        # https://aa.usno.navy.mil/data/RS_OneDay
        samples = """
2024-02-29 18:02 06:35
2025-12-31 17:05 07:15
2026-01-22 17:25 07:11
2026-03-07 18:08 07:27
2026-06-21 20:24 05:53
2026-08-12 19:58 06:25
2026-10-31 18:13 06:28
2026-12-09 16:55 07:04
2026-12-13 16:56 07:07
2026-12-15 16:56 07:08"""
        for line in samples.strip().splitlines():
            key, setting, rising = line.split()
            day = date.fromisoformat(key)
            noon, dusk, dawn = trim.bounds(day)
            tomorrow = day + timedelta(days=1)
            hours = {"2026-03-07": 23, "2026-10-31": 25}.get(key, 24)
            self.assertEqual(trim.bounds(tomorrow)[0] - noon, timedelta(hours=hours))
            for instant, expected, civil in [(dusk, setting, day), (dawn, rising, tomorrow)]:
                local = instant.astimezone(trim.ZONE)
                self.assertEqual(local.date(), civil)
                h, m = map(int, expected.split(":"))
                self.assertLessEqual(abs((local.hour-h)*60 + local.minute-m), 2, key)

    def test_ingest(self):
        day = date(2025, 12, 31)
        _, start, end = trim.bounds(day)
        header = [""] * 86
        header[0], header[63], header[75], header[76] = "# Unique trajectory", "LatBeg", "Duration", "Peak"

        def row(key, stamp, lat=35, mag=1):
            cols = [""] * 86
            cols[0], cols[2], cols[4] = key, stamp.replace(tzinfo=None).isoformat(), "..."
            cols[63:75:2] = [str(lat), "-106", "96", str(lat), "-106", "89"]
            cols[75:80] = ["0.5", str(mag), "92", "", "nan"]
            return ";".join(cols)

        with TemporaryDirectory() as folder:
            def source(number, *lines):
                path = Path(folder) / str(number)
                path.write_text(f"# Summary generated on 2026-01-0{number} 00:00:00 UTC\n"
                                + ";".join(header) + "\n" + "\n".join(lines))
                return path
            old = source(1, row("a", start), row("b", end - timedelta(milliseconds=1)),
                         row("outside", end), row("bad", start, mag="inf"), row("bad2", start, 91))
            new = source(2, row("a", start, mag=-4))
            data = trim.records([new, old], day)
            a, b = data["meteors"]
            self.assertEqual((a[0], a[1], a[10], a[15]), ("a", data["dusk"], -4, None))
            self.assertEqual(b[0], "b")
            self.assertLess(b[1], data["dawn"])
            self.assertEqual(trim.records([source(3, row("far", start, -70))], day)["meteors"], [])
            for paths in [[], [source(4)], [source(5, row("invalid", start, mag="nan"))]]:
                with self.assertRaises(ValueError):
                    trim.records(paths, day)
            stale = source(7, row("a", start))
            stale.write_text(stale.read_text().replace("2026-01-07", "2026-01-01"))
            with self.assertRaisesRegex(ValueError, "predates sunrise"):
                trim.records([stale], day)
            header[75] = "changed"
            with self.assertRaises(ValueError):
                trim.records([source(6, row("a", start))], day)

    def test_visible_counts_match_viewer(self):
        # Counts the browser shows for these nights (Stage A review, 2026-12-21).
        folder = Path(__file__).resolve().parent / "nights"
        index = __import__("json").loads((folder / "2026.json").read_text())
        expected = {"2026-01-22": (63, -1.2), "2026-08-12": (534, -2.2), "2026-12-09": (1093, -5.0),
                    "2026-12-13": (5449, -4.4), "2026-12-15": (783, -6.4)}
        for key, (count, brightest) in expected.items():
            data = __import__("json").loads((folder / (key + ".json")).read_text())
            self.assertEqual(trim.summary(data)["meteors"], count, key)
            self.assertEqual((index["nights"][key]["meteors"], index["nights"][key]["brightest"]), (count, brightest), key)

    def test_header_check_skips_blank_lines(self):
        header = [""] * 86
        header[0], header[63], header[75], header[76] = "# Unique trajectory", "LatBeg", "Duration", "Peak"
        with TemporaryDirectory() as folder:
            path = Path(folder) / "traj_summary_monthly_202501.txt"
            path.write_text("# Summary generated on 2025-02-02 00:00:00 UTC\n\n" + ";".join(header) + "\n")
            trim.check_header(path)
            path.write_text(path.read_text().replace("LatBeg", "LatStart"))
            with self.assertRaises(ValueError):
                trim.check_header(path)

    def test_shower_peaks(self):
        from datetime import datetime, timezone
        # Published 2025 predictions (IMO, quoted by Sky & Telescope): Lyrids near
        # 13h UT on April 22, Quadrantids about 15h UT on January 3.
        for longitude, expected in [(32.32, datetime(2025, 4, 22, 13, tzinfo=timezone.utc)),
                                    (283.15, datetime(2025, 1, 3, 15, tzinfo=timezone.utc))]:
            got = trim.peak_instant(2025, longitude)
            self.assertLess(abs((got - expected).total_seconds()), 3600, longitude)
        for year, key, name in [(2025, "2025-08-11", "Perseids"), (2025, "2025-12-13", "Geminids"),
                                (2026, "2026-12-13", "Geminids"), (2026, "2026-08-12", "Perseids"),
                                (2027, "2027-12-13", "Geminids")]:
            self.assertEqual(trim.peaks(year).get(key), name)

    def test_early_years(self):
        from datetime import datetime, timezone
        later = datetime(2027, 1, 1, tzinfo=timezone.utc)
        self.assertEqual(next(trim.evenings(2018, later)), trim.GMN_START)
        self.assertEqual(trim.peaks(2018), {"2018-12-13": "Geminids", "2018-12-21": "Ursids"})
        import json
        index = json.loads((Path(__file__).resolve().parent / "nights" / "2022.json").read_text())
        # The US0009 fault must not leave impossible magnitudes or false fireballs behind.
        self.assertGreater(min(n["brightest"] for n in index["nights"].values() if n["meteors"]), -6)


if __name__ == "__main__":
    unittest.main()

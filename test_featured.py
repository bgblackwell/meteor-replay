"""Offline editorial selection tests. No network or archive cache needed."""
import unittest
from trim import featured_picks, collect_featured


def fire(day, mag, seconds, span):
    return dict(date=day, id=day, mag=mag, seconds=seconds, degrees=span)


class FeaturedTests(unittest.TestCase):
    def test_stream_thresholds(self):
        for count, matched, expected in [(499, 499, 0), (500, 124, 0), (500, 125, 1)]:
            data = dict(date="2025-05-01", showers={"X": "Example"})
            rows = [(1, [None, 0, "X" if i < matched else ""]) for i in range(count)]
            out = []
            collect_featured(data, rows, out)
            self.assertEqual(len(out), expected)

    def test_one_per_stream_and_spacing(self):
        rows = [dict(date=day, code=code, count=n) for day, code, n in [
            ("2025-12-31", "X", 900), ("2024-12-31", "X", 801),
            ("2026-01-01", "Y", 700), ("2026-01-02", "Z", 600)]]
        self.assertEqual(featured_picks(rows), [rows[0], rows[3]])
        self.assertEqual(featured_picks(rows, pinned_showers={"2024-12-31"})[0], rows[1])
        self.assertEqual(featured_picks(rows, exclude={"2025-12-31"})[0], rows[1])

    def test_award_order_and_fallback(self):
        rows = [fire("2025-01-01", -6, 10, 80), fire("2025-01-02", -5, 8, 60),
                fire("2025-01-03", -4.5, 3, 1), fire("2025-01-05", -5, 1, 50),
                fire("2025-01-07", -5, 2, 30), fire("2025-01-09", -5, 2.5, 31)]
        winners = featured_picks(rows)
        self.assertEqual([p["award"] for p in winners], ["brightest", "longest", "widest", "combined"])
        self.assertEqual([p["id"] for p in winners], [rows[i]["id"] for i in [0, 2, 3, 5]])
        self.assertEqual(winners, featured_picks(rows[::-1]))
        pinned = featured_picks(rows, pinned_fires={"combined": "2025-01-07"})
        self.assertEqual(pinned[-1]["id"], "2025-01-07")
        with self.assertRaises(ValueError):
            featured_picks(rows, pinned_fires={"combined": "missing"})

    def test_no_padding(self):
        self.assertEqual(featured_picks([fire("2025-01-01", -5.99, 1, 29),
                                        fire("2025-01-04", -4.49, 9, 80)]), [])


if __name__ == "__main__":
    unittest.main()

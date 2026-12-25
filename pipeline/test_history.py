"""Tests for the history files against a fake R2. Standard library only.

    python3 -B -m unittest pipeline/test_history.py
"""
from datetime import datetime, timedelta, timezone
import gzip
import json
from pathlib import Path
import sys
import unittest

sys.path[:0] = [str(Path(__file__).resolve().parent)]
import fake_r2  # noqa: E402
import global_tiles  # noqa: E402
import history  # noqa: E402
import r2  # noqa: E402

NOW = datetime(2026, 12, 25, 6, tzinfo=timezone.utc)
IDLE = {"used": {"storage_gb": 0, "writes": 0, "reads": 0}}
CELL = 30 * 360 + 73          # one cell in the middle of a strip


class History(unittest.TestCase):
    def setUp(self):
        self.cloud = fake_r2.FakeR2()
        self.addCleanup(self.cloud.close)
        self.evenings = {}
        for n, day in enumerate(("2026-12-20", "2026-12-21"), 1):
            self.add(day, 300 * n, 40 + n)
        self.add("2026-12-22", 5, 1, settled=False)

    def add(self, day, count, fireball, settled=True):
        data = bytearray(3 * history.CELLS)
        data[2 * CELL:2 * CELL + 2] = count.to_bytes(2, "little")
        data[2 * history.CELLS + CELL] = fireball
        key = global_tiles.digest(bytes(data))
        self.put(f"v1/{day}/grid.{key}.gz", bytes(data))
        self.evenings[day] = dict(grid=key, settled=settled)
        self.put(r2.STATE, json.dumps(dict(evenings=self.evenings, retired={})).encode())

    def put(self, key, data):
        self.cloud.objects[key] = gzip.compress(data), {"ETag": '"x"'}

    def run_at(self, now=NOW, **options):
        self.cloud.log.clear()
        return history.run(self.cloud.bucket, options.pop("usage_now", lambda: IDLE), now=now,
                           log=lambda *a: None, **options)

    def read(self, key):
        return gzip.decompress(self.cloud.objects[key][0])

    def sets(self):
        return {k.split("/")[2] for k in self.cloud.objects if k.startswith(history.FOLDER)} - {"index.json.gz"}

    def test_contents(self):
        index = self.run_at()
        self.assertEqual(json.loads(self.read(history.INDEX)), index)
        self.assertEqual(index["dates"], ["2026-12-20", "2026-12-21"])       # settled evenings only
        strip = self.read(f"{history.FOLDER}{index['rev']}/{CELL // 36}.gz")
        self.assertEqual(len(strip), 108 * 2)
        at = CELL % 36 * 2 * 3
        self.assertEqual(strip[at:at + 6], bytes([300 % 256, 1, 41, 600 % 256, 2, 42]))
        self.assertEqual(sum(strip), sum(strip[at:at + 6]))
        self.assertEqual([k for m, k in self.cloud.log if m == "PUT"][-1], history.INDEX)

    def test_when_it_runs_and_what_it_deletes(self):
        first = self.run_at()["rev"]
        self.assertIsNone(self.run_at(NOW + timedelta(days=1)))              # nothing new
        self.add("2026-12-22", 5, 1)
        self.assertIsNone(self.run_at(NOW + timedelta(hours=3)))             # too soon
        second = self.run_at(NOW + timedelta(days=1))["rev"]
        self.assertEqual(self.sets(), {first, second})                       # open pages still use the first
        self.add("2026-12-23", 5, 1)
        third = self.run_at(NOW + timedelta(days=4))
        self.assertEqual(self.sets(), {second, third["rev"]})
        self.assertEqual([p["rev"] for p in third["old"]], [second])

    def test_nothing_changes_without_room_or_after_a_failure(self):
        with self.assertRaisesRegex(r2.Failed, "free allowance"):
            self.run_at(usage_now=lambda: {"used": {**IDLE["used"], "writes": 499_000}})
        self.assertIsNone(self.run_at(apply=False))
        self.assertEqual(self.sets(), set())
        first = self.run_at()
        self.add("2026-12-22", 5, 1)
        self.cloud.fail = ["*"] * 200
        with self.assertRaises(r2.Failed):
            self.run_at(NOW + timedelta(days=1))
        self.assertEqual(json.loads(self.read(history.INDEX)), first)


if __name__ == "__main__":
    unittest.main()

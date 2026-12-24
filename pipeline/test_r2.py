"""Tests for the R2 uploader against a local stand-in. Standard library only.

    python3 -B -m unittest pipeline/test_r2.py
"""
import copy
from datetime import date, datetime, timedelta, timezone
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import fake_r2  # noqa: E402
import global_tiles  # noqa: E402
import r2  # noqa: E402
import test_global  # noqa: E402

NOW = datetime(2026, 12, 24, 20, tzinfo=timezone.utc)
quiet = lambda *a: None
IDLE = {"used": {"storage_gb": 0, "writes": 0, "reads": 0}}


class R2(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.cloud = fake_r2.FakeR2()
        self.addCleanup(self.cloud.close)
        self.rows = [test_global.line(f"2022113020{m:02d}00_{lat}", datetime(2022, 11, 30, 20, m), lat, -100.0)
                     for lat in (5, 15, 25, 35) for m in range(30)]
        self.tiles = self.build(self.rows)

    def build(self, rows, evenings=(date(2022, 11, 30),), folder="tiles"):
        sources = {"202211": test_global.summary(self.root, "202211", "2022-12-10 00:00:00", rows),
                   "202212": test_global.summary(self.root, "202212", "2023-01-10 00:00:00", [""])}
        global_tiles.build(evenings, sources, self.root / folder, test_global.CATALOG, log=quiet)
        return self.root / folder

    def push(self, now=NOW, **options):
        self.cloud.log.clear()
        return r2.push(self.cloud.bucket, self.tiles, options.pop("apply", True), now=now, log=quiet,
                       usage_now=options.pop("usage_now", lambda: IDLE), **options)

    def puts(self):
        return [key for method, key in self.cloud.log if method == "PUT"]

    def test_signature_matches_amazons_published_example(self):
        # "GET Object" in https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
        sent = r2.signed("GET", "examplebucket.s3.amazonaws.com", "/test.txt", {"range": "bytes=0-9"},
                         hashlib.sha256(b"").hexdigest(), "AKIAIOSFODNN7EXAMPLE",
                         "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
                         datetime(2013, 5, 24, tzinfo=timezone.utc), region="us-east-1")
        self.assertTrue(sent["Authorization"].endswith(
            "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"))

    def test_first_push_then_nothing(self):
        self.push(apply=False)
        self.assertEqual(self.cloud.objects, {})
        self.push()
        keys = self.puts()
        self.assertEqual(len([k for k in keys if "index" not in k and k != r2.STATE]), 4)
        self.assertEqual(keys[-1], r2.STATE)
        last_tile = max(i for i, k in enumerate(keys) if k.startswith("v1/") and "index" not in k)
        self.assertLess(last_tile, min(i for i, k in enumerate(keys) if "index" in k))
        for path in self.tiles.glob("*/*.gz"):
            content, meta = self.cloud.objects["v1/" + str(path.relative_to(self.tiles))]
            self.assertEqual(content, path.read_bytes())
            self.assertEqual(meta["Cache-Control"], r2.BRIEFLY if "index" in path.name else r2.FOREVER)
        self.push()
        self.assertEqual(self.cloud.log, [("GET", r2.STATE)])

    def test_revision_sends_one_tile_and_retires_the_old(self):
        self.push()
        before = set(self.cloud.objects)
        self.build(self.rows[:-1])
        self.push()
        self.assertEqual(len(self.puts()), 3)                       # tile, index, state
        self.assertLessEqual(before, set(self.cloud.objects))       # the old tile stays for cached indexes
        self.push(now=NOW + timedelta(days=6))
        self.assertEqual(self.puts(), [])
        self.push(now=NOW + timedelta(days=7))
        gone = before - set(self.cloud.objects)
        self.assertEqual(len(gone), 1)
        self.assertIn("30_-100.", gone.pop())

    def test_rollback_revives_a_retired_tile(self):
        self.push()
        self.build(self.rows[:-1])
        self.push()
        self.build(self.rows)
        self.push(now=NOW + timedelta(days=1))
        self.push(now=NOW + timedelta(days=30))
        for path in self.tiles.glob("*/*.gz"):
            self.assertIn("v1/" + str(path.relative_to(self.tiles)), self.cloud.objects)

    def test_interrupted_push_leaves_the_old_night_whole(self):
        self.push()
        index = "v1/2022-11-30/index.json.gz"
        old = self.cloud.objects[index]
        self.build(self.rows[:-1])
        tile = next(p for p in self.tiles.glob("*/30_-100.*"))
        self.cloud.fail = ["v1/" + str(tile.relative_to(self.tiles))] * 5
        with self.assertRaises(r2.Failed):
            self.push()
        self.assertEqual(self.cloud.objects[index], old)
        self.cloud.fail = ["v1/" + str(tile.relative_to(self.tiles))]  # one hiccup is retried
        self.push()
        self.assertNotEqual(self.cloud.objects[index], old)

    def test_two_runs_cannot_overwrite_each_other(self):
        self.push()
        self.build(self.rows[:-1])
        real, bucket = r2.read_state, self.cloud.bucket
        state, etag = real(bucket)
        content, meta = self.cloud.objects[r2.STATE]
        self.addCleanup(setattr, r2, "read_state", real)
        r2.read_state = lambda _: (copy.deepcopy(state), etag)
        self.cloud.objects[r2.STATE] = content, {**meta, "ETag": '"changed"'}
        with self.assertRaisesRegex(r2.Failed, "Another run"):
            self.push()

    def test_guards(self):
        self.push()
        self.build(self.rows[:20])
        self.assertIn("2022-11-30", self.push()["held"])
        self.assertEqual(self.puts(), [])
        self.assertFalse(self.push(allow_drops=True)["held"])
        self.build(self.rows)
        with self.assertRaisesRegex(r2.Failed, "max-puts"):
            self.push(max_puts=1)
        self.assertEqual(self.puts(), [])
        next(self.tiles.glob("*/5_*.gz"), next(self.tiles.glob("*/0_*.gz"))).write_bytes(b"x")
        with self.assertRaises(Exception):
            self.push()
        self.cloud.bucket.secret = "WRONG"
        with self.assertRaisesRegex(r2.Failed, "403"):
            self.push()

    def test_edge_evening_never_replaces_a_full_one(self):
        self.push()
        state, _ = r2.read_state(self.cloud.bucket)
        mine = {"2022-11-30": dict(state["evenings"]["2022-11-30"], index="other", edge=True, tiles={})}
        self.assertEqual(r2.plan(state, mine, NOW)["indexes"], [])

    def test_check(self):
        self.push()
        ask = lambda: r2.check(self.cloud.url, "https://meteorreplay.com", "2022-11-30", False, log=quiet)
        self.assertEqual(ask(), [])
        self.cloud.cors = False
        self.assertTrue(any("CORS" in p for p in ask()))
        self.assertTrue(any("cache" in p for p in r2.check(self.cloud.url, "x", "2022-11-30", True, log=quiet)))

    def test_usage(self):
        answer = lambda reads, size: {"data": {"viewer": {"accounts": [{
            "ops": [{"sum": {"requests": reads}, "dimensions": {"actionType": "GetObject"}},
                    {"sum": {"requests": 300}, "dimensions": {"actionType": "PutObject"}},
                    {"sum": {"requests": 9e9}, "dimensions": {"actionType": "DeleteObject"}}],
            "storage": [{"max": {"payloadSize": size, "metadataSize": 0, "objectCount": 9},
                         "dimensions": {"bucketName": "b", "datetime": "x"}}] * 2}]}}}
        now = datetime(2026, 12, 11, tzinfo=timezone.utc)
        calm = r2.usage(answer(1000, 5e6), now)
        self.assertEqual((calm["warnings"], calm["cost"], calm["used"]["writes"]), ([], 0, 300))
        self.assertAlmostEqual(calm["projected"]["reads"], 3100)
        # Warned at half used, or sooner when heading past the whole allowance.
        self.assertEqual(len(r2.usage(answer(5_000_000, 5e6), datetime(2026, 12, 31, tzinfo=timezone.utc))["warnings"]), 1)
        self.assertEqual(len(r2.usage(answer(1000, 5e9), now)["warnings"]), 1)
        self.assertEqual(r2.usage(answer(3_000_000, 5e6), now)["warnings"], [])
        busy = r2.usage(answer(10_000_000, 12e9), now)
        self.assertEqual(len(busy["warnings"]), 2)
        self.assertAlmostEqual(busy["cost"], round(21 * 0.36 + 2 * 0.0185, 2))
        with self.assertRaises(r2.Failed):
            r2.usage({"errors": [{"message": "no access"}]}, now)

    def test_billing_period(self):
        at = lambda *a: datetime(*a, tzinfo=timezone.utc)
        self.assertEqual(r2.period(at(2026, 12, 24, 1), 24), (at(2026, 12, 24), at(2027, 1, 24)))
        self.assertEqual(r2.period(at(2027, 1, 23), 24), (at(2026, 12, 24), at(2027, 1, 24)))
        self.assertEqual(r2.period(at(2027, 3, 5), 31), (at(2027, 2, 28), at(2027, 3, 31)))

    def test_nothing_is_sent_without_room_or_without_a_reading(self):
        def broken():
            raise r2.Failed("no reading")
        with self.assertRaisesRegex(r2.Failed, "no reading"):
            self.push(usage_now=broken)
        for used in ({"writes": 499_995}, {"storage_gb": 5}, {"reads": 5_000_000}):
            with self.assertRaisesRegex(r2.Failed, "free allowance"):
                self.push(usage_now=lambda: {"used": {**IDLE["used"], **used}})
        self.assertEqual(self.cloud.objects, {})

    def test_alert_keeps_one_issue(self):
        calls, issues = [], []
        def gh(*args):
            calls.append(args[1])
            return __import__("json").dumps(issues)
        r2.alert(["half used"], run=gh)
        issues.append({"number": 7, "title": r2.ISSUE})
        r2.alert(["half used"], run=gh)
        r2.alert([], run=gh)
        self.assertEqual(calls, ["list", "create", "list", "list", "close"])


if __name__ == "__main__":
    unittest.main()

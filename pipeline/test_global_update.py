"""Tests for the worldwide update job against a fake GMN and a fake R2. Standard library only.

    python3 -B -m unittest pipeline/test_global_update.py

Needs node or macOS (see adapter.py).
"""
from datetime import date, datetime, timedelta
import gzip
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import adapter  # noqa: E402
import alerts  # noqa: E402
import coverage  # noqa: E402
import fake_r2  # noqa: E402
import global_update  # noqa: E402
import gmn  # noqa: E402
import r2  # noqa: E402
import trim  # noqa: E402
from test_pipeline import NOW, UTC, FakeGMN, during, row  # noqa: E402

HOUR = timedelta(hours=1)
IDLE = {"used": {"storage_gb": 0, "writes": 0, "reads": 0}}
FAR = [("Sydney", -33.9, 151.2, 14), ("London", 51.5, -0.1, 24), ("Suva", -18.1, 178.4, 12)]
OLD = date(2026, 10, 30)



# These scenarios were timed around a 24-hour settling period. Pin it so they keep
# testing the same edges; the jobs themselves use trim.SETTLE, shared with the site.
_settle = mock.patch.object(trim, "SETTLE", timedelta(hours=24))
setUpModule, tearDownModule = _settle.start, _settle.stop

class Updates(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.gmn = FakeGMN(self.tmp / "gmn")
        self.addCleanup(self.gmn.server.server_close)
        self.addCleanup(self.gmn.server.shutdown)
        self.cloud = self.new_cloud()
        for target, name, value in ((gmn, "BASE", self.gmn.url), (gmn, "PAUSE", 0),
                                    (trim, "MDC", self.gmn.url + "catalog.txt"),
                                    (gmn, "time", mock.Mock()), (global_update, "START", date(2026, 10, 29))):
            patch = mock.patch.object(target, name, value)
            patch.start()
            self.addCleanup(patch.stop)
        self.rows = {}
        for day in [OLD, date(2026, 11, 30)] + [date(2026, 12, d) for d in range(12, 25)]:
            self.add(day)
        self.gmn.publish(self.rows, NOW - HOUR)

    def new_cloud(self):
        cloud = fake_r2.FakeR2()
        self.addCleanup(cloud.close)
        return cloud

    def add(self, day, prefix=""):
        """30 meteors near Albuquerque and 12 near each far place, on one evening."""
        for i in range(30):
            when = during(day, (i + 1) / 32)
            self.rows[f"{prefix}{day}-{i}"] = when, row(f"{prefix}{day}-{i}", when, code="GEM" if i % 2 else "...")
        for name, lat, lon, hour in FAR:
            for i in range(12):
                key, when = f"{prefix}{day}-{name}-{i}", datetime(day.year, day.month, day.day, hour % 24, tzinfo=UTC)
                when += timedelta(days=hour // 24, minutes=5 * i)
                cols = row(key, when).split(";")
                cols[63:75:2] = [str(v) for v in (lat, lon, 96, lat + 0.1, lon + 0.1, 89)]
                self.rows[key] = when, ";".join(cols)

    def run_pass(self, now=NOW, cloud=None, **options):
        cloud = cloud or self.cloud
        cloud.log.clear()
        options.setdefault("months", 100)
        return global_update.run(cloud.bucket, options.pop("usage_now", lambda: IDLE), now=now,
                                 log=lambda *a: None, **options)

    def puts(self):
        return [key for method, key in self.cloud.log if method == "PUT"]

    def served(self, cloud=None):
        """What visitors can reach: every index, and the files it names."""
        out = {}
        objects = (cloud or self.cloud).objects
        for key, (body, _) in objects.items():
            if key.endswith("/index.json.gz"):
                index = json.loads(gzip.decompress(body))
                out[key] = index
                names = [f"{n}.{v[-1]}.json.gz" for n, v in index["tiles"].items()] + [f"coverage.{index['coverage']}.gz",
                                                                                         f"grid.{index['grid']['hash']}.gz"]
                for name in names:
                    out[key.replace("index.json.gz", name)] = objects[key.replace("index.json.gz", name)][0]
        return out

    def night(self, day, lat, lon, zone):
        folder = Path(tempfile.mkdtemp(dir=self.tmp))
        for key, (body, _) in self.cloud.objects.items():
            if key.startswith("v1/"):
                (folder / key[3:]).parent.mkdir(exist_ok=True)
                (folder / key[3:]).write_bytes(body)
        return adapter.load([dict(date=str(day), lat=lat, lon=lon, heightKm=0, timeZone=zone, name="x")], folder)[0]

    def test_first_pass_then_quiet(self):
        result = self.run_pass()
        self.assertEqual((result["sent"][0], result["sent"][-1]), ("2026-10-29", "2026-12-23"))
        self.assertEqual((result["pending"], result["held"], result["alerts"]), ({}, {}, {}))
        self.assertEqual(self.puts()[-1], r2.STATE)
        self.assertEqual(len(self.night(OLD, -33.9, 151.2, "Australia/Sydney")["night"]["meteors"]), 12)
        self.run_pass(NOW + HOUR)
        self.assertEqual(self.cloud.log, [("GET", r2.STATE)])
        result = self.run_pass(NOW + 7 * HOUR)              # newest months looked at, nothing new
        self.assertEqual((result["changed"], result["sent"]), ([], ["2026-12-23"]))      # it takes in one more daily file

    def test_each_place_gets_its_night_once_settled(self):
        self.run_pass()
        self.assertIn("night", self.night("2026-12-23", -33.9, 151.2, "Australia/Sydney"))
        self.assertEqual(self.night("2026-12-23", 35.1, -106.6, "America/Denver")["code"], "NOT_SETTLED")
        state = r2.read_state(self.cloud.bucket)[0]["evenings"]
        self.assertEqual([state[d]["settled"] for d in ("2026-12-21", "2026-12-22")], [True, False])
        later = datetime(2026, 12, 25, 1, tzinfo=UTC)
        self.gmn.publish(self.rows, later - timedelta(minutes=30))
        result = self.run_pass(later)                         # newest months not due: daily files only
        self.assertEqual((result["changed"], result["sent"]), ([], ["2026-12-22", "2026-12-23"]))
        del self.rows["2026-12-12-London-1"]                  # makes GMN write the monthly file again
        self.gmn.publish(self.rows, later + 4 * HOUR)
        result = self.run_pass(later + 5 * HOUR)              # which says the same of the 22nd
        self.assertIn("2026-12-22", result["built"])
        self.assertNotIn("2026-12-22", result["sent"])
        later = datetime(2026, 12, 25, 16, tzinfo=UTC)
        self.gmn.publish(self.rows, later - timedelta(minutes=30))
        self.run_pass(later)
        self.assertEqual(len(self.night("2026-12-23", 35.1, -106.6, "America/Denver")["night"]["meteors"]), 30)

    def test_night_settling_between_two_daily_files_waits_an_hour(self):
        self.run_pass()
        settled = trim.bounds(date(2026, 12, 23))[2] + trim.SETTLE
        self.gmn.publish(self.rows, settled + timedelta(minutes=5))
        files = sorted((self.gmn.root / "daily").glob("traj_summary_20261223_*"))
        self.assertTrue(files)
        for path in files:                                    # GMN wrote these before the night settled
            first, rest = path.read_text().split("\n", 1)
            early = settled - timedelta(minutes=20)
            path.write_text(first.partition("generated on ")[0] + f"generated on {early.replace(tzinfo=None)} UTC\n" + rest)
        self.run_pass(settled + timedelta(minutes=10))
        self.assertEqual(self.night("2026-12-23", 35.1, -106.6, "America/Denver")["code"], "NOT_SETTLED")
        self.gmn.publish(self.rows, settled + timedelta(minutes=50))
        self.run_pass(settled + HOUR)
        self.assertEqual(len(self.night("2026-12-23", 35.1, -106.6, "America/Denver")["night"]["meteors"]), 30)

    def test_first_evening_of_a_month_needs_only_its_own_file(self):
        when = datetime(2026, 12, 1, 6, tzinfo=UTC)           # seen from both sides of the date line
        for lon in (179.5, -179.5):
            for i in range(20):
                cols = row(f"line{lon}-{i}", when + timedelta(minutes=i)).split(";")
                cols[63:75:2] = [str(v) for v in (-10, lon, 96, -10.1, lon, 89)]
                self.rows[f"line{lon}-{i}"] = when + timedelta(minutes=i), ";".join(cols)
        self.gmn.publish(self.rows, NOW - HOUR)
        catalog = trim.names(self.gmn.root / "catalog.txt")
        found = []
        for months in (["202612"], ["202611", "202612"]):
            sources = {m: self.gmn.root / "monthly" / f"traj_summary_monthly_{m}.txt" for m in months}
            out = Path(tempfile.mkdtemp(dir=self.tmp))
            global_update.global_tiles.build([date(2026, 12, 1)], sources, out, catalog, edges=False, log=lambda *a: None)
            found.append({p.name: p.read_bytes() for p in out.glob("*/*")})
        self.assertEqual(*found)
        counts, _ = coverage.read(gzip.decompress(next(v for k, v in found[0].items() if k.startswith("grid"))))
        self.assertGreater(max(counts), 0)

    def test_missing_daily_file_waits(self):
        self.run_pass()
        later = datetime(2026, 12, 25, 1, tzinfo=UTC)
        self.gmn.publish(self.rows, later - timedelta(minutes=30))
        hidden = next((self.gmn.root / "daily").glob("traj_summary_20261223_*"))
        hidden.rename(hidden.with_suffix(".hidden"))
        self.assertIn("2026-12-22", self.run_pass(later)["pending"])
        hidden.with_suffix(".hidden").rename(hidden)
        self.assertIn("2026-12-22", self.run_pass(later + HOUR)["sent"])

    def test_old_revision_sends_only_what_changed(self):
        self.run_pass()
        del self.rows[f"{OLD}-London-3"]
        self.gmn.publish(self.rows, NOW - HOUR)
        result = self.run_pass(NOW + HOUR)
        self.assertEqual((result["changed"], result["sent"]), (["202610"], [str(OLD)]))
        self.assertEqual(len(self.puts()), 5)                 # London's tile, both grids, index, state

    def test_backlog_is_taken_newest_first_and_ends_the_same(self):
        first = self.run_pass(months=2)
        self.assertEqual(first["changed"], ["202609", "202610", "202611", "202612"])
        self.assertEqual(first["waiting"], 93)
        second = self.run_pass(NOW + HOUR, months=2)
        self.assertEqual((second["changed"], second["waiting"]), (["202607", "202608"], 91))
        other = self.new_cloud()
        self.run_pass(cloud=other)
        self.assertEqual(self.served(), self.served(other))

    def test_evenings_from_before_the_taller_grid_are_rebuilt_once(self):
        self.run_pass()
        after = self.served()
        state, _ = r2.read_state(self.cloud.bucket)
        for day, entry in state["evenings"].items():          # as published before the change
            del self.cloud.objects[f"v1/{day}/grid.{entry.pop('grid')}.gz"]
            key = f"v1/{day}/index.json.gz"
            index = json.loads(gzip.decompress(self.cloud.objects[key][0]))
            del index["grid"]
            entry["index"] = "before"
            self.cloud.objects[key] = gzip.compress(json.dumps(index).encode()), {"ETag": '"x"'}
        self.cloud.objects[r2.STATE] = gzip.compress(json.dumps(state).encode()), {"ETag": '"y"'}
        first = self.run_pass(NOW + HOUR, months=0)           # newest months at once, though not due
        self.assertEqual((first["waiting"], first["sent"][0]), (1, "2026-10-31"))
        self.assertFalse([k for k in self.puts() if "/coverage." in k or "_" in k])      # nothing old is sent again
        self.assertEqual(self.run_pass(NOW + 2 * HOUR)["changed"], ["202610"])
        self.assertEqual(self.served(), after)
        self.run_pass(NOW + 3 * HOUR)
        self.assertEqual(self.puts(), [])

    def test_drop_is_held_reported_and_accepted(self):
        self.run_pass()
        index = f"v1/{OLD}/index.json.gz"
        before = self.served()[index]
        self.rows = {k: v for k, v in self.rows.items() if not k.startswith(str(OLD)) or k.endswith("-1")}
        self.gmn.publish(self.rows, NOW - HOUR)
        self.assertIn(str(OLD), self.run_pass(NOW + HOUR)["held"])
        self.assertEqual(self.served()[index], before)
        self.assertIn(str(OLD), self.run_pass(NOW + 2 * HOUR)["held"])       # still reported when nothing is built
        self.assertEqual(self.puts(), [])
        result = self.run_pass(NOW + 3 * HOUR, allow_drops=True)
        self.assertEqual(result["held"], {})
        self.assertIn(str(OLD), result["sent"])

    def test_offline_then_alert_then_recovery(self):
        self.run_pass()
        before = self.served()
        self.gmn.down = True
        self.assertTrue(self.run_pass(NOW + HOUR)["offline"])
        self.assertEqual(self.puts(), [r2.STATE])
        self.run_pass(NOW + 2 * HOUR)
        self.assertEqual(self.puts(), [])
        self.assertIn("offline", self.run_pass(NOW + 26 * HOUR)["alerts"])
        self.assertEqual(self.served(), before)
        self.gmn.down = False
        self.assertNotIn("offline", self.run_pass(NOW + 27 * HOUR)["alerts"])
        self.assertIsNone(r2.read_state(self.cloud.bucket)[0]["gmn"]["offline_since"])
        self.assertIn("stale", self.run_pass(NOW + 120 * HOUR)["alerts"])

    def test_download_cut_partway_changes_nothing_and_is_retried(self):
        self.run_pass()
        before = self.served()
        del self.rows[f"{OLD}-London-3"]
        self.gmn.publish(self.rows, NOW - HOUR)
        self.gmn.cut = "traj_summary_monthly_202610.txt"
        self.assertTrue(self.run_pass(NOW + HOUR)["offline"])
        self.assertEqual(self.served(), before)
        self.gmn.cut = None
        self.assertEqual(self.run_pass(NOW + 2 * HOUR)["sent"], [str(OLD)])

    def test_interrupted_upload_is_finished_by_the_next_pass(self):
        self.run_pass()
        del self.rows[f"{OLD}-London-3"], self.rows["2026-11-30-2"]
        self.gmn.publish(self.rows, NOW - HOUR)
        for broken in ("v1/2026-11-30/index.json.gz", r2.STATE):
            self.cloud.fail = [broken] * 5
            real = self.cloud.bucket.get                      # only uploads fail
            with mock.patch.object(r2, "read_state", lambda b, s=r2.read_state(self.cloud.bucket) if broken != r2.STATE
                                   else self.peek(real): s):
                with self.assertRaises(r2.Failed):
                    self.run_pass(NOW + 7 * HOUR)
            self.cloud.fail = []
            self.served()                                     # every index still finds its files
        self.run_pass(NOW + 8 * HOUR)
        other = self.new_cloud()
        self.run_pass(NOW + 8 * HOUR, cloud=other)
        self.assertEqual(self.served(), self.served(other))

    def peek(self, get):
        failing, self.cloud.fail = self.cloud.fail, []
        try:
            body, etag = get(r2.STATE)
            return json.loads(gzip.decompress(body)), etag
        finally:
            self.cloud.fail = failing

    def test_file_limit_fits_a_filling_pass(self):
        with mock.patch.object(r2, "MAX_PUTS", 1):            # the by-hand uploader's own limit does not apply
            self.assertTrue(self.run_pass()["sent"])
        cloud = self.new_cloud()
        with mock.patch.object(global_update, "MAX_PUTS", 1), self.assertRaisesRegex(r2.Failed, "max-puts"):
            self.run_pass(cloud=cloud)
        self.assertEqual(cloud.objects, {})

    def test_nothing_is_sent_when_a_check_fails(self):
        def refuse():
            raise r2.Failed("no reading")
        with self.assertRaisesRegex(r2.Failed, "no reading"):
            self.run_pass(usage_now=refuse)
        real = adapter.load

        def wrong(requests, tiles):
            answers = real(requests, tiles)
            next(a for a in answers if a["night"]["meteors"])["night"]["meteors"].pop()
            return answers
        with mock.patch.object(adapter, "load", wrong), self.assertRaisesRegex(ValueError, "Albuquerque"):
            self.run_pass()
        path = self.gmn.root / "monthly" / "traj_summary_monthly_202612.txt"
        self.gmn.write(path, path.read_text().replace("LatBeg", "Lat"))
        with self.assertRaisesRegex(ValueError, "schema"):
            self.run_pass()
        self.assertEqual(self.cloud.objects, {})

    def test_alerts_leave_the_other_jobs_issues_alone(self):
        issues = [{"number": 1, "title": "Data held: 2026-11-20"}, {"number": 2, "title": "Global data held: 2026-11-20"},
                  {"number": 3, "title": "Global data alert: archive stale"}]
        run = lambda *args: json.dumps(issues) if args[:2] == ("issue", "list") else ""
        quiet = lambda *a: None
        self.assertEqual(alerts.sync({"held": {}, "alerts": {}}, run=run, log=quiet), ([], ["Data held: 2026-11-20"]))
        self.assertEqual(alerts.sync({"name": "Global data", "held": {"2026-11-20": "x"}, "alerts": {"offline": "y"}}, run=run, log=quiet),
                         (["Global data alert: GMN unreachable"], ["Global data alert: archive stale"]))


if __name__ == "__main__":
    unittest.main()

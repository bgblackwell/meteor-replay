"""Regression tests for the data pipeline against a fake GMN. Standard library only.

    python3 -B -m unittest pipeline/test_pipeline.py

A local HTTP server plays GMN: monthly files for Dec 2018 to Dec 2026 (empty except
Nov and Dec 2026), daily files for the last 30 days, and the IAU shower list. Each
test changes those files and runs passes of pipeline/update.py with a fixed clock.
"""
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
import http.server
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import time
import unittest

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import trim  # noqa: E402
import gmn  # noqa: E402
import update  # noqa: E402
import validate  # noqa: E402
import deploy  # noqa: E402
import alerts  # noqa: E402

UTC = timezone.utc
NOW = datetime(2026, 12, 24, 20, 0, tzinfo=UTC)
HEADER = [""] * 86
HEADER[0], HEADER[63], HEADER[75], HEADER[76] = "# Unique trajectory", "LatBeg", "Duration", "Peak"
CATALOG = '"1"|"x"|"x"|"GEM"|"x"|"x"|"Geminids"\n"2"|"x"|"x"|"URS"|"x"|"x"|"Ursids"\n'


def row(key, when, mag=1.0, code="..."):
    cols = [""] * 86
    cols[0], cols[2], cols[4] = key, when.replace(tzinfo=None).isoformat(sep=" "), code
    cols[63:75:2] = ["35.1", "-106.6", "96", "35.0", "-106.7", "89"]
    cols[75:80] = ["0.5", str(mag), "92", "", "nan"]
    return ";".join(cols)


def during(day, fraction):
    """A time a fraction of the way through the evening of day."""
    _, dusk, dawn = trim.bounds(day)
    return dusk + (dawn - dusk) * fraction


class FakeGMN:
    """GMN's two directories, served from a folder, with ETags like nginx's."""

    def __init__(self, root):
        self.root, self.down, self.cut, self.clock = Path(root), False, None, 1_700_000_000
        (self.root / "monthly").mkdir(parents=True)
        (self.root / "daily").mkdir()
        (self.root / "catalog.txt").write_text(CATALOG)
        fake = self

        class Handler(http.server.SimpleHTTPRequestHandler):
            def __init__(self, *a, **k):
                super().__init__(*a, directory=str(fake.root), **k)

            def log_message(self, *a):
                pass

            def send_head(self):
                if fake.down:
                    self.send_error(503)
                    return None
                return super().send_head()

            def copyfile(self, source, outputfile):
                if fake.cut and self.path.endswith(fake.cut):
                    outputfile.write(source.read(20))
                else:
                    super().copyfile(source, outputfile)

            def end_headers(self):
                path = Path(self.translate_path(self.path))
                if path.is_file():
                    st = path.stat()
                    self.send_header("ETag", '"%x-%x"' % (int(st.st_mtime), st.st_size))
                super().end_headers()

            def list_directory(self, path):
                lines = []
                for f in sorted(Path(path).glob("*.txt")):
                    st = f.stat()
                    when = time.strftime("%d-%b-%Y %H:%M", time.gmtime(st.st_mtime))
                    lines.append(f'<a href="{f.name}">{f.name}</a>   {when}   {st.st_size}')
                body = ("<pre>\n" + "\n".join(lines) + "\n</pre>").encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body[:len(body) // 2] if fake.cut == "listing" else body)
                return None

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/"

    def write(self, path, text):
        path.write_text(text)
        self.clock += 120          # every rewrite gets a new minute in the listing
        os.utime(path, (self.clock, self.clock))

    def publish(self, rows, generated):
        """Write every monthly and daily file from rows ({id: (time, line)})."""
        head = f"# Summary generated on {generated.isoformat(sep=' ')} UTC\n" + ";".join(HEADER) + "\n"
        month = datetime(2018, 12, 1)
        while month <= datetime(2026, 12, 1):
            key = month.strftime("%Y%m")
            lines = [line for when, line in rows.values() if when.strftime("%Y%m") == key]
            path = self.root / "monthly" / f"traj_summary_monthly_{key}.txt"
            text = head + "".join(line + "\n" for line in lines)
            # GMN regenerates a file only when its trajectories change.
            if not path.exists() or path.read_text().split("\n", 1)[1] != text.split("\n", 1)[1]:
                self.write(path, text)
            month = (month + timedelta(days=32)).replace(day=1)
        for d in range(30):
            day = datetime(2026, 11, 25, tzinfo=UTC) + timedelta(days=d)
            if day >= generated - timedelta(hours=1):
                break
            lo, hi = trim.solar_longitude(day), trim.solar_longitude(day + timedelta(days=1))
            name = f"traj_summary_{day:%Y%m%d}_solrange_{lo:.3f}-{hi:.3f}.txt"
            lines = [line for when, line in rows.values() if day <= when < day + timedelta(days=1)]
            path = self.root / "daily" / name
            text = head + "".join(line + "\n" for line in lines)
            if not path.exists() or path.read_text() != text:
                self.write(path, text)


class Pipeline(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.gmn = FakeGMN(self.tmp / "gmn")
        self.saved = gmn.BASE, gmn.PAUSE, trim.MDC, gmn.time
        gmn.BASE, gmn.PAUSE, trim.MDC = self.gmn.url, 0, self.gmn.url + "catalog.txt"
        gmn.time = type("NoWait", (), {"sleep": staticmethod(lambda s: None)})
        self.out, self.manifest = self.tmp / "nights", self.tmp / "manifest.json"
        self.out.mkdir()
        # Five evenings with meteors; the fireball on Dec 13 gives Featured a pick.
        self.rows = {}
        for day, n in [(datetime(2026, 10, 10).date(), 30), (datetime(2026, 11, 20).date(), 30), (datetime(2026, 12, 13).date(), 40),
                       (datetime(2026, 12, 18).date(), 25), (datetime(2026, 12, 20).date(), 30),
                       (datetime(2026, 12, 22).date(), 25)]:
            self.add(day, n)
        self.rows["fire"] = (during(datetime(2026, 12, 13).date(), 0.5),
                             row("fire", during(datetime(2026, 12, 13).date(), 0.5), mag=-8, code="GEM"))
        self.gmn.publish(self.rows, NOW - timedelta(hours=1))
        self.logs = []

    def tearDown(self):
        gmn.BASE, gmn.PAUSE, trim.MDC, gmn.time = self.saved
        self.gmn.server.shutdown()
        shutil.rmtree(self.tmp)

    def add(self, day, n, prefix=None):
        for i in range(n):
            key = f"{prefix or day}-{i}"
            when = during(day, (i + 1) / (n + 2))
            self.rows[key] = (when, row(key, when, code="GEM" if i % 2 else "..."))

    def run_pass(self, now=NOW, **kw):
        kw.setdefault("examples", {})
        return update.run(self.manifest, self.out, now=now, log=lambda *a: self.logs.append(a), **kw)

    def snapshot(self):
        return {p.name: p.read_bytes() for p in sorted(self.out.iterdir())}

    def bootstrap(self):
        r = self.run_pass()
        self.assertEqual(r["new"], ["2026-10-10", "2026-11-20", "2026-12-13", "2026-12-18", "2026-12-20", "2026-12-22"])
        return r

    def test_first_pass_then_quiet(self):
        self.bootstrap()
        validate.check_archive(self.out, trim, {})
        before = self.snapshot(), self.manifest.read_bytes()
        r = self.run_pass(NOW + timedelta(hours=1))
        self.assertEqual((r["new"], r["revised"], r["changed"]), ([], [], []))
        self.assertEqual((self.snapshot(), self.manifest.read_bytes()), before)

    def test_new_night_from_daily_files_and_pending_retry(self):
        self.bootstrap()
        day = datetime(2026, 12, 23).date()
        self.add(day, 20)
        # GMN has the night in its monthly file but has not listed the next day's daily file.
        self.gmn.publish(self.rows, NOW + timedelta(hours=22))
        later = trim.bounds(day)[2] + trim.SETTLE + timedelta(minutes=5)
        cover = sorted((self.gmn.root / "daily").glob("traj_summary_20261224_*"))
        for f in cover:
            f.rename(f.with_suffix(".hidden"))
        # The newest months were just rebuilt, so only the daily files can bring this night.
        state = json.loads(self.manifest.read_text())
        state["hot_built"] = (later - timedelta(hours=1)).isoformat()
        self.manifest.write_text(json.dumps(state))
        r = self.run_pass(later)
        self.assertIn(str(day), r["pending"])
        self.assertNotIn(str(day), r["new"])
        # Same monthly ETags, file now listed: the pending night is built on the next pass.
        for f in cover:
            f.with_suffix(".hidden").rename(f)
        r = self.run_pass(later + timedelta(hours=1))
        self.assertEqual(r["new"], [str(day)])
        self.assertEqual(r["changed"], [])
        self.assertEqual(json.loads((self.out / f"{day}.json").read_text())["date"], str(day))

    def test_daily_and_monthly_builds_match(self):
        self.bootstrap()
        daily_built = (self.out / "2026-12-22.json").read_bytes()
        (self.out / "2026-12-22.json").unlink()
        self.manifest.unlink()
        self.run_pass(NOW + timedelta(hours=1))     # rebuilt from monthly files this time
        self.assertEqual((self.out / "2026-12-22.json").read_bytes(), daily_built)

    def test_newest_months_rebuilt_at_most_every_hot_hours(self):
        self.bootstrap()
        self.add(datetime(2026, 12, 20).date(), 3, prefix="extra")
        self.gmn.publish(self.rows, NOW + timedelta(hours=1))
        r = self.run_pass(NOW + timedelta(hours=2))
        self.assertEqual(r["revised"], [])
        r = self.run_pass(NOW + timedelta(hours=update.HOT_HOURS, minutes=1))
        self.assertEqual(r["revised"], ["2026-12-20"])
        self.assertEqual(r["changed"], ["202612"])

    def test_historical_revision_is_immediate_and_partial(self):
        self.bootstrap()
        before = self.snapshot()
        self.add(datetime(2026, 10, 10).date(), 2, prefix="late")
        self.gmn.publish(self.rows, NOW + timedelta(minutes=30))
        r = self.run_pass(NOW + timedelta(hours=1))
        self.assertEqual((r["changed"], r["revised"], r["new"]), (["202610"], ["2026-10-10"], []))
        changed = sorted(k for k, v in self.snapshot().items() if before.get(k) != v)
        self.assertEqual(changed, ["2026-10-10.json", "2026.json"])

    def test_drop_is_held_retried_and_accepted(self):
        self.bootstrap()
        published = (self.out / "2026-10-10.json").read_bytes()
        for i in range(25):
            del self.rows[f"2026-10-10-{i}"]
        self.gmn.publish(self.rows, NOW + timedelta(minutes=30))
        r = self.run_pass(NOW + timedelta(hours=1))
        self.assertIn("2026-10-10", r["held"])
        self.assertEqual((self.out / "2026-10-10.json").read_bytes(), published)
        self.assertIn("Data held: 2026-10-10", alerts.wanted(r))
        r = self.run_pass(NOW + timedelta(hours=7))
        self.assertIn("2026-10-10", r["held"])          # still held, still reported
        r = self.run_pass(NOW + timedelta(hours=8), allow_drops=True)
        self.assertEqual((r["revised"], r["held"]), (["2026-10-10"], {}))
        self.assertNotIn("Data held: 2026-10-10", alerts.wanted(r))

    def test_example_meteor_is_protected(self):
        self.bootstrap()
        example = {"GEM": dict(date="2026-12-13", id="fire", seconds=0.5)}
        validate.check_archive(self.out, trim, example)
        del self.rows["fire"]
        self.gmn.publish(self.rows, NOW + timedelta(hours=6))
        r = self.run_pass(NOW + timedelta(hours=7), examples=example)
        self.assertIn("2026-12-13", r["held"])
        self.assertIn("fire", r["held"]["2026-12-13"])
        validate.check_archive(self.out, trim, example)

    def test_offline_then_alert_then_recovery(self):
        self.bootstrap()
        before = self.snapshot()
        self.gmn.down = True
        r = self.run_pass(NOW + timedelta(hours=1))
        self.assertIn("offline", r)
        self.assertEqual(r["alerts"], {})
        r = self.run_pass(NOW + timedelta(hours=26))
        self.assertIn("offline", r["alerts"])
        self.assertEqual(self.snapshot(), before)
        self.gmn.down = False
        r = self.run_pass(NOW + timedelta(hours=27))
        self.assertNotIn("offline", r["alerts"])
        self.assertIsNone(json.loads(self.manifest.read_text())["offline_since"])

    def test_connection_cut_partway_counts_as_offline(self):
        self.bootstrap()
        self.add(datetime(2026, 10, 10).date(), 2, prefix="late")
        self.gmn.publish(self.rows, NOW + timedelta(minutes=30))
        before, trim_time = self.snapshot(), trim.time
        trim.time = gmn.time
        try:
            for cut in ("listing", "catalog.txt", "_202610.txt"):
                with self.subTest(cut=cut):
                    self.gmn.cut = cut
                    self.assertIn("offline", self.run_pass(NOW + timedelta(hours=1)))
                    self.assertEqual(self.snapshot(), before)
        finally:
            trim.time = trim_time
        self.gmn.cut = None
        self.assertEqual(self.run_pass(NOW + timedelta(hours=2))["revised"], ["2026-10-10"])

    def test_retry_after_number_date_or_nonsense(self):
        later = format_datetime(datetime.now(UTC) + timedelta(seconds=90), usegmt=True)
        self.assertEqual(gmn.retry_after("20"), 20)
        self.assertTrue(80 <= gmn.retry_after(later) <= 90)
        self.assertEqual([gmn.retry_after(v) for v in (None, "soon", "9999", "0", "-5")], [60, 60, 300, 1, 1])

    def test_stale_archive_alert(self):
        self.bootstrap()
        self.assertEqual(self.run_pass(NOW + timedelta(hours=2))["alerts"], {})
        self.assertIn("stale", self.run_pass(NOW + timedelta(days=5))["alerts"])

    def test_corrupt_files_fail_and_change_nothing(self):
        self.bootstrap()
        before = self.snapshot(), self.manifest.read_bytes()
        path = self.gmn.root / "monthly" / "traj_summary_monthly_202610.txt"
        good = path.read_text()
        self.gmn.write(path, good.replace("LatBeg", "LatStart"))
        with self.assertRaisesRegex(ValueError, "schema"):
            self.run_pass(NOW + timedelta(hours=1))
        self.assertEqual((self.snapshot(), self.manifest.read_bytes()), before)
        big = self.gmn.root / "monthly" / "traj_summary_monthly_202612.txt"
        state = json.loads(self.manifest.read_text())
        state["files"]["202612"]["length"] = 5 << 20      # as if it had been 5 MB
        self.manifest.write_text(json.dumps(state))
        self.gmn.write(path, good)
        self.gmn.write(big, big.read_text() + "\n")
        with self.assertRaisesRegex(ValueError, "shrank"):
            self.run_pass(NOW + timedelta(hours=7))

    def test_download_failure_retries_next_pass(self):
        self.bootstrap()
        self.add(datetime(2026, 10, 10).date(), 2, prefix="late")
        self.gmn.publish(self.rows, NOW + timedelta(minutes=30))
        before = self.snapshot()
        original = gmn.download

        def broken(url, path, expected=None):
            raise gmn.Offline("connection reset")
        gmn.download = broken
        try:
            r = self.run_pass(NOW + timedelta(hours=1))
        finally:
            gmn.download = original
        self.assertIn("offline", r)
        self.assertEqual(self.snapshot(), before)
        r = self.run_pass(NOW + timedelta(hours=2))
        self.assertEqual(r["revised"], ["2026-10-10"])

    def test_browser_validator_port(self):
        self.bootstrap()
        data = json.loads((self.out / "2026-12-13.json").read_text())
        validate.validate_night(data, "2026-12-13", trim.ZONE)
        for broken in (dict(data, dusk=data["dusk"] + 1), dict(data, meteors=data["meteors"][::-1]),
                       dict(data, meteors=[r[:27] for r in data["meteors"]]), dict(data, date="2026-12-14"),
                       dict(data, showers={"G-M": "x"})):
            with self.assertRaises(validate.Invalid):
                validate.validate_night(broken, "2026-12-13", trim.ZONE)
        index = json.loads((self.out / "2026.json").read_text())
        index["nights"]["2026-12-13"]["meteors"] += 1
        (self.out / "2026.json").write_text(json.dumps(index))
        with self.assertRaisesRegex(validate.Invalid, "does not match"):
            validate.check_archive(self.out, trim, {})


class Deploy(unittest.TestCase):
    def test_requests_a_build_and_waits(self):
        calls, served = [], {"p": b"old"}
        fetch = lambda path, sha: served["p"]

        def api(*args):
            calls.append(args)
            if args[0] == "-X":
                served["p"] = b"new"
            return json.dumps(dict(status="built", commit="abc"))
        deploy.git_show = lambda sha, path, root: b"new"
        self.assertTrue(deploy.verify(".", "abc", ["p"], wait=60, fetch=fetch, api=api, sleep=lambda s: None,
                                      log=lambda *a: None))
        self.assertTrue(any(c[0] == "-X" for c in calls))

    def test_fails_when_pages_never_updates(self):
        deploy.git_show = lambda sha, path, root: b"new"
        api = lambda *a: json.dumps(dict(status="errored", commit="abc"))
        self.assertFalse(deploy.verify(".", "abc", ["p"], wait=0, fetch=lambda p, s: b"old", api=api,
                                       sleep=lambda s: None, log=lambda *a: None))


class Alerts(unittest.TestCase):
    def test_open_and_close(self):
        issues = [{"number": 7, "title": "Data held: 2026-11-20"}, {"number": 8, "title": "Unrelated"}]
        done = []

        def run(*args):
            done.append(args)
            return json.dumps(issues) if args[:2] == ("issue", "list") else ""
        opened, closed = alerts.sync({"held": {}, "alerts": {"stale": "Old"}}, run=run, log=lambda *a: None)
        self.assertEqual((opened, closed), (["Data alert: archive stale"], ["Data held: 2026-11-20"]))
        self.assertIn(("issue", "close", "7", "--comment", "Resolved on the latest Data pass."), done)
        created = next(args for args in done if args[1] == "create")     # without these GitHub sends no email
        self.assertEqual(created[created.index("--assignee") + 1], "bgblackwell")
        self.assertTrue(created[created.index("--body") + 1].startswith("@bgblackwell Old"))
        opened, closed = alerts.sync({"held": {"2026-11-20": "x"}, "alerts": {}}, run=run, log=lambda *a: None)
        self.assertEqual((opened, closed), ([], []))


if __name__ == "__main__":
    unittest.main()

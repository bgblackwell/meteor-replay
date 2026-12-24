"""Tests of the R2 usage watch. No network: python3 -B -m unittest pipeline/test_r2_usage.py"""
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import unittest

sys.path[:0] = [str(Path(__file__).resolve().parent)]
import r2_usage  # noqa: E402


class Usage(unittest.TestCase):
    def test_usage(self):
        answer = lambda reads, size: {"data": {"viewer": {"accounts": [{
            "ops": [{"sum": {"requests": reads}, "dimensions": {"actionType": "GetObject"}},
                    {"sum": {"requests": 300}, "dimensions": {"actionType": "PutObject"}},
                    {"sum": {"requests": 9e9}, "dimensions": {"actionType": "DeleteObject"}}],
            "storage": [{"max": {"payloadSize": size, "metadataSize": 0, "objectCount": 9},
                         "dimensions": {"bucketName": "b", "datetime": "x"}}] * 2}]}}}
        now = datetime(2026, 12, 11, tzinfo=timezone.utc)
        calm = r2_usage.usage(answer(1000, 5e6), now)
        self.assertEqual((calm["warnings"], calm["cost"], calm["used"]["writes"]), ([], 0, 300))
        self.assertAlmostEqual(calm["projected"]["reads"], 3100)
        # Warned at half used, or sooner when heading past the whole allowance.
        self.assertEqual(len(r2_usage.usage(answer(5_000_000, 5e6), datetime(2026, 12, 31, tzinfo=timezone.utc))["warnings"]), 1)
        self.assertEqual(len(r2_usage.usage(answer(1000, 5e9), now)["warnings"]), 1)
        self.assertEqual(r2_usage.usage(answer(3_000_000, 5e6), now)["warnings"], [])
        busy = r2_usage.usage(answer(10_000_000, 12e9), now)
        self.assertEqual(len(busy["warnings"]), 2)
        self.assertAlmostEqual(busy["cost"], round(21 * 0.36 + 2 * 0.0185, 2))
        with self.assertRaises(r2_usage.Failed):
            r2_usage.usage({"errors": [{"message": "no access"}]}, now)

    def test_billing_period(self):
        at = lambda *a: datetime(*a, tzinfo=timezone.utc)
        self.assertEqual(r2_usage.period(at(2026, 12, 24, 1), 24), (at(2026, 12, 24), at(2027, 1, 24)))
        self.assertEqual(r2_usage.period(at(2027, 1, 23), 24), (at(2026, 12, 24), at(2027, 1, 24)))
        self.assertEqual(r2_usage.period(at(2027, 3, 5), 31), (at(2027, 2, 28), at(2027, 3, 31)))

    def test_alert_keeps_one_issue(self):
        calls, issues = [], []
        def gh(*args):
            calls.append(args[1])
            if args[1] == "create":        # without these GitHub sends no email
                self.assertEqual(args[args.index("--assignee") + 1], "bgblackwell")
                self.assertIn("@bgblackwell", args[args.index("--body") + 1])
            return json.dumps(issues)
        r2_usage.alert(["half used"], run=gh)
        issues.append({"number": 7, "title": r2_usage.ISSUE})
        r2_usage.alert(["half used"], run=gh)
        r2_usage.alert([], run=gh)
        self.assertEqual(calls, ["list", "create", "list", "list", "close"])


if __name__ == "__main__":
    unittest.main()

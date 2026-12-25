"""Watch Cloudflare R2 use against the free allowance. Standard library only. It never writes to R2.

    python3 pipeline/r2_usage.py [--alert]      this billing period's use, projection and warnings
    python3 pipeline/r2_usage.py --test-alert   open a test GitHub issue, to prove the email arrives

Reads R2_ACCOUNT_ID, R2_ANALYTICS_TOKEN (Account Analytics: Read) and R2_BILLING_DAY, the day
of the month the Cloudflare billing period starts, from the environment. Nothing prints a secret.
"""
import argparse
import calendar
from datetime import datetime, timedelta, timezone
import json
import os
import subprocess
import sys
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

AGENT = "meteor-replay-data"
# https://developers.cloudflare.com/r2/pricing/ (2026-12-24). Standard storage.
FREE = {"storage_gb": 10, "writes": 1_000_000, "reads": 10_000_000}
PRICE = {"storage_gb": 0.0185, "writes": 4.50 / 1e6, "reads": 0.36 / 1e6}
WARN = 0.5                           # share of a free allowance already used
FREE_ACTIONS = {"DeleteObject", "DeleteBucket", "AbortMultipartUpload"}
READ_ACTIONS = {"HeadBucket", "HeadObject", "GetObject", "UsageSummary", "GetBucketEncryption",
                "GetBucketLocation", "GetBucketCors", "GetBucketLifecycleConfiguration"}


class Failed(Exception):
    pass


QUERY = """query($account: string!, $from: Time!, $to: Time!) { viewer { accounts(filter: {accountTag: $account}) {
  ops: r2OperationsAdaptiveGroups(limit: 10000, filter: {datetime_geq: $from, datetime_leq: $to}) {
    sum { requests } dimensions { actionType } }
  storage: r2StorageAdaptiveGroups(limit: 10000, filter: {datetime_geq: $from, datetime_leq: $to}, orderBy: [datetime_DESC]) {
    max { payloadSize metadataSize objectCount } dimensions { bucketName datetime } } } } }"""


def period(now, day):
    """(start, end) of the billing period holding now. Cloudflare bills from the day of the
    month R2 was turned on, not from the 1st."""
    def on(year, month):
        year, month = year + (month - 1) // 12, (month - 1) % 12 + 1
        return datetime(year, month, min(day, calendar.monthrange(year, month)[1]), tzinfo=timezone.utc)
    start = on(now.year, now.month)
    if start > now:
        return on(now.year, now.month - 1), start
    return start, on(now.year, now.month + 1)


def usage(answer, now, day=1):
    """Period to date, projection to its end, and warnings, from Cloudflare's analytics answer."""
    if answer.get("errors"):
        raise Failed("Cloudflare analytics: " + str(answer["errors"][0].get("message")))
    account = answer["data"]["viewer"]["accounts"][0]
    used = {"storage_gb": 0.0, "writes": 0, "reads": 0}
    for group in account["ops"]:
        action = group["dimensions"]["actionType"]
        if action not in FREE_ACTIONS:         # anything unknown counts as the dearer kind
            used["reads" if action in READ_ACTIONS else "writes"] += group["sum"]["requests"]
    largest = {}
    for group in account["storage"]:
        name = group["dimensions"]["bucketName"]
        largest[name] = max(largest.get(name, 0), group["max"]["payloadSize"] + group["max"]["metadataSize"])
    used["storage_gb"] = sum(largest.values()) / 1e9
    start, end = period(now, day)
    elapsed = max((now - start) / timedelta(days=1), 1)
    projected = {k: v if k == "storage_gb" else v * ((end - start) / timedelta(days=1)) / elapsed
                 for k, v in used.items()}
    cost = sum(max(0, projected[k] - FREE[k]) * PRICE[k] for k in FREE)
    warnings = [f"R2 {k.replace('_gb', ' (GB)')}: {used[k]:,.2f} used, {used[k] / FREE[k]:.0%} of the free {FREE[k]:,}. "
                f"Heading for {projected[k]:,.2f} by {end:%b %d}." for k in FREE
                if used[k] >= WARN * FREE[k] or projected[k] >= FREE[k]]
    return dict(period=[start.isoformat(), end.isoformat()], used=used, projected=projected,
                cost=round(cost, 2), warnings=warnings)


ISSUE = "R2 usage warning"


def alert(warnings, title=ISSUE, run=None):
    """Keep one GitHub issue open while there are warnings.

    GitHub emails only people who watch the repository, are assigned or are mentioned, so it assigns and mentions Ben."""
    owner = os.environ.get("GITHUB_REPOSITORY_OWNER") or "bgblackwell"
    run = run or (lambda *a: subprocess.run(["gh", *a], check=True, capture_output=True, text=True).stdout)
    issues = json.loads(run("issue", "list", "--state", "open", "--limit", "200", "--json", "number,title"))
    numbers = [str(i["number"]) for i in issues if i["title"] == title]
    if warnings and not numbers:
        run("issue", "create", "--title", title, "--assignee", owner, "--body", f"@{owner} " + "\n".join(warnings) + "\n\nTo stop all public reads: "
            "Cloudflare dashboard, R2, the bucket, Settings, disable the Public Development URL (and any custom domain).")
    elif not warnings:
        for number in numbers:
            run("issue", "close", number, "--comment", "Back under the warning level.")


def current_usage():
    now = datetime.now(timezone.utc)
    day = int(os.environ.get("R2_BILLING_DAY") or 0)
    if not 1 <= day <= 31:
        raise Failed("Set R2_BILLING_DAY to the day the Cloudflare billing period starts")
    return usage(fetch_usage(now, period(now, day)[0]), now, day)


def fetch_usage(now, start):
    account, token = os.environ.get("R2_ACCOUNT_ID"), os.environ.get("R2_ANALYTICS_TOKEN")
    if not account or not token:
        raise Failed("Set R2_ACCOUNT_ID and R2_ANALYTICS_TOKEN")
    iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%SZ")
    body = json.dumps(dict(query=QUERY, variables={"account": account.strip(), "from": iso(start), "to": iso(now)})).encode()
    request = Request("https://api.cloudflare.com/client/v4/graphql", data=body, headers={
        "Authorization": "Bearer " + token.strip(), "Content-Type": "application/json", "User-Agent": AGENT})
    try:
        with urlopen(request, timeout=60) as response:
            return json.loads(response.read())
    except HTTPError as error:
        raise Failed(f"Cloudflare analytics: HTTP {error.code}") from error
    except (URLError, OSError) as error:
        raise Failed(f"Cloudflare analytics: {error}") from error


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--alert", action="store_true", help="open or close the GitHub issue (needs gh)")
    parser.add_argument("--test-alert", action="store_true", help="only open a test GitHub issue")
    args = parser.parse_args()
    if args.test_alert:
        alert(["This is a test. A real warning looks like this and arrives the same way. Close this issue."],
              ISSUE + " (test)")
        return 0
    try:
        result = current_usage()
    except Failed as error:
        print("FAILED:", error, file=sys.stderr)
        return 1
    print(json.dumps(result, indent=1))
    if args.alert:
        alert(result["warnings"])
    return 0


if __name__ == "__main__":
    sys.exit(main())

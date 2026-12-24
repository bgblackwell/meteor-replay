"""Confirm the live site serves the data that main holds; get Pages to rebuild if not.

Run after every data pass. It compares a few small files on the live site with the
same files at the commit being checked (the year list, the newest year's index,
Featured, the newest night and any nights this pass changed). If they differ it asks
GitHub Pages for a build and waits. Still different after --wait seconds, it exits 1
so the run fails; the next pass checks again and asks again, so a failed deployment
is retried every hour until it lands.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time
from urllib.request import Request, urlopen

SITE = "https://bgblackwell.github.io/meteor-replay/"
REPO = "bgblackwell/meteor-replay"


def git_show(sha, path, root):
    return subprocess.run(["git", "-C", str(root), "show", f"{sha}:{path}"], check=True,
                          capture_output=True).stdout


def live(path, sha):
    # A query string the CDN has not seen, so this reads what Pages serves now.
    request = Request(SITE + path + "?deployed=" + sha[:12] + "-" + str(int(time.time())),
                      headers={"User-Agent": "meteor-replay-data", "Cache-Control": "no-cache"})
    try:
        with urlopen(request, timeout=30) as response:
            return response.read()
    except OSError:
        return None


def gh_api(*args):
    out = subprocess.run(["gh", "api", *args], capture_output=True, text=True)
    return out.stdout if out.returncode == 0 else None


def paths_to_check(root, sha, changed=()):
    years = json.loads(git_show(sha, "nights/years.json", root))
    year = max(years)
    index = json.loads(git_show(sha, f"nights/{year}.json", root))
    newest = max(index["nights"])
    picks = ["nights/years.json", f"nights/{year}.json", "nights/featured.json", f"nights/{newest}.json"]
    return picks + [f"nights/{d}.json" for d in sorted(changed)[-5:] if f"nights/{d}.json" not in picks]


def verify(root, sha, paths, wait=900, fetch=live, api=gh_api, sleep=time.sleep, log=print):
    """True once every path on the live site matches sha. Requests Pages builds as needed."""
    expected = {p: git_show(sha, p, root) for p in paths}
    deadline, asked = time.monotonic() + wait, None
    while True:
        stale = [p for p, body in expected.items() if fetch(p, sha) != body]
        if not stale:
            log(f"Live site matches {sha[:7]}:", ", ".join(paths))
            return True
        if time.monotonic() >= deadline:
            log(f"::error::After {wait} s the live site still serves old copies of: {', '.join(stale)}")
            return False
        latest = api(f"repos/{REPO}/pages/builds/latest")
        build = json.loads(latest) if latest else {}
        building = build.get("status") in ("queued", "building")
        if not building and (asked is None or time.monotonic() - asked > 300):
            log(f"Live site is behind ({len(stale)} files); last Pages build: "
                f"{build.get('status')} {str(build.get('commit'))[:7]}. Requesting a build.")
            api("-X", "POST", f"repos/{REPO}/pages/builds")
            asked = time.monotonic()
        sleep(30)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--sha", default="HEAD")
    parser.add_argument("--report", type=Path, help="The pass report, for the nights it changed")
    parser.add_argument("--wait", type=int, default=900)
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    sha = subprocess.run(["git", "-C", str(root), "rev-parse", args.sha], check=True,
                         capture_output=True, text=True).stdout.strip()
    changed = []
    if args.report and args.report.exists():
        report = json.loads(args.report.read_text())
        changed = report.get("new", []) + report.get("revised", [])
    sys.exit(0 if verify(root, sha, paths_to_check(root, sha, changed), args.wait) else 1)


if __name__ == "__main__":
    main()

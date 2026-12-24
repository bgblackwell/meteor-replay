"""Keep one GitHub issue open per problem the last pass reported, and close it when it clears.

GitHub emails only people who watch the repository, are assigned or are mentioned, so each
issue assigns and mentions Ben. Titles are the key: "Data held: DATE" for a
held night, "Data alert: GMN unreachable" and "Data alert: archive stale".
"""
import argparse
import json
import os
from pathlib import Path
import subprocess

PREFIXES = ("Data held: ", "Data alert: ")
TITLES = {"offline": "Data alert: GMN unreachable", "stale": "Data alert: archive stale"}
HELP = {
    "held": ("The night was left as it was. If GMN really revised it, run the Data workflow by hand "
             "(Actions → Data → Run workflow) with \"allow drops\" ticked. This issue closes itself "
             "once the night is rebuilt."),
    "offline": "Each hourly pass keeps trying. This issue closes itself on the first pass that reaches GMN.",
    "stale": ("Check the latest Data runs and GMN's daily files. This issue closes itself when a newer "
              "night is published."),
}


def wanted(report):
    """{title: body} for every problem in a pass report."""
    out = {f"Data held: {day}": f"GMN's latest data would change the published night of {day}: {reason}.\n\n"
           + HELP["held"] for day, reason in report.get("held", {}).items()}
    for key, message in report.get("alerts", {}).items():
        out[TITLES[key]] = message + ".\n\n" + HELP[key]
    return out


def gh(*args):
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def sync(report, run=gh, log=print):
    """Open missing issues and close resolved ones. Returns (opened, closed) titles."""
    want = wanted(report)
    issues = json.loads(run("issue", "list", "--state", "open", "--limit", "200", "--json", "number,title"))
    have = {i["title"]: i["number"] for i in issues if i["title"].startswith(PREFIXES)}
    opened = [t for t in want if t not in have]
    closed = [t for t in have if t not in want]
    owner = os.environ.get("GITHUB_REPOSITORY_OWNER") or "bgblackwell"
    for title in opened:
        run("issue", "create", "--title", title, "--assignee", owner, "--body", f"@{owner} {want[title]}")
        log("Opened issue:", title)
    for title in closed:
        run("issue", "close", str(have[title]), "--comment", "Resolved on the latest Data pass.")
        log("Closed issue:", title)
    return opened, closed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    sync(json.loads(args.report.read_text()))


if __name__ == "__main__":
    main()

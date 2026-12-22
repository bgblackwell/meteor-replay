#!/usr/bin/env python3
"""Cut a Meteor Replay release. VERSION is the single source of truth.

  python3 release.py check
      Confirm every version stamp in index.html matches VERSION. Run before any push.

  python3 release.py 0.27.2 "fix the timeline label on phones"
  python3 release.py 0.28.0-beta.1 "first beta round"
      Set VERSION, update every stamp in index.html, add a CHANGELOG line,
      commit as Ben (GitHub no-reply address) and create the annotated tag v0.27.2.
      Never pushes: it prints the push command for when Ben says "publish".

Python 3.9, no dependencies. See RELEASING.md.
"""
import datetime
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
NAME, EMAIL = "Ben", "42016255+bgblackwell@users.noreply.github.com"
SEMVER = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$")
VER = r"[0-9][0-9A-Za-z.\-]*"
# Every place a version lives in index.html: asset ?v= stamps and the feedback form's
# pre-filled "Version" answer (Google Form entry 1559686126).
STAMPS = [
    (re.compile(r"(\?v=)(" + VER + ")"), "?v="),
    (re.compile(r"(entry\.1559686126=v)(" + VER + ")"), "feedback version"),
]


def path(name):
    return os.path.join(ROOT, name)


def read(name):
    with open(path(name), encoding="utf-8") as f:
        return f.read()


def write(name, text):
    with open(path(name), "w", encoding="utf-8") as f:
        f.write(text)


def git(*args):
    return subprocess.run(["git", "-C", ROOT] + list(args), check=True,
                          capture_output=True, text=True).stdout.strip()


def key(v):
    """Sort key: 0.28.0-beta.1 < 0.28.0-beta.2 < 0.28.0."""
    m = SEMVER.match(v)
    major, minor, patch, pre = m.groups()
    parts = []
    for p in (pre or "").split("."):
        parts.append((0, int(p), "") if p.isdigit() else (1, 0, p))
    return (int(major), int(minor), int(patch), 0 if pre else 1, parts)


def stamps(html):
    found = []
    for rx, label in STAMPS:
        found += [(label, m.group(2)) for m in rx.finditer(html)]
    return found


def check():
    version = read("VERSION").strip()
    found = stamps(read("index.html"))
    wrong = [(label, v) for label, v in found if v != version]
    labels = {label for label, _ in found}
    missing = [label for _, label in STAMPS if label not in labels]
    if wrong or missing:
        for label, v in wrong:
            print("index.html %s says %s, VERSION says %s" % (label, v, version))
        for label in missing:
            print("index.html has no %s stamp" % label)
        return 1
    print("OK: VERSION %s matches all %d stamps in index.html" % (version, len(found)))
    return 0


def release(new, summary):
    if not SEMVER.match(new):
        sys.exit("Use a version like 0.27.2 or 0.28.0-beta.1 (no leading v).")
    if not summary.strip():
        sys.exit("Give a one-line summary of the release.")
    if git("status", "--porcelain"):
        sys.exit("The working tree has uncommitted changes. Commit or set them aside first.")
    if check() != 0:
        sys.exit("Fix the mismatched stamps above before releasing.")
    old = read("VERSION").strip()
    if key(new) <= key(old):
        sys.exit("%s is not newer than the current %s." % (new, old))
    tag = "v" + new
    if git("tag", "-l", tag):
        sys.exit("Tag %s already exists." % tag)

    html = read("index.html")
    for rx, _ in STAMPS:
        html = rx.sub(lambda m: m.group(1) + new, html)
    write("index.html", html)
    write("VERSION", new + "\n")

    summary = summary.strip()
    summary = summary[0].upper() + summary[1:]
    line = "- **%s** (%s): %s" % (new, datetime.date.today().isoformat(), summary)
    log = read("CHANGELOG.md")
    first = log.find("\n- ")
    log = log + line + "\n" if first < 0 else log[:first + 1] + line + "\n" + log[first + 1:]
    write("CHANGELOG.md", log)

    if check() != 0:
        sys.exit("Stamps still mismatched after the update; nothing committed. Run git checkout -- . to undo.")
    message = "%s: %s" % (tag, summary[0].lower() + summary[1:])
    who = ["-c", "user.name=" + NAME, "-c", "user.email=" + EMAIL]
    git("add", "VERSION", "index.html", "CHANGELOG.md")
    git(*who, "commit", "-m", message)
    git(*who, "tag", "-a", tag, "-m", message)
    branch = git("rev-parse", "--abbrev-ref", "HEAD")
    print("Committed and tagged %s. Nothing was pushed." % tag)
    print("Test it, then when Ben says publish:")
    print("  git push origin %s %s" % (branch, tag))


if __name__ == "__main__":
    args = sys.argv[1:]
    if args == ["check"]:
        sys.exit(check())
    if len(args) == 2:
        release(args[0], args[1])
    else:
        sys.exit(__doc__)

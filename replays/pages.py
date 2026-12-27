#!/usr/bin/env python3
"""Build the standalone replay pages, replays/SLUG/index.html, and their share pictures.

  python3 replays/pages.py          Check pages.json against nights/, then write every page
                                    and list the pages in sitemap.xml.
  python3 replays/pages.py images   Draw the share pictures too (needs Google Chrome).
  python3 replays/pages.py check    Change nothing. Fail if a page is out of date or its
                                    numbers no longer match the recorded night. Run it
                                    before every release, because nights can be revised.

To add a page, add a record to pages.json, run "images", look at it, and check every
number in its story by hand. A slug is part of a public address: never change one.
"city" is null for Albuquerque, or "lat,lon" for another named place, whose "meteors"
must then be filled in because its nights are not in nights/.

A record with "hall": true shares its slug with a Hall of Fame pick and opens that replay.
Its picture shows the pick's real paths. Its numbers are checked by hall/check.cjs.

Python 3.9, no dependencies.
"""
import base64
import html
import json
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path
from string import Template

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SITE = "https://meteorreplay.com/"
CHROMES = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
           "google-chrome", "chromium", "chrome"]


def long_date(day):
    day = date.fromisoformat(day)
    return f"{day:%B} {day.day}, {day.year}"


def records():
    pages = json.loads((HERE / "pages.json").read_text("utf-8"))
    slugs = [p["slug"] for p in pages]
    if len(set(slugs)) != len(slugs) or not all(re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", s) for s in slugs):
        sys.exit("Slugs must be unique, lower case words joined by hyphens.")
    return pages


def hall_picks():
    return {p["slug"]: p for p in json.loads((ROOT / "hall" / "picks.json").read_text("utf-8"))}


def recount(page):
    """The numbers a page quotes, straight from the recorded night."""
    sys.path.insert(0, str(ROOT))
    import trim
    night = json.loads((ROOT / "nights" / (page["date"] + ".json")).read_text("utf-8"))
    seen = [row for row in night["meteors"] if trim.visible_mag(row) is not None]
    facts = {"meteors": len(seen)}
    if page.get("shower"):
        facts["matched"] = sum(row[2] == page["shower"] for row in seen)
    if page.get("meteor"):
        row = next((row for row in seen if row[0] == page["meteor"]), None)
        if row is None:
            sys.exit(f"{page['slug']}: meteor {page['meteor']} is not in that night.")
        facts.update(mag=round(trim.visible_mag(row), 1), seconds=row[9], degrees=round(trim.sky_span(row)))
    return facts


def verify(pages):
    wrong, picks = [], hall_picks()
    for page in pages:
        if page.get("hall"):
            pick = picks.get(page["slug"], {})
            same = [page[k] == pick.get(p) for k, p in (("title", "title"), ("place", "place"), ("date", "night"))]
            if not all(same):
                wrong.append(f"{page['slug']}: title, place or date differs from hall/picks.json")
        elif page["city"] is None:
            facts = recount(page)
            wrong += [f"{page['slug']}: {k} is {v} in the night, {page['facts'].get(k)} in pages.json"
                      for k, v in facts.items() if page["facts"].get(k) != v]
    if wrong:
        sys.exit("Update pages.json, and any story that quotes the number:\n  " + "\n  ".join(wrong))


def render(page):
    day, title, place, meteor = page["date"], page["title"], page["place"], page.get("meteor")
    when, whole = long_date(day), ""
    if page.get("hall"):
        play, label, few = "/?replay=" + page["slug"], "Watch replay", bool(hall_picks()[page["slug"]]["tracks"])
        line, seen = "Seen from " + place, f"Seen from {place} on the night of {when}."
    else:
        city = "#city=" + page["city"] if page["city"] else ""
        night, few = f"/?night={day}{city}", bool(meteor)
        play, label = night, "Watch this night"
        if meteor:
            play, label = f"/?night={day}&meteor={meteor}{city}", "Watch fireball"
            whole = '\n      <a class="button" href="%s">Watch full night</a>' % html.escape(night)
        line, seen = f"{page['facts']['meteors']:,} meteors over {place}", f"Recorded over {place} on the night of {when}."
    logo = re.search(r'(<svg\b[^>]*\bid="logo"[^>]*>.*?</svg>)', (ROOT / "index.html").read_text("utf-8"), re.S).group(1)
    streaks = ("The recorded paths" if page.get("hall") else "One bright streak" if few else "Blue-white streaks")
    values = dict(
        title=title, date=when, story=page["story"], line=line, play=play, label=label,
        description=f"{page['story']} {seen}", page_title=f"{title}, {when}: {place} | Meteor Replay",
        url=f"{SITE}replays/{page['slug']}/",
        alt=f"{title}. {when}. Meteor Replay, {place}. {streaks} on a starry sky, an illustration.")
    values = {k: html.escape(v) for k, v in values.items()}
    return Template((HERE / "template.html").read_text("utf-8")).substitute(values, logo=logo, whole=whole)


def sitemap(pages):
    urls = [SITE] + [f"{SITE}replays/{p['slug']}/" for p in pages]
    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
            + "".join(f"  <url><loc>{u}</loc></url>\n" for u in urls) + "</urlset>\n")


def outputs(pages):
    files = {HERE / p["slug"] / "index.html": render(p) for p in pages}
    files[ROOT / "sitemap.xml"] = sitemap(pages)
    return files


def draw(pages):
    chrome = next((c for c in map(shutil.which, CHROMES) if c), None)
    if not chrome:
        sys.exit("Drawing the pictures needs Google Chrome.")
    art = (HERE / "art.html").read_text("utf-8")
    for page in pages:
        info = dict(title=page["title"], date=long_date(page["date"]), place=page["place"],
                    seed=page["seed"], fireball=bool(page.get("meteor")))
        if page.get("hall"):
            pick = hall_picks()[page["slug"]]
            info.update(paths=pick["art"], few=bool(pick["tracks"]))
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "art.html"
            source.write_text(art.replace("/*PAGE*/null", json.dumps(info)), "utf-8")
            dom = subprocess.run([chrome, "--headless=new", "--disable-gpu", "--no-first-run",
                                  "--user-data-dir=" + folder + "/profile", "--virtual-time-budget=5000",
                                  "--dump-dom", source.as_uri()],
                                 check=True, capture_output=True, text=True, timeout=60).stdout
        picture = re.search(r"data:image/jpeg;base64,([A-Za-z0-9+/=]+)", dom)
        if not picture:
            sys.exit(f"{page['slug']}: Chrome drew no picture.")
        target = HERE / page["slug"] / "share.jpg"
        target.parent.mkdir(exist_ok=True)
        target.write_bytes(base64.b64decode(picture.group(1)))
        print("Drew", target.relative_to(ROOT))


def main(args):
    if args not in ([], ["images"], ["check"]):
        sys.exit(__doc__)
    pages = records()
    verify(pages)
    if args == ["images"]:
        draw(pages)
    missing = [p["slug"] for p in pages if not (HERE / p["slug"] / "share.jpg").exists()]
    if missing:
        sys.exit("No share picture for " + ", ".join(missing) + '. Run "images".')
    files = outputs(pages)
    if args == ["check"]:
        stale = [str(f.relative_to(ROOT)) for f, text in files.items()
                 if not f.exists() or f.read_text("utf-8") != text]
        if stale:
            sys.exit("Out of date, run python3 replays/pages.py: " + ", ".join(stale))
    else:
        for f, text in files.items():
            f.write_text(text, "utf-8")
    print(f"OK: {len(pages)} replay pages are up to date")


if __name__ == "__main__":
    sys.dont_write_bytecode = True
    main(sys.argv[1:])

"""Checks a nights/ folder the way the browser will read it. Standard library only.

validate_night and validate_index are ports of validateNight and checkIndex in
night.js, and validate_featured of the Featured check there, so anything that passes
here also loads in the app. check_archive adds what the app takes on trust: index
counts and brightness recomputed from each night (trim.summary is the Python twin of
what the app counts as visible), Featured picks that still exist, and the shower
example replays named in sky.js.
"""
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent.parent
NIGHT_KEY = re.compile(r"^\d{4}-\d\d-\d\d$")
CODE = re.compile(r"^[A-Za-z0-9]{0,12}$")
AWARDS = {"brightest", "longest", "widest", "combined"}
WIDTH = 28
MAX_METEORS = 40000


class Invalid(ValueError):
    pass


def finite(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def valid_key(key):
    if not isinstance(key, str) or not NIGHT_KEY.match(key):
        return False
    try:
        return datetime.strptime(key, "%Y-%m-%d").strftime("%Y-%m-%d") == key
    except ValueError:
        return False


def validate_night(data, key, zone):
    """night.js validateNight. zone: the place's ZoneInfo."""
    fail = lambda why: Invalid(f"{key}: {why}")
    if not isinstance(data, dict):
        raise fail("not an object")
    start, dusk, dawn = data.get("start"), data.get("dusk"), data.get("dawn")
    showers, meteors = data.get("showers"), data.get("meteors")
    try:
        noon = datetime.fromisoformat(start)
    except (TypeError, ValueError):
        raise fail("bad start") from None
    if (data.get("date") != key or noon.tzinfo is None
            or noon.astimezone(timezone.utc).date().isoformat() != key
            or noon.astimezone(zone).strftime("%H:%M:%S") != "12:00:00"
            or not all(isinstance(v, int) and not isinstance(v, bool) for v in (dusk, dawn))
            or dusk % 60 or dawn % 60 or not 0 < dusk < 36000 or not 36000 < dawn <= 25 * 3600
            or not isinstance(showers, dict)
            or not all(re.match(r"^[A-Za-z0-9]{1,12}$", c) and isinstance(n, str) and n.strip()
                       for c, n in showers.items())
            or not isinstance(meteors, list)):
        raise fail("invalid night metadata")
    if len(meteors) > MAX_METEORS:
        raise fail(f"{len(meteors)} meteors")
    ids, previous = set(), dusk
    for row in meteors:
        if (not isinstance(row, list) or len(row) != WIDTH or not isinstance(row[0], str)
                or not row[0].strip() or row[0] in ids or not finite(row[1])
                or row[1] < previous or row[1] >= dawn or not isinstance(row[2], str)
                or not CODE.match(row[2]) or not all(finite(v) for v in row[3:12])
                or abs(row[3]) > 90 or abs(row[6]) > 90 or abs(row[4]) > 180
                or abs(row[7]) > 180 or row[5] < 0 or row[8] < 0 or row[9] <= 0):
            raise fail(f"invalid or unordered meteor {row[0] if isinstance(row, list) and row else '?'}")
        ids.add(row[0])
        previous = row[1]


def validate_index(index, year):
    """night.js checkIndex."""
    known = lambda v: v is None or finite(v)
    clock = lambda v: isinstance(v, str) and re.match(r"^\d\d:\d\d$", v)
    in_year = lambda d: valid_key(d) and d.startswith(year + "-")
    if (not isinstance(index, dict) or not isinstance(index.get("nights"), dict)
            or not isinstance(index.get("peaks"), dict)
            or not all(in_year(d) and isinstance(n, dict) and isinstance(n.get("meteors"), int)
                       and n["meteors"] >= 0 and known(n.get("brightest"))
                       and clock(n.get("sunset")) and clock(n.get("sunrise"))
                       and ("fireball" not in n or (isinstance(n["fireball"], str) and finite(n.get("brightest"))))
                       for d, n in index["nights"].items())
            or not all(in_year(d) and isinstance(name, str) and name for d, name in index["peaks"].items())):
        raise Invalid(f"{year}.json: invalid night index")


def validate_featured(picks):
    """night.js loadPicks."""
    if not isinstance(picks, list) or not all(
            isinstance(p, dict) and valid_key(p.get("date")) and (
                isinstance(p.get("id"), str) and isinstance(p.get("time"), str) and p.get("award") in AWARDS
                and all(finite(p.get(k)) for k in ("mag", "seconds", "degrees"))
                if p.get("id") else isinstance(p.get("name"), str) and isinstance(p.get("count"), int))
            for p in picks):
        raise Invalid("featured.json: invalid featured list")


def shower_examples(sky_js=ROOT / "sky.js"):
    """SHOWER_EXAMPLES from sky.js: {code: {date, id, seconds}}."""
    text = Path(sky_js).read_text()
    block = text[text.index("const SHOWER_EXAMPLES = {"):]
    block = block[:block.index("};")]
    found = {code: dict(date=d, id=i, seconds=float(s)) for code, d, i, s in re.findall(
        r'(\w+): \{ date: "([\d-]+)", id: "([^"]+)", seconds: ([\d.]+) \}', block)}
    if len(found) != block.count("date:"):
        raise Invalid("sky.js: could not read every shower example")
    return found


def example_problem(data, example, code, visible_mag):
    """Why this night no longer supports a shower example, or None."""
    row = next((r for r in data["meteors"] if r[0] == example["id"]), None)
    if row is None:
        return f"{code} example {example['id']} is gone"
    if row[2] != code:
        return f"{code} example {example['id']} is now {row[2] or 'sporadic'}"
    if round(row[9], 2) != example["seconds"]:
        return f"{code} example {example['id']} now lasts {row[9]} s, not {example['seconds']}"
    if visible_mag(row) is None:
        return f"{code} example {example['id']} is no longer visible"
    return None


def check_archive(folder, trim, examples=None):
    """Everything the app reads from folder, against each other and the night files.

    trim is the build module (for summary, visible_mag and the place's zone).
    examples: {code: example} or None to read sky.js. Returns the number of nights.
    """
    folder = Path(folder)
    nights = {p.stem: p for p in folder.glob("????-??-??.json")}
    years = json.loads((folder / "years.json").read_text())
    if not isinstance(years, list) or sorted(years) != sorted({n[:4] for n in nights}):
        raise Invalid("years.json does not match the night files")
    data = {}
    for key, path in sorted(nights.items()):
        data[key] = json.loads(path.read_text())
        validate_night(data[key], key, trim.ZONE)
    listed = {}
    for year in years:
        index = json.loads((folder / (year + ".json")).read_text())
        validate_index(index, year)
        listed.update(index["nights"])
    if set(listed) != set(nights):
        raise Invalid("year indexes do not match the night files")
    for key, entry in listed.items():
        if trim.summary(data[key]) != entry:
            raise Invalid(f"{key}: index entry {entry} does not match the night")
    picks = json.loads((folder / "featured.json").read_text())
    validate_featured(picks)
    if not picks or len(picks) > 10:
        raise Invalid(f"featured.json has {len(picks)} picks")
    for p in picks:
        night = data.get(p["date"])
        if night is None:
            raise Invalid(f"featured {p['date']} has no night file")
        if p.get("id"):
            row = next((r for r in night["meteors"] if r[0] == p["id"]), None)
            mag = row and trim.visible_mag(row)
            if mag is None or round(mag, 1) != p["mag"] or row[9] != p["seconds"]:
                raise Invalid(f"featured meteor {p['id']} on {p['date']} does not match the night")
        elif listed[p["date"]]["meteors"] != p["count"] or night["showers"].get(p["code"]) != p["name"]:
            raise Invalid(f"featured shower night {p['date']} does not match the night")
    for code, example in (shower_examples() if examples is None else examples).items():
        night = data.get(example["date"])
        problem = "night is missing" if night is None else example_problem(night, example, code, trim.visible_mag)
        if problem:
            raise Invalid(f"shower example {code} on {example['date']}: {problem}")
    return len(nights)

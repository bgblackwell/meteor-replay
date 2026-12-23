"""Bring nights/ up to date with GMN. Python 3.9+, standard library only.

Run by .github/workflows/data.yml every hour. Each pass:

1. Reads GMN's monthly directory listing (one small request) and compares every
   monthly summary with pipeline/gmn-manifest.json. A file whose listed time or size
   moved, and the two newest months every time, get a HEAD request for the exact ETag.
2. Downloads only the months whose ETag changed (gzip), checks each is complete and
   was not replaced while downloading, and checks GMN's schema.
3. Rebuilds every evening those months cover, twice, and stops unless both builds
   match byte for byte. New evenings appear as soon as GMN's summary includes them
   (trim.SETTLE after sunrise); revisions to any month, old or new, are caught the
   same way.
4. Checks every written night and every index, then copies the results into nights/
   and writes the manifest. Nothing in nights/ changes if any step fails.

A network failure only skips the pass (the manifest is left as it was, so the next
pass tries again). A schema change, a corrupt file or a failed check stops with an
error so the run fails and GitHub sends an email.
"""
import argparse
from datetime import datetime
import gzip
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import trim  # noqa: E402

MANIFEST = ROOT / "pipeline" / "gmn-manifest.json"
AGENT = "meteor-replay-data (+https://github.com/bgblackwell/meteor-replay)"
LISTED = re.compile(r'href="traj_summary_monthly_(\d{6})\.txt">[^<]*</a>\s+(\S+ \S+)\s+(\S+)')
MAX_METEORS = 40000
PAUSE = 1
WIDTH = 28  # fields per meteor row, as trim.trim writes them


class Offline(Exception):
    """GMN could not be reached; try again next pass."""


def request(url, method="GET", headers=None, timeout=60):
    time.sleep(PAUSE)  # at most one request a second, to stay well inside GMN's rate limit
    headers = {"User-Agent": AGENT, **(headers or {})}
    for attempt in range(4):
        try:
            return urlopen(Request(url, method=method, headers=headers), timeout=timeout)
        except HTTPError as error:
            # GMN answers 429 when asked too quickly; wait as long as it says.
            if (error.code < 500 and error.code != 429) or attempt == 3:
                raise Offline(f"{url}: HTTP {error.code}") from error
            if error.code == 429:
                time.sleep(min(int(error.headers.get("Retry-After") or 60), 300))
                continue
        except (URLError, OSError) as error:
            if attempt == 3:
                raise Offline(f"{url}: {error}") from error
        time.sleep(10 * 2 ** attempt)


def listing():
    """{"YYYYMM": "date time size"} from GMN's monthly directory index."""
    with request(trim.GMN) as response:
        text = response.read().decode("utf-8", "replace")
    found = {m: f"{when} {size}" for m, when, size in LISTED.findall(text)}
    if "201812" not in found or len(found) < 12:
        raise ValueError("GMN's monthly listing no longer looks like a file index")
    return found


def head(month):
    with request(trim.GMN + f"traj_summary_monthly_{month}.txt", "HEAD") as response:
        return dict(etag=response.headers["ETag"], length=int(response.headers["Content-Length"]),
                    modified=response.headers["Last-Modified"])


def download(month, folder, expected):
    """Fetch one monthly summary (gzip on the wire) and confirm it is the expected file."""
    path = folder / f"traj_summary_monthly_{month}.txt"
    for attempt in range(3):
        try:
            with request(trim.GMN + path.name, headers={"Accept-Encoding": "gzip"}, timeout=300) as src, \
                    path.open("wb") as dst:
                body = gzip.GzipFile(fileobj=src) if src.headers.get("Content-Encoding") == "gzip" else src
                shutil.copyfileobj(body, dst, 1 << 20)
        except (OSError, EOFError) as error:
            if attempt == 2:
                raise Offline(f"{path.name}: {error}") from error
            time.sleep(30)
            continue
        if path.stat().st_size != expected["length"]:
            raise Offline(f"{path.name}: got {path.stat().st_size} bytes, expected {expected['length']}")
        if head(month)["etag"] != expected["etag"]:
            raise Offline(f"{path.name} was replaced during the download")
        return path
    raise Offline(path.name)


def changes(manifest, listed):
    """Return ({month: new manifest entry}, {month: HEAD result}) for months that moved."""
    entries, changed = {}, {}
    newest = sorted(listed)[-2:]
    for month, line in sorted(listed.items()):
        old = manifest.get(month)
        if old and old.get("listed") == line and month not in newest:
            entries[month] = old
            continue
        now = head(month)
        entries[month] = dict(now, listed=line)
        if not old or old.get("etag") != now["etag"]:
            changed[month] = now
    return entries, changed


def affected(changed, listed, now):
    """Complete evenings that read from any changed month and whose months all exist."""
    days = set()
    for year in sorted({int(m[:4]) for m in changed} | {int(m[:4]) - 1 for m in changed if m.endswith("01")}):
        for day in trim.evenings(year, now):
            months = set(trim.months_needed([day]))
            if months & changed.keys() and months <= listed.keys():
                days.add(day)
    return days


def check_night(path):
    data = json.loads(path.read_text())
    if set(data) != {"date", "start", "dusk", "dawn", "meteors", "showers"} or data["date"] != path.stem:
        raise ValueError(f"{path.name}: unexpected fields")
    if not 0 < data["dusk"] < data["dawn"] <= 86400 + 3600:
        raise ValueError(f"{path.name}: dusk/dawn out of range")
    meteors = data["meteors"]
    if len(meteors) > MAX_METEORS:
        raise ValueError(f"{path.name}: {len(meteors)} meteors")
    times = [row[1] for row in meteors]
    if any(len(row) != WIDTH for row in meteors) or times != sorted(times):
        raise ValueError(f"{path.name}: malformed rows")
    if times and not (data["dusk"] <= times[0] and times[-1] < data["dawn"] + 1):
        raise ValueError(f"{path.name}: meteor outside the night")
    if not all(isinstance(code, str) and isinstance(name, str) for code, name in data["showers"].items()):
        raise ValueError(f"{path.name}: bad shower names")


def check_indexes(folder):
    nights = {p.stem for p in folder.glob("????-??-??.json")}
    years = json.loads((folder / "years.json").read_text())
    if sorted(years) != sorted({n[:4] for n in nights}):
        raise ValueError("years.json does not match the night files")
    listed = set()
    for year in years:
        listed |= set(json.loads((folder / (year + ".json")).read_text())["nights"])
    if listed != nights:
        raise ValueError("year indexes do not match the night files")
    featured = json.loads((folder / "featured.json").read_text())
    if not featured or any(entry["date"] not in nights for entry in featured):
        raise ValueError("featured.json names a night that does not exist")


def run(manifest_path, output, report, allow_drops=False, today=None):
    manifest = json.loads(manifest_path.read_text())["files"] if manifest_path.exists() else {}
    listed = listing()
    entries, changed = changes(manifest, listed)
    for month, now in changed.items():
        old = manifest.get(month)
        if old and old["length"] > 1 << 20 and now["length"] < old["length"] / 2 and not allow_drops:
            raise ValueError(f"GMN's {month} summary shrank from {old['length']} to {now['length']} bytes")
    days = affected(changed, listed, today or datetime.now(trim.UTC))
    print("Changed GMN months:", " ".join(changed) or "none")
    print("Evenings to rebuild:", len(days))
    result = dict(changed=sorted(changed), new=[], revised=[], held={})
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        cache, first, second = tmp / "gmn", tmp / "first", tmp / "second"
        for folder in (cache, first, second):
            folder.mkdir()
        try:
            catalog = trim.names(trim.fetch(cache, trim.MDC)) if days else {}
        except OSError as error:
            raise Offline(f"IAU shower catalog: {error}") from error
        # One year at a time, so a reprocessing of the whole archive never needs every
        # monthly file on disk at once.
        for year in sorted({d.year for d in days}):
            group = sorted(d for d in days if d.year == year)
            needs = trim.months_needed(group)
            sources = {}
            for month in needs:
                path = cache / f"traj_summary_monthly_{month}.txt"
                if not path.exists():
                    print("Downloading", month)
                    expected = changed.get(month) or entries[month]
                    download(month, cache, expected)
                sources[month] = path
            for folder in (first, second):
                for day in group:
                    existing = output / f"{day}.json"
                    if existing.exists():
                        shutil.copy2(existing, folder / existing.name)
            written, failures = trim.build(group, sources, first, catalog, allow_drops)
            again, _ = trim.build(group, sources, second, catalog, allow_drops, log=lambda *a: None)
            for day in group:
                a, b = first / f"{day}.json", second / f"{day}.json"
                if a.exists() != b.exists() or (a.exists() and a.read_bytes() != b.read_bytes()):
                    raise ValueError(f"Two builds of {day} differ")
            for day, state in written.items():
                check_night(first / f"{day}.json")
                if state != "same":
                    result[state].append(str(day))
            # A night already published that this source can no longer build is kept
            # as it was and reported, never replaced or deleted.
            for day, reason in failures.items():
                if (output / f"{day}.json").exists():
                    result["held"][str(day)] = reason
            # Free the disk before the next year, keeping only months it also needs.
            later = set(trim.months_needed(sorted(d for d in days if d.year > year)))
            for month in needs:
                if month not in later:
                    (cache / f"traj_summary_monthly_{month}.txt").unlink()
        # Every check has passed: move the nights in, then rebuild and check the indexes.
        for day in sorted(set(result["new"]) | set(result["revised"])):
            shutil.copy2(first / f"{day}.json", output / f"{day}.json")
    # Keep the old manifest entry for any month a held night reads from, so every pass
    # tries that night again (and a run with --allow-drops can replace it).
    for day in result["held"]:
        for month in trim.months_needed([datetime.strptime(day, "%Y-%m-%d").date()]):
            if month in manifest:
                entries[month] = manifest[month]
            else:
                entries.pop(month, None)
    if days:
        trim.write_indexes(output)
    check_indexes(output)
    trim.write(manifest_path, dict(source=trim.GMN, files=dict(sorted(entries.items()))))
    for day, reason in sorted(result["held"].items()):
        print("HELD, NOT REPLACED:", day, reason)
    print("New nights:", " ".join(result["new"]) or "none")
    print("Revised nights:", " ".join(result["revised"]) or "none")
    if report:
        report.write_text(json.dumps(result, indent=1) + "\n")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--manifest", type=Path, default=MANIFEST)
    parser.add_argument("--output", type=Path, default=ROOT / "nights")
    parser.add_argument("--report", type=Path, help="Write a JSON summary of the pass here")
    parser.add_argument("--allow-drops", action="store_true",
                        help="Replace a night even if GMN's new summary has under half its meteors")
    args = parser.parse_args()
    try:
        run(args.manifest, args.output, args.report, args.allow_drops)
    except Offline as error:
        # Leave everything as it was; the next pass tries again.
        print(f"::warning::GMN unreachable, skipped this pass: {error}")
        if args.report:
            args.report.write_text(json.dumps(dict(offline=str(error))) + "\n")


if __name__ == "__main__":
    main()

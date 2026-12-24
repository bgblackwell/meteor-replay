"""Reading the Global Meteor Network's trajectory summaries. Standard library only.

Nothing here knows about Albuquerque: it lists GMN's files, says which changed since
a manifest, and downloads them completely or not at all. Building nights for a
place is the caller's job (pipeline/update.py with trim.py today).
"""
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import gzip
from http.client import HTTPException
import re
import shutil
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
import zlib

BASE = "https://globalmeteornetwork.org/data/traj_summary_data/"
AGENT = "meteor-replay-data (+https://github.com/bgblackwell/meteor-replay)"
PAUSE = 1  # seconds before every request: GMN answers 429 to rapid requests
MONTHLY = re.compile(r'href="(traj_summary_monthly_(\d{6})\.txt)">[^<]*</a>\s+(\S+ \S+)\s+(\S+)')
DAILY = re.compile(r'href="(traj_summary_(\d{8})_solrange_([\d.]+)-([\d.]+)\.txt)">[^<]*</a>\s+(\S+ \S+)\s+(\S+)')


class Offline(Exception):
    """GMN could not be reached, or a file changed under us. Try again next pass."""


def retry_after(value):
    """Seconds to wait from a Retry-After header, which may be a number or a date. 1 to 300."""
    try:
        seconds = int(value)
    except (TypeError, ValueError):
        try:
            seconds = (parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds()
        except (TypeError, ValueError):
            seconds = 60
    return max(1, min(seconds, 300))


def request(url, method="GET", headers=None, timeout=60):
    time.sleep(PAUSE)
    headers = {"User-Agent": AGENT, **(headers or {})}
    for attempt in range(4):
        try:
            return urlopen(Request(url, method=method, headers=headers), timeout=timeout)
        except HTTPError as error:
            if (error.code < 500 and error.code != 429) or attempt == 3:
                raise Offline(f"{url}: HTTP {error.code}") from error
            if error.code == 429:
                time.sleep(retry_after(error.headers.get("Retry-After")))
                continue
        except (URLError, OSError, HTTPException) as error:
            if attempt == 3:
                raise Offline(f"{url}: {error}") from error
        time.sleep(10 * 2 ** attempt)


def _index(url):
    try:
        with request(url, headers={"Accept-Encoding": "gzip"}) as response:
            body = response.read()
            if response.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
    except (OSError, EOFError, HTTPException, zlib.error) as error:   # cut off partway
        raise Offline(f"{url}: {error}") from error
    return body.decode("utf-8", "replace")


def monthly_listing():
    """{"YYYYMM": {"name", "listed"}} from GMN's monthly directory index."""
    found = {month: dict(name=name, listed=f"{when} {size}")
             for name, month, when, size in MONTHLY.findall(_index(BASE + "monthly/"))}
    if "201812" not in found or len(found) < 12:
        raise ValueError("GMN's monthly listing no longer looks like a file index")
    return found


def daily_listing():
    """[{"name", "day", "lo", "hi", "listed"}] from GMN's daily index, one per solar-longitude degree."""
    found = [dict(name=name, day=day, lo=float(lo), hi=float(hi), listed=f"{when} {size}")
             for name, day, lo, hi, when, size in DAILY.findall(_index(BASE + "daily/"))]
    if len(found) < 10:
        raise ValueError("GMN's daily listing no longer looks like a file index")
    return found


def head(url):
    with request(url, "HEAD") as response:
        return dict(etag=response.headers["ETag"], length=int(response.headers["Content-Length"]),
                    modified=response.headers["Last-Modified"])


def download(url, path, expected=None):
    """Fetch a file (gzip on the wire). It must have the expected ETag and length
    (from head() when not given) both before and after, or Offline is raised."""
    expected = expected or head(url)
    for attempt in range(3):
        try:
            with request(url, headers={"Accept-Encoding": "gzip"}, timeout=300) as src, path.open("wb") as dst:
                body = gzip.GzipFile(fileobj=src) if src.headers.get("Content-Encoding") == "gzip" else src
                shutil.copyfileobj(body, dst, 1 << 20)
        except (OSError, EOFError, HTTPException, zlib.error) as error:
            if attempt == 2:
                raise Offline(f"{path.name}: {error}") from error
            time.sleep(30)
            continue
        if path.stat().st_size != expected["length"]:
            raise Offline(f"{path.name}: got {path.stat().st_size} bytes, expected {expected['length']}")
        if head(url)["etag"] != expected["etag"]:
            raise Offline(f"{path.name} was replaced during the download")
        return expected
    raise Offline(path.name)


def monthly_changes(manifest, listed, always=()):
    """Compare GMN's monthly files with manifest entries ({month: {etag, length, modified, listed}}).

    Only months whose listed time or size moved, and those in always, get a HEAD request.
    Returns ({month: current entry}, {month: current entry for months whose ETag changed}).
    """
    entries, changed = {}, {}
    for month, item in sorted(listed.items()):
        old = manifest.get(month)
        if old and old.get("listed") == item["listed"] and month not in always:
            entries[month] = old
            continue
        now = dict(head(BASE + "monthly/" + item["name"]), listed=item["listed"])
        entries[month] = now
        if not old or old.get("etag") != now["etag"]:
            changed[month] = now
    return entries, changed


def daily_files_for(listing, lo, hi, days):
    """Daily files from these UTC days ("YYYYMMDD") that together cover solar longitudes
    [lo, hi] (degrees, possibly wrapping at 360). None if GMN has not listed them all yet."""
    span = (hi - lo) % 360
    picks = []
    for f in listing:
        start = (f["lo"] - lo) % 360
        start = start - 360 if start > 180 else start      # a file may begin before lo
        if f["day"] in days and start < span and start + (f["hi"] - f["lo"]) > 0:
            picks.append((start, f))
    covered = 0.0
    for start, f in sorted(picks, key=lambda pair: pair[0]):
        if start > covered + 1e-9:
            return None
        covered = max(covered, start + f["hi"] - f["lo"])
    return [f for _, f in sorted(picks, key=lambda pair: pair[0])] if picks and covered >= span else None

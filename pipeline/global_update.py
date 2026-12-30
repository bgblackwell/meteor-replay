"""Bring the worldwide archive on R2 up to date with GMN. Python 3.9+ and node (or macOS).

    python3 pipeline/global_update.py [--dry-run] [--allow-drops] [--months N] [--report FILE]

Run by .github/workflows/global.yml. It needs no copy of the archive: the bucket's state
file (r2.py) says what is published, and under "gmn" what this job last saw. One pass:

1. Lists GMN's monthly and daily files (two small requests).
2. Revisions: a month whose ETag changed is downloaded and the evenings that read it are
   rebuilt. The two newest months change every hour, so they are checked every HOT_HOURS.
   Older ones are taken as they change, newest first, at most --months in a pass; the rest
   wait for the next pass. An empty bucket is therefore filled by the same passes, and a month
   with evenings from before indexes had a "grid" is rebuilt as if it had changed.
3. Recent evenings that are not complete yet are rebuilt from the few daily files that cover
   them, every pass, so each place gets its night as soon as GMN has settled it there.
4. Every Albuquerque night in what was built must equal the one trim.py builds.
5. r2.push sends only files whose contents changed: tiles, then indexes, then the state.
   It holds an evening that would lose half its meteors, and stops short of the free allowance.

What this job saw is saved in the same write as what it published, so a pass that stops
anywhere is simply done again. If GMN cannot be reached, nothing changes but offline_since.
Anything else unexpected raises, so the run fails and GitHub emails Ben.
"""
import argparse
from concurrent.futures import ProcessPoolExecutor
from datetime import date, datetime, time, timedelta
import json
import os
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "pipeline")]
import adapter  # noqa: E402
import global_tiles  # noqa: E402
import gmn  # noqa: E402
import r2  # noqa: E402
import trim  # noqa: E402
from global_archive import START  # noqa: E402
from update import HOT_HOURS, NEW_DAYS, OFFLINE_ALERT, STALE_ALERT, iso  # noqa: E402

DAY = timedelta(days=1)
MONTHS = 3               # older months rebuilt in one pass
MAX_PUTS = 10_000        # five full months are about 5,100 files; r2.push also checks the free allowance
ALBUQUERQUE = dict(lat=35.08, lon=-106.65, heightKm=1.6, timeZone="America/Denver", name="Albuquerque, NM")


def midnight(day):
    return datetime.combine(day, time(0), trim.UTC)


def complete(day):
    """When every place's part of this evening is settled."""
    return midnight(day) + 2 * DAY + trim.SETTLE


def evenings_of(months, listed, now):
    """Settled evenings that read any of these months, by calendar month."""
    out = {}
    for month in months:
        first = date(int(month[:4]), int(month[4:]), 1)
        for n in range(-1, 31):
            day = first + n * DAY
            need = global_tiles.months(day)
            if day >= START and month in need and need <= listed.keys() and complete(day) <= now:
                out.setdefault(day.strftime("%Y%m"), set()).add(day)
    return out


def build(days, sources, output, catalog):
    """Build these evenings and prove their Albuquerque nights. Returns the evenings built.
    sources is as in global_tiles.build."""
    monthly = all(isinstance(k, str) for k in sources)
    if monthly:       # the file itself may be older than the listing's time suggests
        days = [d for d in days if all(complete(d) <= trim.source_time(sources[m]) for m in global_tiles.months(d))]
    if not days:
        return []
    lines = []
    global_tiles.build(days, sources, output, catalog, edges=False, log=lambda *a: lines.append(a))
    with tempfile.TemporaryDirectory() as folder:
        trim.build(days, sources, Path(folder), catalog, log=lambda *a: None)
        wanted = {p.stem: json.loads(p.read_text()) for p in Path(folder).glob("????-??-??.json")}
    if wanted:
        answers = adapter.load([dict(ALBUQUERQUE, date=d) for d in wanted], output)
        for (day, night), answer in zip(wanted.items(), answers):
            # GMN writes a night's daily files minutes apart. trim.py goes by the newest and the
            # index by the oldest, so just after a night settles only the index may say to wait.
            # That is safe: visitors are told so too, and the next pass has newer files.
            oldest = None if monthly else min(map(trim.source_time, sources[date.fromisoformat(day)]))
            if answer.get("code") == "NOT_SETTLED" and oldest and oldest < trim.bounds(date.fromisoformat(day))[2] + trim.SETTLE:
                continue
            found = answer.get("night") or {}
            found.pop("observer", None)
            if found != night:
                raise ValueError(f"Albuquerque's night of {day} differs from trim.py's: {answer.get('code', 'contents')}")
    return sorted(days)


def alerts(state, now):
    out, seen = {}, state["gmn"]
    if seen["offline_since"] and now - datetime.fromisoformat(seen["offline_since"]) >= OFFLINE_ALERT:
        out["offline"] = f"GMN has been unreachable since {seen['offline_since']}"
    newest = max((d for d, e in state["evenings"].items() if e.get("settled")), default=None)
    if newest and complete(date.fromisoformat(newest) + DAY) + STALE_ALERT < now:
        out["stale"] = f"The newest complete worldwide evening is {newest}; a new one is due every day"
    return out


def run(bucket, usage_now, apply=True, allow_drops=False, months=MONTHS, now=None, jobs=1, log=print):
    now = now or datetime.now(trim.UTC)
    known = r2.read_state(bucket)
    old = known[0]
    seen = {"files": {}, "hot_built": None, "held": {}, "offline_since": None, **old.get("gmn", {})}
    result = dict(name="Global data", changed=[], waiting=0, built=[], pending={})
    with tempfile.TemporaryDirectory() as folder:
        tiles, empty = Path(folder) / "tiles", Path(folder) / "empty"
        tiles.mkdir()
        try:
            after = _pass(old, seen, Path(folder), tiles, result, allow_drops, months, now, jobs, log)
            after["offline_since"] = None
        except gmn.Offline as error:
            log(f"::warning::GMN unreachable, skipped this pass: {error}")
            after, tiles = dict(seen, offline_since=seen["offline_since"] or iso(now)), empty
            result.update(offline=str(error), built=[], changed=[], pending={})

        def remember(todo):
            held = {d: why for d, why in seen["held"].items() if d not in result["built"]}
            return dict(after, held=dict(sorted({**held, **todo["held"]}.items())))

        todo = r2.push(bucket, tiles, apply, allow_drops, MAX_PUTS, now=now, log=log, usage_now=usage_now,
                       known=known, remember=remember)
    result["sent"] = sorted(key.split("/")[1] for key in todo["indexes"])
    result["new"] = [d for d in result["sent"] if d not in old["evenings"]]
    result["files"] = len(todo["tiles"]) + len(todo["indexes"])
    result["held"] = todo["state"]["gmn"]["held"]
    result["alerts"] = alerts(todo["state"], now)
    log(f"Evenings built: {len(result['built'])}, changed: {len(result['sent'])}, new: {len(result['new'])}, "
        f"older months waiting: {result['waiting']}")
    for day, reason in result["pending"].items():
        log("Pending:", day, reason)
    for reason in result["alerts"].values():
        log("::warning::" + reason)
    return result


def _pass(old, seen, folder, tiles, result, allow_drops, limit, now, jobs, log):
    """Build what changed into tiles. Returns what to remember. Raises gmn.Offline."""
    monthly, daily = gmn.monthly_listing(), gmn.daily_listing()
    files, hot = dict(seen["files"]), sorted(monthly)[-2:]
    hot_due = (allow_drops or not seen["hot_built"]
               or now - datetime.fromisoformat(seen["hot_built"]) >= timedelta(hours=HOT_HOURS))
    outdated = {d[:4] + d[5:7] for d, e in old["evenings"].items()
                if e.get("settled") and "grid" not in e and d not in seen["held"]}
    changed, current = {}, {}
    for month in sorted(monthly, reverse=True):
        before, item = files.get(month), monthly[month]
        if month in hot:
            if not hot_due and month not in outdated:
                continue
        elif before and before["listed"] == item["listed"] and month not in outdated:
            continue
        elif len(changed.keys() - set(hot)) >= limit:
            result["waiting"] += 1
            continue
        entry = dict(gmn.head(gmn.BASE + "monthly/" + item["name"]), listed=item["listed"])
        files[month] = current[month] = entry
        if before and before["etag"] == entry["etag"] and month not in outdated:
            continue
        if (before and before["length"] > 1 << 20 and entry["length"] < before["length"] / 2 and not allow_drops):
            raise ValueError(f"GMN's {month} summary shrank from {before['length']} to {entry['length']} bytes")
        changed[month] = entry
    result["changed"] = sorted(changed)
    groups = evenings_of(changed, monthly, now)
    if allow_drops:
        for day in map(date.fromisoformat, seen["held"]):
            groups.setdefault(day.strftime("%Y%m"), set()).add(day)
    log("Changed GMN months:", " ".join(result["changed"]) or "none", "· evenings to rebuild:",
        sum(map(len, groups.values())))

    def recent():
        """Evenings whose first places could be settled and that are not complete on R2."""
        for n in range(NEW_DAYS, -1, -1):
            day = now.date() - n * DAY
            if midnight(day) + timedelta(hours=12) + trim.SETTLE <= now and str(day) not in result["built"] \
                    and not old["evenings"].get(str(day), {}).get("settled"):
                yield day

    cache = folder / "gmn"
    cache.mkdir()

    def fetch(kind, name, expected=None):
        path = cache / name
        if not path.exists():
            log("Downloading", name)
            gmn.download(gmn.BASE + kind + "/" + name, path, expected)
        return path

    catalog = {}
    if groups or any(recent()):
        try:
            catalog = trim.names(trim.fetch(cache, trim.MDC))
        except OSError as error:
            raise gmn.Offline(f"IAU shower catalog: {error}") from error

    # Newest first, a few months at a time, dropping each file once nothing needs it.
    order = sorted(groups, reverse=True)
    needs = {g: {m for d in groups[g] for m in global_tiles.months(d)} for g in order}
    with ProcessPoolExecutor(jobs) if jobs > 1 else Here() as pool:
        for at in range(0, len(order), jobs):
            batch, work = order[at:at + jobs], []
            for group in batch:
                sources = {m: fetch("monthly", monthly[m]["name"], current.get(m)) for m in sorted(needs[group])}
                work.append(pool.submit(build, sorted(groups[group]), sources, tiles, catalog))
            for job in work:
                result["built"] += map(str, job.result())
            for month in set().union(*(needs[g] for g in batch)) - set().union(*(needs[g] for g in order[at + jobs:])):
                (cache / monthly[month]["name"]).unlink()

    for day in list(recent()):
        start, end = midnight(day), min(midnight(day) + 2 * DAY, now - trim.SETTLE)
        names = gmn.daily_files_for(daily, trim.solar_longitude(start), trim.solar_longitude(end),
                                    {(day + n * DAY).strftime("%Y%m%d") for n in range(-1, 4)})
        if not names:
            result["pending"][str(day)] = "GMN has not listed its daily files for this evening yet"
            continue
        build([day], {day: [fetch("daily", f["name"]) for f in names]}, tiles, catalog)
        index = tiles / str(day) / "index.json.gz"
        if global_tiles.unpack(index)["tiles"]:
            result["built"].append(str(day))
        else:
            for path in index.parent.iterdir():
                path.unlink()
            result["pending"][str(day)] = "GMN's daily files have no meteors for this evening yet"
    result["built"].sort()
    return dict(seen, files=dict(sorted(files.items())), hot_built=iso(now) if hot_due else seen["hot_built"])


class Here:
    """An executor that does the work at once, in this process."""
    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def submit(self, work, *args):
        answer = work(*args)
        return type("Done", (), {"result": staticmethod(lambda: answer)})


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="build and compare, but send nothing")
    parser.add_argument("--allow-drops", action="store_true", help="accept held evenings, and recheck the newest months now")
    parser.add_argument("--months", type=int, default=MONTHS, help="older months to rebuild in this pass")
    parser.add_argument("--jobs", type=int, default=os.cpu_count() or 1)
    parser.add_argument("--report", type=Path, help="write a JSON summary of the pass here")
    args = parser.parse_args()
    try:
        result = run(r2.Bucket.from_environment(), r2.current_usage, not args.dry_run, args.allow_drops,
                     args.months, jobs=args.jobs)
    except r2.Failed as error:
        print("FAILED:", error, file=sys.stderr)
        return 1
    if args.report:
        args.report.write_text(json.dumps(result, indent=1) + "\n")


if __name__ == "__main__":
    sys.exit(main())

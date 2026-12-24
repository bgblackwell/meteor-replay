"""Bring nights/ up to date with GMN. Python 3.9+, standard library only.

Run by .github/workflows/data.yml every hour. One pass:

1. Lists GMN's monthly and daily files (two small requests).
2. New nights: every evening at least trim.SETTLE past sunrise that has no night file
   yet (within NEW_DAYS) is built from the one or two small daily files that cover
   it. A night that cannot be built yet stays pending and is tried on every pass,
   whether or not GMN's files changed.
3. Revisions: a month whose ETag changed is downloaded and every evening it covers is
   rebuilt. The two newest months change every hour while GMN re-solves recent
   nights, so they are rebuilt at most every HOT_HOURS; older months as soon as they
   change (GMN reprocessing its archive).
4. Everything is built twice and must match byte for byte. A published night that
   would lose half its meteors, or a shower example sky.js replays, is held: kept as
   it was and reported until GMN restores it or a run with --allow-drops accepts it.
5. The result is checked as a whole in a staging copy (pipeline/validate.py: the
   browser's own checks, counts, Featured, examples) before nights/ changes.

The state between passes is pipeline/gmn-manifest.json. A network failure changes
nothing but the offline_since time; a schema change, a corrupt file or a failed
check raises, so the run fails and GitHub emails Ben.
"""
import argparse
from datetime import datetime, timedelta
import json
from pathlib import Path
import shutil
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "pipeline"))
import trim  # noqa: E402
import gmn  # noqa: E402
import validate  # noqa: E402

MANIFEST = ROOT / "pipeline" / "gmn-manifest.json"
HOT_HOURS = 6         # rebuild the two newest months at most this often
NEW_DAYS = 16         # look for missing new nights this far back (GMN re-solves for ~14 days)
OFFLINE_ALERT = timedelta(hours=24)
STALE_ALERT = timedelta(hours=72)   # beyond the usual wait for a night


def load_state(path):
    state = json.loads(path.read_text()) if path.exists() else {}
    return dict(source=gmn.BASE, files=state.get("files", {}), hot_built=state.get("hot_built"),
                held=state.get("held", {}), offline_since=state.get("offline_since"))


def iso(t):
    return t.replace(microsecond=0).isoformat()


def evenings_between(first, now):
    day = max(first, trim.GMN_START)
    while trim.bounds(day)[2] + trim.SETTLE <= now:
        yield day
        day += timedelta(days=1)


def monthly_days(months, listed, now, within=None):
    """Complete evenings that read any of these months, whose months are all listed
    (and, if within is given, are all among those months)."""
    days = set()
    # The last evening of December can read January of the next year.
    for year in sorted({int(m[:4]) for m in months} | {int(m[:4]) - 1 for m in months if m.endswith("01")}):
        for day in trim.evenings(year, now):
            need = set(trim.months_needed([day]))
            if need & set(months) and need <= listed.keys() and (within is None or need <= set(within)):
                days.add(day)
    return days


def night_window(day):
    _, dusk, dawn = trim.bounds(day)
    utc = {(dusk + timedelta(days=d)).strftime("%Y%m%d") for d in (-1, 0, 1)}
    utc |= {(dawn + timedelta(days=d)).strftime("%Y%m%d") for d in (-1, 0, 1)}
    return trim.solar_longitude(dusk), trim.solar_longitude(dawn), utc


def alerts(state, newest, now):
    out = {}
    if state["offline_since"] and now - datetime.fromisoformat(state["offline_since"]) >= OFFLINE_ALERT:
        out["offline"] = f"GMN has been unreachable since {state['offline_since']}"
    if newest and trim.bounds(newest)[2] + trim.SETTLE + STALE_ALERT < now:
        out["stale"] = f"The newest night is {newest}; nights normally appear within two days"
    return out


def newest_night(folder):
    names = sorted(p.stem for p in Path(folder).glob("????-??-??.json"))
    return datetime.strptime(names[-1], "%Y-%m-%d").date() if names else None


def run(manifest_path, output, report=None, allow_drops=False, now=None, examples=None, log=print):
    now = now or datetime.now(trim.UTC)
    output = Path(output)
    state = load_state(manifest_path)
    result = dict(changed=[], new=[], revised=[], pending={}, held={}, alerts={}, featured=False)
    try:
        _pass(state, output, result, allow_drops, now, examples, log)
        state["offline_since"] = None
    except gmn.Offline as error:
        log(f"::warning::GMN unreachable, skipped this pass: {error}")
        state["offline_since"] = state["offline_since"] or iso(now)
        result["offline"] = str(error)
    result["held"] = dict(sorted(state["held"].items()))
    result["alerts"] = alerts(state, newest_night(output), now)
    trim.write(manifest_path, state)
    for key in ("new", "revised"):
        log(f"{key.capitalize()} nights:", " ".join(result[key]) or "none")
    for day, reason in result["pending"].items():
        log("Pending:", day, reason)
    for day, reason in result["held"].items():
        log("HELD, NOT REPLACED:", day, reason)
    for reason in result["alerts"].values():
        log("::warning::" + reason)
    if report:
        Path(report).write_text(json.dumps(result, indent=1) + "\n")
    return result


def _pass(state, output, result, allow_drops, now, examples, log):
    monthly = gmn.monthly_listing()
    daily = gmn.daily_listing()
    hot = sorted(monthly)[-2:]
    hot_due = (allow_drops or not state["hot_built"]
               or now - datetime.fromisoformat(state["hot_built"]) >= timedelta(hours=HOT_HOURS))
    compare = {m: v for m, v in monthly.items() if hot_due or m not in hot}
    entries, changed = gmn.monthly_changes(state["files"], compare, always=hot if hot_due else ())
    for month in hot:
        if not hot_due and month in state["files"]:
            entries[month] = state["files"][month]
    for month, now_entry in changed.items():
        old = state["files"].get(month)
        if old and old["length"] > 1 << 20 and now_entry["length"] < old["length"] / 2 and not allow_drops:
            raise ValueError(f"GMN's {month} summary shrank from {old['length']} to {now_entry['length']} bytes")
    result["changed"] = sorted(changed)

    cold = [m for m in changed if m not in hot]
    rebuild = monthly_days(cold, monthly, now)
    if hot_due:
        rebuild |= monthly_days([m for m in hot if m in changed], monthly, now, within=hot)
    held = {datetime.strptime(d, "%Y-%m-%d").date() for d in state["held"]}
    rebuild |= {d for d in held if hot_due or set(trim.months_needed([d])) & changed.keys()}
    rebuild = {d for d in rebuild if set(trim.months_needed([d])) <= monthly.keys()}
    fresh = {d for d in evenings_between(now.date() - timedelta(days=NEW_DAYS), now)
             if not (output / f"{d}.json").exists() and d not in rebuild}
    log("Changed GMN months:", " ".join(result["changed"]) or "none",
        "(newest months checked)" if hot_due else f"(newest months next checked within {HOT_HOURS} h)")
    log("Evenings to rebuild:", len(rebuild), "· new evenings to try:", len(fresh))

    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        cache, first, second = tmp / "gmn", tmp / "first", tmp / "second"
        for folder in (cache, first, second):
            folder.mkdir()
        catalog = {}
        if rebuild or fresh:
            try:
                catalog = trim.names(trim.fetch(cache, trim.MDC))
            except OSError as error:
                raise gmn.Offline(f"IAU shower catalog: {error}") from error
        written, failures = {}, {}

        def both(group, sources):
            for folder in (first, second):
                for day in group:
                    if (output / f"{day}.json").exists():
                        shutil.copy2(output / f"{day}.json", folder / f"{day}.json")
            done, failed = trim.build(group, sources, first, catalog, allow_drops, log=lambda *a: None)
            trim.build(group, sources, second, catalog, allow_drops, log=lambda *a: None)
            for day in group:
                a, b = first / f"{day}.json", second / f"{day}.json"
                if a.exists() != b.exists() or (a.exists() and a.read_bytes() != b.read_bytes()):
                    raise ValueError(f"Two builds of {day} differ")
            written.update(done)
            failures.update(failed)

        # Revisions, one year at a time so an archive reprocessing never needs every
        # monthly file on disk at once.
        for year in sorted({d.year for d in rebuild}):
            group = sorted(d for d in rebuild if d.year == year)
            sources = {}
            for month in trim.months_needed(group):
                path = cache / monthly[month]["name"]
                if not path.exists():
                    log("Downloading", path.name)
                    gmn.download(gmn.BASE + "monthly/" + path.name, path, changed.get(month) or entries.get(month))
                sources[month] = path
            both(group, sources)
            later = set(trim.months_needed(sorted(d for d in rebuild if d.year > year)))
            for month in sources:
                if month not in later:
                    sources[month].unlink()

        # New nights from GMN's daily files.
        for day in sorted(fresh):
            lo, hi, utc = night_window(day)
            files = gmn.daily_files_for(daily, lo, hi, utc)
            if not files:
                result["pending"][str(day)] = "GMN has not listed its daily files for this night yet"
                continue
            paths = []
            for f in files:
                path = cache / f["name"]
                if not path.exists():
                    log("Downloading", f["name"])
                    gmn.download(gmn.BASE + "daily/" + f["name"], path)
                paths.append(path)
            both([day], {day: paths})
            if day in failures:
                result["pending"][str(day)] = failures.pop(day)

        # A night already published that GMN's new data can no longer build, or that
        # would lose a shower example, keeps its published file.
        examples = validate.shower_examples() if examples is None else examples
        by_date = {e["date"]: (code, e) for code, e in examples.items()}
        for day, state_ in list(written.items()):
            if str(day) in by_date and state_ != "same":
                code, example = by_date[str(day)]
                problem = validate.example_problem(json.loads((first / f"{day}.json").read_text()),
                                                   example, code, trim.visible_mag)
                if problem and not allow_drops:
                    failures[day] = problem
                    del written[day]
        for day, reason in failures.items():
            if (output / f"{day}.json").exists():
                state["held"][str(day)] = reason
        for day in written:
            state["held"].pop(str(day), None)
        for day, state_ in sorted(written.items()):
            if state_ != "same":
                result[state_].append(str(day))

        changes = sorted(set(result["new"]) | set(result["revised"]))
        if changes:
            # Check the whole archive as the app will see it before touching nights/.
            stage = tmp / "stage"
            shutil.copytree(output, stage)
            for day in changes:
                shutil.copy2(first / f"{day}.json", stage / f"{day}.json")
            before = (output / "featured.json").read_bytes() if (output / "featured.json").exists() else b""
            trim.write_indexes(stage)
            count = validate.check_archive(stage, trim, examples)
            log("Archive checks passed:", count, "nights")
            result["featured"] = (stage / "featured.json").read_bytes() != before
            for path in stage.glob("*.json"):
                target = output / path.name
                if not target.exists() or target.read_bytes() != path.read_bytes():
                    shutil.copy2(path, target)

    state["files"] = dict(sorted(entries.items()))
    if hot_due:
        state["hot_built"] = iso(now)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--manifest", type=Path, default=MANIFEST)
    parser.add_argument("--output", type=Path, default=ROOT / "nights")
    parser.add_argument("--report", type=Path, help="Write a JSON summary of the pass here")
    parser.add_argument("--allow-drops", action="store_true",
                        help="Accept held nights, and recheck the newest months now")
    args = parser.parse_args()
    run(args.manifest, args.output, args.report, args.allow_drops)


if __name__ == "__main__":
    main()

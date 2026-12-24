"""Build the whole global archive from GMN files already on disk. Standard library only.

    python3 pipeline/global_archive.py --cache "../Meteor Replay cache" --output global-archive
    python3 pipeline/global_archive.py --measure --output global-archive

Runs one process per GMN month, so an evening's tiles equal the ones global_tiles.py
builds alone. It downloads nothing: a missing month stops it. Every evening from GMN's
first to the last one its newest file can cover is written, empty ones included.
"""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import date, datetime, timedelta
from pathlib import Path
import re
import sys
import time

sys.path[:0] = [str(Path(__file__).resolve().parent)]
import global_tiles  # noqa: E402
import trim  # noqa: E402

DAY = timedelta(days=1)
START = date(2018, 12, 9)              # GMN's first evening with trajectories


def sources_in(cache):
    found = {m[1]: p for p in cache.glob("traj_summary_monthly_*.txt")
             if (m := re.fullmatch(r"traj_summary_monthly_(\d{6})\.txt", p.name))}
    if not found:
        raise SystemExit(f"No GMN monthly files in {cache}")
    return found


def evenings(sources, start=None, end=None):
    """{"YYYYMM": [evenings]} the files can cover."""
    newest = max(sources)
    settled = (trim.source_time(sources[newest]) - trim.SETTLE).date() - DAY
    first = max(START, date(int(min(sources)[:4]), int(min(sources)[4:]), 1))
    day, last, out = max(start or first, first), min(end or settled, settled), {}
    while day <= last:
        out.setdefault(day.strftime("%Y%m"), []).append(day)
        day += DAY
    missing = {m for days in out.values() for d in days for m in global_tiles.months(d)} - sources.keys()
    if missing:
        raise SystemExit("Missing GMN months: " + " ".join(sorted(missing)))
    return out


def month(days, sources, output, catalog):
    began, lines = time.perf_counter(), []
    global_tiles.build(days, sources, output, catalog, edges=False,
                       log=lambda *a: lines.append(" ".join(map(str, a))))
    return days[0].strftime("%Y%m"), time.perf_counter() - began, lines


def measure(output):
    """What the archive weighs and what one evening costs, from the files themselves."""
    sizes, kinds, heavy, empty, rows = Counter(), Counter(), [], [], 0
    folders = sorted(p for p in output.iterdir() if p.is_dir())
    for folder in folders:
        total = 0
        for path in folder.iterdir():
            size = path.stat().st_size
            kind = path.name.split(".")[0] if path.name[0] in "icg" else "tile"
            kinds[kind] += 1
            sizes[kind] += size
            total += size
        index = global_tiles.unpack(folder / "index.json.gz")
        found = sum(v[0] for v in index["tiles"].values())
        rows += found
        heavy.append((total, folder.name))
        if not found:
            empty.append(folder.name)
    print(f"{len(folders)} evenings, {folders[0].name} to {folders[-1].name}, {rows:,} trajectories, {len(empty)} empty")
    for kind in kinds:
        print(f"{kind}: {kinds[kind]:,} files, {sizes[kind] / 1e6:.1f} MB")
    print(f"all: {sum(kinds.values()):,} files, {sum(sizes.values()) / 1e6:.1f} MB")
    print("heaviest evenings:", ", ".join(f"{name} {size / 1e6:.2f} MB" for size, name in sorted(heavy)[:-6:-1]))
    print("empty:", " ".join(empty) or "none")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cache", type=Path, default=global_tiles.ROOT.parent / "Meteor Replay cache")
    parser.add_argument("--output", type=Path, default=global_tiles.ROOT / "global-archive")
    parser.add_argument("--from", dest="start", type=date.fromisoformat)
    parser.add_argument("--to", dest="end", type=date.fromisoformat)
    parser.add_argument("--jobs", type=int, default=6)
    parser.add_argument("--measure", action="store_true", help="only report on what is there")
    args = parser.parse_args()
    if not args.measure:
        sources, began = sources_in(args.cache), time.perf_counter()
        catalog = trim.names(args.cache / trim.MDC.rsplit("/", 1)[1])
        todo = evenings(sources, args.start, args.end)
        with ProcessPoolExecutor(args.jobs) as pool:
            # The largest months first, so no long one is left running alone at the end.
            order = sorted(todo, key=lambda m: -sources[m].stat().st_size)
            jobs = [pool.submit(month, todo[m], sources, args.output, catalog) for m in order]
            for n, job in enumerate(as_completed(jobs), 1):
                name, seconds, lines = job.result()
                print(f"{n}/{len(jobs)} {name}: {seconds:.0f} s. {lines[-1]}", flush=True)
        print(f"Built in {(time.perf_counter() - began) / 60:.1f} minutes, {args.jobs} processes")
    measure(args.output)


if __name__ == "__main__":
    main()

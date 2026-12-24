"""Run global-night.js from Python with node, or with the engine built into macOS."""
from datetime import date, timedelta
import gzip
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"


def engine():
    return shutil.which("node") or (JSC if Path(JSC).exists() else None)


def load(requests, tiles):
    """[{"night", "files", "ms"} or {"code", "message", "files"}], one per request. A request
    of {"coverage": date} gives {"coverage": {counts, fireballs}} instead of a night."""
    tiles = Path(tiles)
    with tempfile.TemporaryDirectory() as folder:
        folder = Path(folder)
        asked, script, plain = folder / "requests.json", folder / "run.js", folder / "plain"
        if engine() == JSC:
            near = set()
            for request in requests:
                try:
                    day = date.fromisoformat(request.get("coverage") or request["date"])
                    near |= {str(day + timedelta(days=n)) for n in (-1, 0, 1)}
                except ValueError:
                    pass                          # the adapter refuses this one
            for path in (p for day in near for p in (tiles / day).glob("*.gz")):
                copy = plain / path.relative_to(tiles)
                copy.parent.mkdir(parents=True, exist_ok=True)
                try:
                    copy.write_bytes(gzip.decompress(path.read_bytes()))
                except (OSError, EOFError):
                    copy.write_text("?")          # damaged: the adapter must refuse it
        asked.write_text(json.dumps(requests))
        script.write_text("const ARGS = " + json.dumps([str(asked), str(tiles) + "/", str(plain) + "/"]) + ";\n"
                          + (HERE.parent / "global-night.js").read_text()
                          + (HERE / "adapter_run.js").read_text())
        out = subprocess.run([engine(), str(script)], capture_output=True, text=True)
    lines = out.stdout.splitlines()
    if out.returncode or len(lines) != len(requests):
        raise RuntimeError(out.stderr or out.stdout[-2000:])
    return [json.loads(line) for line in lines]

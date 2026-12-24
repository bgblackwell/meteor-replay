"""Publish global tiles to Cloudflare R2, sending only what changed. Standard library only.

    python3 pipeline/r2.py plan   <tiles folder>     what would be sent (writes nothing)
    python3 pipeline/r2.py push   <tiles folder>     send it
    python3 pipeline/r2.py check  <public address>   test caching, CORS and contents as a browser would
    python3 pipeline/r2.py usage  [--report FILE]    this month's R2 use against the free allowance

plan and push read R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY from the
environment (an Object Read & Write token for this one bucket). usage reads R2_ACCOUNT_ID
and R2_ANALYTICS_TOKEN (Account Analytics: Read). Nothing prints a secret.

What a push does, in order:
1. Tiles that are new. Their names carry a hash of their contents, so they never change
   and are served with a one-year cache.
2. Indexes of evenings that changed (10-minute cache, like GitHub Pages). Until its index
   is replaced, an evening keeps serving its old, complete set of tiles.
3. The state file, state/v1.json.gz: what is in the bucket (only public file names). It replaces only the version
   this run read, so two runs cannot overwrite each other.
4. Tiles no index has used for RETIRE_DAYS are deleted, long after any cached index expired.
A failed push changes no index before its tiles are there, and running it again finishes it.
Rolling back is pushing the older tiles again.

Evenings missing from the folder are left alone. An evening that would lose half its
meteors is held, as in update.py, unless --allow-drops. A push of more than MAX_PUTS
files stops first unless --max-puts allows it.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import hmac
import json
import os
from pathlib import Path
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

sys.path[:0] = [str(Path(__file__).resolve().parent)]
import global_tiles  # noqa: E402

PREFIX = "v1/"                       # a new layout gets a new prefix beside this one
STATE = "state/v1.json.gz"
FOREVER = "public, max-age=31536000, immutable"
BRIEFLY = "public, max-age=600"
RETIRE_DAYS = 7
MAX_PUTS = 5000
AGENT = "meteor-replay-data"
# https://developers.cloudflare.com/r2/pricing/ (2026-12-24). Standard storage.
FREE = {"storage_gb": 10, "writes": 1_000_000, "reads": 10_000_000}
PRICE = {"storage_gb": 0.0185, "writes": 4.50 / 1e6, "reads": 0.36 / 1e6}
WARN = 0.5                           # share of a free allowance, projected to month end
FREE_ACTIONS = {"DeleteObject", "DeleteBucket", "AbortMultipartUpload"}
READ_ACTIONS = {"HeadBucket", "HeadObject", "GetObject", "UsageSummary", "GetBucketEncryption",
                "GetBucketLocation", "GetBucketCors", "GetBucketLifecycleConfiguration"}


class Failed(Exception):
    pass


def signed(method, host, path, headers, body_hash, key_id, secret, now, region="auto"):
    """headers plus an AWS Signature Version 4 Authorization header, which R2 uses."""
    stamp = now.strftime("%Y%m%dT%H%M%SZ")
    headers = {**headers, "host": host, "x-amz-date": stamp, "x-amz-content-sha256": body_hash}
    names = sorted(headers, key=str.lower)
    listed = ";".join(n.lower() for n in names)
    canonical = "\n".join([method, quote(path), "", *(f"{n.lower()}:{headers[n].strip()}" for n in names),
                           "", listed, body_hash])
    scope = f"{stamp[:8]}/{region}/s3/aws4_request"
    text = "\n".join(["AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    key = ("AWS4" + secret).encode()
    for part in (stamp[:8], region, "s3", "aws4_request", text):
        key = hmac.new(key, part.encode(), hashlib.sha256).digest()
    headers["Authorization"] = (f"AWS4-HMAC-SHA256 Credential={key_id}/{scope},"
                                f"SignedHeaders={listed},Signature={key.hex()}")
    return headers


class Bucket:
    def __init__(self, endpoint, name, key_id, secret, pause=2):
        self.endpoint, self.name, self.key_id, self.secret, self.pause = endpoint, name, key_id, secret, pause

    @classmethod
    def from_environment(cls):
        names = ("R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
        missing = [n for n in names if not os.environ.get(n)]
        if missing:
            raise Failed("Set " + ", ".join(missing))
        account, bucket, key_id, secret = (os.environ[n].strip() for n in names)
        endpoint = os.environ.get("R2_ENDPOINT") or f"https://{account}.r2.cloudflarestorage.com"
        return cls(endpoint, bucket, key_id, secret)

    def call(self, method, key, body=b"", headers=None):
        """(status, headers, body). Retries what is worth retrying."""
        path = f"/{self.name}/{key}"
        host = self.endpoint.split("//", 1)[1]
        for attempt in range(5):
            sent = signed(method, host, path, headers or {}, hashlib.sha256(body).hexdigest(),
                          self.key_id, self.secret, datetime.now(timezone.utc))
            request = Request(self.endpoint + quote(path), method=method, headers={**sent, "User-Agent": AGENT},
                              data=body if method == "PUT" else None)
            try:
                with urlopen(request, timeout=60) as response:
                    return response.status, response.headers, response.read()
            except HTTPError as error:
                if error.code not in (429, 500, 502, 503, 504) or attempt == 4:
                    return error.code, error.headers, error.read()
            except (URLError, OSError) as error:
                if attempt == 4:
                    raise Failed(f"{method} {key}: {error}") from error
            time.sleep(self.pause * 2 ** attempt)

    def get(self, key):
        status, headers, body = self.call("GET", key)
        if status == 404:
            return None, None
        if status != 200:
            raise Failed(f"GET {key}: HTTP {status}")
        return body, headers["ETag"]

    def put(self, key, body, cache, extra=None):
        status, headers, _ = self.call("PUT", key, body, {
            "Content-Type": "application/gzip", "Cache-Control": cache, **(extra or {})})
        if status == 412:
            raise Failed("Another run changed the bucket meanwhile. Run this again.")
        if status != 200:
            raise Failed(f"PUT {key}: HTTP {status}")
        if (headers["ETag"] or "").strip('"') != hashlib.md5(body).hexdigest():
            raise Failed(f"PUT {key}: R2 stored something else")

    def delete(self, key):
        status, _, _ = self.call("DELETE", key)
        if status not in (200, 204, 404):
            raise Failed(f"DELETE {key}: HTTP {status}")


def read_state(bucket):
    body, etag = bucket.get(STATE)
    if body is None:
        return {"evenings": {}, "retired": {}}, None
    return json.loads(gzip.decompress(body)), etag


def local(folder):
    """{evening: {"index": hash, "tiles": {name: hash}, "count": n, "edge": bool}}, checked against the files."""
    found = {}
    for path in sorted(Path(folder).glob("*/index.json.gz")):
        text = gzip.decompress(path.read_bytes())
        index = json.loads(text)
        evening = path.parent.name
        if index["format"] != global_tiles.FORMAT or index["evening"] != evening:
            raise Failed(f"{path}: wrong format or evening")
        tiles = {name: listed[-1] for name, listed in index["tiles"].items()}
        for name, key in tiles.items():
            tile = path.parent / f"{name}.{key}.json.gz"
            if not tile.exists() or global_tiles.digest(gzip.decompress(tile.read_bytes())) != key:
                raise Failed(f"{tile}: missing or damaged")
        found[evening] = dict(index=global_tiles.digest(text), tiles=tiles, edge="edge" in index,
                              count=sum(listed[0] for listed in index["tiles"].values()))
    if not found:
        raise Failed(f"No evenings in {folder}")
    return found


def tile_keys(evening, entry):
    return {f"{PREFIX}{evening}/{name}.{key}.json.gz" for name, key in entry["tiles"].items()}


def plan(state, mine, now, allow_drops=False):
    """What to send and what the state becomes. Pure."""
    evenings, retired = dict(state["evenings"]), dict(state["retired"])
    tiles, indexes, held = [], [], {}
    for evening, entry in mine.items():
        old = evenings.get(evening)
        if old and (old["index"] == entry["index"] or entry["edge"] and not old["edge"]):
            continue
        if old and old["edge"] == entry["edge"] and old["count"] >= 20 and entry["count"] < old["count"] / 2 and not allow_drops:
            held[evening] = f"has {entry['count']} meteors, published {old['count']}"
            continue
        before = tile_keys(evening, old) if old else set()
        after = tile_keys(evening, entry)
        tiles += sorted(after - before)
        indexes.append(f"{PREFIX}{evening}/index.json.gz")
        retired.update({key: now.isoformat() for key in before - after})
        for key in after:
            retired.pop(key, None)
        evenings[evening] = entry
    expired = sorted(k for k, t in retired.items() if datetime.fromisoformat(t) <= now - timedelta(days=RETIRE_DAYS))
    for key in expired:
        del retired[key]
    return dict(tiles=tiles, indexes=indexes, expired=expired, held=held,
                state=dict(evenings=evenings, retired=retired))


def push(bucket, folder, apply, allow_drops=False, max_puts=MAX_PUTS, now=None, log=print):
    now = now or datetime.now(timezone.utc).replace(microsecond=0)
    state, etag = read_state(bucket)
    todo = plan(state, local(folder), now, allow_drops)
    path = lambda key: Path(folder) / key[len(PREFIX):]
    size = sum(path(k).stat().st_size for k in todo["tiles"] + todo["indexes"])
    log(f"{len(todo['tiles'])} tiles and {len(todo['indexes'])} indexes to send ({size / 1e6:.2f} MB), "
        f"{len(todo['expired'])} old tiles to delete, {len(todo['state']['retired'])} waiting")
    for evening, why in todo["held"].items():
        log(f"HELD, NOT REPLACED: {evening} {why}")
    changed = todo["tiles"] or todo["indexes"] or todo["expired"]
    if not apply or not changed:
        log("Nothing to do." if not changed else "Plan only. Nothing was sent.")
        return todo
    if len(todo["tiles"]) + len(todo["indexes"]) > max_puts:
        raise Failed(f"More than {max_puts} files. Raise --max-puts if that is expected.")
    with ThreadPoolExecutor(8) as pool:
        for keys, cache in ((todo["tiles"], FOREVER), (todo["indexes"], BRIEFLY)):
            list(pool.map(lambda key: bucket.put(key, path(key).read_bytes(), cache), keys))
        body = gzip.compress(json.dumps(todo["state"], separators=(",", ":"), sort_keys=True).encode(), 9, mtime=0)
        bucket.put(STATE, body, "private, no-store", {"If-Match": etag} if etag else {"If-None-Match": "*"})
        list(pool.map(bucket.delete, todo["expired"]))
    log("Sent.")
    return todo


# ---------- check: what a browser on the site gets ----------
def check(address, origin, evening, cached, log=print):
    """Problems found at a public address, as a list of sentences."""
    problems = []

    def get(path, **headers):
        request = Request(address.rstrip("/") + "/" + path, headers={"User-Agent": AGENT, **headers})
        try:
            with urlopen(request, timeout=30) as response:
                return response.status, response.headers, response.read()
        except HTTPError as error:
            return error.code, error.headers, error.read()

    def expect(ok, text):
        log("ok " if ok else "BAD", text)
        if not ok:
            problems.append(text)

    browser = {"Origin": origin, "Accept-Encoding": "gzip, br, zstd"}
    name = f"{PREFIX}{evening}/index.json.gz"
    # Ask without an Origin first: a cache must not then hand browsers an answer without CORS.
    get(name)
    status, headers, body = get(name, **browser)
    expect(status == 200, f"index: HTTP {status}")
    if status != 200:
        return problems
    index = json.loads(gzip.decompress(body) if body[:2] == b"\x1f\x8b" else body)
    allowed = lambda h: h.get("Access-Control-Allow-Origin") in ("*", origin)
    expect(allowed(headers), "index: the site may read it (CORS)")
    expect(headers.get("Cache-Control") == BRIEFLY, f"index: Cache-Control {headers.get('Cache-Control')}")
    for tile, listed in sorted(index["tiles"].items(), key=lambda item: -item[1][0])[:3]:
        path = f"{PREFIX}{evening}/{tile}.{listed[-1]}.json.gz"
        get(path)
        status, headers, body = get(path, **browser)
        text = gzip.decompress(body) if body[:2] == b"\x1f\x8b" else body
        expect(status == 200 and global_tiles.digest(text) == listed[-1], f"{tile}: contents match their name")
        expect(allowed(headers), f"{tile}: the site may read it (CORS)")
        expect(headers.get("Cache-Control") == FOREVER, f"{tile}: Cache-Control {headers.get('Cache-Control')}")
        expect(body[:2] == b"\x1f\x8b" and not headers.get("Content-Encoding"),
               f"{tile}: {len(body)} bytes, gzipped once")
        if cached:
            expect(headers.get("CF-Cache-Status") == "HIT", f"{tile}: Cloudflare cache {headers.get('CF-Cache-Status')}")
    expect(get(f"{PREFIX}{evening}/missing.json.gz", **browser)[0] == 404, "a missing file is a 404")
    return problems


# ---------- usage ----------
QUERY = """query($account: string!, $from: Time!, $to: Time!) { viewer { accounts(filter: {accountTag: $account}) {
  ops: r2OperationsAdaptiveGroups(limit: 10000, filter: {datetime_geq: $from, datetime_leq: $to}) {
    sum { requests } dimensions { actionType } }
  storage: r2StorageAdaptiveGroups(limit: 10000, filter: {datetime_geq: $from, datetime_leq: $to}, orderBy: [datetime_DESC]) {
    max { payloadSize metadataSize objectCount } dimensions { bucketName datetime } } } } }"""


def usage(answer, now):
    """Month to date, projection to month end, and warnings, from Cloudflare's analytics answer."""
    if answer.get("errors"):
        raise Failed("Cloudflare analytics: " + str(answer["errors"][0].get("message")))
    account = answer["data"]["viewer"]["accounts"][0]
    used = {"storage_gb": 0.0, "writes": 0, "reads": 0}
    for group in account["ops"]:
        action = group["dimensions"]["actionType"]
        if action not in FREE_ACTIONS:         # anything unknown counts as the dearer kind
            used["reads" if action in READ_ACTIONS else "writes"] += group["sum"]["requests"]
    largest = {}
    for group in account["storage"]:
        name = group["dimensions"]["bucketName"]
        largest[name] = max(largest.get(name, 0), group["max"]["payloadSize"] + group["max"]["metadataSize"])
    used["storage_gb"] = sum(largest.values()) / 1e9
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    month = ((start + timedelta(days=32)).replace(day=1) - start) / timedelta(days=1)
    elapsed = max((now - start) / timedelta(days=1), 1)
    projected = {k: v if k == "storage_gb" else v * month / elapsed for k, v in used.items()}
    cost = sum(max(0, projected[k] - FREE[k]) * PRICE[k] for k in FREE)
    warnings = [f"R2 {k.replace('_gb', ' (GB)')} is heading for {projected[k]:,.2f} this month, "
                f"{projected[k] / FREE[k]:.0%} of the free {FREE[k]:,}" for k in FREE if projected[k] >= WARN * FREE[k]]
    return dict(used=used, projected=projected, cost=round(cost, 2), warnings=warnings)


def fetch_usage(now):
    account, token = os.environ.get("R2_ACCOUNT_ID"), os.environ.get("R2_ANALYTICS_TOKEN")
    if not account or not token:
        raise Failed("Set R2_ACCOUNT_ID and R2_ANALYTICS_TOKEN")
    iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%SZ")
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    body = json.dumps(dict(query=QUERY, variables={"account": account.strip(), "from": iso(start), "to": iso(now)})).encode()
    request = Request("https://api.cloudflare.com/client/v4/graphql", data=body, headers={
        "Authorization": "Bearer " + token.strip(), "Content-Type": "application/json", "User-Agent": AGENT})
    try:
        with urlopen(request, timeout=60) as response:
            return json.loads(response.read())
    except HTTPError as error:
        raise Failed(f"Cloudflare analytics: HTTP {error.code}") from error


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("plan", "push"):
        sub = commands.add_parser(name)
        sub.add_argument("tiles", type=Path)
        sub.add_argument("--allow-drops", action="store_true")
        sub.add_argument("--max-puts", type=int, default=MAX_PUTS)
    sub = commands.add_parser("check")
    sub.add_argument("address")
    sub.add_argument("--origin", default="https://meteorreplay.com")
    sub.add_argument("--evening", default="2026-12-13")
    sub.add_argument("--cached", action="store_true", help="custom domain: expect Cloudflare's cache")
    sub = commands.add_parser("usage")
    sub.add_argument("--report", type=Path)
    args = parser.parse_args()
    try:
        if args.command in ("plan", "push"):
            push(Bucket.from_environment(), args.tiles, args.command == "push", args.allow_drops, args.max_puts)
        elif args.command == "check":
            return bool(check(args.address, args.origin, args.evening, args.cached))
        else:
            now = datetime.now(timezone.utc)
            result = usage(fetch_usage(now), now)
            print(json.dumps(result, indent=1))
            if args.report:
                args.report.write_text(json.dumps(result) + "\n")
            return bool(result["warnings"])
    except Failed as error:
        print("FAILED:", error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(int(main() or 0))

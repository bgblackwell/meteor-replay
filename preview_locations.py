"""Local-only location pilot. Run python3 preview_locations.py /path/to/GMN/cache."""
from functools import lru_cache
import http.server
import json
import math
from pathlib import Path
import re
import sys
from threading import Lock

import serve
import trim


ROOT = Path(__file__).resolve().parent
catalog = json.loads((ROOT / 'locations/sample.json').read_text())
lock = Lock()


@lru_cache(maxsize=6)
def replay(index, key):
    # trim is an offline, single-observer builder. Serialize its use in this
    # dedicated development process, never in the public site or build.
    name, lat, lon, height, region, zone = catalog['cities'][index]
    trim.LAT, trim.LON, trim.ZONE = lat, lon, trim.ZoneInfo(zone)
    trim.ME = trim.xyz(lat, lon, height)
    a, b = map(math.radians, (lat, lon))
    trim.UP = math.cos(a)*math.cos(b), math.cos(a)*math.sin(b), math.sin(a)
    day = trim.date.fromisoformat(key)
    month = day.strftime('%Y%m')
    data = trim.records([cache / f'traj_summary_monthly_{month}.txt'], day)
    data['observer'] = dict(name=f'{name}, {region}', lat=lat, lon=lon,
                            heightKm=height, timeZone=zone)
    data['showers'] = {r[2]: names[r[2]] for r in data['meteors'] if r[2] in names}
    return json.dumps(data, separators=(',', ':'), allow_nan=False).encode()


class Preview(serve.Handler):
    def do_GET(self):
        match = re.fullmatch(r'/__pilot/(\d{1,3})/([0-9-]{10})', self.path)
        if not match:
            return super().do_GET()
        index, key = int(match[1]), match[2]
        if index >= len(catalog['cities']) or key not in catalog['dates']:
            return self.send_error(404)
        try:
            with lock:
                payload = replay(index, key)
        except (ValueError, OSError, KeyError) as exc:
            print(exc)
            return self.send_error(503)
        self.reply(payload, 'application/json')


if __name__ == '__main__':
    cache = Path(sys.argv[1])
    names = trim.names(cache / 'streamfulldata.txt')
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 8735), Preview)
    print('http://localhost:8735/?locations=1')
    server.serve_forever()

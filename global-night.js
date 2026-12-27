/* Global night adapter: one night's replay data for any place on Earth.

     const night = await GlobalNight.load(
       { date: "2026-12-13", lat: 51.5, lon: -0.13, heightKm: 0.02,
         timeZone: "Europe/London", name: "London" },
       { base: "https://…/v1/", signal });

   Returns the same object as nights/<date>.json (date, start, dusk, dawn, meteors,
   showers) plus observer: { lat, lon, heightKm, timeZone, name }. date is the local
   evening. start is local noon, and dusk and dawn are local sunset and sunrise in
   seconds after it.

   Failures reject with an Error whose code says what to tell the person:
     BAD_REQUEST    invalid date, position, time zone or name
     NO_SUNSET      the Sun never sets, or never rises, there on that date
     NOT_BUILT      this evening is not in the archive
     NOT_SETTLED    GMN was still working on this night when the data was built
     UNAVAILABLE    a download failed, a file is damaged, or the browser is older than
                    Safari 16.4, Chrome 80 or Firefox 113 and cannot open gzip
   GlobalNight.coverage(date, { base, signal }) returns the map's grid for that evening:
   { date, counts, fireballs, north, south, west, east, step, rows, columns }. Cell
   [row * columns + column] is at latitude north - row * step, longitude west + column * step.
   Always read the bounds: nights published earlier stop at 60, later ones at 65. counts is how many
   meteors the viewer would show there. fireballs is the brightest one's magnitude times
   -10, or 0 when none reached -4.5. It is an estimate: sea level, whole degrees, and
   dates by longitude rather than by the place's own clock.

   An aborted signal rejects with the browser's own AbortError.

   Data comes from pipeline/global_tiles.py, whose docstring explains the tiles. The Sun,
   the horizon test and the rounding match trim.py, so Albuquerque's nights are identical.
   No page elements and no libraries: it also runs in a worker. */
(function (root) {
"use strict";

const FORMAT = 2, HOUR = 3600e3, DAY = 24 * HOUR;
const rad = degrees => degrees * Math.PI / 180, deg = radians => radians * 180 / Math.PI;
// Column -> 10^places, as in global_tiles.py.
const SCALES = { 3: 4, 4: 4, 5: 2, 6: 4, 7: 4, 8: 2, 9: 2, 10: 2, 11: 2, 12: 2, 13: 2, 14: 2,
  18: 3, 19: 3, 20: 4, 21: 4, 22: 3, 23: 4, 24: 4, 25: 3, 26: 3, 27: 3 };
const POWERS = Array.from({ length: 28 }, (_, i) => 10 ** (SCALES[i] || 0));

function fail(code, message) {
  const error = Error(message);
  error.code = code;
  return error;
}

// ---------- When: local noon, sunset and sunrise ----------
const iso = ms => new Date(ms).toISOString();
const dayKey = ms => iso(ms).slice(0, 10);

function localNoon(date, timeZone) {
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric",
    month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const wanted = Date.parse(date + "T12:00:00Z");
  let at = wanted;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(clock.formatToParts(at).map(part => [part.type, Number(part.value)]));
    at += wanted - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  }
  return at;
}

// trim.py solar(): NOAA's approximation to the nearest minute, in ms. day is midnight UTC
// of the solar date. null when the Sun does not cross the horizon.
function solar(day, rising, lat, lon) {
  const year = new Date(day).getUTCFullYear(), first = Date.UTC(year, 0, 1);
  const length = (Date.UTC(year + 1, 0, 1) - first) / DAY, ordinal = (day - first) / DAY;
  let minutes = 720 - 4 * lon;
  for (let i = 0; i < 3; i++) {
    const g = 2 * Math.PI / length * (ordinal + (minutes - 720) / 1440);
    const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g)
      - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    const dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
      + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    const angle = deg(Math.acos(Math.cos(rad(90.833)) / (Math.cos(rad(lat)) * Math.cos(dec))
      - Math.tan(rad(lat)) * Math.tan(dec)));
    if (Number.isNaN(angle)) return null;
    minutes = 720 - 4 * (lon + (rising ? angle : -angle)) - eq;
  }
  return day + Math.round(minutes) * 60e3;
}

// Clocks and the Sun can disagree about the date near the date line, so look at the
// neighbouring solar days too: sunset is the one nearest 6 PM local time.
function nightOf({ date, lat, lon, timeZone }) {
  const noon = localNoon(date, timeZone), day = Date.parse(date + "T00:00:00Z");
  const near = [-1, 0, 1, 2].map(n => day + n * DAY);
  const evening = noon + 6 * HOUR;
  const dusk = near.map(d => solar(d, false, lat, lon)).filter(t => t !== null)
    .sort((a, b) => Math.abs(a - evening) - Math.abs(b - evening))[0];
  const dawn = dusk && near.map(d => solar(d, true, lat, lon)).filter(t => t !== null && t > dusk)
    .sort((a, b) => a - b)[0];
  if (!dawn || dusk <= noon || Math.abs(dusk - evening) > DAY / 2 || dawn - dusk > DAY)
    throw fail("NO_SUNSET", "No sunset and sunrise there on " + date);
  return { noon, dusk, dawn };
}

// ---------- Where: which tiles can reach above this horizon ----------
function toXYZ(lat, lon, h) {
  const a = 6378.137, e2 = 0.00669438;
  const sinLat = Math.sin(rad(lat)), cosLat = Math.cos(rad(lat));
  const n = a / Math.sqrt(1 - e2 * sinLat ** 2);
  return [(n + h) * cosLat * Math.cos(rad(lon)), (n + h) * cosLat * Math.sin(rad(lon)), (n * (1 - e2) + h) * sinLat];
}

// Degrees of arc from the observer to the nearest point of a latitude-longitude box.
function arcToBox(lat, lon, south, north, west, east) {
  const wrap = d => ((d + 180) % 360 + 360) % 360 - 180;
  const inside = east - west >= 360 || ((lon - west) % 360 + 360) % 360 <= east - west;
  if (inside) return Math.max(south - lat, lat - north, 0);
  let best = 180;
  for (const side of [west, east]) {
    const d = rad(wrap(side - lon));
    const closest = deg(Math.atan2(Math.sin(rad(lat)), Math.cos(rad(lat)) * Math.cos(d)));
    for (const at of [south, north, Math.max(south, Math.min(north, closest))])
      best = Math.min(best, deg(Math.acos(Math.max(-1, Math.min(1, Math.sin(rad(lat)) * Math.sin(rad(at))
        + Math.cos(rad(lat)) * Math.cos(rad(at)) * Math.cos(d))))));
  }
  return best;
}

// How far away, in degrees of arc, something this high can still clear the horizon.
// The extra degree covers the Earth's flattening and paths that bulge past their ends.
const reach = (heightKm, topKm) => 1 + deg(Math.acos(Math.min(1, (6357 + heightKm) / (6357 + topKm))));

const tileWidth = south => south + 5 > -45 && south + 5 < 45 ? 10 : 20;
const tileNoon = (evening, west, width) =>
  Date.parse(evening + "T12:00:00Z") - Math.floor((west + width / 2) / 15 + 0.5) * HOUR;

// Tile evenings are cut at solar noon, so nearly every night needs only its own date.
// Near the date line, or far north in midwinter, a neighbouring date can hold part of it.
function eveningsNeeded({ date, lat, lon }, { dusk, dawn }) {
  const out = [];
  for (const n of [-1, 0, 1]) {
    const evening = dayKey(Date.parse(date + "T00:00:00Z") + n * DAY);
    const centers = [];
    for (let south = -90; south < 90; south += 10) {
      const width = tileWidth(south);
      for (let west = -180; west < 180; west += width) {
        const from = tileNoon(evening, west, width);
        if (from < dawn && from + DAY > dusk && arcToBox(lat, lon, south, south + 10, west, west + width) < 16)
          centers.push(west + width / 2);
      }
    }
    if (centers.length) out.push({ evening, centers });
  }
  return out;
}

// ---------- Decode ----------
// Match Python's round(seconds, 2): toFixed is exact but rounds ties up, not to even.
function hundredths(seconds) {
  if (Number.isInteger(seconds * 8) && !Number.isInteger(seconds * 4)) {
    const low = Math.floor(seconds * 100);
    return (low + low % 2) / 100;
  }
  return Number(seconds.toFixed(2));
}

// This tile's meteors above this observer's horizon during the night: [[microseconds, row]].
function decode(tile, listed, evening, name, observer, night) {
  const out = [];
  const c = tile && tile.columns, count = listed[0];
  if (!c || tile.format !== FORMAT || tile.evening !== evening || tile.tile !== name || tile.count !== count
      || c.length !== 28 || !c.every(v => Array.isArray(v) && v.length === count))
    throw fail("UNAVAILABLE", "Damaged tile " + evening + "/" + name);
  const { me, up } = observer, south = Number(name.slice(0, name.indexOf("_")));
  const from = tileNoon(evening, Number(name.slice(name.indexOf("_") + 1)), tileWidth(south));
  const height = p => (p[0] - me[0]) * up[0] + (p[1] - me[1]) * up[1] + (p[2] - me[2]) * up[2];
  const last = (night.dawn - night.noon) / 1000 - 0.01;
  let micros = 0;
  for (let i = 0; i < count; i++) {
    micros += c[1][i];
    const at = from + micros / 1000;
    if (at < night.dusk || at >= night.dawn) continue;
    // trim.py above(): at least two of the viewer's 29 path samples clear the horizon.
    const lat1 = c[3][i], lon1 = c[4][i], high1 = c[5][i];
    const lat2 = lat1 + c[6][i], lon2 = lon1 + c[7][i], high2 = high1 + c[8][i];
    const a = height(toXYZ(lat1 / 1e4, lon1 / 1e4, high1 / 100));
    const b = height(toXYZ(lat2 / 1e4, lon2 / 1e4, high2 / 100));
    if (!(27 * Math.max(a, b) + Math.min(a, b) > 0)) continue;
    const row = new Array(28);
    for (let k = 0; k < 28; k++) {
      const v = c[k][i];
      row[k] = POWERS[k] === 1 || v === null ? v : v / POWERS[k];
    }
    row[6] = lat2 / 1e4;
    row[7] = lon2 / 1e4;
    row[8] = high2 / 100;
    const id = c[0][i];
    row[0] = id[0] === "!" ? id.slice(1) : iso(Math.floor(at)).slice(0, 19).replace(/[-T:]/g, "") + "_" + id;
    const elapsed = (from - night.noon) * 1000 + micros;
    row[1] = Math.min(hundredths(elapsed / 1e6), last);
    out.push([elapsed, row]);
  }
  return out;
}

// ---------- The request ----------
function checked(request) {
  const { date, lat, lon, heightKm, timeZone, name } = request || {};
  realDate(date);
  if (![lat, lon, heightKm].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 180
      || heightKm < -1 || heightKm > 10) throw fail("BAD_REQUEST", "Invalid position");
  if (typeof name !== "string" || !name.trim()) throw fail("BAD_REQUEST", "Invalid place name");
  try {
    if (typeof timeZone !== "string" || !timeZone) throw RangeError();
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch { throw fail("BAD_REQUEST", "Invalid time zone"); }
  return { date, lat, lon, heightKm, timeZone, name };
}

// Files are stored gzipped. If a server or cache already unpacked one, read it as it is.
async function unpack(response) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  return new Uint8Array(await new Response(
    new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}

// One file, unpacked. missing is the error for a 404.
async function read(base, path, signal, missing) {
  let response;
  // Cloudflare refuses a visitor for 10 seconds after 100 requests in 10 seconds, which flipping
  // through nights can reach. The browser reports that as a failed request, so wait it out.
  for (const wait of [1500, 9500, 0]) {
    try {
      response = await fetch(base + path, { signal });
      if (response.ok) return await unpack(response);
      if (response.status !== 429 && response.status < 500 || !wait) break;
    } catch (error) {
      if (error && error.name === "AbortError") throw error;
      if (!wait) throw fail("UNAVAILABLE", "Could not load " + path);
    }
    await new Promise(resolve => setTimeout(resolve, wait));
    if (signal && signal.aborted) throw signal.reason;
  }
  throw missing && response.status === 404 ? missing : fail("UNAVAILABLE", path + ": HTTP " + response.status);
}

async function readJSON(...args) {
  const bytes = await read(...args);
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw fail("UNAVAILABLE", "Damaged file " + args[1]); }
}

async function readIndex(base, evening, signal, missing) {
  const index = await readJSON(base, evening + "/index.json.gz", signal, missing);
  if (index.format !== FORMAT || index.evening !== evening || !index.tiles || !index.showers)
    throw fail("UNAVAILABLE", "Damaged index " + evening);
  return index;
}

function realDate(date) {
  const day = typeof date === "string" && /^\d{4}-\d\d-\d\d$/.test(date) ? new Date(date + "T00:00:00Z") : NaN;
  if (!Number.isFinite(+day) || dayKey(+day) !== date) throw fail("BAD_REQUEST", "Invalid date");
}

// The indexes a night needs. Throws when the night isn't ready to replay at this place.
async function indexesFor(place, night, base, signal) {
  const { date } = place;
  const notBuilt = fail("NOT_BUILT", "The night of " + date + " is not in the global archive");
  return Promise.all(eveningsNeeded(place, night).map(async ({ evening, centers }) => {
    const index = await readIndex(base, evening, signal, notBuilt);
    if (index.edge && centers.some(center => Math.abs(center) < index.edge)) throw notBuilt;
    // This evening's own tiles end by two midnights after its date (see global_tiles.py).
    if (Math.min(night.dawn, Date.parse(evening + "T00:00:00Z") + 2 * DAY) > Date.parse(index.through))
      throw fail("NOT_SETTLED", "Recordings for " + date + " are not complete yet");
    return index;
  }));
}

// Resolves when this night can be replayed at this place, without downloading its meteors.
async function ready(request, { base = "global-nights/", signal } = {}) {
  const place = checked(request);
  await indexesFor(place, nightOf(place), base, signal);
}

async function load(request, { base = "global-nights/", signal } = {}) {
  const place = checked(request), { date, lat, lon, heightKm, timeZone, name } = place;
  const night = nightOf(place);
  const indexes = await indexesFor(place, night, base, signal);

  const wanted = [];
  for (const index of indexes) {
    for (const [tile, listed] of Object.entries(index.tiles)) {
      const [, south, north, west, east, top, hash] = listed;
      const from = tileNoon(index.evening, Number(tile.slice(tile.indexOf("_") + 1)), tileWidth(Number(tile.slice(0, tile.indexOf("_")))));
      if (from < night.dawn && from + DAY > night.dusk && arcToBox(lat, lon, south, north, west, east) < reach(heightKm, top))
        wanted.push({ evening: index.evening, tile, listed, hash });
    }
  }
  const observer = { me: toXYZ(lat, lon, heightKm),
    up: [Math.cos(rad(lat)) * Math.cos(rad(lon)), Math.cos(rad(lat)) * Math.sin(rad(lon)), Math.sin(rad(lat))] };
  const parts = await Promise.all(wanted.map(async ({ evening, tile, listed, hash }) =>
    decode(await readJSON(base, evening + "/" + tile + "." + hash + ".json.gz", signal), listed, evening, tile, observer, night)));
  // Stable sort: meteors in the same microsecond keep GMN's order.
  const found = parts.flat().sort((a, b) => a[0] - b[0]);

  const meteors = found.map(pair => pair[1]);
  const names = Object.assign({}, ...indexes.map(index => index.showers));
  const codes = [...new Set(meteors.map(row => row[2]))].filter(code => code && Object.hasOwn(names, code)).sort();
  return {
    date, start: iso(night.noon).slice(0, 19) + "+00:00",
    dusk: (night.dusk - night.noon) / 1000, dawn: (night.dawn - night.noon) / 1000,
    meteors, showers: Object.fromEntries(codes.map(code => [code, names[code]])),
    observer: { lat, lon, heightKm, timeZone, name },
  };
}

// Evenings published before indexes had a "grid" have only this one, at index.coverage.
const LEGACY = { north: 60, south: -60, west: -180, east: 179, step: 1, rows: 121, columns: 360 };
async function coverage(date, { base = "global-nights/", signal } = {}) {
  realDate(date);
  const notBuilt = fail("NOT_BUILT", "The night of " + date + " is not in the global archive");
  const index = await readIndex(base, date, signal, notBuilt);
  if (index.edge || !index.grid && !index.coverage) throw notBuilt;
  if (Date.parse(date + "T00:00:00Z") + 2 * DAY > Date.parse(index.through))
    throw fail("NOT_SETTLED", "Recordings for " + date + " are not complete yet");
  const { hash, north, south, west, east, step, rows, columns } = index.grid || { ...LEGACY, hash: index.coverage };
  const bytes = await read(base, date + (index.grid ? "/grid." : "/coverage.") + hash + ".gz", signal);
  const cells = rows * columns;
  if (!(cells > 0) || bytes.length !== 3 * cells || north - (rows - 1) * step !== south || west + (columns - 1) * step !== east)
    throw fail("UNAVAILABLE", "Damaged coverage " + date);
  const counts = new Uint16Array(cells);
  for (let i = 0; i < cells; i++) counts[i] = bytes[2 * i] | bytes[2 * i + 1] << 8;
  return { date, counts, fireballs: bytes.slice(2 * cells), north, south, west, east, step, rows, columns };
}

// Match trim.peak_evening using the observer's own sunset and sunrise.
function peakEvening(instant, lat, lon, timeZone) {
  const local = new Intl.DateTimeFormat("sv-SE", {timeZone}).format(instant);
  let closest, gap = DAY;
  for (const offset of [-2,-1,0,1]) {
    const date = dayKey(Date.parse(local) + offset * DAY);
    try {
      const {dawn} = nightOf({date,lat,lon,timeZone});
      if (Math.abs(dawn - instant) < gap) {
        gap = Math.abs(dawn - instant);
        closest = date;
      }
    } catch (error) {
      if (error.code !== "NO_SUNSET") throw error;
    }
  }
  return closest;
}
root.GlobalNight = { load, ready, coverage, peakEvening };
})(typeof globalThis === "undefined" ? self : globalThis);

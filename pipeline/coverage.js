// The counting half of coverage.py, which joins ARGS and this file into one script.
// Runs in node or the engine built into macOS (jsc), on one core.
const inNode = typeof process !== "undefined" && process.versions && process.versions.node;
const input = JSON.parse(inNode ? require("fs").readFileSync(ARGS[0], "utf8") : readFile(ARGS[0]));
const { north: NORTH, west: WEST, rows: ROWS, columns: COLUMNS } = input.grid;
const STEPS = 28, FAINTEST = 5.5, FIREBALL = -4.5;
const DAY = 86400e3, rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;

// trim.solar for any place, in ms.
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
    minutes = 720 - 4 * (lon + (rising ? angle : -angle)) - eq;
  }
  return day + Math.round(minutes) * 60e3;
}
function xyz(lat, lon, h) {
  const s = Math.sin(rad(lat)), c = Math.cos(rad(lat)), n = 6378.137 / Math.sqrt(1 - 0.00669438 * s * s);
  return [(n + h) * c * Math.cos(rad(lon)), (n + h) * c * Math.sin(rad(lon)), (n * (1 - 0.00669438) + h) * s];
}

// Every cell's position, up direction and the horizon plane's distance from Earth's center.
const N = ROWS * COLUMNS;
const X = new Float64Array(N), Y = new Float64Array(N), Z = new Float64Array(N);
const U = new Float64Array(N), V = new Float64Array(N), W = new Float64Array(N), plane = new Float64Array(ROWS);
for (let i = 0; i < ROWS; i++) for (let j = 0; j < COLUMNS; j++) {
  const k = i * COLUMNS + j, lat = NORTH - i, lon = WEST + j, p = xyz(lat, lon, 0);
  [X[k], Y[k], Z[k]] = p;
  U[k] = Math.cos(rad(lat)) * Math.cos(rad(lon)); V[k] = Math.cos(rad(lat)) * Math.sin(rad(lon)); W[k] = Math.sin(rad(lat));
  if (!j) plane[i] = p[0] * U[k] + p[1] * V[k] + p[2] * W[k];
}

const px = new Float64Array(STEPS + 1), py = new Float64Array(STEPS + 1), pz = new Float64Array(STEPS + 1);
const base = new Float64Array(STEPS + 1), order = [];

// sky.js's apparent magnitude at one of the path's samples, or Infinity below the horizon.
function magnitude(s, k, i) {
  const up = px[s] * U[k] + py[s] * V[k] + pz[s] * W[k] - plane[i];
  if (up <= 0) return Infinity;
  const km = Math.hypot(px[s] - X[k], py[s] - Y[k], pz[s] - Z[k]);
  const m = base[s] + 5 * Math.log10(km / 100);
  if (m + 0.19 > FAINTEST) return Infinity;              // air only dims it further
  const sine = up / km;
  return m + 0.2 / (sine + 0.50572 * (deg(Math.asin(sine)) + 6.07995) ** -1.6364);
}

function count(evening, meteors) {
  const counts = new Uint16Array(N), fireballs = new Uint8Array(N);
  const day = Date.parse(evening + "T00:00:00Z"), dusk = new Float64Array(N), dawn = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    const lat = NORTH - Math.floor(k / COLUMNS), lon = WEST + k % COLUMNS;
    dusk[k] = solar(day, false, lat, lon);
    dawn[k] = solar(day + DAY, true, lat, lon);
  }
  for (const [at, lat1, lon1, high1, lat2, lon2, high2, peak, peakHigh] of meteors) {
    // The evening's nights, from sunset at 179°E to sunrise at 180°W.
    if (at < day - 0.5 * DAY || at > day + 2.5 * DAY) continue;
    const a = xyz(lat1, lon1, high1), b = xyz(lat2, lon2, high2);
    const peakAt = Math.max(0, Math.min(1, (high1 - peakHigh) / ((high1 - high2) || 1))), drop = Math.max(1.5, 4 - peak);
    for (let s = 0; s <= STEPS; s++) {
      const t = s / STEPS, x = t < peakAt ? (peakAt - t) / peakAt : (t - peakAt) / ((1 - peakAt) || 1);
      px[s] = a[0] + (b[0] - a[0]) * t; py[s] = a[1] + (b[1] - a[1]) * t; pz[s] = a[2] + (b[2] - a[2]) * t;
      base[s] = peak + drop * x * x;
      order[s] = s;
    }
    order.sort((p, q) => base[p] - base[q]);            // brightest first: most cells need one sample
    const bright = peak < FIREBALL + 1.5;
    const [ax, ay, az] = a, [bx, by, bz] = b;
    const top = Math.max(high1, high2), spread = 1 + deg(Math.acos(6357 / (6357 + top)));
    const from = Math.max(0, Math.ceil(NORTH - Math.max(lat1, lat2) - spread));
    const to = Math.min(ROWS - 1, Math.floor(NORTH - Math.min(lat1, lat2) + spread));
    const turn = Math.abs(((lon2 - lon1 + 180) % 360 + 360) % 360 - 180);
    for (let i = from; i <= to; i++) {
      // Longitudes within reach on this parallel, from the haversine formula.
      const half = Math.sin(rad(spread + Math.abs(lat2 - lat1)) / 2) / Math.sqrt(Math.max(1e-9, Math.cos(rad(NORTH - i))
        * Math.min(Math.cos(rad(lat1)), Math.cos(rad(lat2)))));
      const width = Math.min(180, Math.ceil(half >= 1 ? 180 : deg(2 * Math.asin(half)) + turn) + 1);
      const middle = Math.round(lon1 - WEST);
      for (let n = -width; n < Math.min(width + 1, 360 - width); n++) {
        const j = ((middle + n) % COLUMNS + COLUMNS) % COLUMNS, k = i * COLUMNS + j;
        if (at < dusk[k] || at >= dawn[k]) continue;
        const A = ax * U[k] + ay * V[k] + az * W[k] - plane[i], B = bx * U[k] + by * V[k] + bz * W[k] - plane[i];
        if (!(27 * Math.max(A, B) + Math.min(A, B) > 0)) continue;
        let best = Infinity;
        for (let q = 0; q <= STEPS; q++) {
          best = Math.min(best, magnitude(order[q], k, i));
          if (best <= FAINTEST && !bright) break;
        }
        if (best > FAINTEST) continue;
        counts[k]++;
        if (best <= FIREBALL) fireballs[k] = Math.max(fireballs[k], Math.min(255, Math.round(-10 * best)));
      }
    }
  }
  return [counts, fireballs];
}

for (const evening of input.evenings) {
  const [counts, fireballs] = count(evening, input.meteors);
  (inNode ? console.log : print)(JSON.stringify([evening, Array.from(counts), Array.from(fireballs)]));
}

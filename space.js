// Beyond the sky map: where the Moon and Sun are, and the orbit a meteoroid followed to Earth.
// No page access except drawOrbit's canvas, so test_space.cjs can check the math on its own.
const Space = (() => {
const { sin, cos, sqrt, atan2, asin, hypot, abs, min, max } = Math;
const D = Math.PI / 180, TURN = 2 * Math.PI, DAY = 86400000, YEAR = 365.25636;   // sidereal year, in days
const J2000 = 946728000000;                          // noon on January 1, 2000, in ms
const centuries = ms => (ms - J2000) / DAY / 36525;

// ---------- The Moon ----------
// Low-precision formulas from the Astronomical Almanac: the Moon to about 0.3 degrees, the Sun
// to 0.01. Right ascension and declination are for the date itself, in radians.
function moonAt(ms) {
  const T = centuries(ms), days = T * 36525;
  const S = (a, b) => sin((a + b * T) * D), C = (a, b) => cos((a + b * T) * D);
  const lon = (218.32 + 481267.881 * T + 6.29 * S(135, 477198.87) - 1.27 * S(259.3, -413335.36) + .66 * S(235.7, 890534.22)
    + .21 * S(269.9, 954397.74) - .19 * S(357.5, 35999.05) - .11 * S(186.5, 966404.03)) * D;
  const lat = (5.13 * S(93.3, 483202.02) + .28 * S(228.2, 960400.89) - .28 * S(318.3, 6003.15) - .17 * S(217.6, -407332.21)) * D;
  const parallax = (.9508 + .0518 * C(135, 477198.87) + .0095 * C(259.3, -413335.36) + .0078 * C(235.7, 890534.22)
    + .0028 * C(269.9, 954397.74)) * D;
  const g = (357.528 + .9856003 * days) * D;
  const sunLon = (280.46 + .9856474 * days + 1.915 * sin(g) + .02 * sin(2 * g)) * D;
  const tilt = (23.439 - .0000004 * days) * D;
  const place = (lon, lat) => ({
    ra: atan2(sin(lon) * cos(tilt) - Math.tan(lat) * sin(tilt), cos(lon)),
    dec: asin(sin(lat) * cos(tilt) + cos(lat) * sin(tilt) * sin(lon)),
  });
  return { moon: place(lon, lat), sun: place(sunLon, 0), parallax,
    radius: asin(.2725 * sin(parallax)),             // how big it looks, center to edge
    lit: (1 - cos(lat) * cos(lon - sunLon)) / 2 };   // share of the disk in sunlight
}

// ---------- Orbits ----------
// Approximate planet positions, good for 1800 to 2050: E. M. Standish, JPL, "Keplerian elements
// for approximate positions of the major planets", table 1. Each row is the name, a color, then
// a (AU), e, inclination, mean longitude, longitude of perihelion and of the node (degrees,
// J2000 ecliptic), then how much each one changes per century.
const PLANETS = [
  ["Mercury", "#c8b9a8", .38709927, .20563593, 7.00497902, 252.2503235, 77.45779628, 48.33076593, .00000037, .00001906, -.00594749, 149472.67411175, .16047689, -.12534081],
  ["Venus", "#f3d498", .72333566, .00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255, .0000039, -.00004107, -.0007889, 58517.81538729, .00268329, -.27769418],
  ["Earth", "#93cfff", 1.00000261, .01671123, -.00001531, 100.46457166, 102.93768193, 0, .00000562, -.00004392, -.01294668, 35999.37244981, .32327364, 0],
  ["Mars", "#da9475", 1.52371034, .0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891, .00001847, .00007882, -.00813131, 19140.30268499, .44441088, -.29257343],
  ["Jupiter", "#d8b798", 5.202887, .04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909, -.00011607, -.00013253, -.00183714, 3034.74612775, .21252668, .20469106],
  ["Saturn", "#e1d1ab", 9.53667594, .05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448, -.0012506, -.00050991, .00193609, 1222.49362201, -.41897216, -.28867794],
  ["Uranus", "#98d6d5", 19.18916464, .04725744, .77263783, 313.23810451, 170.9542763, 74.01692503, -.00196176, -.00004397, -.00242939, 428.48202785, .40805281, .04240589],
  ["Neptune", "#8aa6e7", 30.06992276, .00859048, 1.77004347, -55.12002969, 44.96476227, 131.78422574, .00026291, .00005105, .00035372, 218.45945325, -.32241464, -.00508664],
];
const EARTH = 2;

// Kepler's equation: from the time around an orbit (mean anomaly) to the place on it (eccentric
// anomaly), in radians. Newton's method alone can run away on a long, thin orbit near the Sun,
// so the answer is kept between two bounds that close in on it.
function eccentric(mean, e) {
  mean %= TURN;
  let low = mean - e, high = mean + e, E = mean;
  for (let i = 0; i < 60; i++) {
    const miss = E - e * sin(E) - mean;
    if (abs(miss) < 1e-13) break;
    if (miss > 0) high = E; else low = E;
    const next = E - miss / (1 - e * cos(E));
    E = next > low && next < high ? next : (low + high) / 2;
  }
  return E;
}
// Position from the Sun, in AU, for an eccentric anomaly on an orbit with these angles in radians.
function onOrbit(a, e, incl, peri, node, E) {
  const x = a * (cos(E) - e), y = a * sqrt(1 - e * e) * sin(E);
  const u = x * cos(peri) - y * sin(peri), v = x * sin(peri) + y * cos(peri);
  return [u * cos(node) - v * cos(incl) * sin(node), u * sin(node) + v * cos(incl) * cos(node), v * sin(incl)];
}
function planetElements(row, ms) {
  const T = centuries(ms), [a, e, i, L, p, n] = row.slice(2, 8).map((v, k) => v + T * row[k + 8]);
  return { a, e, i: i * D, peri: (p - n) * D, node: n * D, mean: (L - p) * D };
}
const planetAt = (row, ms) => {
  const o = planetElements(row, ms);
  return onOrbit(o.a, o.e, o.i, o.peri, o.node, eccentric(o.mean, o.e));
};

// The meteoroid's last trip around the Sun, ending where it met Earth at `end` (ms). Returns null
// when the measurements don't make a closed orbit that reaches Earth, or when one trip takes
// longer than the planet table covers. AU and degrees, as the network lists them.
const REACH = .01;                                   // AU: farther from Earth than this and something is off
function orbitOf({ axis: a, ecc, incl, near, peri, node }, end) {
  if (![a, ecc, incl, near, peri, node].every(Number.isFinite) || a <= 0 || ecc >= 1) return null;
  const years = a ** 1.5;
  if (years > new Date(end).getUTCFullYear() - 1800) return null;
  // The closest distance keeps more digits than the eccentricity on a very long orbit.
  const e = near > 0 && near <= a ? 1 - near / a : ecc;
  if (!(e >= 0)) return null;
  const I = incl * D, N = node * D, W = peri * D, earth = planetAt(PLANETS[EARTH], end), [X, Y, Z] = earth;
  // The point on the orbit in Earth's direction. It is usually near a node, but not exactly there.
  const nu = atan2((Y * cos(N) - X * sin(N)) * cos(I) + Z * sin(I), X * cos(N) + Y * sin(N)) - W;
  const E = atan2(sqrt(1 - e * e) * sin(nu), e + cos(nu)), M = E - e * sin(E);
  const from = E => onOrbit(a, e, I, W, N, E);
  const meeting = from(E), miss = hypot(...meeting.map((v, k) => v - earth[k]));
  if (!(miss <= REACH)) return null;
  // Turn the picture so the far end of the orbit points the same way for every meteor.
  const path = Array.from({ length: 1201 }, (_, k) => from(E + TURN * k / 1200));
  const far = path.reduce((p, q) => hypot(...p) > hypot(...q) ? p : q), spin = atan2(far[1], far[0]) - .2;
  const flat = ([x, y]) => [x * cos(spin) + y * sin(spin), x * sin(spin) - y * cos(spin)];
  const outline = path.map(flat), edge = outline.concat([[1.18, 1.18], [-1.18, -1.18]]);
  const xs = edge.map(p => p[0]), ys = edge.map(p => p[1]);
  return { end, years, miss, flat, path: outline, meeting: flat(meeting),
    at: f => from(eccentric(M + TURN * (f - 1), e)),     // f: 0 one trip ago, 1 at Earth
    rings: PLANETS.map(row => {
      const o = planetElements(row, end);
      return Array.from({ length: 181 }, (_, k) => flat(onOrbit(o.a, o.e, o.i, o.peri, o.node, TURN * k / 180)));
    }),
    left: min(...xs), right: max(...xs), top: min(...ys), bottom: max(...ys) };
}

const smooth = x => { x = max(0, min(1, x)); return x * x * x * (10 + x * (6 * x - 15)); };
const APPROACH = .735;                               // the share of the animation where the view starts to close in

// The date shown at progress p, 0 to 1. The clock runs evenly, then eases into the encounter;
// longer orbits run faster at first.
function dateAt(orbit, p) {
  const knee = .55, k = 2.32 + 1.17 * Math.log10(orbit.years), area = k * knee + 1 - knee;
  const f = p <= knee ? p * k / area : 1 - (1 - knee) / area * ((1 - p) / (1 - knee)) ** k;
  return { f, ms: orbit.end - (1 - f) * orbit.years * YEAR * DAY };
}

// Draw the trip at progress p. start = seconds since it began, arrive = 0 to 1 as the sky takes over.
function drawOrbit(canvas, orbit, { p, start, arrive, still, steady }) {
  const W = canvas.clientWidth, H = canvas.clientHeight, dpr = min(2, devicePixelRatio || 1);
  if (canvas.width !== Math.round(W * dpr)) canvas.width = Math.round(W * dpr);
  if (canvas.height !== Math.round(H * dpr)) canvas.height = Math.round(H * dpr);
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const { f, ms } = dateAt(orbit, p), { flat, meeting, left, right, top, bottom } = orbit;
  // Close in on the meeting point, which stays put. Never chase a moving planet.
  const close = steady ? 0 : smooth((p - APPROACH) / (1 - APPROACH));
  const whole = min((W - 58) / (right - left), (H - 102) / (bottom - top));
  const scale = whole * max(1, min(W, H) * .86 / whole) ** close;
  const u = (meeting[0] - (left + right) / 2) * whole * (1 - close), v = (meeting[1] - (top + bottom) / 2) * whole * (1 - close);
  const screen = ([x, y]) => [W / 2 + u + (x - meeting[0]) * scale, H / 2 + 7 + v + (y - meeting[1]) * scale];

  const back = g.createRadialGradient(W * .48, H * .46, 0, W / 2, H / 2, W * .78);
  back.addColorStop(0, "#09111b"); back.addColorStop(1, "#050a12");
  g.fillStyle = back; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 90; i++) {                     // decorative stars
    g.fillStyle = i % 7 ? "#d2e5ff32" : "#c0d8ff66";
    g.fillRect(W * (i * .618034 % 1), H * (i * i * .45733 % 1), 1, 1);
  }
  const line = (points, color, width) => {
    g.strokeStyle = color; g.lineWidth = width; g.beginPath();
    for (const point of points) g.lineTo(...screen(point));
    g.stroke();
  };
  const ball = (point, color, r, halo = 0) => {
    const [x, y] = screen(point);
    if (x < -10 || x > W + 10 || y < -10 || y > H + 10) return;
    if (halo) {
      const light = g.createRadialGradient(x, y, 0, x, y, halo);
      light.addColorStop(0, color + "50"); light.addColorStop(1, color + "00");
      g.fillStyle = light; g.fillRect(x - halo, y - halo, 2 * halo, 2 * halo);
    }
    g.fillStyle = color; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  };
  for (let i = PLANETS.length - 1; i >= 0; i--) if (i !== EARTH) line(orbit.rings[i], "#90a7b832", .8);
  line(orbit.rings[EARTH], still ? "#89c7ff" : "#81baf3cf", still ? 1.6 : 1.45);
  line(orbit.path, still ? "#ff988f" : "#fa928c", 1.7);
  ball([0, 0], "#ffda91", 4, 17);
  const sizes = [1.1, 1.5, 4 + 3 * close, 1.3, 2.9, 2.6, 2, 1.9];
  g.globalAlpha = .47 * min(1, start / .7);
  PLANETS.forEach((row, i) => { if (i !== EARTH) ball(flat(planetAt(row, ms)), "#a2b4bc", sizes[i]); });
  g.globalAlpha = 1;
  if (still) {                                       // only where they will meet
    ball(meeting, "#92caff", 4.2, 12);
    return ms;
  }
  const earth = flat(planetAt(PLANETS[EARTH], ms));
  ball(earth, PLANETS[EARTH][1], sizes[EARTH], 10);
  const body = flat(orbit.at(f));
  ball(body, "#ff938e", 4, 10);
  ball(body, "#fff5ea", 1.9);
  if (p === 1) {
    const [x, y] = screen(earth), r = 13 + 48 * arrive, flash = g.createRadialGradient(x, y, 0, x, y, r);
    flash.addColorStop(0, "#fff2df55"); flash.addColorStop(1, "#8acbff00");
    g.fillStyle = flash; g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  return ms;
}

return { moonAt, eccentric, orbitOf, dateAt, drawOrbit, APPROACH, PLANETS, planetAt };
})();
if (typeof module !== "undefined") module.exports = Space;

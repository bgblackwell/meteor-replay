/* Meteor Replay
   Plain JavaScript, no libraries. Read it top to bottom:
     1. Where you stand
     2. The core math: map position -> place in your sky
     3. Brightness
     4. Prepare the night's meteors
     5. The stars: where each one is in your sky, minute by minute
     6. Draw
     7. Clock and controls
     8. Pick a meteor and read its details
*/

// Focus rings are for keyboard users. iOS Safari shows :focus-visible when a script moves
// focus after a tap (closing the calendar, Return, and so on), so remember how the last
// input arrived and let style.css hide rings after touch or mouse input.
for (const type of ["pointerdown", "keydown"])
  addEventListener(type, e => { if (type === "pointerdown" || !e.metaKey && !e.ctrlKey && !e.altKey)
    document.documentElement.dataset.input = type === "keydown" ? "keyboard" : "pointer"; }, true);

// ---------- 1. Where you stand ----------
// Change these numbers and reload. The meteors stay put in space; only your view moves.
const HERE = previewCity ? NIGHT.observer : { name: "Albuquerque, NM", lat: 35.08, lon: -106.65, heightKm: 1.6, timeZone: NIGHT_ZONE };

const START = Date.parse(NIGHT.start);      // ms; every meteor time counts seconds from here
const HOUR = 3600;
const DUSK = NIGHT.dusk, DAWN = NIGHT.dawn;  // elapsed seconds from local noon


// ---------- 2. The core math ----------
const rad = (deg) => deg * Math.PI / 180;

// Step A: latitude, longitude, height -> x, y, z in km from the center of the Earth.
// The Earth is slightly squashed, so this uses the same WGS84 shape GPS does.
function toXYZ(lat, lon, h) {
  const a = 6378.137, e2 = 0.00669438;
  const sinLat = Math.sin(rad(lat)), cosLat = Math.cos(rad(lat));
  const n = a / Math.sqrt(1 - e2 * sinLat ** 2);
  return [
    (n + h) * cosLat * Math.cos(rad(lon)),
    (n + h) * cosLat * Math.sin(rad(lon)),
    (n * (1 - e2) + h) * sinLat,
  ];
}

// Step B: subtract your position from the meteor's to get an arrow pointing at it,
// then turn that arrow into east / north / up as you would feel them.
const me = toXYZ(HERE.lat, HERE.lon, HERE.heightKm);
const sLat = Math.sin(rad(HERE.lat)), cLat = Math.cos(rad(HERE.lat));
const sLon = Math.sin(rad(HERE.lon)), cLon = Math.cos(rad(HERE.lon));

const observerBasis = {me,sLat,cLat,sLon,cLon};
function countVisible({observer:{lat,lon,heightKm}, meteors, dusk, dawn}) {
  const basis = {me:toXYZ(lat,lon,heightKm), sLat:Math.sin(rad(lat)), cLat:Math.cos(rad(lat)),
    sLon:Math.sin(rad(lon)), cLon:Math.cos(rad(lon))};
  return meteors.filter(row => row[1] >= dusk && row[1] < dawn && visiblePath(row,true,basis)).length;
}
function lookAt([x, y, z], {me,sLat,cLat,sLon,cLon} = observerBasis) {
  const dx = x - me[0], dy = y - me[1], dz = z - me[2];
  const east = -sLon * dx + cLon * dy;
  const north = -sLat * cLon * dx - sLat * sLon * dy + cLat * dz;
  const up = cLat * cLon * dx + cLat * sLon * dy + sLat * dz;
  const km = Math.hypot(dx, dy, dz);
  return {
    altitude: Math.asin(up / km) * 180 / Math.PI,  // degrees above the horizon
    azimuth: Math.atan2(east, north),              // compass direction, 0 = north
    km,                                            // straight-line distance to it
  };
}

// Step C: sky -> flat circle. Center = overhead, rim = horizon.
// East gets a minus sign: lying on your back facing up, east is on your left.
function toDome(altitude, azimuth) {
  const r = (90 - altitude) / 90;
  return [-r * Math.sin(azimuth), -r * Math.cos(azimuth)];
}


// ---------- 3. Brightness ----------
// Magnitude runs backwards: smaller is brighter, and 5 steps = 100x the light.

// How much air the light comes through: 1 straight up, about 38 at the horizon.
const airmass = (altitude) => 1 / (Math.sin(rad(altitude)) + 0.50572 * (altitude + 6.07995) ** -1.6364);

// Distance and air both dim a meteor. The data gives brightness as if 100 km away.
function apparentMag(mag100, km, altitude) {
  const distance = 5 * Math.log10(km / 100);
  return mag100 + distance + 0.2 * airmass(altitude);  // 0.2 per airmass = clear, dry air
}

// Fade in, peak, fade out. s runs 0 to 1 along the path; peakAt is where this meteor
// really peaked. Two half-parabolas meet there. Both ends sit at magnitude +4, a guess
// at the faintest point the cameras could still follow.
function lightCurve(s, peakAt, peakMag) {
  const drop = Math.max(1.5, 4 - peakMag);
  const x = s < peakAt ? (peakAt - s) / peakAt : (s - peakAt) / (1 - peakAt || 1);
  return peakMag + drop * x * x;
}

// Magnitude -> 0..1 on screen. A screen cannot show a 1000x range, so this squeezes it.
const FAINTEST = 5.5;                                // about the naked-eye limit for a moving streak
const glow = (mag) => Math.max(0, Math.min(1, (FAINTEST - mag) / 6.5));


// Illustrative colors, not measured spectra. Use the same hue on every replay.
const unit = x => Math.max(0, Math.min(1, x));
const mixRGB = (a, b, f) => a.map((v, i) => Math.round(v + (b[i] - v) * f));
function meteorPalette(id, speed) {
  let hash = 0;
  for (const ch of id) hash = (31 * hash + ch.charCodeAt(0)) >>> 0;
  const variation = (hash % 1000 / 1000 - 0.5) * 0.32;
  const cool = unit((speed - 25) / 52 + variation);
  return { base: mixRGB([255, 165, 75], [119, 192, 255], cool), fast: unit((speed - 30) / 32) };
}

// A brief green tint follows fast, high segments. It never extends the wake.
// Height is in km along the trajectory, distinct from elevation in the sky.
function meteorTint(m, s, mag, delay, enhanced) {
  const high = unit((m.h1 + (m.h2 - m.h1) * s - 85) / 18);
  const oxygen = high * m.palette.fast * (1 - Math.exp(-delay / 0.055)) * Math.exp(-delay / 0.65);
  const hue = oxygen ? mixRGB(m.palette.base, [80, 255, 148], oxygen) : m.palette.base;
  const saturation = unit((3.8 - mag) / 6) * (enhanced ? 1 : 0.48);
  return mixRGB([255, 255, 255], hue, saturation).join(",");
}

// ---------- 4. Prepare the night ----------
const STEPS = 28;                                    // points along each path
// Calendar previews use the same visibility cutoff as the replay.
function visiblePath([, , , la1, lo1, h1, la2, lo2, h2, , peakMag, peakHt], visibleOnly = false, basis) {
  const a = toXYZ(la1, lo1, h1), b = toXYZ(la2, lo2, h2);
  const peakAt = Math.max(0, Math.min(1, (h1 - peakHt) / (h1 - h2 || 1)));
  const path = [];
  for (let i = 0; i <= STEPS; i++) {
    const s = i / STEPS;
    const at = lookAt(a.map((v, k) => v + (b[k] - v) * s), basis);
    if (at.altitude <= 0) continue;                  // below your horizon
    const mag = apparentMag(lightCurve(s, peakAt, peakMag), at.km, at.altitude);
    const [x, y] = toDome(at.altitude, at.azimuth);
    path.push({ s, x, y, glow: glow(mag), mag, altitude: at.altitude, azimuth: at.azimuth });
  }
  if (visibleOnly) return path.length >= 2 && path.some(point => point.mag <= FAINTEST);
  if (path.length < 2) return null;
  const best = path.reduce((p, q) => (q.mag < p.mag ? q : p));
  if (best.mag > FAINTEST) return null;                 // too faint to see from here
  return {a, b, path, best};
}
// Match trim.py sky_span using the first and last above-horizon directions.
function skyArc(path) {
  const start = path[0], end = path[path.length - 1];
  const a = rad(start.altitude), b = rad(end.altitude);
  const cosine = Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos(end.azimuth - start.azimuth);
  return Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI;
}
const arcLabel = degrees => degrees < 0.05 ? "<0.1°" : degrees.toFixed(1) + "°";
const meteors = [];
for (const row of NIGHT.meteors) {
  const [id, t, shower, , , h1, , , h2, duration, peakMag, ,
  vInit, vAvg, entry, grams, cameras, stationIds, raGeo, decGeo,
  axis, ecc, incl, near, far, peri, node, tisserand] = row;
  if (t < DUSK || t >= DAWN) continue;
  const projected = visiblePath(row);
  if (!projected) continue;
  const {a, b, path, best} = projected;
  const length = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);   // km
  const palette = meteorPalette(id, vInit ?? length / duration);
  meteors.push({ palette, arc: skyArc(path),
    id, t, shower, duration, path, best, h1, h2, length, peakMag,
    vInit, vAvg, entry, grams, cameras, stationIds,
    orbit: { axis, ecc, incl, near, far, peri, node, tisserand },
    a, b,                                            // start and end, km from Earth's center
  });
}


// ---------- 5. The stars ----------
// STARS and CONSTELLATIONS come from stars.js. Star maps give each star's place on the sky's
// own grid, which turns with the stars instead of with the Earth:
//   right ascension (RA), like longitude, and declination (Dec), like latitude, in degrees.
// Those maps are drawn for the year 2000. Three steps turn them into your sky tonight.

// Step A: precession. The Earth's axis wobbles like a slow spinning top, so the grid slides
// about 1 degree every 72 years. By 2026 that is 0.36 degrees, enough to show, so slide every
// star once to the grid of this date. (The meteor data already uses the Earth as it is now.)
const julianDay = (ms) => ms / 86400000 + 2440587.5; // astronomers count days from 4713 BC
const T = (julianDay(START) - 2451545) / 36525;     // centuries since the start of 2000
const arcsec = (a, b, c) => rad((a * T + b * T ** 2 + c * T ** 3) / 3600);
const ZETA = arcsec(2306.2181, 0.30188, 0.017998);  // the standard IAU 1976 angles
const ZED = arcsec(2306.2181, 1.09468, 0.018203);
const THETA = arcsec(2004.3109, -0.42665, -0.041833);

function precess(ra, dec) {                         // degrees in, radians out
  const a = rad(ra) + ZETA, cosD = Math.cos(rad(dec)), sinD = Math.sin(rad(dec));
  const x = Math.cos(THETA) * cosD * Math.cos(a) - Math.sin(THETA) * sinD;
  const y = cosD * Math.sin(a);
  const z = Math.sin(THETA) * cosD * Math.cos(a) + Math.cos(THETA) * sinD;
  return { ra: Math.atan2(y, x) + ZED, dec: Math.asin(z) };
}

// Step B: the Earth turns. Sidereal time is the RA that is crossing your north-south line
// right now. It goes round once every 23 h 56 min, a little faster than the clock.
const siderealTime = (ms) => rad(280.46061837 + 360.98564736629 * (julianDay(ms) - 2451545) + HERE.lon);

// Step C: RA and Dec -> altitude and azimuth for you, the same kind of answer lookAt gives.
// Hour angle = how far the star has turned past your north-south line.
// No refraction: the air lifts stars near the horizon by up to half a degree, but the meteor
// positions don't include it either, so leaving it out keeps the two in step.
function starAt({ ra, dec }, sidereal) {
  const h = sidereal - ra;
  const sinD = Math.sin(dec), cosD = Math.cos(dec), cosH = Math.cos(h);
  return {
    altitude: Math.asin(sLat * sinD + cLat * cosD * cosH) * 180 / Math.PI,
    azimuth: Math.atan2(-cosD * Math.sin(h), cLat * sinD - sLat * cosD * cosH),  // 0 = north, east positive
  };
}

// Star color from its B-V index (blue minus visual brightness, measured by Hipparcos).
// B-V -> temperature (Ballesteros 2012) -> the color of something glowing that hot.
// Your eye sees most stars as white, so the tint is kept gentle.
const GLOWS = [[3000, 255, 180, 107], [4000, 255, 209, 163], [5000, 255, 228, 206], [6000, 255, 243, 239],
  [7000, 245, 243, 255], [8000, 227, 233, 255], [10000, 204, 219, 255], [15000, 181, 205, 255], [30000, 159, 191, 255]];
function starColor(bv) {
  const kelvin = 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));
  const i = Math.max(1, GLOWS.findIndex(([k]) => k >= kelvin));
  const [k1, ...c1] = GLOWS[i - 1], [k2, ...c2] = GLOWS[i < 0 ? GLOWS.length - 1 : i];
  const f = Math.max(0, Math.min(1, (kelvin - k1) / (k2 - k1 || 1)));
  const rgb = c1.map((c, n) => Math.round(255 - 0.6 * (255 - (c + (c2[n] - c) * f))));  // 60% tint
  return rgb.join(",");
}

const stars = STARS
  .map(([ra, dec, mag, bv]) => ({ ...precess(ra, dec), mag, color: starColor(bv) }))
  .sort((a, b) => b.mag - a.mag);                   // faint first, so bright ones draw on top

// Constellation lines are straight on a flat star map but curve on the dome, so cut each one
// into pieces no longer than 2 degrees, following the sky's great circles.
function subdivide([ra1, dec1], [ra2, dec2]) {
  const v = (ra, dec) => [Math.cos(rad(dec)) * Math.cos(rad(ra)), Math.cos(rad(dec)) * Math.sin(rad(ra)), Math.sin(rad(dec))];
  const a = v(ra1, dec1), b = v(ra2, dec2);
  const angle = Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const n = Math.max(1, Math.ceil(angle / rad(2)));
  const points = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n, wa = Math.sin((1 - f) * angle) / Math.sin(angle || 1), wb = Math.sin(f * angle) / Math.sin(angle || 1);
    const [x, y, z] = angle ? a.map((c, k) => wa * c + wb * b[k]) : a;
    points.push(precess(Math.atan2(y, x) * 180 / Math.PI, Math.asin(Math.max(-1, Math.min(1, z))) * 180 / Math.PI));
  }
  return points;
}
const figures = CONSTELLATIONS.map(({ name, label, lines }) => ({
  name,
  label: precess(...label),
  lines: lines.map((line) => line.slice(1).flatMap((p, i) => subdivide(line[i], p).slice(i ? 1 : 0))),
}));


// A fixed, random-looking number from 0 to 1 for any text: the same text always gives the same
// number, so the weighted coin tosses below come out the same on every reload.
function hash01(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}


// ---------- Persistent trains ----------
// Some meteors leave a faint glowing ribbon that hangs in the sky for minutes, bent by
// high-altitude winds. The odds below come from a camera study at the Sevilleta refuge, just
// south of Albuquerque, matched with Global Meteor Network data (Cordonnier et al. 2024,
// "Not So Fast: A New Catalog of Meteor Persistent Trains", arXiv 2407.18344):
//   - The best predictor is how low the meteor gets. Trains form in a layer about 85 to 93 km
//     up, where ozone helps metal atoms from the meteor keep glowing. A meteor that burns out
//     above about 93.5 km almost never leaves one.
//   - For meteors that get that low, the study gives a rate per shower, and for the rest a
//     rate by the kind of orbit they came from.
// The study's camera picked up fainter glows than an eye can, so these are generous.
const TRAIN_ZONE = 93.5;                             // km: burn out above this and there is no train
const TRAIN_RATE = {                                 // shower: share of meteors reaching the layer that left a train
  GEM: 0.172, TAH: 0.487, STA: 0.266, STS: 0.333, AND: 0.583, NTA: 0.212, HYD: 0.164, OER: 0.333,
  LYR: 0.188, QUA: 0.125, MON: 0.2, DAT: 0.125, NOO: 0.103, COM: 0.087, ORI: 0.057, SDA: 0.048,
};                                                   // (only showers with 20 or more such meteors in the study)
const TRAIN_BY_ORBIT = [[2, 0.104, "comet-like (long-period)"], [3, 0.243, "comet-like (short-period)"],
  [Infinity, 0.166, "asteroid-like"]];               // Tisserand number up to 2, up to 3, above 3
const TRAIN_MINUTES = [[1, 2, 119], [2, 5, 185], [5, 10, 139], [10, 15, 54], [15, 30, 35]];  // study's counts

function trainChance(m) {
  if (m.h2 > TRAIN_ZONE) return { p: 0.01, why: "high" };
  if (TRAIN_RATE[m.shower] != null) return { p: TRAIN_RATE[m.shower], why: "shower" };
  if (!Number.isFinite(m.orbit.tisserand)) return { p: 0, why: "unknown" };
  const [, p, kind] = TRAIN_BY_ORBIT.find(([top]) => m.orbit.tisserand <= top);
  return { p, why: "orbit", kind };
}

// Which meteors get a modeled train: a weighted coin toss seeded by the meteor's ID, so it is
// the same every time. Its life is drawn from the study's spread of train durations.
function modeledTrain(m, p) {
  if (hash01("train " + m.id) >= p) return null;
  const total = TRAIN_MINUTES.reduce((sum, [, , n]) => sum + n, 0);
  let roll = hash01("life " + m.id) * total, bin = TRAIN_MINUTES[0];
  for (bin of TRAIN_MINUTES) { if (roll < bin[2]) break; roll -= bin[2]; }
  const minutes = bin[0] + (bin[1] - bin[0]) * hash01("within " + m.id);
  // The glowing part: where the path crosses 85 to 93 km, or its lowest 8 km if it misses that.
  let top = Math.min(93, m.h1), bottom = Math.max(85, m.h2);
  if (top - bottom < 1) { top = Math.min(m.h1, m.h2 + 8); bottom = m.h2; }
  const sAt = (h) => (m.h1 - h) / (m.h1 - m.h2 || 1);
  const along = Array.from({ length: 13 }, (_, i) => sAt(top) + (sAt(bottom) - sAt(top)) * i / 12);
  return { life: minutes * 60, along, heights: along.map((s) => m.h1 + (m.h2 - m.h1) * s) };
}

const trains = [];
for (const m of meteors) {
  m.trainOdds = trainChance(m);
  m.train = modeledTrain(m, m.trainOdds.p);
  if (m.train) trains.push(m);
}

// Wind at train height: one breeze for the night, about 50 m/s from a random direction, that
// gets stronger and turns with height, so trains drift, bend and twist. That gives 26 to 74 m/s
// across the layer; measured train drifts run 27 to 81 m/s (Spurný et al. 2014).
const WIND_FROM = 2 * Math.PI * hash01("wind tonight");
const EAST = [-sLon, cLon, 0], NORTH = [-sLat * cLon, -sLat * sLon, cLat];   // at your spot
function trainPoints(m, seconds) {                   // where the train is, seconds after it formed
  const points = [];
  m.train.along.forEach((s, i) => {
    const h = m.train.heights[i];
    const speed = 50 + 6 * (h - 89), heading = WIND_FROM + rad(15) * (h - 89);
    const km = speed * seconds / 1000;
    const de = km * Math.sin(heading), dn = km * Math.cos(heading);
    const at = lookAt(m.a.map((v, k) => v + (m.b[k] - v) * s + EAST[k] * de + NORTH[k] * dn));
    points.push(at.altitude > 0 ? toDome(at.altitude, at.azimuth) : null);
  });
  return points;
}
const trainsNow = () => trains.filter((m) => m.t <= now && now < m.t + m.train.life);


// ---------- 6. Draw ----------
const $ = (id) => document.getElementById(id);
const canvas = $("sky"), ctx = canvas.getContext("2d");
let sizeW = 0, sizeH = 0, R = 0;                     // canvas width, height and dome radius, in px
let dpr = 1, baseR = 0;                              // pixel density; dome radius when not zoomed
let zoom = 1, panX = 0, panY = 0;                    // zoom (1 to 8) and how far the dome is shifted, px
// How long a streak lingers, by how bright the meteor got. A faint one is a quick scratch that
// is gone in about half a second. A bright one leaves a glowing wake: its whole streak hangs for
// a moment, then shrinks back toward where it burned out. Fireballs glow on for several seconds.
//   hold:    seconds the streak stays whole after burning out
//   retract: how fast the oldest end starts to go, as a share of the meteor's own speed
//   fade:    seconds each bit takes to dim away once it starts, on a gentle curve
// Numbers at a few peak magnitudes, straight lines between them.
const LINGER = [  // magnitude, hold, retract, fade
  [2, 0.08, 1, 0.5], [-1, 0.5, 0.6, 1.0], [-3, 1.0, 0.3, 2.0], [-4.5, 1.0, 0.3, 3.5]];
function lingerFor(mag) {
  if (mag >= LINGER[0][0]) return LINGER[0].slice(1);
  for (let i = 1; i < LINGER.length; i++) {
    const a = LINGER[i - 1], b = LINGER[i];
    if (mag >= b[0]) { const f = (a[0] - mag) / (a[0] - b[0]); return [1, 2, 3].map((k) => a[k] + (b[k] - a[k]) * f); }
  }
  return LINGER.at(-1).slice(1);
}
for (const m of meteors) {
  [m.hold, m.retract, m.fade] = lingerFor(m.best.mag);
  m.out = m.duration + m.hold + m.fade;             // seconds from first glow until nothing is left
}

// How lit a bit of streak is, 0 to 1: s = where along the path it is, age = seconds since the
// meteor lit up. It dims a little as the head moves on, then fades out from the oldest end.
function lightAt(m, s, age) {
  const lit = s * m.duration;                        // when the head passed it
  const fadeFrom = m.duration + m.hold - (1 - s) * m.duration * m.retract;
  if (age < fadeFrom) return 1 - 0.25 * Math.min(1, (age - lit) / Math.max(0.05, fadeFrom - lit));
  const x = Math.min(1, (age - fadeFrom) / m.fade);
  return 0.75 * (1 - x) ** 1.5;
}

function resize() {
  dpr = Math.min(2, devicePixelRatio || 1);
  // The dome stays circular even when the canvas fills a rectangular pane.
  sizeW = canvas.clientWidth; sizeH = canvas.clientHeight || sizeW;
  baseR = Math.max(1, Math.min(sizeW, sizeH) / 2 - 24);  // never zero or less, even mid-layout
  // Assigning either dimension clears the bitmap, even at the same size.
  const w = Math.round(sizeW * dpr), h = Math.round(sizeH * dpr);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  if (player && !player.manual && !tween) ({ zoom, panX, panY } = framing());
  applyView();
  // ResizeObserver runs after animation callbacks. Paint before this frame is presented.
  if (player) paintPlayer(); else drawSky();
  redraw = false;
}

// Zooming makes the dome bigger, not the dots: stars and meteors stay the same size on screen,
// as in binoculars. The dome can't be dragged so far that its edge comes inside the view.
let zoomIdle;
function revealZoom() {
  const badge = $("zoom-reset");
  clearTimeout(zoomIdle);
  badge.classList.remove("faded");
  if (!badge.hidden) zoomIdle = setTimeout(() => badge.classList.add("faded"), 3000);
}
function applyView() {
  redraw = true;
  zoom = Math.max(1, Math.min(8, zoom));
  canvas.style.touchAction = zoom === 1 && !fullscreenOn() ? "pan-y" : "none";
  R = baseR * zoom;
  // The player centers a meteor wherever it is, so the horizon may come well inside the view.
  const room = player ? R : R - baseR;
  panX = Math.max(-room, Math.min(room, panX));
  panY = Math.max(-room, Math.min(room, panY));
  // Put the dome's center at 0,0. The shift is in physical pixels, so it needs the dpr too.
  ctx.setTransform(dpr, 0, 0, dpr, dpr * (sizeW / 2 + panX), dpr * (sizeH / 2 + panY));
  $("zoom-reset").hidden = zoom <= 1.001;
  $("zoom-reset").textContent = zoom.toFixed(1) + "×";
  if (!$("zoom-reset").hidden) revealZoom();
  $("zoom-slider").value = Math.log(zoom) / Math.log(8);  // the slider is even in steps of doubling
  $("zoom-slider").setAttribute("aria-valuetext", `${zoom.toFixed(1)} times`);
}
// Zoom by a factor, keeping the sky under the point (x, y) in place (px from the canvas center).
let countedZoom = false;
function zoomAt(factor, x, y) {
  manualCamera();
  const before = zoom;
  zoom = Math.max(1, Math.min(8, zoom * factor));
  if (!countedZoom && zoom !== before) { countedZoom = true; window.replayMetric?.("sky_zoomed"); }
  panX = x - (x - panX) * zoom / before;
  panY = y - (y - panY) * zoom / before;
  applyView();
}

function drawDome() {
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.restore();
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, R);
  if ($("glow").checked) {                           // the sky lighter toward the horizon
    g.addColorStop(0, "#050a12"); g.addColorStop(0.7, "#08131d"); g.addColorStop(1, "#16303a");
  } else {
    g.addColorStop(0, "#050a12"); g.addColorStop(1, "#070d16");
  }
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(0, 0, R, 0, 7); ctx.fill();
  if ($("glow").checked) {                           // faint airglow and distant lights near the horizon
    const haze = ctx.createRadialGradient(0, 0, R * 0.5, 0, 0, R);
    haze.addColorStop(0, "rgba(80,110,100,0)");
    haze.addColorStop(1, "rgba(80,110,100,0.12)");
    ctx.fillStyle = haze;
    ctx.beginPath(); ctx.arc(0, 0, R, 0, 7); ctx.fill();
  }
  ctx.strokeStyle = "rgba(190,215,215,.22)"; ctx.lineWidth = 1;   // the horizon
  ctx.beginPath(); ctx.arc(0, 0, R, 0, 7); ctx.stroke();
  ctx.strokeStyle = "rgba(190,215,215,.16)"; ctx.lineWidth = 1;
  const grid = $("grid").checked;
  if (grid) for (const alt of [30, 60]) { ctx.beginPath(); ctx.arc(0, 0, R * (90 - alt) / 90, 0, 7); ctx.stroke(); }
  ctx.fillStyle = "rgba(163,181,179,.6)";              // labels a little see-through
  ctx.font = "600 15px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText("N", 0, -R - 12); ctx.fillText("S", 0, R + 13);
  ctx.fillText("E", -R - 13, 0); ctx.fillText("W", R + 13, 0);
  ctx.font = "13px system-ui, sans-serif";
  if (grid) { ctx.fillText("30° up", 0, R * 2 / 3 - 10); ctx.fillText("60° up", 0, R / 3 - 10); }
}

// Fine star radii in CSS pixels, before the adaptive dome-size adjustment.
// Keep meteor heads and streaks on their existing, larger scale.
const starSize = (mag) => Math.max(0.4, 1.35 - 0.16 * mag);
const pointSize = (mag) => mag > -1.5 ? Math.max(0.4, 0.5 + 0.33 * (6 - mag)) : Math.min(7, 2.98 + 0.5 * (-1.5 - mag));

// Scale only the star field. A phone zoomed into the same area as a large
// display should reveal the same detail, without changing meteor brightness.
function smoothUnit(value) {
  const t = unit(value);
  return t * t * (3 - 2 * t);
}

// Reuse one soft point per catalog tint. The destination rectangle supplies its
// position and size, and globalAlpha supplies its instantaneous brightness.
const starBrushes = new Map();
function starBrush(color) {
  let brush = starBrushes.get(color);
  if (!brush) {
    brush = document.createElement("canvas");
    brush.width = brush.height = 24;
    const ink = brush.getContext("2d");
    const gradient = ink.createRadialGradient(12, 12, 0, 12, 12, 12);
    gradient.addColorStop(0, `rgb(${color})`);
    gradient.addColorStop(0.36, `rgba(${color},0.95)`);
    gradient.addColorStop(0.72, `rgba(${color},0.38)`);
    gradient.addColorStop(1, `rgba(${color},0)`);
    ink.fillStyle = gradient;
    ink.fillRect(0, 0, 24, 24);
    starBrushes.set(color, brush);
  }
  return brush;
}

function drawStars(sidereal) {
  const tight = 1 - smoothUnit((R - 140) / 235);
  // Small domes use pinpoints. Restore the usual cores and halos together
  // as the projected diameter grows from 390 to 620 CSS pixels.
  const detail = smoothUnit((R - 195) / 115);
  const cx = sizeW / 2 + panX, cy = sizeH / 2 + panY;
  ctx.save();
  for (const star of stars) {
    const { altitude, azimuth } = starAt(star, sidereal);
    if (altitude <= 0) continue;
    const mag = star.mag + 0.2 * airmass(altitude);
    if (mag > 6) continue;
    const [x, y] = toDome(altitude, azimuth);
    const px = cx + x * R, py = cy + y * R;
    if (px < -10 || py < -10 || px > sizeW + 10 || py > sizeH + 10) continue;
    const faint = smoothUnit((mag - 3.1) / 2.9);
    const bright = 1 - smoothUnit((mag - 1.5) / 2.8);
    const core = 1 - 0.31 * tight * (1 - detail) * bright;
    const r = starSize(mag) * core * (1 - 0.19 * tight * (0.65 + 0.35 * faint));
    const radius = Math.max(0.8, r * 1.52);
    ctx.globalAlpha = Math.min(1, 0.22 + 0.16 * (6 - mag)) * (1 - 0.87 * tight * faint);
    ctx.drawImage(starBrush(star.color), x * R - radius, y * R - radius, radius * 2, radius * 2);
    if (mag < 1.5 && detail > 0) {
      ctx.save();
      ctx.translate(x * R, y * R);
      ctx.globalAlpha = detail;
      const glow = ctx.createRadialGradient(0, 0, r, 0, 0, r * 3);
      glow.addColorStop(0, `rgba(${star.color},${Math.min(0.2, 0.06 * (2 - mag))})`);
      glow.addColorStop(1, `rgba(${star.color},0)`);
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(0, 0, r * 3, 0, 7); ctx.fill();
      ctx.restore();
    }
  }
  ctx.restore();
}

function drawConstellations(sidereal) {
  ctx.strokeStyle = "rgba(150,190,205,.3)"; ctx.lineWidth = 1;
  ctx.beginPath();
  for (const { lines } of figures) {
    for (const line of lines) {
      let before = null;                            // the previous point, if it is above the horizon
      for (const p of line) {
        const at = starAt(p, sidereal);
        const here = at.altitude > 0 ? toDome(at.altitude, at.azimuth) : null;
        if (before && here) { ctx.moveTo(before[0] * R, before[1] * R); ctx.lineTo(here[0] * R, here[1] * R); }
        before = here;
      }
    }
  }
  ctx.stroke();
  ctx.fillStyle = "rgba(163,181,179,.5)"; ctx.font = "12px system-ui, sans-serif";
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  for (const { name, label } of figures) {
    const at = starAt(label, sidereal);
    if (at.altitude < 3) continue;
    const [x, y] = toDome(at.altitude, at.azimuth);
    ctx.fillText(name, x * R, y * R);
  }
}

// The Moon where it really was, tilted and lit as it really was. The disk is drawn larger than
// life, because at true scale it would be about two pixels wide.
function drawMoon(sidereal) {
  const { moon, sun, parallax, radius, lit } = Space.moonAt(START + now * 1000);
  const at = starAt(moon, sidereal), day = starAt(sun, sidereal);
  // Seen from the ground instead of the Earth's center, the Moon sits up to a degree lower.
  const altitude = at.altitude - parallax * Math.cos(rad(at.altitude)) * 180 / Math.PI;
  if (altitude <= 0) return;
  const [x, y] = toDome(altitude, at.azimuth);
  ctx.save();
  ctx.beginPath(); ctx.arc(0, 0, R, 0, 7); ctx.clip();
  ctx.translate(x * R, y * R);
  // Turn the bright side toward the Sun.
  const up = rad(altitude), sunUp = rad(day.altitude), turn = day.azimuth - at.azimuth;
  const side = Math.cos(sunUp) * Math.sin(turn);
  const higher = Math.cos(up) * Math.sin(sunUp) - Math.sin(up) * Math.cos(sunUp) * Math.cos(turn);
  const sinA = Math.sin(at.azimuth), cosA = Math.cos(at.azimuth);
  ctx.rotate(Math.atan2(higher * cosA + side * sinA, higher * sinA - side * cosA));
  const low = Math.exp(-altitude / 10);              // warmer near the horizon
  const color = `255,${Math.round(249 - 55 * low)},${Math.round(234 - 100 * low)}`;
  const light = lit ** 1.65 * (0.6 + 0.4 * Math.sin(up));
  const r = Math.max(4 * R * radius / Math.PI / 2, 3.65 * Math.min(1.14, 0.9 + baseR / 1200));
  ctx.globalCompositeOperation = "lighter";
  for (const [size, strength] of [[Math.max(60, R * 0.43), 0.11], [Math.max(22, r * 8), 0.23], [Math.max(5, r * 2.6), 0.42]]) {
    const wash = ctx.createRadialGradient(0, 0, 0, 0, 0, size);
    for (const [stop, share] of [[0, 1], [0.12, 0.66], [0.32, 0.29], [0.6, 0.085], [1, 0]])
      wash.addColorStop(stop, `rgba(${color},${share * strength * light})`);
    ctx.fillStyle = wash; ctx.fillRect(-size, -size, 2 * size, 2 * size);
  }
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "#101a24"; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);          // the sunlit half, then the edge of night
  ctx.ellipse(0, 0, Math.abs(1 - 2 * lit) * r, r, 0, Math.PI / 2, -Math.PI / 2, lit < 0.5);
  const face = ctx.createRadialGradient(0.2 * r, -0.15 * r, 0, 0, 0, r);
  face.addColorStop(0, "#fffef6"); face.addColorStop(0.68, `rgb(${color})`); face.addColorStop(1, `rgba(${color},.84)`);
  ctx.fillStyle = face; ctx.fill();
  ctx.restore();
}

// A ring where each of the night's showers seems to come from: the middle of its meteors' measured
// radiants. Each ring is a real button, for the keyboard, that lets pointers through to the sky.
let radiants, namedRadiant = null;
function findRadiants() {
  const middle = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return nightShowers.map(({ code, name }) => {
    const rows = NIGHT.meteors.filter(row => row[2] === code && Number.isFinite(row[18]) && Number.isFinite(row[19]));
    if (rows.length < 3) return null;
    // Measure right ascension from the average direction, so a shower at 0° doesn't split into 1° and 359°.
    const sum = f => rows.reduce((total, row) => total + f(rad(row[18])), 0);
    const center = Math.atan2(sum(Math.sin), sum(Math.cos)) * 180 / Math.PI;
    const ra = center + middle(rows.map(row => ((row[18] - center) % 360 + 540) % 360 - 180));
    const button = document.createElement("button"), label = document.createElement("span");
    button.type = "button";
    button.className = "radiant";
    button.setAttribute("aria-label", name + " radiant");
    button.setAttribute("aria-expanded", "false");
    label.textContent = name;
    label.hidden = true;
    button.append(label);
    dome.append(button);
    const radiant = { button, label, spot: precess(ra, middle(rows.map(row => row[19]))) };
    button.onclick = () => nameRadiant(namedRadiant === radiant ? null : radiant);
    return radiant;
  }).filter(Boolean);
}
function nameRadiant(radiant) {
  if (namedRadiant) { namedRadiant.button.setAttribute("aria-expanded", "false"); namedRadiant.label.hidden = true; }
  namedRadiant = radiant;
  if (radiant) { radiant.button.setAttribute("aria-expanded", "true"); radiant.label.hidden = false; }
  redraw = true;
}
function placeRadiants(sidereal) {
  const on = $("radiants").checked && !player;
  if (!on && !radiants) return;
  for (const radiant of radiants ??= findRadiants()) {
    const { button, label, spot } = radiant, at = starAt(spot, sidereal), [u, v] = toDome(at.altitude, at.azimuth);
    const x = radiant.x = sizeW / 2 + panX + u * R, y = radiant.y = sizeH / 2 + panY + v * R;
    button.hidden = !on || at.altitude < 0 || x < 0 || x > sizeW || y < 0 || y > sizeH;
    if (button.hidden) { if (namedRadiant === radiant) nameRadiant(null); continue; }
    button.style.transform = `translate(${x - 22}px,${y - 22}px)`;
    if (namedRadiant !== radiant) continue;
    const wide = label.offsetWidth;                  // keep the name inside the sky
    label.style.left = 22 + Math.max(6 - x, Math.min(-wide / 2, sizeW - x - wide - 6)) + "px";
    label.style.top = y < 53 ? "37px" : "-25px";
  }
}
// A tap on a ring names its shower. Anywhere else puts the name away.
function tapRadiant(e) {
  const box = canvas.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
  const away = radiant => Math.hypot(radiant.x - x, radiant.y - y);
  const near = (radiants ?? []).filter(radiant => !radiant.button.hidden && away(radiant) <= 22).sort((a, b) => away(a) - away(b))[0];
  if (!near && !namedRadiant) return false;
  nameRadiant(near === namedRadiant ? null : near ?? null);
  return true;
}
addEventListener("keydown", e => {
  if (e.key !== "Escape" || !namedRadiant || !$("menu").hidden || document.querySelector("dialog[open]")) return;
  nameRadiant(null);
  e.stopImmediatePropagation();
}, true);

// A train is faint: a dim, warm ribbon that fades in, holds, then fades out over the second
// half of its life, slowly widening as it spreads. Brighter meteors leave brighter trains.
function drawTrains() {
  ctx.lineJoin = ctx.lineCap = "round";
  for (const m of trainsNow()) {
    const age = now - m.t, life = m.train.life;
    const strength = Math.max(0.15, Math.min(1, (4 - m.best.mag) / 6));
    const fade = Math.min(1, age / 5) * (age < life / 2 ? 1 : 1 - (age - life / 2) / (life / 2));
    const alpha = 0.3 * strength * fade;
    if (alpha < 0.01) continue;
    const width = 1.2 + 2 * age / life;
    for (const [w, a] of [[width * 3, alpha * 0.25], [width, alpha]]) {
      ctx.strokeStyle = `rgba(255,208,165,${a})`; ctx.lineWidth = w;
      ctx.beginPath();
      let on = false;
      for (const p of trainPoints(m, age)) {
        if (!p) { on = false; continue; }
        on ? ctx.lineTo(p[0] * R, p[1] * R) : ctx.moveTo(p[0] * R, p[1] * R);
        on = true;
      }
      ctx.stroke();
    }
  }
  ctx.lineJoin = "miter"; ctx.lineCap = "butt";
}

// A streak in flight is one tapered shape, sampled back from its head: closely near the head,
// where the light changes fastest, and sparsely along the old wake. age = seconds since it lit up.
function drawStreak(m, age) {
  const enhanced = $("enhanced").checked, bright = unit((2 - m.best.mag) / 7);
  const end = Math.min(m.duration, age), points = [];
  for (let back = 0; ;) {
    const t = Math.max(0, end - back), lag = age - t, at = headAt(m, t);
    if (at) {
      // The bright leading edge quickly settles into a thinner, dimmer wake, on top of the
      // brightness-dependent hold and retraction in lightAt.
      const left = lightAt(m, t / m.duration, age) * (0.21 + 0.28 * bright + (0.79 - 0.28 * bright) * Math.exp(-lag / 0.075));
      const taper = 0.20 + 0.42 * left + 0.38 * Math.exp(-lag / 0.065);   // the tail narrows behind the head
      points.push({ x: at.x * R, y: at.y * R, half: Math.max(0.7, 1.4 * pointSize(at.mag) - 0.4) * taper / 2,
        light: glow(at.mag) * left, color: meteorTint(m, t / m.duration, at.mag, lag, enhanced) });
    }
    if (back >= end) break;
    back = Math.min(end, back + Math.min(0.08, 0.008 + back * 0.09));
  }
  const first = points[0], tail = points.at(-1);
  const dx = points.length > 1 ? tail.x - first.x : 0, dy = points.length > 1 ? tail.y - first.y : 0, span = dx * dx + dy * dy;
  if (span > 0.0001) {
    points.forEach((p, i) => {
      const a = points[i - 1] ?? p, b = points[i + 1] ?? p, long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      p.nx = (a.y - b.y) / long; p.ny = (b.x - a.x) / long;                  // across the streak
      p.along = unit(((p.x - first.x) * dx + (p.y - first.y) * dy) / span);
    });
    for (const [wide, share] of [[3.2, 0.1], [1, 1]]) {   // a thin, faint halo hugging the streak, then the streak
      const fill = ctx.createLinearGradient(first.x, first.y, tail.x, tail.y);
      ctx.beginPath();
      for (const p of points) {
        fill.addColorStop(p.along, `rgba(${p.color},${p.light * share})`);
        ctx.lineTo(p.x + p.nx * p.half * wide, p.y + p.ny * p.half * wide);
      }
      for (const p of points.toReversed?.() ?? [...points].reverse()) ctx.lineTo(p.x - p.nx * p.half * wide, p.y - p.ny * p.half * wide);
      ctx.closePath();
      ctx.fillStyle = fill; ctx.fill();
    }
  }
  drawHead(m, age, enhanced);
}

// A long exposure trail: every piece of the path up to `age` stays lit. Infinity draws all of it.
function drawTrail(m, age) {
  const SHARE = 0.85;                                // thinner and dimmer than a streak in flight
  const head = age / m.duration, enhanced = $("enhanced").checked;
  for (let i = 1; i < m.path.length; i++) {
    const p = m.path[i - 1], q = m.path[i];
    if (p.s > head) break;                           // not there yet
    // Clip the segment at the same visibility limit as its head.
    if (p.mag > FAINTEST && q.mag > FAINTEST) continue;
    const crossing = (FAINTEST - p.mag) / (q.mag - p.mag);
    const start = p.mag > FAINTEST ? crossing : 0;
    const end = q.mag > FAINTEST ? crossing : 1;
    const light = (q.mag > FAINTEST ? p.glow : q.glow) * SHARE;
    if (light <= 0) continue;
    const part = Math.min(end, (head - p.s) / (q.s - p.s));
    if (part <= start) continue;  // smooth motion between points
    const color = enhanced ? (q.enhancedTint ??= meteorTint(m, q.s, q.mag, 0, true))
                           : (q.naturalTint ??= meteorTint(m, q.s, q.mag, 0, false));
    ctx.beginPath();
    ctx.moveTo((p.x + (q.x - p.x) * start) * R, (p.y + (q.y - p.y) * start) * R);
    ctx.lineTo((p.x + (q.x - p.x) * part) * R, (p.y + (q.y - p.y) * part) * R);
    ctx.strokeStyle = `rgba(${color},${light})`;
    ctx.lineWidth = Math.max(0.7, 1.4 * pointSize(q.mag) - 0.4) * SHARE; ctx.stroke();
  }
}

// Where the head is right now, with its brightness, or null once it has burned out.
function headAt(m, age) {
  const head = age / m.duration;
  for (let i = 1; i < m.path.length; i++) {
    const p = m.path[i - 1], q = m.path[i];
    if (head < p.s || head > q.s) continue;
    const f = (head - p.s) / (q.s - p.s);
    return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f,
      mag: p.mag + (q.mag - p.mag) * f };
  }
  return null;
}

// The head: a point of light sized like a star of the same brightness, white-hot in the middle
// and fading fast at the edge, with a faint, short glow around it. Only the brightest add a
// slightly wider, very faint wing, as a camera shows.
function drawHead(m, age, enhanced) {
  const h = headAt(m, age);
  // Visibility is decided by apparent magnitude, just as in visiblePath.
  // The wake can be imperceptible while the moving point is still visible.
  if (!h || h.mag > FAINTEST) return;
  const x = h.x * R, y = h.y * R, c = meteorTint(m, age / m.duration, h.mag, 0, enhanced);
  const r = pointSize(h.mag), a = Math.min(1, 0.3 + glow(h.mag));
  const core = "255,255,255";
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 2.5);
  g.addColorStop(0, `rgba(${core},${a})`);
  g.addColorStop(0.25, `rgba(${core},${a * 0.9})`);
  g.addColorStop(0.4, `rgba(${c},${a * 0.4})`);
  g.addColorStop(0.65, `rgba(${c},${a * 0.08})`);
  g.addColorStop(1, `rgba(${c},0)`);
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x, y, r * 2.5, 0, 7); ctx.fill();
  if (h.mag < 0) {
    const wing = r * 5, w = ctx.createRadialGradient(x, y, r, x, y, wing);
    w.addColorStop(0, `rgba(${c},${Math.min(0.08, 0.02 * -h.mag)})`);
    w.addColorStop(1, `rgba(${c},0)`);
    ctx.fillStyle = w;
    ctx.beginPath(); ctx.arc(x, y, wing, 0, 7); ctx.fill();
  }
}

// A fireball brighter than about magnitude −6 lights the sky around it. Glare is
// strongest near the head and fades with angular distance, with a weak broad wash
// for light scattered across the sky. It illustrates glare and scatter under a
// clear dark sky; it is not a measured radiance. The response keeps growing past
// −8 but softly, so the brightest fireballs never wash out the whole dome.
const FLASH_STOPS = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 45, 60, 75, 90];
function skyFlash() {
  for (const x of live) {
    const head = headAt(x.m, x.age);
    if (!head || head.mag >= -6) continue;
    const flux = Math.expm1(-0.4 * Math.LN10 * (head.mag + 6));
    const amount = 0.23 * flux / (flux + 15);
    const hx = head.x * R, hy = head.y * R;
    // On the azimuthal equidistant dome the radial direction is true to angle,
    // but the tangential direction stretches by θ / sin θ.
    const theta = Math.hypot(head.x, head.y) * Math.PI / 2;
    const stretch = theta > 0 ? theta / Math.sin(theta) : 1;
    ctx.save();
    ctx.beginPath(); ctx.arc(0, 0, R, 0, 7); ctx.clip();
    ctx.translate(hx, hy); ctx.rotate(Math.atan2(hy, hx)); ctx.scale(1, stretch);
    const light = ctx.createRadialGradient(0, 0, 0, 0, 0, R);
    for (const deg of FLASH_STOPS) {
      const glare = 1 / (1 + (deg / 4) ** 2), haze = 0.14 * Math.exp(-deg / 35);
      light.addColorStop(deg / 90, `rgba(232,235,235,${amount * (glare + haze) * (1 - (deg / 90) ** 4)})`);
    }
    ctx.fillStyle = light;
    ctx.fillRect(-R, -R, 2 * R, 2 * R);
    ctx.restore();
  }
}


// ---------- Title card ----------
// Filled in from the data and settings, so another night or place only needs new data.

// "MST" or "MDT", from the moment itself, so daylight saving changes are handled.
const zoneFormat = new Intl.DateTimeFormat("en-US", { timeZone: HERE.timeZone, timeZoneName: "short" });
const zoneAbbr = (ms) => zoneFormat.formatToParts(ms).find((p) => p.type === "timeZoneName")?.value ?? "";

// Peak dates are for 2026 only; activity windows repeat every year. IMO calendar p. 11 and NASA for the Perseids. Other named
// maxima below come from the August and December AMS activity outlooks.
// Historical notes apply to every archive year. Keep them separate from annual peak dates.
// Sources: NASA Science meteor shower and comet profiles, NASA Watch the Skies and APOD 2022-06-04.
// Minor shower activity and speeds: American Meteor Society calendars and weekly outlooks.
const STORIES = {
  STA: "Southern Taurids are slow enough that you can sometimes follow one across the sky for several seconds. Each autumn, Earth spends weeks passing through a broad stream of debris linked to Comet Encke.",
  NTA: "The Northern Taurids and their southern cousins are behind the nickname “Halloween fireballs.” Around Halloween, both showers are active at once. You might see only a few meteors in an hour, but one could outshine every star in the sky.",
  CAP: "You might see only a few Alpha Capricornids in an hour, but they’re worth waiting for. This summer shower produces an unusually high proportion of bright fireballs that travel slowly across the sky.",
  NUE: "These September meteors hit Earth’s atmosphere at about 150,000 mph, nearly twice the speed of a Geminid. At that speed, even a tiny grain of dust can light up the sky.",
  NOO: "The famous October Orionids have a lesser-known namesake. A separate stream of debris produces the November Orionids, a quieter shower that lasts into December.",
  GEM: "The Geminids are one of the strongest showers of the year. Under dark skies at their December peak, you might see over 100 meteors an hour. Some of the brightest flash vivid green or blue. Their source is a rocky asteroid called 3200 Phaethon.",
  PER: "One of the year’s strongest showers, the Perseids are famous for fast, bright meteors and spectacular fireballs. Every August, Earth crosses the dust trail of Comet Swift–Tuttle. The comet itself won’t be back until 2126.",
  QUA: "The Quadrantids can rival the Geminids and Perseids in sheer numbers, but their peak lasts just a few hours. You could sleep through one of the best meteor showers of the year.",
  LYR: "Chinese observers recorded the Lyrids in 687 BCE. That means people have been watching this April shower for more than 2,700 years. Every so often, the usually quiet Lyrids surprise observers with a sudden burst of meteors.",
  ETA: "You don’t have to wait until 2061 to see something from Halley’s Comet. Every May, Earth passes through dust it left behind. These tiny particles hit our atmosphere at nearly 150,000 mph.",
  ORI: "Long after an Orionid disappears, a glowing trail can linger and twist in the upper atmosphere for several minutes. These fast October meteors come from Halley’s Comet, which also gives us May’s Eta Aquariids.",
  LEO: "On November 13, 1833, people across North America saw what looked like stars falling as thick as snow in a blizzard. In 1966, another Leonid storm brought thousands of meteors a minute. A storm like that could happen again, but it’s hard to predict when.",
  TAH: "In 1995, astronomers watched a comet break apart. Nearly 27 years later, Earth passed through some of the debris. The result was an unusual shower of slow-moving meteors in May 2022.",
  SDA: "The Southern Delta Aquariids put on a summer show that lasts for weeks. They’re still going when the Perseids peak in August, so you can catch both showers on the same night.",
  DRA: "Most years, the Draconids produce just a handful of slow-moving meteors each hour. In 1933 and again in 1946, observers saw thousands per hour.",
  URS: "Just before Christmas, the Ursids give us one last shower after the Geminids. Most years they’re quiet, but in 1945 and 1986 observers saw sudden bursts of meteors several times stronger than usual."
};
const PARENTS = {
  GEM: "3200 Phaethon", PER: "109P/Swift–Tuttle", LYR: "C/1861 G1 (Thatcher)",
  ETA: "1P/Halley", ORI: "1P/Halley", LEO: "55P/Tempel–Tuttle", URS: "8P/Tuttle",
  DRA: "21P/Giacobini–Zinner", TAH: "73P/Schwassmann–Wachmann 3"
};
function showerStory(code) {
  return STORIES[code] ?? SHOWER_INFO[code]?.note ?? STREAM_NOTES[code];
}
const SHOWER_INFO = {
  PER: { from: "07-17", to: "08-24", peak: "08-13", speed: 59 },
  SDA: { from: "07-12", to: "08-23", peak: "07-30", speed: 39 },
  ERI: { from: "07-10", to: "09-10", peak: "08-05", speed: 64,
    note: "These fast meteors appear to come from Eridanus, a constellation that winds across the sky like a river." },
  EHY: { from: "11-22", to: "12-31", peak: "12-08", speed: 62,
    note: "These meteors appear to come from near the head of Hydra, the water snake." },
  XVI: { from: "11-26", to: "12-30", peak: "12-15", speed: 68,
    note: "Observers in Japan identified this fast shower in video recordings from the SonotaCo network." },
  DSV: { from: "11-26", to: "01-24", peak: "12-23", speed: 66,
    note: "Despite its name, this shower lasts well into January. Its meteors trace back to Virgo." },
  DAB: { from: "12-11", to: "12-20", peak: "12-14", speed: 69,
    note: "This short shower overlaps the Geminids, but its meteors travel about twice as fast." },
  GEM: { from: "12-01", to: "12-24", peak: "12-14", speed: 34 },
  MON: { from: "11-23", to: "12-24", peak: "12-10", speed: 41,
    note: "A weak shower of a few meteors an hour, streaming from Monoceros, the Unicorn, beside Orion." },
  HYD: { from: "11-22", to: "12-31", peak: "12-07", speed: 58,
    note: "A minor shower of fast meteors, streaming from near the head of Hydra, the water snake." },
  COM: { from: "12-05", to: "02-04", peak: "12-19", speed: 63,
    note: "A faint, long-lasting shower of swift meteors that keeps going into early February." },
};
// Describe the stream, never an individual detection. A shower's namesake
// marks a reference point, and its radiant can drift over the season.
const STREAM_NOTES = {
  DOU: "These fast December meteors take their name from a star in Ursa Major, the Great Bear that contains the Big Dipper.",
  SCC: "The southern delta-Cancrids are a winter shower named for a star in Cancer, the crab. They have a northern counterpart.",
  SSX: "These swift meteors take their name from 6 Sextantis, a star in the faint constellation of the sextant.",
  ALY: "This winter shower is named for the brightest star in Lynx, a faint line of stars between the Great Bear and Auriga.",
  CMI: "This shower is named for Canis Minor, the little dog. Its two main stars form a short line near Orion.",
  DKD: "The December kappa-Draconids take their name from a star in Draco, the dragon that curls around the Little Dipper.",
  EVE: "These meteors are named for a star in Vela, the sails of the ship once known as Argo Navis.",
  PTS: "These relatively slow meteors take their name from a star in Taurus, the bull that faces Orion in the winter sky.",
  OER: "This slow shower is named for a star in Eridanus, the celestial river that begins near Orion’s foot.",
  PSU: "These fast meteors take their name from Psi Ursae Majoris, a star in the Great Bear just south of the Big Dipper.",
  AIC: "This late-summer shower takes its name from Iota Ceti, a star in the tail of Cetus, the whale.",
  AOA: "These meteors trace back to Aquarius, the water bearer. Several showers share this stretch of sky in August.",
  AUD: "These slow meteors fan out from the northern sky near Draco, the dragon that winds between the two Bears.",
  EQA: "Named for Epsilon Aquarii, this is one of the slower showers to cross the summer sky.",
  ETR: "These swift meteors take their name from Triangulum, a small triangle of stars between Andromeda and Aries.",
  FTC: "These meteors fan out from Cassiopeia, easy to spot by the W formed by its five brightest stars.",
  KAP: "The kappa-Perseids share a constellation with the better-known August Perseids, but their meteors come from a different stream.",
  NDA: "The northern and southern delta-Aquariids appear to fan out from two different parts of the sky around Aquarius.",
  PAU: "This shower takes its name from Piscis Austrinus, the southern fish. Its brightest star is Fomalhaut.",
  SIA: "These meteors belong to the southern branch of the iota-Aquariids, one of several summer showers named for Aquarius.",
  CVD: "These January meteors trace back toward Canes Venatici, the hunting dogs beneath the handle of the Big Dipper.",
  JBC: "These fast meteors are named for a star in Crater, a faint constellation shaped like a cup on the back of Hydra.",
  LBO: "This winter shower is named for Lambda Boötis, a star in the kite-shaped constellation of the herdsman.",
  NCC: "These relatively slow meteors trace back to Cancer, the faint constellation between Gemini and Leo.",
  OHY: "The omicron-Hydrids are one of several fast showers named for stars along the winding body of Hydra, the water snake.",
  ACA: "Trace these streaks backward and they lead toward Sirius, the brightest star in the night sky.",
  DAD: "This December shower is named for Thuban, a star in Draco that once marked the north celestial pole.",
  DRV: "These meteors are among the fastest of the December showers. Their paths trace back toward Virgo.",
  DSA: "This slow December shower takes its name from Delta Arietis, a star in Aries, the ram.",
  DZT: "This shower is named for Zeta Tauri, the star at the tip of one of the bull’s horns in Taurus.",
  GCM: "These meteors take their name from Gamma Canis Majoris, a star in the constellation of the Great Dog.",
  JLL: "Despite their January name, the lambda-Leonids can appear as early as late November. Their namesake is a star in Leo.",
  MVE: previewCity ? "The mu-Velids appear to stream from Vela, the sails." :
    "From Albuquerque, the mu-Velids appear to stream from low in the south, toward Vela, the sails.",
  OLE: "The omicron-Leonids are a long-lasting stream named for a star in Leo. They overlap the Geminids in December.",
  ORN: "The northern chi-Orionids appear near Orion’s raised club. They move more slowly than the Geminids that share the December sky.",
  ORS: "This slower shower takes its name from the chi stars near Orion’s raised club. It has a northern counterpart.",
  PIH: "The pi-Hydrids are exceptionally fast. Their namesake star lies near the tail of Hydra, the water snake.",
  THA: "The November theta-Aurigids linger into December. They’re named for a star in Auriga, the charioteer.",
  THY: "The 33 in this shower’s name refers to a star in Hydra, the longest constellation in the sky.",
  TPY: "These fast meteors trace back toward Pyxis, a small southern constellation that represents a mariner’s compass.",
  M25Y1: "First identified in December 2025, this candidate shower appears to fan out from the far northern sky."
};
// Approximate activity windows, the same each year to within a day, and median geocentric speeds (km/s)
// from WMPL's gmn_shower_table_20230518.txt. First and last solar longitude
// samples converted to calendar dates. These are not peak predictions.
const STREAM_WINDOWS = {
  DOU: ["12-13","12-30",56], SCC: ["12-13","01-28",27], SSX: ["12-12","12-27",66],
  ALY: ["12-07","01-04",50], CMI: ["11-14","01-01",38], DKD: ["12-01","12-11",44],
  EVE: ["11-23","12-15",42], PTS: ["11-23","12-12",25], OER: ["10-16","12-12",28],
  PSU: ["11-29","12-11",61],
  AIC: ["08-10","09-12",38], AOA: ["08-06","08-31",37], AUD: ["08-03","09-07",21],
  EQA: ["08-01","08-17",20], ETR: ["08-07","08-12",65], FTC: ["08-08","08-25",52],
  KAP: ["07-12","08-23",66], NDA: ["07-31","09-16",38], PAU: ["07-26","08-14",44],
  SIA: ["07-23","08-22",30], CVD: ["01-19","01-31",48],
  JBC: ["12-28","01-25",63], LBO: ["01-05","01-27",48], NCC: ["12-22","01-30",28],
  OHY: ["01-15","02-11",59], ACA: ["11-14","12-13",45], DAD: ["11-12","12-19",41],
  DRV: ["11-18","12-28",68], DSA: ["12-10","01-15",20], DZT: ["12-09","12-16",25],
  GCM: ["11-24","01-17",43], JLL: ["11-29","12-31",39], MVE: ["12-09","12-27",56],
  OLE: ["11-24","02-04",41], ORN: ["11-24","01-05",27], ORS: ["11-07","12-26",27],
  PIH: ["10-17","02-13",70], THA: ["11-07","12-15",33], THY: ["12-08","12-17",63],
  TPY: ["12-06","01-13",64]
};
// Activity dates for showers without a window above, which recur every year to within a day.
// IMO 2027 Meteor Shower Calendar, Table 5 (p. 25): https://www.imo.net/files/meteor-shower/cal2027.pdf
const IMO_WINDOWS = {
  QUA: ["12-28","01-12"], GUM: ["01-10","01-22"], LYR: ["04-14","04-30"], ETA: ["04-19","05-28"],
  ELY: ["05-05","05-14"], JPE: ["07-01","07-20"], GDR: ["07-25","07-31"], CAP: ["07-03","08-15"],
  KCG: ["08-03","08-28"], AUR: ["08-28","09-05"], SPE: ["09-05","09-21"], SLY: ["09-10","10-08"],
  OCT: ["10-05","10-06"], DRA: ["10-06","10-10"], EGE: ["10-14","10-27"], ORI: ["10-02","11-07"],
  LMI: ["10-19","10-27"], STA: ["09-20","11-20"], NTA: ["10-20","12-10"], LEO: ["11-06","11-30"],
  AMO: ["11-15","11-25"], NOO: ["11-14","12-06"], AND: ["11-12","12-10"], URS: ["12-17","12-26"]
};
const monthDay = (md) => { const [m, d] = md.split("-").map(Number);
  return `${new Date(Date.UTC(2000, m - 1, d)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short" })} ${d}`; };
// Match the index by stream code so alternate catalog spellings agree.
const peakNames = {
  QUA: "Quadrantids", LYR: "Lyrids", ETA: "Eta Aquariids", SDA: "Southern Delta Aquariids",
  PER: "Perseids", DRA: "Draconids", ORI: "Orionids", LEO: "Leonids", GEM: "Geminids", URS: "Ursids"
};
const peakEvening = code => Object.keys(NIGHT_PEAKS).find(key => NIGHT_PEAKS[key] === peakNames[code]);
function headerShowers() {
  // Limit only the header. Keep every visible meteor and its shower in the inspector.
  const minimum = Math.max(5, Math.ceil(meteors.length / 50)); // at least 2%
  return Object.keys(showerCounts).filter(code => code && showerCounts[code] >= minimum).map(code => ({
    code, name: showerPlural(code), count: showerCounts[code],
    peak: peakEvening(code) === NIGHT.date
  })).sort((a, b) => b.peak - a.peak || b.count - a.count || a.name.localeCompare(b.name)).slice(0, 4);
}

let showerCounts = {}, nightShowers = [];
function showerTag(s) {
  const b = document.createElement("button");
  b.type = "button"; b.className = s.peak ? "tag peak" : "tag"; b.dataset.shower = s.code;
  b.textContent = s.peak ? `✦ ${s.name} at peak` : `${s.name} active`;
  b.setAttribute("aria-expanded", "false"); b.setAttribute("aria-controls", "shower-info");
  b.onclick = () => {
    const opening = b.getAttribute("aria-expanded") !== "true";
    showShower(opening ? b : null);
    if (opening) window.replayMetric?.("shower_opened", {shower: s.code, source: b.closest("#shower-more") ? "other_tag" : "main_tag"});
  };
  return b;
}
function showTitleCard() {
  const from = START + DUSK * 1000, to = START + DAWN * 1000;
  fitNight($("night-label"), $("night"), 30, from, to, HERE.timeZone);  // 30 px for the calendar icon
  $("place").textContent = HERE.name;
  // iOS Home Screen bookmarks fall back to the title, so keep it short there. The plain home address
  // keeps the title from index.html, because Google reads the title after the scripts have run.
  const asked = new URLSearchParams(location.search);
  if (appleMobile) document.title = "Meteor Replay";
  else if (asked.has("night") || asked.has("replay") || asked.has("city") || previewCity) {
    document.title = `Meteor Replay · ${nightText(from, to, HERE.timeZone)} · ${HERE.name}`;
  }
  showerCounts = Object.create(null);
  for (const m of meteors) showerCounts[m.shower] = (showerCounts[m.shower] || 0) + 1;
  nightShowers = headerShowers();
  showShower(null);
  const row = $("shower-row"), more = $("shower-more");
  more.hidden = true; more.replaceChildren(); row.replaceChildren();
  if (!nightShowers.length) {
    if (!meteors.length) $("count-total").textContent = " recorded";
    if (previewCity && !meteors.length) {
      $("showers").hidden = false;
      row.textContent = "No meteors recorded here that night. Choose another date or location.";
      return;
    }
    const mostlySporadic = showerCounts[""] > meteors.length / 2;
    $("showers").hidden = !mostlySporadic;
    if (mostlySporadic) {
      const quiet = document.createElement("strong");
      quiet.className = "quiet";
      quiet.textContent = "Mostly sporadic";
      row.append(quiet);
    }
    return;
  }
  const [lead, ...rest] = nightShowers;
  row.append(showerTag(lead));
  if (rest.length) {
    more.append(...rest.map((s) => showerTag(s)));
    const t = document.createElement("button");
    t.type = "button"; t.className = "tag more"; t.setAttribute("aria-controls", "shower-more"); t.setAttribute("aria-expanded", "false");
    const label = () => t.textContent = more.hidden ? `+ ${rest.length} other shower${rest.length > 1 ? "s" : ""} ⌄` : "Show fewer ⌃";
    t.onclick = () => {
      if (more.hidden) window.replayMetric?.("other_showers_expanded", {showers: rest.map(s => s.code)});
      toggleOtherShowers();
    };
    function toggleOtherShowers() {
      const closing = !more.hidden, hadFocus = more.contains(document.activeElement);
      if (closing && document.querySelector('#shower-more .tag[aria-expanded="true"]')) showShower(null);
      more.hidden = closing; t.setAttribute("aria-expanded", String(!closing)); label();
      if (hadFocus) t.focus();
    }
    t.expandForRestore = toggleOtherShowers;
    label(); row.append(t, more);
  }
  $("showers").hidden = false;
}

// Curated for apparent brightness, time in view and angular distance from Albuquerque.
// These are observing nights (evening dates), not the UTC dates embedded in GMN IDs.
const SHOWER_EXAMPLES = {
  CAP: { date: "2024-07-30", id: "20240731065157_Xk0f4", seconds: 1.81 },
  DRA: { date: "2024-10-07", id: "20241008061446_EWbJO", seconds: 1.38 },
  ETA: { date: "2022-05-03", id: "20220504095432_3Kk56", seconds: 1.52 },
  GEM: { date: "2026-12-13", id: "20261214121928_7LBe7", seconds: 1.58 },
  LEO: { date: "2026-11-16", id: "20261117063128_8lE3J", seconds: 3.97 },
  LYR: { date: "2025-04-22", id: "20250423112122_W8qK3", seconds: 1.01 },
  NOO: { date: "2024-11-28", id: "20241129041940_mZZhy", seconds: 1.36 },
  NTA: { date: "2025-11-16", id: "20251117024115_nWdK9", seconds: 2.52 },
  NUE: { date: "2020-09-17", id: "20200918084927_SnXX4", seconds: 0.96 },
  ORI: { date: "2021-10-21", id: "20211022051644_FbNhN", seconds: 2.02 },
  PER: { date: "2021-08-06", id: "20210807065609_Zt1DU", seconds: 1.62 },
  QUA: { date: "2025-01-02", id: "20250103014338_oUOLh", seconds: 6.69 },
  SDA: { date: "2026-07-30", id: "20260731090601_2GHH2", seconds: 1.14 },
  STA: { date: "2025-10-23", id: "20251024122431_aA2cy", seconds: 2.93 },
  TAH: { date: "2022-05-29", id: "20220530103120_IN9Ju", seconds: 2.35 },
  URS: { date: "2020-12-21", id: "20201222064328_NRhY0", seconds: 2.64 },
};
function exampleButton(code, pick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "shower-example";
  const day = document.createElement("small");
  const date = new Date(pick.date + "T12:00:00Z").toLocaleDateString("en-US",
    { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  day.textContent = "Night of " + date + " · " + pick.seconds.toFixed(2) + " s";
  const name = SHOWERS[code] || "meteor";
  const article = /^[aeiou]/i.test(name) ? "an" : "a";
  button.append("Watch " + article + " " + name, day);
  button.onclick = () => {
    window.replayMetric?.("shower_example_requested", {shower: code, destination: pick.date});
    watchExample(pick);
  };
  return button;
}

// The details for one shower, shown under the tags.
function showShower(tag) {
  const box = $("shower-info");
  for (const b of document.querySelectorAll(".tag[data-shower]")) b.setAttribute("aria-expanded", String(b === tag));
  if (!tag) { box.hidden = true; return; }
  box.replaceChildren(...showerInfoNodes(tag.dataset.shower));
  box.hidden = false;
}
// Name, status, dates, speed, tonight's count and a note, for a shower code.
function showerInfoNodes(code) {
  // A late December Quadrantid belongs to January's peak, not the one 12 months earlier.
  const yearPeak = peakEvening(code);
  const peak = yearPeak && Math.abs(Date.parse(yearPeak) - Date.parse(NIGHT.date)) < 183 * 86400000 ? yearPeak : null;
  // Activity windows recur each year. The minor showers' peak dates were published for 2026 only.
  const recent = NIGHT.date >= "2026";
  const info = recent && (SHOWER_INFO[code] ?? (IMO_WINDOWS[code] && { from: IMO_WINDOWS[code][0], to: IMO_WINDOWS[code][1] }));
  const [from, to] = (recent && STREAM_WINDOWS[code]) || [];
  const h = document.createElement("h3");
  h.textContent = showerPlural(code);
  const status = document.createElement("p");
  status.className = "status";
  status.textContent = peak === NIGHT.date ? "At peak tonight" : "Active tonight";
  const range = (a, b) => `${monthDay(a)} – ${monthDay(b)}`;
  const rows = [];
  if (info) rows.push(["Active", range(info.from, info.to)]);
  else if (from) rows.push(["Active", "≈ " + range(from, to)]);
  if (peak) rows.push(["Peak night", monthDay(peak.slice(5))]);
  else if (info?.peak && NIGHT.date.startsWith("2026-")) rows.push(["Peak", monthDay(info.peak)]);
  const typicalSpeed = SHOWER_INFO[code]?.speed ?? STREAM_WINDOWS[code]?.[2];
  if (typicalSpeed) rows.push(["Typical speed", "≈ " + typicalSpeed + " km/s"]);
  rows.push(["Tonight", showerCounts[code].toLocaleString() + " recorded"]);
  const dl = document.createElement("dl");
  for (const [k, v] of rows) { const dt = document.createElement("dt"), dd = document.createElement("dd"); dt.textContent = k; dd.textContent = v; dl.append(dt, dd); }
  const note = showerStory(code);
  if (!note) return [h, status, dl];
  const p = document.createElement("p");
  p.textContent = note;
  const nodes = [h, status, p, dl];
  if (!previewCity && Object.hasOwn(SHOWER_EXAMPLES, code)) nodes.push(exampleButton(code, SHOWER_EXAMPLES[code]));
  return nodes;
}
addEventListener("keydown", (e) => {
  if ($("install-guide").open || $("archive").open || $("measurement").open || $("sharing").open || $("hall").open || e.key !== "Escape" || $("shower-info").hidden) return;
  const open = document.querySelector('.tag[data-shower][aria-expanded="true"]');
  showShower(null); if (open) open.focus(); e.stopImmediatePropagation();
}, true);

// ---------- 7. Clock and controls ----------
let now = Math.max(DUSK, Math.min(DAWN, 10 * HOUR)); // 10 PM, in seconds after noon, or sunset if later
let speed = 60, playing = !matchMedia("(prefers-reduced-motion: reduce)").matches;
let next = 0;                                        // index of the next meteor to light up
let latest = null;
let live = [];                                       // meteors crossing right now

const firstAfter = (t) => { const i = meteors.findIndex((m) => m.t > t); return i < 0 ? meteors.length : i; };

function jump(t) {
  if (skip) setSpeed(speed);
  redraw = true;
  now = t; next = firstAfter(t); latest = meteors[next - 1] || null; live = [];
  showText();
  showRecent(true);
}

const SHOWERS = Object.fromEntries(Object.entries(NIGHT.showers).map(([code, name]) =>
  [code, name.replace(/s$/, "")]));
SHOWERS[""] = "Not part of a known shower";
const COMPASS_SHORT = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
const clockOptions = { timeZone: HERE.timeZone, hour: "numeric", minute: "2-digit" };
const minuteFormat = new Intl.DateTimeFormat("en-US", clockOptions);
const secondFormat = new Intl.DateTimeFormat("en-US", { ...clockOptions, second: "2-digit" });
// A clock change never changes elapsed seconds. Name the zone on nights
// when two different instants can otherwise appear to be the same time.
const changesZone = zoneAbbr(START + DUSK * 1000) !== zoneAbbr(START + DAWN * 1000);
const zoneSuffix = t => changesZone ? " " + zoneAbbr(START + t * 1000) : "";
const timeText = t => minuteFormat.format(START + t * 1000);
const clockText = t => secondFormat.format(START + t * 1000).replace(/\s+/g, " ");
const eventTime = t => clockText(t) + zoneSuffix(t);
$("recent").classList.toggle("zone-times", changesZone);
$("fs-clock").classList.toggle("zone-times", changesZone);
const clockDigits = document.createTextNode(""), meridiem = document.createElement("small");
$("clock").replaceChildren(clockDigits, meridiem);
$("count-total").textContent = ` / ${meteors.length.toLocaleString()}`;
let priorBin = -1;
function setText(el, value) {
  if (el.textContent !== value) el.textContent = value;
}

const skipMeteor = $("skip-meteor");
// Skip changes only the clock. Keep the chosen rate separate from the
// temporary 1× interval so rapid taps, pause and resume preserve it.
let skip = null;
function nextSkipIndex() {
  return skip ? Math.max(next, skip.index + 1) : next;
}
skipMeteor.onclick = () => {
  const index = nextSkipIndex(), target = meteors[index];
  if (!target) return;
  window.replayMetric?.("meteor_skipped_to");
  const start = Math.max(now, target.t - 0.5);
  if (start > now) jump(start);
  skip = { index, until: Math.min(DAWN, target.t + Math.max(2, target.duration)) };
  showSpeed(1);
  setPlaying(true);
  showText();
};
function showText() {
  skipMeteor.disabled = nextSkipIndex() >= meteors.length;
  const clock = clockText(now);
  const [hms, ampm] = clock.split(" ");
  const displayTime = clock + zoneSuffix(now);
  if ($("clock").dataset.t !== displayTime) {
    $("fs-clock").textContent = displayTime;
    $("clock").dataset.t = displayTime;
    clockDigits.data = hms + " ";
    setText(meridiem, ampm || "");
  }
  setText($("tz"), zoneAbbr(START + now * 1000));
  setText($("count-now"), next.toLocaleString());
  const track = $("track");
  track.setAttribute("aria-valuenow", Math.round(now));
  track.setAttribute("aria-valuetext", displayTime);
  $("playhead").style.left = `${100 * (now - DUSK) / (DAWN - DUSK)}%`;
  track.style.setProperty("--progress", $("playhead").style.left);
  const done = Math.ceil((now - DUSK) / 600);
  if (done !== priorBin) {
    [...$("bars").children].forEach((b, i) => b.classList.toggle("past", i < done));
    priorBin = done;
  }
  showRecent();
}

// Rank once, by local peak magnitude. Never reorder the chronological data.
const desktopPlayer = matchMedia("(min-width: 961px) and (min-height: 501px) and (pointer: fine)");
const desktopRows = 9;
const highlights = meteors.filter(m => Number.isFinite(m.best.mag))
  .sort((a,b) => a.best.mag - b.best.mag || a.t - b.t).slice(0, desktopRows);
const longest = meteors.filter(m => Number.isFinite(m.duration) && m.duration > 0)
  .sort((a,b) => b.duration - a.duration || a.t - b.t).slice(0, desktopRows);
const rankings = {
  bright: highlights,
  long: longest,
  arc: meteors.filter(m => Number.isFinite(m.arc)).sort((a,b) => b.arc - a.arc || a.t - b.t).slice(0, desktopRows)
};
let feedMode = "recent", renderedFeed = null;
let scrolling = false, scrollTimer, rowTouch;
// A scroll, including its momentum, holds only the list. The sky and clock keep running.
function holdRows() {
  scrolling = true;
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => { scrolling = false; showRecent(); }, 160);
}
window.addEventListener("scroll", holdRows, { passive: true });
$("panel").addEventListener("scroll", holdRows, { passive: true });
const feedNotes = {
  recent: $("rank-note").textContent,
  bright: "Brightest by apparent magnitude across the whole night",
  long: "Longest by recorded duration across the whole night",
  arc: "Farthest across the sky by angular distance"
};
function showFeed(mode, restoring = false) {
  if (!restoring && mode !== feedMode) window.replayMetric?.("table_changed", {mode});
  feedMode = mode;
  for (const id of Object.keys(feedNotes))
    $(id + "-mode").setAttribute("aria-pressed", id === mode);
  $("latest").setAttribute("aria-label", mode === "arc" ? "Meteors traveling farthest across the sky" : $(mode + "-mode").textContent + " meteors");
  $("rank-note").textContent = feedNotes[mode];
  foldFeed(false);
}
function foldFeed(folded) {
  $("latest").hidden = folded;
  if (!folded) showRecent(true);
  $("fold").setAttribute("aria-expanded", !folded);
  $("fold").setAttribute("aria-label", (folded ? "Expand" : "Collapse") + " meteor list");
}
$("recent-mode").onclick = () => showFeed("recent");
$("bright-mode").onclick = () => showFeed("bright");
$("arc-mode").onclick = () => showFeed("arc");
$("long-mode").onclick = () => showFeed("long");
$("fold").onclick = () => foldFeed(!$("latest").hidden);
// Reuse physical rows. Never detach the element under a finger or keyboard focus.
const emptyRow = document.createElement("li");
emptyRow.textContent = "None yet tonight.";
$("recent").append(emptyRow);
const feedRows = Array.from({ length: desktopRows }, () => {
  const li = document.createElement("li"), b = document.createElement("button");
  b.type = "button";
  const cells = Array.from({ length: 6 }, () => {
    const cell = document.createElement("span");
    b.append(cell);
    return cell;
  });
  li.append(b);
  $("recent").append(li);
  let event, lastMode;
  b.onpointerdown = e => {
    if (e.pointerType !== "touch") return select(event);
    rowTouch = { id: e.pointerId, x: e.clientX, y: e.clientY, meteor: event };
  };
  b.onpointerup = b.onpointercancel = e => {
    if (rowTouch?.id !== e.pointerId) return;
    const start = rowTouch;
    rowTouch = null;
    if (e.type === "pointerup" && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 10) select(start.meteor);
    showRecent();
  };
  b.onclick = e => {
    if (e.detail !== 0) return;
    select(event);
    $($("run").disabled ? "close" : "run").focus({ preventScroll: true });
  };
  // Match the displayed meteor even while scrolling holds the list in place.
  function syncSelection() {
    if (event && event === selected) b.setAttribute("aria-current", "true");
    else b.removeAttribute("aria-current");
  }
  function render(m) {
    li.hidden = !m;
    if (event === m && lastMode === feedMode) return;
    lastMode = feedMode;
    event = m;
    syncSelection();
    if (!m) return;
    const mag = Number.isFinite(m.best.mag) ? signed(m.best.mag) + " mag" : "—";
    const metric = feedMode === "arc" ? arcLabel(m.arc) : feedMode === "long" ? m.duration.toFixed(2) + " s" : mag;
    const time = eventTime(m.t);
    const values = [time, m.shower === "" ? "Sporadic" : showerName(m),
      `${Math.round(m.best.altitude)}° ${COMPASS_SHORT[Math.round((m.best.azimuth * 180 / Math.PI + 360) / 45) % 8]}`,
      m.vInit > 0 ? `${Math.round(m.vInit)} km/s` : "—", metric, "›"];
    values.forEach((value, i) => setText(cells[i], value));
    b.setAttribute("aria-label", values.slice(0,-1).join(" ") + ". " + whereInSky(m) + ". Explore");
  }
  return { render, syncSelection };
});
function showRecent(force = false) {
  if ($("latest").hidden || rowTouch || (scrolling && !force)) return;
  const ranked = rankings[feedMode];
  const key = ranked ? feedMode : next;
  if (renderedFeed === key) return;
  renderedFeed = key;
  emptyRow.hidden = ranked ? ranked.length > 0 : next > 0;
  if (!emptyRow.hidden) emptyRow.textContent = !meteors.length ? "No recorded meteors met the visibility criteria" : ranked ? "No measurements available." : "None yet tonight.";
  const limit = desktopPlayer.matches ? desktopRows : 5;
  feedRows.forEach((row, i) => row.render(i >= limit ? null : ranked ? ranked[i] : meteors[next - 1 - i]));
}
const showerName = (m) => Object.hasOwn(SHOWERS, m.shower) ? SHOWERS[m.shower] : m.shower + " shower";
const showerPlural = code => Object.hasOwn(NIGHT.showers, code) ? NIGHT.showers[code] : `${code} shower`;
const whereInSky = ({ best }) =>
  `${Math.round(best.altitude)}° up in the ${COMPASS[Math.round((best.azimuth * 180 / Math.PI + 360) / 45) % 8]}`;

let last = performance.now(), textAt = 0;
// Keep the frame clock current, but skip the thousands of draw calls on a static sky.
let redraw = true;
$("menu").addEventListener("change", () => { redraw = true; });
function frame(ms) {
  requestAnimationFrame(frame);                      // first, so a drawing problem can't stop the sky
  const dt = Math.min(0.1, (ms - last) / 1000);      // real seconds since the last frame
  last = ms;
  // Freeze elapsed replay time without changing the user’s play/pause choice.
  if (["archive", "install-guide", "about", "measurement", "sharing", "skyspot", "hall", "site-menu"].some(id => document.getElementById(id)?.open)) {
    if (redraw && skyVisible) { if (player) paintPlayer(); else drawSky(); redraw = false; }
    return;
  }
  if (player) {
    if (player.running) advancePlayer(dt);
    else if (redraw) paintPlayer();
    redraw = false;
    return;
  }
  if (!playing && !redraw) return;
  redraw = false;
  if (playing) {
    const rate = skip ? 1 : speed;
    now += dt * rate;
    for (const x of live) x.age += dt;                 // ...each streak runs in real time
    while (next < meteors.length && meteors[next].t <= now) {
      const m = meteors[next++];
      latest = m;
      // Only the fraction of this frame since ignition, in real seconds.
      live.push({ m, age: Math.min(dt, (now - m.t) / rate) });
    }
    if (gone.length && gone[0].until <= ms) gone = gone.filter(g => g.until > ms);
    for (const x of live) if (x.age >= x.m.out) gone.push({ m: x.m, until: performance.now() + GRACE_MS });
    live = live.filter((x) => x.age < x.m.out);
    if (skip && now >= skip.until) setSpeed(speed);
    if (now >= DAWN) { now = DAWN; setPlaying(false); }
    if (playing && ms - textAt > 120) { showText(); textAt = ms; }
  }
  if (skyVisible) drawSky();
}

function drawSky() {
  drawDome();
  skyFlash();
  const sidereal = siderealTime(START + now * 1000);  // where the turning sky is at the clock time
  if ($("constellations").checked) drawConstellations(sidereal);
  if ($("stars").checked) drawStars(sidereal);
  if ($("moon").checked) drawMoon(sidereal);
  placeRadiants(sidereal);
  if ($("trains").checked) drawTrains();
  if ($("trails").checked) {
    // A meteor still crossing only leaves trail up to where its head has reached.
    const ageOf = new Map(live.map((x) => [x.m, x.age]));
    for (let i = next - 1; i >= 0 && meteors[i].t > now - 1800; i--) {
      drawTrail(meteors[i], ageOf.get(meteors[i]) ?? Infinity);
    }
  }
  for (const x of live) drawStreak(x.m, x.age);
  if (selected && player?.elapsed === 0) drawSelected(selected);
}

function setSpeed(value) {
  skip = null;
  speed = value;
  showSpeed(value);
}
function showSpeed(value) {
  $("fs-rate").value = String(value);
  for (const b of document.querySelectorAll(".speeds button")) b.setAttribute("aria-pressed", b.dataset.speed === String(value));
}
function setPlaying(on) {
  if (on && now >= DAWN) jump(DUSK);
  if (!on) { showText(); showRecent(true); }
  playing = on;
  $("play").classList.toggle("running", on);
  $("fs-play").classList.toggle("running", on);
  $("play").textContent = $("fs-play").textContent = on ? "Pause" : "Play";
}

// Timeline: count meteors in 10-minute bins
const bins = new Array(Math.ceil((DAWN - DUSK) / 600)).fill(0);
for (const m of meteors) bins[Math.min(bins.length - 1, Math.floor((m.t - DUSK) / 600))]++;
const tallest = Math.max(1, ...bins);
for (const [i, n] of bins.entries()) {
  const bar = document.createElement("i");
  bar.style.flexGrow = Math.min(600, DAWN - DUSK - i * 600);
  bar.style.height = `${100 * n / tallest}%`;
  $("bars").append(bar);
}

// The timeline is one wide target: hover to see the time under the pointer, press or drag to
// go there. Arrow keys step a minute (Shift: 10 minutes), Page Up/Down an hour.
const track = $("track");
Object.entries({ "aria-valuemin": DUSK, "aria-valuemax": DAWN }).forEach(([k, v]) => track.setAttribute(k, v));
const timeAtX = (x) => {
  const box = track.getBoundingClientRect();
  const f = Math.max(0, Math.min(1, (x - box.left) / box.width));
  return DUSK + Math.round(f * (DAWN - DUSK) / 60) * 60;  // to the minute: finer than a pixel
};
function showTip(x) {
  const t = timeAtX(x), box = track.getBoundingClientRect();
  $("tip").textContent = timeText(t) + zoneSuffix(t);
  $("tip").style.left = `${100 * (t - DUSK) / (DAWN - DUSK)}%`;
  $("tip").hidden = false;
  $("hoverline").style.left = $("tip").style.left;
  const half = $("tip").offsetWidth / 2;
  $("tip").style.left = Math.min(box.width - half, Math.max(half, x - box.left)) + "px";
  $("hoverline").hidden = false;
}
function hideTip() { $("tip").hidden = $("hoverline").hidden = true; }
let scrub = null;
function scrubTo(e) {
  const t = timeAtX(e.clientX);
  if (t !== now) jump(t);
  showTip(e.clientX);
  const hour = Math.floor(t / HOUR);
  if (scrub.hour !== hour && e.pointerType === "touch" && !reduceMotion.matches) navigator.vibrate?.(8);
  scrub.hour = hour;
}
track.onpointerdown = e => {
  if (scrub || e.button !== 0) return;
  scrub = { id: e.pointerId, resume: playing, hour: Math.floor(now / HOUR) };
  setPlaying(false);
  track.setPointerCapture(e.pointerId);
  scrubTo(e);
};
track.onpointermove = e => {
  if (scrub?.id === e.pointerId) scrubTo(e);
  else if (!scrub && e.pointerType === "mouse") showTip(e.clientX);
};
track.onpointerleave = () => { if (!scrub) hideTip(); };
track.onpointerup = track.onpointercancel = track.onlostpointercapture = e => {
  if (scrub?.id !== e.pointerId) return;
  if (e.type === "pointerup") window.replayMetric?.("timeline_scrubbed");
  const resume = scrub.resume;
  scrub = null;
  hideTip();
  if (resume && now < DAWN) setPlaying(true);
};
track.onkeydown = (e) => {
  const step = { ArrowLeft: -60, ArrowDown: -60, ArrowRight: 60, ArrowUp: 60, PageDown: -HOUR, PageUp: HOUR }[e.key];
  let t = step != null ? now + step * (e.shiftKey && Math.abs(step) === 60 ? 10 : 1)
    : e.key === "Home" ? DUSK : e.key === "End" ? DAWN : null;
  if (t == null) return;
  window.replayMetric?.("timeline_scrubbed");
  e.preventDefault();
  jump(Math.max(DUSK, Math.min(DAWN, Math.round(t / 60) * 60)));
};
// Use the same elapsed-time scale for ticks, scrubbing and the playhead.
for (let i = 0; i <= 4; i++) {
  const tick = document.createElement("span");
  const t = Math.round((DUSK + (DAWN - DUSK) * i / 4) / 60) * 60;
  tick.textContent = timeText(t).replace(/\s+/g, " ");
  if (i > 0 && i < 4) tick.textContent = tick.textContent.replace(/ [AP]M$/, "");
  tick.style.left = (100 * (t - DUSK) / (DAWN - DUSK)) + "%";
  $("hours").append(tick);
}
$("play").onclick = $("fs-play").onclick = () => { setPlaying(!playing); window.replayMetric?.("playback_changed", {playing}); };

// Pointer release already handles these surfaces. Suppress the extra click
// that can otherwise land on a newly opened sheet directly under the finger.
for (const surface of [canvas, $("recent")]) {
  surface.addEventListener("touchend", e => {
    if (e.cancelable) e.preventDefault();
  }, { passive: false });
}

// A button can light up on touchstart without the browser sending a click.
// Handle a completed one-finger tap at release, while user activation is still
// available for fullscreen. Cancel the compatibility click, not scrolling.
// Recent rows handle their own touch release and keep the pressed meteor stable.
let buttonTap = null;
document.addEventListener("touchstart", (e) => {
  buttonTap = null;
  const button = e.target.closest("button");
  if (!button || button.disabled || button.closest("#recent") || e.touches.length !== 1) return;
  const { identifier, clientX, clientY } = e.touches[0];
  buttonTap = { button, identifier, clientX, clientY };
}, { passive: true });
function stillTapping(touch) {
  return buttonTap && touch && touch.identifier === buttonTap.identifier &&
    Math.hypot(touch.clientX - buttonTap.clientX, touch.clientY - buttonTap.clientY) <= 16;
}
document.addEventListener("touchmove", (e) => {
  if (!stillTapping(e.touches[0])) buttonTap = null;
}, { passive: true });
for (const type of ["touchcancel", "contextmenu", "pointercancel"]) {
  document.addEventListener(type, () => { buttonTap = null; }, { passive: true });
}
document.addEventListener("touchend", (e) => {
  const touch = e.changedTouches[0];
  const button = stillTapping(touch) && buttonTap.button;
  buttonTap = null;
  if (!button || button.disabled || e.touches.length || !e.cancelable || e.defaultPrevented) return;
  const hit = document.elementFromPoint(touch.clientX, touch.clientY);
  if (!button.contains(hit)) return;
  e.preventDefault();
  button.click();
}, { passive: false });

// The Display menu: opens under its button, closes on a click elsewhere or Esc.
function openMenu(open) {
  $("menu").hidden = !open;
  if (open) $("menu").scrollTop = 0;
  $("menu-button").setAttribute("aria-expanded", open);
  revealControls();
}
$("menu-button").onclick = () => openMenu($("menu").hidden);
addEventListener("pointerdown", (e) => { if (!$("menu").hidden && !$("menu").contains(e.target) && !$("menu-button").contains(e.target)) openMenu(false); });
addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("menu").hidden) { openMenu(false); $("menu-button").focus(); e.stopImmediatePropagation(); } });

// Full screen: the sky fills the window, with play and the clock in a corner, and the browser
// goes full screen too where it allows (iPhones don't, so there it just fills the window).
// Esc or the button leaves it.
const dome = $("dome"), page = document.documentElement;
const fullscreenOn = () => dome.classList.contains("full");
const browserFull = () => document.fullscreenElement || document.webkitFullscreenElement;
// Keep Exit above the phone inspector. Move existing controls so state and
// keyboard navigation stay in sync as the device rotates or exits full screen.
const smallScreen = matchMedia("(max-width: 960px), (pointer: coarse)");
const shortScreen = matchMedia("(min-width: 561px) and (max-height: 500px), (min-width: 561px) and (max-width: 820px) and (orientation: landscape)");
const deck = document.createElement("div");
deck.id = "deck";
function syncPlayerLayout() {
  const desktop = desktopPlayer.matches;
  if (desktop === deck.isConnected) return;
  hideTip();
  document.body.classList.toggle("unified", desktop);
  if (desktop) {
    $("feed").before($("so-far"));
    deck.append($("timeline"), $("controls"));
    dome.append($("now"), deck);
  } else {
    $("now").append($("so-far"));
    $("feed").before($("now"), $("timeline"), $("controls"));
    deck.remove();
  }
  // Resizing in full screen can move controls out of the inert side panel.
  for (const id of ["now", "so-far", "timeline", "controls"])
    $(id).inert = fullscreenOn() && $(id).parentElement === $("panel");
  renderedFeed = null;
  showRecent(true);
}
// The bottom rail has its own timer. Moving across the sky should only
// wake the upper tools, without restarting the rail's entry countdown.
let deckTimer, nearDeck = false;
function showDeck() {
  clearTimeout(deckTimer);
  dome.classList.remove("deck-hidden");
}
function hideDeckAfter(delay) {
  clearTimeout(deckTimer);
  deckTimer = setTimeout(() => {
    if (nearDeck || scrub || (keyboardActivity && deck.contains(document.activeElement))) return;
    dome.classList.add("deck-hidden");
  }, delay);
}
function followDeckPointer(event) {
  if (!fullscreenOn() || !deck.isConnected) return;
  // A captured scrub ends on the rail even when the pointer is over the sky.
  const released = event.type === "pointerup" || event.type === "pointercancel";
  const near = event.clientY >= innerHeight - 90 || (!released && (deck.contains(event.target) || !!scrub));
  if (near === nearDeck) return;
  nearDeck = near;
  if (near) showDeck();
  else hideDeckAfter(2200);
}
for (const type of ["pointermove", "pointerdown", "pointerup", "pointercancel"])
  document.addEventListener(type, followDeckPointer, { passive: true });
document.documentElement.addEventListener("pointerleave", () => {
  if (!nearDeck) return;
  nearDeck = false;
  hideDeckAfter(2200);
});
deck.addEventListener("focusin", () => { if (fullscreenOn() && keyboardActivity) showDeck(); });
deck.addEventListener("focusout", () => {
  if (fullscreenOn() && !nearDeck) hideDeckAfter(2200);
});
function syncToolbar() {
  syncPlayerLayout();
  nearDeck = false;
  showDeck();
  if (fullscreenOn() && deck.isConnected) hideDeckAfter(4000);
  const compact = fullscreenOn() && smallScreen.matches;
  const portrait = phone.matches && !fullscreenOn();
  dome.classList.toggle("compact-bar", compact);
  if (compact) {
    $("tools").prepend($("fs-bar"));
    $("menu").prepend($("zoom"));
  } else {
    dome.append($("fs-bar"));
    if (portrait || shortScreen.matches) $("menu").prepend($("zoom"));
    else $("sky-controls").append($("zoom"));
  }
  $("fullscreen").title = fullscreenOn() ? "Exit full screen" : "Full screen";
  $("fullscreen").setAttribute("aria-label", $("fullscreen").title);
  revealControls();
}
let idleTimer, keyboardActivity = false;
function revealControls() {
  revealZoom();
  clearTimeout(idleTimer);
  dome.classList.remove("resting");
  if (!fullscreenOn() || !$("menu").hidden) return;
  idleTimer = setTimeout(() => {
    if (dome.classList.contains("compact-bar")) {
      if ($("tools").querySelector(":focus-visible")) return;
    } else if (keyboardActivity && dome.querySelector("#tools :focus, #fs-bar :focus, #zoom :focus, #deck :focus")) return;
    if (dome.querySelector("#tools :active, #fs-bar :active, #zoom :active, #deck :active, #deck:hover")) return;
    if (fullscreenOn() && $("menu").hidden) {
      if (!dome.classList.contains("compact-bar")) {
        const clock = $("fs-clock");
        clock.style.setProperty("--idle-x", `-${clock.offsetLeft}px`);
      }
      dome.classList.add("resting");
    }
  }, 3000);
}
$("tools").addEventListener("pointerdown", revealControls);
$("tools").addEventListener("change", revealControls);
$("tools").addEventListener("focusin", revealControls);
function desktopActivity(event) {
  if (event?.type.startsWith("pointer") || event?.type === "wheel") keyboardActivity = false;
  if (fullscreenOn() && !dome.classList.contains("compact-bar")) revealControls();
}
for (const type of ["pointermove", "pointerdown", "pointerup", "wheel", "focusin", "focusout"]) {
  document.addEventListener(type, desktopActivity, { passive: true });
}
document.addEventListener("keydown", e => {
  keyboardActivity = true;
  if (e.key === "Tab") revealControls();
  else desktopActivity();
});
smallScreen.addEventListener("change", () => { if (fullscreenOn()) syncToolbar(); });
desktopPlayer.addEventListener("change", syncToolbar);
$("fs-rate").onchange = (e) => { setSpeed(Number(e.target.value)); window.replayMetric?.("speed_chosen", {speed}); };
// iPadOS can present a desktop user agent. Installation still requires the Share menu.
const appleMobile = /iPhone|iPod|iPad/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const guide = $("install-guide"), install = $("ios-install");
install.hidden = !appleMobile || navigator.standalone || matchMedia("(display-mode: standalone)").matches;
install.onclick = () => {
  guide.showModal();
  guide.scrollTop = 0;
};
$("install-close").onclick = $("install-done").onclick = () => guide.close();
guide.onclick = e => {
  if (e.target !== guide) return;
  const r = guide.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) guide.close();
};
guide.onclose = () => install.focus({ preventScroll: true });
function setFull(on) {
  if (on !== fullscreenOn()) window.replayMetric?.("fullscreen_changed", {enabled: on});
  openMenu(false);
  hideTip();
  dome.classList.toggle("full", on);
  document.body.classList.toggle("full", on);
  // The inspector floats over the sky. Everything else in the panel is covered.
  for (const child of $("panel").children) {
    if (child !== $("details")) child.inert = on;
  }
  syncToolbar();
  resize();
  // Keep the interactive CSS view if the platform declines native fullscreen.
  if (on && !browserFull()) {
    const request = page.requestFullscreen || page.webkitRequestFullscreen;
    if (request) {
      try {
        const result = page.requestFullscreen ? page.requestFullscreen({ navigationUI: "hide" }) : request.call(page);
        result?.catch?.(() => {});
      } catch { /* Some older implementations reject fullscreen synchronously. */ }
    }
  }
  if (!on && browserFull()) (document.exitFullscreen || document.webkitExitFullscreen).call(document)?.catch?.(() => {});
}
$("fullscreen").onclick = () => setFull(!fullscreenOn());
for (const type of ["fullscreenchange", "webkitfullscreenchange"]) {
  document.addEventListener(type, () => { if (!browserFull() && fullscreenOn()) setFull(false); });
}
addEventListener("keydown", (e) => { if (e.key === "Escape" && fullscreenOn() && $("menu").hidden && !selected) setFull(false); });
// Speed buttons, in the panel and again in the full screen corner; both stay in step.
for (const group of [$("speeds"), $("fs-speeds")]) {
  for (const value of [1, 10, 60, 300]) {
    const b = document.createElement("button");
    b.textContent = value + "×";
    b.dataset.speed = value;
    b.setAttribute("aria-pressed", value === speed);
    b.onclick = () => { setSpeed(value); window.replayMetric?.("speed_chosen", {speed: value}); };
    group.append(b);
  }
}



// ---------- 8. Pick a meteor ----------
// Click near any streak on screen, or on the Latest meteor text, to see everything measured about it.
let selected = null;
const PICK_PX = 12;                                  // how close a click has to be to a trail, in pixels
const PICK_MOVING_PX = 20;                           // more room for a streak that is moving or just gone
const GRACE_MS = 1500;                               // a streak stays clickable this long after it fades
let gone = [];                                       // streaks that just faded: { m, until }

// Every streak on screen now, with its age (Infinity = drawn whole), as drawn in frame().
// Streaks that faded in the last moment count too, drawn whole: people click just after.
function onScreen() {
  const onNow = new Map(live.map((x) => [x.m, x.age]));
  gone = gone.filter((g) => g.until > performance.now());
  for (const g of gone) if (!onNow.has(g.m)) onNow.set(g.m, Infinity);
  if ($("trails").checked) {
    for (let i = next - 1; i >= 0 && meteors[i].t > now - 1800; i--) {
      if (!onNow.has(meteors[i])) onNow.set(meteors[i], Infinity);
    }
  }
  if (selected) onNow.set(selected, Infinity);
  return onNow;
}

function toSegment(px, py, ax, ay, bx, by) {        // distance from a point to a line segment
  const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
  const f = len2 ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2)) : 0;
  return Math.hypot(px - (ax + f * (bx - ax)), py - (ay + f * (by - ay)));
}

// Shortest distance from the click to the part of a streak that is drawn, in pixels.
function distanceTo(m, age, px, py) {
  const head = age / m.duration;
  let best = Infinity;
  for (let i = 1; i < m.path.length; i++) {
    const p = m.path[i - 1], q = m.path[i];
    if (p.s > head) break;
    const part = Math.min(1, (head - p.s) / (q.s - p.s));
    const ax = p.x * R, ay = p.y * R;
    const bx = (p.x + (q.x - p.x) * part) * R, by = (p.y + (q.y - p.y) * part) * R;
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
    const f = len2 ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2)) : 0;
    best = Math.min(best, Math.hypot(px - (ax + f * (bx - ax)), py - (ay + f * (by - ay))));
  }
  return best;
}

function streakAt(event) {
  const box = canvas.getBoundingClientRect();
  const px = event.clientX - box.left - sizeW / 2 - panX, py = event.clientY - box.top - sizeH / 2 - panY;
  const moving = new Set([...live.map((x) => x.m), ...gone.map((g) => g.m)]);
  let found = null, nearest = Infinity;
  for (const [m, age] of onScreen()) {
    const d = distanceTo(m, age, px, py);
    if (d < (moving.has(m) ? PICK_MOVING_PX : PICK_PX) && d < nearest) { nearest = d; found = m; }
  }
  if ($("trains").checked) {                         // a train picks the meteor that left it
    for (const m of trainsNow()) {
      const pts = trainPoints(m, now - m.t);
      for (let i = 1; i < pts.length; i++) {
        if (!pts[i - 1] || !pts[i]) continue;
        const d = toSegment(px, py, pts[i - 1][0] * R, pts[i - 1][1] * R, pts[i][0] * R, pts[i][1] * R);
        if (d < PICK_PX && d < nearest) { nearest = d; found = m; }
      }
    }
  }
  return found;
}

function drawSelected(m) {
  ctx.lineCap = "round";
  for (const [width, alpha] of [[9, 0.22], [2.5, 1]]) {   // a soft pink glow, then the line
    ctx.strokeStyle = `rgba(255,140,140,${alpha})`; ctx.lineWidth = width;
    ctx.beginPath();
    m.path.forEach((p, i) => (i ? ctx.lineTo(p.x * R, p.y * R) : ctx.moveTo(p.x * R, p.y * R)));
    ctx.stroke();
  }
  const end = m.path.at(-1);                         // a dot where it burned out
  ctx.fillStyle = "#ff8c8c"; ctx.beginPath(); ctx.arc(end.x * R, end.y * R, 4, 0, 7); ctx.fill();
  ctx.lineCap = "butt";
}

const phone = matchMedia("(max-width: 820px) and (orientation: portrait), (max-width: 560px)");
function select(m, source = feedMode) {
  if (m === selected) return;
  if (m) window.replayMetric?.("meteor_selected", {source, meteor: m.id});
  redraw = true;
  if (!m) {
    closePlayer();
    // Recover keyboard focus before clearing aria-current.
    if (page.dataset.input === "keyboard") {
      const row = document.querySelector('#recent button[aria-current="true"]');
      (row && !$("latest").hidden ? row : document.querySelector('#feed [aria-pressed="true"]')).focus({ preventScroll: true });
    }
  }
  if (measurement.open) measurement.close();
  selected = m;
  feedRows.forEach(row => row.syncSelection());
  $("details").hidden = !m;
  if (!m) return;
  openMenu(false);
  if (fullscreenOn()) setFull(false);
  openPlayer(m);
  showDetails(m);
}

// Pointer on the sky. Mouse presses pick immediately at 1×. Wait for touch release to distinguish scrolling.
// Zoomed: a press and release picks, a drag looks around instead. Two fingers pinch to zoom.
const pointers = new Map();
let dragged = false, pickOnRelease = false, pinchGap = 0;
const fromCenter = (e) => { const box = canvas.getBoundingClientRect(); return [e.clientX - box.left - sizeW / 2, e.clientY - box.top - sizeH / 2]; };
canvas.onpointerdown = (e) => {
  revealZoom();
  try { canvas.setPointerCapture(e.pointerId); } catch {}  // keeps a drag going if it leaves the sky
  pointers.set(e.pointerId, { hit: e.pointerType === "touch" && zoom === 1 ? streakAt(e) : undefined, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
  if (pointers.size === 2) { const [a, b] = pointers.values(); pinchGap = Math.hypot(a.x - b.x, a.y - b.y); pickOnRelease = false; return; }
  dragged = false;
  pickOnRelease = zoom > 1 || e.pointerType === "touch";
  if (!pickOnRelease) skyTap(streakAt(e), e);          // empty sky = let go
};
canvas.onpointermove = (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) { canvas.style.cursor = !player && streakAt(e) ? "pointer" : zoom > 1 ? "grab" : ""; return; }
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  if (pointers.size === 2) {
    const [a, b] = pointers.values(), gap = Math.hypot(a.x - b.x, a.y - b.y);
    const box = canvas.getBoundingClientRect();
    manualCamera();
    if (pinchGap) zoomAt(gap / pinchGap, (a.x + b.x) / 2 - box.left - sizeW / 2, (a.y + b.y) / 2 - box.top - sizeH / 2);
    panX += dx / 2; panY += dy / 2; applyView();
    pinchGap = gap;
    return;
  }
  if (zoom === 1 && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) > 8) pickOnRelease = false;
  if (zoom > 1 && (dragged || Math.hypot(e.clientX - p.x0, e.clientY - p.y0) > 5)) {
    if (!dragged) manualCamera();
    dragged = true; pickOnRelease = false;
    canvas.style.cursor = "grabbing";
    panX += dx; panY += dy; applyView();
  }
};
canvas.onpointerup = canvas.onpointercancel = (e) => {
  if (e.type === "pointerup" && pickOnRelease && !dragged && pointers.size === 1) {
    const hit = pointers.get(e.pointerId)?.hit;
    skyTap(hit === undefined ? streakAt(e) : hit, e);
  }
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinchGap = 0;
  pickOnRelease = false;
  canvas.style.cursor = zoom > 1 ? "grab" : "";
};
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const [x, y] = fromCenter(e);
  zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), x, y);  // ctrlKey = trackpad pinch
}, { passive: false });
let lastTap;
function skyTap(hit, e) {
  if (e.pointerType === "touch" && zoom > 1 && lastTap && e.timeStamp - lastTap.timeStamp < 320 &&
      Math.hypot(e.clientX - lastTap.clientX, e.clientY - lastTap.clientY) < 28) {
    resetZoom();
    return;
  }
  lastTap = e.pointerType === "touch" ? e : null;
  if (player || tapRadiant(e)) return;
  if (!hit) revealControls();
  select(hit, "sky");
}
function resetZoom() {
  lastTap = null;
  if (player) { player.manual = false; moveCamera(); return; }
  zoom = 1; panX = panY = 0; applyView();
}
$("zoom-reset").onclick = canvas.ondblclick = resetZoom;
$("zoom-slider").oninput = (e) => zoomAt(8 ** Number(e.target.value) / zoom, 0, 0);  // toward the middle of the view
$("zoom-slider").onpointerdown = (e) => e.stopPropagation();

// The ⓘ notes beside the experimental Display options, usable whether the option is on or off.
for (const b of document.querySelectorAll("#menu .help")) b.onclick = () => {
  const open = b.getAttribute("aria-expanded") !== "true";
  b.setAttribute("aria-expanded", open); $(b.getAttribute("aria-controls")).hidden = !open;
};
addEventListener("keydown", (e) => {
  if (document.getElementById("skyspot")?.open || e.key !== "Escape" || !selected || !$("menu").hidden || $("about").open || guide.open) return;
  if (measurement.open || $("sharing").open || $("hall").open || $("site-menu").open) return;
  if (!$("mi-shower-info").hidden) { showMeteorShower(false); $("mi-shower").focus(); }
  else select(null);
  e.stopImmediatePropagation();
}, true);

// ---------- The details, in plain words ----------
const known = (v) => v != null && Number.isFinite(v);
const country = (code) => { try { return new Intl.DisplayNames(["en"], { type: "region" }).of(code === "UK" ? "GB" : code); } catch { return code; } };
const THE = { US: "the US", UK: "the UK", GB: "the UK", NL: "the Netherlands", CZ: "the Czech Republic" };
// Grams -> a readable number and unit: µg, mg, g or kg.
function massParts(g) {
  if (!known(g)) return null;
  if (g === 0) return ["0", "g"];
  const [v, unit] = g < 1e-3 ? [g * 1e6, "µg"] : g < 1 ? [g * 1e3, "mg"] : g < 1000 ? [g, "g"] : [g / 1000, "kg"];
  return [v < 1 ? v.toPrecision(2) : num(v, v < 10 ? 1 : 0), unit];
}
function setNum(el, raw, value, unit) {
  const button = el.parentElement;
  button.disabled = value == null;
  button.onclick = button.disabled ? null : () => openMeasurement(button, raw);
  if (value == null) { el.textContent = "—"; return; }
  el.replaceChildren(`${value} `, Object.assign(document.createElement("span"), { textContent: unit }));
}
function setRows(dl, rows) {
  dl.replaceChildren(...rows.filter(([, v]) => v != null).map(([k, v]) => {
    const div = document.createElement("div"), dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = k; dd.textContent = v; div.append(dt, dd); return div;
  }));
  return dl.children.length;
}

// Overview comparisons. Only constants and formatted numbers enter the markup.
// Snapshot of worldwide GMN records through Dec 19, 2026. Counts indexed by
// hundredths of a second. Keep ties out of both strict comparisons.
const durationCounts = [
  0,0,0,0,0,0,0,0,0,0,0,0,30,54,82,23,196,311,336,268,155257,71143,49012,26682,224868,88237,53323,30780,216754,87331,49136,29650,189775,80507,42140,27185,161738,71618,36008,25049,
  136952,63058,31215,22651,115266,54773,26784,20577,97760,47892,23255,18714,82991,42749,20117,16981,71361,37850,17426,15174,61651,34113,15732,13769,52558,30762,13728,12722,45520,27685,12608,11412,39622,24774,11101,10304,34548,22576,9823,9208,
  29866,19992,8791,8441,25929,18333,7903,7608,22640,16397,7064,6928,19559,14684,6386,6425,17276,13724,5731,5669,15110,11912,5107,5196,12991,10867,4597,4781,11636,9657,4129,4198,10147,8707,3672,3835,8998,7961,3426,3462,
  8024,7148,3237,3136,6887,6458,2842,2989,6254,5843,2647,2673,5520,5331,2297,2533,4916,4791,2114,2199,4322,4459,1968,2074,3844,3985,1865,1817,3497,3535,1692,1781,3129,3187,1526,1611,2888,3002,1429,1522,
  2632,2738,1372,1412,2322,2476,1245,1233,2109,2275,1115,1112,1894,2109,997,1075,1752,1881,957,981,1541,1690,825,931,1494,1573,784,824,1311,1361,728,764,1255,1258,717,773,1096,1167,652,690,
  984,1079,612,630,938,1034,574,586,842,934,515,569,791,890,482,511,737,812,456,478,654,787,429,477,620,714,454,417,589,650,392,382,513,586,372,353,470,548,341,355,
  446,486,287,318,399,462,294,305,380,430,274,279,354,440,285,264,311,398,225,228,336,344,266,243,306,352,221,198,279,299,211,181,272,301,204,179,231,282,191,207,
  216,287,182,186,237,239,185,154,209,232,168,169,170,239,166,161,184,178,144,149,162,196,157,123,174,178,145,140,149,170,115,120,134,159,116,132,135,141,117,105,
  111,158,99,105,122,126,96,103,113,137,98,81,110,131,100,77,79,112,91,74,91,96,78,79,100,105,71,71,85,98,71,61,84,98,69,62,75,77,65,73,
  85,77,65,74,73,74,63,61,71,78,50,42,55,85,70,60,47,65,60,41,65,67,57,44,67,58,46,41,35,52,40,55,51,57,50,41,42,58,47,50,
  52,42,40,46,45,48,29,48,45,35,44,32,29,45,50,34,33,29,30,34,40,42,34,31,33,38,27,27,36,31,39,25,32,38,27,26,34,32,26,28,
  25,30,20,21,13,17,27,27,28,15,24,26,26,28,36,17,28,21,22,14,11,29,17,22,26,22,26,23,22,25,18,16,20,23,15,15,18,28,13,16,
  20,15,10,15,15,25,11,14,20,14,11,18,11,16,16,15,16,19,11,8,9,13,6,19,16,10,12,8,12,18,8,10,17,13,14,11,14,19,7,17,
  15,10,10,12,9,11,7,9,12,15,10,9,7,12,3,11,7,11,8,11,10,12,7,7,9,12,11,8,9,9,11,4,9,8,7,7,9,10,8,5,
  7,5,5,4,14,9,8,6,7,5,5,4,8,5,7,5,6,6,6,7,3,8,7,7,10,12,5,8,5,2,2,8,2,6,4,4,5,2,5,5,
  3,3,7,6,7,5,9,1,4,9,4,7,7,4,7,7,5,8,3,2,4,5,3,5,4,2,3,5,7,6,3,4,5,7,1,1,2,5,3,7,
  2,9,5,5,7,4,5,2,2,2,1,4,2,3,3,6,4,3,1,5,1,3,2,3,5,3,2,2,3,3,5,1,2,1,2,1,2,3,4,3,
  0,0,2,1,4,1,0,1,3,3,1,2,4,0,1,1,1,3,4,2,0,5,2,1,4,1,1,2,2,0,1,1,0,2,1,4,2,4,2,0,
  2,3,3,0,2,0,1,0,1,2,1,1,3,0,0,1,2,0,1,3,0,6,0,3,4,0,2,0,3,0,2,0,0,1,0,4,1,4,0,2,
  3,2,1,3,0,3,2,0,0,0,1,0,2,1,0,3,2,1,1,1,0,1,2,2,1,0,0,1,0,3,0,0,0,2,2,1,0,0,1,1,
  4,0,0,0,2,0,0,0,0,0,0,0,0,0,0,0,2,0,0,1,1,1,0,1,1,0,1,1,1,2,0,1,0,0,0,0,2,2,2,1,
  0,3,0,0,1,2,1,1,2,2,2,1,0,3,0,1,0,1,1,0,0,2,1,0,2,1,0,0,1,0,0,0,0,0,0,1,0,1,0,0,
  1,0,1,1,1,1,1,0,0,0,2,0,1,0,1,1,0,1,0,2,0,0,0,0,0,0,2,0,2,0,2,0,0,2,0,1,0,1,0,0,
  1,1,2,0,0,0,2,0,0,0,0,0,1,0,2,0,0,0,0,0,0,0,0,0,1,0,0,0,2,0,1,0,0,0,0,1,1,0,1,0,
  0,0,1,0,2,2,1,0,1,0,0,1,0,0,1,0,1,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,1,0,0,
  0,0,0,0,0,0,0,0,0,1,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,1,0,0,0,0,
  1,0,1,0,1,0,0,0,0,0,0,1,0,1,0,0,0,0,0,0,2,0,1,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,2,0,
  0,0,0,1,0,0,0,2,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,1,0,1,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,1,0,0,0,1,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,
  0,0,0,0,0,1,0,0,0,1,1,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,
  1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,1,0,0,0,0,1,0,0,0,0,0,0,
  0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,
];
const durationTotal = durationCounts.reduce((sum, count) => sum + count, 0);

function durationCard(seconds) {
  const t = Math.round(seconds * 100);
  const shorter = durationCounts.slice(0, t).reduce((a, b) => a + b, 0);
  const longer = durationTotal - shorter - (durationCounts[t] || 0);
  const share = Math.max(shorter, longer) / durationTotal;
  const percent = share >= .9995 ? "over 99.9" : Number((100 * share).toFixed(share >= .98 ? 1 : 0));
  const x = (shorter + (durationCounts[t] || 0) / 2) / durationTotal;
  return {
    x, mid: .5,
    category: x < .1 ? "Very brief" : x < .3 ? "Brief" : x < .7 ? "Typical" : x < .9 ? "Long" : x < .99 ? "Very long" : "Exceptional",
    scale: "<div>Shorter</div><div><b>0.42 s</b>Median</div><div>Longer</div>",
    detail: (shorter > longer ? "Lasted longer than " : "Shorter than ") + "<b>" + percent + "%</b> of meteors",
  };
}

function brightnessContext(mag) {
  if (mag < -13.08) return "Brighter than a full moon";
  if (mag <= -12.38) return "About as bright as a full moon";
  if (mag <= -11.73) return "Nearly as bright as a full moon";
  if (mag < -10.48) return "Brighter than a half moon";
  if (mag <= -9.78) return "About as bright as a half moon";
  if (mag <= -8) return "Can be seen in daylight";
  if (mag <= -7) return "Bright enough to light the ground";
  if (mag <= -6) return "Bright enough to cast faint shadows";
  if (mag <= -4) return "About " + Math.round(10 ** ((-1.46 - mag) / 2.5)) + "× as bright as Sirius";
  if (mag < -1.46) return "Brighter than any star at night";
  if (mag <= 0) return "Brighter than most stars";
  if (mag < 1.65) return "Brighter than the North Star";
  if (mag <= 2.3) return "About as bright as the North Star";
  if (mag <= 3) return "Fainter than the North Star";
  if (mag <= 4.5) return "Best seen with little light pollution";
  return mag <= 6.5 ? "Near the naked-eye limit" : "Beyond typical naked-eye visibility";
}

function brightnessCard(mag) {
  const category = mag <= -10 ? "Exceptional fireball" : mag <= -7 ? "Brilliant fireball" :
    mag <= -4 ? "Fireball" : mag <= -2 ? "Very bright" : mag <= 0 ? "Bright" :
    mag <= 3 ? "Moderate" : mag <= 4.5 ? "Faint" : "Very faint";
  return {
    x: (5.5 - mag) / 15.5, mid: 9.5 / 15.5,
    category: (mag <= -4 ? '<svg viewBox="0 0 16 16"><path fill="currentColor" d="M7 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5.6 12a1.6 1.6 0 1 0-3.2 0 1.6 1.6 0 1 0 3.2 0M6 8l7-7 1 1-7 7zM8 10l5-4 1 1-5 4zM3 7l4-5 1 1-4 5z"/></svg> ' : "") + category,
    scale: "<div><b>+5.5</b>Very faint</div><div><b>−4</b>Fireball</div><div><b>−10</b>Exceptional</div>",
    detail: brightnessContext(mag),
  };
}

// Approximate weights in grams, never diameters. Choose by proportional distance.
const massExamples = [
  [.0005, "a poppy seed"], [.003, "a sesame seed"], [.006, "2 sesame seeds"],
  [.012, "4 sesame seeds"], [.02, "a grain of rice"], [.04, "2 grains of rice"],
  [.062, "a lentil"], [.14, "a coffee bean"], [.28, "2 coffee beans"], [.4, "a chickpea"],
  [.8, "2 chickpeas"], [1.5, "a blueberry"], [3, "2 blueberries"], [5, "a grape"],
  [8, "a cherry"], [13, "a walnut"], [17, "a cherry tomato"], [40, "an apricot"],
  [60, "a plum"], [90, "a tangerine"], [180, "an apple"], [350, "a grapefruit"],
  [500, "a mango"], [870, "a coconut"], [1500, "a pineapple"], [5000, "a watermelon"],
];

function massCard(g) {
  const log = value => (Math.log10(value) + 4) / 8;
  const distance = pair => Math.abs(Math.log(g / pair[0]));
  const [weight, object] = massExamples.reduce((a, b) => distance(a) <= distance(b) ? a : b);
  const ratio = g / weight;
  const phrase = ratio < .72 ? "Lighter than " : ratio < .85 ? "A little lighter than " :
    ratio > 1.4 ? "Heavier than " : ratio > 1.15 ? "A little heavier than " : "About as heavy as ";
  return {
    x: log(g), mid: log(.0621),
    category: g < .01 ? "Very light" : g < .04 ? "Light" : g < .15 ? "Typical" :
      g < 1 ? "Heavy" : g < 10 ? "Very heavy" : g < 100 ? "Exceptional" : g < 1000 ? "Extraordinary" : "Massive",
    ticks: Array.from({length: 7}, (_, i) => '<span class="tick" style="left:' + (i + 1) * 12.5 + '%"></span>').join("") +
      '<span class="median"><b>62 mg</b>Median</span>',
    scale: '<span>0.1 mg</span><span style="left:25%">10 mg</span><span style="left:50%">1 g</span><span style="left:75%">100 g</span><span>10 kg</span>',
    detail: phrase + "<b>" + object + "</b>",
  };
}

function speedCard(speed) {
  const rounded = value => num(100 * Math.round(value / 100));
  return {
    x: (speed - 11) / 61, mid: (42.84 - 11) / 61,
    category: speed < 20.18 ? "Very slow" : speed < 31.67 ? "Slow" : speed < 60.2 ? "Typical" : speed < 67.37 ? "Fast" : "Very fast",
    scale: ["Slow", "Median", "Fast"].map((label, i) => "<div><b>" + [11, 43, 72][i] + " <small>km/s</small></b>" + label + "</div>").join(""),
    units: "<span>" + rounded(speed * 3600) + " km/h</span><span>" + rounded(speed * 3600 / 1.609344) + " mph</span>",
    detail: "Fast enough to circle Earth in <b>" + Math.round(40075 / speed / 60) + " minutes</b>",
  };
}

const measurement = $("measurement");
const cardBuilders = { mag: brightnessCard, mass: massCard, speed: speedCard, duration: durationCard };
function openMeasurement(button, value) {
  const key = button.dataset.measure;
  const card = cardBuilders[key](value);
  window.replayMetric?.("comparison_opened", { measure: key });
  measurement.className = key;
  measurement.style.setProperty("--mark", card.mid * 100 + "%");
  measurement.style.setProperty("--x", Math.min(1, Math.max(0, card.x)) * 100 + "%");
  $("measurement-title").textContent = button.querySelector(".label").firstChild.textContent.trim();
  measurement.querySelector("strong").replaceChildren(...$("mi-" + key).cloneNode(true).childNodes);
  measurement.querySelector(".category").innerHTML = card.category;
  measurement.querySelector(".units").hidden = !card.units;
  measurement.querySelector(".units").innerHTML = card.units || "";
  measurement.querySelector(".rail").innerHTML = "<i></i>" + (card.ticks || "") + "<b></b>";
  measurement.querySelector(".scale").innerHTML = card.scale;
  measurement.querySelector(".detail").innerHTML = card.detail;
  button.focus({ preventScroll: true });
  button.classList.add("open");
  measurement.showModal();
}
measurement.querySelector("button").onclick = () => measurement.close();
measurement.addEventListener("close", () => document.querySelector("#mi-stats .open")?.classList.remove("open"));
measurement.onclick = e => {
  if (e.target !== measurement) return;
  const r = measurement.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) measurement.close();
};
measurement.onkeydown = e => e.stopPropagation();

// Share one meteor. The link is built from scratch, so nothing in this page's address goes with it.
const sharing = $("sharing"), shareLink = $("sharing-link"), shareGo = sharing.querySelector(".go");
const [shareCity, sharePoint] = sharing.querySelectorAll(".switch button");
let sharedMeteor, shareRequest = 0;
function meteorLink(m, id = 0, site) {
  const url = new URL("https://meteorreplay.com/");
  url.searchParams.set("night", NIGHT.date);
  url.searchParams.set("meteor", m.id);
  if (id) url.hash = world.token(id, site);
  return url.href;
}
const shareData = url => ({ title: $("mi-title").textContent + " · Meteor Replay", url });
const canShare = url => { try { return !!navigator.canShare?.(shareData(url)); } catch { return false; } };
// Resolves true unless sharing failed. Closing the share sheet isn't a failure.
const nativeShare = url => navigator.share(shareData(url)).then(() => true, e => e.name === "AbortError");
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* Refused, or a page without https, such as the phone preview. */ }
  const field = document.createElement("textarea"), focused = document.activeElement;
  field.value = text;
  field.readOnly = true;                             // no keyboard on phones
  field.setAttribute("aria-hidden", "true");
  sharing.append(field);                             // everything outside an open dialog is inert
  field.focus({ preventScroll: true });
  field.setSelectionRange(0, text.length);
  let copied = false;
  try { copied = document.execCommand("copy"); } catch { /* The link is offered for copying by hand. */ }
  field.remove();
  focused?.focus({ preventScroll: true });
  return copied;
}
function offerLink(url, note, copyOnly = false) {
  shareLink.textContent = url;
  shareLink.classList.remove("manual");
  shareGo.disabled = !url;
  $("sharing-note").textContent = note;
  $("sharing-result").className = $("sharing-result").textContent = "";
  const native = !copyOnly && url && canShare(url);
  shareGo.textContent = native ? "Share" : "Copy link";
  shareGo.onclick = native ? async () => {
    if (await nativeShare(url)) return;
    offerLink(url, note, true);
    $("sharing-result").textContent = "Sharing didn’t work. Copy the link instead.";
  } : async () => {
    const copied = await copyText(url);
    if (shareLink.textContent !== url) return;
    if (copied) {
      shareGo.textContent = "Link copied ✓";
      $("sharing-result").className = "picker-sr";   // for screen readers; the button already says it
      $("sharing-result").textContent = "Link copied";
      return;
    }
    shareLink.classList.add("manual");
    getSelection().selectAllChildren(shareLink);
    $("sharing-result").textContent = "Link selected. Use Copy to save it.";
  };
}
function openSharing(m, choice) {
  sharedMeteor = m;
  $("sharing-about").textContent = `${$("mi-title").textContent} · ${eventTime(m.t)}\n${HERE.name}`;
  sharing.querySelector(".switch").hidden = !choice;
  $("share").focus({ preventScroll: true });
  sharing.showModal();
  sharing.scrollTop = 0;
}
function pressShare(button) {
  for (const b of [shareCity, sharePoint]) b.setAttribute("aria-pressed", String(b === button));
}
// A point picked on the map can be someone's home, so offer a city first and ask before sharing the point.
async function sharePicked(m) {
  const request = ++shareRequest;
  const shows = night => countVisible({ ...night, meteors: night.meteors.filter(row => row[0] === m.id) }) === 1;
  shareCity.disabled = false;
  shareCity.textContent = "City";
  shareCity.onclick = () => { pressShare(shareCity); offerLink("", "Finding a nearby city…"); };
  shareCity.onclick();
  openSharing(m, true);
  let note, city;
  try {
    city = await world.cityNear(selectedSite, NIGHT.date, shows);
    note = city ? "" : "This meteor wasn’t visible from a nearby city.";
  } catch { note = "We couldn’t look up a nearby city."; }
  if (request !== shareRequest || !sharing.open) return;
  if (city) shareCity.textContent = city[0];
  else shareCity.disabled = true;
  shareCity.onclick = () => {
    pressShare(shareCity);
    offerLink(meteorLink(m, 1, city), `Opens this meteor from ${city[0]}. Your exact point isn’t included.`);
  };
  if (sharePoint.getAttribute("aria-pressed") === "true") return;   // chosen while the city was loading
  if (city) shareCity.onclick();
  else {
    pressShare();
    offerLink("", note + " You can share the exact point instead.");
  }
}
sharePoint.onclick = () => {
  const [, lat, lon] = selectedSite;
  pressShare(sharePoint);
  offerLink(meteorLink(sharedMeteor, -1, selectedSite), "Anyone with this link can see the exact coordinates: " +
    `${Math.abs(lat)}° ${lat < 0 ? "S" : "N"}, ${Math.abs(lon)}° ${lon < 0 ? "W" : "E"}.`);
};
$("share").onclick = async () => {
  const m = selected;
  if (!m) return;
  window.replayMetric?.("share_opened");             // never the link or the place
  // The Hall of Fame's own link plays the whole sequence. Its places are already public.
  const featured = hallTracks.includes(m);
  if (previewCity < 0 && !featured) return sharePicked(m);
  const url = featured ? "https://meteorreplay.com/?replay=" + hallPick.slug : meteorLink(m, previewCity, selectedSite);
  if (canShare(url) && await nativeShare(url)) return;
  if (selected !== m || sharing.open) return;
  offerLink(url, "", true);
  openSharing(m, false);
};
sharing.querySelector(".x").onclick = () => sharing.close();
sharing.onclick = e => {
  if (e.target !== sharing) return;
  const r = sharing.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) sharing.close();
};
// A swipe on a box with nothing to scroll would move the page behind it on an iPhone.
for (const box of [sharing, measurement]) box.addEventListener("touchmove", e => {
  if (e.cancelable && e.touches.length === 1 && (e.target === box || box.scrollHeight <= box.clientHeight)) e.preventDefault();
}, { passive: false });
sharing.onclose = () => { shareRequest++; };
sharing.onkeydown = e => e.stopPropagation();


function showMeteorShower(open) {
  $("mi-shower-info").hidden = !open;
  $("mi-shower").setAttribute("aria-expanded", String(open));
  if (selected) $("mi-shower").textContent = `${showerPlural(selected.shower)} ${open ? "−" : "+"}`;
  if (open) {
    window.replayMetric?.("shower_opened", {shower: selected.shower, source: "meteor_details"});
    const card = $("mi-shower-info");
    card.replaceChildren(...showerInfoNodes(selected.shower));
    card.scrollIntoView({ block: "nearest" });
  }
}
$("mi-shower").onclick = () => showMeteorShower($("mi-shower-info").hidden);

const detailButtons = [...$("mi-nav").querySelectorAll("button")];
// Overview rests on the lit path and Origin on the orbit's first frame. Measurements leaves the view
// as it is, and nothing interrupts a meteor or an orbit that is playing.
function showSection(id) {
  const changed = $(id).hidden;
  for (const button of detailButtons) {
    const panel = button.getAttribute("aria-controls");
    button.setAttribute("aria-pressed", String(panel === id));
    $(panel).hidden = panel !== id;
  }
  showMeteorShower(false);
  $("mi-shower").hidden = !selected?.shower || id === "mi-orbit";
  if (changed && !player.running && id !== "mi-more") restPlayer(id === "mi-orbit");
}
for (const button of detailButtons) {
  button.onclick = () => {
    const section = button.getAttribute("aria-controls");
    if (button.getAttribute("aria-pressed") !== "true") window.replayMetric?.("meteor_section", {section});
    showSection(section);
    $("panel").scrollTop = 0;
  };
}
function showDetails(m) {
  const compass = COMPASS[Math.round((m.best.azimuth * 180 / Math.PI + 360) / 45) % 8];
  $("mi-title").textContent = m.shower === "" ? "Sporadic meteor" : SHOWERS[m.shower] ? `${SHOWERS[m.shower]} meteor` : "Meteor";
  $("mi-time").textContent = eventTime(m.t);
  $("mi-place").textContent = HERE.name;
  setNum($("mi-mag"), m.best.mag, known(m.best.mag) ? signed(m.best.mag) : null, "mag");
  const mass = m.grams > 0 ? massParts(m.grams) : null;
  setNum($("mi-mass"), m.grams, mass?.[0], mass?.[1]);
  setNum($("mi-speed"), m.vInit, known(m.vInit) && m.vInit > 0 ? num(m.vInit, 1) : null, "km/s");
  setNum($("mi-duration"), m.duration, known(m.duration) && m.duration > 0 ? num(m.duration, 2) : null, "s");
  setRows($("mi-rows"), [
    ["Entry angle", known(m.entry) ? `${num(m.entry)}° below horizontal` : null],
    ["Altitude (start → end)", known(m.h1) && known(m.h2) ? `${num(m.h1)} km → ${num(m.h2)} km` : "—"],
    ["Angular distance", arcLabel(m.arc)],
    ["Path length", known(m.length) ? `${num(m.length)} km` : "—"],
  ]);
  const more = $("mi-more");
  setRows($("mi-extra"), [
    ["Average speed", known(m.vAvg) ? `${num(m.vAvg, 1)} km/s` : null],
    ["Position at peak", `${Math.round(m.best.altitude)}° above the ${compass}ern horizon`],
    ["Magnitude at 100 km", known(m.peakMag) ? signed(m.peakMag) : null],
  ]);
  more.querySelector(".hint").textContent = known(m.peakMag) && known(m.best.mag)
    ? `From ${HERE.name}, this meteor reached magnitude ${signed(m.best.mag)}. The 100 km value lets you compare meteors at the same distance.` : "";

  const o = m.orbit, closed = known(o.ecc) && o.ecc < 1 && o.axis > 0, orbit = $("mi-orbit");
  $("mi-story").textContent = m.shower
    ? showerStory(m.shower) || `This meteor belongs to the ${showerPlural(m.shower)} shower. Trace the streaks in this shower backward and they point toward the same part of the sky.`
    : "This meteor couldn’t be matched to a known shower. Its path through the atmosphere helps reconstruct its orbit before it reached Earth.";
  const tj = o.tisserand;
  setRows(orbit.querySelector("dl"), [
    ["Parent body", PARENTS[m.shower] ?? null],
    ["Distance from the Sun", known(o.near) ? closed && known(o.far) ? `${num(o.near, 2)}–${num(o.far, 1)} AU` : `${num(o.near, 2)} AU at closest` : null],
    ["Orbital period", closed ? `${num(o.axis ** 1.5, o.axis ** 1.5 < 10 ? 1 : 0)} years` : null],
    ["Inclination", known(o.incl) ? `${num(o.incl)}°` : null],
    ["Orbit type", known(tj) ? tj > 3 ? "Asteroid-like" : tj > 2 ? "Comet-like (short period)" : "Comet-like (long period)" : null],
    ["Tisserand parameter (Jupiter)", known(tj) ? num(tj, 2) : null],
  ]);
  showSection("mi-stats");
  const places = [...new Set((m.stationIds || "").split(",").filter(Boolean).map((s) => s.slice(0, 2).toUpperCase()))]
    .map((c) => THE[c] ?? country(c));
  const where = places.length ? ` in ${places.length > 1 ? `${places.slice(0, -1).join(", ")} and ${places.at(-1)}` : places[0]}` : "";
  $("mi-cams").textContent = known(m.cameras) ? `Recorded by ${m.cameras} camera${m.cameras === 1 ? "" : "s"}${where}` : "";
}

// ---------- The meteor player ----------
// Picking a meteor stops the night and turns the sky into a player for it: the view closes in on
// the path, and one bar plays, pauses and scrubs. Origin plays the orbit first, up to the moment
// the meteoroid met the air, and then the meteor itself. Going back puts the night back exactly
// as it was. A Hall of Fame sequence plays all its tracks, whichever of them is selected.
//   snap, scroll, panel: the night and page to go back to
//   first, end: when the meteors start and the last has faded, in the night's seconds
//   lead: seconds of player time before the first meteor
//   elapsed: player time in seconds. 0 shows the whole path lit or the orbit's first frame, ready to play.
let player = null;
let tween = 0;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const ORBIT_SECONDS = 16, DISSOLVE = 1.35;           // the trip, then the change to the sky
const ORBIT_LEAD = ORBIT_SECONDS + DISSOLVE + 0.5, METEOR_LEAD = 0.82;
const LONGEST = Math.max(0, ...meteors.map(m => m.out).filter(Number.isFinite));
const hallPick = window.hallPick;
const hallTracks = (hallPick?.tracks ?? []).map(id => meteors.find(m => m.id === id)).filter(Boolean);
const clipOf = m => hallTracks.includes(m) ? hallTracks : [m];
const playerLength = () => player.lead + player.end - player.first;

function manualCamera() {
  if (!player) return;
  cancelAnimationFrame(tween); tween = 0;
  player.manual = true;
}
function viewSnapshot() {
  return { now, playing, speed, zoom, panX, panY };
}
function restoreView(snap) {
  zoom = snap.zoom; panX = snap.panX; panY = snap.panY; applyView();
  jump(snap.now);
  setSpeed(snap.speed);
  setPlaying(snap.playing);
}
function watchExample(pick) {
  if (pick.date === NIGHT.date) {
    showMeteorShower(false);
    playFeatured(pick.id);
    return;
  }
  // Store the original clock on its history entry. The example gets its own
  // entry, so Back also works and opening a shared URL never inherits a return.
  history.replaceState({ ...history.state, source: viewSource() }, "");
  const url = new URL(location.href);
  url.searchParams.set("night", pick.date);
  url.searchParams.set("meteor", pick.id);
  url.searchParams.delete("replay");
  history.pushState({ example: pick.id }, "", url);
  location.reload();
}
function viewSource() {
  return { ...(player?.snap ?? viewSnapshot()), date: NIGHT.date, feedMode, folded: $("latest").hidden,
    shower: document.querySelector(".tag[data-shower][aria-expanded=true]")?.dataset.shower,
    scroll: player?.scroll ?? scrollY, panel: player?.panel ?? $("panel").scrollTop,
    display: Array.from($("menu").querySelectorAll("input[type=checkbox]"), el => [el.id, el.checked]) };
}
// Explore opens a replay on a history entry of its own. A second choice takes the first one's
// place, so one step back always returns to the night being watched before.
window.openReplay = url => {
  if (history.state?.away) history.replaceState({ away: true }, "", url);
  else {
    history.replaceState({ ...history.state, source: viewSource() }, "");
    history.pushState({ away: true }, "", url);
  }
  location.reload();
};
function restoreSource(source) {
  showFeed(source.feedMode, true);
  foldFeed(source.folded);
  for (const [id, checked] of source.display) if ($(id)) $(id).checked = checked;
  if (source.shower) {
    const tag = document.querySelector('.tag[data-shower="' + source.shower + '"]');
    if (tag?.closest("#shower-more") && $("shower-more").hidden) document.querySelector(".tag.more").expandForRestore();
    if (tag) showShower(tag);
  }
  restoreView(source);
  $("panel").scrollTop = source.panel;
  scrollTo(0, source.scroll);
}
$("close").onclick = () => select(null);

// The zoom and pan that show every path in the player, with room around them.
function framing() {
  const points = player.tracks.flatMap(m => m.path);
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const zoom = Math.max(1, Math.min(6, 0.72 * sizeW / (baseR * Math.max(0.01, right - left)),
    0.64 * sizeH / (baseR * Math.max(0.01, bottom - top))));
  return { zoom, panX: -(left + right) * baseR * zoom / 2, panY: -(top + bottom) * baseR * zoom / 2 };
}
function moveCamera() {
  cancelAnimationFrame(tween);
  const from = { zoom, panX, panY }, began = performance.now();
  const step = () => {
    const to = framing(), f = reduceMotion.matches ? 1 : Math.min(1, (performance.now() - began) / 650);
    const eased = f * f * f * (10 + f * (6 * f - 15));
    zoom = from.zoom * (to.zoom / from.zoom) ** eased;
    // Pan in step with the zoom, so the sky doesn't swing sideways on the way in.
    const share = Math.abs(to.zoom - from.zoom) < 1e-5 ? eased : (zoom - from.zoom) / (to.zoom - from.zoom);
    panX = from.panX + (to.panX - from.panX) * share;
    panY = from.panY + (to.panY - from.panY) * share;
    tween = f < 1 ? requestAnimationFrame(step) : 0;
    applyView();
  };
  step();
}

function openPlayer(m) {
  const already = player, before = canvas.getBoundingClientRect();
  if (skip) setSpeed(speed);
  if (namedRadiant) nameRadiant(null);
  const timed = clipOf(m).filter(track => Number.isFinite(track.out) && track.duration > 0);
  player = {
    snap: already?.snap ?? viewSnapshot(), live: already?.live ?? live, example: already?.example,
    scroll: already?.scroll ?? scrollY, panel: already?.panel ?? $("panel").scrollTop,
    tracks: timed.length ? timed : [m], first: m.t, end: m.t, lead: METEOR_LEAD,
    orbit: Space.orbitOf(m.orbit, START + m.t * 1000), journey: false,
    elapsed: 0, running: false, manual: false,
  };
  if (timed.length) {
    player.first = Math.min(...timed.map(track => track.t));
    player.end = Math.max(...timed.map(track => track.t + track.out)) + 0.25;
  }
  setPlaying(false);
  document.body.classList.add("inspecting");
  $("player").hidden = false;
  $("run").disabled = $("journey").disabled = !timed.length;
  $("replay-note").hidden = timed.length > 0;
  $("orbit-none").hidden = !!player.orbit;
  $("orbit-action").hidden = !player.orbit || !timed.length;
  scrollTo({ top: 0, behavior: "instant" });
  $("panel").scrollTop = 0;
  resize();
  if (!already) { ({ zoom, panX, panY } = player.snap); applyView(); }
  moveCamera();
  if (already || reduceMotion.matches) return;
  // Slide from where the sky was on the page to the top.
  const moved = before.top - canvas.getBoundingClientRect().top;
  if (Math.abs(moved) > 1 && before.bottom > 60 && before.top < innerHeight)
    dome.animate([{ transform: `translateY(${moved}px)` }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(.22,.7,.28,1)" });
  $("details").animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 320, easing: "ease-out" });
}
function closePlayer() {
  if (!player) return;
  const { snap, live: streaks, example, scroll, panel } = player;
  cancelAnimationFrame(tween); tween = 0;
  player = null;
  document.body.classList.remove("inspecting");
  $("player").hidden = true;
  if (example) return history.back();                // it came from another night
  resize();
  restoreView(snap);
  live = streaks;
  $("panel").scrollTop = panel;
  scrollTo({ top: scroll, behavior: "instant" });
}

// Back to the start, not playing: the orbit's first frame, or the sky with the whole path lit.
function restPlayer(journey) {
  journey &&= !!player.orbit;
  const view = $("orbit-view"), shown = view.style.visibility === "visible";
  player.journey = journey;
  player.lead = journey ? ORBIT_LEAD : METEOR_LEAD;
  player.running = false;
  player.elapsed = 0;
  if (journey !== shown && !reduceMotion.matches) view.animate([{ opacity: +shown }, { opacity: +journey }], { duration: 260 });
  redraw = true;
}
function runPlayer(automatic = false) {
  if (!player || $("run").disabled) return;
  if (player.elapsed >= playerLength()) player.elapsed = 0;     // scrubbed to the end
  if (!player.elapsed && !automatic) window.replayMetric?.(player.journey ? "orbit_played" : "meteor_replay_requested", { meteor: selected.id });
  player.running = true;
  redraw = true;
}
function pausePlayer() { player.running = false; redraw = true; }
function advancePlayer(dt) {
  player.elapsed += dt;
  if (player.elapsed >= playerLength()) restPlayer(!$("mi-orbit").hidden);
  paintPlayer();
}
function seekPlayer(seconds) {
  player.running = false;
  player.elapsed = Math.max(0, Math.min(playerLength(), seconds));
  redraw = true;
}

const orbitDate = new Intl.DateTimeFormat("en-US", { timeZone: HERE.timeZone, month: "short", day: "2-digit", year: "numeric" });
function showOrbitDate(ms) {
  const days = Math.max(0, (player.orbit.end - ms) / 86400000);
  const status = !days ? "Atmospheric entry" : days < 1 / 24 ? "Final approach" : "";
  $("orbit-status").hidden = !status;
  $("orbit-count").hidden = !!status;
  if (status) setText($("orbit-status"), status);
  else {
    const [value, unit] = days >= 365.25636 ? [days / 365.25636, "year"] : days >= 1 ? [days, "day"] : [days * 24, "hour"];
    const amount = value.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    setText($("orbit-amount"), amount);
    setText($("orbit-unit"), unit + (amount === "1.0" ? "" : "s"));
  }
  for (const { type, value } of orbitDate.formatToParts(ms))
    if (type !== "literal") setText($("orbit-" + type), type === "day" ? value + "," : value);
}
const minutes = t => Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
const PLAY_ICON = '<svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 3 21 12 6 21Z"/></svg>';
const PAUSE_ICON = '<svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 4h5v16H5zm9 0h5v16h-5z"/></svg>';
function paintPlayer() {
  const { journey, elapsed, running, tracks, first, lead, orbit } = player, total = playerLength();
  // Going from the orbit to the sky, both are drawn.
  const dissolve = journey ? unit((elapsed - ORBIT_SECONDS) / DISSOLVE) : 1, inOrbit = dissolve < 1;
  const view = $("orbit-view");
  view.style.opacity = 1 - smoothUnit(dissolve);
  view.style.visibility = inOrbit ? "visible" : "hidden";
  if (inOrbit) {
    const still = elapsed === 0 && !running, arrive = smoothUnit((elapsed - ORBIT_SECONDS) / 1.9);
    showOrbitDate(Space.drawOrbit($("orbit"), orbit, { p: Math.min(1, elapsed / ORBIT_SECONDS), start: elapsed, arrive, still, steady: reduceMotion.matches }));
    $("orbit-date").hidden = still;
    $("orbit-key").style.opacity = Math.max(0, 1 - 2 * arrive);
  }
  if (dissolve > 0) {
    now = first + elapsed - lead;
    next = firstAfter(now);
    live = [];
    for (let i = next - 1; i >= 0 && meteors[i].t > now - LONGEST; i--)
      if (now < meteors[i].t + meteors[i].out) live.unshift({ m: meteors[i], age: now - meteors[i].t });
    drawSky();
  }

  const bar = $("journey"), sequence = tracks.length > 1, share = 100 * elapsed / total;
  bar.value = 100 * share;
  bar.style.setProperty("--fill", share + "%");
  bar.setAttribute("aria-valuetext", inOrbit && !elapsed ? "Orbit, ready to play" : inOrbit ? `Orbit, ${Math.min(100, Math.round(100 * elapsed / ORBIT_SECONDS))}%`
    : `${Math.max(0, elapsed - lead).toFixed(1)} seconds`);
  $("journey-mark").hidden = !journey;
  $("journey-mark").style.left = 100 * (ORBIT_SECONDS + DISSOLVE) / total + "%";
  setText($("run-name"), inOrbit ? "Orbit" : sequence ? "Sequence" : "Meteor");
  setText($("run-time"), minutes(elapsed) + (sequence ? " / " + minutes(total) : ""));
  $("player").classList.toggle("sequence", sequence);
  const label = running ? "Pause" : elapsed ? "Play" : journey ? "Play orbit" : sequence ? "Play sequence" : "Play meteor";
  if ($("run").title !== label) {
    $("run").title = label;
    $("run").setAttribute("aria-label", label);
    $("run").innerHTML = running ? PAUSE_ICON : PLAY_ICON;
  }
  const jump = $("orbit-skip"), text = !journey || (!elapsed && !running) ? "Play orbit" : elapsed < ORBIT_SECONDS * Space.APPROACH ? "Skip to approach" : "Skip to meteor";
  setText(jump, text);
  jump.classList.toggle("ahead", text !== "Play orbit");
  const gone = journey && !inOrbit;
  if (gone && jump === document.activeElement && page.dataset.input === "keyboard") $("run").focus({ preventScroll: true });
  jump.hidden = gone;
}
$("run").onclick = () => player.running ? pausePlayer() : runPlayer();
$("orbit-skip").onclick = () => {
  const approach = ORBIT_SECONDS * Space.APPROACH;
  if (!player.journey) restPlayer(true);
  else if (player.elapsed) player.elapsed = player.elapsed < approach ? approach : ORBIT_SECONDS + DISSOLVE;
  runPlayer();
};
$("journey").oninput = e => seekPlayer(playerLength() * e.target.valueAsNumber / 10000);
$("journey").onkeydown = e => {
  const step = { ArrowLeft: -0.1, ArrowDown: -0.1, ArrowRight: 0.1, ArrowUp: 0.1 }[e.key];
  if (e.key === " ") $("run").click();
  else if (step) seekPlayer(player.elapsed + step * (e.shiftKey ? 10 : 1));
  else return;
  e.preventDefault();
};

shortScreen.addEventListener("change", syncToolbar);
phone.addEventListener("change", syncToolbar);
syncToolbar();
if (matchMedia("(pointer: coarse)").matches) $("sky-hint").textContent = "Tap a streak to explore it.";
let skyVisible = true;
const visibility = new IntersectionObserver(([entry]) => {
  skyVisible = entry.isIntersecting;
  if (skyVisible) redraw = true;
}, { rootMargin: "64px" });
visibility.observe(canvas);
const watcher = new ResizeObserver(resize);
watcher.observe(canvas);
document.querySelector("main").hidden = false;
$("night-status").hidden = true;
resize();
showTitleCard();
setPlaying(playing);
jump(now);
window.replayMetric?.("night_ready", {night: NIGHT.date, load_ms: Math.round(performance.now()),
  main_shower: nightShowers[0]?.code, other_showers: nightShowers.slice(1).map(s => s.code)});
requestAnimationFrame(frame);

function showNotice(text) {
  const notice = $("meteor-notice");
  if (text) notice.firstChild.data = text;
  notice.hidden = false;
  notice.querySelector("button").onclick = () => { notice.hidden = true; };
}
// Start only a visible trajectory in the requested observing night.
function playFeatured(id) {
  const target = meteors.find(m => m.id === id);
  if (!target) return showNotice();
  select(target, "example_or_link");
  runPlayer(true);
}
const requestedMeteor = new URLSearchParams(location.search).get("meteor");
if (history.state?.source?.date === NIGHT.date) {
  restoreSource(history.state.source);
} else if (hallPick) {
  $("grid").checked = false;                         // a clear view; Display can turn it back on
  if (hallPick.start) {
    jump(hallPick.start);
    setSpeed(60);
    setPlaying(true);
  } else {
    // The archive can drop a track when a night is revised. Play what is left and say so.
    if (hallTracks.length && hallTracks.length < hallPick.tracks.length)
      showNotice("Part of this sequence is no longer in the archive.");
    playFeatured(hallTracks.some(m => m.id === hallPick.selected) ? hallPick.selected : hallTracks[0]?.id);
  }
} else if (requestedMeteor !== null) {
  playFeatured(requestedMeteor);
  if (player && history.state?.example === requestedMeteor) player.example = true;
}
// Some engines traverse the pushed entries within the same document.
const openedAt = location.href;
addEventListener("popstate", () => {
  if (location.href !== openedAt) location.reload();
});
if (history.state?.away) {
  const back = document.createElement("button");
  back.id = "my-night";
  back.type = "button";
  back.innerHTML = '<span aria-hidden="true">‹</span> Back to my night';
  back.onclick = () => history.back();
  $("night").before(back);
}

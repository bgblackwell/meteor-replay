/* Geminid night replay, v0
   Plain JavaScript, no libraries. Read it top to bottom:
     1. Where you stand
     2. The core math: map position -> place in your sky
     3. Brightness
     4. Prepare the night's meteors
     5. Draw
     6. Clock and controls
*/

// ---------- 1. Where you stand ----------
// Change these numbers and reload. The meteors stay put in space; only your view moves.
const HERE = { lat: 35.08, lon: -106.65, heightKm: 1.6, utcOffset: -7 };

const START = Date.parse(NIGHT.start);      // ms; every meteor time counts seconds from here
const HOUR = 3600;
const DUSK = 5 * HOUR, DAWN = 19 * HOUR;    // 5 PM to 7 AM local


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

function lookAt([x, y, z]) {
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

// Distance and air both dim a meteor. The data gives brightness as if 100 km away.
function apparentMag(mag100, km, altitude) {
  const distance = 5 * Math.log10(km / 100);
  const airmass = 1 / (Math.sin(rad(altitude)) + 0.50572 * (altitude + 6.07995) ** -1.6364);
  return mag100 + distance + 0.2 * airmass;         // 0.2 per airmass = clear, dry air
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


// ---------- 4. Prepare the night ----------
const STEPS = 28;                                    // points along each path
const meteors = [];
for (const [id, t, shower, la1, lo1, h1, la2, lo2, h2, duration, peakMag, peakHt] of NIGHT.meteors) {
  if (t < DUSK || t > DAWN) continue;
  const a = toXYZ(la1, lo1, h1), b = toXYZ(la2, lo2, h2);
  const peakAt = Math.max(0, Math.min(1, (h1 - peakHt) / (h1 - h2 || 1)));
  const path = [];
  for (let i = 0; i <= STEPS; i++) {
    const s = i / STEPS;
    const at = lookAt(a.map((v, k) => v + (b[k] - v) * s));
    if (at.altitude <= 0) continue;                  // below your horizon
    const mag = apparentMag(lightCurve(s, peakAt, peakMag), at.km, at.altitude);
    const [x, y] = toDome(at.altitude, at.azimuth);
    path.push({ s, x, y, glow: glow(mag), mag, altitude: at.altitude, azimuth: at.azimuth });
  }
  if (path.length < 2) continue;
  const best = path.reduce((p, q) => (q.mag < p.mag ? q : p));
  if (best.mag > FAINTEST) continue;                 // too faint to see from here
  const speed = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / duration;
  meteors.push({ id, t, shower, duration, path, best, speed, h1, h2 });
}


// ---------- 5. Draw ----------
const $ = (id) => document.getElementById(id);
const canvas = $("sky"), ctx = canvas.getContext("2d");
let size = 0, R = 0;                                 // canvas width and dome radius, in px
const AFTERGLOW = 0.22;                              // seconds a streak lingers behind its head

function resize() {
  const dpr = Math.min(2, devicePixelRatio || 1);
  size = canvas.clientWidth;
  R = size / 2 - 24;
  canvas.width = canvas.height = size * dpr;
  // Put 0,0 at the center. The shift is in physical pixels, so it needs the dpr too.
  ctx.setTransform(dpr, 0, 0, dpr, size * dpr / 2, size * dpr / 2);
}

function drawDome() {
  ctx.clearRect(-size / 2, -size / 2, size, size);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, R);
  g.addColorStop(0, "#050a12"); g.addColorStop(0.7, "#08131d"); g.addColorStop(1, "#16303a");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(0, 0, R, 0, 7); ctx.fill();
  ctx.strokeStyle = "rgba(190,215,215,.16)"; ctx.lineWidth = 1;
  for (const alt of [30, 60]) { ctx.beginPath(); ctx.arc(0, 0, R * (90 - alt) / 90, 0, 7); ctx.stroke(); }
  ctx.fillStyle = "#a3b5b3";
  ctx.font = "600 15px Overpass, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText("N", 0, -R - 12); ctx.fillText("S", 0, R + 13);
  ctx.fillText("E", -R - 13, 0); ctx.fillText("W", R + 13, 0);
  ctx.font = "13px Overpass, sans-serif";
  ctx.fillText("30° up", 0, R * 2 / 3 - 10); ctx.fillText("60° up", 0, R / 3 - 10);
}

// age = seconds since it lit up. Pass Infinity to draw the whole path at once.
// fade = false keeps every drawn piece lit, for long exposure trails.
function drawMeteor(m, age, strength = 1, fade = true) {
  const head = age / m.duration;
  for (let i = 1; i < m.path.length; i++) {
    const p = m.path[i - 1], q = m.path[i];
    if (p.s > head) break;                           // not there yet
    const since = age === Infinity || !fade ? 0 : Math.max(0, age - q.s * m.duration);
    const light = q.glow * strength * Math.exp(-since / AFTERGLOW);
    if (light < 0.01) continue;
    const part = Math.min(1, (head - p.s) / (q.s - p.s));  // smooth motion between points
    ctx.beginPath();
    ctx.moveTo(p.x * R, p.y * R);
    ctx.lineTo((p.x + (q.x - p.x) * part) * R, (p.y + (q.y - p.y) * part) * R);
    if (strength === 1) {                            // soft halo
      ctx.strokeStyle = `rgba(255,255,255,${light * 0.16})`;
      ctx.lineWidth = 3 + 7 * q.glow; ctx.stroke();
    }
    ctx.strokeStyle = `rgba(255,255,255,${light})`;
    ctx.lineWidth = 0.7 + 2.3 * q.glow * strength; ctx.stroke();
  }
}


// ---------- 6. Clock and controls ----------
let now = 10 * HOUR;                                 // 10 PM, in seconds after noon
let speed = 60, playing = !matchMedia("(prefers-reduced-motion: reduce)").matches;
let next = 0;                                        // index of the next meteor to light up
let latest = null;
let live = [];                                       // meteors crossing right now

const firstAfter = (t) => { const i = meteors.findIndex((m) => m.t >= t); return i < 0 ? meteors.length : i; };

function jump(t) {
  now = t; next = firstAfter(t); latest = meteors[next - 1] || null; live = [];
  showText();
}

const SHOWERS = { GEM: "Geminid", HYD: "Sigma Hydrid", MON: "Monocerotid", COM: "Comae Berenicid", "": "Not part of a known shower" };
const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
const clockText = (t) => new Date(START + t * 1000 + HERE.utcOffset * HOUR * 1000)
  .toLocaleTimeString("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" });

function showText() {
  $("clock").textContent = clockText(now);
  $("count").textContent = `${next.toLocaleString()} of ${meteors.length.toLocaleString()} so far`;
  $("scrub").value = now;
  $("scrub").setAttribute("aria-valuetext", clockText(now));
  const done = (now - DUSK) / 600;
  [...$("bars").children].forEach((b, i) => b.classList.toggle("past", i < done));
  if (!latest) return void ($("who").textContent = "None yet tonight.");
  const { best } = latest;
  const way = COMPASS[Math.round((best.azimuth * 180 / Math.PI + 360) / 45) % 8];
  $("who").textContent = `${SHOWERS[latest.shower] ?? latest.shower + " shower"}, ${Math.round(best.altitude)}° up in the ${way}. `
    + `${Math.round(latest.speed)} km/s, from ${Math.round(latest.h1)} km high down to ${Math.round(latest.h2)} km.`;
}

let last = performance.now(), textAt = 0;
function frame(ms) {
  const dt = Math.min(0.1, (ms - last) / 1000);      // real seconds since the last frame
  last = ms;
  if (playing) {
    now += dt * speed;                               // the sky clock runs fast...
    for (const x of live) x.age += dt;               // ...each streak runs in real time
    while (next < meteors.length && meteors[next].t <= now) {
      latest = meteors[next++];
      live.push({ m: latest, age: 0 });
    }
    live = live.filter((x) => x.age < x.m.duration + AFTERGLOW * 5);
    if (now >= DAWN) { now = DAWN; setPlaying(false); }
    if (ms - textAt > 120) { showText(); textAt = ms; }
  }
  drawDome();
  if ($("trails").checked) {
    // A meteor still crossing only leaves trail up to where its head has reached.
    const ageOf = new Map(live.map((x) => [x.m, x.age]));
    for (let i = next - 1; i >= 0 && meteors[i].t > now - 1800; i--) {
      drawMeteor(meteors[i], ageOf.get(meteors[i]) ?? Infinity, 0.85, false);
    }
  }
  for (const x of live) drawMeteor(x.m, x.age);
  requestAnimationFrame(frame);
}

function setPlaying(on) {
  if (on && now >= DAWN) jump(DUSK);
  playing = on;
  $("play").textContent = on ? "Pause" : "Play";
}

// Timeline: count meteors in 10-minute bins
const bins = new Array((DAWN - DUSK) / 600).fill(0);
for (const m of meteors) bins[Math.min(bins.length - 1, Math.floor((m.t - DUSK) / 600))]++;
const tallest = Math.max(...bins);
for (const n of bins) {
  const bar = document.createElement("i");
  bar.style.height = `${100 * n / tallest}%`;
  $("bars").append(bar);
}
for (const label of ["5 PM", "8:30", "Midnight", "3:30", "7 AM"]) {
  const s = document.createElement("span"); s.textContent = label; $("hours").append(s);
}
Object.assign($("scrub"), { min: DUSK, max: DAWN, step: 60 });
$("scrub").oninput = (e) => jump(Number(e.target.value));
$("play").onclick = () => setPlaying(!playing);
for (const [value, label] of [[1, "Real time"], [60, "60x"], [300, "300x"]]) {
  const b = document.createElement("button");
  b.textContent = label;
  b.setAttribute("aria-pressed", value === speed);
  b.onclick = () => {
    speed = value;
    for (const other of $("speeds").children) other.setAttribute("aria-pressed", other === b);
  };
  $("speeds").append(b);
}

const watcher = new ResizeObserver(resize);
watcher.observe(canvas);
resize();
setPlaying(playing);
jump(now);
requestAnimationFrame(frame);

// Checks space.js: the Moon against known eclipses and phases, Kepler's equation, and that
// recorded orbits really lead to Earth. Run: node test_space.cjs
const assert = require("node:assert"), fs = require("node:fs"), path = require("node:path");
const Space = require("./space.js");

// During a total eclipse the Moon covers the Sun: seen from the Earth's center they are within a degree or so.
for (const time of ["2024-04-08T18:17:00Z", "2026-08-12T17:46:00Z"]) {
  const { moon, sun, lit } = Space.moonAt(Date.parse(time));
  assert(Math.hypot((moon.ra - sun.ra) * Math.cos(sun.dec), moon.dec - sun.dec) < 0.03, "eclipse " + time);
  assert(lit < 0.001, "new moon " + time);
}
assert(Space.moonAt(Date.parse("2025-01-13T22:27:00Z")).lit > 0.995, "full moon");
assert(Math.abs(Space.moonAt(Date.parse("2024-08-12T15:19:00Z")).lit - 0.5) < 0.01, "first quarter");

// Kepler's equation must settle for every shape of orbit, from both sides of the Sun.
for (const ecc of [0, 0.2, 0.9, 0.97, 0.99, 0.999, 0.99999]) {
  for (let i = -500; i <= 500; i++) {
    const mean = i / 500 * 2 * Math.PI, at = Space.eccentric(mean, ecc);
    assert(Math.abs(at - ecc * Math.sin(at) - mean % (2 * Math.PI)) < 1e-9, `ecc ${ecc}, mean ${mean}`);
  }
}

// Orbits recorded on three nights pass where Earth was, and end at the moment of entry.
let checked = 0;
for (const date of ["2023-12-29", "2026-08-12", "2026-12-13"]) {
  const night = JSON.parse(fs.readFileSync(path.join(__dirname, "nights", date + ".json"), "utf8"));
  night.meteors.slice(0, 400).forEach(row => {
    const [axis, ecc, incl, near, , peri, node] = row.slice(20), end = Date.parse(night.start) + row[1] * 1000;
    const closed = [axis, ecc, incl, near, peri, node].every(Number.isFinite) && ecc < 1 && axis > 0;
    const orbit = Space.orbitOf({ axis, ecc, incl, near, peri, node }, end);
    if (!closed) return assert.equal(orbit, null, row[0]);
    if (!orbit) return;                              // too long to date
    assert(orbit.miss < 0.01, row[0] + " misses Earth");
    assert(Math.abs(Space.dateAt(orbit, 1).ms - end) < 1000, row[0] + " ends at entry");
    checked++;
  });
}
assert(checked > 800, "only " + checked + " orbits checked");
console.log(checked, "orbits, the Moon and Kepler's equation OK");

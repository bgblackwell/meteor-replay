// Check hall/picks.json against the recorded nights: every listed track is still there and
// visible, and every number in a title, a measurement or a replay page's story still holds.
// Run it before a release, because the network revises its nights:
//
//   node hall/check.cjs           Needs Node 18 or later and a connection. No dependencies.
//
// If it fails, look at the replay again, then correct picks.json, the story in
// replays/pages.json and the expected numbers below together.
"use strict";
const fs = require("fs"), path = require("path"), vm = require("vm");
const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const picks = JSON.parse(read("hall/picks.json"));

// Per track: brightest magnitude, degrees across the sky, seconds, and seconds after the first.
// Per shower night: visible meteors, the shower's own, and those at least 30° up in the half hour from "start".
const EXPECTED = {
  "simultaneous-pair-2026-07-14": { tracks: [[-3.7, 37.2, 1.08, 0], [-2.5, 37.7, 1.15, 0.06]] },
  "parallel-streaks-2025-11-17": { tracks: [[-4.7, 98.4, 3.77, 0], [-3.9, 71.7, 4.1, 2.69]] },
  "eta-aquariid-trio-2025-05-05": { tracks: [[-4, 59, 1.91, 0], [-2.5, 57.5, 1.85, 0.48], [-1.7, 55.5, 1.64, 0.84]] },
  "longest-meteor-2025-01-09": { tracks: [[-2.4, 123.5, 21.78, 0], [-2.5, 86, 8.65, 9.68], [-1.2, 118.6, 13.02, 12.65], [-0.5, 57.4, 7.02, 12.7], [-2.3, 118, 12.9, 15.99], [-2.1, 87.3, 9.06, 20.71]] },
  "extended-sequence-2025-05-13": { tracks: [[-2.4, 115.4, 17.04, 0], [-2.1, 119.2, 18.59, 2.57], [-2.2, 115.6, 17.12, 11.33]] },
  "farthest-meteor-2024-07-06": { tracks: [[-0.6, 142.9, 9.48, 0], [-1.1, 36.1, 4.52, 1.16], [-0.4, 33.3, 2.2, 1.67]] },
  "sweeping-fireball-2023-12-05": { tracks: [[-9.8, 44.4, 1.57, 0]] },
  "brightest-fireball-2025-12-13": { tracks: [[-10.2, 5.9, 1.13, 0]] },
  "busiest-night-2026-08-12": { shower: "PER", meteors: 7654, matched: 6762, high: 35 },
  "most-intense-shower-2026-12-13": { shower: "GEM", meteors: 5449, matched: 4606, high: 93 },
  "outstanding-shower-2022-05-30": { shower: "TAH", meteors: 791, matched: 565, high: 40 },
};

vm.runInThisContext(read("global-night.js"));
// The site's own code works out each path, so these are the numbers visitors see.
const sky = read("sky.js"), from = sky.indexOf("const HERE ="), to = sky.indexOf("// ---------- 5. The stars");
if (from < 0 || to < from) throw Error("sky.js has changed: find its meteor code again.");

async function visible(pick) {
  const night = pick.observer
    ? await GlobalNight.load({ date: pick.night, ...pick.observer }, { base: "https://data.meteorreplay.com/v1/" })
    : JSON.parse(read(`nights/${pick.night}.json`));
  const page = vm.createContext({ NIGHT: night, previewCity: pick.observer ? -1 : 0, NIGHT_ZONE: "America/Denver", console });
  vm.runInContext(sky.slice(from, to) + ";this.found = meteors", page);
  return page.found;
}

(async () => {
  let failed = 0;
  for (const pick of picks) {
    const meteors = await visible(pick), found = {};
    if (pick.tracks.length) {
      const group = pick.tracks.map(id => meteors.find(m => m.id === id));
      found.tracks = group.map(m => m
        ? [m.best.mag.toFixed(1), m.arc.toFixed(1), m.duration.toFixed(2), (m.t - group[0].t).toFixed(2)].map(Number) : null);
    } else {
      const { shower } = EXPECTED[pick.slug] ?? {};
      const matched = meteors.filter(m => m.shower === shower);
      Object.assign(found, { shower, meteors: meteors.length, matched: matched.length,
        high: matched.filter(m => m.t >= pick.start && m.t < pick.start + 1800 && m.best.altitude >= 30).length });
    }
    const same = JSON.stringify(found) === JSON.stringify(EXPECTED[pick.slug]);
    if (!same) failed++;
    console.log(same ? "OK  " : "DIFF", pick.slug, same ? "" : JSON.stringify(found));
  }
  if (failed) { console.error(`${failed} of ${picks.length} differ from the expected numbers.`); process.exit(1); }
  console.log(`OK: ${picks.length} Hall of Fame picks match the recorded nights`);
})().catch(error => { console.error(error); process.exit(1); });

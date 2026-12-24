/* The time zone at any point on Earth, with no lookup service.

     const zones = await PlaceZones.load("timezones.gz");
     zones.at(35.08, -106.65)      // "America/Denver"

   Borders are good to about 1.7 km. Zones that have agreed since 1970 share one name, so
   Phoenix's covers most of Arizona and names can be of another city in the same zone.
   A zone this browser does not know becomes the nautical one, such as "Etc/GMT+7".
   Made by pipeline/timezones.py. Credit "© OpenStreetMap contributors" (ODbL). */
(function (root) {
"use strict";

function parse(bytes) {
  const line = bytes.indexOf(10), { zones, depth, source } = JSON.parse(new TextDecoder().decode(bytes.subarray(0, line)));
  if (!Array.isArray(zones) || !(depth > 0)) throw Error("Damaged time zone file");
  // Where each one-degree cell's tree begins.
  const starts = new Uint32Array(180 * 360);
  let at = line + 1;
  const skip = () => {
    const n = bytes[at++];
    if (n >= 128) at++;
    else if (!n) for (let i = 0; i < 4; i++) skip();
  };
  for (let i = 0; i < starts.length; i++) { starts[i] = at; skip(); }
  if (at !== bytes.length) throw Error("Damaged time zone file");

  function name(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90) throw RangeError("Invalid position");
    let y = Math.min(90 - lat, 180 - 1e-9), x = ((lon + 180) % 360 + 360) % 360;
    at = starts[Math.floor(y) * 360 + Math.floor(x)];
    y %= 1; x %= 1;
    while (!bytes[at]) {
      at++;
      y *= 2; x *= 2;
      for (let i = 2 * Math.floor(y) + Math.floor(x); i > 0; i--) skip();
      y %= 1; x %= 1;
    }
    return zones[(bytes[at] < 128 ? bytes[at] : (bytes[at] & 127) << 8 | bytes[at + 1]) - 1];
  }
  const nautical = lon => {
    const hours = Math.floor((((lon + 180) % 360 + 360) % 360 - 180) / 15 + 0.5);
    return "Etc/GMT" + (hours ? (hours > 0 ? "-" : "+") + Math.abs(hours) : "");
  };
  return {
    source,
    at(lat, lon) {
      const zone = name(lat, lon);
      try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return zone; } catch { return nautical(lon); }
    },
  };
}

async function load(url, { signal } = {}) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error(url + ": HTTP " + response.status);
  let bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b)
    bytes = new Uint8Array(await new Response(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  return parse(bytes);
}

root.PlaceZones = { load, parse };
})(typeof globalThis === "undefined" ? self : globalThis);

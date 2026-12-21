// One document per observing night. Always use Albuquerque's evening date.
let NIGHT;
const NIGHT_ZONE = "America/Denver";
function validNightKey(key) {
  if (typeof key !== "string" || !/^\d{4}-\d\d-\d\d$/.test(key)) return false;
  const date = new Date(key + "T00:00:00Z");
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === key;
}

function validateNight(data, key) {
  const { start, dusk, dawn, showers, meteors } = data;
  // Local noon is 18:00 or 19:00 UTC during the modern GMN archive.
  const noon = Date.parse(start);
  const localHour = new Intl.DateTimeFormat("en-US", { timeZone: NIGHT_ZONE, hourCycle: "h23",
    hour: "2-digit", minute: "2-digit", second: "2-digit" });
  if (data.date !== key || typeof start !== "string" || !Number.isFinite(noon) ||
      new Date(noon).toISOString().slice(0, 10) !== key || localHour.format(noon) !== "12:00:00" ||
      !Number.isInteger(dusk) || !Number.isInteger(dawn) || dusk % 60 || dawn % 60 ||
      dusk <= 0 || dusk >= 36000 || dawn <= 36000 || dawn > 25 * 3600 ||
      !showers || Array.isArray(showers) || typeof showers !== "object" ||
      !Object.entries(showers).every(([code, name]) => /^[A-Za-z0-9]{1,12}$/.test(code) &&
        typeof name === "string" && name.trim()) || !Array.isArray(meteors))
    throw Error("Invalid night metadata");

  const ids = new Set();
  let previous = dusk;
  for (const row of meteors) {
    if (!Array.isArray(row) || row.length !== 28 || typeof row[0] !== "string" ||
        !row[0].trim() || ids.has(row[0]) || !Number.isFinite(row[1]) ||
        row[1] < previous || row[1] >= dawn || typeof row[2] !== "string" ||
        !/^[A-Za-z0-9]{0,12}$/.test(row[2]) || !row.slice(3, 12).every(Number.isFinite) ||
        Math.abs(row[3]) > 90 || Math.abs(row[6]) > 90 || Math.abs(row[4]) > 180 ||
        Math.abs(row[7]) > 180 || row[5] < 0 || row[8] < 0 || row[9] <= 0)
      throw Error("Invalid or unordered meteor data");
    ids.add(row[0]);
    previous = row[1];
    // Optional measurements cannot prevent an otherwise valid trajectory playing.
    for (let i = 12; i < row.length; i++) {
      if (i === 17) {
        if (typeof row[i] !== "string") row[i] = "";
      } else if (!Number.isFinite(row[i])) row[i] = null;
    }
  }
}

(async function loadNight() {
  const status = document.getElementById("night-status");
  const keys = new URLSearchParams(location.search).getAll("night");
  const key = keys[0] ?? "2026-12-13";
  const fail = message => { status.textContent = message; };
  if (keys.length > 1 || !validNightKey(key))
    return fail("Invalid night. Use an evening date in YYYY-MM-DD format.");
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: NIGHT_ZONE }).format(new Date());
  const year = key.slice(0, 4);
  const unavailable = key >= today ? "Recordings not yet available for " + key + "." :
    "The night of " + key + " isn’t included in this preview.";
  const error = "Couldn’t load the night of " + key + ". Check your connection and refresh the page.";
  async function read(name) {
    const response = await fetch("nights/" + name + ".json");
    if (!response.ok) throw Error(response.status);
    return response.json();
  }
  try {
    const years = await read("years");
    if (!Array.isArray(years) || !years.every(y => typeof y === "string" && /^\d{4}$/.test(y)))
      throw Error("Invalid year list");
    if (!years.includes(year)) return fail(unavailable);
    const dates = await read(year);
    if (!Array.isArray(dates) || !dates.every(d => validNightKey(d) && d.startsWith(year + "-")))
      throw Error("Invalid night index");
    if (!dates.includes(key)) return fail(unavailable);
    const data = await read(key);
    validateNight(data, key);
    NIGHT = data;
    const viewer = document.createElement("script");
    viewer.src = document.getElementById("viewer-source").dataset.src;
    viewer.onerror = () => fail(error);
    document.body.append(viewer);
  } catch { fail(error); }
})();

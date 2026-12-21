// Stage A. A document navigation resets playback, selection and the animation loop.
let NIGHT;
(async function loadNight() {
  const status = document.getElementById("night-status");
  const key = new URLSearchParams(location.search).get("night") ?? "2026-12-13";
  const fail = message => { status.textContent = message; };
  const date = new Date(key + "T00:00:00Z");
  if (!/^\d{4}-\d\d-\d\d$/.test(key) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== key)
    return fail("Invalid night. Use an evening date in YYYY-MM-DD format.");
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Denver" }).format(new Date());
  const unavailable = key >= today ? "Recordings not yet available for " + key + "."
    : "The night of " + key + " isn’t included in this preview.";
  const year = key.slice(0, 4);
  if (year !== "2026") return fail(unavailable);
  const error = "Couldn’t load the night of " + key + ". Check your connection and refresh the page.";
  async function read(name) {
    const response = await fetch("nights/" + name + ".json");
    if (!response.ok) throw Error(response.status);
    return response.json();
  }
  try {
    const dates = await read(year);
    if (!Array.isArray(dates)) throw Error("Invalid night index");
    if (!dates.includes(key)) return fail(unavailable);
    const data = await read(key);
    if (data.date !== key || !Number.isFinite(Date.parse(data.start)) ||
        !Number.isFinite(data.dusk) || !Number.isFinite(data.dawn) ||
        data.dawn <= data.dusk || data.dawn - data.dusk > 86400 ||
        !data.showers || !Array.isArray(data.meteors)) throw Error("Invalid night data");
    if (data.meteors.some(row => !Array.isArray(row) || row.length !== 28 ||
        typeof row[0] !== "string" || typeof row[2] !== "string" ||
        !Number.isFinite(row[1]) || !row.slice(3, 12).every(Number.isFinite) || row[9] <= 0))
      throw Error("Invalid trajectory");
    NIGHT = data;
    const viewer = document.createElement("script");
    viewer.src = document.getElementById("viewer-source").dataset.src;
    viewer.onerror = () => fail(error);
    document.body.append(viewer);
  } catch { fail(error); }
})();

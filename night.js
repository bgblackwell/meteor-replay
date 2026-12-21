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
    checkDates(dates, year);
    if (!dates.includes(key)) return fail(unavailable);
    const data = await read(key);
    validateNight(data, key);
    NIGHT = data;
    setupCalendar(years, dates, read);
    const viewer = document.createElement("script");
    viewer.src = document.getElementById("viewer-source").dataset.src;
    viewer.onerror = () => fail(error);
    document.body.append(viewer);
  } catch { fail(error); }
})();

// Peak viewing evenings in Albuquerque, not a claim of camera coverage.
// Sky & Telescope's North American predawn dates, shifted to the prior evening:
// https://skyandtelescope.org/astronomy-news/the-best-meteor-showers-in-2026/
// Perseids follow the IMO 2026 calendar (Aug 13 UTC). Keep predictions year-specific.
const calendarEvents = {
  "2026-01-03": ["Quadrantids", "peak"],
  "2026-04-21": ["Lyrids", "peak"],
  "2026-05-03": ["Eta Aquariids", "peak"],
  "2026-08-12": ["Perseids", "peak"],
  "2026-10-20": ["Orionids", "peak"],
  "2026-10-21": ["Orionids", "peak"],
  "2026-11-16": ["Leonids", "peak"],
  "2026-11-17": ["Leonids", "peak"],
  "2026-12-09": ["3.36-second fireball", "fire"],
  "2026-12-13": ["Geminids", "peak"],
  "2026-12-15": ["Fireball over Albuquerque", "fire"],
  "2026-12-21": ["Ursids", "peak"]
};

function setupCalendar(years, initialDates, read) {
  const el = id => document.getElementById(id);
  const dialog = el("archive"), y = el("choose-year"), m = el("choose-month"), d = el("choose-day");
  const current = NIGHT.date, cache = new Map([[current.slice(0, 4), initialDates]]);
  const sorted = [...years].sort();
  const months = Array.from({length:12}, (_, i) =>
    new Date(2026, i, 1).toLocaleString("en-US", {month:"short"}));
  sorted.forEach(year => y.add(new Option(year, year)));
  months.forEach((name, i) => m.add(new Option(name, String(i + 1).padStart(2, "0"))));
  let featured = false, revision = 0;
  const format = key => months[Number(key.slice(5, 7)) - 1] + " " + Number(key.slice(8));
  const mark = type => type === "peak" ? "✦" : type === "fire" ? "☄" : "●";
  const go = key => {
    dialog.close();
    if (key === current) return;
    const url = new URL(location.href);
    url.searchParams.set("night", key);
    location.assign(url);
  };
  async function index(year) {
    if (!cache.has(year)) {
      const dates = await read(year);
      checkDates(dates, year);
      cache.set(year, dates);
    }
    return cache.get(year);
  }
  const grid = el("month-grid"), list = el("night-list");
  function shift(n) {
    const i = sorted.indexOf(y.value) * 12 + m.selectedIndex + n;
    y.value = sorted[Math.floor(i / 12)];
    m.selectedIndex = i % 12;
    render();
  }
  async function render() {
    const token = ++revision, prefix = y.value + "-" + m.value + "-";
    el("calendar-pane").hidden = featured;
    el("calendar-mode").setAttribute("aria-pressed", String(!featured));
    el("featured-mode").setAttribute("aria-pressed", String(featured));
    el("month-back").disabled = y.selectedIndex === 0 && m.selectedIndex === 0;
    el("month-next").disabled = y.selectedIndex === sorted.length - 1 && m.selectedIndex === 11;
    grid.replaceChildren(); list.textContent = "Loading nights…";
    d.replaceChildren(new Option("Day", "")); d.disabled = true;
    let dates;
    try {
      dates = await index(featured ? "2026" : y.value);
    } catch {
      if (token !== revision) return;
      list.textContent = "Couldn’t load nights. ";
      const retry = document.createElement("button");
      retry.textContent = "Retry"; retry.onclick = render; list.append(retry);
      return;
    }
    if (token !== revision) return;
    list.replaceChildren();
    const available = new Set(dates);
    if (!featured) {
      const start = new Date(prefix + "01T00:00:00Z");
      const length = new Date(Date.UTC(+y.value, +m.value, 0)).getUTCDate();
      for (const name of ["Su","Mo","Tu","We","Th","Fr","Sa"]) {
        const label = document.createElement("span"); label.textContent = name; grid.append(label);
      }
      for (let i = 0; i < start.getUTCDay(); i++) grid.append(document.createElement("span"));
      for (let i = 1; i <= length; i++) {
        const key = prefix + String(i).padStart(2, "0"), event = calendarEvents[key];
        const b = document.createElement("button");
        b.textContent = i; b.disabled = !available.has(key);
        if (!b.disabled) {
          b.onclick = () => go(key);
          d.add(new Option(String(i), key)); d.disabled = false;
          if (key === current) { b.setAttribute("aria-current", "date"); d.value = key; }
        }
        if (event) {
          const symbol = document.createElement("i");
          symbol.className = event[1]; symbol.textContent = mark(event[1]);
          b.append(symbol);
        }
        b.setAttribute("aria-label", [format(key), y.value, event?.[0],
          b.disabled ? "No replay" : "Watch replay"].filter(Boolean).join(", "));
        grid.append(b);
      }
    }
    for (const [key, [name, type]] of Object.entries(calendarEvents)) {
      const playable = available.has(key);
      if (featured ? !playable : !key.startsWith(prefix)) continue;
      const row = document.createElement(playable ? "button" : "div");
      row.className = "archive-event";
      const title = type === "peak" ? name + " peak" : name;
      for (const text of [format(key), title, playable ? key === current ? "Viewing" : "›" : "No replay"]) {
        const span = document.createElement("span"); span.textContent = text; row.append(span);
      }
      const marker = document.createElement("i");
      marker.textContent = mark(type);
      row.children[1].replaceChildren(marker, title);
      row.classList.toggle("viewing", key === current);
      if (playable) row.onclick = () => go(key);
      list.append(row);
    }
    if (!featured && d.disabled) {
      const note = document.createElement("p");
      note.textContent = "No replays in this preview for " + months[m.selectedIndex] + " " + y.value;
      list.prepend(note);
    }
  }
  el("choose-night").onclick = () => {
    y.value = current.slice(0,4); m.value = current.slice(5,7);
    featured = false; render(); dialog.showModal(); dialog.scrollTop = 0;
  };
  el("archive-close").onclick = () => dialog.close();
  dialog.onclose = () => { revision++; el("choose-night").focus({preventScroll:true}); };
  dialog.onkeydown = e => e.stopPropagation();
  el("month-back").onclick = () => shift(-1);
  el("month-next").onclick = () => shift(1);
  y.onchange = m.onchange = render;
  d.onchange = () => { if (d.value) go(d.value); };
  el("calendar-mode").onclick = () => { featured = false; render(); };
  el("featured-mode").onclick = () => { featured = true; render(); };
}

function checkDates(dates, year) {
  if (!Array.isArray(dates) || !dates.every(d => validNightKey(d) && d.startsWith(year + "-")))
    throw Error("Invalid night index");
}

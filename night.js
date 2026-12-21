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
  async function read(name, signal) {
    const response = await fetch("nights/" + name + ".json", {signal});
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
  "2026-12-09": ["Fireball", "fire", -5.0, "10:56:44 PM"],
  "2026-12-13": ["Geminids", "peak"],
  "2026-12-15": ["Fireball", "fire", -6.4, "2:02:03 AM"],
  "2026-12-21": ["Ursids", "peak"]
};

function setupCalendar(years, initialDates, read) {
  const el = id => document.getElementById(id);
  const dialog = el("archive"), year = el("choose-year"), month = el("choose-month");
  const grid = el("month-grid"), list = el("night-list"), options = el("date-options");
  const current = NIGHT.date, cache = new Map([[current.slice(0, 4), initialDates]]);
  const sorted = [...years].sort();
  const months = Array.from({length:12}, (_, i) =>
    new Date(2026, i, 1).toLocaleString("en-US", {month:"long"}));
  const format = key => months[Number(key.slice(5, 7)) - 1].slice(0, 3) + " " + Number(key.slice(8));
  const mark = type => type === "peak" ? "✦" : "☄";
  const eventLabel = ([name, type, magnitude, time]) => type === "fire"
    ? "☄ Fireball (" + signed(magnitude) + " mag) at " + time : "✦ " + name + " peak";
  const summaries = new Map();
  let selectedDate, monthKey, featured, revision = 0, pending;
  const go = key => {
    dialog.close();
    if (key === current) return;
    const url = new URL(location.href);
    url.searchParams.set("night", key);
    location.assign(url);
  };
  async function index(yr) {
    if (!cache.has(yr)) {
      const dates = await read(yr);
      checkDates(dates, yr);
      cache.set(yr, dates);
    }
    return cache.get(yr);
  }
  function hideOptions() {
    options.hidden = true;
    year.setAttribute("aria-expanded", "false");
    month.setAttribute("aria-expanded", "false");
    grid.hidden = false;
    el("calendar-key").hidden = false;
  }
  function choose(field) {
    const open = field.getAttribute("aria-expanded") !== "true";
    hideOptions();
    if (!open) return;
    grid.hidden = true;
    el("calendar-key").hidden = true;
    options.hidden = false;
    field.setAttribute("aria-expanded", "true");
    const y = monthKey.slice(0,4), m = monthKey.slice(5);
    options.replaceChildren();
    (field === year ? sorted : months).forEach((name, i) => {
      const button = document.createElement("button");
      button.textContent = name;
      const key = field === year ? name + "-" + m : y + "-" + String(i+1).padStart(2,"0");
      button.setAttribute("aria-pressed", String(monthKey === key));
      button.onclick = () => { monthKey = key; render(); field.focus({preventScroll:true}); };
      options.append(button);
    });
  }
  function shift(n) {
    const i = sorted.indexOf(monthKey.slice(0,4)) * 12 + Number(monthKey.slice(5)) - 1 + n;
    monthKey = sorted[Math.floor(i / 12)] + "-" + String(i % 12 + 1).padStart(2, "0");
    render();
  }
  function monthSummary(dates) {
    pending?.abort();
    selectedDate = null;
    for (const b of grid.querySelectorAll("[data-key]")) b.setAttribute("aria-pressed", "false");
    const keys = dates.filter(key => key.startsWith(monthKey + "-")).sort();
    const peaks = [...new Set(Object.entries(calendarEvents)
      .filter(([key, event]) => key.startsWith(monthKey + "-") && event[1] === "peak")
      .map(([, event]) => event[0]))];
    const title = document.createElement("h3"), info = document.createElement("p");
    title.textContent = month.textContent + " " + year.textContent;
    info.textContent = keys.length ? keys.length + (keys.length === 1 ? " replay available" : " replays available")
      : "No replays available this month";
    list.replaceChildren(title, info);
    if (peaks.length) {
      const line = document.createElement("div");
      line.className = "night-highlight";
      line.textContent = (peaks.length === 1 ? "✦ Shower peak · " : "✦ Shower peaks · ") + peaks.join(" & ");
      list.append(line);
    }
    const action = document.createElement("button");
    action.id = "month-preview";
    const first = keys.find(key => key !== current) || keys[0];
    action.textContent = first ? "Preview " + format(first) : "Browse featured nights";
    action.onclick = () => {
      if (first) preview(first, true);
      else { featured = true; render(); }
    };
    list.append(action);
  }
  function preview(key, playable) {
    pending?.abort();
    selectedDate = key;
    for (const b of grid.querySelectorAll("[data-key]")) {
      b.setAttribute("aria-pressed", String(b.dataset.key === key));
    }
    const event = calendarEvents[key];
    const date = new Date(key + "T12:00:00Z");
    const title = document.createElement("h3"), details = document.createElement("p");
    title.textContent = nightText(+date, +date + 86400000, "UTC");
    list.replaceChildren(title);
    if (event) {
      const highlight = document.createElement("div");
      highlight.className = "night-highlight";
      highlight.textContent = eventLabel(event);
      list.append(highlight);
    }
    list.append(details);
    if (!playable) {
      details.textContent = "No replay available for this night";
      return;
    }
    const action = document.createElement("button");
    action.id = "watch-night";
    action.textContent = key === current ? "Return to replay" : "Watch this night";
    action.onclick = () => go(key);
    list.append(action);
    const show = count => {
      details.textContent = count.toLocaleString("en-US") + (count === 1 ? " recorded meteor" : " recorded meteors");
    };
    if (key === current) return show(meteors.length);
    if (summaries.has(key)) return show(summaries.get(key));
    details.textContent = "Loading meteor count…";
    const controller = pending = new AbortController();
    const {signal} = controller;
    // Debounce rapid date changes. Keep counts only, never a second sky in memory.
    const timer = setTimeout(async () => {
      try {
        const data = await read(key, signal);
        if (signal.aborted) return;
        validateNight(data, key);
        let count = 0;
        for (let i = 0; i < data.meteors.length; i++) {
          if (visiblePath(data.meteors[i], true)) count++;
          if (i % 400 === 399) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            if (signal.aborted) return;
          }
        }
        summaries.set(key, count);
        show(count);
      } catch {
        if (signal.aborted) return;
        details.textContent = "Couldn’t load this night";
        action.textContent = "Retry";
        action.onclick = () => preview(key, true);
      }
    }, 120);
    signal.addEventListener("abort", () => clearTimeout(timer), {once:true});
  }
  async function render() {
    pending?.abort();
    hideOptions();
    const token = ++revision, prefix = monthKey + "-", yr = monthKey.slice(0,4);
    year.textContent = yr;
    month.textContent = months[Number(monthKey.slice(5)) - 1];
    el("calendar-pane").hidden = featured;
    el("calendar-mode").setAttribute("aria-pressed", String(!featured));
    el("featured-mode").setAttribute("aria-pressed", String(featured));
    el("month-back").disabled = monthKey === sorted[0] + "-01";
    el("month-next").disabled = monthKey === sorted[sorted.length - 1] + "-12";
    grid.replaceChildren(); list.textContent = "Loading nights…";
    let dates;
    try {
      dates = await index(featured ? "2026" : yr);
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
      const length = new Date(Date.UTC(+yr, +monthKey.slice(5), 0)).getUTCDate();
      for (const name of ["Su","Mo","Tu","We","Th","Fr","Sa"]) {
        const label = document.createElement("span"); label.textContent = name; grid.append(label);
      }
      for (let i = 0; i < start.getUTCDay(); i++) grid.append(document.createElement("span"));
      for (let i = 1; i <= length; i++) {
        const key = prefix + String(i).padStart(2, "0"), event = calendarEvents[key];
        const b = document.createElement("button"), playable = available.has(key);
        b.textContent = i; b.disabled = !playable && !event;
        if (!b.disabled) {
          b.dataset.key = key;
          b.classList.toggle("playable", playable);
          b.onclick = () => {
            if (selectedDate === key) monthSummary(dates);
            else preview(key, playable);
          };
        }
        if (event) {
          const symbol = document.createElement("i");
          symbol.textContent = mark(event[1]);
          b.append(symbol);
        }
        b.setAttribute("aria-label", [format(key), yr, event && eventLabel(event),
          playable ? "Preview replay" : "No replay"].filter(Boolean).join(", "));
        grid.append(b);
      }
      if (selectedDate?.startsWith(prefix)) preview(selectedDate, available.has(selectedDate));
      else monthSummary(dates);
      return;
    }
    for (const [key, event] of Object.entries(calendarEvents)) {
      if (!available.has(key)) continue;
      const row = document.createElement("button");
      row.className = "archive-event";
      for (const text of [format(key), eventLabel(event), key === current ? "Viewing" : "›"]) {
        const span = document.createElement("span"); span.textContent = text; row.append(span);
      }
      row.classList.toggle("viewing", key === current);
      row.onclick = () => {
        selectedDate = key; monthKey = key.slice(0,7); featured = false;
        render().then(() => el("watch-night")?.focus({preventScroll:true}));
      };
      list.append(row);
    }
  }
  el("choose-night").onclick = () => {
    selectedDate = current; monthKey = current.slice(0,7);
    featured = false; render(); dialog.showModal(); dialog.scrollTop = 0;
  };
  el("archive-close").onclick = () => dialog.close();
  dialog.onclose = () => { pending?.abort(); revision++; el("choose-night").focus({preventScroll:true}); };
  dialog.onkeydown = e => {
    e.stopPropagation();
    if (e.key === "Escape" && !options.hidden) {
      e.preventDefault();
      const trigger = year.getAttribute("aria-expanded") === "true" ? year : month;
      hideOptions(); trigger.focus();
    }
  };
  el("month-back").onclick = () => shift(-1);
  el("month-next").onclick = () => shift(1);
  year.onclick = () => choose(year);
  month.onclick = () => choose(month);
  el("calendar-mode").onclick = () => { featured = false; render(); };
  el("featured-mode").onclick = () => { featured = true; render(); };
}

function checkDates(dates, year) {
  if (!Array.isArray(dates) || !dates.every(d => validNightKey(d) && d.startsWith(year + "-")))
    throw Error("Invalid night index");
}

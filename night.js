// Albuquerque's nights are in nights/. Other places come from the worldwide archive (locations/).
let previewCity = 0;
let world, selectedSite, worldRequest;
// Pass this script's ?v= on, so a new release never mixes with cached older files.
const STAMP = new URL(document.currentScript.src).search;
const loadWorld = () => worldRequest ??= import("./locations/world.js" + STAMP).then(module => world = module)
  .catch(error => { worldRequest = null; throw error; });
// Only the part after # differs between two places on one date, so the browser keeps the page.
addEventListener("hashchange", e => {
  const place = /#(city|point)=/;
  if (place.test(e.oldURL) || place.test(e.newURL)) location.reload();
});

function enableLocations(key, calendar) {
  const dialog = document.createElement("dialog");
  dialog.id = "skyspot";
  dialog.setAttribute("aria-label", "Choose a location");
  document.body.append(dialog);
  const place = document.getElementById("place");
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.id = "place";
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-controls", dialog.id);
  trigger.textContent = NIGHT.observer?.name || place.textContent;
  place.replaceWith(trigger);
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "locations/picker.css" + STAMP;
  document.head.append(css);
  let open, loading = false;
  async function show(calendarOnly = false) {
    if (loading) return;
    loading = true;
    try {
      await loadWorld();
      open ??= await (await import("./locations/picker.js" + STAMP)).mount(dialog, key, previewCity, selectedSite, calendar, countVisible);
      open(calendarOnly);
    } catch (err) {
      console.error(err);
      dialog.textContent = "Couldn’t load the map. ";
      const close = document.createElement("button");
      close.textContent = "Close";
      close.onclick = () => dialog.close();
      dialog.append(close);
      dialog.showModal();
    } finally { loading = false; }
  }
  trigger.onclick = () => { window.replayMetric?.("map_opened"); show(); };
  // The existing calendar indexes and featured picks are Albuquerque-only.
  if (previewCity) {
    const date = document.getElementById("choose-night");
    date.setAttribute("aria-controls", dialog.id);
    date.onclick = () => show(true);
  }
}

let NIGHT, NIGHT_PEAKS;
// Night files change with each release. Reuse this script's ?v= so browsers fetch fresh data.
const DATA_VERSION = new URL(document.currentScript.src).searchParams.get("v") || "";
let NIGHT_ZONE = "America/Denver";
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
      new Intl.DateTimeFormat("sv-SE", {timeZone: NIGHT_ZONE}).format(noon) !== key || localHour.format(noon) !== "12:00:00" ||
      !Number.isInteger(dusk) || !Number.isInteger(dawn) || dusk % 60 || dawn % 60 ||
      dusk <= 0 || dusk >= dawn || dawn > 25 * 3600 ||
      (!data.observer && (dusk >= 36000 || dawn <= 36000)) ||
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
  const params = new URLSearchParams(location.search);
  const keys = params.getAll("night"), asked = params.getAll("replay");
  let today = new Intl.DateTimeFormat("sv-SE", { timeZone: NIGHT_ZONE }).format(new Date());
  const error = "Check your connection and try again.";
  const files = new Map();
  let calendar, years;
  // Keep in step with the early requests in index.html. Albuquerque doesn't wait for the
  // worldwide code, so it still plays when that can't load.
  let placeAsked = params.has("city") || /^#(city|point)=/.test(location.hash);
  try { placeAsked ||= !keys.length && !!localStorage.getItem("replay-location"); } catch {}
  // A Hall of Fame replay names its own night and place, and never the saved one.
  if (asked.length) placeAsked = false;
  function fail(message, title = "We couldn’t load the replay", retry = true) {
    window.replayMetric?.("night_load_failed");
    status.hidden = false;
    status.className = "night-error";
    const heading = document.createElement("h1"), detail = document.createElement("p");
    heading.textContent = title;
    detail.textContent = message;
    status.replaceChildren(heading,detail);
    function action(label, run) {
      const button = document.createElement("button");
      button.textContent = label;
      button.onclick = run;
      status.append(button);
      return button;
    }
    if (retry) action("Try again", typeof retry === "function" ? retry : () => location.reload());
    const choose = action("Choose a night", async () => {
      choose.disabled = true;
      try {
        await resolvePlace();
        years ??= await read("years");
        const latest = await newest(years,read,previewCity && selectedSite);
        calendar ??= setupCalendar(years, await read(years.slice().sort().at(-1)), read, latest);
        if (previewCity) {
          document.getElementById("month-grid").setAttribute("aria-label","Nights near " + selectedSite[0]);
          calendar(latest, Promise.resolve([null,await world.peakCalendar(selectedSite)]),
            selectedSite[0], null, date => navigate(date), selectedSite);
        } else document.getElementById("choose-night").click();
      } catch {
        detail.textContent = "We couldn’t open the calendar. Check your connection and try again.";
      } finally { choose.disabled = false; }
    });
    choose.id = "choose-another";
    // Albuquerque's nights come from this site, so they play even when the worldwide archive can't be reached.
    if (placeAsked || previewCity) action("Open Albuquerque", () => location.assign("?night=2026-12-13"));
  }
  let pick;
  if (asked.length) {
    try { pick = (await readPicks()).find(p => p.slug === asked[0]); }
    catch { return fail(error); }
    if (!pick || asked.length > 1) return fail("Choose a night, or look in Explore.", "We couldn’t find that replay", false);
    window.hallPick = pick;
    if (pick.observer) {
      const { name, lat, lon, heightKm, timeZone } = pick.observer;
      previewCity = -1;
      selectedSite = [name, lat, lon, heightKm, "", timeZone];
    }
  }
  const key = pick?.night ?? keys[0] ?? "2026-12-13";
  if (keys.length > 1 || !validNightKey(key))
    return fail("Pick a date from the calendar.", "Check the date in this link", false);
  const year = key.slice(0, 4);
  const missing = () => {
    if (key > today) return fail("Replays are available after the night ends.", "That night is still ahead", false);
    if (key === today) return fail("Try again later or choose an earlier night.", "Recordings aren’t ready yet");
    // The newest evenings take a day or two to reach the archive.
    if (Date.parse(today) - Date.parse(key) <= 2 * 86400000)
      return fail("Try again later or choose an earlier night.", "This night is still processing");
    return fail("Choose another date to explore this location.", "No replay for " + key, false);
  };
  // The catalog script runs first. Without it sky.js cannot initialize.
  if (typeof STARS === "undefined" || typeof CONSTELLATIONS === "undefined" || typeof Space === "undefined")
    return fail(error, "We couldn’t load the star map");
  async function read(name, signal) {
    if (files.has(name)) return files.get(name);
    // index.html has already requested the opening files. Each copy can be read once.
    const early = window.earlyFiles?.[name];
    if (early) delete window.earlyFiles[name];
    const response = await (early ?? fetch("nights/" + name + ".json?v=" + encodeURIComponent(DATA_VERSION), {signal}));
    if (!response.ok) throw Error(response.status);
    const json = await response.json();
    if (/^\d{4}$/.test(name)) files.set(name,json);
    return json;
  }
  async function resolvePlace() {
    if (placeAsked && !selectedSite) {
      await loadWorld();
      ({id:previewCity, site:selectedSite} = await world.initial());
    }
  }
  try {
    await resolvePlace();
    if (pick?.observer) await loadWorld();
    if (previewCity) today = new Intl.DateTimeFormat("sv-SE", {timeZone:await world.zoneFor(selectedSite)}).format(new Date());
    if (key > today || key < "2018-12-09") return missing();
    // Another place's night doesn't need the Albuquerque indexes, so start it alongside them.
    const placeNight = previewCity ? world.load(key, selectedSite) : null;
    placeNight?.catch(() => {});  // reported below, after the date checks
    years = await read("years");
    if (!Array.isArray(years) || !years.every(y => typeof y === "string" && /^\d{4}$/.test(y)))
      throw Error("Invalid year list");
    // Worldwide nights can start a new year before Albuquerque has one.
    const listed = years.includes(year);
    const yearIndex = listed ? await read(year) : {nights:{}, peaks:{}};
    checkIndex(yearIndex, year);
    const nights = yearIndex.nights;
    if (!previewCity && !Object.hasOwn(nights,key) && key < today) {
      await (await loadWorld()).datesReady();
      if (world.dates.includes(key)) selectedSite = (await world.catalogReady())[0];
    }
    if (!previewCity && !selectedSite && !Object.hasOwn(nights, key)) {
      return missing();
    }
    if (previewCity) status.textContent = "Preparing this sky…";
    const data = previewCity ? await placeNight :
      selectedSite && !Object.hasOwn(nights,key) ? await world.load(key, selectedSite) : await read(key);
    if (previewCity) NIGHT_ZONE = data.observer.timeZone;
    validateNight(data, key);
    NIGHT = data;
    NIGHT_PEAKS = previewCity ? (await world.peakCalendar(selectedSite))(year) : yearIndex.peaks;

    function loadViewer(attempt = 0) {
      const viewer = document.createElement("script");
      const src = new URL(document.getElementById("viewer-source").dataset.src, location.href);
      // WebKit can reuse a failed preload across reloads. Retry just that request.
      if (attempt) src.searchParams.set("retry", String(attempt));
      viewer.src = src;
      viewer.onload = () => {
        calendar = setupCalendar(years, yearIndex, read);
        enableLocations(key, calendar);
      };
      viewer.onerror = () => {
        viewer.remove();
        NIGHT = null;
        fail(error, "We couldn’t load the sky", () => {
          status.textContent = "Loading the night sky…";
          NIGHT = data;
          loadViewer(attempt + 1);
        });
      };
      document.body.append(viewer);
    }
    loadViewer();
  } catch (err) {
    if (err.code === "NO_SUNSET")
      return fail("There’s no sunset and sunrise pair here on this date. Choose another night.", "No overnight replay here", false);
    if (err.code === "NOT_SETTLED")
      return fail("Try again later or choose an earlier night.", "This night is still processing");
    if (err.code === "NOT_BUILT") return missing();
    fail(error);
  }
})();

// The observing night as dates in the place's own time zone: "December 13–14, 2026",
// "January 31–February 1, 2026", "December 31, 2026–January 1, 2027", or one date.
function nightText(fromMs, toMs, timeZone, month = "long") {
  const parts = (ms) => Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month, day: "numeric" })
    .formatToParts(ms).map((p) => [p.type, p.value]));
  const a = parts(fromMs), b = parts(toMs);
  if (a.year !== b.year) return `${a.month} ${a.day}, ${a.year}–${b.month} ${b.day}, ${b.year}`;
  if (a.month !== b.month) return `${a.month} ${a.day}–${b.month} ${b.day}, ${b.year}`;
  if (a.day !== b.day) return `${a.month} ${a.day}–${b.day}, ${b.year}`;
  return `${a.month} ${a.day}, ${a.year}`;
}
// Keep a night's date on one line. Shrink it a little if that is enough, otherwise use short
// month names, and shrink those as far as they need. box is the element whose width it must fit,
// and beside is what else sits on the line.
function fitNight(label, box, beside, ...night) {
  const write = month => {
    // The range dash gets its own span so it can have a little room on each side.
    const [a, b] = nightText(...night, month).split("–");
    label.replaceChildren(a, ...(b === undefined ? [] : [Object.assign(document.createElement("span"), { className: "dash", textContent: "–" }), b]));
  };
  let fitted;
  const fit = () => {
    const room = box.clientWidth - beside;
    if (room <= 0 || room === fitted) return;
    fitted = room;
    label.style.whiteSpace = "nowrap";
    for (const [month, least] of [["long", .82], ["short", 0]]) {
      write(month);
      label.style.fontSize = "";
      const all = document.createRange();
      all.selectNodeContents(label);
      const scale = (room - 1) / all.getBoundingClientRect().width;
      if (scale < least) continue;
      if (scale < 1) label.style.fontSize = parseFloat(getComputedStyle(label).fontSize) * scale + "px";
      break;
    }
  };
  write("long");
  fit();
  new ResizeObserver(() => setTimeout(fit)).observe(box);
}
const num = (n, places = 0) => n.toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places }).replace("-", "−");
const signed = (v, places = 1) => (v > 0 ? "+" : "") + num(v, places);   // num already writes "−"

function navigate(key) {
  const url = new URL(location.href);
  url.searchParams.set("night", key);
  url.searchParams.delete("meteor");
  if (url.searchParams.has("replay")) {
    url.searchParams.delete("replay");
    if (previewCity) url.hash = world.token(previewCity, selectedSite);
  }
  location.assign(url);
}

async function newest(years, read, site) {
  if (site) return world.latest(site);
  for (const year of years.slice().sort().reverse()) {
    const index = await read(year);
    checkIndex(index,year);
    const key = Object.keys(index.nights).sort().at(-1);
    if (key) return key;
  }
  throw Error("Empty archive");
}

// Shower peaks and fireball markers come from each year's index (trim.py SHOWER_PEAKS and
// FIREBALL). One marker per evening: a shower peak wins over a fireball.
// The Featured tab lists the dates in nights/featured.json.
function eventsOf(index) {
  const out = {};
  for (const [key, n] of Object.entries(index.nights))
    if (n.fireball) out[key] = ["Fireball", "fire", n.brightest, n.fireball];
  for (const [key, name] of Object.entries(index.peaks)) out[key] = [name, "peak"];
  return out;
}

function setupCalendar(years, initialIndex, read, fallback) {
  const el = id => document.getElementById(id);
  const dialog = el("archive"), year = el("choose-year"), month = el("choose-month");
  const grid = el("month-grid"), list = el("night-list"), options = el("date-options");
  const current = NIGHT?.date, opening = current || fallback;
  // A successful script retry can replace a recovery-only calendar.
  el("latest-night")?.remove();
  const latest = document.createElement("button");
  latest.id = "latest-night";
  latest.type = "button";
  latest.textContent = "Latest night";
  const compact = matchMedia("(max-height: 700px)");
  function positionLatest() {
    if (onMapDate || compact.matches) {
      if (latest.previousElementSibling !== dialog.querySelector(".archive-switch"))
        dialog.querySelector(".archive-switch").after(latest);
    } else if (latest.parentNode !== el("calendar-pane")) el("calendar-pane").append(latest);
    latest.textContent = onMapDate || compact.matches ? "Latest" : "Latest night";
    if (latest.dataset.date && !onMapDate && !compact.matches) {
      const date = document.createElement("span");
      date.textContent = format(latest.dataset.date) + ", " + latest.dataset.date.slice(0,4) + " ›";
      latest.append(date);
    }
  }

  latest.onclick = async () => {
    const token = revision;
    try {
      const date = latest.dataset.date || await newest(ownYears,read,onMapDate && mapSite);
      if (token !== revision) return;
      selectedDate = date;
      monthKey = date.slice(0,7);
      featured = false;
      dialog.scrollTop = 0;
      render();
    } catch {
      if (token === revision) list.textContent = "Couldn’t check the latest night. Try again.";
    }
  };
  let sorted = [...years].sort();
  const ownYears = sorted;
  // The first GMN monthly file is December 2018 (GMN_START in trim.py).
  const firstMonth = sorted[0] === "2018" ? "2018-12" : sorted[0] + "-01";
  const months = Array.from({length:12}, (_, i) =>
    new Date(2026, i, 1).toLocaleString("en-US", {month:"long"}));
  const format = key => months[Number(key.slice(5, 7)) - 1].slice(0, 3) + " " + Number(key.slice(8));
  // Fixed vector artwork avoids platform-specific emoji size and color.
  function marker(type) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("event-icon");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("d", type === "peak"
      ? "M8 0Q8.9 7.1 16 8Q8.9 8.9 8 16Q7.1 8.9 0 8Q7.1 7.1 8 0"
      : "M7 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5.6 12a1.6 1.6 0 1 0-3.2 0 1.6 1.6 0 1 0 3.2 0M6 8l7-7 1 1-7 7zM8 10l5-4 1 1-5 4zM3 7l4-5 1 1-4 5z");
    svg.append(path);
    return svg;
  }
  for (const label of el("calendar-key").querySelectorAll("[data-marker]")) {
    // The calendar is set up twice when it was opened from an error page first.
    if (!label.querySelector(".event-icon")) label.prepend(marker(label.dataset.marker));
  }
  const eventLabel = ([name, type, magnitude, time]) => type === "fire"
    ? (time ? "Fireball (" + signed(magnitude) + " mag) at " + time :
      "Fireball (estimated " + signed(magnitude) + " mag)") : name + " peak";
  let onMapDate, mapHistory, mapName, mapSite, checkedDay, checkedCount;
  let counts = initialIndex.nights, events = eventsOf(initialIndex), picks;
  let selectedDate, monthKey, featured, revision = 0, pending;
  const awards = {
    brightest: "Brightest fireball", longest: "Longest-lasting fireball",
    widest: "Longest fireball path", combined: "Long, sweeping fireball"
  };
  const go = key => {
    dialog.close();
    if (key === current) return;
    window.replayMetric?.("night_chosen", {destination: key, source: featured ? "featured" : "calendar"});
    navigate(key);
  };
  async function index(yr) {
    const yearIndex = await read(yr);
    checkIndex(yearIndex, yr);
    return yearIndex;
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
      button.disabled = field === month && key < firstMonth;
      button.onclick = () => {
        monthKey = key < firstMonth ? firstMonth : key;
        render();
        field.focus({preventScroll:true});
      };
      options.append(button);
    });
  }
  function shift(n) {
    const i = sorted.indexOf(monthKey.slice(0,4)) * 12 + Number(monthKey.slice(5)) - 1 + n;
    monthKey = sorted[Math.floor(i / 12)] + "-" + String(i % 12 + 1).padStart(2, "0");
    render();
  }
  function showMapName() {
    if (!onMapDate || (current && dialog.parentElement.id !== "skyspot")) return;
    const name = document.createElement("div");
    name.className = "location-name";
    name.textContent = mapName;
    list.prepend(name);
  }
  function monthSummary() {
    pending?.abort();
    selectedDate = null;
    for (const b of grid.querySelectorAll("[data-key]")) b.setAttribute("aria-pressed", "false");
    const peaks = [...new Set(Object.entries(events)
      .filter(([key, event]) => key.startsWith(monthKey + "-") && event[1] === "peak")
      .map(([, event]) => event[0]))];
    const title = document.createElement("h3");
    title.textContent = month.textContent + " " + year.textContent;
    list.replaceChildren(title);
    showMapName();
    if (peaks.length) {
      const line = document.createElement("div");
      line.className = "night-highlight";
      line.replaceChildren(marker("peak"), (peaks.length === 1 ? "Shower peak · " : "Shower peaks · ") + peaks.join(" & "));
      list.append(line);
    }
  }
  function preview(key, playable) {
    pending?.abort();
    selectedDate = key;
    for (const b of grid.querySelectorAll("[data-key]")) {
      b.setAttribute("aria-pressed", String(b.dataset.key === key));
    }
    const event = events[key];
    const date = new Date(key + "T12:00:00Z");
    const title = document.createElement("h3"), details = document.createElement("p");
    list.replaceChildren(title);
    fitNight(title, title, 0, +date, +date + 86400000, "UTC");
    showMapName();
    const fire = onMapDate && counts[key]?.estimate?.mag;
    const labels = event ? [event] : [];
    if (event?.[1] === "peak" && fire <= -4.5) labels.push(["Fireball","fire",fire,null]);
    for (const event of labels) {
      const highlight = document.createElement("div");
      highlight.className = "night-highlight";
      highlight.replaceChildren(marker(event[1]), eventLabel(event));
      list.append(highlight);
    }
    if (!playable) return;
    list.append(details);
    const action = document.createElement("button");
    action.id = "watch-night";
    if (onMapDate) {
      const estimate = counts[key].estimate;
      details.textContent = key === checkedDay && checkedCount != null ?
        checkedCount.toLocaleString("en-US") + (checkedCount === 1 ? " recorded meteor" : " recorded meteors") :
        estimate ? estimate.count.toLocaleString("en-US") + " estimated meteors" : "";
      if (!details.textContent) details.remove();
      action.textContent = current ? "Show on map" : "Watch this night";
      action.onclick = () => { const select = onMapDate; dialog.close(); select(key); };
      list.append(action);
      return;
    }
    action.textContent = "Watch this night";
    action.onclick = () => go(key);
    if (key !== current) list.append(action);
    const show = count => {
      details.textContent = count.toLocaleString("en-US") + (count === 1 ? " recorded meteor" : " recorded meteors");
    };
    if (key === current) return show(meteors.length);
    // The year index carries each night's visible count, so a preview downloads nothing.
    show(counts[key].meteors);
  }
  let picksRequest;
  function loadPicks() {
    if (!picksRequest) {
      picksRequest = read("featured").then(loaded => {
        if (!Array.isArray(loaded) || !loaded.every(p => p && validNightKey(p.date) &&
            (p.id ? typeof p.id === "string" && typeof p.time === "string" && Object.hasOwn(awards, p.award) &&
              [p.mag, p.seconds, p.degrees].every(Number.isFinite)
              : typeof p.name === "string" && Number.isInteger(p.count)))) throw Error("Invalid featured list");
        picks = loaded;
        return loaded;
      }).catch(error => { picksRequest = null; throw error; });
    }
    return picksRequest;
  }
  // The calendar remains usable even when the optional featured list is offline.
  async function outlinePicks(token) {
    let entries;
    try { entries = await loadPicks(); }
    catch { return; }
    if (token !== revision) return;
    const dates = new Set(entries.map(p => p.date));
    el("featured-key").hidden = !dates.size;
    for (const button of grid.querySelectorAll("button[data-key]")) {
      if (!dates.has(button.dataset.key)) continue;
      button.classList.add("featured-date");
      button.setAttribute("aria-label", button.getAttribute("aria-label") + ", Featured");
    }
  }
  async function render() {
    pending?.abort();
    hideOptions();
    const token = ++revision, prefix = monthKey + "-", yr = monthKey.slice(0,4);
    compact.addEventListener("change", positionLatest);
    latest.hidden = featured;
    latest.setAttribute("aria-label", "Latest night");
    delete latest.dataset.date;
    positionLatest();
    if (!featured) newest(ownYears,read,onMapDate && mapSite).then(date => {
      if (token !== revision) return;
      latest.dataset.date = date;
      latest.setAttribute("aria-label", "Latest night, " + format(date) + ", " + date.slice(0,4));
      positionLatest();
    }).catch(() => {}); // The button retries on demand.
    year.textContent = yr;
    month.textContent = months[Number(monthKey.slice(5)) - 1];
    el("calendar-pane").hidden = featured;
    el("calendar-mode").setAttribute("aria-pressed", String(!featured));
    el("featured-mode").setAttribute("aria-pressed", String(featured));
    el("month-back").disabled = monthKey <= firstMonth;
    el("month-next").disabled = monthKey === sorted[sorted.length - 1] + "-12";
    grid.replaceChildren(); list.textContent = "Loading nights…";
    let yearIndex, local, peaksFor;
    try {
      if (onMapDate) [local,peaksFor] = await mapHistory;
      if (token !== revision) return;
      yearIndex = onMapDate ? {nights:Object.fromEntries(world.dates
        .filter(d => d.startsWith(prefix)).map(d => [d, {}])), peaks:peaksFor(yr)} : await index(yr);
      if (featured && !onMapDate) await loadPicks();

    } catch {
      if (token !== revision) return;
      list.textContent = "Couldn’t load nights. Reopen the calendar to retry.";
      return;
    }
    if (token !== revision) return;
    list.replaceChildren();
    const available = new Set(Object.keys(yearIndex.nights));
    counts = yearIndex.nights; events = eventsOf(yearIndex);
    if (onMapDate) {
      for (const key of available) {
        const estimate = local?.byDate.get(key);
        counts[key].estimate = estimate;
        if (!events[key] && estimate?.mag <= -4.5) events[key] = ["Fireball","fire",estimate.mag,null];
      }
      el("featured-key").hidden = !local?.picks.length;
      if (featured) {
        const picks = local?.picks || [];
        const place = document.createElement("p");
        place.className = "local-place";
        place.textContent = mapName;
        list.append(place);
        if (!picks.length) {
          const message = document.createElement("p");
          message.textContent = local ? "No featured nights near this location." : "Local highlights are unavailable. You can still browse the calendar.";
          list.append(message);
        }
        for (const pick of picks) {
          if (pick === picks[0] || pick.fire) {
            const heading = document.createElement("h3");
            heading.className = "featured-group";
            heading.textContent = pick.fire ? "Fireball" : "Busiest nights";
            if (pick.fire) heading.prepend(marker("fire"), " ");
            list.append(heading);
          }
          const row = document.createElement("button");
          row.className = "archive-event local-pick";
          row.dataset.date = pick.date;
          const title = document.createElement("strong"), meta = document.createElement("small"),
            value = document.createElement("b"), arrow = document.createElement("span");
          const year = pick.date.slice(0,4);
          const peak = peaksFor(year)[pick.date];
          title.textContent = format(pick.date) + ", " + year;
          if (peak) {
            meta.append(marker("peak"), " " + peak + " peak");
          }
          const checked = pick.date === checkedDay && checkedCount != null;
          value.textContent = pick.fire ? signed(pick.mag) + " mag" :
            (checked ? checkedCount : pick.count).toLocaleString("en-US");
          const label = document.createElement("em");
          label.textContent = pick.fire ? "Estimated brightness" : checked ? "Recorded meteors" : "Estimated meteors";
          arrow.className = "pick-chevron";
          arrow.textContent = "›";
          row.append(title,meta,value,label,arrow);
          row.onclick = () => { const select = onMapDate; dialog.close(); select(pick.date); };
          list.append(row);
        }
        return;
      }
    }
    if (!featured) {
      const start = new Date(prefix + "01T00:00:00Z");
      const length = new Date(Date.UTC(+yr, +monthKey.slice(5), 0)).getUTCDate();
      for (const name of ["Su","Mo","Tu","We","Th","Fr","Sa"]) {
        const label = document.createElement("span"); label.textContent = name; grid.append(label);
      }
      for (let i = 0; i < start.getUTCDay(); i++) grid.append(document.createElement("span"));
      for (let i = 1; i <= length; i++) {
        const key = prefix + String(i).padStart(2, "0"), event = events[key];
        const b = document.createElement("button"), playable = available.has(key);
        b.textContent = i; b.disabled = !playable;
        if (!b.disabled) {
          b.dataset.key = key;
          b.classList.toggle("playable", playable);
          b.onclick = () => {
            if (selectedDate === key) monthSummary();
            else preview(key, playable);
          };
        }
        if (event) {
          const symbol = document.createElement("i");
          symbol.append(marker(event[1]));
          b.append(symbol);
        }
        b.setAttribute("aria-label", [format(key), yr, event && eventLabel(event),
          playable ? "Preview replay" : "No replay"].filter(Boolean).join(", "));
        grid.append(b);
      }
      if (!onMapDate) outlinePicks(token);
      else for (const pick of local?.picks || []) {
        const button = grid.querySelector('[data-key="' + pick.date + '"]');
        if (!button) continue;
        button.classList.add("featured-date");
        button.setAttribute("aria-label",button.getAttribute("aria-label") + ", Featured");
      }
      if (selectedDate?.startsWith(prefix)) preview(selectedDate, available.has(selectedDate));
      else monthSummary();
      return;
    }
    if (!picks.length) { list.textContent = "No featured nights yet"; return; }
    let group, expanded;
    for (const pick of picks) {
      const key = pick.date, fire = !!pick.id;
      const section = fire ? "Fireballs" : "Meteor showers";
      if (group !== section) {
        group = section;
        const heading = document.createElement("h3");
        heading.className = "featured-group";
        heading.textContent = group;
        list.append(heading);
      }
      const row = document.createElement("button");
      row.className = "archive-event";
      row.dataset.date = key;
      const title = document.createElement("strong"), meta = document.createElement("small");
      const date = format(key) + ", " + key.slice(0,4);
      title.textContent = fire ? awards[pick.award] : pick.name[0].toUpperCase() + pick.name.slice(1);
      const metric = fire ? {
        brightest: "Magnitude " + signed(pick.mag),
        longest: pick.seconds.toFixed(2) + " seconds",
        widest: Math.round(pick.degrees) + "° across the sky",
        combined: pick.seconds.toFixed(2) + " seconds · " + Math.round(pick.degrees) + "°"
      }[pick.award] : pick.count.toLocaleString("en-US") + " meteors";
      meta.textContent = date + " · " + metric;
      const icon = document.createElement("span"), arrow = document.createElement("span");
      icon.append(marker(fire ? "fire" : "peak"));
      arrow.textContent = key === current ? "Viewing" : "›";
      if (key !== current) arrow.className = "pick-chevron";
      icon.setAttribute("aria-hidden", "true");
      row.append(icon, title, meta, arrow);
      const actions = document.createElement("div");
      actions.className = "pick-actions";
      actions.id = "pick-" + key;
      actions.hidden = true;
      row.setAttribute("aria-controls", actions.id);
      row.setAttribute("aria-expanded", "false");
      if (fire) {
        const attributes = document.createElement("p");
        const extras = [pick.time];
        if (pick.award !== "brightest") extras.push("Magnitude " + signed(pick.mag));
        if (pick.award !== "longest" && pick.award !== "combined") extras.push(pick.seconds.toFixed(2) + " s");
        if (pick.award !== "widest" && pick.award !== "combined") extras.push(Math.round(pick.degrees) + "° path");
        attributes.textContent = extras.join(" · ");
        const watch = document.createElement("button");
        watch.textContent = "Watch fireball";
        watch.className = "watch-fire";
        watch.onclick = () => {
          window.replayMetric?.("featured_example", {destination: key});
          if (key === current) {
            dialog.close();
            playFeatured(pick.id);
          } else {
            const url = new URL(location.href);
            url.searchParams.set("night", key);
            url.searchParams.set("meteor", pick.id);
            location.assign(url);
          }
        };
        actions.append(attributes, watch);
      }
      const full = document.createElement("button");
      full.textContent = key === current ? "Return to replay" : fire ? "Watch full night" : "Watch this night";
      if (!fire) full.className = "watch-fire";
      full.onclick = () => go(key);
      actions.append(full);
      row.onclick = () => {
        const opening = actions.hidden;
        if (expanded) {
          expanded.actions.hidden = true;
          expanded.row.setAttribute("aria-expanded", "false");
        }
        expanded = opening ? {row, actions} : null;
        actions.hidden = !opening;
        row.setAttribute("aria-expanded", String(opening));
        if (opening) actions.scrollIntoView({block:"nearest"});
      };
      list.append(row, actions);
    }
  }
  el("choose-night").onclick = () => {
    window.replayMetric?.("calendar_opened");
    sorted = ownYears;
    selectedDate = opening; monthKey = opening.slice(0,7);
    featured = false; render(); dialog.showModal(); dialog.scrollTop = 0;
  };
  el("archive-close").onclick = () => dialog.close();
  dialog.onclose = () => {
    compact.removeEventListener("change", positionLatest);
    pending?.abort(); revision++;
    if (!current) el("choose-another")?.focus({preventScroll:true});
    else if (!onMapDate) el("choose-night").focus({preventScroll:true});
    onMapDate = null;
    if (dialog.parentElement.id === "skyspot") {
      const picker = dialog.parentElement;
      picker.style.height = "";
      el("picker-exit")?.remove();
      dialog.querySelector(".archive-top").append(el("archive-close"));
      const panel = picker.querySelector(".night");
      panel.hidden = false;
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
        panel.animate([{opacity:0.5,transform:"translateY(-5px)"},{opacity:1,transform:"none"}],{duration:170});
      grid.setAttribute("aria-label", "Albuquerque evenings");
      el("archive-close").textContent = "×";
      el("archive-close").setAttribute("aria-label","Close calendar");
      document.body.append(dialog);
      if (picker.open) picker.querySelector(".calendar").focus({preventScroll:true});
    }
    mapHistory = mapName = null;
  };
  dialog.onkeydown = e => {
    e.stopPropagation();
    if (e.key === "Escape" && !options.hidden) {
      e.preventDefault();
      const trigger = year.getAttribute("aria-expanded") === "true" ? year : month;
      hideOptions(); trigger.focus();
    } else if (e.key === "Escape" && dialog.parentElement.id === "skyspot") {
      e.preventDefault();
      dialog.close();
    }
  };
  el("month-back").onclick = () => shift(-1);
  el("month-next").onclick = () => shift(1);
  year.onclick = () => choose(year);
  month.onclick = () => choose(month);
  el("calendar-mode").onclick = () => { featured = false; render(); };
  el("featured-mode").onclick = () => { if (!featured) window.replayMetric?.("featured_opened"); featured = true; dialog.scrollTop = 0; render(); };
  return (date, history, name, count, select, site) => {
    mapSite = site;
    checkedDay = date;
    checkedCount = count;
    mapHistory = history;
    mapName = name;
    sorted = [...new Set([...ownYears, ...world.dates.map(d => d.slice(0,4))])].sort();
    onMapDate = select;
    selectedDate = date;
    monthKey = date.slice(0,7);
    featured = false;
    render();
    const picker = el("skyspot");
    if (picker?.open && new URLSearchParams(location.search).get("calendar")!=="dialog") {
      picker.style.height = picker.offsetHeight+"px";
      const top = dialog.querySelector(".archive-top");
      const exit = document.createElement("button");
      exit.id = "picker-exit";
      exit.type = "button";
      exit.textContent = "×";
      exit.setAttribute("aria-label", "Close location picker");
      exit.onclick = () => { dialog.close(); picker.close(); };
      top.prepend(el("archive-close"));
      top.append(exit);
      el("archive-close").textContent = "‹ Map";
      grid.setAttribute("aria-label", "Nights near " + name);
      el("archive-close").setAttribute("aria-label","Back to map");
      picker.querySelector(".night").hidden = true;
      picker.append(dialog);
      dialog.show();
      picker.scrollTop = 0;
    } else dialog.showModal();
    dialog.scrollTop = 0;
  };
}

function checkIndex(index, year) {
  const known = v => v === null || Number.isFinite(v);
  const time = v => typeof v === "string" && /^\d\d:\d\d$/.test(v);
  const inYear = d => validNightKey(d) && d.startsWith(year + "-");
  const object = v => v && typeof v === "object" && !Array.isArray(v);
  if (!object(index) || !object(index.nights) || !object(index.peaks) ||
      !Object.entries(index.nights).every(([d, n]) => inYear(d) && object(n) &&
        Number.isInteger(n.meteors) && n.meteors >= 0 && known(n.brightest) &&
        time(n.sunset) && time(n.sunrise) &&
        (n.fireball === undefined || (typeof n.fireball === "string" && Number.isFinite(n.brightest)))) ||
      !Object.entries(index.peaks).every(([d, name]) => inYear(d) && typeof name === "string" && name))
    throw Error("Invalid night index");
}

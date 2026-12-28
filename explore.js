// The header, its menu, About, and Explore: the Hall of Fame and the upcoming showers.
// This runs before the night loads, so the header also works when a night can't be shown.
{
const el = id => document.getElementById(id);
const stamp = new URL(document.currentScript.src).search;   // pass this file's ?v= on

// ---------- Header ----------
// On phones it makes room by sliding away while the page scrolls down.
const brand = el("brand"), smallHeader = matchMedia("(max-width: 820px)");
let scrolled = 0;
function showHeader() { brand.classList.remove("away"); scrolled = scrollY; }
addEventListener("resize", showHeader);
brand.addEventListener("focusin", showHeader);
addEventListener("scroll", () => {
  const y = Math.max(0, Math.min(scrollY, document.documentElement.scrollHeight - innerHeight));
  if (!smallHeader.matches || y <= 12 || el("site-menu").open) return showHeader();
  if (Math.abs(y - scrolled) < 10) return;
  brand.classList.toggle("away", y > scrolled && y > 53);
  scrolled = y;
}, { passive: true });

// ---------- Menu ----------
const menu = el("site-menu"), menuButton = el("site-menu-open"), curtain = el("menu-curtain");
function placeMenu() {
  menu.style.setProperty("--edge", Math.max(10, document.documentElement.clientWidth - menuButton.getBoundingClientRect().right) + "px");
  menu.style.setProperty("--top", brand.getBoundingClientRect().bottom + 5 + "px");
}
function showPage(name, from) {
  for (const page of menu.children) page.hidden = page.dataset.page !== name;
  menu.dataset.page = name;
  const page = menu.querySelector(`[data-page=${name}]`);
  menu.setAttribute("aria-label", page.querySelector("h2")?.textContent ?? "Menu");
  (page.querySelector("h2") ?? page.querySelector(`[data-open="${from}"]`) ?? page.querySelector("button")).focus({ preventScroll: true });
}
function openSiteMenu() {
  showHeader();
  placeMenu();
  menu.show();
  curtain.hidden = false;
  menuButton.setAttribute("aria-expanded", "true");
  menuButton.setAttribute("aria-label", "Close menu");
  showPage("main");
}
function closeSiteMenu() {
  if (!menu.open) return;
  menu.close();
  curtain.hidden = true;
  menuButton.setAttribute("aria-expanded", "false");
  menuButton.setAttribute("aria-label", "Menu");
  menuButton.focus({ preventScroll: true });
}
menuButton.onclick = () => menu.open ? closeSiteMenu() : openSiteMenu();
curtain.onclick = closeSiteMenu;
curtain.addEventListener("touchmove", e => e.preventDefault(), { passive: false });
addEventListener("resize", placeMenu);
for (const button of menu.querySelectorAll("[data-open]"))
  button.onclick = () => showPage(button.dataset.open, menu.dataset.page);
menu.querySelector("a").addEventListener("click", closeSiteMenu);
// Anything else in the header closes the menu before it does its own job.
brand.addEventListener("click", e => { if (!menuButton.contains(e.target)) closeSiteMenu(); }, true);
addEventListener("keydown", e => {
  if (!menu.open) return;
  if (e.key === "Escape") closeSiteMenu();
  else if (e.key === "Tab") {
    const stops = [menuButton, ...[...menu.querySelectorAll("button, a, input")].filter(x => x.offsetWidth && !x.disabled)];
    const at = stops.indexOf(document.activeElement);
    // From a heading, which is not a stop, go to the page's first or last one.
    const to = at < 0 ? (e.shiftKey ? 0 : 1) : at + (e.shiftKey ? -1 : 1);
    stops[(to + stops.length) % stops.length].focus();
  } else return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
menu.addEventListener("keydown", e => e.stopPropagation());   // not the sky's shortcuts

const about = el("about");
el("about-open").onclick = () => {
  closeSiteMenu();
  for (const d of about.querySelectorAll("details")) d.open = false;
  about.showModal();
  about.focus();   // start on the dialog, not the ×
};
about.addEventListener("close", () => menuButton.focus({ preventScroll: true }));
el("about-close").onclick = () => about.close();
about.onclick = e => { if (e.target === about) about.close(); };   // click outside the box

// ---------- Explore ----------
let request;
const readPicks = () => request ??= fetch("hall/picks.json" + stamp).then(response => {
  if (!response.ok) throw Error(response.status);
  return response.json();
}).catch(error => { request = null; throw error; });
window.readPicks = readPicks;   // night.js opens ?replay= links with it

const hall = el("hall");
const PLAY = '<svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M5 2.8Q5 1.5 6.5 2.3L17 9Q18.5 10 17 11L6.5 17.7Q5 18.5 5 17.2Z"/></svg>';
const SHUFFLE = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h3c5 0 7 12 12 12h3m-3-3 3 3-3 3M3 18h3c2 0 3-2 4-3m4-6c1-2 2-3 4-3h3m-3-3 3 3-3 3"/></svg>';
const SETS = ["All", "Sequences", "Meteors", "Showers"];
let picks, peaks, set = "All", utc = false, view;

// Leave for another replay. Before the night has loaded there is nothing to come back to.
const watch = url => window.openReplay ? window.openReplay(url) : location.assign(url);
function choose(url, source) {
  window.replayMetric?.("replay_chosen", { pick: url.split("=")[1], source });
  watch(url);
}
const inSet = () => picks.filter(p => set === "All" || p.category === set);
const shortDate = night => new Date(night + "T12:00Z")
  .toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

// A thumbnail: the real tracks, on decorative stars.
function paint(canvas, pick, index) {
  const w = canvas.width = 300, h = canvas.height = 260, ctx = canvas.getContext("2d");
  let seed = (index + 11) * 19827;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const tints = ["#275574", "#775331", "#39466e", "#604254", "#35595b", "#533b63", "#4b3650", "#48416b", "#234955"];
  const sky = ctx.createRadialGradient(w * .77, h * .45, 0, w * .62, h * .25, w * .78);
  sky.addColorStop(0, tints[index % tints.length]);
  sky.addColorStop(.65, "#0a1625");
  sky.addColorStop(1, "#060f1c");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 350; i++) {
    const x = rand() * w, y = rand() * h;
    ctx.fillStyle = `rgba(221,235,255,${.09 + rand() * .78})`;
    ctx.beginPath(); ctx.arc(x, y, rand() ** 8 * 2 + .5, 0, 7); ctx.fill();
  }
  const paths = pick.art.map(flat => Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]]));
  const few = pick.tracks.length > 0, points = paths.flat();
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  // Showers show the whole sky, so their streaks fan out from the radiant. Others fill the picture.
  const scale = few ? 192 / Math.max(.01, right - left, bottom - top) : h * .53;
  const at = ([x, y]) => few ? [w / 2 + (x - (left + right) / 2) * scale, h / 2 + (y - (top + bottom) / 2) * scale]
    : [w / 2 + x * scale, h / 2 + y * scale];
  ctx.lineWidth = few ? 4.5 : 2.5;
  ctx.shadowColor = "#b7dcff";
  ctx.shadowBlur = paths.length === 1 ? 10 : 3;
  for (const path of paths) {
    const start = at(path[0]), end = at(path.at(-1)), trail = ctx.createLinearGradient(...start, ...end);
    trail.addColorStop(0, "#a7dfff00"); trail.addColorStop(.74, "#c8e6ffab"); trail.addColorStop(1, "white");
    ctx.strokeStyle = trail;
    ctx.beginPath(); path.forEach((p, i) => i ? ctx.lineTo(...at(p)) : ctx.moveTo(...at(p))); ctx.stroke();
    ctx.fillStyle = "white";
    ctx.beginPath(); ctx.arc(...end, few ? pick.category === "Meteors" && paths.length === 1 ? 8 : 4 : 1.5, 0, 7); ctx.fill();
  }
}

function hallPage() {
  return '<div class="filters" role="group" aria-label="Show">' +
    SETS.map(name => `<button type="button" data-set="${name}" aria-pressed="${set === name}">${name}</button>`).join("") +
    `<button type="button" id="surprise" aria-label="Surprise me">${SHUFFLE}<span>Surprise me</span></button></div><div class="collection">` +
    inSet().map(p => `<button type="button" class="entry" data-watch="?replay=${p.slug}">
      <canvas aria-hidden="true" data-art="${picks.indexOf(p)}"></canvas>
      <span class="info"><strong>${p.title}</strong> <span class="result">${p.measurement}</span>
        <small><span>${p.place}</span> <span>${shortDate(p.night)}</span></small></span>
      <i>${PLAY}</i></button>`).join("") + "</div>";
}

// ---------- Upcoming showers ----------
// A strong past night for each shower that has one.
const PAST = {
  "Quadrantids": "?night=2025-01-02", "Lyrids": "?night=2025-04-21", "Orionids": "?night=2022-10-24",
  "Perseids": "?replay=busiest-night-2026-08-12", "Geminids": "?replay=most-intense-shower-2026-12-13",
};
const past = name => PAST[name] ? `<button type="button" class="past" data-watch="${PAST[name]}">${PLAY}Watch the ${
  PAST[name].match(/\d{4}(?=-\d\d-\d\d)/)[0]} replay</button>` : "";

// How far the Moon has moved from the Sun, in degrees: 0 new, 90 first quarter, 180 full.
// Low-precision series (Meeus, Astronomical Algorithms). Good to well under a degree.
function moonAge(ms) {
  const d = ms / 86400000 + 2440587.5 - 2451545, sin = degrees => Math.sin(degrees * Math.PI / 180);
  const sunM = 357.529 + .98560028 * d, sun = 280.459 + .98564736 * d + 1.915 * sin(sunM) + .02 * sin(2 * sunM);
  const mean = 218.316 + 13.176396 * d, moonM = 134.963 + 13.064993 * d, apart = mean - 280.459 - .98564736 * d;
  const moon = mean + 6.289 * sin(moonM) + 1.274 * sin(2 * apart - moonM) + .658 * sin(2 * apart)
    + .214 * sin(2 * moonM) - .186 * sin(sunM) - .114 * sin(2 * (93.272 + 13.22935 * d));
  return ((moon - sun) % 360 + 360) % 360;
}
function moonName(age) {
  const lit = (1 - Math.cos(age * Math.PI / 180)) / 2, waxing = age < 180;
  if (lit < .02) return "New moon";
  if (lit > .98) return "Full moon";
  if (Math.abs(lit - .5) < .04) return waxing ? "First quarter moon" : "Last quarter moon";
  return (waxing ? "Waxing " : "Waning ") + (lit < .5 ? "crescent" : "gibbous") + " moon";
}
// The lit part, as seen from the Northern Hemisphere: a half circle closed by half an ellipse.
function moonDrawing(age) {
  const bulge = Math.cos(age * Math.PI / 180), waxing = age < 180;
  return `<svg class="orb" viewBox="-1 -1 2 2" aria-hidden="true"><circle r="1"/><path d="M0-1A1 1 0 0 ${waxing ? 1 : 0} 0 1A${
    Math.abs(bulge).toFixed(3)} 1 0 0 ${(bulge > 0) === waxing ? 0 : 1} 0-1Z"/></svg>`;
}

function upcomingPage() {
  const timeZone = utc ? "UTC" : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const text = (ms, options) => new Date(ms).toLocaleString("en-US", { timeZone, ...options });
  const day = ms => text(ms, { month: "short", day: "numeric" }), year = ms => text(ms, { year: "numeric" });
  const hour = ms => text(ms, { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const calendarDay = ms => Date.parse(new Intl.DateTimeFormat("sv-SE", { timeZone }).format(ms)) / 86400000;
  const today = calendarDay(Date.now());
  // Each shower's next peak. One that passed earlier today still counts as today's.
  const ahead = Object.entries(peaks).map(([name, times]) => [name, times.find(ms => calendarDay(ms) >= today)])
    .filter(([, ms]) => ms).sort((a, b) => a[1] - b[1]);
  if (!ahead.length) return '<div class="schedule"><p>New peak dates aren’t available yet.</p></div>';
  const [[name, peak], ...rest] = ahead, days = calendarDay(peak) - today, age = moonAge(peak);
  const years = [...new Set(rest.map(([, ms]) => year(ms)))];
  return `<div class="schedule"><div class="nextpeak">${moonDrawing(age)}
    <small>${days === 0 ? "Peak today" : days === 1 ? "Peak tomorrow" : `Peak in ${days} days`}</small>
    <h2>${name}</h2><p>${day(peak)}, ${year(peak)} at ${hour(peak)}</p><p>${moonName(age)}</p>${past(name)}</div>
    <div class="zone"><strong>${years.length === 1 ? years[0] + " peaks" : "Later peaks"}</strong>
      <button type="button" id="peak-zone" aria-label="Times in ${utc ? "UTC. Show local time" : "local time. Show UTC"}">${utc ? "UTC" : "Local time"} <span aria-hidden="true">⇄</span></button></div>` +
    rest.map(([name, ms]) => `<details><summary><b>${name}</b><span>${day(ms)}${years.length > 1 ? ", " + year(ms) : ""}</span></summary>
      <p>Estimated peak at ${hour(ms)}</p>${past(name)}</details>`).join("") + "</div>";
}

// ---------- The dialog ----------
function draw(focus) {
  const ready = view === "hall" ? picks : peaks;
  hall.innerHTML = `<div class="bar" role="group" aria-label="Explore">
    <button type="button" data-view="hall" aria-pressed="${view === "hall"}">Hall of Fame</button>
    <button type="button" data-view="upcoming" aria-pressed="${view === "upcoming"}">Upcoming</button>
    <button type="button" id="hall-close" aria-label="Close">×</button></div>` +
    (ready ? view === "hall" ? hallPage() : upcomingPage() : '<p class="status" role="status">Loading…</p>');
  for (const canvas of hall.querySelectorAll("canvas")) paint(canvas, picks[canvas.dataset.art], Number(canvas.dataset.art));
  hall.scrollTop = 0;
  if (focus) hall.querySelector(focus)?.focus({ preventScroll: true });
}
async function show(name, focus = `[data-view=${name}]`) {
  if (!hall.open || view !== name) window.replayMetric?.("explore_opened", { view: name });
  view = name;
  draw(hall.open && focus);
  if (!hall.open) hall.showModal();
  if (name === "hall" ? picks : peaks) return;
  try {
    if (name === "hall") picks = await readPicks();
    else peaks = (await import("./locations/peak-times.js" + stamp)).peakTimes;
    if (hall.open && view === name) draw(focus);
  } catch {
    if (!hall.open || view !== name) return;
    hall.querySelector(".status").innerHTML = 'Couldn’t load this. Check your connection.<button type="button" id="hall-retry">Try again</button>';
  }
}
let opener;
for (const [id, name] of [["explore-open", "hall"], ["upcoming-open", "upcoming"]])
  el(id).onclick = () => { opener = el(id); show(name); };
hall.addEventListener("close", () => opener.focus({ preventScroll: true }));
hall.addEventListener("keydown", e => e.stopPropagation());
hall.addEventListener("click", e => {
  const button = e.target.closest("button");
  if (!button) {
    const r = hall.getBoundingClientRect();
    if (e.target === hall && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) hall.close();
    return;
  }
  const { view: to, set: chosen, watch: url } = button.dataset;
  if (url) choose("./" + url, view);
  else if (to) show(to);
  else if (chosen) { set = chosen; draw(`[data-set=${chosen}]`); }
  else if (button.id === "hall-close") hall.close();
  else if (button.id === "hall-retry") show(view);
  else if (button.id === "peak-zone") { utc = !utc; const top = hall.scrollTop; draw("#peak-zone"); hall.scrollTop = top; }
  else if (button.id === "surprise") {
    const others = inSet().filter(p => p.slug !== window.hallPick?.slug);
    choose("./?replay=" + others[Math.floor(Math.random() * others.length)].slug, "surprise");
  }
});
}

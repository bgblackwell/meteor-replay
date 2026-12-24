import {peakTimes} from './peak-times.js';
// Loopback preview only. Coordinates stay in the fragment, outside HTTP requests.
import '../global-night.js';
import '../place-zones.js';
const base = 'https://pub-cde2597fb08a4fb391854e77f63a748f.r2.dev/v1/';
export const dates = [];
for (let t = Date.parse('2018-12-09'); t <= Date.parse('2026-12-23'); t += 86400000)
  dates.push(new Date(t).toISOString().slice(0, 10));

async function catalog() {
  const [sample, response] = await Promise.all([
    fetch('locations/sample.json').then(r => r.json()), fetch('places.gz')
  ]);
  let bytes = await response.arrayBuffer();
  if (new Uint8Array(bytes)[0] === 31)
    bytes = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const {places, zones} = JSON.parse(new TextDecoder().decode(bytes));
  const countries = new Intl.DisplayNames(['en'], {type:'region'});
  const cities = sample.cities;
  const original = cities.slice();
  for (const [name, lat, lon, m, cc, state, zone] of places) {
    if (original.some(([n,a,b]) =>
      n === name && Math.abs(a-lat)<.2 && Math.abs(b-lon)<.2)) continue;
    cities.push([name, lat, lon, m/1000, [state, countries.of(cc)].filter(Boolean).join(', '), zones[zone]]);
  }
  return cities;
}
let records, boundaries;
export const catalogReady = () => records ??= catalog().catch(e => { records = null; throw e; });
export function point(lat, lon, cities) {
  let best = .28, near;
  const scale = Math.cos(lat*Math.PI/180);
  for (const city of cities) {
    const d = Math.hypot(city[1]-lat, ((city[2]-lon+540)%360-180)*scale);
    if (d < best) { best = d; near = city; }
  }
  const label = Math.abs(lat).toFixed(2)+'° '+(lat<0?'S':'N')+', '+Math.abs(lon).toFixed(2)+'° '+(lon<0?'W':'E');
  return [near ? 'Near '+near[0] : label, lat, lon, 0, near?.[4] || ''];
}
export async function load(date, site, signal) {
  const [name, lat, lon, heightKm, region, zone] = site;
  const timeZone = await zoneFor(site);
  return GlobalNight.load({date, name:[name,region].filter(Boolean).join(', '), lat, lon, heightKm, timeZone}, {base,signal});
}
export const coverage = (date,signal) => GlobalNight.coverage(date,{base,signal});
const storageKey = 'replay-location';
export async function initial() {
  const url = new URL(location.href);
  let fragment = url.hash.slice(1);
  const legacy = url.searchParams.get('city');
  if (!fragment && !legacy && !url.searchParams.has('night')) {
    try { fragment = localStorage.getItem(storageKey) || ''; } catch {}
  }
  if (!legacy && !/^(city|point)=/.test(fragment)) return {id:0};
  const cities = await catalogReady();
  const [type, pair] = fragment.split('=');
  const [a,b] = (pair || '').split(',').map(Number);
  const id = legacy ? Number(legacy) : type === 'point' ? -1 :
    cities.findIndex(c => c[1] === a && c[2] === b);
  if (!Number.isInteger(id) || (!cities[id] && !(id === -1 && Math.abs(a)<=90 && Math.abs(b)<=180))) return {id:0};
  const site = cities[id] || point(a,b,cities);
  url.searchParams.delete('city');
  url.hash = token(id, site);
  history.replaceState(history.state,'',url);
  return {id,site};
}
function token(id,site) {
  return (id < 0 ? 'point=' : 'city=') + site[1]+','+site[2];
}
export function watch(date,id,site) {
  const url = new URL(location.href);
  url.searchParams.set('night',date);
  url.searchParams.delete('meteor');
  url.searchParams.delete('city');
  url.hash = token(id,site);
  try { localStorage.setItem(storageKey,url.hash.slice(1)); } catch {}
  if (url.search === location.search) {
    history.replaceState(history.state,'',url);
    location.reload();
  } else location.assign(url);
}

async function zoneFor([,lat,lon,,,zone]) {
  if (zone) return zone;
  boundaries ??= PlaceZones.load('timezones.gz').catch(e => { boundaries=null; throw e; });
  return (await boundaries).at(lat,lon);
}

export async function peakCalendar(site) {
  const timeZone = await zoneFor(site);
  const years = new Map();
  return year => {
    year = Number(year);
    if (!years.has(year)) {
      const peaks = {};
      for (const [name,times] of Object.entries(peakTimes)) {
        const instant = times[year-2018];
        if (!instant) continue;
        const key = GlobalNight.peakEvening(instant,site[1],site[2],timeZone);
        if (key && key >= dates[0]) peaks[key] = name;
      }
      years.set(year,peaks);
    }
    return years.get(year);
  };
}

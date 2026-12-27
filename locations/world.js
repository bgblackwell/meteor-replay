// Coordinates stay in the fragment, outside HTTP requests.
// Every file gets this module's ?v= (night.js passes it on), so releases never mix in the cache.
const V = new URL(import.meta.url).search;
const [{peakTimes}] = await Promise.all([import('./peak-times.js'+V),
  import('../global-night.js'+V), import('../place-zones.js'+V)]);
// The worldwide archive. Everything read from Cloudflare uses this address.
export const base = 'https://data.meteorreplay.com/v1/';
// Every evening offered, oldest first. datesReady() extends it to the newest one published.
export const dates = ['2018-12-09'];
const DAY = 86400000, dayKey = t => new Date(t).toISOString().slice(0, 10);

// The archive has no list of its evenings, so look back from today, four at a time.
async function newestNight() {
  const today = Date.parse(dayKey(Date.now()));
  for (let back = 0; back < 28; back += 4) {
    const near = [0,1,2,3].map(n => dayKey(today - (back + n) * DAY));
    const found = await Promise.all(near.map(async date => {
      const {ok, status} = await fetch(base + date + '/index.json.gz', {method:'HEAD', cache:'no-cache'});
      if (!ok && status !== 404) throw Error('HTTP ' + status);
      return ok;
    }));
    if (found.includes(true)) return near[found.indexOf(true)];
  }
  throw Error('No recent evening in the archive');
}
let newest;
export const datesReady = () => newest ??= newestNight().catch(e => {
  // Offline: the picker still opens, and the next call asks again.
  console.warn(e);
  newest = null;
  return dayKey(Date.now() - 2 * DAY);
}).then(last => {
  for (let t = Date.parse(dates.at(-1)) + DAY; t <= Date.parse(last); t += DAY) dates.push(dayKey(t));
});

async function unpack(file) {
  const response = await fetch(file+V);
  if (!response.ok) throw Error(file);
  let bytes = await response.arrayBuffer();
  if (new Uint8Array(bytes)[0] === 31)
    bytes = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return JSON.parse(new TextDecoder().decode(bytes));
}
let regions = [], add, largest;
async function catalog() {
  const [sample, first] = await Promise.all([
    fetch('locations/sample.json'+V).then(r=>r.json()), unpack('places.gz')
  ]);
  const countries = new Intl.DisplayNames(['en'], {type:'region'});
  const cities = sample.cities, original = new Map(cities.map(c=>[c[0],c]));
  // See pack-places.py for the columns.
  add = ({areas,names,lat,lon,meters,area}) => {
    const labels = areas.map(([cc,state])=>[state,countries.of(cc)].filter(Boolean).join(', '));
    names.forEach((name,i) => {
      const a = lat[i]/1000, b = lon[i]/1000, old = original.get(name);
      if (old && Math.abs(old[1]-a)<.2 && Math.abs(old[2]-b)<.2) return;
      cities.push([name,a,b,meters[i]/1000,labels[area[i]],areas[area[i]][2]]);
    });
  };
  add(first);
  largest = cities.length;
  return cities;
}
let records, boundaries, others;
// The largest places. allPlaces() adds the others to the same list, keeping these positions.
export const catalogReady = () => records ??= catalog().catch(e => { records = null; throw e; });
export const allPlaces = () => others ??= Promise.all([
  catalogReady(), unpack('locations/places-more.gz'),
  unpack('locations/regions.gz').catch(()=>[])
]).then(([cities,more,shapes]) => {
  for (const shape of shapes) for (const r of shape[7])
    for (let i=2;i<r.length;i++) r[i] += r[i-2];
  regions = shapes;
  add(more);
  return cities;
}).catch(e => { others = null; throw e; });

// Natural Earth polygons in hundredths of a degree, smallest regions first.
function area(x,y) {
  for (const shape of regions) {
    const [,,,west,south,east,north,rings] = shape;
    if (x<west || x>east || y<south || y>north) continue;
    let inside = false;
    for (const r of rings) {
      for (let i=0,j=r.length-2;i<r.length;j=i,i+=2) {
        if ((r[i+1]>y)!==(r[j+1]>y) &&
            x < (r[j]-r[i])*(y-r[i+1])/(r[j+1]-r[i+1])+r[i]) inside = !inside;
      }
    }
    if (inside) return shape;
  }
}
export function point(lat, lon, cities) {
  const scale = Math.cos(lat*Math.PI/180);
  let best = 101, near, bearing;
  for (const city of cities) {
    const dy = (lat-city[1])*111.2;
    if (Math.abs(dy)>best) continue;
    const dx = ((lon-city[2]+540)%360-180)*scale*111.2;
    const d = Math.hypot(dx,dy);
    if (d < best) { best=d; near=city; bearing=Math.atan2(dx,dy); }
  }
  const [areaName, country, water] = area(lon*100,lat*100) || [];
  if (near && (best<5 || !water)) {
    const dir = ['north','northeast','east','southeast','south','southwest','west','northwest']
      [(Math.round(bearing*4/Math.PI)+8)%8];
    const prefix = best<2 ? '' : best<20 ? 'Near ' : Math.round(best)+' km '+dir+' of ';
    return [prefix+near[0],lat,lon,0,near[4]];
  }
  const ocean = ['Atlantic Ocean','Pacific Ocean'].includes(areaName) ?
    (lat>=0?'North ':'South ')+areaName : areaName;
  return [ocean || 'Selected location',lat,lon,0,country || ''];
}
// The city to name instead of an exact point: one of the nearest where shows(night) holds that evening.
// Larger places come first, so the name of a village doesn't give the point away.
export async function cityNear([,lat,lon], date, shows) {
  const cities = await allPlaces().catch(catalogReady);
  const away = city => Math.hypot((city[1]-lat)*111.2, ((city[2]-lon+540)%360-180)*Math.cos(lat*Math.PI/180)*111.2);
  const nearest = list => list.map(city => [away(city), city]).filter(([km]) => km < 100)
    .sort((a,b) => a[0]-b[0]).slice(0,3).map(([,city]) => city);
  for (const city of new Set([...nearest(cities.slice(0,largest)), ...nearest(cities)])) {
    try {
      if (shows(await load(date, city))) return city;
    } catch (err) {
      if (!['NO_SUNSET','NOT_BUILT','NOT_SETTLED'].includes(err.code)) throw err;
    }
  }
}
async function request(date, site) {
  const [name, lat, lon, heightKm, region] = site;
  return {date, name:[name,region].filter(Boolean).join(', '), lat, lon, heightKm, timeZone:await zoneFor(site)};
}
export async function load(date, site, signal) {
  return GlobalNight.load(await request(date, site), {base,signal});
}
// The newest night that can be watched here. The last evenings in the archive are often still
// processing, and far north or south some dates have no sunset.
export async function latest(site) {
  await datesReady();
  // Don't sit through the archive's retries here. The caller can ask again.
  const late = new Promise((_, stop) => setTimeout(stop, 6000, Error('The archive is slow to answer')));
  late.catch(() => {});
  let waiting = 0;
  for (let i = dates.length - 1; i >= 0 && waiting < 7; i--) {
    try {
      await Promise.race([GlobalNight.ready(await request(dates[i], site), {base}), late]);
      return dates[i];
    } catch (err) {
      if (err.code === 'NOT_SETTLED' || err.code === 'NOT_BUILT') waiting++;
      else if (err.code !== 'NO_SUNSET') throw err;
    }
  }
  return dates.at(-1);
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
  const find = () => legacy ? Number(legacy) : type === 'point' ? -1 :
    cities.findIndex(c => c[1] === a && c[2] === b);
  let id = find();
  // A small town, or the name of a point, needs the full list. Without it the replay still works.
  if (id < 0) {
    await allPlaces().catch(console.warn);
    id = find();
  }
  if (!Number.isInteger(id) || (!cities[id] && !(id === -1 && Math.abs(a)<=90 && Math.abs(b)<=180))) return {id:0};
  const site = cities[id] || point(a,b,cities);
  url.searchParams.delete('city');
  url.hash = token(id, site);
  history.replaceState(history.state,'',url);
  return {id,site};
}
export function token(id,site) {
  return (id < 0 ? 'point=' : 'city=') + site[1]+','+site[2];
}
export function watch(date,id,site) {
  const url = new URL(location.href);
  url.searchParams.set('night',date);
  for (const name of ['meteor','city','replay']) url.searchParams.delete(name);
  url.hash = token(id,site);
  // Another night at a Hall of Fame place isn't a choice of where to watch from.
  const featured = globalThis.hallPick?.observer;
  if (featured?.lat !== site[1] || featured?.lon !== site[2])
    try { localStorage.setItem(storageKey,url.hash.slice(1)); } catch {}
  // Name the night being left, so Back doesn't open the place just saved instead.
  const here = new URL(location.href);
  if (!here.searchParams.has('night') && !here.searchParams.has('replay') && !placeHash.test(here.hash)) {
    here.searchParams.set('night',NIGHT.date);
    history.replaceState(history.state,'',here);
  }
  if (url.search === here.search) {
    history.pushState(null,'',url);
    location.reload();
  } else location.assign(url);
}
const placeHash = /^#(city|point)=/;

export async function zoneFor([,lat,lon,,,zone]) {
  if (zone) return zone;
  boundaries ??= PlaceZones.load('timezones.gz'+V).catch(e => { boundaries=null; throw e; });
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

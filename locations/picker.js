// No coordinates or search strings are sent to analytics.
// Import with this module's ?v=: night.js uses the same address, so both share one world.js.
const V = new URL(import.meta.url).search;
const [{dates,datesReady,catalogReady,allPlaces,coverage,point,load,watch:play,peakCalendar,base}, {localHistory}] =
  await Promise.all([import('./world.js'+V), import('./highlights.js'+V)]);
async function resource(file, type) {
  const response = await fetch('locations/' + file + V);
  if (!response.ok) throw Error(file);
  return response[type]();
}
export async function mount(root, current, currentId, currentSite, calendar, countVisible) {
  const [cities,[topo, states],html] = await Promise.all([
    catalogReady(), resource('boundaries.json','json'), resource('picker.html','text'), datesReady()
  ]);
  currentSite ||= cities[0];
  root.innerHTML = html;
  const host = root;

  function paths(t) {
    let {
      scale,
      translate
    } = t.transform;
    return t.arcs.map(line => {
      let x = 0,
        y = 0;
      return line.map(([a, b]) => [(x += a) * scale[0] + translate[0], (y += b) * scale[1] + translate[
        1]])
    })
  }
  const borders = paths(topo),
    us = paths(states),
    fmt = n => n.toLocaleString('en-US'),
    date = i => new Date(dates[i] + 'T12:00:00Z').toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC'
    }),
    wrap = x => ((x + 540) % 360 + 360) % 360 - 180;
  const colors = ['#162932', '#303758', '#4c4882', '#8555a4', '#b65a93', '#dc6379', '#f17d56', '#ffac54',
      '#ffdb76', '#fffbd7'
    ],
    levels = [0, 1, 10, 100, 500, 1000, 2000, 4000, 6000, 8000];
  const rgb = colors.map(c => c.slice(1).match(/../g).map(x => parseInt(x, 16)));
  const palette = Array.from({
    length: 8001
  }, (_, v) => {
    let i = 0;
    while (i < 8 && v >= levels[i + 1]) i++;
    let t = (v - levels[i]) / (levels[i + 1] - levels[i]);
    return rgb[i].map((x, k) => Math.round(x + t * (rgb[i + 1][k] - x)))
  });
  const coords = (a, b) => Math.abs(a).toFixed(2) + '° ' + (a < 0 ? 'S' : 'N') + ', ' + Math.abs(b).toFixed(
    2) + '° ' + (b < 0 ? 'W' : 'E');
  const short = i => i === 52 ? 'Saint-Maximin' : i === 53 ? 'Llanfairpwll' : cities[i][0];
  const norm = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[-,]/g, ' ');
  const q = s => host.querySelector(s),
    box = q('.night'),
    cv = q('canvas'),
    c = cv.getContext('2d'),
    sel = q('.calendar'),
    input = q('input'),
    res = q('.matches'),
    watch = q('.watch'),
    watchLabel = [...watch.childNodes],
    [prev, next] = host.querySelectorAll('.dates button:not(.calendar)'),
    [reset, minus, plus] = host.querySelectorAll('nav button'),
    tip = q('output');
  q('.close').autofocus = true;
  q('.close').onclick = () => root.close();
  root.addEventListener('keydown', e => e.stopPropagation());
  // Bucket markers once. Only project the visible tiles during pan and zoom.
  const tiles = new Map(), leaders = new Map();
  const names = [];
  let complete = false;
  function indexPlaces() {
    for (let i=names.length;i<cities.length;i++) {
      const [name,a,b,,region] = cities[i];
      names.push(norm(name+' '+region));
      const key = Math.floor(a/5)*72 + Math.floor((b+180)/5)%72;
      if (!tiles.has(key)) tiles.set(key,[]);
      tiles.get(key).push(i);
      const cell = Math.round(a)*360+wrap(Math.round(b));
      if (!leaders.has(cell)) leaders.set(cell,i);
    }
  }
  indexPlaces();
  // Smaller places follow, so the map can open without waiting for them.
  const placesReady = allPlaces().catch(console.warn).then(() => {
    complete = true;
    indexPlaces();
    if (!w) return;
    if (id < 0) render();
    else map();
    if (!res.hidden) find();
  });
  // The closest zoom. The coastlines are too coarse to go nearer.
  const closest = 60;
  let day = dates.indexOf(current),
    id = currentId,
    z = 7,
    lng = currentSite[2],
    lat = currentSite[1],
    exact = null,
    marks = [],
    dots = [],
    w, h, s, sy, pt, north = 60, south = -60, arr = new Uint16Array(43560), rendered = -1;
  if (day < 0) day = dates.indexOf('2026-12-13');
  const style = {
      accent: '#ff8b89',
      labels: true
    },
    raster = document.createElement('canvas');
  raster.width = 360;
  raster.height = 121;
  q('.bar').style.background = 'linear-gradient(to right,' + colors.join(',') + ')';
  for (let t of ['0', '1', '10', '100', '500', '1k', '2k', '4k', '6k', '8k+']) {
    let el = document.createElement('span');
    el.textContent = t;
    q('.ticks').append(el)
  }

  function paint() {
    const ctx = raster.getContext('2d'),
      pixels = ctx.createImageData(360, raster.height);
    for (let i = 0; i < arr.length; i++) {
      let col = palette[Math.min(8000, arr[i])];
      pixels.data.set(col, i * 4);
      pixels.data[i * 4 + 3] = 255
    }
    ctx.putImageData(pixels, 0, 0);
    rendered = day
  }

  function updateProjection() {
    s = w / 360 * z;
    sy = s * 1.22;
    const limit = Math.max(0, 90 - h / 2 / sy);
    lat = Math.max(-limit, Math.min(limit, lat));
  }

  function map() {
    tip.hidden = true;
    w = cv.clientWidth;
    h = cv.clientHeight;
    if (!w || !h) return;
    if (cv.width !== w * 2) cv.width = w * 2;
    if (cv.height !== h * 2) cv.height = h * 2;
    c.setTransform(2, 0, 0, 2, 0, 0);
    updateProjection();
    const X = x => w / 2 + wrap(x - lng) * s,
      Y = y => h / 2 + (lat - y) * sy;
    if (rendered < 0) paint();
    c.fillStyle = '#081419';
    c.fillRect(0, 0, w, h);
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'low';
    c.fillStyle = '#162932';
    c.fillRect(0,Y(90),w,180*sy);
    const mix = Math.min(1,(performance.now()-fadeStart)/220);
    if (mix < 1) {
      for (let i=-1;i<=1;i++) c.drawImage(previous,w/2+(-180.5-lng+i*360)*s,Y(north+.5),360*s,raster.height*sy);
      scheduleMap();
    }
    c.globalAlpha = mix;
    for (let i = -1; i <= 1; i++) c.drawImage(raster, w / 2 + (-180.5 - lng + i * 360) * s, Y(north+.5), 360 *
      s, raster.height * sy);

    c.globalAlpha = 1;
    for (const pole of [1,-1]) {
      const edge = Y(pole>0 ? north+.5 : south-.5);
      if ((pole>0 && edge<0) || (pole<0 && edge>h)) continue;
      c.save();
      c.beginPath();
      c.rect(0,edge,w,Y(90*pole)-edge);
      c.clip();
      c.strokeStyle = '#acc5cf22';
      c.beginPath();
      for (let x=-h;x<w;x+=10) { c.moveTo(x,h); c.lineTo(x+h,0); }
      c.stroke();
      c.restore();
    }
    function lines(data, color, width) {
      c.beginPath();
      for (const line of data) {
        let last;
        for (const [a, b] of line) {
          let x = X(a),
            y = Y(b);
          if (Math.abs(b) > 90) {
            last = undefined;
            continue
          }
          if (last === undefined || Math.abs(x - last) > 180 * s) c.moveTo(x, y);
          else c.lineTo(x, y);
          last = x
        }
      }
      c.lineWidth = width;
      c.strokeStyle = color;
      c.stroke()
    }
    if (z > 2) lines(us, '#15203388', .85);
    lines(borders, '#0d172873', 1.9);
    lines(borders, '#f3f6ff95', .8);

    function dot(x, y, r, color) {
      c.beginPath();
      c.arc(x, y, r, 0, 7);
      c.fillStyle = color;
      c.fill()
    }
    const x = X(pt[2]),
      y = Y(pt[1]),
      visible = x >= 0 && x <= w && y > 0 && y < h;
    dots = [];
    marks = [];
    const blocked = [
      [w - 154, h - 62, 154, 62]
    ];
    const fits = (a, b, l, m) => a > 4 && b > 4 && a + l < w - 4 && b + m < h - 4 && !blocked.some(([u, v,
      r, f
    ]) => a < u + r + 4 && a + l > u - 4 && b < v + f + 4 && b + m > v - 4);
    const points = [], seen = new Set();
    const dx = w/(2*s), dy = h/(2*sy);
    for (let j=Math.floor((lat-dy)/5);j<=Math.floor((lat+dy)/5);j++) {
      for (let k=Math.floor((lng+180-dx)/5);k<=Math.floor((lng+180+dx)/5);k++) {
        const key = j*72 + (k+72)%72;
        if (seen.has(key)) continue;
        seen.add(key);
        const tile = tiles.get(key);
        if (!tile) continue;
        let left = Math.max(1,Math.round(z*z/12));
        for (const i of tile) {
          if (i===id) continue;
          const x=X(cities[i][2]), y=Y(cities[i][1]);
          if (x<4 || x>w-4 || y<4 || y>h-4) continue;
          points.push({x,y,i,name:short(i),v:estimate(i)});
          if (!--left) break;
        }
      }
    }
    points.sort((a,b)=>a.i-b.i);
    points.length = Math.min(points.length, Math.ceil(w*h/2400));
    if (visible) {
      blocked.push([x - 10, y - 10, 20, 20]);
      let txt = id >= 0 ? short(id) : pt[0].length > 29 ? 'Selected location' : pt[0];
      c.font = '650 13px system-ui';
      let len = c.measureText(txt).width + 22,
        left = Math.max(4, Math.min(w - len - 4, x - len / 2)),
        top = y > 48 ? y - 44 : y + 14;
      if (left + len > w - 148 && top + 28 > h - 62) top = h - 98;
      c.strokeStyle = '#101b22';
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x, top + 14);
      c.stroke();
      c.fillStyle = '#0c191e';
      c.beginPath();
      c.roundRect(left, top, len, 29, 8);
      c.fill();
      c.fillStyle = '#fff';
      c.textAlign = 'center';
      c.fillText(txt, left + len / 2, top + 19);
      blocked.push([left, top, len, 29]);
      marks.push([left, top, len, 29, id]);
      dot(x, y, 10, '#10171c');
      const pulse = (performance.now()-pinStart)/370;
      if (!reduce.matches && pulse<1) {
        dot(x,y,9+13*pulse,'rgba(255,139,137,'+(.5*(1-pulse))+')');
        scheduleMap();
      }
      dot(x, y, 8, '#fff');
      dot(x, y, 5.5, style.accent);
      dot(x, y, 2.3, '#15191f')
    }
    for (let p of points) {
      if (!fits(p.x - 3, p.y - 3, 6, 6)) continue;
      dots.push(p);
      blocked.push([p.x - 3, p.y - 3, 6, 6]);
      dot(p.x, p.y, 4, '#101923');
      dot(p.x, p.y, 2.45, '#fff')
    }
    if (z > 2 && style.labels)
      for (let p of dots) {
        if (marks.length >= (w < 460 ? 4 : 7)) break;

        let txt = p.name + (p.v ? '  ' + fmt(p.v) : '');
        c.font = '550 12px system-ui';
        let len = c.measureText(txt).width + 14;
        for (let [a, b] of [
            [p.x + 10, p.y - 11],
            [p.x - len - 10, p.y - 11],
            [p.x - len / 2, p.y + 11],
            [p.x - len / 2, p.y - 33]
          ]) {
          if (!fits(a, b, len, 22)) continue;
          blocked.push([a, b, len, 22]);
          marks.push([a, b, len, 22, p.i]);
          c.fillStyle = '#0a141eda';
          c.beginPath();
          c.roundRect(a, b, len, 22, 6);
          c.fill();
          c.fillStyle = '#f8fbfb';
          c.textAlign = 'left';
          c.fillText(txt, a + 7, b + 15);
          break
        }
      }
    plus.disabled = z >= closest;
    minus.disabled = z <= 1;
  }

  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let motion, velocity, pinStart = -Infinity, fadeStart = -Infinity, delay;
  const previous = raster.cloneNode();
  function stop() { cancelAnimationFrame(motion); velocity = null; }
  function fly(a,b,zoom) {
    stop();
    const t0=performance.now(), y=lat, x=lng, scale=z;
    function step() {
      const u = reduce.matches ? 1 : Math.min(1,(performance.now()-t0)/320);
      const f = 1-(1-u)**3;
      lat=y+(a-y)*f;
      lng=wrap(x+wrap(b-x)*f);
      z=scale+(zoom-scale)*f;
      scheduleMap();
      if (u<1) motion=requestAnimationFrame(step);
    }
    step();
  }
  function choose(i, focus = true) {
    id = i;
    res.hidden = true;
    input.value = '';
    input.blur();
    if (focus) fly(cities[i][1],cities[i][2],Math.max(innerWidth<500?12:7,Math.min(20,z)));
    render()
  }

  function option(parent, text, n, fn, region) {
    let b = document.createElement('button'),
      label = document.createElement('span');
    label.className = 'label';
    label.textContent = text;
    if (region) {
      let sub = document.createElement('small');
      sub.textContent = region;
      label.append(sub)
    }
    let count = document.createElement('b');
    count.textContent = n == null ? '' : fmt(n);
    b.append(label, count, next.firstElementChild.cloneNode(true));
    b.onclick = fn;
    parent.append(b)
  }

  let gridDay = -1, request, timer;
  function estimate(i) {
    const [,a,b] = cities[i];
    return arr[(north-Math.round(a))*360 + wrap(Math.round(b))+180] || 0;
  }
  function render(retried = false) {
    request?.abort();
    clearTimeout(timer);
    request = new AbortController();
    const {signal} = request, key = dates[day];
    q('.dates span').textContent = date(day);
    prev.disabled = day === 0;
    next.disabled = day === dates.length-1;
    cv.setAttribute("aria-busy",String(gridDay!==day));
    const site = cities[id] || point(...exact,cities);
    const [name,a,b,,region] = site, remote = !region;
    if (!pt || pt[1]!==a || pt[2]!==b) pinStart = performance.now();
    pt = [name, a, b];
    q('h2').textContent = name.replace('Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch',
      'Llanfairpwllgwyngyll​gogerychwyrndrobwll​llantysiliogogogoch');
    q('h2').className = name.length > 18 ? 'long' : '';
    q('.region').textContent = region;
    q('.region').hidden = !region;
    q('.coords').hidden = false;
    q('.coords').textContent = coords(a, b);
    const stat = q('.stat span'), total = q('.stat strong'), panel = q('.options');
    panel.inert = true;
    panel.setAttribute('aria-busy','true');
    function clearOptions() {
      panel.replaceChildren();
      panel.inert = false;
      panel.setAttribute('aria-busy','false');
      q('h3').textContent = '';
    }
    total.hidden = true;
    watch.disabled = true;
    watch.hidden = false;
    watch.onclick = null;
    watch.replaceChildren(...watchLabel);
    // A retry disables the focused button, so give focus back unless it has moved on.
    const keepFocus = () => {
      if (retried && [document.body,root,watch].includes(document.activeElement)) watch.focus({preventScroll:true});
    };
    stat.textContent = '';
    clearTimeout(delay);
    delay = setTimeout(()=>{stat.textContent='Checking this night…';},300);
    function explainEdge() {
      q('.message').textContent = a>north || a<south ? 'Outside the coverage grid. Counts here use the replay.' : '';
    }
    explainEdge();
    map();
    let suggested = false;
    function rank() {
      if (suggested) return;
      clearOptions();
      const ranked = [...leaders.values()].filter(i => i!==id && estimate(i)).sort((a,b)=>estimate(b)-estimate(a));
      if (ranked.length) q('h3').textContent = 'Top cities this night';
      for (const i of ranked.slice(0,3)) option(panel,cities[i][0],estimate(i),()=>choose(i));
    }
    timer = setTimeout(() => {
      const rankAll = () => placesReady.then(() => { if (!signal.aborted) rank(); });
      if (gridDay === day) rankAll();
      else coverage(key,signal).then(({counts,north:top,south:bottom,rows,columns,step,west}) => {
        if (columns!==360 || step!==1 || west!==-180) throw Error("Unsupported grid");
        south=bottom;
        if (signal.aborted) return;
        if (gridDay>=0 && north===top && !reduce.matches) {
          previous.getContext('2d').drawImage(raster,0,0);
          fadeStart = performance.now();
        }
        if (north!==top) {
          north=top;
          raster.height=previous.height=rows;
          fadeStart=-Infinity;
        }
        explainEdge();
        cv.setAttribute('aria-busy','false');
        arr = counts;
        gridDay = day;
        rendered = -1;
        map();
        rankAll();
      }).catch(() => {
        if (!signal.aborted) {
          cv.setAttribute('aria-busy','false');
          if (!suggested) clearOptions();
          arr.fill(0); gridDay = rendered = -1; fadeStart = -Infinity; map();
          q('.message').textContent = 'Coverage map unavailable for this night';
        }
      });
      load(key,site,signal).then(data => {
        if (signal.aborted) return;
        clearTimeout(delay);
        const n = countVisible(data);
        pt[3] = n;
        if (n < 10) localHistory(site,base).then(history => {
          if (signal.aborted || !history) return;
          const better = history.picks.filter(p=>!p.fire && p.date!==key && p.count>=Math.max(10,3*n));
          if (!better.length) return;
          suggested = true;
          clearOptions();
          q('h3').textContent = 'Busier nights here';
          for (const pick of better.slice(0,3)) {
            const j = dates.indexOf(pick.date);
            if (j >= 0) option(panel,date(j),pick.count,()=>{day=j; render();});
          }
        });
        total.textContent = fmt(n);
        total.hidden = watch.disabled = !n;
        if (n) keepFocus();
        stat.textContent = n ? (n === 1 ? 'recorded meteor' : 'recorded meteors') :
          'No meteors recorded here that night';
        watch.onclick = () => {
          if (key === current && id === currentId && a === currentSite[1] && b === currentSite[2]) root.close();
          else {
            window.replayMetric?.("place_watched");   // never which place
            play(key,id,site);
          }
        };
      }).catch(e => {
        if (signal.aborted) return;
        clearTimeout(delay);
        const reason = ({
          NOT_SETTLED:'Recordings are still being processed',
          NOT_BUILT:day>=dates.length-3 ? 'Recordings are still being processed' : 'This night is unavailable here',
          NO_SUNSET:'No sunset-to-sunrise replay here'
        })[e.code];
        stat.textContent = reason || 'Couldn’t load this night';
        if (reason) return;
        // Loading can work a moment later, so the main button repeats the request for the same place and night.
        watch.textContent = 'Try again';
        watch.disabled = false;
        keepFocus();
        watch.onclick = () => render(true);
      });
    },150);
  }

  function find() {
    res.replaceChildren();
    const search = norm(input.value.trim());
    const matches = [];
    const prefix = [], other = [];
    for (let i=0;i<names.length && matches.length<5;i++) {
      if (!names[i].includes(search)) continue;
      if (names[i].startsWith(search)) {
        if (norm(cities[i][0])===search) matches.push(i);
        else if (prefix.length<5) prefix.push(i);
      } else if (other.length<5) other.push(i);
      if (!search && prefix.length===5) break;
    }
    matches.push(...prefix,...other);
    for (const i of matches.slice(0,5)) option(res,cities[i][0],null,()=>choose(i),cities[i][4]);
    if (!matches.length) res.textContent = complete ? 'No matches' : 'Searching…';
    res.hidden = false;
  }
  input.oninput = input.onfocus = input.onclick = find;
  input.onkeydown = e => {
    if (e.key === 'Escape') {
      res.hidden = true;
      input.blur()
    }
    if (e.key === 'Enter') res.querySelector('button')?.click();
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      res.querySelector('button')?.focus()
    }
  };
  const credits = q('.credits'),
    about = q('.about');

  function showInfo(on) {
    credits.hidden = !on;
    about.setAttribute('aria-expanded', String(on))
  }
  about.onclick = () => showInfo(credits.hidden);
  box.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (!credits.hidden) e.preventDefault();
      showInfo(false);
      res.hidden = true
    }
  });
  // Safari can move focus to the dialog between mousedown and click.
  // Keep the results mounted until the button has handled the click.
  res.addEventListener('mousedown', e => e.preventDefault());
  box.addEventListener('focusin', e => {
    if (!q('.search').contains(e.target)) res.hidden = true
  });
  box.addEventListener('pointerdown', e => {
    if (!q('.search').contains(e.target)) res.hidden = true;
    if (!q('.legend').contains(e.target)) showInfo(false)
  });
  sel.onclick = () => {
    stop();
    calendar(dates[day], Promise.all([localHistory(pt,base), peakCalendar(cities[id] || pt)]), pt[0], pt[3], key => {
    day = dates.indexOf(key);
    render();
    }, cities[id] || point(pt[1], pt[2], cities));
  };
  prev.onclick = () => {
    day--;
    render()
  };
  next.onclick = () => {
    day++;
    render()
  };
  let frame = 0;
  function scheduleMap() {
    tip.hidden = true;
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      map();
    });
  }

  // Keep the geographic point under the old midpoint under the new one.
  // Update the scales immediately so a burst of events composes in one frame.
  function transform(factor, from, to = from) {
    if (!w || !h || !Number.isFinite(factor) || factor <= 0) return;
    const anchorLon = lng + (from.x - w / 2) / s;
    const anchorLat = lat - (from.y - h / 2) / sy;
    z = Math.min(closest, Math.max(1, z * factor));
    lng = wrap(anchorLon - (to.x - w / 2) * 360 / (w * z));
    lat = anchorLat + (to.y - h / 2) * 360 / (w * z * 1.22);
    updateProjection();
    scheduleMap();
  }

  plus.onclick = () => {
    stop();
    if (z === 1) {
      lat = pt[1];
      lng = pt[2];
    }
    z = Math.min(closest, z * 1.7);
    map();
  };
  minus.onclick = () => {
    stop();
    z = Math.max(1, z / 1.7);
    map();
  };
  reset.onclick = () => {
    stop();
    z = 1;
    lat = lng = 0;
    map();
  };

  const pointers = new Map();
  let tap = null, safari = null;
  function position(e) {
    const rect = cv.getBoundingClientRect();
    return {x: e.clientX - rect.left, y: e.clientY - rect.top};
  }

  cv.addEventListener('wheel', e => {
    // A regular scroll must still reach the controls in short windows.
    if (!e.ctrlKey && root.scrollHeight > root.clientHeight + 1) return;
    e.preventDefault();
    if (safari || pointers.size) return;
    stop();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? h : 1;
    transform(Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0015)), position(e));
  }, {passive: false});

  // macOS Safari reports trackpad magnification as cumulative gesture scale.
  // iOS may also emit these events during an existing two-pointer pinch.
  cv.addEventListener('gesturestart', e => {
    e.preventDefault();
    if (!pointers.size) safari = {anchor: position(e), scale: 1};
  }, {passive: false});
  cv.addEventListener('gesturechange', e => {
    e.preventDefault();
    if (!safari || pointers.size || !(e.scale > 0)) return;
    transform(e.scale / safari.scale, safari.anchor);
    safari.scale = e.scale;
  }, {passive: false});
  cv.addEventListener('gestureend', e => {
    e.preventDefault();
    safari = null;
  }, {passive: false});

  function midpoint() {
    const [a, b] = pointers.values();
    if (!b) return {...a, distance: 1};
    return {
      x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
    };
  }
  root.addEventListener('close', () => {
    pointers.clear();
    stop();
    safari = tap = null;
  });
  cv.onpointerdown = e => {
    if (e.button !== 0) return;
    tip.hidden = true;
    safari = null;
    stop();
    cv.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, position(e));
    tap = pointers.size === 1 ? position(e) : null;
  };
  cv.onpointermove = e => {
    tip.hidden = true;
    if (!pointers.size && e.pointerType === 'mouse') {
      let a = Math.round(lat - (e.offsetY - h / 2) / sy),
        b = wrap(Math.round(lng + (e.offsetX - w / 2) / s));
      if (a >= south && a <= north) {
        let hit = dots.find(p => Math.hypot(e.offsetX - p.x, e.offsetY - p.y) < 9);
        tip.textContent = hit ? short(hit.i) + ' · ' + fmt(hit.v) + ' on grid' : fmt(arr[(north - a) * 360 + b + 180]) +
          ' on grid';
        tip.style.left = Math.max(0, Math.min(w - 165, e.offsetX + 12)) + 'px';
        tip.style.top = Math.max(0, e.offsetY - 36) + 'px';
        tip.hidden = false
      }
    }
    if (!pointers.has(e.pointerId)) return;
    const point = position(e), last = pointers.get(e.pointerId);
    if (tap && Math.hypot(point.x - tap.x, point.y - tap.y) <= 6) return;
    if (e.pointerType==='touch' && pointers.size===1 && !reduce.matches) {
      const dt = Math.max(10,e.timeStamp-(last.time || e.timeStamp-16));
      velocity = {x:(point.x-last.x)/dt,y:(point.y-last.y)/dt,time:e.timeStamp};
    }
    point.time = e.timeStamp;
    tap = null;
    const from = midpoint();
    pointers.set(e.pointerId, point);
    const to = midpoint();
    transform(to.distance / from.distance, from, to);
  };
  cv.onpointerleave = () => tip.hidden = true;
  cv.onpointercancel = cv.onlostpointercapture = e => {
    if (pointers.delete(e.pointerId)) tap = null;
  };
  cv.onpointerup = e => {
    if (!pointers.delete(e.pointerId)) return;
    const start = tap, end = position(e);
    tap = null;
    if (!start && !pointers.size && velocity && e.timeStamp-velocity.time<70) {
      const t0 = performance.now(), {x,y} = velocity;
      const offset = Math.min(145,220/Math.max(.01,Math.hypot(x,y)));
      const a=lat, b=lng;
      function glide() {
        const u = Math.min(1,(performance.now()-t0)/360);
        const f = offset*(1-(1-u)**3);
        lat = a+y*f/sy; lng = wrap(b-x*f/s);
        scheduleMap();
        if (u<1) motion=requestAnimationFrame(glide);
      }
      glide();
    }
    if (!start || Math.hypot(end.x - start.x, end.y - start.y) > 6) return;
    let x = e.offsetX,
      y = e.offsetY,
      hit = marks.find(([a, b, l, m]) => x >= a && x <= a + l && y >= b && y <= b + m);
    if (hit) {
      if (hit[4] >= 0) choose(hit[4], false);
      return
    }
    let a = lat - (y - h / 2) / sy,
      b = wrap(lng + (x - w / 2) / s);
    if (Math.abs(a) > 90) return;
    if (Math.hypot(wrap(pt[2] - b) * s, (pt[1] - a) * sy) < 10) return;
    let dot = dots.slice().sort((p, q) => Math.hypot(x - p.x, y - p.y) - Math.hypot(x - q.x, y - q.y))[0];
    if (dot && Math.hypot(x - dot.x, y - dot.y) < (e.pointerType === 'touch' ? 19 : 9)) return choose(dot
      .i, z === 1);
    exact = [a, b];
    id = -1;
    input.value = '';
    render()
  };

  new ResizeObserver(map).observe(cv);
  root.onclose = () => { clearTimeout(delay); clearTimeout(timer); request?.abort(); };
  return calendarOnly => {

    id = currentId;
    exact = currentSite.slice(1,3);
    [lat,lng] = exact;
    input.value = '';
    res.hidden = true;
    day = dates.indexOf(current);
    if (day < 0) day = dates.length-1;
    showInfo(false);
    render();
    root.showModal();
    root.scrollTop = 0;
    if (calendarOnly) return sel.click();
    q('.close').focus({
      preventScroll: true
    })
  }
}

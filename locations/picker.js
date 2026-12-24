import {peakCalendar} from './world.js';
import {localHistory} from './highlights.js';
// Local pilot only. No coordinates or search strings are sent to analytics.
async function resource(file, type) {
  const response = await fetch('locations/' + file);
  if (!response.ok) throw Error(file);
  return response[type]();
}
import {dates,catalogReady,coverage,point,load,watch as play} from './world.js';
export async function mount(root, current, currentId, currentSite, calendar, countVisible) {
  const [cities,[topo, states],html] = await Promise.all([
    catalogReady(), resource('boundaries.json','json'), resource('picker.html','text')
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
    [prev, next] = host.querySelectorAll('.dates button:not(.calendar)'),
    [reset, minus, plus] = host.querySelectorAll('nav button'),
    tip = q('output');
  q('.close').autofocus = true;
  q('.close').onclick = () => root.close();
  root.addEventListener('keydown', e => e.stopPropagation());
  const names = cities.map(c => norm(c[0]+' '+c[4]));
  let day = dates.indexOf(current),
    id = currentId,
    z = 7,
    lng = currentSite[2],
    lat = currentSite[1],
    exact = null,
    marks = [],
    dots = [],
    w, h, s, sy, pt, arr = new Uint16Array(43560), rendered = -1;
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
      pixels = ctx.createImageData(360, 121);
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
    if (rendered !== day) paint();
    c.fillStyle = '#081419';
    c.fillRect(0, 0, w, h);
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'low';
    for (let i = -1; i <= 1; i++) c.drawImage(raster, w / 2 + (-180.5 - lng + i * 360) * s, Y(60.5), 360 *
      s, 121 * sy);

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
    const points = cities.slice(0,z > 24 ? 2500 : 500).map(([name, a, b], i) => ({
      x: X(b),
      y: Y(a),
      i,
      name: short(i),
      v: estimate(i)
    })).filter(p => p.i !== id && p.x > 4 && p.x < w - 4 && p.y > 4 && p.y < h - 4).sort((a, b) => b.v - a
      .v);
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
        if (!p.v) continue;
        let txt = p.name + '  ' + fmt(p.v);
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
    plus.disabled = z >= 28;
    minus.disabled = z <= 1;
  }

  function choose(i, focus = true) {
    id = i;
    res.hidden = true;
    input.value = '';
    input.blur();
    if (focus) {
      z = Math.max(innerWidth < 500 ? 12 : 7, Math.min(13, z));
      lat = cities[i][1];
      lng = cities[i][2]
    }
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
    return arr[(60-Math.round(a))*360 + wrap(Math.round(b))+180] || 0;
  }
  function render() {
    request?.abort();
    clearTimeout(timer);
    request = new AbortController();
    const {signal} = request, key = dates[day];
    q('.dates span').textContent = date(day);
    prev.disabled = day === 0;
    next.disabled = day === dates.length-1;
    if (gridDay !== day) { arr.fill(0); rendered = gridDay = -1; }
    const site = cities[id] || point(...exact,cities);
    const [name,a,b,,region] = site, remote = !region;
    pt = [name, a, b];
    q('h2').textContent = name.replace('Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch',
      'Llanfairpwllgwyngyll​gogerychwyrndrobwll​llantysiliogogogoch');
    q('h2').className = remote ? 'remote' : name.length > 18 ? 'long' : '';
    q('.region').textContent = region;
    q('.region').hidden = !region;
    q('.coords').hidden = remote;
    q('.coords').textContent = coords(a, b);
    const stat = q('.stat span'), total = q('.stat strong'), panel = q('.options');
    panel.replaceChildren();
    q('h3').textContent = '';
    total.hidden = watch.hidden = true;
    stat.textContent = 'Checking this night…';
    q('.message').textContent = Math.abs(a) > 60 ? 'The coverage map ends at 60° latitude. Counts here use the replay.' : '';
    map();
    let suggested = false;
    function rank() {
      if (suggested) return;
      // Keep the largest city in each grid cell so suburbs don't repeat the same reading.
      const cells = new Map();
      for (let i=0; i<cities.length; i++) {
        const cell = Math.round(cities[i][1])*360 + wrap(Math.round(cities[i][2]));
        if (estimate(i) && !cells.has(cell)) cells.set(cell,i);
      }
      const ranked = [...cells.values()].filter(i => i !== id).sort((a,b) => estimate(b)-estimate(a));
      if (ranked.length) q('h3').textContent = 'Top cities by estimated meteor count';
      for (const i of ranked.slice(0,3)) option(panel,cities[i][0],estimate(i),()=>choose(i));
    }
    timer = setTimeout(() => {
      if (gridDay === day) rank();
      else coverage(key,signal).then(({counts}) => {
        if (signal.aborted) return;
        arr = counts;
        gridDay = day;
        rendered = -1;
        map();
        rank();
      }).catch(() => {
        if (!signal.aborted) q('.message').textContent = 'Coverage map unavailable for this night';
      });
      load(key,site,signal).then(data => {
        if (signal.aborted) return;
        const n = countVisible(data);
        pt[3] = n;
        if (n < 10) localHistory(site).then(history => {
          if (signal.aborted || !history) return;
          const better = history.picks.filter(p=>!p.fire && p.date!==key && p.count>=Math.max(10,3*n));
          if (!better.length) return;
          suggested = true;
          panel.replaceChildren();
          q('h3').textContent = 'Busier nights here by estimated count';
          for (const pick of better.slice(0,3)) {
            const j = dates.indexOf(pick.date);
            if (j >= 0) option(panel,date(j),pick.count,()=>{day=j; render();});
          }
        });
        total.textContent = fmt(n);
        total.hidden = watch.hidden = !n;
        stat.textContent = n ? (n === 1 ? 'recorded meteor' : 'recorded meteors') :
          'No meteors recorded here that night';
        watch.onclick = () => {
          if (key === current && id === currentId && a === currentSite[1] && b === currentSite[2]) root.close();
          else play(key,id,site);
        };
      }).catch(e => {
        if (!signal.aborted) stat.textContent = ({
          NOT_SETTLED:'Recordings are still being processed',
          NOT_BUILT:'This night is unavailable here',
          NO_SUNSET:'No sunset-to-sunrise replay here'
        })[e.code] || 'Couldn’t load this night. Try again.';
      });
    },150);
  }

  function find() {
    res.replaceChildren();
    const search = norm(input.value.trim());
    const matches = [];
    for (let i=0;i<names.length;i++) if (names[i].includes(search)) matches.push(i);
    if (search) {
      const score = i => norm(cities[i][0]) === search ? 0 : names[i].startsWith(search) ? 1 : 2;
      matches.sort((a,b) => score(a)-score(b));
    }
    for (const i of matches.slice(0,5)) option(res,cities[i][0],null,()=>choose(i),cities[i][4]);
    if (!matches.length) res.textContent = 'No matches';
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
  sel.onclick = () => calendar(dates[day], Promise.all([localHistory(pt), peakCalendar(cities[id] || pt)]), pt[0], pt[3], key => {
    day = dates.indexOf(key);
    render();
  });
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
    z = Math.min(28, Math.max(1, z * factor));
    lng = wrap(anchorLon - (to.x - w / 2) * 360 / (w * z));
    lat = anchorLat + (to.y - h / 2) * 360 / (w * z * 1.22);
    updateProjection();
    scheduleMap();
  }

  plus.onclick = () => {
    if (z === 1) {
      lat = pt[1];
      lng = pt[2];
    }
    z = Math.min(28, z * 1.7);
    map();
  };
  minus.onclick = () => {
    z = Math.max(1, z / 1.7);
    map();
  };
  reset.onclick = () => {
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
    safari = tap = null;
  });
  cv.onpointerdown = e => {
    if (e.button !== 0) return;
    tip.hidden = true;
    safari = null;
    cv.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, position(e));
    tap = pointers.size === 1 ? position(e) : null;
  };
  cv.onpointermove = e => {
    tip.hidden = true;
    if (!pointers.size && e.pointerType === 'mouse') {
      let a = Math.round(lat - (e.offsetY - h / 2) / sy),
        b = wrap(Math.round(lng + (e.offsetX - w / 2) / s));
      if (Math.abs(a) <= 60) {
        let hit = dots.find(p => Math.hypot(e.offsetX - p.x, e.offsetY - p.y) < 9);
        tip.textContent = hit ? short(hit.i) + ' ' + fmt(hit.v) : fmt(arr[(60 - a) * 360 + b + 180]) +
          ' on grid';
        tip.style.left = Math.max(0, Math.min(w - 165, e.offsetX + 12)) + 'px';
        tip.style.top = Math.max(0, e.offsetY - 36) + 'px';
        tip.hidden = false
      }
    }
    if (!pointers.has(e.pointerId)) return;
    const point = position(e);
    if (tap && Math.hypot(point.x - tap.x, point.y - tap.y) <= 6) return;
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
    if (dot && Math.hypot(x - dot.x, y - dot.y) < (e.pointerType === 'touch' ? 14 : 8)) return choose(dot
      .i, z === 1);
    exact = [a, b];
    id = -1;
    input.value = '';
    render()
  };

  new ResizeObserver(map).observe(cv);
  root.onclose = () => { clearTimeout(timer); request?.abort(); };
  return calendarOnly => {

    id = currentId;
    exact = currentSite.slice(1,3);
    [lat,lng] = exact;
    input.value = '';
    res.hidden = true;
    day = Math.max(0,dates.indexOf(current));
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

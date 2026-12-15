/* Bordeaux Live — planificateur d'itinéraires.
   Calcul local (algorithme RAPTOR) sur les horaires théoriques TBM (data/timetable.json),
   avec retards temps réel affichés quand la course est dans le flux GTFS-RT. */
(() => {
'use strict';
const BL = window.BL = window.BL || {};
const $ = (s) => document.querySelector(s);

const WALK_SPEED = 1.2;      // m/s, avec un facteur de détour
const WALK_DETOUR = 1.25;
const MAX_ACCESS = 900;      // m à pied pour rejoindre le premier arrêt / depuis le dernier
const MAX_TRANSFER = 450;    // m à pied entre deux arrêts lors d'une correspondance
const CHANGE_S = 60;         // marge de correspondance dans une même station
const MAX_ROUNDS = 5;        // 4 correspondances max
const INF = 1e12;

/* ---------------- Données ---------------- */
let TT = null, ttPromise = null;
function loadTT() {
  if (!ttPromise) ttPromise = (async () => {
    const r = await fetch('data/timetable.json');
    if (!r.ok) throw new Error('horaires HTTP ' + r.status);
    const t = await r.json();
    const N = t.stations.length;
    t.sidx = new Map(t.stations.map((s, i) => [s, i]));
    t.coord = t.stations.map((s) => { const st = BL.STOPS[s]; return st ? BL.toM([st.lon, st.lat]) : null; });
    t.routesAt = Array.from({ length: N }, () => []);
    t.patterns.forEach((p, pi) => {
      p.s.forEach((s, pos) => t.routesAt[s].push(pi, pos));
      const L = p.s.length; p.minOff = new Array(L).fill(INF); p.maxOff = new Array(L).fill(0);
      for (const tr of p.t) { const o = t.offsets[tr[1]]; for (let i = 0; i < L; i++) { if (o[i] < p.minOff[i]) p.minOff[i] = o[i]; if (o[i] > p.maxOff[i]) p.maxOff[i] = o[i]; } }
    });
    // grille spatiale pour les trajets à pied
    t.grid = new Map(); const C = 500;
    t.coord.forEach((c, i) => { if (!c) return; const k = `${Math.floor(c[0] / C)},${Math.floor(c[1] / C)}`; (t.grid.get(k) || t.grid.set(k, []).get(k)).push(i); });
    t.near = (p, R) => { const out = []; const gx = Math.floor(p[0] / C), gy = Math.floor(p[1] / C), n = Math.ceil(R / C);
      for (let x = gx - n; x <= gx + n; x++) for (let y = gy - n; y <= gy + n; y++) for (const i of t.grid.get(`${x},${y}`) || []) {
        const d = Math.hypot(t.coord[i][0] - p[0], t.coord[i][1] - p[1]); if (d <= R) out.push([i, d]); }
      return out; };
    t.foot = Array.from({ length: N }, (_, i) => t.coord[i] ? t.near(t.coord[i], MAX_TRANSFER).filter(([j]) => j !== i).map(([j, d]) => [j, walkS(d)]) : []);
    TT = t; return t;
  })().catch((e) => { ttPromise = null; throw e; });
  return ttPromise;
}
const walkS = (d) => Math.round(d * WALK_DETOUR / WALK_SPEED);

/* Heure de Paris */
const fmtParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
function paris(date) {
  const p = Object.fromEntries(fmtParts.formatToParts(date).map((x) => [x.type, x.value]));
  return { ymd: p.year + p.month + p.day, secs: +p.hour * 3600 + +p.minute * 60 + +p.second };
}
const hhmm = (s) => { s = ((Math.round(s / 60) % 1440) + 1440) % 1440; return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const dur = (s) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };

/* ---------------- RAPTOR ---------------- */
function raptor(access, egress, day, t0) {
  const t = TT, N = t.stations.length, P = t.patterns, OFF = t.offsets, SV = t.services;
  const bitToday = 2 ** day, bitPrev = day > 0 ? 2 ** (day - 1) : 0;
  const runs = (sv, bit) => bit && Math.floor(SV[sv] / bit) % 2 === 1;
  const best = new Float64Array(N).fill(INF);
  const tau = [new Float64Array(N).fill(INF)], par = [new Map()];
  let marked = new Set();
  for (const [s, w] of access) { tau[0][s] = t0 + w; best[s] = t0 + w; par[0].set(s, { access: w }); marked.add(s); }
  let bestTarget = INF;
  const results = [];
  const time = (tr, pos) => P[tr.p].t[tr.i][0] + OFF[P[tr.p].t[tr.i][1]][pos] + tr.shift;

  function earliest(pi, pos, after) {
    const p = P[pi], T = p.t; let bestTr = null, bestT = INF;
    for (const [bit, shift] of [[bitToday, 0], [bitPrev, -86400]]) {
      if (!bit) continue;
      const lo0 = after - shift - p.maxOff[pos];
      let lo = 0, hi = T.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (T[m][0] < lo0) lo = m + 1; else hi = m; }
      for (let i = lo; i < T.length; i++) {
        const st = T[i][0] + shift;
        if (st + p.minOff[pos] >= bestT) break;
        if (!runs(T[i][2], bit)) continue;
        const d = st + OFF[T[i][1]][pos];
        if (d >= after && d < bestT) { bestT = d; bestTr = { p: pi, i, shift }; }
      }
    }
    return bestTr;
  }

  for (let k = 1; k <= MAX_ROUNDS && marked.size; k++) {
    const prev = tau[k - 1], prevPar = par[k - 1];
    const cur = new Float64Array(N).fill(INF), curPar = new Map();
    tau.push(cur); par.push(curPar);
    const Q = new Map();
    for (const s of marked) { const R = t.routesAt[s]; for (let j = 0; j < R.length; j += 2) { const q = Q.get(R[j]); if (q == null || R[j + 1] < q) Q.set(R[j], R[j + 1]); } }
    const newMarked = new Set();
    for (const [pi, start] of Q) {
      const p = P[pi]; let tr = null, boardPos = -1;
      for (let pos = start; pos < p.s.length; pos++) {
        const s = p.s[pos];
        if (tr) {
          const a = time(tr, pos);
          if (a < Math.min(best[s], bestTarget)) { cur[s] = a; best[s] = a; curPar.set(s, { tr, boardPos, alightPos: pos }); newMarked.add(s); }
        }
        if (prev[s] < INF) {
          const ready = prev[s] + (prevPar.get(s)?.tr ? CHANGE_S : 0);
          if (!tr || ready <= time(tr, pos)) { const n = earliest(pi, pos, ready); if (n && (!tr || time(n, pos) < time(tr, pos))) { tr = n; boardPos = pos; } }
        }
      }
    }
    // correspondances à pied
    for (const s of [...newMarked]) for (const [n, w] of (curPar.get(s).tr ? t.foot[s] : [])) {
      const a = cur[s] + w;
      if (a < Math.min(best[n], bestTarget)) { cur[n] = a; best[n] = a; curPar.set(n, { walkFrom: s, w }); newMarked.add(n); }
    }
    marked = newMarked;
    // arrivée
    let bk = INF, bs = -1;
    for (const [s, w] of egress) if (cur[s] + w < bk) { bk = cur[s] + w; bs = s; }
    if (bk < bestTarget) { bestTarget = bk; results.push(rebuild(k, bs, egress.get(bs), tau, par)); }
  }
  return results;
}
function rebuild(k, s, egressW, tau, par) {
  const legs = [{ type: 'walk', to: null, from: s, w: egressW, end: true }];
  let cur = s;
  while (k > 0) {
    let pr = par[k].get(cur);
    if (pr.walkFrom != null) { legs.push({ type: 'walk', from: pr.walkFrom, to: cur, w: pr.w }); cur = pr.walkFrom; pr = par[k].get(cur); }
    const p = TT.patterns[pr.tr.p];
    legs.push({ type: 'ride', tr: pr.tr, boardPos: pr.boardPos, alightPos: pr.alightPos, from: p.s[pr.boardPos], to: cur });
    cur = p.s[pr.boardPos]; k--;
  }
  legs.push({ type: 'walk', from: null, to: cur, w: par[0].get(cur).access, start: true });
  return legs.reverse().filter((l) => l.type === 'ride' || l.w > 30);
}
function decorate(legs, t0) {
  const OFF = TT.offsets;
  let clock = t0;
  const rides = legs.filter((l) => l.type === 'ride');
  for (const l of rides) {
    const p = TT.patterns[l.tr.p], tr = p.t[l.tr.i];
    l.route = p.r; l.trip = tr[3];
    l.dep = tr[0] + OFF[tr[1]][l.boardPos] + l.tr.shift;
    l.arr = tr[0] + OFF[tr[1]][l.alightPos] + l.tr.shift;
    l.stops = l.alightPos - l.boardPos;
    l.head = BL.STOPS[TT.stations[p.s[p.s.length - 1]]]?.name || '';
  }
  // horaires des marches : avant le premier trajet, on part au plus tard
  const first = rides[0];
  const start = first ? first.dep - (legs[0].type === 'walk' ? legs[0].w : 0) : t0;
  clock = start;
  for (const l of legs) {
    if (l.type === 'walk') { l.dep = clock; l.arr = clock + l.w; clock = l.arr; }
    else clock = l.arr;
  }
  if (first && legs[0].type === 'walk') legs[0].arr = first.dep; // on attend à l'arrêt, pas en marchant
  return { legs, dep: start, arr: legs[legs.length - 1].arr, rides: rides.length };
}

async function plan(from, to, day, t0) {
  await loadTT();
  const A = await resolve(from), B = await resolve(to);
  const access = endpoints(A), egress = endpoints(B);
  if (!access.size || !egress.size) throw new Error('Aucun arrêt TBM à proximité.');
  const directM = Math.hypot(A.m[0] - B.m[0], A.m[1] - B.m[1]);
  const options = [], seen = new Set();
  let t = t0;
  for (let run = 0; run < 4 && options.length < 6; run++) {
    const res = raptor(access, egress, day, t);
    if (!res.length) break;
    let nextT = INF;
    for (const legs of res) {
      const o = decorate(legs, t);
      if (o.dep < t0) continue; // garde-fou : jamais de départ avant l'heure demandée
      nextT = Math.min(nextT, o.dep + 60);
      const sig = o.legs.filter((l) => l.type === 'ride').map((l) => l.trip).join('|');
      if (!sig || seen.has(sig)) continue;
      seen.add(sig); options.push(o);
    }
    if (nextT >= INF) break;
    t = Math.max(t + 60, nextT);
  }
  // on garde les options non dominées : arriver plus tôt, ou avec moins de correspondances
  // tri : heure d'arrivée, chaque correspondance « coûte » 5 min, chaque minute de marche 30 s
  const walkOf = (o) => o.legs.reduce((s, l) => s + (l.type === 'walk' ? l.w : 0), 0);
  const score = (o) => o.arr + 300 * Math.max(0, o.rides - 1) + walkOf(o) / 2;
  const kept = options.filter((o, i) => !options.some((x, j) => j !== i && x.dep >= o.dep && x.arr <= o.arr && x.rides <= o.rides && (x.dep > o.dep || x.arr < o.arr || x.rides < o.rides)))
    .sort((a, b) => score(a) - score(b)).slice(0, 5);
  if (directM < 2500) {
    const w = walkS(directM);
    if (!kept.length || w <= kept[0].arr - t0 + 120) kept.unshift({ legs: [{ type: 'walk', w, dep: t0, arr: t0 + w, direct: true }], dep: t0, arr: t0 + w, rides: 0, walkOnly: true });
  }
  return { A, B, options: kept };
}
/* Itinéraire avec une étape : on enchaîne deux calculs (départ → étape, puis étape → arrivée
   en repartant après le temps passé sur place). Chaque option du 1er tronçon reçoit le meilleur 2e tronçon. */
async function planVia(from, via, to, day, t0, stay) {
  const r1 = await plan(from, via, day, t0);
  const out = { A: r1.A, V: r1.B, B: null, options: [] };
  const seen = new Set();
  for (const o1 of r1.options.slice(0, 4)) {
    const r2 = await plan(via, to, day, o1.arr + stay);
    out.B = r2.B;
    const o2 = r2.options[0]; if (!o2) continue;
    const sig = [...o1.legs, ...o2.legs].filter((l) => l.type === 'ride').map((l) => l.trip).join('|') + '#' + o2.dep;
    if (seen.has(sig)) continue; seen.add(sig);
    out.options.push(joinOpts(r1, r2, o1, o2));
  }
  if (!out.B) out.B = await resolve(to);
  out.options.sort((a, b) => a.arr - b.arr || a.rides - b.rides);
  return out;
}
function joinOpts(r1, r2, o1, o2) {
  const ll = (P) => [P.lon, P.lat];
  const mark = (legs, A, B, toVia) => legs.map((l) => {
    const c = { ...l };
    if (c.type === 'walk') { if (c.start || c.direct) c.fromLL = ll(A); if (c.end || c.direct) { c.toLL = ll(B); if (toVia) c.toVia = true; } }
    return c;
  });
  const stayLeg = { type: 'stay', dep: o1.arr, arr: o2.dep, w: o2.dep - o1.arr, label: r1.B.label, ll: ll(r1.B) };
  return { legs: [...mark(o1.legs, r1.A, r1.B, true), stayLeg, ...mark(o2.legs, r2.A, r2.B, false)],
    dep: o1.dep, arr: o2.arr, rides: o1.rides + o2.rides, via: true, stay: stayLeg.w };
}
function endpoints(P) {
  const m = new Map();
  for (const [i, d] of TT.near(P.m, MAX_ACCESS)) m.set(i, walkS(d));
  for (const sid of P.sids || []) { const i = TT.sidx.get(sid); if (i != null) m.set(i, 0); }
  return m;
}
async function resolve(p) {
  if (p.geo) {
    const pos = await new Promise((ok, ko) => navigator.geolocation.getCurrentPosition(ok, () => ko(new Error('Position indisponible : autorisez la géolocalisation.')), { enableHighAccuracy: true, timeout: 10000 }));
    return { ...p, lon: pos.coords.longitude, lat: pos.coords.latitude, m: BL.toM([pos.coords.longitude, pos.coords.latitude]) };
  }
  return { ...p, m: BL.toM([p.lon, p.lat]) };
}

/* ---------------- Temps réel ---------------- */
async function realtimeFor(opt, dayYmd) {
  if (dayYmd !== paris(new Date()).ymd) return;
  let ups; try { ups = await BL.getTripUpdates(); } catch { return; }
  const byTrip = new Map(ups.map((u) => [u.trip, u]));
  const midnight = Date.now() / 1000 - paris(new Date()).secs;
  for (const l of opt.legs) {
    if (l.type !== 'ride') continue;
    const u = byTrip.get(l.trip); if (!u) continue;
    const sid = TT.stations[l.from];
    const st = u.stus.find((x) => BL.CHILD[x.stop] === sid);
    const ev = st && (st.dep || st.arr);
    if (ev?.time) { l.rt = ev.time; l.delay = Math.round((ev.time - (midnight + l.dep)) / 60); }
  }
}

/* ---------------- Carte ---------------- */
const EMPTY = { type: 'FeatureCollection', features: [] };
let planGeo = EMPTY;
function addPlanLayers() {
  const map = BL.map;
  if (!map || map.getSource('plan')) return;
  map.addSource('plan', { type: 'geojson', data: planGeo });
  const before = map.getLayer('veh-3d') ? 'veh-3d' : undefined;
  map.addLayer({ id: 'plan-casing', type: 'line', source: 'plan', filter: ['==', ['get', 't'], 'ride'], layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 6, 16, 14] } }, before);
  map.addLayer({ id: 'plan-ride', type: 'line', source: 'plan', filter: ['==', ['get', 't'], 'ride'], layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.5, 16, 9] } }, before);
  map.addLayer({ id: 'plan-walk', type: 'line', source: 'plan', filter: ['==', ['get', 't'], 'walk'], layout: { 'line-cap': 'round' },
    paint: { 'line-color': '#f2c230', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 16, 4], 'line-dasharray': [0.1, 2] } }, before);
  map.addLayer({ id: 'plan-pts', type: 'circle', source: 'plan', filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-radius': ['case', ['==', ['get', 't'], 'end'], 8, 5], 'circle-color': ['case', ['==', ['get', 't'], 'end'], '#f2c230', '#fff'],
      'circle-stroke-width': 2.5, 'circle-stroke-color': ['coalesce', ['get', 'color'], '#111'] } });
}
function sliceShape(route, a, b) {
  let best = null;
  for (const sh of BL.SHAPES_M[route] || []) {
    const p0 = BL.project(sh, a), p1 = BL.project(sh, b);
    if (p0.dist > 80 || p1.dist > 80 || p1.d <= p0.d) continue;
    const len = p1.d - p0.d;
    if (!best || p0.dist + p1.dist + len * 0.001 < best.score) best = { sh, d0: p0.d, len, score: p0.dist + p1.dist + len * 0.001 };
  }
  if (!best) return [a, b].map(BL.toLL);
  const n = Math.max(2, Math.ceil(best.len / 20)), out = [];
  for (let i = 0; i <= n; i++) out.push(BL.toLL(BL.pointAt(best.sh, best.d0 + best.len * i / n)));
  return out;
}
function drawOption(res, o, fit = true) {
  const feats = [], ll = (i) => { const s = BL.STOPS[TT.stations[i]]; return [s.lon, s.lat]; };
  const A = [res.A.lon, res.A.lat], B = [res.B.lon, res.B.lat];
  o.legs.forEach((l, k) => {
    if (l.type === 'stay') {
      feats.push({ type: 'Feature', properties: { t: 'end', color: '#9b8cff' }, geometry: { type: 'Point', coordinates: l.ll } });
    } else if (l.type === 'walk') {
      const from = l.fromLL || (l.direct || l.start ? A : ll(l.from)), to = l.toLL || (l.direct || l.end ? B : ll(l.to));
      feats.push({ type: 'Feature', properties: { t: 'walk' }, geometry: { type: 'LineString', coordinates: [from, to] } });
    } else {
      const color = BL.ROUTES[l.route]?.color || '#888';
      feats.push({ type: 'Feature', properties: { t: 'ride', color }, geometry: { type: 'LineString', coordinates: sliceShape(l.route, BL.toM(ll(l.from)), BL.toM(ll(l.to))) } });
      feats.push({ type: 'Feature', properties: { t: 'stop', color }, geometry: { type: 'Point', coordinates: ll(l.from) } });
      feats.push({ type: 'Feature', properties: { t: 'stop', color }, geometry: { type: 'Point', coordinates: ll(l.to) } });
    }
  });
  feats.push({ type: 'Feature', properties: { t: 'end', color: '#111' }, geometry: { type: 'Point', coordinates: A } });
  feats.push({ type: 'Feature', properties: { t: 'end', color: '#111' }, geometry: { type: 'Point', coordinates: B } });
  planGeo = { type: 'FeatureCollection', features: feats };
  BL.map.getSource('plan')?.setData(planGeo);
  planRoutes = [...new Set(o.legs.filter((l) => l.type === 'ride').map((l) => l.route))];
  dimNetwork(true);
  if (!fit) return;
  const bb = new maplibregl.LngLatBounds();
  for (const f of feats) (f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates).forEach((c) => bb.extend(c));
  BL.map.fitBounds(bb, { padding: { top: 70, bottom: 70, left: innerWidth > 700 ? 380 : 40, right: innerWidth > 700 ? 380 : 40 }, maxZoom: 16, pitch: BL.state.d3 ? 50 : 0 });
}
/* Pendant un itinéraire : on ne montre que les lignes empruntées (et leurs véhicules),
   en léger retrait pour que le trajet ressorte. */
let planRoutes = [];
function dimNetwork(on) {
  const m = BL.map, dark = BL.state.theme === 'dark';
  BL.state.planRoutes = on ? planRoutes : null;
  BL.applyFilters?.();
  const base = { 'lines-bus': dark ? 0.35 : 0.45, 'lines-bato': 0.8, 'lines-tram': 1, 'lines-tram-casing': 1 };
  for (const [id, op] of Object.entries(base)) if (m.getLayer(id)) m.setPaintProperty(id, 'line-opacity', on ? Math.max(op, 0.5) * 0.55 : op);
}
function clearPlan() { planGeo = EMPTY; BL.map.getSource('plan')?.setData(EMPTY); dimNetwork(false); }

/* ---------------- Interface ---------------- */
const places = { from: null, to: null, via: null };
const FIELD = { from: '#plFrom', to: '#plTo', via: '#plVia' };
const viaOn = () => !$('#plViaRow').hidden;
function showVia(on) {
  $('#plViaRow').hidden = !on; $('#plViaAdd').hidden = on;
  if (!on) { places.via = null; $('#plVia').value = ''; if (places.from && places.to) search(); }
  else $('#plVia').focus();
}
let lastRes = null, lastDay = null, selOpt = 0;

function placeFromStation(sid) {
  const s = BL.STOPS[sid];
  const same = BL.NET.stops.filter((x) => x.name === s.name && Math.hypot(x.lon - s.lon, x.lat - s.lat) < 0.008).map((x) => x.id);
  return { label: s.name, lat: s.lat, lon: s.lon, sids: same };
}
function nearestStationName(lon, lat) {
  let best = null, bd = INF;
  for (const s of BL.NET.stops) { const d = (s.lon - lon) ** 2 + (s.lat - lat) ** 2; if (d < bd) { bd = d; best = s; } }
  return best ? `Près de ${best.name}` : 'Point sur la carte';
}
function setPlace(which, p) {
  places[which] = p;
  const inp = $(FIELD[which]); inp.value = p ? p.label : '';
  updateFavBtn();
}
function openPlanner(show = true) {
  $('#planner').hidden = !show;
  $('#planBtn').classList.toggle('open', show);
  $('#planBtn .chev').textContent = show ? '⌄' : '›';
  if (show) { $('#panel').classList.remove('collapsed'); loadTT().catch(() => {}); initWhen(); }
  else clearPlan();
}
function initWhen() {
  const el = $('#plTime'); if (el.dataset.init) return; el.dataset.init = 1;
  const now = new Date(); const p = paris(now);
  const iso = (ymd, s) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}T${hhmm(s)}`;
  el.value = iso(p.ymd, p.secs);
  loadTT().then((t) => { el.min = iso(t.days[0], 0); el.max = iso(t.days[t.days.length - 1], 86340); }).catch(() => {});
}
function setupField(inputSel, which) {
  const inp = $(inputSel), ul = inp.nextElementSibling; let items = [], idx = -1;
  const idxStops = () => BL.NET.stops.map((s) => ({ s, n: BL.norm(s.name) }));
  let cache = null;
  const run = () => {
    const q = BL.norm(inp.value.trim()); idx = -1;
    cache = cache || idxStops();
    const seen = new Set();
    const st = q ? cache.filter((x) => x.n.includes(q))
      .sort((a, b) => (a.n.startsWith(q) ? 0 : 1) - (b.n.startsWith(q) ? 0 : 1) || a.s.k - b.s.k || a.n.localeCompare(b.n))
      .filter((x) => !seen.has(x.n) && seen.add(x.n)).slice(0, 8) : [];
    items = [{ geo: true }, ...st.map((x) => ({ sid: x.s.id }))];
    ul.innerHTML = items.map((it, i) => it.geo ? `<li data-i="${i}"><span class="ic">◎</span><span>Ma position</span></li>`
      : `<li data-i="${i}"><span>${BL.esc(BL.STOPS[it.sid].name)}</span><span class="sub">${BL.STOPS[it.sid].r.slice(0, 5).map((r) => BL.badge(r)).join('')}</span></li>`).join('');
    ul.classList.add('open');
  };
  const pick = (i) => { const it = items[i]; if (!it) return; ul.classList.remove('open');
    setPlace(which, it.geo ? { label: 'Ma position', geo: true } : placeFromStation(it.sid));
    if (places.from && places.to) search(); else $(which === 'from' ? '#plTo' : '#plFrom').focus(); };  inp.addEventListener('input', () => { places[which] = null; updateFavBtn(); run(); });
  inp.addEventListener('focus', () => { inp.select(); run(); });
  inp.addEventListener('blur', () => setTimeout(() => ul.classList.remove('open'), 150));
  inp.addEventListener('keydown', (e) => {
    const lis = ul.querySelectorAll('li');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + lis.length) % lis.length; lis.forEach((l, i) => l.setAttribute('aria-selected', i === idx)); }
    else if (e.key === 'Enter') pick(idx < 0 ? (items.length > 1 && inp.value ? 1 : 0) : idx);
    else if (e.key === 'Escape') ul.classList.remove('open');
  });
  ul.addEventListener('mousedown', (e) => { const li = e.target.closest('li[data-i]'); if (li) { e.preventDefault(); pick(+li.dataset.i); } });
}
function updateFavBtn() {
  const b = $('#plFav'); const ok = places.from && places.to && !places.from.geo && !places.to.geo;
  b.hidden = !ok; if (!ok) return;
  const on = BL.favTrips?.has({ from: places.from, to: places.to });
  b.textContent = on ? '★' : '☆'; b.classList.toggle('on', !!on);
  b.title = on ? 'Retirer ce trajet des favoris' : 'Enregistrer ce trajet dans les favoris';
}

async function search() {
  const out = $('#plResults');
  if (!places.from || !places.to) { out.innerHTML = '<p class="muted">Choisissez un départ et une arrivée.</p>'; return; }
  out.innerHTML = '<p class="muted">Calcul de l\'itinéraire…</p>';
  try {
    const t = await loadTT();
    let ymd, secs;
    if ($('#plMode').value === 'now') ({ ymd, secs } = paris(new Date()));
    else { const v = $('#plTime').value; if (!v) throw new Error('Choisissez une heure de départ.'); ymd = v.slice(0, 10).replaceAll('-', ''); secs = +v.slice(11, 13) * 3600 + +v.slice(14, 16) * 60; }
    const day = t.days.indexOf(ymd);
    if (day < 0) throw new Error('Horaires disponibles du ' + fmtDay(t.days[0]) + ' au ' + fmtDay(t.days[t.days.length - 1]) + '.');
    const t0 = performance.now();
    const res = viaOn() && places.via
      ? await planVia(places.from, places.via, places.to, day, secs, +$('#plStay').value)
      : await plan(places.from, places.to, day, secs);
    console.debug('itinéraire calculé en', Math.round(performance.now() - t0), 'ms');
    lastRes = res; lastDay = ymd; selOpt = 0;
    if (!res.options.length) { out.innerHTML = '<p class="muted">Aucun itinéraire trouvé à cette heure.</p>'; clearPlan(); return; }
    renderResults();
    await Promise.all(res.options.map((o) => realtimeFor(o, ymd)));
    if (lastRes === res) renderResults(false);
  } catch (e) { console.error(e); out.innerHTML = `<p class="muted">${BL.esc(e.message)}</p>`; clearPlan(); }
}
const fmtDay = (ymd) => new Date(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6)).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
const stName = (i) => BL.esc(BL.STOPS[TT.stations[i]]?.name || '');
function legSummary(o) {
  return o.legs.map((l) => l.type === 'ride' ? BL.badge(l.route) : l.type === 'stay' ? `<span class="walk" title="Étape">◆<small>${Math.round(l.w / 60)}</small></span>` : `<span class="walk" title="Marche">🚶${l.w >= 180 || o.walkOnly ? `<small>${Math.round(l.w / 60)}</small>` : ''}</span>`).join('<span class="sep">›</span>');
}
function rtTag(l) {
  if (l.delay == null) return '';
  return l.delay > 1 ? `<span class="rt late">+${l.delay} min</span>` : l.delay < -1 ? `<span class="rt">${l.delay} min</span>` : '<span class="rt ok">à l\'heure</span>';
}
function renderResults(fit = true) {
  const res = lastRes, isToday = lastDay === paris(new Date()).ymd;
  const html = res.options.map((o, i) => {
    const first = o.legs.find((l) => l.type === 'ride');
    let when = '';
    if (first && isToday) {
      const nowE = Date.now() / 1000, midnight = nowE - paris(new Date()).secs;
      const m = Math.round(((first.rt ?? midnight + first.dep) - nowE) / 60);
      when = m <= 0 ? 'départ imminent' : m < 90 ? `départ dans ${m} min` : '';
    }
    return `<button class="pl-opt ${i === selOpt ? 'sel' : ''}" data-i="${i}">
      <div class="pl-top"><b>${hhmm(o.dep)} → ${hhmm(o.arr)}</b><span class="pl-dur">${dur(o.arr - o.dep)}</span></div>
      <div class="pl-legs">${legSummary(o)}</div>
      <div class="pl-sub muted">${o.walkOnly ? 'À pied' : `${first ? stName(first.from) : ''}${when ? ' · ' + when : ''}${o.via ? ` · étape ${dur(o.stay)}` : o.rides > 1 ? ` · ${o.rides - 1} corresp.` : ''}`} ${first ? rtTag(first) : ''}</div>
      ${i === selOpt ? details(o) : ''}</button>`;
  }).join('');
  $('#plResults').innerHTML = (lastDay !== paris(new Date()).ymd ? `<p class="muted pl-day">${fmtDay(lastDay)}</p>` : '') + html +
    '<p class="pl-note muted">Horaires théoriques TBM, retards temps réel quand ils sont connus.</p>';
  drawOption(res, res.options[selOpt], fit);
}
function details(o) {
  const rows = o.legs.map((l) => {
    if (l.type === 'stay') return `<li class="lg stay"><span class="t">${hhmm(l.dep)}</span><span>◆ Étape à <b>${BL.esc(l.label)}</b><br><span class="muted">${dur(l.w)} sur place · on repart à ${hhmm(l.arr)}</span></span></li>`;
    if (l.type === 'walk') return `<li class="lg walk"><span class="t">${hhmm(l.dep)}</span><span>🚶 Marcher ${dur(l.w)}${l.toVia ? ' jusqu\'à l\'étape' : l.start ? ' jusqu\'à l\'arrêt' : l.end ? ' jusqu\'à destination' : l.direct ? '' : ' (correspondance)'}</span></li>`;
    return `<li class="lg ride"><span class="t">${hhmm(l.dep)}</span><span>${BL.badge(l.route)} <b>${stName(l.from)}</b> ${rtTag(l)}<br><span class="muted">direction ${BL.esc(l.head)} · ${l.stops} arrêt${l.stops > 1 ? 's' : ''}</span></span></li>
      <li class="lg off"><span class="t">${hhmm(l.arr)}</span><span>Descendre à <b>${stName(l.to)}</b></span></li>`;
  }).join('');
  return `<ol class="pl-steps">${rows}<li class="lg end"><span class="t">${hhmm(o.arr)}</span><span>Arrivée · ${BL.esc(lastRes.B.label)}</span></li></ol>`;
}

/* Itinéraire depuis une fiche station / un favori / un clic droit */
BL.planTrip = (t) => { openPlanner(true); setPlace('from', t.from); setPlace('to', t.to); $('#plMode').value = 'now'; $('#plTime').hidden = true; search(); };
BL.onStationCardPlanner = (sid, el) => {
  el.insertAdjacentHTML('beforeend', '<button class="btn sm" data-pl="from">Partir d\'ici</button><button class="btn sm" data-pl="to">Y aller</button>');
  el.querySelectorAll('[data-pl]').forEach((b) => b.onclick = () => {
    openPlanner(true); setPlace(b.dataset.pl, placeFromStation(sid));
    if (b.dataset.pl === 'to' && !places.from) setPlace('from', { label: 'Ma position', geo: true });
    BL.closeCard();
    if (places.from && places.to) search(); else $('#plFrom').focus();
  });
};
BL.onStyle = () => { addPlanLayers(); if (planGeo !== EMPTY) dimNetwork(true); };

(BL.onReady = BL.onReady || []).push(() => {
  if (BL.map.isStyleLoaded() && BL.map.getLayer('veh')) addPlanLayers(); // sinon : via BL.onStyle
  $('#planBtn').onclick = () => openPlanner($('#planner').hidden);
  setupField('#plFrom', 'from'); setupField('#plTo', 'to'); setupField('#plVia', 'via');
  $('#plViaAdd').onclick = () => showVia(true);
  $('#plViaDel').onclick = () => showVia(false);
  $('#plStay').onchange = () => { if (places.from && places.to) search(); };
  $('#plSwap').onclick = () => { const a = places.from; setPlace('from', places.to); setPlace('to', a); if (places.from && places.to) search(); };
  $('#plMode').onchange = () => { $('#plTime').hidden = $('#plMode').value === 'now'; if (places.from && places.to) search(); };
  $('#plTime').onchange = () => { if (places.from && places.to) search(); };
  $('#plGo').onclick = search;
  $('#plFav').onclick = () => { BL.favTrips.toggle({ from: places.from, to: places.to }); updateFavBtn(); };
  $('#plResults').addEventListener('click', (e) => {
    const b = e.target.closest('.pl-opt'); if (!b || +b.dataset.i === selOpt) return;
    selOpt = +b.dataset.i; renderResults();
  });
  // clic droit / appui long sur la carte : partir d'ici / arriver ici
  let popup = null;
  BL.map.on('contextmenu', (e) => {
    popup?.remove();
    const { lng, lat } = e.lngLat, label = nearestStationName(lng, lat);
    const div = document.createElement('div'); div.className = 'ctx';
    div.innerHTML = `<button data-w="from">Partir d'ici</button><button data-w="via">Faire une étape ici</button><button data-w="to">Arriver ici</button>`;
    div.onclick = (ev) => { const w = ev.target.dataset.w; if (!w) return; popup.remove(); openPlanner(true);
      if (w === 'via') { $('#plViaRow').hidden = false; $('#plViaAdd').hidden = true; }
      setPlace(w, { label, lat, lon: lng }); if (w === 'to' && !places.from) setPlace('from', { label: 'Ma position', geo: true });
      if (places.from && places.to) search(); };
    popup = new maplibregl.Popup({ closeButton: false, className: 'ctx-pop', offset: 6 }).setLngLat(e.lngLat).setDOMContent(div).addTo(BL.map);
  });
  setInterval(() => { if (lastRes && !$('#planner').hidden && lastDay === paris(new Date()).ymd) renderResults(false); }, 30000);
});
})();

/* Bordeaux Live — carte temps réel du réseau de Bordeaux Métropole.
   Données : open data Bordeaux Métropole (GTFS + GTFS-RT + GBFS V³), CORS ouvert. */
(() => {
'use strict';

const KEY = 'opendata-bordeaux-metropole-flux-gtfs-rt';
const RT = (f) => `https://bdx.mecatran.com/utw/ws/gtfsfeed/${f}/bordeaux?apiKey=${KEY}`;
const GBFS = (f) => `https://bdx.mecatran.com/utw/ws/gbfs/bordeaux/v3/${f}.json?apiKey=${KEY}`;
const POLL_MS = 10000;          // rafraîchissement des positions
const STALE_S = 300;            // au-delà : véhicule « fantôme »
const STYLES = {
  dark: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
  light: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
};

/* ---------------- Protobuf minimal (GTFS-RT) ---------------- */
class PB {
  constructor(buf, s = 0, e = buf.length) { this.b = buf; this.p = s; this.e = e; }
  more() { return this.p < this.e; }
  varint() { // retourne un Number (précis jusqu'à 2^53) ; .lo = 32 bits bas signés
    let lo = 0, hi = 0, s = 0, c;
    do { c = this.b[this.p++]; if (s < 28) lo |= (c & 0x7f) << s; else if (s === 28) { lo |= (c & 0x0f) << 28; hi |= (c & 0x7f) >> 4; } else hi |= (c & 0x7f) << (s - 32); s += 7; } while (c & 0x80);
    this.lo = lo | 0;
    return (hi >>> 0) * 4294967296 + (lo >>> 0);
  }
  tag() { const k = this.varint(); this.f = Math.floor(k / 8); this.t = k & 7; return this.f; }
  float() { const v = new DataView(this.b.buffer, this.b.byteOffset + this.p, 4).getFloat32(0, true); this.p += 4; return v; }
  double() { const v = new DataView(this.b.buffer, this.b.byteOffset + this.p, 8).getFloat64(0, true); this.p += 8; return v; }
  sub() { const l = this.varint(); const r = new PB(this.b, this.p, this.p + l); this.p += l; return r; }
  str() { const l = this.varint(); const s = PB.td.decode(this.b.subarray(this.p, this.p + l)); this.p += l; return s; }
  skip() { if (this.t === 0) this.varint(); else if (this.t === 1) this.p += 8; else if (this.t === 2) { const l = this.varint(); this.p += l; } else if (this.t === 5) this.p += 4; else throw new Error('wire ' + this.t); }
  each(fn) { while (this.more()) { this.tag(); if (fn(this.f, this) === false) this.skip(); } }
}
PB.td = new TextDecoder();

function decodeTrip(r) { const o = {}; r.each((f, r) => { if (f === 1) o.trip = r.str(); else if (f === 5) o.route = r.str(); else if (f === 6) o.dir = r.varint(); else return false; }); return o; }
function translated(r) { let text = ''; r.each((f, r) => { if (f === 1) { let t = ''; r.sub().each((f, r) => { if (f === 1) t = r.str(); else return false; }); if (!text) text = t; } else return false; }); return text; }

function decodeFeed(buf) {
  const out = { ts: 0, vehicles: [], updates: [], alerts: [] };
  new PB(buf).each((f, r) => {
    if (f === 1) { r.sub().each((f, r) => { if (f === 3) out.ts = r.varint(); else return false; }); return; }
    if (f !== 2) return false;
    const ent = { };
    r.sub().each((f, r) => {
      if (f === 1) ent.id = r.str();
      else if (f === 4) { // VehiclePosition
        const v = {}; ent.v = v;
        r.sub().each((f, r) => {
          if (f === 1) Object.assign(v, decodeTrip(r.sub()));
          else if (f === 2) r.sub().each((f, r) => {
            if (f === 1) v.lat = r.float(); else if (f === 2) v.lon = r.float(); else if (f === 3) v.bearing = r.float();
            else if (f === 5) v.speed = r.float(); else return false; });
          else if (f === 3) v.seq = r.varint();
          else if (f === 4) v.status = r.varint();
          else if (f === 5) v.ts = r.varint();
          else if (f === 7) v.stop = r.str();
          else if (f === 8) r.sub().each((f, r) => { if (f === 1) v.vid = r.str(); else if (f === 2) v.label = r.str(); else return false; });
          else return false;
        });
      } else if (f === 3) { // TripUpdate
        const u = { stus: [] }; ent.u = u;
        r.sub().each((f, r) => {
          if (f === 1) Object.assign(u, decodeTrip(r.sub()));
          else if (f === 2) {
            const s = {}; u.stus.push(s);
            r.sub().each((f, r) => {
              if (f === 4) s.stop = r.str();
              else if (f === 5) s.rel = r.varint();
              else if (f === 2 || f === 3) { const ev = {}; r.sub().each((f, r) => { if (f === 1) { r.varint(); ev.delay = r.lo; } else if (f === 2) ev.time = r.varint(); else return false; }); s[f === 2 ? 'arr' : 'dep'] = ev; }
              else return false;
            });
          } else return false;
        });
      } else if (f === 5) { // Alert
        const a = { periods: [], routes: new Set() }; ent.a = a;
        r.sub().each((f, r) => {
          if (f === 1) { const p = {}; r.sub().each((f, r) => { if (f === 1) p.start = r.varint(); else if (f === 2) p.end = r.varint(); else return false; }); a.periods.push(p); }
          else if (f === 5) r.sub().each((f, r) => { if (f === 2) a.routes.add(r.str()); else return false; });
          else if (f === 7) a.effect = r.varint();
          else if (f === 8) a.url = translated(r.sub());
          else if (f === 10) a.header = translated(r.sub());
          else if (f === 11) a.desc = translated(r.sub());
          else return false;
        });
      } else return false;
    });
    if (ent.v) out.vehicles.push(Object.assign(ent.v, { eid: ent.id }));
    if (ent.u) out.updates.push(ent.u);
    if (ent.a) out.alerts.push(Object.assign(ent.a, { id: ent.id }));
  });
  return out;
}
async function fetchFeed(name) {
  const r = await fetch(RT(name), { cache: 'no-store' });
  if (!r.ok) throw new Error(name + ' HTTP ' + r.status);
  return decodeFeed(new Uint8Array(await r.arrayBuffer()));
}

/* ---------------- Géométrie (mètres locaux) ---------------- */
const LAT0 = 44.84, KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KY = 110540;
const toM = ([lon, lat]) => [lon * KX, lat * KY];
const toLL = ([x, y]) => [x / KX, y / KY];
function prepShape(coords) {
  const pts = coords.map(toM), cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, cum };
}
function project(sh, [x, y]) {
  let best = Infinity, bd = 0, bi = 0;
  const P = sh.pts;
  for (let i = 0; i < P.length - 1; i++) {
    const [ax, ay] = P[i], [bx, by] = P[i + 1], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let t = L ? ((x - ax) * dx + (y - ay) * dy) / L : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + t * dx, py = ay + t * dy, d = (x - px) ** 2 + (y - py) ** 2;
    if (d < best) { best = d; bi = i; bd = sh.cum[i] + t * Math.sqrt(L); }
  }
  return { dist: Math.sqrt(best), d: bd, i: bi };
}
function pointAt(sh, d) {
  const c = sh.cum; let lo = 0, hi = c.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= d) lo = m; else hi = m; }
  const seg = c[hi] - c[lo] || 1, t = Math.max(0, Math.min(1, (d - c[lo]) / seg));
  const a = sh.pts[lo], b = sh.pts[hi];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}
/* Cap d'un véhicule à l'arrêt : direction du tracé le plus proche, orientée selon le cap GPS */
function shapeHeading(routeId, p, hint) {
  let best = null;
  for (const sh of SHAPES_M[routeId] || []) { const pr = project(sh, p); if (pr.dist < 40 && (!best || pr.dist < best.dist)) best = { ...pr, sh }; }
  if (!best) return hint;
  const a = best.sh.pts[best.i], b = best.sh.pts[best.i + 1] || a;
  let h = Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI;
  if (hint != null && Math.abs(((hint - h + 540) % 360) - 180) > 90) h += 180;
  return h;
}
/* Chemin entre deux positions : le long du tracé de la ligne si possible */
function buildPath(routeId, a, b) {
  const shapes = SHAPES_M[routeId] || [];
  const direct = Math.hypot(b[0] - a[0], b[1] - a[1]);
  let best = null;
  for (const sh of shapes) {
    const p0 = project(sh, a); if (p0.dist > 60) continue;
    const p1 = project(sh, b); if (p1.dist > 60) continue;
    const len = p1.d - p0.d;
    if (len <= 0 || len > direct * 3 + 400) continue;
    if (!best || len < best.len) best = { sh, d0: p0.d, len };
  }
  if (!best) return { pts: [a, b], cum: [0, direct] };
  const pts = [], cum = [];
  const N = Math.max(2, Math.ceil(best.len / 15));
  for (let k = 0; k <= N; k++) { const d = best.d0 + best.len * k / N; pts.push(pointAt(best.sh, d)); cum.push(best.len * k / N); }
  return { pts, cum };
}

/* Espace partagé avec favs.js et planner.js */
const BL = window.BL = window.BL || {};

/* ---------------- État ---------------- */
let NET, ROUTES = {}, STOPS = {}, CHILD = {}, SHAPES_M = {};
let map, styleReady = false;
const vehicles = new Map();
const state = { kinds: new Set(['tram', 'bus', 'bato']), focus: null, follow: null, sel: null, v3: false, theme: 'dark', d3: false, onboard: null };
let alerts = [], v3Stations = [], lastFeedTs = 0;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const nowS = () => Date.now() / 1000;
const badge = (rid, lg) => { const r = ROUTES[rid]; if (!r) return ''; return `<span class="badge ${r.kind}${lg ? ' lg' : ''}" style="background:${r.color};color:${r.text}" title="${esc(r.long)}">${esc(r.short)}</span>`; };
const setStatus = (t, hide) => { const s = $('#status'); s.textContent = t; s.classList.toggle('hide', !!hide); };

/* ---------------- Carte ---------------- */
function makeArrow() {
  const s = 64, c = document.createElement('canvas'); c.width = c.height = s;
  const g = c.getContext('2d'); g.fillStyle = '#000';
  g.beginPath(); g.moveTo(s / 2, 2); g.lineTo(s - 12, s / 2 - 2); g.lineTo(12, s / 2 - 2); g.closePath(); g.fill();
  return g.getImageData(0, 0, s, s);
}
function lineFeatures() {
  const feats = [];
  for (const r of NET.routes) for (const coords of NET.shapes[r.id] || [])
    feats.push({ type: 'Feature', properties: { rid: r.id, kind: r.kind, color: r.color, z: r.kind === 'tram' ? 2 : r.kind === 'bato' ? 1 : 0 }, geometry: { type: 'LineString', coordinates: coords } });
  return { type: 'FeatureCollection', features: feats };
}
function stopFeatures() {
  return { type: 'FeatureCollection', features: NET.stops.map((s) => ({ type: 'Feature', id: undefined,
    properties: { id: s.id, name: s.name, k: s.k, color: ROUTES[s.r.find((r) => ROUTES[r])]?.color || '#888' },
    geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })) };
}
const EMPTY = { type: 'FeatureCollection', features: [] };

function addLayers() {
  styleReady = true;
  const dark = state.theme === 'dark';
  if (!map.hasImage('arrow')) map.addImage('arrow', makeArrow(), { sdf: true });
  map.addSource('lines', { type: 'geojson', data: lineFeatures() });
  map.addSource('stops', { type: 'geojson', data: stopFeatures() });
  map.addSource('veh', { type: 'geojson', data: EMPTY });
  map.addSource('v3', { type: 'geojson', data: EMPTY });
  map.addSource('veh3d', { type: 'geojson', data: EMPTY });
  map.addSource('ofm', { type: 'vector', url: 'https://tiles.openfreemap.org/planet',
    attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a>' });
  const vis3d = state.d3 ? 'visible' : 'none';
  map.addLayer({ id: 'buildings-3d', type: 'fill-extrusion', source: 'ofm', 'source-layer': 'building', minzoom: 13, layout: { visibility: vis3d },
    paint: { 'fill-extrusion-color': dark ? '#262931' : '#dfe2e7',
      'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13, 0, 14.5, ['coalesce', ['get', 'render_height'], 8]],
      'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': 0.88 } });

  map.addLayer({ id: 'lines-bus', type: 'line', source: 'lines', filter: ['==', ['get', 'kind'], 'bus'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 14, 2, 17, 4], 'line-opacity': dark ? 0.35 : 0.45 } });
  map.addLayer({ id: 'lines-bato', type: 'line', source: 'lines', filter: ['==', ['get', 'kind'], 'bato'],
    layout: { 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 15, 4], 'line-dasharray': [2, 1.5], 'line-opacity': 0.8 } });
  map.addLayer({ id: 'lines-tram-casing', type: 'line', source: 'lines', filter: ['==', ['get', 'kind'], 'tram'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': dark ? '#000' : '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.5, 14, 7, 17, 13] } });
  map.addLayer({ id: 'lines-tram', type: 'line', source: 'lines', filter: ['==', ['get', 'kind'], 'tram'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 4.5, 17, 9] } });

  map.addLayer({ id: 'stops', type: 'circle', source: 'stops',
    filter: ['any', ['==', ['get', 'k'], 0], ['>=', ['zoom'], 14.5]],
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['==', ['get', 'k'], 0], 2, 1], 15, ['case', ['==', ['get', 'k'], 0], 5, 3], 18, 7],
      'circle-color': dark ? '#14161b' : '#fff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, 1, 16, 2],
      'circle-stroke-color': ['case', ['==', ['get', 'k'], 0], dark ? '#fff' : '#222', ['get', 'color']] } });
  map.addLayer({ id: 'stop-labels', type: 'symbol', source: 'stops', minzoom: 13,
    filter: ['any', ['==', ['get', 'k'], 0], ['>=', ['zoom'], 16]],
    layout: { 'text-field': ['get', 'name'], 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true,
      'text-font': ['Montserrat Medium', 'Open Sans Regular', 'Noto Sans Regular'] },
    paint: { 'text-color': dark ? '#cfd3da' : '#333', 'text-halo-color': dark ? '#000' : '#fff', 'text-halo-width': 1.2 } });

  map.addLayer({ id: 'v3', type: 'circle', source: 'v3', layout: { visibility: state.v3 ? 'visible' : 'none' },
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 3, 16, 9],
      'circle-color': ['step', ['get', 'bikes'], '#e5484d', 1, '#f0a030', 4, '#3ddc84'], 'circle-stroke-width': 1.5, 'circle-stroke-color': dark ? '#000' : '#fff' } });
  map.addLayer({ id: 'v3-n', type: 'symbol', source: 'v3', minzoom: 14, layout: { visibility: state.v3 ? 'visible' : 'none',
    'text-field': ['to-string', ['get', 'bikes']], 'text-size': 10, 'text-font': ['Montserrat Bold', 'Open Sans Bold', 'Noto Sans Bold'], 'text-allow-overlap': true },
    paint: { 'text-color': '#111' } });

  map.addLayer({ id: 'veh-3d', type: 'fill-extrusion', source: 'veh3d', minzoom: 14, layout: { visibility: vis3d },
    paint: { 'fill-extrusion-color': ['get', 'color'], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-base': ['get', 'b'], 'fill-extrusion-opacity': 0.95 } });
  map.addLayer({ id: 'veh-dir', type: 'symbol', source: 'veh', filter: ['==', ['get', 'moving'], 1],
    layout: { 'icon-image': 'arrow', 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 10, ['case', ['==', ['get', 'kind'], 'tram'], 0.28, 0.18], 16, ['case', ['==', ['get', 'kind'], 'tram'], 0.55, 0.42]] },
    paint: { 'icon-color': ['get', 'color'], 'icon-opacity': ['get', 'op'] } });
  map.addLayer({ id: 'veh', type: 'circle', source: 'veh',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, ['case', ['==', ['get', 'kind'], 'tram'], 4, 2.2], 14, ['case', ['==', ['get', 'kind'], 'tram'], 8, 5], 17, ['case', ['==', ['get', 'kind'], 'tram'], 13, 10]],
      'circle-color': ['get', 'color'], 'circle-opacity': ['get', 'op'], 'circle-stroke-opacity': ['get', 'op'],
      'circle-stroke-width': ['case', ['==', ['get', 'sel'], 1], 3, 1.5], 'circle-stroke-color': ['case', ['==', ['get', 'sel'], 1], '#f2c230', dark ? '#fff' : '#111'] } });
  map.addLayer({ id: 'veh-label', type: 'symbol', source: 'veh',
    filter: ['any', ['==', ['get', 'kind'], 'tram'], ['>=', ['zoom'], 14.5]],
    layout: { 'text-field': ['get', 'short'], 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 8, 17, 12], 'text-allow-overlap': true, 'text-ignore-placement': true,
      'text-font': ['Montserrat Bold', 'Open Sans Bold', 'Noto Sans Bold'] },
    paint: { 'text-color': ['get', 'tcolor'], 'text-opacity': ['step', ['zoom'], 0, 12, 1] } });

  applyFilters(); apply3dZoomRange();
  BL.onStyle?.();
  if (v3Stations.length) renderV3();
}

function applyFilters() {
  if (!styleReady) return;
  const kinds = [...state.kinds];
  const base = ['in', ['get', 'kind'], ['literal', kinds]];
  // itinéraire affiché : seulement les lignes empruntées (et leurs véhicules)
  const only = state.planRoutes ? ['in', ['get', 'rid'], ['literal', state.planRoutes]] : null;
  const f = only ? ['all', base, only] : state.focus ? ['all', base, ['==', ['get', 'rid'], state.focus]] : base;
  for (const id of ['lines-bus', 'lines-bato', 'lines-tram-casing', 'lines-tram']) {
    const k = id.split('-')[1];
    map.setFilter(id, ['all', ['==', ['get', 'kind'], k], f]);
  }
  const vf = only || (state.focus ? ['==', ['get', 'rid'], state.focus] : base);
  map.setFilter('veh', vf);
  map.setFilter('veh-dir', ['all', ['==', ['get', 'moving'], 1], vf]);
  map.setFilter('veh-label', ['all', ['any', ['==', ['get', 'kind'], 'tram'], ['>=', ['zoom'], 14.5]], vf]);
}

/* ---------------- Véhicules ---------------- */
async function pollVehicles() {
  try {
    const feed = await fetchFeed('vehicles');
    const t = performance.now(), seen = new Set();
    for (const v of feed.vehicles) {
      if (v.lat == null || !ROUTES[v.route]) continue;
      const id = v.vid || v.eid; seen.add(id);
      const m = toM([v.lon, v.lat]);
      let cur = vehicles.get(id);
      if (!cur) { cur = { id, path: null, pos: m, lastChange: t }; vehicles.set(id, cur); }
      else if (Math.hypot(m[0] - cur.target[0], m[1] - cur.target[1]) > 3) {
        const from = currentPos(cur, t);
        const dur = Math.min(35000, Math.max(8000, t - cur.lastChange));
        cur.path = cur.route === v.route ? buildPath(v.route, from, m) : null;
        if (cur.path && cur.path.cum[cur.path.cum.length - 1] > 2500) cur.path = null; // saut : pas d'animation
        cur.t0 = t; cur.dur = dur; cur.lastChange = t;
        if (!cur.path) cur.pos = m;
      }
      Object.assign(cur, { target: m, route: v.route, trip: v.trip, dir: v.dir, dest: v.label, stop: v.stop, status: v.status,
        speed: v.speed, bearing: v.bearing, ts: v.ts, kind: ROUTES[v.route].kind });
      if (cur._shdAt !== m) { cur.shd = shapeHeading(v.route, m, cur.hd ?? v.bearing); cur._shdAt = m; }
    }
    for (const id of vehicles.keys()) if (!seen.has(id)) vehicles.delete(id);
    lastFeedTs = feed.ts;
    updateCounts();
    if (state.sel?.type === 'veh') renderVehicleCard();
    $('#clock').classList.toggle('stale', nowS() - feed.ts > 120);
    setStatus('', true);
  } catch (e) {
    console.error(e); setStatus('Flux temps réel indisponible, nouvel essai…');
  }
}
function currentPos(v, t) {
  if (!v.path) return v.pos;
  const k = Math.min(1, (t - v.t0) / v.dur), c = v.path.cum, total = c[c.length - 1], d = total * easeLin(k);
  let i = 1; while (i < c.length - 1 && c[i] < d) i++;
  const a = v.path.pts[i - 1], b = v.path.pts[i], seg = c[i] - c[i - 1] || 1, u = Math.max(0, Math.min(1, (d - c[i - 1]) / seg));
  v._hd = Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI;
  const p = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  if (k >= 1) { v.pos = v.target; v.path = null; }
  return p;
}
const easeLin = (k) => k;

function frame() {
  if (styleReady && map.getSource('veh')) {
    const t = performance.now(), now = nowS(), feats = [];
    for (const v of vehicles.values()) {
      const moving = !!v.path;
      const p = toLL(currentPos(v, t));
      const r = ROUTES[v.route];
      const stale = v.ts && now - v.ts > STALE_S;
      v.ll = p;
      const bearing = moving && v._hd != null ? v._hd : (v.shd ?? v.bearing);
      if (bearing != null) v.hd = bearing;
      feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: p },
        properties: { id: v.id, rid: v.route, kind: v.kind, color: r.color, tcolor: r.text, short: r.short,
          bearing: bearing ?? 0, moving: bearing != null && (moving || (v.speed ?? 0) > 0.5) ? 1 : 0,
          op: stale ? 0.35 : 1, sel: state.sel?.id === v.id ? 1 : 0 } });
    }
    map.getSource('veh').setData({ type: 'FeatureCollection', features: feats });
    if (state.d3 && map.getZoom() >= 13.8) map.getSource('veh3d').setData(boxes());
    if (state.onboard) {
      const v = vehicles.get(state.onboard);
      if (!v?.ll) stopOnboard();
      else if (performance.now() > state.onboardEase) {
        const cur = map.getBearing(), target = v.hd ?? cur;
        const diff = ((target - cur + 540) % 360) - 180;
        map.jumpTo({ center: v.ll, bearing: cur + diff * 0.08 });
      }
    } else if (state.follow) { const v = vehicles.get(state.follow); if (v?.ll) map.jumpTo({ center: v.ll }); }
  }
  setTimeout(() => requestAnimationFrame(frame), 33);
}

/* ---------------- 3D ---------------- */
const DIM = { tram: [43, 2.65, 3.7], bus: [12, 2.55, 3.2], bato: [24, 6, 2.6] }; // longueur, largeur, hauteur (m)
function boxes() {
  const b = map.getBounds(), feats = [];
  const k = Math.max(1, Math.min(3.5, 2 ** (16.8 - map.getZoom()))); // exagération aux zooms moyens
  const W = b.getWest(), E = b.getEast(), S = b.getSouth(), N = b.getNorth();
  for (const v of vehicles.values()) {
    if (!v.ll || !state.kinds.has(v.kind) || (state.focus && v.route !== state.focus)) continue;
    const [lon, lat] = v.ll; if (lon < W || lon > E || lat < S || lat > N) continue;
    const [L0, w0, h0] = DIM[v.kind], L = L0 * k, w = w0 * k, h = h0 * k, a = (v.hd ?? 0) * Math.PI / 180;
    const dx = Math.sin(a), dy = Math.cos(a), px = Math.cos(a), py = -Math.sin(a);
    const [cx, cy] = toM(v.ll), hl = L / 2, hw = w / 2, nose = Math.min(2, L * 0.08);
    const ring = [[hl, -hw], [hl + nose, 0], [hl, hw], [-hl, hw], [-hl, -hw], [hl, -hw]]
      .map(([f, s]) => toLL([cx + dx * f + px * s, cy + dy * f + py * s]));
    const sel = state.sel?.id === v.id;
    feats.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] },
      properties: { id: v.id, color: sel ? '#f2c230' : ROUTES[v.route].color, h: h + 0.4, b: 0.4 } });
  }
  return { type: 'FeatureCollection', features: feats };
}
function apply3dZoomRange() {
  if (!styleReady) return;
  // en 3D, au-delà du zoom 14 on montre les véhicules en volume plutôt que les pastilles
  for (const l of ['veh', 'veh-dir']) map.setLayerZoomRange(l, 0, state.d3 ? 15.6 : 24);
}
function set3d(on) {
  state.d3 = on;
  $('#btn3d').classList.toggle('on', on);
  if (styleReady) for (const l of ['buildings-3d', 'veh-3d']) map.setLayoutProperty(l, 'visibility', on ? 'visible' : 'none');
  apply3dZoomRange();
  if (!on && state.onboard) stopOnboard(true);
  map.easeTo({ pitch: on ? 60 : 0, bearing: on ? map.getBearing() || -20 : 0, zoom: on ? Math.max(map.getZoom(), 15) : map.getZoom(), duration: 1200 });
}
function startOnboard(id) {
  if (!state.d3) set3d(true);
  state.onboard = id; state.follow = null;
  const v = vehicles.get(id);
  state.onboardEase = performance.now() + 2000;
  // léger différé : laisse passer le zoom natif du double-clic avant d'animer la caméra
  setTimeout(() => { state.onboardEase = performance.now() + 1700; const w = vehicles.get(id);
    map.stop(); map.easeTo({ center: w?.ll, zoom: 17.6, pitch: 72, bearing: w?.hd ?? map.getBearing(), duration: 1600 }); }, 80);
  $('#onboardHint').hidden = false;
  if (state.sel?.type !== 'veh' || state.sel.id !== id) selectVehicle(id); else renderVehicleCard();
}
function stopOnboard(silent) {
  state.onboard = null; $('#onboardHint').hidden = true;
  if (!silent && state.sel?.type === 'veh') renderVehicleCard();
}

function updateCounts() {
  const c = { tram: 0, bus: 0, bato: 0 };
  for (const v of vehicles.values()) c[v.kind]++;
  $('#counts').innerHTML = `<span><b>${c.tram}</b> trams</span>·<span><b>${c.bus}</b> bus</span>·<span><b>${c.bato}</b> BAT³</span>`;
}

/* ---------------- Fiches ---------------- */
function openCard(html) { const c = $('#card'); c.innerHTML = `<button class="close" aria-label="Fermer">✕</button>` + html; c.hidden = false; c.querySelector('.close').onclick = closeCard; }
function closeCard() { $('#card').hidden = true; state.sel = null; state.follow = null; if (state.onboard) stopOnboard(true); clearInterval(state.depTimer); }

function selectVehicle(id) {
  clearInterval(state.depTimer);
  if (state.onboard && state.onboard !== id) stopOnboard(true);
  state.sel = { type: 'veh', id }; state.follow = null;
  renderVehicleCard();
}
function renderVehicleCard() {
  const v = vehicles.get(state.sel.id); if (!v) return closeCard();
  const r = ROUTES[v.route];
  const stopName = v.stop && STOPS[CHILD[v.stop]]?.name;
  const statusTxt = ['Arrive à', 'À quai à', 'Vers'][v.status ?? 2];
  const age = v.ts ? Math.max(0, Math.round(nowS() - v.ts)) : null;
  openCard(`<div class="hd">${badge(v.route, true)}<h2>${esc(v.dest || r.long)}</h2></div>
    <div class="muted">${esc(r.long)}</div>
    <dl class="kv">
      ${stopName ? `<dt>${statusTxt}</dt><dd>${esc(stopName)}</dd>` : ''}
      <dt>Vitesse</dt><dd>${v.speed != null ? Math.round(v.speed * 3.6) + ' km/h' : '—'}</dd>
      <dt>Véhicule</dt><dd>${esc((v.id || '').replace(/^ineo-\w+:/, 'n° '))}</dd>
      <dt>Position</dt><dd>${age == null ? '—' : age < 60 ? `il y a ${age} s` : `il y a ${Math.round(age / 60)} min`}</dd>
    </dl>
    <div class="actions"><button class="btn ${state.follow === v.id ? 'on' : ''}" id="followBtn">${state.follow === v.id ? 'Suivi activé' : 'Suivre'}</button>
      <button class="btn ${state.onboard === v.id ? 'on' : ''}" id="onboardBtn">${state.onboard === v.id ? 'Quitter la vue' : 'Vue embarquée'}</button>
      <button class="btn" id="lineBtn">Ligne ${esc(r.short)}</button></div>`);
  $('#onboardBtn').onclick = () => state.onboard === v.id ? stopOnboard() : startOnboard(v.id);
  $('#followBtn').onclick = () => { if (state.onboard) stopOnboard(true); state.follow = state.follow === v.id ? null : v.id; if (state.follow) map.easeTo({ zoom: Math.max(map.getZoom(), 15) }); renderVehicleCard(); };
  $('#lineBtn').onclick = () => focusLine(v.route, true);
  BL.onVehicleCard?.(v, $('#card .hd'));
}

let tuCache = { at: 0, p: null };
async function getTripUpdates() {
  if (tuCache.p && Date.now() - tuCache.at < 20000) return tuCache.p;
  tuCache = { at: Date.now(), p: fetchFeed('realtime').then((f) => f.updates).catch((e) => { tuCache.at = 0; throw e; }) };
  return tuCache.p;
}
/* Prochains passages à une station, d'après le flux trip updates */
function departures(sid, ups) {
  const s = STOPS[sid]; if (!s) return [];
  const kids = new Set(s.c), now = nowS(), deps = [];
  for (const u of ups) {
    if (!ROUTES[u.route]) continue;
    const last = u.stus[u.stus.length - 1];
    for (const st of u.stus) {
      if (!kids.has(st.stop) || st.rel === 1 || st === last) continue;
      const ev = st.dep || st.arr; if (!ev?.time || ev.time < now - 30) continue;
      deps.push({ route: u.route, time: ev.time, to: STOPS[CHILD[last.stop]]?.name || '' });
    }
  }
  return deps.sort((a, b) => a.time - b.time);
}
function fmtWait(time) {
  const m = Math.round((time - nowS()) / 60);
  return m <= 0 ? 'à quai' : m < 60 ? `${m} min` : new Date(time * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}
const depItem = (d) => `<li>${badge(d.route)}<span class="to">${esc(d.to)}</span><span class="min rt">${fmtWait(d.time)}</span></li>`;

function selectStop(sid, fly) {
  const s = STOPS[sid]; if (!s) return;
  clearInterval(state.depTimer);
  state.sel = { type: 'stop', id: sid }; state.follow = null;
  if (fly) map.flyTo({ center: [s.lon, s.lat], zoom: Math.max(map.getZoom(), 15.5) });
  const draw = (body) => {
    openCard(`<div class="hd"><h2>${esc(s.name)}</h2></div><div class="lines-served">${s.r.map((r) => badge(r)).join('')}</div><div class="st-actions"></div>${body}`);
    BL.onStationCard?.(sid, $('#card .st-actions'));
  };
  draw('<p class="muted">Chargement des prochains passages…</p>');
  const load = async () => {
    try {
      const ups = await getTripUpdates();
      if (state.sel?.id !== sid) return;
      const list = departures(sid, ups).slice(0, 14).map(depItem).join('');
      draw(list ? `<ul class="deps">${list}</ul>` : '<p class="muted">Aucun passage prévu prochainement.</p>');
    } catch (e) { console.error(e); draw('<p class="muted">Prochains passages indisponibles.</p>'); }
  };
  load(); state.depTimer = setInterval(load, 30000);
}

function selectV3(p) {
  clearInterval(state.depTimer);
  state.sel = { type: 'v3' };
  openCard(`<div class="hd"><span class="badge lg" style="background:#3ddc84;color:#111">V³</span><h2>${esc(p.name)}</h2></div>
    <div class="v3"><div><div class="n">${p.bikes}</div><div class="muted">vélos (${p.elec} élec.)</div></div><div><div class="n">${p.docks}</div><div class="muted">places libres</div></div></div>`);
}

/* ---------------- Lignes, recherche, alertes ---------------- */
function focusLine(rid, fit) {
  state.focus = state.focus === rid && !fit ? null : rid;
  document.querySelectorAll('#lines .badge').forEach((b) => b.classList.toggle('sel', b.dataset.rid === state.focus));
  $('#lines').classList.toggle('focus', !!state.focus);
  applyFilters();
  if (state.focus && fit) {
    const b = new maplibregl.LngLatBounds();
    for (const s of NET.shapes[rid] || []) for (const c of s) b.extend(c);
    if (!b.isEmpty()) map.fitBounds(b, { padding: { top: 60, bottom: 60, left: innerWidth > 700 ? 380 : 40, right: 60 }, maxZoom: 15 });
  }
}
function renderLines() {
  $('#lines').innerHTML = NET.routes.filter((r) => state.kinds.has(r.kind))
    .map((r) => badge(r.id).replace('<span ', `<span data-rid="${r.id}" `)).join('');
  $('#lines').onclick = (e) => { const b = e.target.closest('[data-rid]'); if (b) focusLine(b.dataset.rid, state.focus !== b.dataset.rid); };
  document.querySelectorAll('#lines .badge').forEach((b) => b.classList.toggle('sel', b.dataset.rid === state.focus));
  $('#lines').classList.toggle('focus', !!state.focus);
}

function setupSearch() {
  const q = $('#q'), ul = $('#results'); let items = [], idx = -1;
  const idxStops = NET.stops.map((s) => ({ s, n: norm(s.name) }));
  const run = () => {
    const t = norm(q.value.trim()); idx = -1;
    if (!t) { ul.classList.remove('open'); q.setAttribute('aria-expanded', 'false'); return; }
    const lines = NET.routes.filter((r) => norm(r.short) === t || norm(r.long).includes(t) || ('tram ' + norm(r.short)) === t).slice(0, 5)
      .map((r) => ({ type: 'line', id: r.id, html: `${badge(r.id)}<span>${esc(r.long)}</span>` }));
    const seenNames = new Set();
    const stops = idxStops.filter((x) => x.n.includes(t))
      .sort((a, b) => (a.n.startsWith(t) ? 0 : 1) - (b.n.startsWith(t) ? 0 : 1) || a.s.k - b.s.k || a.n.localeCompare(b.n))
      .filter((x) => { const k = x.n; if (seenNames.has(k)) return false; seenNames.add(k); return true; }).slice(0, 10)
      .map((x) => ({ type: 'stop', id: x.s.id, html: `<span>${esc(x.s.name)}</span><span class="sub">${x.s.r.slice(0, 6).map((r) => badge(r)).join('')}</span>` }));
    items = [...lines, ...stops];
    ul.innerHTML = items.length ? items.map((it, i) => `<li role="option" data-i="${i}">${it.html}</li>`).join('') : '<li class="muted">Aucun résultat</li>';
    ul.classList.add('open'); q.setAttribute('aria-expanded', 'true');
  };
  const pick = (i) => { const it = items[i]; if (!it) return; ul.classList.remove('open'); q.blur();
    if (it.type === 'line') { q.value = ''; focusLine(it.id, true); } else { q.value = STOPS[it.id].name; selectStop(it.id, true); } };
  q.addEventListener('input', run);
  q.addEventListener('focus', run);
  q.addEventListener('keydown', (e) => {
    const lis = ul.querySelectorAll('li[data-i]');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + lis.length) % lis.length; lis.forEach((l, i) => l.setAttribute('aria-selected', i === idx)); }
    else if (e.key === 'Enter') pick(idx < 0 ? 0 : idx);
    else if (e.key === 'Escape') { ul.classList.remove('open'); q.blur(); }
  });
  ul.addEventListener('mousedown', (e) => { const li = e.target.closest('li[data-i]'); if (li) { e.preventDefault(); pick(+li.dataset.i); } });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) ul.classList.remove('open'); });
}

async function pollAlerts() {
  try {
    const f = await fetchFeed('alerts'), now = nowS();
    alerts = f.alerts.filter((a) => !a.periods.length || a.periods.some((p) => (!p.start || p.start <= now) && (!p.end || p.end >= now)))
      .map((a) => ({ ...a, routes: [...a.routes].filter((r) => ROUTES[r]) }))
      .sort((a, b) => (Math.min(...a.routes.map((r) => NET.routes.indexOf(ROUTES[r])), 999)) - (Math.min(...b.routes.map((r) => NET.routes.indexOf(ROUTES[r])), 999)));
    const affected = [...new Set(alerts.flatMap((a) => a.routes))].sort((a, b) => NET.routes.indexOf(ROUTES[a]) - NET.routes.indexOf(ROUTES[b]));
    $('#alertsCount').textContent = alerts.length;
    $('#alertsBadges').innerHTML = affected.filter((r) => ROUTES[r].kind !== 'bus').concat(affected.filter((r) => ROUTES[r].kind === 'bus')).slice(0, 5).map((r) => badge(r)).join('');
    $('#alertsList').innerHTML = alerts.map((a) => `<div class="alert"><div>${a.routes.slice(0, 12).map((r) => badge(r)).join(' ')}</div>
      <h4>${esc(a.header)}</h4>${a.desc && a.desc !== a.header ? `<p>${esc(a.desc)}</p>` : ''}${a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">Détails ↗</a>` : ''}</div>`).join('') || '<p class="muted">Aucune perturbation signalée.</p>';
  } catch (e) { console.error(e); $('#alertsCount').textContent = '—'; }
}

/* ---------------- V³ ---------------- */
async function pollV3() {
  if (!state.v3) return;
  try {
    if (!state.v3Info) state.v3Info = (await (await fetch(GBFS('station_information'))).json()).data.stations;
    const st = (await (await fetch(GBFS('station_status'), { cache: 'no-store' })).json()).data.stations;
    const byId = Object.fromEntries(st.map((s) => [s.station_id, s]));
    v3Stations = state.v3Info.map((i) => { const s = byId[i.station_id] || {};
      return { name: i.name?.[0]?.text || i.name, lon: i.lon, lat: i.lat, bikes: s.num_vehicles_available ?? 0, docks: s.num_docks_available ?? 0,
        elec: (s.vehicle_types_available || []).find((t) => t.vehicle_type_id === 'electric')?.count ?? 0, ok: s.is_renting !== false }; });
    renderV3();
  } catch (e) { console.error(e); setStatus('Données V³ indisponibles'); }
}
function renderV3() {
  if (!styleReady || !map.getSource('v3')) return;
  map.getSource('v3').setData({ type: 'FeatureCollection', features: v3Stations.map((s) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: s })) });
}

/* ---------------- Init ---------------- */
async function init() {
  NET = await (await fetch('data/network.json')).json();
  for (const r of NET.routes) ROUTES[r.id] = r;
  for (const s of NET.stops) { STOPS[s.id] = s; for (const c of s.c) CHILD[c] = s.id; }
  for (const [rid, list] of Object.entries(NET.shapes)) SHAPES_M[rid] = list.map(prepShape);

  const saved = localStorage.getItem('bl-theme');
  state.theme = saved || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  document.body.dataset.theme = state.theme;

  map = new maplibregl.Map({ container: 'map', style: STYLES[state.theme], center: [-0.575, 44.845], zoom: 12.3, minZoom: 9, maxZoom: 19, maxPitch: 75,
    attributionControl: { compact: true, customAttribution: 'Données : Bordeaux Métropole / TBM (open data)' } });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
  map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: true }), 'bottom-right');
  map.on('style.load', addLayers);

  map.on('click', (e) => {
    const f = map.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers: ['veh', 'veh-3d', 'v3', 'stops'].filter((l) => map.getLayer(l)) });
    const v = f.find((x) => x.layer.id === 'veh' || x.layer.id === 'veh-3d'), st = f.find((x) => x.layer.id === 'stops'), b = f.find((x) => x.layer.id === 'v3');
    if (v) selectVehicle(v.properties.id); else if (b) selectV3(b.properties); else if (st) selectStop(st.properties.id); else if (state.sel) closeCard();
  });
  for (const l of ['veh', 'veh-3d', 'stops', 'v3']) {
    map.on('mouseenter', l, () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', l, () => { map.getCanvas().style.cursor = ''; });
  }
  map.on('dblclick', (e) => {
    const f = map.queryRenderedFeatures([[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]], { layers: ['veh', 'veh-3d'].filter((l) => map.getLayer(l)) });
    const id = f[0]?.properties.id;
    if (id) { e.preventDefault(); startOnboard(id); }
  });
  map.on('dragstart', () => { if (state.onboard) stopOnboard();
    if (state.follow) { state.follow = null; if (state.sel?.type === 'veh') renderVehicleCard(); } });

  $('#theme').onclick = () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('bl-theme', state.theme);
    document.body.dataset.theme = state.theme; styleReady = false;
    map.setStyle(STYLES[state.theme], { diff: false });
  };
  $('#btn3d').onclick = () => set3d(!state.d3);
  $('#collapse').onclick = () => $('#panel').classList.toggle('collapsed');
  $('#alertsBtn').onclick = () => { const d = $('#alertsList'); d.hidden = !d.hidden; $('#alertsBtn .chev').textContent = d.hidden ? '›' : '⌄'; };
  $('#modes').onclick = (e) => { const c = e.target.closest('.chip'); if (!c) return;
    const k = c.dataset.kind; state.kinds.has(k) ? state.kinds.delete(k) : state.kinds.add(k); c.classList.toggle('on');
    if (state.focus && !state.kinds.has(ROUTES[state.focus].kind)) state.focus = null;
    renderLines(); applyFilters(); };
  $('#v3').onchange = (e) => { state.v3 = e.target.checked;
    for (const l of ['v3', 'v3-n']) if (map.getLayer(l)) map.setLayoutProperty(l, 'visibility', state.v3 ? 'visible' : 'none');
    pollV3(); };
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#card').hidden) closeCard(); });

  Object.assign(BL, { NET, ROUTES, STOPS, CHILD, SHAPES_M, map, state, vehicles, badge, esc, norm, nowS, setStatus, fetchFeed,
    getTripUpdates, departures, depItem, fmtWait, selectStop, selectVehicle, focusLine, closeCard, openCard, toM, toLL, project, pointAt, applyFilters,
    get alerts() { return alerts; } });
  renderLines(); setupSearch();
  BL.onReady?.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
  setInterval(() => { $('#clock').textContent = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); }, 1000);
  $('#clock').textContent = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

  setStatus('Connexion au flux temps réel…');
  pollVehicles(); setInterval(pollVehicles, POLL_MS);
  pollAlerts(); setInterval(pollAlerts, 120000);
  setInterval(pollV3, 60000);
  frame();
}
init().catch((e) => { console.error(e); setStatus('Erreur de chargement : ' + e.message); });
})();

/* Bordeaux Live — favoris : lignes, stations et trajets enregistrés (stockés dans le navigateur). */
(() => {
'use strict';
const BL = window.BL = window.BL || {};
const KEY = 'bl-favs';
const $ = (s) => document.querySelector(s);

const favs = Object.assign({ lines: [], stations: [], trips: [] }, JSON.parse(localStorage.getItem(KEY) || '{}'));
const save = () => { localStorage.setItem(KEY, JSON.stringify(favs)); render(); };
const has = (kind, id) => favs[kind].includes(id);
function toggle(kind, id) {
  const i = favs[kind].indexOf(id);
  if (i >= 0) favs[kind].splice(i, 1); else favs[kind].push(id);
  save();
  if (kind === 'stations' && i < 0) refreshDeps();
  return i < 0;
}
const star = (on, label) => `<button class="star ${on ? 'on' : ''}" aria-pressed="${on}" title="${label}" aria-label="${label}">${on ? '★' : '☆'}</button>`;

/* ---- Trajets enregistrés (utilisés par planner.js) ---- */
const tripKey = (t) => `${t.from.label}→${t.to.label}`;
BL.favTrips = {
  list: () => favs.trips,
  has: (t) => favs.trips.some((x) => tripKey(x) === tripKey(t)),
  toggle(t) {
    const i = favs.trips.findIndex((x) => tripKey(x) === tripKey(t));
    if (i >= 0) favs.trips.splice(i, 1); else favs.trips.push({ from: t.from, to: t.to });
    save(); return i < 0;
  },
};

/* ---- Étoiles dans les fiches ---- */
BL.onStationCard = (sid, el) => {
  if (!el) return;
  el.insertAdjacentHTML('afterbegin', star(has('stations', sid), has('stations', sid) ? 'Retirer des favoris' : 'Ajouter la station aux favoris'));
  el.querySelector('.star').onclick = () => { toggle('stations', sid); BL.selectStop(sid); };
  BL.onStationCardPlanner?.(sid, el);
};
BL.onVehicleCard = (v, hd) => {
  const r = v.route;
  hd.insertAdjacentHTML('beforeend', star(has('lines', r), has('lines', r) ? 'Retirer la ligne des favoris' : 'Ajouter la ligne aux favoris'));
  hd.querySelector('.star').onclick = () => { toggle('lines', r); BL.selectVehicle(v.id); };
};

/* ---- Section « Favoris » du panneau ---- */
let ups = null;
async function refreshDeps() {
  if (!favs.stations.length) return;
  try { ups = await BL.getTripUpdates(); } catch { ups = null; }
  render();
}
function lineInfo(rid) {
  let n = 0; for (const v of BL.vehicles.values()) if (v.route === rid) n++;
  const alert = BL.alerts.some((a) => a.routes.includes(rid));
  return { n, alert };
}
function render() {
  const box = $('#favs'); if (!box || !BL.NET) return;
  const empty = !favs.lines.length && !favs.stations.length && !favs.trips.length;
  box.hidden = false;
  if (empty) {
    box.innerHTML = `<div class="row static"><span class="ic">★</span><span>Favoris</span></div>
      <p class="fav-empty muted">Touchez ☆ sur une station, un véhicule ou un itinéraire pour le retrouver ici.</p>`;
    return;
  }
  const lines = favs.lines.filter((r) => BL.ROUTES[r]).map((r) => {
    const { n, alert } = lineInfo(r);
    return `<button class="fav-line" data-rid="${r}" title="${BL.esc(BL.ROUTES[r].long)}">${BL.badge(r)}<span>${n} en service</span>${alert ? '<span class="warn" title="Perturbation en cours">⚠</span>' : ''}</button>`;
  }).join('');
  const stations = favs.stations.filter((s) => BL.STOPS[s]).map((sid) => {
    const deps = ups ? BL.departures(sid, ups).slice(0, 3) : [];
    const list = ups ? (deps.length ? deps.map((d) => `<span class="fd">${BL.badge(d.route)}<b>${BL.fmtWait(d.time)}</b></span>`).join('') : '<span class="muted">Aucun passage</span>') : '<span class="muted">…</span>';
    return `<div class="fav-st" data-sid="${sid}"><button class="fav-name">${BL.esc(BL.STOPS[sid].name)}</button><div class="fav-deps">${list}</div><button class="x" data-unfav="${sid}" aria-label="Retirer">✕</button></div>`;
  }).join('');
  const trips = favs.trips.map((t, i) => `<div class="fav-trip"><button class="fav-name" data-trip="${i}">${BL.esc(t.from.label)} <span class="muted">→</span> ${BL.esc(t.to.label)}</button><button class="x" data-untrip="${i}" aria-label="Retirer">✕</button></div>`).join('');
  box.innerHTML = `<div class="row static"><span class="ic">★</span><span>Favoris</span></div>
    ${lines ? `<div class="fav-lines">${lines}</div>` : ''}${stations}${trips}`;
}

function bind() {
  const box = $('#favs');
  box.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.rid) BL.focusLine(t.dataset.rid, true);
    else if (t.dataset.unfav) { toggle('stations', t.dataset.unfav); }
    else if (t.dataset.untrip != null) { favs.trips.splice(+t.dataset.untrip, 1); save(); }
    else if (t.dataset.trip != null) BL.planTrip?.(favs.trips[+t.dataset.trip]);
    else if (t.classList.contains('fav-name')) BL.selectStop(t.closest('.fav-st').dataset.sid, true);
  });
}

(BL.onReady = BL.onReady || []).push(() => {
  bind(); render(); refreshDeps();
  setInterval(refreshDeps, 30000);
  setInterval(render, 10000); // compteurs de véhicules + minutes
});
})();

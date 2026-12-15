#!/usr/bin/env python3
"""Ajoute les cars régionaux de Gironde (Cars Régionaux 33, ex-TransGironde : 471, 472…)
à data/network.json et data/timetable.json, déjà générés par build_network.py / build_timetable.py.

Usage: python3 tools/build_regional.py path/to/gtfs_regional.zip

Seuls les arrêts autour de la métropole (BBOX) sont gardés, pour rester léger.
Les identifiants sont préfixés par « R: » pour ne jamais croiser ceux de TBM.
Les correspondances à pied avec TBM se font toutes seules dans le planificateur (arrêts proches).
"""
import csv, datetime, json, os, sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(__file__))
from build_network import opener, dp  # noqa: E402
from build_timetable import secs  # noqa: E402

DATA = os.path.join(os.path.dirname(__file__), "..", "data")
BBOX = (44.55, 45.15, -1.0, -0.10)  # lat min, lat max, lon min, lon max
P = "R:"
COLOR = "#00A3E0"


def inside(lat, lon):
    return BBOX[0] <= lat <= BBOX[1] and BBOX[2] <= lon <= BBOX[3]


def main():
    if len(sys.argv) < 2:
        sys.exit("usage: build_regional.py gtfs.zip")
    op = opener(sys.argv[1])
    net_path, tt_path = os.path.join(DATA, "network.json"), os.path.join(DATA, "timetable.json")
    net = json.load(open(net_path, encoding="utf-8"))
    tt = json.load(open(tt_path, encoding="utf-8"))
    # idempotent : on retire une éventuelle fusion précédente
    net["routes"] = [r for r in net["routes"] if not r["id"].startswith(P)]
    net["shapes"] = {k: v for k, v in net["shapes"].items() if not k.startswith(P)}
    net["stops"] = [s for s in net["stops"] if not s["id"].startswith(P)]
    if any(st.startswith(P) for st in tt["stations"]):
        sys.exit("timetable.json contient déjà des cars régionaux : relancer build_timetable.py d'abord")

    # --- calendrier, sur les mêmes jours que TBM
    days = [datetime.datetime.strptime(d, "%Y%m%d").date() for d in tt["days"]]
    dstr = tt["days"]
    wd = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    mask = defaultdict(int)
    try:
        for c in csv.DictReader(op("calendar.txt")):
            for i, d in enumerate(days):
                if c["start_date"] <= dstr[i] <= c["end_date"] and c[wd[d.weekday()]] == "1":
                    mask[c["service_id"]] |= 1 << i
    except KeyError:
        pass  # pas de calendar.txt : tout est dans calendar_dates.txt
    for c in csv.DictReader(op("calendar_dates.txt")):
        if c["date"] in dstr:
            i = dstr.index(c["date"])
            if c["exception_type"] == "1":
                mask[c["service_id"]] |= 1 << i
            else:
                mask[c["service_id"]] &= ~(1 << i)

    # --- lignes
    routes = {}
    for r in csv.DictReader(op("routes.txt")):
        color = (r.get("route_color") or "").strip()
        text = (r.get("route_text_color") or "").strip()
        routes[r["route_id"]] = {"id": P + r["route_id"], "short": (r["route_short_name"] or "").strip() or "Car",
                                 "long": (r["route_long_name"] or "").strip(), "kind": "car",
                                 "color": "#" + color if color and color.upper() != "FFFFFF" else COLOR,
                                 "text": "#" + text if text and color and color.upper() != "FFFFFF" else "#FFFFFF"}

    # --- arrêts (regroupés par station parente)
    stations, parent = {}, {}
    rows = list(csv.DictReader(op("stops.txt")))
    for s in rows:
        if s.get("location_type") == "1":
            stations[s["stop_id"]] = {"name": s["stop_name"], "lat": float(s["stop_lat"]), "lon": float(s["stop_lon"]), "c": []}
    for s in rows:
        if s.get("location_type", "0") not in ("", "0"):
            continue
        par = s.get("parent_station") or ""
        if par not in stations:
            par = s["stop_id"]
            stations[par] = {"name": s["stop_name"], "lat": float(s["stop_lat"]), "lon": float(s["stop_lon"]), "c": []}
        parent[s["stop_id"]] = par
        stations[par]["c"].append(s["stop_id"])
    keep = {k for k, v in stations.items() if inside(v["lat"], v["lon"])}

    # --- courses
    trips = {}
    shape_of = defaultdict(lambda: defaultdict(int))
    for t in csv.DictReader(op("trips.txt")):
        if mask.get(t["service_id"]) and t["route_id"] in routes:
            trips[t["trip_id"]] = (t["route_id"], t["service_id"])
            if t.get("shape_id"):
                shape_of[t["route_id"]][t["shape_id"]] += 1

    st = defaultdict(list)
    with op("stop_times.txt") as f:
        rd = csv.reader(f)
        h = next(rd)
        it, idp, ia, isd, isq = (h.index(k) for k in ("trip_id", "departure_time", "arrival_time", "stop_id", "stop_sequence"))
        for row in rd:
            if row[it] not in trips:
                continue
            tm = row[idp] or row[ia]
            par = parent.get(row[isd])
            if not tm or par not in keep:
                continue
            st[row[it]].append((int(row[isq]), par, secs(tm)))

    sidx = {s: i for i, s in enumerate(tt["stations"])}
    svidx, oidx, pidx = {}, {tuple(o): i for i, o in enumerate(tt["offsets"])}, {}
    used_st, used_rt = defaultdict(set), set()

    def idx(table, index, key, val):
        if key not in index:
            index[key] = len(table)
            table.append(val)
        return index[key]

    ntrips = 0
    for tid, seq0 in st.items():
        seq0.sort()
        seq = []
        for _, s, tm in seq0:
            if seq and seq[-1][0] == s:
                continue
            seq.append((s, tm))
        if len(seq) < 2:
            continue
        rid, sv = trips[tid]
        stops = tuple(idx(tt["stations"], sidx, P + s, P + s) for s, _ in seq)
        start = seq[0][1]
        offs = tuple(tm - start for _, tm in seq)
        if any(b < a for a, b in zip(offs, offs[1:])):
            continue  # horaires incohérents
        p = idx(tt["patterns"], pidx, (rid, stops), {"r": P + rid, "s": list(stops), "t": []})
        o = idx(tt["offsets"], oidx, offs, list(offs))
        v = idx(tt["services"], svidx, sv, mask[sv])
        tt["patterns"][p]["t"].append([start, o, v, P + tid])
        ntrips += 1
        used_rt.add(rid)
        for s, _ in seq:
            used_st[s].add(P + rid)
    for pi in pidx.values():
        tt["patterns"][pi]["t"].sort()

    # --- tracés (si fournis), coupés à la zone
    wanted = {sh for r in used_rt for sh in shape_of[r]}
    raw = defaultdict(list)
    try:
        for p in csv.DictReader(op("shapes.txt")):
            if p["shape_id"] in wanted:
                raw[p["shape_id"]].append((int(p["shape_pt_sequence"]), float(p["shape_pt_lon"]), float(p["shape_pt_lat"])))
    except KeyError:
        pass
    for rid in used_rt:
        lst = []
        for sh, _ in sorted(shape_of[rid].items(), key=lambda x: -x[1])[:2]:
            pts = [(x, y) for _, x, y in sorted(raw.get(sh, [])) if inside(y, x)]
            if len(pts) >= 2:
                lst.append([[round(x, 5), round(y, 5)] for x, y in dp(pts, 0.00008)])
        net["shapes"][P + rid] = lst

    net["routes"] += sorted((routes[r] for r in used_rt), key=lambda r: (not r["short"].isdigit(), int(r["short"]) if r["short"].isdigit() else 0, r["short"]))
    for s, rs in used_st.items():
        v = stations[s]
        net["stops"].append({"id": P + s, "name": v["name"], "lat": round(v["lat"], 5), "lon": round(v["lon"], 5),
                             "c": [P + c for c in v["c"]], "r": sorted(rs), "k": 3})

    for path, obj, sep in ((net_path, net, (",", ":")), (tt_path, tt, (",", ":"))):
        with open(path, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=path == tt_path, separators=sep)
    print(f"OK cars régionaux : {len(used_rt)} lignes, {ntrips} courses, {len(used_st)} arrêts dans la zone", file=sys.stderr)


if __name__ == "__main__":
    main()

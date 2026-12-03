#!/usr/bin/env python3
"""Build data/network.json from the TBM static GTFS (open data Bordeaux Métropole).

Usage: python3 tools/build_network.py [path/to/gtfs_dir_or_zip]
Without argument, downloads the current GTFS from the open-data endpoint.
"""
import csv, io, json, os, sys, zipfile, urllib.request
from collections import defaultdict, Counter

GTFS_URL = ("https://bdx.mecatran.com/utw/ws/gtfsfeed/static/bordeaux"
            "?apiKey=opendata-bordeaux-metropole-flux-gtfs-rt")
OUT = os.path.join(os.path.dirname(__file__), "..", "data", "network.json")


def opener(src):
    if src and os.path.isdir(src):
        return lambda name: open(os.path.join(src, name), encoding="utf-8-sig", newline="")
    if not src:
        print("Téléchargement du GTFS…", file=sys.stderr)
        data = urllib.request.urlopen(GTFS_URL, timeout=120).read()
        z = zipfile.ZipFile(io.BytesIO(data))
    else:
        z = zipfile.ZipFile(src)
    return lambda name: io.TextIOWrapper(z.open(name), encoding="utf-8-sig", newline="")


def dp(pts, tol):
    """Douglas-Peucker simplification (iterative)."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]; bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        L = dx * dx + dy * dy
        best, bi = -1, -1
        for i in range(a + 1, b):
            px, py = pts[i]
            if L == 0:
                d = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L))
                d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
            if d > best:
                best, bi = d, i
        if best > tol * tol:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]


def main():
    op = opener(sys.argv[1] if len(sys.argv) > 1 else None)

    routes = {}
    for r in csv.DictReader(op("routes.txt")):
        t = int(r["route_type"])
        kind = "tram" if t == 0 else "bato" if t == 4 else "bus"
        color = (r.get("route_color") or "").strip() or ("006BB5" if kind == "bato" else "7A7A7A")
        routes[r["route_id"]] = {
            "id": r["route_id"], "short": r["route_short_name"], "long": r["route_long_name"],
            "kind": kind, "color": "#" + color,
            "text": "#" + ((r.get("route_text_color") or "").strip() or "FFFFFF"),
        }

    trip_route, route_shapes, shape_dir = {}, defaultdict(Counter), {}
    for t in csv.DictReader(op("trips.txt")):
        trip_route[t["trip_id"]] = t["route_id"]
        if t.get("shape_id"):
            route_shapes[t["route_id"]][t["shape_id"]] += 1

    wanted = {s for c in route_shapes.values() for s in c}
    raw = defaultdict(list)
    for p in csv.DictReader(op("shapes.txt")):
        if p["shape_id"] in wanted:
            raw[p["shape_id"]].append((int(p["shape_pt_sequence"]), float(p["shape_pt_lon"]), float(p["shape_pt_lat"])))

    out_shapes = {}
    for rid, cnt in route_shapes.items():
        tol = 0.00002 if routes[rid]["kind"] == "tram" else 0.00006
        lst, seen = [], set()
        for sid, _ in cnt.most_common():
            pts = [(x, y) for _, x, y in sorted(raw[sid])]
            pts = dp(pts, tol)
            key = (round(pts[0][0], 3), round(pts[0][1], 3), round(pts[-1][0], 3), round(pts[-1][1], 3), len(pts) // 5)
            if key in seen:
                continue
            seen.add(key)
            lst.append([[round(x, 5), round(y, 5)] for x, y in pts])
        out_shapes[rid] = lst

    stops, parent_of = {}, {}
    for s in csv.DictReader(op("stops.txt")):
        if s["location_type"] == "1":
            stops[s["stop_id"]] = {"id": s["stop_id"], "name": s["stop_name"],
                                   "lat": round(float(s["stop_lat"]), 5), "lon": round(float(s["stop_lon"]), 5),
                                   "children": [], "routes": set()}
        else:
            parent_of[s["stop_id"]] = (s["parent_station"], s["stop_name"], float(s["stop_lat"]), float(s["stop_lon"]))
    for cid, (par, name, lat, lon) in parent_of.items():
        if par and par in stops:
            stops[par]["children"].append(cid)
        else:  # orphan stop: promote it to its own station
            stops[cid] = {"id": cid, "name": name, "lat": round(lat, 5), "lon": round(lon, 5),
                          "children": [cid], "routes": set()}
            parent_of[cid] = (cid, name, lat, lon)

    print("Lecture de stop_times…", file=sys.stderr)
    seen_pairs = set()
    with op("stop_times.txt") as f:
        rd = csv.reader(f)
        h = next(rd)
        it, isd = h.index("trip_id"), h.index("stop_id")
        for row in rd:
            pair = (row[it], row[isd])
            r = trip_route.get(row[it])
            if not r:
                continue
            k = (r, row[isd])
            if k in seen_pairs:
                continue
            seen_pairs.add(k)
            par = parent_of.get(row[isd], (None,))[0]
            if par in stops:
                stops[par]["routes"].add(r)

    order = {"tram": 0, "bato": 1, "bus": 2}
    def rkey(r):
        s = r["short"]
        return (order[r["kind"]], 0 if s.isdigit() else 1, int(s) if s.isdigit() else 0, s)

    used_routes = [r for r in routes.values() if r["id"] in out_shapes]
    used_routes.sort(key=rkey)
    out_stops = []
    for s in stops.values():
        if not s["routes"]:
            continue
        rs = sorted(s["routes"], key=lambda i: rkey(routes[i]) if i in routes else (9,))
        out_stops.append({"id": s["id"], "name": s["name"], "lat": s["lat"], "lon": s["lon"],
                          "c": s["children"], "r": rs,
                          "k": min((order[routes[i]["kind"]] for i in rs if i in routes), default=2)})

    net = {"generated": __import__("datetime").datetime.now().isoformat(timespec="minutes"),
           "routes": used_routes, "shapes": out_shapes, "stops": out_stops}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(net, f, ensure_ascii=False, separators=(",", ":"))
    print(f"OK: {len(used_routes)} lignes, {sum(map(len, out_shapes.values()))} tracés, "
          f"{len(out_stops)} arrêts → {os.path.getsize(OUT)//1024} Ko", file=sys.stderr)


if __name__ == "__main__":
    main()

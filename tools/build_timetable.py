#!/usr/bin/env python3
"""Build data/timetable.json (compact timetable for the trip planner) from the TBM static GTFS.

Usage: python3 tools/build_timetable.py [path/to/gtfs_dir_or_zip] [--days N]

Format (all indexes are positions in the arrays):
  days      : ["YYYYMMDD", ...]   N consecutive service days starting today
  services  : [bitmask, ...]      bit d set = service runs on days[d]
  stations  : ["parent_station_id", ...]   same ids as network.json stops
  offsets   : [[dep_offset_s, ...], ...]   per-stop offsets from the trip's first departure
  patterns  : [{r: route_id, s: [station idx...], t: [[start_s, offsets idx, service idx, trip_id], ...]}]
              trips sorted by start time; start_s can exceed 86400 (after-midnight trips)
"""
import csv, json, os, sys, datetime
from collections import defaultdict

sys.path.insert(0, os.path.dirname(__file__))
from build_network import opener  # noqa: E402

OUT = os.path.join(os.path.dirname(__file__), "..", "data", "timetable.json")


def secs(t):
    h, m, s = t.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    ndays = 14
    if "--days" in sys.argv:
        ndays = int(sys.argv[sys.argv.index("--days") + 1])
    op = opener(args[0] if args else None)

    # Paris time is what matters for "today"; the build runs close enough to it.
    today = datetime.date.today()
    days = [today + datetime.timedelta(d) for d in range(ndays)]
    dstr = [d.strftime("%Y%m%d") for d in days]

    mask = defaultdict(int)
    wd = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    for c in csv.DictReader(op("calendar.txt")):
        for i, d in enumerate(days):
            s = d.strftime("%Y%m%d")
            if c["start_date"] <= s <= c["end_date"] and c[wd[d.weekday()]] == "1":
                mask[c["service_id"]] |= 1 << i
    for c in csv.DictReader(op("calendar_dates.txt")):
        if c["date"] in dstr:
            i = dstr.index(c["date"])
            if c["exception_type"] == "1":
                mask[c["service_id"]] |= 1 << i
            else:
                mask[c["service_id"]] &= ~(1 << i)

    trips = {}
    for t in csv.DictReader(op("trips.txt")):
        if mask.get(t["service_id"]):
            trips[t["trip_id"]] = (t["route_id"], t["service_id"])

    parent = {}
    for s in csv.DictReader(op("stops.txt")):
        if s["location_type"] != "1":
            parent[s["stop_id"]] = s["parent_station"] or s["stop_id"]

    print("Lecture de stop_times…", file=sys.stderr)
    st = defaultdict(list)
    with op("stop_times.txt") as f:
        rd = csv.reader(f)
        h = next(rd)
        it, idp, ia, isd, isq = (h.index(k) for k in ("trip_id", "departure_time", "arrival_time", "stop_id", "stop_sequence"))
        for row in rd:
            if row[it] in trips:
                st[row[it]].append((int(row[isq]), parent.get(row[isd], row[isd]), secs(row[idp] or row[ia])))

    stations, sidx = [], {}
    services, svidx = [], {}
    offsets, oidx = [], {}
    patterns, pidx = [], {}

    def idx(table, index, key, val=None):
        if key not in index:
            index[key] = len(table)
            table.append(key if val is None else val)
        return index[key]

    for tid, rows in st.items():
        rows.sort()
        # drop consecutive duplicates (same station twice in a row)
        seq = []
        for _, s, t in rows:
            if seq and seq[-1][0] == s:
                continue
            seq.append((s, t))
        if len(seq) < 2:
            continue
        rid, sv = trips[tid]
        stops = tuple(idx(stations, sidx, s) for s, _ in seq)
        start = seq[0][1]
        offs = tuple(t - start for _, t in seq)
        p = idx(patterns, pidx, (rid, stops), {"r": rid, "s": list(stops), "t": []})
        o = idx(offsets, oidx, offs)
        v = idx(services, svidx, sv)
        patterns[p]["t"].append([start, o, v, tid])

    for p in patterns:
        p["t"].sort()
    out = {"generated": datetime.datetime.now().isoformat(timespec="minutes"), "days": dstr,
           "services": [mask[s] for s in services], "stations": stations,
           "offsets": [list(o) for o in offsets], "patterns": patterns}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"OK: {len(patterns)} patterns, {sum(len(p['t']) for p in patterns)} courses, {len(offsets)} profils, "
          f"{len(stations)} stations, {len(days)} jours → {os.path.getsize(OUT)//1024} Ko", file=sys.stderr)


if __name__ == "__main__":
    main()

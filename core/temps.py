"""Temperatures card: every sensor's reading now and its trend over 1 hour, 24 hours, 7 days or 30 days.

The readings come from swizzin's root collector (scripts/panel-sensors-collect, swizzin-sensors.timer,
every 2 minutes), which reads the kernel's sensors, the server's management controller (IPMI) and the drive
temperatures from SMART:
  /var/lib/swizzin/sensors/current.json   latest reading of every sensor: group, label, source, limit, °C
  /var/lib/swizzin/sensors/recent.jsonl   one line per run, last 48 hours
  /var/lib/swizzin/sensors/hourly.json    per sensor and finished hour: [min, average, max, readings], 31 days

How the numbers are worked out:
  group now        the hottest sensor of the group in the latest reading (a group is as warm as its warmest part)
  group line       at each point, the hottest sensor of the group. 1 hour: every reading. 24 hours: 10-minute
                   steps, each the average of the readings in it. 7 days: hourly averages. 30 days: 3-hour steps,
                   each the average of its hours. A step with no readings is left empty, so a stopped server
                   shows as a gap, never as a straight line drawn across it.
  lowest / highest per sensor: its real lowest and highest reading in the range (the hourly files keep each
                   hour's min and max, so a 30-second spike still shows as the 30-day peak though the line is
                   averaged). Per group: highest = the hottest any of its sensors got; lowest = the coolest the
                   group's line (its hottest sensor) got - for hourly ranges, per hour the highest of its
                   sensors' lowest readings, which is what the hottest sensor was at least.
  levels           hot at the sensor's limit (its own critical/max value, else a default for its kind),
                   warm from 10 °C below it
"""
import json
import os
import time

BASE = "/var/lib/swizzin/sensors"
RANGES = {"1h": (3600, 0), "24h": (86400, 600), "7d": (7 * 86400, 3600), "30d": (30 * 86400, 3 * 3600)}
STEP_RAW = 120                       # the collector's interval
STALE = 10 * 60                      # no reading for this long: the timer isn't running
WARM_BELOW = 10
ORDER = ("cpu", "chipset", "motherboard", "ram", "drives", "inlet", "exhaust", "psu", "network", "gpu", "other")
LABELS = {"cpu": "CPU", "inlet": "Air in", "exhaust": "Air out", "motherboard": "Motherboard", "chipset": "Chipset",
          "ram": "RAM", "drives": "Drives", "network": "Network", "psu": "Power supplies", "gpu": "GPU", "other": "Other"}


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and 0 < v < 125


def _load(name):
    try:
        with open(os.path.join(BASE, name)) as f:
            v = json.load(f)
        return v if isinstance(v, dict) else None
    except (OSError, ValueError):
        return None


def _recent(since):
    out = []
    try:
        with open(os.path.join(BASE, "recent.jsonl")) as f:
            for line in f:
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                if isinstance(r, dict) and isinstance(r.get("t"), int) and r["t"] >= since and isinstance(r.get("v"), dict):
                    out.append((r["t"], {k: float(v) for k, v in r["v"].items() if _num(v)}))
    except OSError:
        pass
    out.sort(key=lambda r: r[0])
    return out


def level(c, limit):
    if c is None or limit is None:
        return "ok"
    if c >= limit:
        return "hot"
    return "warm" if c >= limit - WARM_BELOW else "ok"


def _hourly_from_recent(samples, after):
    """Hours not rolled up yet (the one under way, or a late roll-up), built from the readings the same way
    the collector does it: {hour: {sensor: [min, avg, max, n]}}."""
    acc = {}
    for t, vals in samples:
        h = t - t % 3600
        if h <= after:
            continue
        for sid, c in vals.items():
            b = acc.setdefault(h, {}).setdefault(sid, [c, 0.0, c, 0])
            b[0], b[2] = min(b[0], c), max(b[2], c)
            b[1] += c
            b[3] += 1
    return {h: {sid: [b[0], b[1] / b[3], b[2], b[3]] for sid, b in s.items()} for h, s in acc.items()}


def _points(rng, now):
    """[(t, {sensor: value})] for the line, [(t, {sensor: lowest in that point})] and {sensor: [lowest,
    highest]} over the range."""
    span, step = RANGES[rng]
    start = now - span
    lo_hi = {}

    def seen(sid, lo, hi):
        b = lo_hi.get(sid)
        lo_hi[sid] = [lo, hi] if b is None else [min(b[0], lo), max(b[1], hi)]

    if rng in ("1h", "24h"):
        samples = _recent(start)
        for _, vals in samples:
            for sid, c in vals.items():
                seen(sid, c, c)
        return samples, samples, lo_hi
    hdoc = _load("hourly.json") or {}
    hours = {}
    for h, sens in (hdoc.get("hours") or {}).items():
        try:
            h = int(h)
        except ValueError:
            continue
        if h + 3600 <= start or not isinstance(sens, dict):
            continue
        hours[h] = {sid: v for sid, v in sens.items()
                    if isinstance(v, list) and len(v) >= 3 and all(_num(x) for x in v[:3]) and v[0] <= v[1] <= v[2]}
    done = max(hours) if hours else start - start % 3600 - 3600
    for h, sens in _hourly_from_recent(_recent(done + 3600), done).items():
        if h + 3600 > start:
            hours[h] = sens
    pts, mins = [], []
    for h in sorted(hours):
        for sid, v in hours[h].items():
            seen(sid, v[0], v[2])
        pts.append((h, {sid: v[1] for sid, v in hours[h].items()}))
        mins.append((h, {sid: v[0] for sid, v in hours[h].items()}))
    return pts, mins, lo_hi


def _series(pts, rng, now, groups_of):
    """Times and one line per group (hottest sensor of the group at each point; None = no reading)."""
    span, step = RANGES[rng]
    start = now - span
    keys = sorted({g for g in groups_of.values()}, key=lambda g: ORDER.index(g) if g in ORDER else 99)
    hottest = []
    for t, vals in pts:
        row = {}
        for sid, c in vals.items():
            g = groups_of.get(sid)
            if g is not None and (g not in row or c > row[g]):
                row[g] = c
        hottest.append((t, row))
    if step == 0:
        # every reading; a missing run (more than 3 intervals apart) breaks the line
        ts, lines, prev = [], {g: [] for g in keys}, None
        for t, row in hottest:
            if prev is not None and t - prev > 3 * STEP_RAW:
                ts.append(prev + STEP_RAW)
                for g in keys:
                    lines[g].append(None)
            ts.append(t)
            for g in keys:
                lines[g].append(round(row[g], 1) if g in row else None)
            prev = t
        return ts, lines, STEP_RAW
    first = start - start % step
    n = (now - first) // step + 1
    sums = [dict() for _ in range(n)]
    for t, row in hottest:
        i = (t - first) // step
        if 0 <= i < n:
            for g, c in row.items():
                s = sums[i].setdefault(g, [0.0, 0])
                s[0] += c
                s[1] += 1
    ts = [first + i * step for i in range(n)]
    lines = {g: [round(sums[i][g][0] / sums[i][g][1], 1) if g in sums[i] else None for i in range(n)] for g in keys}
    # trim leading steps with no data at all so a new install's chart starts where the readings do
    lead = next((i for i in range(n) if any(lines[g][i] is not None for g in keys)), n)
    # and the step under way when nothing has landed in it yet (it would draw as a break at the very end)
    end = n - 1 if n > lead and not any(lines[g][n - 1] is not None for g in keys) else n
    return ts[lead:end], {g: v[lead:end] for g, v in lines.items()}, step


def get(rng="24h", now=None):
    rng = rng if rng in RANGES else "24h"
    now = int(now or time.time())
    cur = _load("current.json")
    if not cur or not isinstance(cur.get("sensors"), list):
        return {"available": False}
    t_cur = cur.get("t") if isinstance(cur.get("t"), int) else 0
    hdoc_sensors = (_load("hourly.json") or {}).get("sensors") or {}
    meta = {}
    for sid, m in hdoc_sensors.items():
        if isinstance(m, dict) and m.get("group") in LABELS:
            meta[sid] = m
    current = {}
    for s in cur["sensors"]:
        if isinstance(s, dict) and isinstance(s.get("id"), str) and s.get("group") in LABELS and _num(s.get("c")):
            meta[s["id"]] = s
            current[s["id"]] = float(s["c"])
    pts, mins, lo_hi = _points(rng, now)
    groups_of = {sid: m["group"] for sid, m in meta.items()}
    ts, lines, step = _series(pts, rng, now, {sid: g for sid, g in groups_of.items() if sid in lo_hi or sid in current})
    line_low = {}                                   # per group: the coolest its hottest sensor got
    for _, vals in mins:
        top = {}
        for sid, c in vals.items():
            g = groups_of.get(sid)
            if g is not None and c > top.get(g, -1):
                top[g] = c
        for g, c in top.items():
            line_low[g] = min(line_low.get(g, c), c)
    stale = now - t_cur > STALE
    sensors = []
    for sid, m in meta.items():
        if sid not in current and sid not in lo_hi:
            continue
        lim = m.get("limit") if _num(m.get("limit")) else None
        c = None if stale else current.get(sid)
        lo, hi = lo_hi.get(sid, [c, c]) if sid in lo_hi or c is not None else [None, None]
        sensors.append({"id": sid, "group": m["group"], "label": str(m.get("label") or sid)[:80],
                        "source": str(m.get("source") or "")[:24], "c": c, "limit": lim, "level": level(c, lim),
                        "low": lo, "high": hi})
    sensors.sort(key=lambda s: (ORDER.index(s["group"]) if s["group"] in ORDER else 99, -(s["c"] or 0), s["label"]))
    groups = []
    for g in sorted({s["group"] for s in sensors}, key=lambda g: ORDER.index(g) if g in ORDER else 99):
        mine = [s for s in sensors if s["group"] == g]
        live = [s for s in mine if s["c"] is not None]
        top = max(live, key=lambda s: s["c"]) if live else None
        worst = max((s["level"] for s in mine), key=("ok", "warm", "hot").index)
        highs = [s["high"] for s in mine if s["high"] is not None]
        vals = [v for v in lines.get(g, []) if v is not None]
        groups.append({"key": g, "label": LABELS[g], "now": top["c"] if top else None,
                       "hottest": top["label"] if top else None, "limit": top["limit"] if top else None,
                       "level": worst, "count": len(mine), "low": line_low.get(g, top["c"] if top else None),
                       "high": max(highs) if highs else None,
                       "avg": round(sum(vals) / len(vals), 1) if vals else None})
    return {"available": True, "range": rng, "t": t_cur, "stale": stale, "step": step,
            "groups": groups, "sensors": sensors, "series": {"t": ts, "lines": lines}}

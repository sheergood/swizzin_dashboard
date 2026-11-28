"""Disk history, growth forecast and "what's using the disk" for the Memory & storage card.

The numbers come from swizzin's root collector (scripts/panel-disk-collect, swizzin-disk.timer):
  /var/lib/swizzin/disk-history.json  [time, used, size, available] per filesystem, every ~3 hours
  /var/lib/swizzin/disk-usage.json    categories per filesystem, rescanned every ~6 hours

How the forecast is worked out (all in bytes and seconds, rounded only for display):
  growth per day   least-squares slope of "used" over the last 14 days of samples, the current
                   reading included. Needs 3 or more samples spread over at least 2 days.
  full in about    available space now / growth per day, only while it's growing by more than
                   50 MiB a day (otherwise "not growing"). "Available" is what df calls Avail: space
                   ordinary users can still write, so "full" is when downloads start failing.
  added this week  used now minus used at the newest sample that's at least 7 days old (or, with
                   less history, the oldest sample, and the answer says since when).
"""
import os
import shutil
import time

HIST = "/var/lib/swizzin/disk-history.json"
USAGE = "/var/lib/swizzin/disk-usage.json"
DAY = 86400
WINDOW_DAYS = 14
CHART_DAYS = 30
MIN_GROWTH = 50 * 1024 * 1024          # per day: below this the disk counts as not growing
MAX_POINTS = 240                        # chart points sent to the browser per filesystem


def _read(path):
    import json
    try:
        with open(path) as f:
            v = json.load(f)
        return v if isinstance(v, dict) else None
    except (OSError, ValueError):
        return None


def _num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and x >= 0


def _clean(points):
    out = [p for p in points if isinstance(p, list) and len(p) >= 4 and all(_num(v) for v in p[:4])]
    out.sort(key=lambda p: p[0])
    return out


def slope_per_day(points):
    """Least-squares growth of points [[t, used], ...] in bytes per day, or None."""
    if len(points) < 3:
        return None
    t0 = points[0][0]
    xs = [(p[0] - t0) / DAY for p in points]
    ys = [float(p[1]) for p in points]
    if xs[-1] - xs[0] < 2:
        return None
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    var = sum((x - mx) ** 2 for x in xs)
    if var <= 0:
        return None
    return sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / var


def forecast(points, now_used, now_avail, now=None):
    """points: [[t, used, size, avail], ...] (any order); the current reading is added to them."""
    now = now or time.time()
    pts = [p for p in _clean(points) if p[0] <= now] + [[now, now_used, 0, now_avail]]
    recent = [p for p in pts if p[0] >= now - WINDOW_DAYS * DAY]
    per_day = slope_per_day(recent)
    out = {"per_day": None, "full_days": None, "full_at": None, "added": None, "added_since": None,
           "window_days": WINDOW_DAYS, "enough": per_day is not None}
    if per_day is not None:
        out["per_day"] = round(per_day)
        if per_day > MIN_GROWTH:
            days = now_avail / per_day
            out["full_days"] = round(days, 1)
            out["full_at"] = int(now + days * DAY)
    older = [p for p in pts[:-1] if p[0] <= now - 7 * DAY]
    if older:
        out["added"], out["added_since"] = int(now_used - older[-1][1]), int(older[-1][0])
    elif len(pts) > 1 and now - pts[0][0] >= DAY:
        out["added"], out["added_since"] = int(now_used - pts[0][1]), int(pts[0][0])
    return out


def _chart(points, now):
    """The last 30 days as [[t, used]], thinned evenly to at most MAX_POINTS (first and last kept)."""
    pts = [[int(p[0]), int(p[1])] for p in points if p[0] >= now - CHART_DAYS * DAY]
    if len(pts) <= MAX_POINTS:
        return pts
    step = (len(pts) - 1) / (MAX_POINTS - 1)
    return [pts[round(i * step)] for i in range(MAX_POINTS)]


def get(mounts, cfg=None, now=None):
    """What the card shows, for the filesystems the panel lists."""
    now = now or time.time()
    hist = _read((cfg or {}).get("DISK_HISTORY_FILE") or HIST)
    use = _read((cfg or {}).get("DISK_USAGE_FILE") or USAGE)
    hm = (hist or {}).get("mounts") if isinstance((hist or {}).get("mounts"), dict) else {}
    um = (use or {}).get("mounts") if isinstance((use or {}).get("mounts"), dict) else {}
    out = {"collector": hist is not None or use is not None, "scanned": None, "took": None, "mounts": {}}
    if use and _num(use.get("scanned")):
        out["scanned"], out["took"] = int(use["scanned"]), use.get("took") if _num(use.get("took")) else None
    for m in mounts:
        try:
            u = shutil.disk_usage(m)
        except OSError:
            continue
        pts = _clean(hm.get(m) or [])
        entry = {"size": u.total, "used": u.used, "avail": u.free,
                 "points": _chart(pts, now) + [[int(now), u.used]],
                 "forecast": forecast(pts, u.used, u.free, now), "usage": None}
        b = um.get(m)
        if isinstance(b, dict) and isinstance(b.get("cats"), list):
            cats = []
            for c in b["cats"]:
                if not isinstance(c, dict) or not _num(c.get("bytes")):
                    continue
                cats.append({"key": str(c.get("key", ""))[:20], "label": str(c.get("label", ""))[:60], "bytes": int(c["bytes"]),
                             "top": [{"path": str(t.get("path", ""))[:300], "bytes": int(t["bytes"])}
                                     for t in (c.get("top") or [])[:8] if isinstance(t, dict) and _num(t.get("bytes"))],
                             "paths": [{"path": str(t.get("path", ""))[:300], "bytes": int(t["bytes"])}
                                       for t in (c.get("paths") or [])[:8] if isinstance(t, dict) and _num(t.get("bytes"))]})
            used = int(b["used"]) if _num(b.get("used")) else u.used
            counted = sum(c["bytes"] for c in cats)
            entry["usage"] = {"used": used, "size": int(b["size"]) if _num(b.get("size")) else u.total,
                              "cats": cats, "other": max(0, used - counted), "over": counted > used * 1.02}
        out["mounts"][m] = entry
    return out

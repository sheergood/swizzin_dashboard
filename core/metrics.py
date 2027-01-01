"""Metrics history for the Telemetry charts: reads the SQLite file swizzin's metrics collector writes
(swizzin-metrics.service, /usr/local/libexec/swizzin/panel-metrics-collect) and serves one window of it.

The collector samples every 5 s and keeps four tables with the same columns:
    raw  every sample, 48 hours        m1  1-minute buckets, 30 days
    h1   1-hour buckets, 400 days      d1  1-day buckets, forever
Aggregated tiers hold the bucket mean, plus a *_max column for CPU total, network and disk.

The panel opens the file read-only (`mode=ro`; the collector uses journal_mode=DELETE so readers never
need to write), picks the tier for the window, and downsamples on the server to at most MAX_POINTS points
per series: fixed-width buckets aligned to the clock (so a chart that refreshes doesn't wobble), the mean
of each column, and the max of the *_max columns, so a short spike still shows as the peak envelope.

Everything here except `get` is a pure function and is unit tested (tests/test_core.py)."""
import math
import os
import sqlite3
import threading
import time

try:
    from urllib.parse import quote
except ImportError:  # pragma: no cover
    from urllib import quote

DB_PATH = "/var/lib/swizzin/metrics/metrics.sqlite3"
MAX_POINTS = 720          # per series, after downsampling
ROW_BUDGET = 20000        # most rows read from one tier for one window
MAX_SPAN = 400 * 86400    # widest window (h1 is kept 400 days)
MIN_SPAN = 60

# name, seconds per row, how long the collector keeps it
TIERS = (("raw", 5, 48 * 3600), ("m1", 60, 30 * 86400), ("h1", 3600, 400 * 86400), ("d1", 86400, None))
TIER_STEP = dict((n, s) for n, s, _ in TIERS)

PRESETS = {"5m": 300, "15m": 900, "1h": 3600, "6h": 6 * 3600, "24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400}

# ?series= name -> columns. *_max columns are peaks (max of maxes when downsampling); the rest are means.
SERIES = {
    "cpu": ("cpu_user", "cpu_system", "cpu_iowait", "cpu_steal", "cpu_other", "cpu_total", "cpu_total_max"),
    "load": ("load1", "load5", "load15"),
    "mem": ("mem_total", "mem_used", "mem_cached", "mem_buffers", "mem_available"),
    "swap": ("swap_total", "swap_used"),
    "net": ("net_rx", "net_tx", "net_rx_max", "net_tx_max"),
    "disk": ("disk_read", "disk_write", "disk_read_max", "disk_write_max"),
    "procs": ("procs_running", "procs_blocked"),
}
# a *_max column falls back to its mean column when the tier has no peak (raw rows, older collector)
PEAK_OF = {"cpu_total_max": "cpu_total", "net_rx_max": "net_rx", "net_tx_max": "net_tx",
           "disk_read_max": "disk_read", "disk_write_max": "disk_write"}
NICE_WIDTHS = (5, 10, 15, 20, 30, 60, 120, 180, 300, 600, 900, 1200, 1800, 3600, 7200, 10800, 21600, 43200, 86400,
               172800, 345600, 604800)

MISSING = "History isn't available yet: run box update on the server to install the metrics collector."


# ----------------------------------------------------------------------------- pure helpers
def parse_range(value):
    """'5m' | '15m' | '1h' | '6h' | '24h' | '7d' | '30d', or any '<n>s|m|h|d' from 1 minute to 400 days
    (the charts' zoom halves and doubles the window). Returns seconds, or None when it isn't one."""
    if value is None:
        return None
    v = str(value).strip().lower()
    if v in PRESETS:
        return PRESETS[v]
    if len(v) < 2 or len(v) > 8 or v[-1] not in "smhd" \
            or not all("0" <= c <= "9" for c in v[:-1]):     # ASCII digits only: "²m" passes isdigit()
        return None
    n = int(v[:-1]) * {"s": 1, "m": 60, "h": 3600, "d": 86400}[v[-1]]
    return n if MIN_SPAN <= n <= MAX_SPAN else None


def parse_series(value):
    """'cpu,net' -> ['cpu', 'net'] in a fixed order; unknown names are ignored; nothing -> every series."""
    want = [s.strip().lower() for s in str(value or "").split(",") if s.strip()]
    out = [s for s in SERIES if s in want]
    return out or list(SERIES)


def pick_tier(span, start, end, now, started=None, budget=ROW_BUDGET):
    """The finest tier that still holds the window and needs at most `budget` rows for it.
    Windows of an hour or less read the 5-second samples; longer ones start at 1-minute buckets (24 h is
    1440 rows, 7 days 10080); 30 days moves on to hourly buckets. Only the part of the window the
    collector has been running for counts, so a server that started collecting two hours ago still gets a
    detailed 30-day chart instead of two hourly points."""
    eff_start = max(start, started) if started else start
    eff_span = max(end - eff_start, 0)
    first = 0 if span <= 3600 else 1
    for name, step, keep in TIERS[first:]:
        if keep is not None and now - eff_start > keep:
            continue
        if eff_span / float(step) > budget:
            continue
        return name
    return "d1"


def bucket_width(span, step, max_points=MAX_POINTS):
    """Width of a downsampling bucket: a whole number of tier steps from a list of round sizes, wide
    enough that the window fits in about max_points buckets (one more for a partial bucket at the edge)."""
    need = span / float(max(max_points, 1))
    if need <= step:
        return step
    for w in NICE_WIDTHS:
        if w >= need and w % step == 0:
            return w
    return int(math.ceil(need / step) * step)


def downsample(rows, cols, width, peaks=None):
    """rows: [(t, v1, v2, ...)] sorted by t, values in `cols` order (None for missing).
    Buckets of `width` seconds aligned to the epoch. Each bucket gives its start time, the mean of every
    column, and for the columns in `peaks` the largest value instead (spikes stay visible).
    Returns (t list, {col: list})."""
    peaks = set(peaks or ())
    ts, out = [], dict((c, []) for c in cols)
    cur, acc = None, None

    def flush():
        ts.append(cur)
        for i, c in enumerate(cols):
            vals = acc[i]
            if not vals:
                out[c].append(None)
            elif c in peaks:
                out[c].append(max(vals))
            else:
                out[c].append(sum(vals) / len(vals))

    for r in rows:
        b = (int(r[0]) // width) * width
        if b != cur:
            if cur is not None:
                flush()
            cur, acc = b, [[] for _ in cols]
        for i in range(len(cols)):
            v = r[i + 1]
            if v is not None:
                acc[i].append(v)
    if cur is not None:
        flush()
    return ts, out


def round_values(data):
    """Keep the JSON small: 3 significant decimals for small numbers, whole numbers for big ones."""
    def r(v):
        if v is None:
            return None
        a = abs(v)
        return int(round(v)) if a >= 1000 else round(v, 3)
    return dict((k, [r(v) for v in vals]) for k, vals in data.items())


def window(span, end_arg, now, max_span=MAX_SPAN):
    """(start, end, live) for a window of `span` seconds ending at `end_arg` (unix seconds) or now.
    An end in the future, or within 5 seconds of now, means the live window."""
    end = now
    live = True
    if end_arg is not None:
        try:
            e = int(float(end_arg))
        except (TypeError, ValueError, OverflowError):     # junk, nan, inf, 1e309
            e = None
        if e is not None and e < now - 5:
            end = max(e, int(now) - max_span)
            live = False
    return end - span, end, live


# ----------------------------------------------------------------------------- reading
_cache = {}
_cache_lock = threading.Lock()
CACHE_LIVE = 4            # seconds a live window is reused (the charts poll every few seconds)
CACHE_PAST = 60


def _connect(path, timeout=1.0):
    uri = "file:{}?mode=ro".format(quote(os.path.abspath(path)))
    return sqlite3.connect(uri, uri=True, timeout=timeout, check_same_thread=False)


def _columns(con, table):
    return [r[1] for r in con.execute("PRAGMA table_info({})".format(table))]


def _read(path, span, start, end, now, cols):
    """One look at the database: the collector's meta, the tier for the window, its rows (with a bucket's
    margin on the left) and the newest sample's time. Returns (tier, step, width, rows, meta, last)."""
    con = _connect(path)
    try:
        meta = {}
        try:
            meta = dict(con.execute("SELECT k, v FROM meta").fetchall())
        except sqlite3.OperationalError as e:
            if _busy(e):
                raise
        started = _meta_out(meta)["started"]
        tier = pick_tier(span, start, end, now, started=started)
        step = TIER_STEP[tier]
        width = bucket_width(span, step)
        have = set(_columns(con, tier))
        if "t" not in have:
            raise sqlite3.DatabaseError("no {} table yet".format(tier))
        sel = []
        for c in cols:
            if c in have:
                sel.append(c)
            elif c in PEAK_OF and PEAK_OF[c] in have:
                sel.append(PEAK_OF[c])
            else:
                sel.append("NULL")
        lo = (int(start) // width) * width
        q = "SELECT t, {} FROM {} WHERE t >= ? AND t <= ? ORDER BY t".format(", ".join(sel), tier)
        rows = con.execute(q, (lo, int(end))).fetchall()
        last = None
        if "raw" in [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]:
            last = con.execute("SELECT max(t) FROM raw").fetchone()[0]
        return tier, step, width, rows, meta, last
    finally:
        con.close()


def _meta_out(meta):
    def num(v):
        try:
            return int(float(v))
        except (TypeError, ValueError):
            return None
    return {"iface": meta.get("iface") or None, "ncpu": num(meta.get("ncpu")),
            "started": num(meta.get("started")), "version": meta.get("version")}


def get(config, range_arg, series_arg=None, end_arg=None, now=None, retries=3):
    """The /api/metrics answer. Never raises for a missing, unreadable, locked or empty database: the
    reply says `available: false` with a reason the page shows instead."""
    span = parse_range(range_arg or "1h")
    if span is None:
        return {"error": "range must be 5m, 15m, 1h, 6h, 24h, 7d, 30d or a duration like 90m"}, 400
    series = parse_series(series_arg)
    path = config.get("METRICS_DB") or DB_PATH
    now = time.time() if now is None else now
    start, end, live = window(span, end_arg, int(now))
    key = (path, span, None if live else int(end), tuple(series))
    t0 = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and hit[0] > t0:
            return hit[1]

    base = {"available": False, "range": range_arg or "1h", "span": span, "start": start, "end": end, "live": live,
            "now": int(now), "series": series}
    if not os.path.exists(path):
        base.update(reason="missing", message=MISSING)
        return base
    if not os.access(path, os.R_OK):
        base.update(reason="unreadable",
                    message="The panel can't read the metrics history (file permissions): run box update on the server.")
        return base

    cols = [c for s in series for c in SERIES[s]]
    peaks = [c for c in cols if c.endswith("_max")]
    got, err = None, None
    for attempt in range(max(retries, 1)):
        try:
            got = _read(path, span, start, end, now, cols)
            break
        except sqlite3.OperationalError as e:      # locked / busy while the collector writes: wait a little
            err = e
            if not _busy(e):
                break
            time.sleep(0.15 * (attempt + 1))
        except sqlite3.DatabaseError as e:         # not a database, no tables yet, malformed
            err = e
            break
    if got is None:
        if _busy(err):
            with _cache_lock:                      # the last good answer for this same window, marked stale
                hit = _cache.get(key)
            if hit:
                out = dict(hit[1])
                out["stale"] = True
                return out
            base.update(reason="busy", message="The metrics history is busy; the chart tries again in a moment.")
        else:
            base.update(reason="unreadable",
                        message="The metrics history couldn't be read ({}). Run box update on the server.".format(err))
        return base
    tier, step, width, rows, meta, last = got

    rows = [r for r in rows if r[0] <= now + 60]
    if width == step:
        ts = [int(r[0]) for r in rows]
        data = dict((c, [r[i + 1] for r in rows]) for i, c in enumerate(cols))
    else:
        ts, data = downsample(rows, cols, width, peaks)
    out = {"available": True, "range": range_arg or "1h", "span": span, "start": start, "end": end, "live": live,
           "now": int(now), "series": series, "tier": tier, "tier_step": step, "step": width, "t": ts,
           "data": round_values(data), "meta": _meta_out(meta), "last": last}
    if not ts:
        out["empty"] = True
        out["message"] = "No samples in this window yet." if last else \
            "The metrics collector hasn't written anything yet; the first points appear within a minute."
    with _cache_lock:
        if len(_cache) > 64:
            for k in [k for k, v in _cache.items() if v[0] <= t0]:
                _cache.pop(k, None)
            if len(_cache) > 64:
                _cache.clear()
        _cache[key] = (t0 + (CACHE_LIVE if live else CACHE_PAST), out)
    return out


# ----------------------------------------------------------------------------- per app (swizzin sheergood-33)
APPS_MISSING = "Per-app history starts after box update on the server."
APP_M1_KEEP = 8 * 86400      # the collector keeps per-app minutes this long, hours 400 days


def _read_apps(path, start, end, now):
    con = _connect(path)
    try:
        tables = set(r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'"))
        since = None
        if "meta" in tables:
            r = con.execute("SELECT v FROM meta WHERE k = 'apps_since'").fetchone()
            since = _meta_out({"started": r[0]})["started"] if r else None
        if since is None or not {"app_m1", "app_h1", "m1", "h1"} <= tables:
            return None
        # minutes while they're kept, hours beyond; both sides of "everything else" from the same buckets, and
        # only from when per-app history began (a 24 h window the day of the update would divide by 24 h)
        start = max(start, since)
        app, server = ("app_m1", "m1") if now - start <= APP_M1_KEEP else ("app_h1", "h1")
        # one look for both, so a minute the collector commits in between can't count on one side only
        con.execute("BEGIN")
        n, cpu, mem = con.execute("SELECT COUNT(*), AVG(cpu_total), AVG(mem_used) FROM {} WHERE t >= ? AND t < ?"
                                  .format(server), (start, end)).fetchone()
        rows = con.execute("SELECT unit, SUM(cpu), MAX(cpu_max), SUM(mem), MAX(mem_max) FROM {} "
                           "WHERE t >= ? AND t < ? GROUP BY unit".format(app), (start, end)).fetchall()
        con.execute("COMMIT")
        return since, app, n, cpu, mem, rows
    finally:
        con.close()


def apps(config, range_arg, end_arg=None, now=None):
    """The /api/metrics/apps answer: each busy unit's average and peak CPU (% of all CPUs) and memory (bytes, less
    file cache) over the window, busiest first, and what the server used beyond them. A unit's average counts every
    bucket the collector ran, so the minutes it was quiet (no row) count as nothing."""
    span = parse_range(range_arg or "1h")
    if span is None:
        return {"error": "range must be a duration like 1h, 24h or 7d"}, 400
    path = config.get("METRICS_DB") or DB_PATH
    now = time.time() if now is None else now
    start, end, live = window(span, end_arg, int(now))
    base = {"available": False, "range": range_arg or "1h", "span": span, "start": start, "end": end, "live": live}
    if not os.path.exists(path):
        base.update(reason="missing", message=MISSING)
        return base
    try:
        got = _read_apps(path, start, end, now)
    except sqlite3.DatabaseError as e:
        base.update(reason="busy" if _busy(e) else "unreadable",
                    message="The per-app history couldn't be read ({}).".format(e))
        return base
    if got is None:
        base.update(reason="no_apps", message=APPS_MISSING)
        return base
    since, tier, n, cpu, mem, rows = got
    out = []
    for unit, c, c_max, m, m_max in rows:
        out.append({"unit": unit, "cpu": round((c or 0) / n, 2) if n else 0.0, "cpu_peak": c_max,
                    "mem": int(round((m or 0) / n)) if n else 0, "mem_peak": m_max})
    out.sort(key=lambda r: (-r["cpu"], -r["mem"], r["unit"]))
    total = {"cpu": round(cpu, 2) if cpu is not None else None, "mem": int(round(mem)) if mem is not None else None}
    other = {"cpu": None, "mem": None}
    if total["cpu"] is not None:
        other["cpu"] = round(max(0.0, total["cpu"] - sum(r["cpu"] for r in out)), 2)
    if total["mem"] is not None:
        other["mem"] = max(0, total["mem"] - sum(r["mem"] for r in out))
    base.update(available=True, since=since, tier=tier, buckets=n, apps=out, total=total, other=other)
    return base


def _busy(err):
    return err is not None and ("locked" in str(err) or "busy" in str(err))

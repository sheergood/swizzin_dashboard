"""Network, Speed tests tab: the speed test history, the test schedule, and the scheduler that runs it.

Every test, started by hand or by the schedule, goes through core/speedtest.py's start() (one test at a
time, across panel processes too) and ends in speedtest.ON_FINISH, which lands here and adds a row to
the history. Files, next to the speed test's own result (SPEEDTEST_FILE, /opt/swizzin by default, or
NETPERF_DIR):

  netperf.json             the schedule {enabled, interval_h, retention_d, saved_at} and when the
                           scheduler last tried a run (last_attempt)
  netperf.sqlite3          table tests: one row per test, passed or failed
  .netperf-scheduler.lock  held (flock) by the one panel process whose scheduler is active

Schedule rules (next_run):
  - interval 0 (or the schedule off) = manual only; at most 168 hours.
  - The next run is `interval` after the last test of any kind (a manual test resets the clock, so a
    scheduled one never follows it straight away), or after the schedule was saved when there's none
    since. That's worked out from times on disk, so a panel restart keeps the plan; a run missed while
    the panel was down happens START_GRACE seconds after it's back, not in the middle of the boot.
  - Never on top of another test: when one is running (here or in another panel process), or the
    speed test's cool-down isn't over, the scheduler waits for its next check.
  - A failed scheduled run counts as a run (no retry storm); the next try is one interval later.
Retention: rows older than retention_d days are deleted after each test, when the schedule is saved
and once an hour; 0 keeps everything.

Only one scheduler runs however the panel is started (python swizzin.py, or gunicorn with several
workers): each process starts a scheduler thread, and only the one holding the lock file acts. If that
process dies the lock goes with it and another one takes over within TICK seconds.

Everything above the "store" section is a pure function and is unit tested (tests/test_netperf.py).
"""
import csv
import io
import json
import logging
import os
import sqlite3
import threading
import time

from core import speedtest

log = logging.getLogger(__name__)

MAX_INTERVAL_H = 168
MAX_RETENTION_D = 3650
DEFAULT_SCHEDULE = {"enabled": False, "interval_h": 6, "retention_d": 90, "saved_at": None}
TICK = 30                  # seconds between scheduler checks
START_GRACE = 120          # a run missed while the panel was down waits this long after a start
PRUNE_EVERY = 3600
PER_PAGE = 25
MAX_PER_PAGE = 200
CHART_RANGES = {"7d": 7 * 86400, "30d": 30 * 86400, "90d": 90 * 86400, "365d": 365 * 86400, "all": None}
CHART_MAX = 2000
SERVERS_TTL = 600
COLUMNS = ("id", "t", "trigger", "ok", "server", "city", "country", "down", "up", "latency", "jitter",
           "bytes", "error")


# ----------------------------------------------------------------------------- pure helpers
def _int(v):
    if isinstance(v, bool):
        raise ValueError
    if isinstance(v, (int, float)):
        if v != int(v):
            raise ValueError
        return int(v)
    if isinstance(v, str) and v.strip().lstrip("-").isdigit():
        return int(v.strip())
    raise ValueError


def clean_schedule(data, current=None):
    """Validate a schedule sent by the browser. Returns (schedule, None) or (None, message).
    Missing keys keep their current value."""
    cur = dict(DEFAULT_SCHEDULE)
    cur.update({k: v for k, v in (current or {}).items() if k in DEFAULT_SCHEDULE})
    if not isinstance(data, dict):
        return None, "Send the schedule as a JSON object."
    out = dict(cur)
    if "enabled" in data:
        if not isinstance(data["enabled"], bool):
            return None, "enabled must be true or false."
        out["enabled"] = data["enabled"]
    for key, top, word in (("interval_h", MAX_INTERVAL_H, "Interval"), ("retention_d", MAX_RETENTION_D, "Retention")):
        if key in data:
            try:
                v = _int(data[key])
            except ValueError:
                return None, "{} must be a whole number.".format(word)
            if v < 0 or v > top:
                return None, "{} must be between 0 and {}.".format(word, top)
            out[key] = v
    return out, None


def next_run(sched, last_run, now, started=None):
    """Unix time of the next scheduled test, or None when the schedule is off / manual only."""
    if not sched or not sched.get("enabled") or not sched.get("interval_h"):
        return None
    anchors = [x for x in (last_run, sched.get("saved_at")) if x]
    anchor = max(anchors) if anchors else now
    nxt = anchor + int(sched["interval_h"]) * 3600
    if started is not None and nxt < started + START_GRACE:
        nxt = started + START_GRACE          # missed while the panel was down: soon, not during the boot
    return nxt


def is_due(sched, last_run, now, started=None):
    n = next_run(sched, last_run, now, started)
    return n is not None and now >= n


def prune_cutoff(retention_d, now):
    """Rows with t below this go; None keeps everything."""
    try:
        d = int(retention_d or 0)
    except (TypeError, ValueError):
        return None
    return now - d * 86400 if d > 0 else None


def page_info(total, page, per):
    """(page, pages, offset): page clamped to 1..pages (pages is at least 1)."""
    try:
        per = max(1, min(MAX_PER_PAGE, int(per)))
    except (TypeError, ValueError):
        per = PER_PAGE
    pages = max(1, (int(total) + per - 1) // per)
    try:
        page = int(page)
    except (TypeError, ValueError):
        page = 1
    page = max(1, min(pages, page))
    return page, pages, (page - 1) * per, per


def row_from_result(final, error, info, now):
    """A history row from what speedtest.ON_FINISH hands over."""
    info = info or {}
    srv = (final or {}).get("server") or info.get("server") or {}
    row = {"t": int((final or {}).get("at") or now), "trigger": info.get("trigger") if info.get("trigger") in speedtest.TRIGGERS else "manual",
           "ok": 1 if final else 0, "server": srv.get("machine") or info.get("requested"), "city": srv.get("city"),
           "country": srv.get("country"), "down": None, "up": None, "latency": None, "jitter": None, "bytes": None,
           "error": None if final else (str(error or "The test ended without a result.")[:300])}
    if final:
        for k, src in (("down", "download"), ("up", "upload"), ("latency", "latency_ms"), ("jitter", "jitter_ms")):
            v = final.get(src)
            row[k] = float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None
        row["bytes"] = int(final["bytes"]) if isinstance(final.get("bytes"), int) else None
    return row


def _median(vals):
    v = sorted(x for x in vals if x is not None)
    if not v:
        return None
    m = len(v) // 2
    return round(v[m] if len(v) % 2 else (v[m - 1] + v[m]) / 2.0, 2)


def summarize(rows, now, window=30 * 86400):
    """Medians and bests over the passed tests of the last `window` seconds (rows: newest first or any order)."""
    ok = [r for r in rows if r.get("ok") and r.get("t", 0) >= now - window]
    return {"window_d": window // 86400, "tests": len(ok), "failed": len([r for r in rows if not r.get("ok") and r.get("t", 0) >= now - window]),
            "down_median": _median([r.get("down") for r in ok]), "up_median": _median([r.get("up") for r in ok]),
            "latency_median": _median([r.get("latency") for r in ok]), "jitter_median": _median([r.get("jitter") for r in ok]),
            "down_best": max([r["down"] for r in ok if r.get("down") is not None] or [None], key=lambda x: x or 0),
            "up_best": max([r["up"] for r in ok if r.get("up") is not None] or [None], key=lambda x: x or 0)}


def parse_chart_range(value):
    v = str(value or "30d").lower()
    return (v, CHART_RANGES[v]) if v in CHART_RANGES else (None, None)


def thin(rows, limit=CHART_MAX):
    """Every row when there are few; otherwise evenly spaced ones, always keeping the newest."""
    n = len(rows)
    if n <= limit:
        return rows
    step = n / float(limit)
    out = [rows[int(i * step)] for i in range(limit)]
    if out[-1] is not rows[-1]:
        out[-1] = rows[-1]
    return out


def to_csv(rows):
    """CSV text of history rows (oldest first is the caller's choice)."""
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["time_utc", "unix_time", "trigger", "result", "server", "city", "country", "download_mbit_s",
                "upload_mbit_s", "latency_ms", "jitter_ms", "bytes", "error"])
    for r in rows:
        w.writerow([time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(r["t"])), r["t"], r.get("trigger"),
                    "ok" if r.get("ok") else "failed", r.get("server") or "", r.get("city") or "", r.get("country") or "",
                    "" if r.get("down") is None else r["down"], "" if r.get("up") is None else r["up"],
                    "" if r.get("latency") is None else r["latency"], "" if r.get("jitter") is None else r["jitter"],
                    "" if r.get("bytes") is None else r["bytes"], r.get("error") or ""])
    return buf.getvalue()


# ----------------------------------------------------------------------------- files
def data_dir(cfg):
    return (cfg or {}).get("NETPERF_DIR") or os.path.dirname(os.path.abspath(speedtest.result_file(cfg)))


def schedule_file(cfg):
    return os.path.join(data_dir(cfg), "netperf.json")


def db_file(cfg):
    return os.path.join(data_dir(cfg), "netperf.sqlite3")


def scheduler_lock_file(cfg):
    return os.path.join(data_dir(cfg), ".netperf-scheduler.lock")


_file_lock = threading.Lock()


def load_schedule(cfg):
    """The saved schedule plus the scheduler's own fields (last_attempt, last_prune, legacy)."""
    out = dict(DEFAULT_SCHEDULE)
    try:
        with open(schedule_file(cfg)) as f:
            d = json.load(f)
        if isinstance(d, dict):
            good, _ = clean_schedule({k: d[k] for k in ("enabled", "interval_h", "retention_d") if k in d}, out)
            if good:
                out.update(good)
            for k in ("saved_at", "last_attempt", "last_prune"):
                if isinstance(d.get(k), (int, float)) and not isinstance(d.get(k), bool):
                    out[k] = d[k]
            out["legacy"] = bool(d.get("legacy"))
    except (OSError, ValueError):
        pass
    return out


def _save_schedule(cfg, sched):
    path = schedule_file(cfg)
    tmp = path + ".tmp"
    keep = {k: sched.get(k) for k in ("enabled", "interval_h", "retention_d", "saved_at", "last_attempt", "last_prune", "legacy")}
    with open(tmp, "w") as f:
        json.dump(keep, f)
    os.replace(tmp, path)


def update_schedule(cfg, **fields):
    with _file_lock:
        s = load_schedule(cfg)
        s.update(fields)
        _save_schedule(cfg, s)
        return s


# ----------------------------------------------------------------------------- store
class History(object):
    """The tests table. One short connection per call: the panel's threads are green and few."""

    def __init__(self, path):
        self.path = path

    def _db(self):
        con = sqlite3.connect(self.path, timeout=5)
        con.row_factory = sqlite3.Row
        con.execute("CREATE TABLE IF NOT EXISTS tests (id INTEGER PRIMARY KEY, t INTEGER NOT NULL, trigger TEXT, ok INTEGER,"
                    " server TEXT, city TEXT, country TEXT, down REAL, up REAL, latency REAL, jitter REAL, bytes INTEGER, error TEXT)")
        con.execute("CREATE INDEX IF NOT EXISTS tests_t ON tests (t)")
        return con

    @staticmethod
    def _row(r):
        return dict((k, r[k]) for k in COLUMNS)

    def add(self, row):
        con = self._db()
        try:
            with con:
                cur = con.execute("INSERT INTO tests (t, trigger, ok, server, city, country, down, up, latency, jitter, bytes, error)"
                                  " VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", tuple(row.get(k) for k in COLUMNS[1:]))
            return cur.lastrowid
        finally:
            con.close()

    def count(self, ok_only=False):
        con = self._db()
        try:
            return con.execute("SELECT COUNT(*) FROM tests" + (" WHERE ok = 1" if ok_only else "")).fetchone()[0]
        finally:
            con.close()

    def page(self, page=1, per=PER_PAGE, trigger=None):
        con = self._db()
        try:
            where, args = ("WHERE trigger = ?", (trigger,)) if trigger in speedtest.TRIGGERS else ("", ())
            total = con.execute("SELECT COUNT(*) FROM tests " + where, args).fetchone()[0]
            page, pages, offset, per = page_info(total, page, per)
            rows = [self._row(r) for r in con.execute("SELECT * FROM tests {} ORDER BY t DESC, id DESC LIMIT ? OFFSET ?".format(where),
                                                       args + (per, offset))]
            return {"rows": rows, "total": total, "page": page, "pages": pages, "per": per,
                    "trigger": trigger if trigger in speedtest.TRIGGERS else None}
        finally:
            con.close()

    def since(self, t0=None, ok_only=False):
        """Rows from t0 on (all when None), oldest first."""
        con = self._db()
        try:
            cond, args = [], []
            if t0 is not None:
                cond.append("t >= ?")
                args.append(int(t0))
            if ok_only:
                cond.append("ok = 1")
            sql = "SELECT * FROM tests" + (" WHERE " + " AND ".join(cond) if cond else "") + " ORDER BY t, id"
            return [self._row(r) for r in con.execute(sql, args)]
        finally:
            con.close()

    def bounds(self):
        con = self._db()
        try:
            r = con.execute("SELECT MIN(t), MAX(t) FROM tests").fetchone()
            return r[0], r[1]
        finally:
            con.close()

    def prune(self, cutoff):
        if cutoff is None:
            return 0
        con = self._db()
        try:
            with con:
                return con.execute("DELETE FROM tests WHERE t < ?", (int(cutoff),)).rowcount
        finally:
            con.close()


def history(cfg):
    return History(db_file(cfg))


def _import_legacy(cfg):
    """The one result the speed test kept before there was a history: copy it in once."""
    s = load_schedule(cfg)
    if s.get("legacy"):
        return
    try:
        h = history(cfg)
        if h.count() == 0:
            last = speedtest.last_result(cfg)
            if last:
                h.add(row_from_result(last, None, {"trigger": last.get("trigger") or "manual"}, time.time()))
        update_schedule(cfg, legacy=True)
    except (OSError, sqlite3.Error) as e:
        log.warning("netperf: couldn't import the last speed test: %s", e)


def last_run(cfg, sched=None):
    """When the last test (of any kind) or scheduled attempt happened."""
    sched = sched or load_schedule(cfg)
    times = [sched.get("last_attempt"), (speedtest.last_result(cfg) or {}).get("at")]
    try:
        times.append(history(cfg).bounds()[1])
    except (OSError, sqlite3.Error):
        pass
    times = [t for t in times if t]
    return max(times) if times else None


def record(cfg, final, error, info):
    """speedtest.ON_FINISH: add the test to the history and apply the retention."""
    now = time.time()
    try:
        h = history(cfg)
        h.add(row_from_result(final, error, info, now))
        sched = load_schedule(cfg)
        n = h.prune(prune_cutoff(sched.get("retention_d"), now))
        if n:
            log.info("netperf: removed %d tests older than %s days", n, sched.get("retention_d"))
    except (OSError, sqlite3.Error) as e:
        log.warning("netperf: couldn't save the test to the history: %s", e)


speedtest.ON_FINISH.append(record)


# ----------------------------------------------------------------------------- scheduler
_sched = {"fd": None, "pid": None, "started": None, "thread": False, "status": None, "checked": None}
_sched_lock = threading.Lock()


def tick(cfg, now=None, start=None):
    """One scheduler check. Returns what it did: off | waiting | busy | cooldown | started | failed."""
    now = time.time() if now is None else now
    start = start or speedtest.start
    sched = load_schedule(cfg)
    if now - (sched.get("last_prune") or 0) >= PRUNE_EVERY:
        try:
            history(cfg).prune(prune_cutoff(sched.get("retention_d"), now))
        except (OSError, sqlite3.Error):
            pass
        sched = update_schedule(cfg, last_prune=now)
    if not is_due(sched, last_run(cfg, sched), now, _sched["started"]):
        return "off" if next_run(sched, None, now) is None else "waiting"
    st = speedtest.status(cfg)
    if st.get("running") or st.get("running_elsewhere"):
        return "busy"
    if st.get("cooldown"):
        return "cooldown"
    update_schedule(cfg, last_attempt=now)
    ok, msg = start(cfg, trigger="scheduled")
    if not ok:
        log.warning("netperf: scheduled speed test didn't start: %s", msg)
        return "busy" if "already running" in msg else "failed"
    return "started"


def acquire(cfg):
    """Take the scheduler lock for this process if it's free. True when this process holds it."""
    with _sched_lock:
        if _sched["fd"] is not None and _sched["pid"] == os.getpid():
            return True
        fd = speedtest._try_lock(scheduler_lock_file(cfg))
        if fd is None or fd < 0:
            return False
        _sched.update(fd=fd, pid=os.getpid())
        return True


def release():
    with _sched_lock:
        fd, _sched["fd"], _sched["pid"] = _sched["fd"], None, None
    speedtest._unlock(fd)


def _loop(cfg, sleep):
    while True:
        try:
            if acquire(cfg):
                _sched["status"] = tick(cfg)
                _sched["checked"] = time.time()
        except Exception as e:  # noqa: BLE001 - the scheduler never dies
            log.warning("netperf: scheduler check failed: %s", e)
        sleep(TICK)


def ensure_scheduler(cfg, spawn=None, sleep=None):
    """Start this process's scheduler thread once (spawn: e.g. socketio.start_background_task)."""
    with _sched_lock:
        if _sched["thread"]:
            return False
        _sched["thread"] = True
        _sched["started"] = time.time()
    sleep = sleep or time.sleep
    if spawn:
        spawn(_loop, cfg, sleep)
    else:
        t = threading.Thread(target=_loop, args=(cfg, sleep), name="netperf-scheduler")
        t.daemon = True
        t.start()
    return True


def scheduler_state(cfg):
    here = _sched["fd"] is not None and _sched["pid"] == os.getpid()
    elsewhere = False
    if not here:
        fd = speedtest._try_lock(scheduler_lock_file(cfg))
        elsewhere = fd is None
        if fd is not None:
            speedtest._unlock(fd)
    return {"thread": bool(_sched["thread"]), "here": here, "elsewhere": elsewhere,
            "active": here or elsewhere, "checked": _sched["checked"] if here else None, "last": _sched["status"] if here else None,
            "every_s": TICK}


# ----------------------------------------------------------------------------- servers (the picker)
_servers = {"t": 0, "data": None}


def servers(cfg, fresh=False):
    """Machines M-Lab's locate service offers this server now (nearest first), cached SERVERS_TTL."""
    now = time.time()
    if _servers["data"] and not fresh and now - _servers["t"] < SERVERS_TTL:
        return _servers["data"]
    from core import ndt7
    url = ((cfg or {}).get("NDT7_ENV") or {}).get("NDT7_LOCATE") or ndt7.LOCATE
    try:
        found = ndt7.locate_all(url, timeout=8)
        data = {"servers": [info for _, _, info in found], "error": None, "t": int(now)}
    except Exception as e:  # noqa: BLE001
        data = {"servers": [], "error": str(e) or e.__class__.__name__, "t": int(now)}
    _servers.update(t=now if data["servers"] else now - SERVERS_TTL + 60, data=data)   # retry a failure after a minute
    return data


# ----------------------------------------------------------------------------- what the page reads
def run_state(cfg):
    st = speedtest.status(cfg)
    return {k: st.get(k) for k in ("running", "running_elsewhere", "phase", "mbps", "down", "up", "rtt", "server", "error",
                                   "started", "finished", "trigger", "requested", "log", "cooldown", "last")}


def state(cfg, page=1, per=PER_PAGE, trigger=None):
    _import_legacy(cfg)
    now = time.time()
    sched = load_schedule(cfg)
    h = history(cfg)
    lr = last_run(cfg, sched)
    oldest, newest = h.bounds()
    return {
        "now": int(now),
        "run": run_state(cfg),
        "schedule": {k: sched.get(k) for k in ("enabled", "interval_h", "retention_d", "saved_at")},
        "last_run": lr,
        "last_scheduled": sched.get("last_attempt"),
        "next_run": next_run(sched, lr, now, _sched["started"]),
        "scheduler": scheduler_state(cfg),
        "history": h.page(page, per, trigger),
        "oldest": oldest,
        "summary": summarize(h.since(now - 30 * 86400), now),
        "limits": {"interval_max": MAX_INTERVAL_H, "retention_max": MAX_RETENTION_D, "cooldown": speedtest.COOLDOWN},
    }


def chart(cfg, rng):
    key, span = parse_chart_range(rng)
    if key is None:
        return None
    now = time.time()
    rows = thin(history(cfg).since(now - span if span else None, ok_only=True))
    start = now - span if span else (rows[0]["t"] if rows else now - 30 * 86400)
    return {"range": key, "start": int(start), "end": int(now), "t": [r["t"] for r in rows],
            "down": [r["down"] for r in rows], "up": [r["up"] for r in rows],
            "latency": [r["latency"] for r in rows], "jitter": [r["jitter"] for r in rows]}


def save_schedule(cfg, data):
    """POST schedule: (state-ish dict, error message or None)."""
    with _file_lock:
        cur = load_schedule(cfg)
        new, err = clean_schedule(data, cur)
        if err:
            return None, err
        changed_plan = (new["enabled"], new["interval_h"]) != (cur["enabled"], cur["interval_h"])
        cur.update(new)
        if changed_plan or not cur.get("saved_at"):
            cur["saved_at"] = int(time.time())
        _save_schedule(cfg, cur)
    removed = history(cfg).prune(prune_cutoff(cur.get("retention_d"), time.time()))
    return {"removed": removed}, None


def run(cfg, server=None):
    return speedtest.start(cfg, server=server or None, trigger="manual")

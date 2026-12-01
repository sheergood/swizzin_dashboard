"""Server health for the Overview (/api/health, admin only): one score, a status for each area, a list of what
needs attention, and how fresh each background collector's data is.

Nothing here reads the server in a new way. The inputs are what the cards already show (core.hardware for
load, memory, drives, RAID and fail2ban; core.temps; core.diskuse; core.updates; util.apps_status for the
apps), plus the modification time of each collector's output file. evaluate() is pure: give it those
inputs and it returns the answer, which is what the tests do; get() reads the inputs and caches the result
for CACHE_S seconds.

Rules. They're conservative on purpose: a warning should mean "go and look", not "a number moved". Anything
the panel can't see (no SMART files on a virtual machine, no temperature sensors, no RAID) is "unknown",
which is never a warning and never lowers the score.
  CPU          warn  15-minute load average at 2x the number of threads or more (work is queueing for a while,
                     not a short spike; a busy seedbox often sits at 1x)
  Memory       warn  90 % of RAM in use or more; crit 95 % or more (what the kernel can't reclaim: MemTotal -
                     MemAvailable, the same number the Memory tile shows)
  Drives       crit  SMART's overall assessment is FAILED
               warn  reallocated, pending or uncorrectable sectors, NVMe media errors, SSD wear at 90 % or more,
                     or NVMe spare at 10 % or less (the level most drives call critical themselves)
  RAID         crit  an mdadm array that's degraded or inactive, a ZFS pool that isn't ONLINE (OFFLINE: warn),
                     or a hardware RAID volume whose own SMART status is FAILED
               warn  an mdadm array rebuilding or resyncing (redundancy isn't complete until it finishes);
                     a scheduled check or repair is normal and stays OK
  Disk space   crit  95 % used or more (df's Use%: used / (used + available)), or full in under 30 days at the
                     last 14 days' growth (core/diskuse.py's forecast)
               warn  full in under 90 days
                     (filesystems mounted read-only are left out: an ISO or squashfs image is always "full")
  Temperatures crit  a sensor at or over its own limit ("hot" on the Temperatures card)
               warn  within 10 °C of it ("warm"); same levels as core/temps.py. Without the temperature
                     collector, only the CPU package, against the CPU's own limit or the collector's default (95 °C)
  Services     warn  an app that's enabled at boot but isn't running (stopped and disabled on purpose is fine)
  fail2ban     warn  installed (its collector writes a file) but not running. Not installed: no row at all
  Updates      info  app updates waiting, or an update that failed: listed, never counted against the score
  Data sources warn  a collector's file older than 3x its interval (the timer stopped or keeps failing);
               crit  older than 24x its interval and at least a day. A collector that isn't installed is left out.

Score: 100 minus a deduction per area, clamped to 0..100 and rounded:
  deduction = DEDUCT[state] x WEIGHT[area]      DEDUCT: warn 10, crit 30; ok and unknown 0
  WEIGHT: drives 1.5, raid 1.5, space 1.2, memory 1.0, temps 1.0, services 1.0, cpu 0.5, fail2ban 0.5
  plus 2 per stale data source (4 when it's crit), at most 10 in total
So one failing drive gives 55, a disk filling up within a month 64, one stopped app 90, a stale collector 98.
"""
import glob
import os
import threading
import time

from core import diskuse
from core import hardware as hw
from core import specs
from core import temps as temps_mod
from core import updates as upd

CACHE_S = 20
DEDUCT = {"warn": 10, "crit": 30}
WEIGHT = {"drives": 1.5, "raid": 1.5, "space": 1.2, "memory": 1.0, "temps": 1.0, "services": 1.0, "cpu": 0.5,
          "fail2ban": 0.5}
SOURCE_DEDUCT = {"warn": 2, "crit": 4}
SOURCE_CAP = 10
LOAD_WARN = 2.0                 # 15-minute load per thread
MEM_WARN, MEM_CRIT = 90.0, 95.0
WEAR_WARN = 90                  # SSD/NVMe wear used, %
SPARE_WARN = 10                 # NVMe available spare, %
SPACE_CRIT = 95.0               # % used
FULL_CRIT, FULL_WARN = 30, 90   # days until full
CPU_DEFAULT_LIMIT = 95          # what panel-sensors-collect assumes for a CPU that doesn't report its own
STALE_X, DEAD_X = 3, 24         # data source: warn past 3 intervals, crit past 24 (and a day)
VNSTAT_DIR = "/var/lib/vnstat"
LEVELS = ("ok", "unknown", "info", "warn", "crit")
ORDER = {"crit": 0, "warn": 1, "info": 2}

_lock = threading.Lock()
_cache = {"t": 0.0, "data": None}


# --------------------------------------------------------------------------- small helpers
def _n(v):
    """A number, or None (SMART values can be missing, strings or booleans)."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return v


def _gib(b):
    b = float(b or 0)
    for unit in ("B", "KiB", "MiB", "GiB", "TiB", "PiB"):
        if abs(b) < 1024 or unit == "PiB":
            return ("{:.0f} {}" if unit == "B" or b >= 100 else "{:.1f} {}").format(b, unit)
        b /= 1024.0


def _ago(sec):
    sec = max(0, int(sec))
    if sec < 90:
        return "{} s".format(sec) if sec < 60 else "1 min"
    if sec < 5400:
        return "{} min".format(int(round(sec / 60.0)))
    if sec < 2 * 86400:
        return "{} h".format(int(round(sec / 3600.0)))
    return "{} days".format(int(round(sec / 86400.0)))


def _every(sec):
    if sec < 3600:
        return "{} min".format(sec // 60)
    return "{} h".format(sec // 3600) if sec % 3600 == 0 else "{:.1f} h".format(sec / 3600.0)


def _worst(states):
    """Worst of ok / warn / crit; unknown only when nothing was known."""
    states = list(states)
    for s in ("crit", "warn", "ok"):
        if s in states:
            return s
    return "unknown"


def _area(aid, name, state, text):
    return {"id": aid, "name": name, "state": state, "text": text}


def _item(level, title, detail, section):
    return {"level": level, "title": title, "detail": detail, "section": section}


def _plural(n, one, many=None):
    return "{} {}".format(n, one if n == 1 else (many or one + "s"))


def _join(names):
    names = list(names)
    if len(names) <= 1:
        return "".join(names)
    if len(names) > 4:
        return "{}, and {} more".format(", ".join(names[:3]), len(names) - 3)
    return "{} and {}".format(", ".join(names[:-1]), names[-1])


# --------------------------------------------------------------------------- areas
def _cpu(load, threads):
    if not load or len(load) < 3 or not threads:
        return _area("cpu", "CPU", "unknown", "No load average"), []
    l15 = float(load[2])
    text = "Load {:.2f} on {}".format(float(load[0]), _plural(threads, "thread"))
    if l15 >= LOAD_WARN * threads:
        return _area("cpu", "CPU", "warn", "15-min load {:.1f} on {}".format(l15, _plural(threads, "thread"))), [
            _item("warn", "The CPU has been overloaded for 15 minutes",
                  "The 15-minute load average is {:.1f} on {}: programs are queueing for CPU time. "
                  "Processes shows what's using it.".format(l15, _plural(threads, "thread")), "performance")]
    return _area("cpu", "CPU", "ok", text), []


def _memory(mem):
    total = _n((mem or {}).get("total"))
    if not total:
        return _area("memory", "Memory", "unknown", "Couldn't read memory use"), []
    used = _n(mem.get("used")) or 0
    p = 100.0 * used / total
    text = "{:.0f}% used · {} of {}".format(p, _gib(used), _gib(total))
    if p >= MEM_CRIT:
        return _area("memory", "Memory", "crit", text), [
            _item("crit", "Memory is almost full", "{:.0f}% of RAM is in use ({} of {}). When it runs out, the kernel "
                  "stops the biggest program to free some.".format(p, _gib(used), _gib(total)), "performance")]
    if p >= MEM_WARN:
        return _area("memory", "Memory", "warn", text), [
            _item("warn", "Memory is getting full", "{:.0f}% of RAM is in use ({} of {}).".format(p, _gib(used), _gib(total)),
                  "performance")]
    return _area("memory", "Memory", "ok", text), []


def _drive_label(d):
    model = d.get("model") or ""
    name = d.get("name") or "?"
    return "{} ({})".format(name, model) if model and model != name else name


def _drives(drives):
    if drives is None:
        return _area("drives", "Drives", "unknown", "Couldn't read the drives"), []
    disks = [d for d in drives if not d.get("hw_raid")]          # RAID volumes are judged under RAID
    known = [d for d in disks if d.get("smart")]
    if not known:
        return _area("drives", "Drives", "unknown", "No SMART data" if disks else "No drives found"), []
    items, bad, watch = [], [], []
    for d in known:
        label = _drive_label(d)
        if d.get("healthy") is False:
            bad.append(d.get("name"))
            items.append(_item("crit", "{} is failing".format(d.get("name")),
                               "SMART's own health check on {} says FAILED. Copy what matters off it and replace it."
                               .format(label), "storage"))
            continue
        why = []
        for key, what in (("realloc", "reallocated"), ("pending", "pending"), ("uncorrectable", "uncorrectable")):
            v = _n(d.get(key))
            if v and v > 0:
                why.append("{} {} sector{}".format(int(v), what, "" if v == 1 else "s"))
        v = _n(d.get("media_errors"))
        if v and v > 0:
            why.append(_plural(int(v), "media error"))
        v = _n(d.get("wear_used"))
        if v is not None and v >= WEAR_WARN:
            why.append("{}% worn".format(int(v)))
        v = _n(d.get("spare"))
        if v is not None and v <= SPARE_WARN:
            why.append("{}% spare left".format(int(v)))
        if why:
            watch.append(d.get("name"))
            items.append(_item("warn", "Keep an eye on {}".format(d.get("name")),
                               "{}: {}.".format(label, ", ".join(why)), "storage"))
    if bad:
        text = "{} failing".format(_join(bad)) + (" · {} to watch".format(len(watch)) if watch else "")
        return _area("drives", "Drives", "crit", text), items
    if watch:
        return _area("drives", "Drives", "warn", "{} to watch".format(_join(watch))), items
    note = "" if len(known) == len(disks) else " ({} without SMART)".format(len(disks) - len(known))
    return _area("drives", "Drives", "ok", "{} healthy{}".format(_plural(len(known), "drive"), note)), items


def _raid(raid, drives):
    if raid is None:
        return _area("raid", "RAID", "unknown", "Couldn't read the arrays"), []
    md, zfs = raid.get("md") or [], raid.get("zfs") or []
    vols = [d for d in (drives or []) if d.get("hw_raid")]
    if not md and not zfs and not vols:
        return _area("raid", "RAID", "unknown", "No arrays"), []
    states, items, notes = [], [], []
    for a in md:
        name, health, action = a.get("name") or "md?", a.get("health"), a.get("action")
        if health in ("degraded", "inactive"):
            states.append("crit")
            notes.append("{} {}".format(name, health))
            failed = [m.get("dev") for m in a.get("members") or [] if m.get("failed")]
            items.append(_item("crit", "Array {} is {}".format(name, health),
                               "It has no redundancy left{}: one more disk problem can lose data.".format(
                                   " (failed: {})".format(_join(failed)) if failed else ""), "storage"))
        elif health == "rebuilding" or action in ("recovery", "resync", "reshape"):
            states.append("warn")
            prog = _n(a.get("progress"))
            notes.append("{} {}".format(name, "rebuilding" if health == "rebuilding" else action))
            items.append(_item("warn", "Array {} is {}".format(name, "rebuilding" if health == "rebuilding" else "resyncing"),
                               "{}Redundancy is complete again once it finishes.".format(
                                   "{:.1f}% done. ".format(prog) if prog is not None else ""), "storage"))
        else:
            states.append("ok")
    for p in zfs:
        h = str(p.get("health") or "").upper()
        if h == "ONLINE":
            states.append("ok")
            continue
        lvl = "warn" if h == "OFFLINE" else "crit"
        states.append(lvl)
        notes.append("{} {}".format(p.get("name"), h.lower() or "unknown"))
        items.append(_item(lvl, "ZFS pool {} is {}".format(p.get("name"), h or "not online"),
                           "Run zpool status {} on the server for the details.".format(p.get("name")), "storage"))
    for d in vols:
        if d.get("healthy") is False:
            states.append("crit")
            notes.append("{} failing".format(d.get("name")))
            items.append(_item("crit", "RAID volume {} is failing".format(d.get("name")),
                               "The controller reports the volume's SMART status as FAILED; check the controller's "
                               "own tool for the disk behind it.", "storage"))
        else:
            states.append("ok")
    state = _worst(states)
    n = len(md) + len(zfs) + len(vols)
    text = "; ".join(notes) if notes else "{} healthy".format(_plural(n, "array"))
    return _area("raid", "RAID", state, text), items


def _space(du, readonly=()):
    mounts = (du or {}).get("mounts") if isinstance((du or {}).get("mounts"), dict) else None
    # a filesystem mounted read-only (an ISO, a squashfs image) is always "full" and can't fill up any further
    mounts = {m: e for m, e in (mounts or {}).items() if m not in (readonly or ())}
    if not mounts:
        return _area("space", "Disk space", "unknown", "No filesystems"), []
    states, items, fullest = [], [], None
    for m, e in sorted(mounts.items()):
        used, avail = _n(e.get("used")) or 0, _n(e.get("avail")) or 0
        if used + avail <= 0:
            continue
        p = 100.0 * used / (used + avail)
        if fullest is None or p > fullest[1]:
            fullest = (m, p)
        f = e.get("forecast") or {}
        days, per_day = _n(f.get("full_days")), _n(f.get("per_day"))
        grow = " It's growing about {} a day.".format(_gib(per_day)) if per_day else ""
        if p >= SPACE_CRIT:
            states.append("crit")
            items.append(_item("crit", "{} is {:.0f}% full".format(m, p),
                               "{} free of {}.{}".format(_gib(avail), _gib(used + avail), grow), "storage"))
        elif days is not None and days < FULL_CRIT:
            states.append("crit")
            items.append(_item("crit", "{} will be full in about {} days".format(m, max(1, int(round(days)))),
                               "{} free, at the last 14 days' pace.{}".format(_gib(avail), grow), "storage"))
        elif days is not None and days < FULL_WARN:
            states.append("warn")
            items.append(_item("warn", "{} will be full in about {} days".format(m, int(round(days))),
                               "{} free, at the last 14 days' pace.{}".format(_gib(avail), grow), "storage"))
        else:
            states.append("ok")
    if fullest is None:
        return _area("space", "Disk space", "unknown", "No filesystems"), []
    state = _worst(states)
    text = "Fullest: {} {:.0f}%".format(fullest[0], fullest[1])
    if state != "ok":
        text = "; ".join(i["title"] for i in items[:2])
    return _area("space", "Disk space", state, text), items


def _temps(t, cpu_temp):
    lvl = {"hot": "crit", "warm": "warn", "ok": "ok"}
    if isinstance(t, dict) and t.get("available"):
        if t.get("stale"):
            return _area("temps", "Temperatures", "unknown", "No recent reading"), []
        groups = [g for g in t.get("groups") or [] if _n(g.get("now")) is not None]
        if not groups:
            return _area("temps", "Temperatures", "unknown", "No readings"), []
        items = []
        for g in groups:
            # a group's level is its worst sensor's; name the hottest one, its reading and its limit
            state = lvl.get(g.get("level"), "ok")
            if state == "ok":
                continue
            sensors = [s for s in t.get("sensors") or [] if s.get("group") == g.get("key") and s.get("level") == g.get("level")]
            s = max(sensors, key=lambda x: _n(x.get("c")) or 0) if sensors else None
            c, limit = (s.get("c"), s.get("limit")) if s else (g.get("now"), g.get("limit"))
            items.append(_item(state, "{} is {}: {:.0f}°C".format(g.get("label"), "hot" if state == "crit" else "warm", c or 0),
                               "{}{}.".format("Its limit is {:.0f}°C".format(limit) if limit else "Close to its limit",
                                              " ({})".format(s.get("label")) if s and s.get("label") else ""), "thermals"))
        hot = max(groups, key=lambda g: g["now"])
        state = _worst(i["level"] for i in items) if items else "ok"
        text = "Hottest: {} {:.0f}°C".format(hot.get("label"), hot["now"]) if state == "ok" else \
            "; ".join(i["title"] for i in items[:2])
        return _area("temps", "Temperatures", state, text), items
    # no temperature collector (an older swizzin): only the CPU package from the live sensors
    if not cpu_temp or _n(cpu_temp[0]) is None:
        return _area("temps", "Temperatures", "unknown", "No sensors"), []
    c, limit = float(cpu_temp[0]), _n(cpu_temp[1]) or CPU_DEFAULT_LIMIT
    state = lvl[temps_mod.level(c, limit)]
    if state == "ok":
        return _area("temps", "Temperatures", "ok", "CPU {:.0f}°C".format(c)), []
    return _area("temps", "Temperatures", state, "CPU {:.0f}°C".format(c)), [
        _item(state, "CPU is {}: {:.0f}°C".format("hot" if state == "crit" else "warm", c),
              "Its limit is {:.0f}°C.".format(limit), "thermals")]


def _services(apps, names):
    if apps is None:
        return _area("services", "Services", "unknown", "Couldn't read app status"), []
    if not apps:
        return _area("services", "Services", "unknown", "No apps with a service"), []
    names = names or {}
    down = [a for a in apps if a.get("enabled") and not a.get("active")]
    up = sum(1 for a in apps if a.get("active"))
    items = [_item("warn", "{} isn't running".format(names.get(a.get("name")) or a.get("name")),
                   "It's set to start at boot, but it isn't running now. Its log: journalctl -u {}".format(a.get("name")),
                   "services") for a in down]
    if down:
        return _area("services", "Services", "warn",
                     "{} stopped".format(_join(names.get(a.get("name")) or a.get("name") for a in down))), items
    return _area("services", "Services", "ok", "{} of {} running".format(up, len(apps))), []


def _fail2ban(f):
    if not isinstance(f, dict):
        return None, []
    if not f.get("available"):
        if f.get("reason") == "collector not installed":
            return None, []                         # fail2ban isn't set up on this server: nothing to say
        return _area("fail2ban", "fail2ban", "unknown", "Couldn't read its status"), []
    if not f.get("running"):
        return _area("fail2ban", "fail2ban", "warn", "Not running"), [
            _item("warn", "fail2ban isn't running", "Nothing is blocking password guessing right now. "
                  "Start it with systemctl start fail2ban.", "security")]
    banned = _n(f.get("banned_now"))
    return _area("fail2ban", "fail2ban", "ok", "Protecting" + (" · {} banned".format(int(banned)) if banned else "")), []


def _updates(u, names):
    """Info items only: updates are never a health problem."""
    if not isinstance(u, dict) or not isinstance(u.get("apps"), dict):
        return []
    names = names or {}
    pretty = lambda a: names.get(a) or a  # noqa: E731
    waiting = sorted(pretty(a) for a, d in u["apps"].items()
                     if isinstance(d, dict) and d.get("available") and not d.get("held") and not d.get("hidden"))
    failed = sorted(pretty(a) for a, d in u["apps"].items()
                    if isinstance(d, dict) and isinstance(d.get("job"), dict) and d["job"].get("state") == "failed")
    out = []
    if waiting:
        out.append(_item("info", "{} waiting".format(_plural(len(waiting), "app update")), _join(waiting) + ".", "updates"))
    for name in failed:
        out.append(_item("info", "The last update of {} failed".format(name), "Its log is on the Updates page.", "updates"))
    return out


# --------------------------------------------------------------------------- data sources
def _cfg_path(cfg, key, default):
    return (cfg or {}).get(key) or default


def _source_defs(cfg):
    """(id, name, every_s, unit, installed?, files whose newest mtime is the last run)."""
    smart = hw.SMART_DIR
    hist = _cfg_path(cfg, "DISK_HISTORY_FILE", diskuse.HIST)
    usage = _cfg_path(cfg, "DISK_USAGE_FILE", diskuse.USAGE)
    upd_file = _cfg_path(cfg, "UPDATES_FILE", upd.UPDATES_FILE)
    return (
        # every run makes (and removes or renames) a temporary file in the folder, so the folder's own time is
        # the last run even when every disk was asleep and kept its previous file
        ("smart", "SMART", 600, "swizzin-smart.timer", os.path.isdir(smart),
         lambda: [smart] + glob.glob(os.path.join(smart, "*.json"))),
        ("sensors", "Temperatures", 120, "swizzin-sensors.timer", os.path.isdir(temps_mod.BASE),
         lambda: [os.path.join(temps_mod.BASE, "current.json")]),
        ("disk", "Disk history", 3 * 3600, "swizzin-disk.timer", os.path.exists(hist), lambda: [hist]),
        ("diskscan", "Disk usage scan", 6 * 3600, "swizzin-disk.timer", os.path.exists(usage), lambda: [usage]),
        ("fail2ban", "fail2ban", 120, "swizzin-f2b.timer", os.path.exists(hw.F2B_FILE), lambda: [hw.F2B_FILE]),
        ("host", "Host info", 3600, "swizzin-host.timer", os.path.exists(specs.HOSTINFO), lambda: [specs.HOSTINFO]),
        ("updates", "Update check", 6 * 3600, "swizzin-updates.timer", os.path.exists(upd_file), lambda: [upd_file]),
        # vnstat's own daemon saves its database every 5 minutes (SaveInterval)
        ("vnstat", "vnStat", 300, "vnstat.service", bool(glob.glob(os.path.join(VNSTAT_DIR, "*"))),
         lambda: glob.glob(os.path.join(VNSTAT_DIR, "*"))),
    )


def sources(cfg=None, now=None):
    """Each installed collector: [{id, name, age_s, every_s, unit, state}]."""
    now = now or time.time()
    out = []
    for sid, name, every, unit, installed, files in _source_defs(cfg):
        if not installed:
            continue
        newest = None
        for p in files():
            try:
                m = os.path.getmtime(p)
            except OSError:
                continue
            newest = m if newest is None else max(newest, m)
        age = None if newest is None else max(0, int(now - newest))
        if age is None:
            state = "unknown"
        elif age > max(DEAD_X * every, 86400):
            state = "crit"
        elif age > STALE_X * every:
            state = "warn"
        else:
            state = "ok"
        out.append({"id": sid, "name": name, "age_s": age, "every_s": every, "unit": unit, "state": state})
    return out


def _source_items(srcs):
    items = []
    for s in srcs or []:
        if s.get("state") in ("warn", "crit"):
            items.append(_item("warn", "{} data is {} old".format(s["name"], _ago(s["age_s"])),
                               "It normally updates every {}, so the cards that use it show old numbers. Check "
                               "systemctl status {} on the server.".format(_every(s["every_s"]), s["unit"]), "system"))
    return items


# --------------------------------------------------------------------------- the answer
def score(areas, srcs=None):
    """100 minus the weighted deductions (see the top of this file), clamped to 0..100."""
    total = 0.0
    for a in areas:
        total += DEDUCT.get(a.get("state"), 0) * WEIGHT.get(a.get("id"), 1.0)
    stale = sum(SOURCE_DEDUCT.get(s.get("state"), 0) for s in srcs or [])
    total += min(stale, SOURCE_CAP)
    return int(round(max(0.0, min(100.0, 100.0 - total))))


def evaluate(d, now=None):
    """d: what the panel read. A key that's missing or None means "couldn't read it", which gives "unknown".
      load     [1, 5, 15]-minute load averages    threads   logical CPUs
      mem      hardware._mem()                     drives    hardware.drives()
      raid     hardware.raid()                     space     diskuse.get()
      temps    temps.get("1h")                     cpu_temp  (CPU package °C, its own limit or None), live sensors
      apps     util.apps_status()                  names     {app: pretty name}
      updates  updates.status()                    f2b       hardware.fail2ban()
      uptime   seconds since boot                  sources   sources()
      readonly filesystems mounted read-only
    """
    now = now or time.time()
    areas, items = [], []
    parts = [_cpu(d.get("load"), d.get("threads")), _memory(d.get("mem")), _drives(d.get("drives")),
             _raid(d.get("raid"), d.get("drives")), _space(d.get("space"), d.get("readonly")), _temps(d.get("temps"), d.get("cpu_temp")),
             _services(d.get("apps"), d.get("names")), _fail2ban(d.get("f2b"))]
    for area, its in parts:
        if area is not None:
            areas.append(area)
        items.extend(its)
    srcs = d.get("sources") or []
    items.extend(_source_items(srcs))
    items.extend(_updates(d.get("updates"), d.get("names")))
    up = _n(d.get("uptime"))
    if up is not None and up < 3600:
        items.append(_item("info", "The server restarted {} ago".format(_ago(up)),
                           "Charts that live in the browser started again from then.", "system"))
    items.sort(key=lambda i: ORDER.get(i["level"], 9))
    return {"t": int(now), "score": score(areas, srcs), "state": _worst(a["state"] for a in areas),
            "areas": areas, "attention": items, "sources": srcs}


def _try(fn, *a):
    try:
        return fn(*a)
    except Exception:
        return None


def read(cfg, mounts, apps_fn=None, names_fn=None, now=None):
    """Everything evaluate() needs, from the readers the cards use. One that fails gives None ("unknown")."""
    d = {}
    loadavg = _try(lambda: [float(x) for x in (hw._read("/proc/loadavg", "") or "").split()[:3]])
    d["load"] = loadavg if loadavg and len(loadavg) == 3 else None
    d["threads"] = (_try(hw.static_info) or {}).get("cpu_threads") or os.cpu_count()
    d["mem"] = _try(hw._mem)
    d["drives"] = _try(hw.drives)
    d["raid"] = _try(hw.raid)
    d["space"] = _try(diskuse.get, mounts, cfg)
    d["readonly"] = set()
    for m in mounts or []:
        try:
            if os.statvfs(m).f_flag & os.ST_RDONLY:
                d["readonly"].add(m)
        except OSError:
            pass
    d["temps"] = _try(temps_mod.get, "1h")
    t = _try(hw._temps)
    if t and t[0] is not None:
        highs = [v.get("high") for v in (t[2] or {}).values() if v.get("high")]
        d["cpu_temp"] = (t[0], max(highs) if highs else None)
    d["apps"] = _try(apps_fn) if apps_fn else None
    d["names"] = (_try(names_fn) if names_fn else None) or {}
    d["updates"] = _try(upd.status, cfg)
    d["f2b"] = _try(hw.fail2ban)
    d["uptime"] = _try(lambda: float((hw._read("/proc/uptime", "") or "").split()[0]))
    d["sources"] = _try(sources, cfg, now) or []
    return d


def get(cfg, mounts, apps_fn=None, names_fn=None, fresh=False):
    """The cached answer (CACHE_S seconds; fresh=True, the Refresh button, takes a new one if it's 5 s old)."""
    now = time.time()
    with _lock:
        age = now - _cache["t"]
        if _cache["data"] is not None and (age < CACHE_S and not (fresh and age >= 5)):
            return _cache["data"]
    data = evaluate(read(cfg, mounts, apps_fn, names_fn, now), now)
    with _lock:
        _cache.update(t=now, data=data)
    return data

"""What each app uses now: CPU and memory per systemd unit, read from the cgroup files systemd keeps for every
service (cgroup v2), which any user can read. The same numbers swizzin's metrics collector records as per-app
history (sheergood-33): CPU as a share of all CPUs, memory without the file cache the kernel keeps for the app."""
import glob
import os
import re
import threading
import time

CGROUP = "/sys/fs/cgroup"
MIN_INTERVAL = 1.0      # seconds: a call sooner than this after the last (another tab) reuses the last rate


def _int(text):
    try:
        return int(text.split()[0])
    except (AttributeError, IndexError, ValueError):
        return None


def _read(path):
    try:
        with open(path) as f:
            return f.read()
    except OSError:
        return None


def read_unit(unit, root=""):
    """(CPU time in microseconds, memory held in bytes, file cache in bytes) for a unit like
    system.slice/sonarr.service, or None when the unit isn't running (no cgroup). An instance like
    qbittorrent@alice.service runs in system.slice/system-qbittorrent.slice unless its unit sets Slice=, so it is
    looked for there too."""
    base = root + CGROUP + "/" + unit + "/"
    if not os.path.isdir(base) and unit.startswith("system.slice/") and "@" in unit:
        found = glob.glob(root + CGROUP + "/system.slice/system-*.slice/" + glob.escape(unit[13:]) + "/")
        if found:
            base = found[0]
    cpu, cur = _read(base + "cpu.stat"), _read(base + "memory.current")
    if cpu is None and cur is None:
        return None
    usec = cache = None
    for line in (cpu or "").splitlines():
        if line.startswith("usage_usec "):
            usec = _int(line[11:])
    for line in (_read(base + "memory.stat") or "").splitlines():
        if line.startswith("file "):
            cache = _int(line[5:])
    return usec, _int(cur or ""), cache


class Rates:
    """CPU % between calls (the panel's pollers share one instance) and memory now, per unit."""

    def __init__(self, root="", clock=time.monotonic, ncpu=os.cpu_count):
        self.root, self.clock, self.ncpu = root, clock, ncpu
        self.prev = {}          # unit -> (time, usec, the rate worked out then)
        self.lock = threading.Lock()

    def sample(self, units):
        now, ncpu = self.clock(), self.ncpu() or 1
        out = {}
        with self.lock:
            for unit in units:
                got = read_unit(unit, self.root)
                if got is None:
                    self.prev.pop(unit, None)
                    continue
                usec, held, cache = got
                cpu = None
                p = self.prev.get(unit)
                if p and now - p[0] < MIN_INTERVAL and (usec is None or p[1] is None or usec >= p[1]):
                    cpu = p[2]                                 # too soon to measure: keep the last interval's rate
                else:
                    if usec is not None and p and p[1] is not None and usec >= p[1]:
                        cpu = round(100.0 * (usec - p[1]) / ((now - p[0]) * 1e6 * ncpu), 2)
                    self.prev[unit] = (now, usec, cpu)
                out[unit] = {"cpu": cpu, "mem": max(0, held - (cache or 0)) if held is not None else None}
        return out


def _split(unit):
    """('qbittorrent@', 'alice') for system.slice/qbittorrent@alice.service; ('plexmediaserver', None) otherwise."""
    name = unit.rsplit("/", 1)[-1]
    for suffix in (".service", ".scope", ".slice"):
        if name.endswith(suffix):
            name = name[:-len(suffix)]
    if "@" in name:
        base, inst = name.split("@", 1)
        return base + "@", inst
    return name, None


def labels(units, names, getpwuid):
    """{unit: what the panel calls it}. names maps a profile's systemd name ('qbittorrent@', 'plexmediaserver') to
    the app's name. A user's name is added to an app only when more than one user runs it; a logged-in user's
    programs are 'alice · SSH'; a Docker container is its short id; anything else keeps its unit name."""
    runs = {}
    for unit in units:
        base, inst = _split(unit)
        if inst is not None:
            runs.setdefault(base, set()).add(inst)
    out = {}
    for unit in units:
        base, inst = _split(unit)
        leaf = unit.rsplit("/", 1)[-1]
        if unit.startswith("user.slice/user-") and leaf.endswith(".slice"):
            uid = leaf[5:-6]
            try:
                who = getpwuid(int(uid)).pw_name
            except (KeyError, ValueError):
                who = "user " + uid
            out[unit] = who + " · SSH"
        elif leaf.startswith("docker-") and leaf.endswith(".scope"):
            out[unit] = "Docker " + leaf[7:19]
        elif base in names:
            many = inst is not None and len(runs.get(base, ())) > 1
            out[unit] = names[base] + (" · " + inst if many else "")
        else:
            out[unit] = base + (inst or "")
    return out


_UNIT_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$")


def tile_unit(systemd, user, admin):
    """The unit an Applications tile shows figures for: the user's own copy of a per-user app
    (qbittorrent@alice), or, for the admin only, a service shared by everyone (plexmediaserver)."""
    if not isinstance(systemd, str) or not systemd:
        return None
    if systemd.endswith("@"):
        base, inst = systemd[:-1], user
    elif admin:
        base, inst = systemd, None
    else:
        return None
    if not _UNIT_NAME.match(base) or (inst is not None and not _UNIT_NAME.match(inst or "")):
        return None
    return "system.slice/{}{}.service".format(systemd, inst or "")

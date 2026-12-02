"""Diagnostics: one report about the panel and the server, for the Diagnostics page and for sharing.

The report is a list of groups (Application, System, Services, Health, Audit, and with advanced=True also
Packages, Kernel, Mounts, sysctl, Recent panel errors), each a list of rows {k, v, state?, info?}. The same
report becomes:
  JSON   what the page draws (and the .json download)
  text   text(report): the plain-text summary behind "Copy diagnostics" everywhere in the panel
  zip    bundle(report, ...): the .txt, the .json and the panel's recent log lines, built in memory

Everything that leaves the panel (copy, .txt, .json, bundle) goes through scrub(): IPv4 and IPv6 addresses,
the panel's and the server's user names and /home/<name> folders are replaced; the host name stays (even when
it contains a user name). Every reader is optional: one that fails leaves its row out or says "unknown",
never the whole report.

The panel's own log: install_ring() keeps the newest 500 warnings and errors the panel logs (the service
writes to the journal, which the panel's user usually can't read) for "Recent panel errors", the bundle and
the log viewer.
"""
import collections
import io
import json
import logging
import os
import platform
import pwd
import re
import subprocess as sp
import sys
import threading
import time
import zipfile

from core import audit
from core import hardware as hw

START = time.time()
RING_MAX = 500
_ring = collections.deque(maxlen=RING_MAX)
_ring_lock = threading.Lock()
_ring_state = {"seq": 0, "installed": False}
CORE_UNITS = ("nginx.service", "panel.service", "fail2ban.service", "swizzin-metrics.service", "vnstat.service")
SYSCTL = ("vm.swappiness", "vm.dirty_ratio", "vm.dirty_background_ratio", "vm.vfs_cache_pressure", "vm.overcommit_memory",
          "fs.file-max", "fs.inotify.max_user_watches", "kernel.pid_max", "net.core.default_qdisc",
          "net.ipv4.tcp_congestion_control", "net.core.rmem_max", "net.core.wmem_max", "net.ipv4.ip_forward",
          "net.ipv6.conf.all.disable_ipv6")
DPKG = ("nginx", "nginx-common", "nginx-full", "nginx-extras", "php*-fpm", "python3", "fail2ban", "vnstat", "smartmontools",
        "sudo", "systemd", "openssl", "openssh-server", "curl", "quota", "mdadm", "unattended-upgrades", "ca-certificates",
        "linux-image-*")
PY_DISTS = ("flask", "werkzeug", "jinja2", "itsdangerous", "flask-socketio", "python-socketio", "python-engineio", "eventlet",
            "flask-limiter", "passlib", "authlib", "requests", "packaging")
FS_SKIP = {"proc", "sysfs", "devtmpfs", "devpts", "tmpfs", "cgroup", "cgroup2", "pstore", "bpf", "securityfs", "debugfs",
           "tracefs", "mqueue", "hugetlbfs", "configfs", "fusectl", "autofs", "binfmt_misc", "efivarfs", "rpc_pipefs",
           "nsfs", "ramfs", "squashfs", "overlay", "fuse.gvfsd-fuse", "fuse.lxcfs"}


# --------------------------------------------------------------------------- the panel's own log (ring buffer)
class _RingHandler(logging.Handler):
    def emit(self, record):
        try:
            text = self.format(record)
        except Exception:
            return
        with _ring_lock:
            for ln in text[:4000].splitlines() or [""]:
                _ring_state["seq"] += 1
                _ring.append((_ring_state["seq"], ln))


def install_ring(level=logging.WARNING):
    """Keep the panel's newest warnings and errors in memory (idempotent)."""
    if _ring_state["installed"]:
        return
    h = _RingHandler(level)
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s", "%Y-%m-%d %H:%M:%S"))
    logging.getLogger().addHandler(h)
    _ring_state["installed"] = True


def ring_since(seq=None):
    """(newest sequence number, lines after seq) — all kept lines when seq is None or no longer kept."""
    with _ring_lock:
        items = list(_ring)
        last = _ring_state["seq"]
    if seq is not None and items and seq >= items[0][0] - 1:
        items = [x for x in items if x[0] > seq]
    return last, [ln for _, ln in items]


def ring_lines(n=200):
    return ring_since(None)[1][-n:]


# --------------------------------------------------------------------------- scrubbing
_IPV4 = re.compile(r"\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b")
# full (8 groups) or shortened with "::"; never a clock time like 14:32:05
_IPV6 = re.compile(r"(^|[\s(=,;\[\"'])((?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::"
                   r"(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?)(?=$|[\s\]),;/%\"'])", re.I | re.M)
_HOME = re.compile(r"/home/[^/\s)\"',]+")


def scrub(text, names=(), keep=None):
    """text without IP addresses (loopback stays), the given user names and /home/<name>; `keep` (the host name)
    is left as is."""
    if keep and len(keep) > 1 and keep in text:
        return keep.join(scrub(part, names) for part in text.split(keep))
    text = _IPV4.sub(lambda m: m.group(0) if m.group(0).startswith("127.") or m.group(0) == "0.0.0.0" else "[IPv4]", text)
    text = _IPV6.sub(lambda m: m.group(0) if m.group(2) in ("::1", "::") else m.group(1) + "[IPv6]", text)
    text = _HOME.sub("/home/[user]", text)
    for n in sorted({n for n in names if isinstance(n, str) and len(n) > 1}, key=len, reverse=True):
        # as written: Linux user names are lower case, so "Ubuntu 24.04" stays when there's a user "ubuntu"
        text = re.sub(r"(?<![A-Za-z0-9_])" + re.escape(n) + r"(?![A-Za-z0-9_])", "[user]", text)
    return text


def scrub_names(panel_users=(), passwd=None):
    """Every name to take out: the panel's logins and the server's people accounts (uid >= 1000)."""
    from core import users as users_mod
    names = set(u for u in panel_users or [] if isinstance(u, str))
    names.update(a["name"] for a in users_mod.system_accounts(passwd))
    return sorted(names)


def scrub_obj(obj, names, keep=None):
    """scrub() every string in a JSON-able structure (keys included)."""
    if isinstance(obj, str):
        return scrub(obj, names, keep)
    if isinstance(obj, list):
        return [scrub_obj(x, names, keep) for x in obj]
    if isinstance(obj, dict):
        return {scrub(str(k), names, keep): scrub_obj(v, names, keep) for k, v in obj.items()}
    return obj


# --------------------------------------------------------------------------- small readers
def _run(cmd, timeout=5):
    try:
        p = sp.run(cmd, stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.DEVNULL, universal_newlines=True, timeout=timeout,
                   env=dict(os.environ, LC_ALL="C", LANG="C", SYSTEMD_PAGER="", SYSTEMD_COLORS="0"))
        return p.returncode, p.stdout or ""
    except (OSError, sp.SubprocessError, sp.TimeoutExpired, ValueError):
        return 127, ""


def _kv(text):
    return dict(ln.split("=", 1) for ln in (text or "").splitlines() if "=" in ln)


def _ago(sec):
    if sec is None:
        return "never"
    sec = max(0, int(sec))
    if sec < 90:
        return "{} s".format(sec)
    if sec < 5400:
        return "{} min".format(round(sec / 60))
    if sec < 172800:
        return "{} h".format(round(sec / 3600))
    return "{} d".format(round(sec / 86400))


def _dur(sec):
    if sec is None:
        return "unknown"
    sec = int(max(0, sec))
    d, h, m = sec // 86400, sec % 86400 // 3600, sec % 3600 // 60
    return "{}d {}h {}m".format(d, h, m) if d else "{}h {}m".format(h, m) if h else "{}m {}s".format(m, sec % 60)


def _bytes(n):
    if n is None:
        return "unknown"
    n = float(n)
    for u in ("B", "KiB", "MiB", "GiB", "TiB", "PiB"):
        if abs(n) < 1024 or u == "PiB":
            return ("{:.0f} {}" if u == "B" else "{:.1f} {}").format(n, u)
        n /= 1024.0


def _utc(t):
    return time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(t)) if t else "unknown"


def _btime():
    for ln in (hw._read("/proc/stat", "") or "").splitlines():
        if ln.startswith("btime "):
            try:
                return int(ln.split()[1])
            except (IndexError, ValueError):
                return None
    return None


def process_start():
    """Unix time this panel process started (from /proc/self/stat), else when this module was imported."""
    try:
        stat = hw._read("/proc/self/stat", "") or ""
        fields = stat[stat.rindex(")") + 2:].split()
        ticks = int(fields[19])
        bt = _btime()
        if bt:
            return int(bt + ticks / os.sysconf("SC_CLK_TCK"))
    except (ValueError, IndexError, OSError):
        pass
    return int(START)


def dist_versions(names=PY_DISTS, paths=None):
    """{name: version} of installed Python distributions, from their *.dist-info / *.egg-info folders."""
    want = {n.lower().replace("_", "-") for n in names}
    out = {}
    for base in paths if paths is not None else sys.path:
        try:
            entries = os.listdir(base or ".")
        except OSError:
            continue
        for e in entries:
            m = re.match(r"^([A-Za-z0-9_.]+?)-(\d[^-]*?)(?:-py\d[\d.]*)?\.(?:dist|egg)-info$", e)
            if not m:
                continue
            key = m.group(1).lower().replace("_", "-").replace(".", "-")
            if key in want and key not in out:
                out[key] = m.group(2)
    return out


# --------------------------------------------------------------------------- services
def parse_show(text):
    """`systemctl show -p ... unit unit ...` -> [{prop: value}] (one block per unit, blank-line separated)."""
    out, cur = [], {}
    for ln in (text or "").splitlines():
        if not ln.strip():
            if cur:
                out.append(cur)
                cur = {}
            continue
        if "=" in ln:
            k, v = ln.split("=", 1)
            cur[k] = v
    if cur:
        out.append(cur)
    return out


def unit_row(u, btime=None, result_of=None, now=None):
    """One unit's row {k, v, state, unit}. result_of: the .service a timer starts (its last Result)."""
    now = now or time.time()
    uid = u.get("Id", "?")
    load, active, sub = u.get("LoadState", ""), u.get("ActiveState", ""), u.get("SubState", "")
    enabled = u.get("UnitFileState", "")
    if load in ("not-found", "masked") and not active.startswith("active"):
        return {"k": uid, "v": "not installed" if load == "not-found" else "masked", "state": "off", "unit": uid}

    def mono(key):
        try:
            v = int(u.get(key) or 0)
        except ValueError:
            return None
        return int(btime + v / 1e6) if v and btime else None
    parts = ["{} ({})".format(active, sub) if sub else active]
    if enabled and enabled not in ("static", "generated", "transient"):
        parts.append(enabled)
    since = mono("ActiveEnterTimestampMonotonic")
    if active == "active" and since and not uid.endswith(".timer"):
        parts.append("for " + _dur(now - since))
    state = "ok" if active == "active" else "crit" if active == "failed" else "warn" if active in ("activating", "deactivating", "reloading") else "off"
    if uid.endswith(".timer"):
        last = mono("LastTriggerUSecMonotonic")
        parts.append("last run {} ago".format(_ago(now - last)) if last else "not run yet")
        if result_of:
            res = result_of.get("Result", "success")
            if result_of.get("ActiveState") == "failed" or res not in ("success", ""):
                parts.append("last run failed ({})".format(res))
                state = "crit" if state == "ok" else state
            elif result_of.get("ActiveState") == "activating":
                parts.append("running now")
    elif u.get("Result") not in (None, "", "success") and active != "active":
        parts.append("result: " + u.get("Result"))
    if active == "inactive" and enabled == "enabled" and not uid.endswith(".timer"):
        state = "warn"
    return {"k": uid, "v": " · ".join(parts), "state": state, "unit": uid}


PROPS = "Id,LoadState,ActiveState,SubState,UnitFileState,Result,ActiveEnterTimestampMonotonic,LastTriggerUSecMonotonic"


def services(extra=()):
    """Rows for the panel's core services and every swizzin-* timer/service (no root needed)."""
    rc, out = _run(["systemctl", "list-unit-files", "--no-legend", "--plain", "--no-pager", "swizzin-*", "php*-fpm.service"])
    found = [ln.split()[0] for ln in out.splitlines() if ln.split() and re.match(r"^[A-Za-z0-9@._-]+$", ln.split()[0])]
    units = list(dict.fromkeys(list(CORE_UNITS) + [x for x in found if x.endswith((".timer", ".service"))] + list(extra)))
    if not units:
        return []
    rc, out = _run(["systemctl", "show", "--no-pager", "-p", PROPS] + units, timeout=8)
    if rc != 0 and not out:
        return [{"k": "systemctl", "v": "couldn't ask systemd about the services", "state": "warn"}]
    blocks = {b.get("Id"): b for b in parse_show(out) if b.get("Id")}
    bt, now, rows = _btime(), time.time(), []
    timers = {u[:-6] for u in units if u.endswith(".timer")}
    for name in units:
        b = blocks.get(name)
        if not b:
            continue
        if name.endswith(".service") and name[:-8] in timers:
            continue                                     # shown on its timer's row
        if name not in CORE_UNITS and b.get("LoadState") == "not-found":
            continue
        rows.append(unit_row(b, bt, blocks.get(name[:-6] + ".service") if name.endswith(".timer") else None, now))
    return rows


# --------------------------------------------------------------------------- groups
def _row(k, v, state=None, info=None):
    r = {"k": k, "v": "unknown" if v is None or v == "" else str(v)}
    if state:
        r["state"] = state
    if info:
        r["info"] = info
    return r


def _ver(v):
    return " · ".join(x for x in (v.get("release"), v.get("commit")) if x) if isinstance(v, dict) else None


def application(ctx):
    from core import specs
    cfg = ctx.get("cfg") or {}
    try:
        v = specs.versions()
    except Exception:
        v = {}
    libs = dist_versions()
    started = process_start()
    status = hw._read("/proc/self/status", "") or ""
    rss = re.search(r"^VmRSS:\s+(\d+) kB", status, re.M)
    try:
        run_as = pwd.getpwuid(os.geteuid()).pw_name
    except KeyError:
        run_as = str(os.geteuid())
    data_dir = os.path.dirname(os.path.abspath(audit.path()))
    rows = [
        _row("Panel", _ver(v.get("panel")) or "unknown", None, "The panel's release (its CHANGELOG) and the commit it runs."),
        _row("swizzin", _ver(v.get("swizzin")) or "unknown (/etc/swizzin isn't readable by the panel's user)", None,
             "swizzin's release and commit, from /etc/swizzin."),
        _row("Python", "{} ({})".format(platform.python_version(), sys.prefix)),
        _row("Libraries", " · ".join("{} {}".format(n, libs[n]) for n in ("flask", "werkzeug", "flask-socketio", "eventlet")
                                     if n in libs) or "unknown"),
        _row("Panel started", "{} · up {}".format(_utc(started), _dur(time.time() - started)), None,
             "When the panel's process last started (a restart, an update or a reboot)."),
        _row("Process", "pid {} · {} memory · runs as {}".format(os.getpid(), _bytes(int(rss.group(1)) * 1024) if rss else "unknown", run_as)),
        _row("Environment", " · ".join([
            "shared server" if cfg.get("SHAREDSERVER") else "single owner",
            "login page" if cfg.get("FORMS_LOGIN", True) else "browser login",
            "rate limit {}".format(cfg.get("RATELIMIT_DEFAULT")) if cfg.get("RATELIMIT_ENABLED") else "no rate limit",
            "URL base {}".format(cfg.get("URLBASE") or "/"),
            "listens on {}:{}".format(cfg.get("HOST"), cfg.get("PORT"))]),
            None, "How this panel is set up (swizzin.cfg)."),
        _row("Data folder", "{}{}".format(data_dir, "" if os.access(data_dir, os.W_OK) else " (not writable!)"),
             None if os.access(data_dir, os.W_OK) else "crit", "Where the panel keeps preferences, last-seen times and its audit log."),
        _row("Host name", ctx.get("host")),
    ]
    return rows


def system(ctx):
    from core import specs
    rows = []
    s = {}
    try:
        s = hw.static_info()
    except Exception:
        pass
    rows.append(_row("Operating system", s.get("os")))
    rows.append(_row("Kernel", " · ".join(x for x in (platform.release(), platform.machine()) if x)))
    rows.append(_row("CPU", "{} · {} cores / {} threads".format(s.get("cpu_model"), s.get("cpu_cores"), s.get("cpu_threads"))
                     if s.get("cpu_model") else None))
    try:
        m = hw._mem()
        rows.append(_row("Memory", "{} of {} used · {} available".format(_bytes(m.get("used")), _bytes(m.get("total")), _bytes(m.get("available")))))
        rows.append(_row("Swap", "{} of {} used".format(_bytes(m.get("swap_used")), _bytes(m.get("swap_total"))) if m.get("swap_total") else "none"))
    except Exception:
        rows.append(_row("Memory", None))
    load = (hw._read("/proc/loadavg", "") or "").split()[:3]
    rows.append(_row("Load", " · ".join(load) + " (1, 5, 15 min)" if load else None))
    try:
        for mu in hw.mounts_usage(ctx.get("mounts") or []):
            total, used = mu.get("total") or 0, mu.get("used") or 0
            pct = used * 100.0 / max(used + (mu.get("free") or 0), 1)
            rows.append(_row("Disk " + mu.get("mount", "?"), "{} of {} used ({:.0f}%) · {} free".format(
                _bytes(used), _bytes(total), pct, _bytes(mu.get("free"))), "crit" if pct >= 95 else "warn" if pct >= 85 else None))
    except Exception:
        pass
    up = hw._read("/proc/uptime", "")
    bt = _btime()
    rows.append(_row("Uptime", "{} · since {}".format(_dur(float(up.split()[0])), _utc(bt)) if up else None))
    rc, virt = _run(["systemd-detect-virt"])
    virt = virt.strip()
    rc2, cont = _run(["systemd-detect-virt", "-c"])
    cont = cont.strip()
    rows.append(_row("Virtualization", cont if cont and cont != "none" else virt if virt and virt != "none" else
                     "none (bare metal)" if virt == "none" else (hw._read("/sys/hypervisor/type") or "unknown")))
    rc, td = _run(["timedatectl", "show", "-p", "NTPSynchronized", "-p", "NTP", "-p", "Timezone"])
    t = _kv(td)
    if t:
        sync = t.get("NTPSynchronized") == "yes"
        rows.append(_row("Time sync", "{} · NTP {}".format("synchronized" if sync else "not synchronized",
                                                            "on" if t.get("NTP") == "yes" else "off"),
                         None if sync else "warn", "Whether the clock is kept right by NTP. A wrong clock breaks TLS and logins."))
        rows.append(_row("Time zone", t.get("Timezone")))
    else:
        rows.append(_row("Time sync", "unknown (timedatectl didn't answer)"))
    try:
        sp_ = specs.specs(ctx.get("cfg"))
        b = sp_.get("board") or {}
        if b.get("system") or b.get("motherboard"):
            rows.append(_row("Hardware", " · ".join(x for x in (b.get("system"), b.get("motherboard")) if x)))
        mem = sp_.get("memory") or {}
        if mem.get("groups"):
            rows.append(_row("RAM modules", "; ".join("{} {} × {}".format(" ".join(x for x in (g.get("vendor"), g.get("type"), g.get("speed")) if x),
                                                                       _bytes(g.get("size")), g.get("count")) for g in mem["groups"])))
        for st in sp_.get("storage") or []:
            rows.append(_row("Drive", "{} {} {}{}".format(st.get("model"), st.get("kind") or "", _bytes(st.get("capacity")),
                                                        " × {}".format(st["count"]) if (st.get("count") or 1) > 1 else "")))
        for n in sp_.get("network") or []:
            rows.append(_row("Network", "{} · {}{}{}".format(n.get("name"), n.get("iface"), " · {} Mbit/s".format(n["speed"]) if n.get("speed") else "",
                                                           "" if n.get("up") else " · down")))
        for g in sp_.get("graphics") or []:
            rows.append(_row("GPU", "{} ({})".format(g.get("name"), g.get("state"))))
    except Exception:
        pass
    return rows


def collectors(cfg):
    from core import health
    rows = []
    try:
        for x in health.sources(cfg):
            word = {"warn": "late", "crit": "stopped", "unknown": "no data yet"}.get(x["state"], "")
            every = x["every_s"]
            rows.append(_row("Data: " + x["name"], "{} · every {}{}".format(
                "updated {} ago".format(_ago(x["age_s"])) if x["age_s"] is not None else "no data yet",
                "{} min".format(every // 60) if every < 3600 else "{:g} h".format(every / 3600.0), " · " + word if word else ""),
                {"ok": "ok", "warn": "warn", "crit": "crit"}.get(x["state"], "off"),
                "Written by {}. Its cards show older numbers when it's late.".format(x["unit"])))
    except Exception:
        pass
    return rows


def health_rows(h):
    if not isinstance(h, dict):
        return [_row("Health", "not available")]
    words = {"ok": "OK", "warn": "Watch", "crit": "Problem", "unknown": "No data"}
    rows = [_row("Score", "{}/100".format(h.get("score")), {"ok": "ok", "warn": "warn", "crit": "crit"}.get(h.get("state")))]
    for a in h.get("areas") or []:
        rows.append(_row(a.get("name"), "{} · {}".format(words.get(a.get("state"), a.get("state")), a.get("text")),
                         {"ok": "ok", "warn": "warn", "crit": "crit"}.get(a.get("state"), "off")))
    for i in h.get("attention") or []:
        rows.append(_row("Needs attention", "[{}] {}. {}".format(i.get("level"), i.get("title"), i.get("detail")),
                         {"crit": "crit", "warn": "warn"}.get(i.get("level"))))
    return rows


def audit_group(limit=25):
    entries = audit.recent(limit)
    rows = [_row(_utc(e["t"]), " · ".join(str(x) for x in (e.get("user"), e.get("action"), e.get("target"), e.get("result"),
                                                            e.get("detail")) if x),
                 {"ok": "ok", "started": "ok", "failed": "crit", "refused": "warn"}.get(e.get("result")))
            for e in entries]
    return rows or [_row("Audit log", "nothing recorded yet")], entries


# --------------------------------------------------------------------------- advanced
def packages():
    rows = []
    rc, out = _run(["dpkg-query", "-W", "-f", "${Package}\t${Version}\t${db:Status-Abbrev}\n"] + list(DPKG), timeout=8)
    for ln in out.splitlines():
        p = ln.split("\t")
        if len(p) >= 3 and p[2].startswith("ii") and p[1]:
            rows.append(_row(p[0], p[1]))
    if not rows:
        rows.append(_row("dpkg", "couldn't list the packages"))
    libs = dist_versions()
    for n in PY_DISTS:
        if n in libs:
            rows.append(_row("python: " + n, libs[n]))
    return rows


def kernel_rows():
    rows = [_row("Command line", (hw._read("/proc/cmdline", "") or "").strip())]
    for k in SYSCTL:
        v = hw._read("/proc/sys/" + k.replace(".", "/"))
        if v is not None:
            rows.append(_row(k, " ".join(v.split())))
    lim = re.search(r"^Max open files\s+(\S+)\s+(\S+)", hw._read("/proc/self/limits", "") or "", re.M)
    if lim:
        rows.append(_row("panel open files limit", "{} (hard {})".format(lim.group(1), lim.group(2))))
    return rows


def mounts():
    rows = []
    for ln in (hw._read("/proc/mounts", "") or "").splitlines():
        p = ln.split()
        if len(p) < 4 or p[2] in FS_SKIP or p[1].startswith(("/proc", "/sys", "/dev/", "/run/")) or p[1] == "/dev":
            continue
        opts = [o for o in p[3].split(",") if o in ("ro", "rw", "noatime", "relatime", "nodev", "nosuid", "noexec", "usrquota",
                                                       "grpquota", "usrjquota=aquota.user", "discard") or o.startswith("subvol=")]
        rows.append(_row(p[1].replace("\\040", " "), "{} · {} · {}".format(p[0], p[2], ",".join(opts)),
                         "warn" if "ro" in opts and p[1] == "/" else None))
    return rows or [_row("Mounts", "none found")]


def errors(n=40):
    lines = ring_lines(400)
    picked = [ln for ln in lines if re.search(r" (WARNING|ERROR|CRITICAL) ", ln) or ln.startswith((" ", "Traceback"))][-n:]
    return [_row(str(i + 1), ln) for i, ln in enumerate(picked)] or [_row("Panel log", "no warnings or errors since the panel started")]


# --------------------------------------------------------------------------- the report
def collect(ctx, advanced=False):
    """ctx: cfg, host, mounts, health (the /api/health answer or None), panel_users."""
    cfg = ctx.get("cfg") or {}
    now = time.time()
    groups = []

    def add(gid, title, fn, *a):
        try:
            rows = fn(*a)
        except Exception as e:                            # one reader failing never hides the others
            rows = [_row(title, "couldn't be read ({})".format(type(e).__name__), "warn")]
        groups.append({"id": gid, "title": title, "rows": rows})
        return groups[-1]
    add("application", "Application", application, ctx)
    add("system", "System", system, ctx)
    g = add("services", "Services", services)
    g["rows"] = g["rows"] + collectors(cfg)
    add("health", "Health", health_rows, ctx.get("health"))
    rows, entries = audit_group()
    groups.append({"id": "audit", "title": "Audit", "rows": rows, "entries": entries})
    if advanced:
        add("packages", "Packages", packages)
        add("kernel", "Kernel and sysctl", kernel_rows)
        add("mounts", "Mounts", mounts)
        add("errors", "Recent panel errors", errors)
    for gr in groups:
        gr["problems"] = sum(1 for r in gr["rows"] if r.get("state") in ("warn", "crit"))
    return {"t": int(now), "host": ctx.get("host"), "advanced": bool(advanced), "groups": groups}


def text(report):
    L = ["swizzin panel diagnostics · {} · {}".format(report.get("host") or "?", _utc(report.get("t")))]
    if report.get("advanced"):
        L.append("(full detail)")
    marks = {"warn": "  [watch]", "crit": "  [problem]"}
    for g in report.get("groups") or []:
        L.append("")
        L.append(g["title"])
        width = min(26, max([len(r["k"]) for r in g["rows"]] + [8]))
        for r in g["rows"]:
            L.append("  {} {}{}".format(r["k"].ljust(width), r["v"], marks.get(r.get("state"), "")))
    return "\n".join(L) + "\n"


def shareable(report, names):
    """The report with addresses and user names taken out (the host name stays)."""
    out = scrub_obj(report, names, report.get("host"))
    out["scrubbed"] = True
    return out


def bundle(report, names, log_lines=None):
    """A .zip (bytes) with diagnostics.txt, diagnostics.json and panel-log.txt, all scrubbed."""
    safe = shareable(report, names)
    log_text = "\n".join(ring_lines(500) if log_lines is None else log_lines)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("diagnostics.txt", text(safe))
        z.writestr("diagnostics.json", json.dumps(safe, indent=1, sort_keys=True))
        z.writestr("panel-log.txt", scrub(log_text, names, report.get("host")) + ("\n" if log_text else
                                                                                  "(no warnings or errors since the panel started)\n"))
    return buf.getvalue()

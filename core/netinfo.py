"""The Network page's details: the main interface (link speed, duplex, MTU, MAC, addresses, gateway,
counters) and vnStat's tables (last 24 hours, last 30 days, 12 months, top days, totals).

No root needed: /sys/class/net/<if>/ for the link, `ip -j addr` (iproute2) for the addresses with
/proc/net/if_inet6 as a fallback for IPv6, /proc/net/route and /proc/net/ipv6_route for the gateways,
and `vnstat --json` for the traffic history (vnStat 1.x reports KiB, 2.x bytes).

Everything except the two readers at the bottom (interface(), vnstat()) is a pure function and is unit
tested (tests/test_netperf.py).
"""
import datetime as dt
import json
import os
import shutil
import socket
import struct
import threading
import time

from core import hardware as hw

SYS_NET = "/sys/class/net"
PROC_NET = "/proc/net"
VNSTAT_TTL = 60
_cache = {"t": 0, "data": None}
_cache_lock = threading.Lock()


# ----------------------------------------------------------------------------- interface: pure parsers
def link_speed(raw):
    """/sys/class/net/<if>/speed -> Mbit/s, None when unknown (-1, 0, empty, or unreadable)."""
    try:
        v = int(str(raw).strip())
    except (TypeError, ValueError):
        return None
    return v if v > 0 else None


def duplex(raw):
    v = str(raw or "").strip().lower()
    return v if v in ("full", "half") else None


def parse_ip_json(text):
    """`ip -j addr show dev X` -> [{"family": "inet"|"inet6", "address", "prefix", "scope", "dynamic"}]."""
    try:
        data = json.loads(text)
    except (TypeError, ValueError):
        return None
    out = []
    for link in data if isinstance(data, list) else []:
        for a in (link or {}).get("addr_info") or []:
            fam, addr = a.get("family"), a.get("local")
            if fam not in ("inet", "inet6") or not addr:
                continue
            out.append({"family": fam, "address": addr, "prefix": a.get("prefixlen"), "scope": a.get("scope") or "global",
                        "dynamic": bool(a.get("dynamic"))})
    return out


IF_INET6_SCOPE = {"00": "global", "20": "link", "10": "host", "40": "site"}


def parse_if_inet6(text, name):
    """/proc/net/if_inet6 lines for one interface -> address list (IPv6 only)."""
    out = []
    for line in (text or "").splitlines():
        f = line.split()
        if len(f) < 6 or f[5] != name or len(f[0]) != 32:
            continue
        try:
            addr = socket.inet_ntop(socket.AF_INET6, bytes.fromhex(f[0]))
            prefix = int(f[2], 16)
        except (ValueError, OSError):
            continue
        out.append({"family": "inet6", "address": addr, "prefix": prefix, "scope": IF_INET6_SCOPE.get(f[3], "global"),
                    "dynamic": False})
    return out


def parse_route_gw(text, name):
    """/proc/net/route: the default route's gateway on this interface (IPv4 text) or None."""
    for line in (text or "").splitlines()[1:]:
        f = line.split()
        if len(f) > 3 and f[0] == name and f[1] == "00000000" and int(f[3], 16) & 2:
            try:
                return socket.inet_ntoa(struct.pack("<I", int(f[2], 16)))
            except (ValueError, struct.error):
                return None
    return None


def parse_ipv6_route_gw(text, name):
    """/proc/net/ipv6_route: the default route's gateway on this interface or None."""
    for line in (text or "").splitlines():
        f = line.split()
        if len(f) < 10 or f[9] != name or f[0] != "0" * 32 or f[1] != "00" or f[4] == "0" * 32:
            continue
        try:
            return socket.inet_ntop(socket.AF_INET6, bytes.fromhex(f[4]))
        except (ValueError, OSError):
            return None
    return None


def sort_addresses(addrs):
    """IPv4 first, then IPv6; global before link-local."""
    rank = {"global": 0, "site": 1, "link": 2, "host": 3}
    return sorted(addrs, key=lambda a: (a["family"] != "inet", rank.get(a.get("scope"), 4)))


# ----------------------------------------------------------------------------- vnStat: pure parser
def _ifaces(j):
    return (j or {}).get("interfaces") or []


def pick_iface(j, want):
    ifs = _ifaces(j)
    for i in ifs:
        if want and (i.get("name") == want or i.get("id") == want):
            return i
    return ifs[0] if ifs else None


def _local_ts(d):
    return int(time.mktime(d.timetuple()))


def parse_vnstat(js, want, now):
    """js: {"h": json, "d": json, "m": json, "t": json} from `vnstat --json <mode>` (any may be missing);
    want: the interface to prefer; now: a naive local datetime. Returns the tables in bytes."""
    base = js.get("d") or js.get("h") or js.get("m") or js.get("t")
    if not base:
        return {"available": False, "reason": "vnStat gave no data"}
    v2 = str(base.get("jsonversion", "1")) == "2"
    mult = 1 if v2 else 1024
    first = pick_iface(base, want)
    if not first:
        return {"available": False, "reason": "vnStat has no interfaces yet"}
    name = first.get("name") or first.get("id")

    def entries(mode, key2, key1):
        i = pick_iface(js.get(mode), name)
        return ((i or {}).get("traffic") or {}).get(key2 if v2 else key1) or []

    def vol(e):
        try:
            return int(e.get("rx", 0) or 0) * mult, int(e.get("tx", 0) or 0) * mult
        except (TypeError, ValueError):
            return 0, 0

    created = None
    cd = ((first.get("created") or {}).get("date")) or {}
    if "year" in cd:
        try:
            created = dt.date(cd["year"], cd.get("month", 1), cd.get("day", 1))
        except ValueError:
            created = None

    # hours: the last 24 full and current hours (vnStat has no row for an hour with no traffic)
    hmap = {}
    for e in entries("h", "hour", "hours"):
        d = e.get("date") or {}
        hr = (e.get("time") or {}).get("hour", e.get("id"))
        try:
            hmap[dt.datetime(d["year"], d["month"], d["day"], int(hr))] = vol(e)
        except (KeyError, TypeError, ValueError):
            continue
    now_h = now.replace(minute=0, second=0, microsecond=0)
    hours = []
    for k in range(23, -1, -1):
        t = now_h - dt.timedelta(hours=k)
        if created and t.date() < created:
            continue
        rx, tx = hmap.get(t, (0, 0))
        hours.append({"t": _local_ts(t), "label": t.strftime("%Y-%m-%d %H:00"), "rx": rx, "tx": tx, "current": k == 0})

    dmap = {}
    for e in entries("d", "day", "days"):
        d = e.get("date") or {}
        try:
            dmap[dt.date(d["year"], d["month"], d["day"])] = vol(e)
        except (KeyError, TypeError, ValueError):
            continue
    today = now.date()
    days = []
    for k in range(29, -1, -1):
        d = today - dt.timedelta(days=k)
        if created and d < created:
            continue
        rx, tx = dmap.get(d, (0, 0))
        days.append({"t": _local_ts(dt.datetime(d.year, d.month, d.day)), "date": d.isoformat(), "rx": rx, "tx": tx, "current": k == 0})

    mmap = {}
    for e in entries("m", "month", "months"):
        d = e.get("date") or {}
        try:
            mmap[(int(d["year"]), int(d["month"]))] = vol(e)
        except (KeyError, TypeError, ValueError):
            continue
    months = []
    y, m = today.year, today.month
    keys = []
    for _ in range(12):
        keys.append((y, m))
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    for (y, m) in reversed(keys):
        if created and (y, m) < (created.year, created.month):
            continue
        rx, tx = mmap.get((y, m), (0, 0))
        months.append({"t": _local_ts(dt.datetime(y, m, 1)), "month": "{:04d}-{:02d}".format(y, m), "rx": rx, "tx": tx,
                       "current": (y, m) == (today.year, today.month)})

    top = []
    for e in entries("t", "top", "tops"):
        d = e.get("date") or {}
        try:
            day = dt.date(d["year"], d["month"], d["day"])
        except (KeyError, TypeError, ValueError):
            continue
        rx, tx = vol(e)
        top.append({"date": day.isoformat(), "t": _local_ts(dt.datetime(day.year, day.month, day.day)), "rx": rx, "tx": tx})
    top.sort(key=lambda r: -(r["rx"] + r["tx"]))
    top = top[:10]

    def tot(rx, tx):
        return {"rx": rx, "tx": tx}

    yday = today - dt.timedelta(days=1)
    pm = today.replace(day=1) - dt.timedelta(days=1)
    month_now = mmap.get((today.year, today.month))
    if month_now is None:
        month_now = (sum(v[0] for k, v in dmap.items() if (k.year, k.month) == (today.year, today.month)),
                     sum(v[1] for k, v in dmap.items() if (k.year, k.month) == (today.year, today.month)))
    total = ((first.get("traffic") or {}).get("total")) or {}
    all_rx, all_tx = vol(total) if total else (sum(v[0] for v in mmap.values()), sum(v[1] for v in mmap.values()))
    return {
        "available": True, "iface": name, "version": 2 if v2 else 1,
        "since": created.isoformat() if created else None,
        "interfaces": [i.get("name") or i.get("id") for i in _ifaces(base)],
        "hours": hours, "days": days, "months": months, "top": top,
        "totals": {"today": tot(*dmap.get(today, (0, 0))), "yesterday": tot(*dmap.get(yday, (0, 0))),
                   "month": tot(*month_now), "prev_month": tot(*mmap.get((pm.year, pm.month), (0, 0))),
                   "all": tot(all_rx, all_tx)},
    }


# ----------------------------------------------------------------------------- readers
def _read(path):
    try:
        with open(path) as f:
            return f.read().strip()
    except (OSError, IOError, UnicodeDecodeError):
        return None


def _read_int(path):
    try:
        return int(_read(path))
    except (TypeError, ValueError):
        return None


def interface(name=None):
    """Everything about the main interface the panel can read without root."""
    name = name or hw._default_iface()
    if not name or not os.path.isdir(os.path.join(SYS_NET, name)):
        return {"available": False, "name": name,
                "reason": "No default route: the server has no interface to the internet right now." if not name
                else "The interface {} isn't there any more.".format(name)}
    base = os.path.join(SYS_NET, name)
    drv = None
    try:
        if os.path.exists(os.path.join(base, "device", "driver")):
            drv = os.path.basename(os.path.realpath(os.path.join(base, "device", "driver")))
    except OSError:
        drv = None
    addrs = None
    if shutil.which("ip"):
        addrs = parse_ip_json(hw._run(["ip", "-j", "addr", "show", "dev", name], 5))
    source = "ip"
    if addrs is None:
        source = "proc"
        addrs = parse_if_inet6(_read(os.path.join(PROC_NET, "if_inet6")), name)
        try:
            import fcntl
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            try:
                raw = fcntl.ioctl(s.fileno(), 0x8915, struct.pack("256s", name[:15].encode()))   # SIOCGIFADDR
                addrs.insert(0, {"family": "inet", "address": socket.inet_ntoa(raw[20:24]), "prefix": None,
                                 "scope": "global", "dynamic": False})
            finally:
                s.close()
        except (OSError, IOError, ImportError):
            pass
    stats = {}
    for k in ("rx_bytes", "tx_bytes", "rx_packets", "tx_packets", "rx_errors", "tx_errors", "rx_dropped", "tx_dropped"):
        stats[k] = _read_int(os.path.join(base, "statistics", k))
    try:
        virtual = os.path.realpath(base).startswith("/sys/devices/virtual/")
    except OSError:
        virtual = None
    return {
        "available": True, "name": name,
        "operstate": _read(os.path.join(base, "operstate")),
        "carrier": _read_int(os.path.join(base, "carrier")),
        "speed": link_speed(_read(os.path.join(base, "speed"))),
        "duplex": duplex(_read(os.path.join(base, "duplex"))),
        "mtu": _read_int(os.path.join(base, "mtu")),
        "mac": _read(os.path.join(base, "address")),
        "txqueuelen": _read_int(os.path.join(base, "tx_queue_len")),
        "driver": drv, "virtual": virtual,
        "addresses": sort_addresses(addrs or []), "addr_source": source,
        "gateway4": parse_route_gw(_read(os.path.join(PROC_NET, "route")), name),
        "gateway6": parse_ipv6_route_gw(_read(os.path.join(PROC_NET, "ipv6_route")), name),
        "stats": stats,
        "tcp_cc": _read("/proc/sys/net/ipv4/tcp_congestion_control"),
        "qdisc": _read("/proc/sys/net/core/default_qdisc"),
    }


def vnstat(fresh=False):
    """vnStat's tables for the main interface, cached VNSTAT_TTL seconds."""
    now = time.time()
    with _cache_lock:
        if _cache["data"] is not None and not fresh and now - _cache["t"] < VNSTAT_TTL:
            return _cache["data"]
    if not shutil.which("vnstat"):
        data = {"available": False, "reason": "vnStat isn't installed. box update sets it up (it counts every day and month)."}
    else:
        js = {}
        for mode in ("h", "d", "m", "t"):
            out = hw._run(["vnstat", "--json", mode], 10)
            try:
                js[mode] = json.loads(out)
            except ValueError:
                js[mode] = None
        if not any(js.values()):
            data = {"available": False, "reason": "vnStat didn't answer. Is its service running? (systemctl status vnstat)"}
        else:
            data = parse_vnstat(js, hw._default_iface(), dt.datetime.now())
    data["t"] = int(now)
    with _cache_lock:
        _cache.update(t=now, data=data)
    return data


def get(fresh=False):
    return {"iface": interface(), "vnstat": vnstat(fresh), "t": int(time.time())}

"""Fail2Ban Protection page: what fail2ban is blocking, from where, and its settings.

Data (written by swizzin's root collector `panel-f2b-collect`, swizzin-f2b.timer, every 2 minutes):
  /var/lib/swizzin/fail2ban.json        jails, every active ban ("active"), each jail's settings ("jail_config")
  /var/lib/swizzin/f2b-ledger.sqlite3   every ban fail2ban ever recorded, never deleted (opened read-only)
Countries come from core/ipcountry.py's cache (looked up in the background, never on a page request).

Changes go through the root helper, `sudo -n /etc/swizzin/scripts/panel-f2b ...`, which checks every argument
itself; the panel checks them first as well, so a typo is explained here instead of by the helper. The panel
never bans the address the admin is browsing from (see client_addresses).

The aggregations are pure functions over ledger rows, tuples (ip, jail, t, bantime, failures), so they're
tested without fail2ban, root or SQLite.
"""
import ipaddress
import json
import os
import re
import sqlite3
import subprocess as sp
import threading
import time

try:
    from urllib.parse import quote
except ImportError:      # pragma: no cover
    from urllib import quote

import core.ipcountry as ipcountry

F2B_HELPER = "/etc/swizzin/scripts/panel-f2b"
JSON_FILE = "/var/lib/swizzin/fail2ban.json"
LEDGER_FILE = "/var/lib/swizzin/f2b-ledger.sqlite3"
CLIENTS = ("/usr/bin/fail2ban-client", "/usr/local/bin/fail2ban-client")

RANGES = {"24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400}
RANGE_WORDS = {"24h": "24 hours", "7d": "7 days", "30d": "30 days"}
PER_PAGE = (10, 25, 50)
# the helper's limits (scripts/panel-f2b): seconds for the times, bantime -1 = permanent
LIMITS = {"bantime": (60, 31536000), "findtime": (60, 31536000), "maxretry": (1, 100)}
JAIL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
ADDR_RE = re.compile(r"^[0-9A-Fa-f:.]{2,45}$")
NET_RE = re.compile(r"^[0-9A-Fa-f:.]{2,45}(/[0-9]{1,3})?$")
CC_RE = re.compile(r"^[A-Z]{2}$")
STALE = 15 * 60            # the collector runs every 2 minutes; older than this means it stopped
LEDGER_TTL = 60            # seconds a ledger read is reused while the file hasn't changed
NEEDS_UPDATE = "Run box update on the server to enable this"

IP, JAIL, T, BANTIME, FAILURES = range(5)

_lock = threading.Lock()
_cache = {"json": (None, None), "ledger": (None, 0, None), "ignore": (0, None)}
_sudo = {"checked": 0.0, "ok": False}
# changes made from the panel that the collector hasn't seen yet: shown at once instead of after its next run
_pending = {"unban": {}, "ban": []}


class LedgerBusy(Exception):
    pass


# ----------------------------------------------------------------------------- small helpers
def _cfg(cfg, key, default):
    v = (cfg or {}).get(key)
    return v if v else default


def norm_ip(s):
    """'::ffff:1.2.3.4' -> '1.2.3.4'; None when it isn't one IP address."""
    s = str(s or "").strip()
    if not ADDR_RE.match(s):
        return None
    try:
        a = ipaddress.ip_address(s)
    except ValueError:
        return None
    if a.version == 6 and a.ipv4_mapped:
        a = a.ipv4_mapped
    return str(a)


def norm_net(s):
    """An address or network for the never-ban list, as fail2ban writes it; raises ValueError with the reason."""
    s = str(s or "").strip()
    if not NET_RE.match(s):
        raise ValueError("'{}' is not an IP address or network (CIDR, e.g. 203.0.113.0/24)".format(s[:60]))
    try:
        net = ipaddress.ip_network(s, strict=False)
    except ValueError:
        raise ValueError("'{}' is not an IP address or network (CIDR, e.g. 203.0.113.0/24)".format(s[:60]))
    if net.prefixlen < (8 if net.version == 4 else 32):
        raise ValueError("{} is too wide: the widest the panel takes is /8 for IPv4 and /32 for IPv6".format(net))
    return str(net.network_address) if net.prefixlen == net.max_prefixlen else str(net)


def _int(v, default=None):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def range_key(r):
    r = (r or "7d").strip()
    return r if r in RANGES else None


def tz_offset(v):
    """Minutes east of UTC from the browser (for local day buckets), clamped to real time zones."""
    n = _int(v, 0)
    return max(-840, min(840, n))


def codes(v):
    """?cc=CN,TW: country codes whose name (in the browser's language) matches the search."""
    out = set()
    for c in str(v or "").upper().split(",")[:80]:
        c = c.strip()
        if CC_RE.match(c):
            out.add(c)
    return out


# ----------------------------------------------------------------------------- the client's own address
def client_addresses(environ, headers):
    """Every address the admin may be browsing from, normalised. The panel listens on 127.0.0.1 behind
    nginx, which sets X-Real-IP to the peer it saw and appends it to X-Forwarded-For. Those headers are
    trusted only when the request came from loopback (nginx); a direct connection is its own peer.
    Werkzeug's ProxyFix has already replaced REMOTE_ADDR from X-Forwarded-For, so the original peer is
    read from what it saved. When behind nginx every X-Forwarded-For entry is included: refusing to ban
    a proxy in front of the admin (a CDN, a VPN) is the safe side too."""
    orig = environ.get("werkzeug.proxy_fix.orig") or {}
    peer = orig.get("REMOTE_ADDR") or environ.get("werkzeug.proxy_fix.orig_remote_addr") or environ.get("REMOTE_ADDR")
    peer_ip = norm_ip(peer)
    out = []
    loop = False
    try:
        loop = peer_ip is not None and ipaddress.ip_address(peer_ip).is_loopback
    except ValueError:
        pass
    if loop:
        real = norm_ip(headers.get("X-Real-IP"))
        if real:
            out.append(real)
        fwd = [norm_ip(x) for x in str(headers.get("X-Forwarded-For") or "").split(",")[-10:]]
        for a in reversed(fwd):              # nearest first: the last entry is the one nginx added
            if a and a not in out:
                out.append(a)
    if peer_ip and not out:
        out.append(peer_ip)
    return out


# ----------------------------------------------------------------------------- pure aggregations
def in_window(rows, now, span):
    lo = now - span
    return [r for r in rows if r[T] is not None and lo < r[T] <= now + 300]


def per_jail(rows):
    out = {}
    for r in rows:
        out[r[JAIL]] = out.get(r[JAIL], 0) + 1
    return out


def busiest(counts):
    if not counts:
        return None
    jail = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[0]
    return {"jail": jail[0], "bans": jail[1]}


def distinct_ips(rows):
    return len({r[IP] for r in rows})


def by_country(rows, cc_of, top=12):
    """Distinct addresses per country (and their ban events), largest first. Addresses without a known
    country are counted apart: private ones never get one, public ones may still be looked up."""
    ips, bans = {}, {}
    for r in rows:
        cc = cc_of.get(r[IP])
        ips.setdefault(cc, set()).add(r[IP])
        bans[cc] = bans.get(cc, 0) + 1
    known = [{"cc": cc, "ips": len(s), "bans": bans[cc]} for cc, s in ips.items() if cc]
    known.sort(key=lambda a: (-a["ips"], -a["bans"], a["cc"]))
    unknown = ips.get(None, set())
    pending = sum(1 for ip in unknown if ipcountry.public_ip(ip))
    rest = known[top:]
    return {"rows": known[:top], "other": {"countries": len(rest), "ips": sum(a["ips"] for a in rest),
                                           "bans": sum(a["bans"] for a in rest)},
            "unknown": len(unknown), "pending": pending, "private": len(unknown) - pending,
            "total_ips": sum(len(s) for s in ips.values()), "countries": len(known)}


def top_ips(rows):
    """Ban events per address in the window, most first (then the most recent)."""
    agg = {}
    for r in rows:
        a = agg.get(r[IP])
        if a is None:
            a = agg[r[IP]] = {"ip": r[IP], "bans": 0, "jails": {}, "last": 0, "first": r[T]}
        a["bans"] += 1
        a["jails"][r[JAIL]] = a["jails"].get(r[JAIL], 0) + 1
        a["last"] = max(a["last"], r[T])
        a["first"] = min(a["first"], r[T])
    out = []
    for a in agg.values():
        a["jails"] = [j for j, _ in sorted(a["jails"].items(), key=lambda kv: (-kv[1], kv[0]))]
        out.append(a)
    out.sort(key=lambda a: (-a["bans"], -a["last"], a["ip"]))
    return out


def timeline(rows, now, span, tzo=0, max_jails=4):
    """Ban events per bucket: hourly for 24 hours, daily (the browser's local days) for longer. Every
    bucket is present (zeros included) so the chart never shows a gap. The busiest jails get their own
    series, the rest are summed as "other"."""
    step = 3600 if span <= 86400 else 86400
    off = tzo * 60
    lo = now - span
    first = ((lo + off) // step) * step - off
    last = ((now + off) // step) * step - off
    ts = list(range(first, last + 1, step))
    rows = in_window(rows, now, span)
    counts = per_jail(rows)
    names = [j for j, _ in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))]
    own = names if len(names) <= max_jails + 1 else names[:max_jails]
    rest = [j for j in names if j not in own]
    keys = {j: "j{}".format(i) for i, j in enumerate(own)}
    data = {k: [0] * len(ts) for k in keys.values()}
    if rest:
        data["other"] = [0] * len(ts)
    total = [0] * len(ts)
    for r in rows:
        i = int((r[T] - first) // step)
        if i < 0 or i >= len(ts):
            continue
        data[keys.get(r[JAIL], "other")][i] += 1
        total[i] += 1
    series = [{"key": keys[j], "name": j} for j in own]
    if rest:
        series.append({"key": "other", "name": "other jails ({})".format(len(rest)), "jails": rest})
    if not series:
        data["total"] = total
        series = [{"key": "total", "name": "Bans"}]
    return {"t": ts, "data": data, "total": total, "step": step, "series": series,
            "start": lo, "end": now, "peak": max(total) if total else 0}


def match(item, q, ccs):
    """Search: an address prefix, a jail, a country code, or (ccs) the codes whose name matches."""
    if not q:
        return True
    ip = str(item.get("ip") or "").lower()
    if ip.startswith(q):
        return True
    jails = item.get("jails") or [item.get("jail")]
    if any(q in str(j or "").lower() for j in jails):
        return True
    cc = item.get("cc")
    if cc and (cc.lower() == q or cc in ccs):
        return True
    return False


def search(items, q, ccs=None):
    q = str(q or "").strip().lower()[:64]
    return [i for i in items if match(i, q, ccs or set())] if q else list(items)


def page(items, pg, per):
    per = _int(per, 10)
    per = per if per in PER_PAGE else 10
    pages = max(1, (len(items) + per - 1) // per)
    pg = max(1, min(_int(pg, 1), pages))
    return {"items": items[(pg - 1) * per: pg * per], "page": pg, "pages": pages, "per": per, "total": len(items)}


def pick_failures(entry, rows):
    """Failures behind an active ban: the ledger row of that ban (same address, jail and start), else the
    newest ban of that address in that jail."""
    best = None
    for r in rows:
        if r[IP] != entry.get("ip") or r[JAIL] != entry.get("jail"):
            continue
        if entry.get("start") is not None and r[T] == entry["start"]:
            return r[FAILURES]
        if best is None or r[T] > best[T]:
            best = r
    return best[FAILURES] if best else None


def apply_pending(active, updated, jail_config, now=None):
    """Hide bans the panel lifted, and show bans it added, until the collector's next snapshot has them."""
    now = now or time.time()
    with _lock:
        for k in [k for k, t in _pending["unban"].items() if now - t > 600]:
            del _pending["unban"][k]
        _pending["ban"][:] = [b for b in _pending["ban"] if now - b["start"] <= 600]
        unb = dict(_pending["unban"])
        bans = list(_pending["ban"])
    out = []
    for a in active:
        t = unb.get((a.get("ip"), a.get("jail"))) or unb.get((a.get("ip"), None))
        if t and (updated or 0) < t:
            continue
        out.append(a)
    have = {(a.get("ip"), a.get("jail")) for a in out}
    for b in bans:
        if (updated or 0) < b["start"] and (b["ip"], b["jail"]) not in have:
            bt = ((jail_config or {}).get(b["jail"]) or {}).get("bantime")
            end = None if bt is not None and bt < 0 else b["start"] + (bt or 600)
            out.insert(0, {"ip": b["ip"], "jail": b["jail"], "start": b["start"], "end": end, "pending": True})
    return out


# ----------------------------------------------------------------------------- readers
def installed():
    return any(os.path.exists(p) for p in CLIENTS)


def read_json(cfg):
    """fail2ban.json, re-read only when it changes. None when the collector hasn't written it."""
    path = _cfg(cfg, "F2B_JSON", JSON_FILE)
    try:
        st = os.stat(path)
    except OSError:
        return None
    key = (path, st.st_mtime, st.st_size)
    with _lock:
        hit = _cache["json"]
        if hit[0] == key:
            return hit[1]
    try:
        with open(path) as f:
            data = json.load(f)
        if not isinstance(data, dict):
            raise ValueError("not an object")
    except (OSError, ValueError) as e:
        return {"_error": str(e)}
    data["_mtime"] = int(st.st_mtime)
    with _lock:
        _cache["json"] = (key, data)
    return data


def _connect(path):
    return sqlite3.connect("file:{}?mode=ro".format(quote(path)), uri=True, timeout=1.0)


def _query_ledger(path, since):
    con = _connect(path)
    try:
        cols = {r[1] for r in con.execute("PRAGMA table_info(bans)")}
        if not {"ip", "jail", "t"} <= cols:
            raise sqlite3.DatabaseError("the ledger has no bans table")
        n, ips, first, last = con.execute("SELECT COUNT(*), COUNT(DISTINCT ip), MIN(t), MAX(t) FROM bans").fetchone()
        jails = dict(con.execute("SELECT jail, COUNT(*) FROM bans GROUP BY jail").fetchall())
        rows = [tuple(r) for r in con.execute(
            "SELECT ip, jail, t, {}, {} FROM bans WHERE t >= ? ORDER BY t LIMIT 500000".format(
                "bantime" if "bantime" in cols else "NULL", "failures" if "failures" in cols else "NULL"), (since,))]
        return {"bans": n, "ips": ips, "first": first, "last": last, "jails": jails, "rows": rows, "since": since}
    finally:
        con.close()


def read_ledger(cfg, now=None):
    """All-time totals and the last 30 days of bans. Raises OSError (missing), LedgerBusy (still locked
    after a few tries) or sqlite3.Error. Reused for a minute while the file is unchanged."""
    path = _cfg(cfg, "F2B_LEDGER", LEDGER_FILE)
    st = os.stat(path)
    now = int(now or time.time())
    key = (path, st.st_mtime, st.st_size)
    with _lock:
        hit = _cache["ledger"]
        if hit[0] == key and now - hit[1] < LEDGER_TTL:
            return hit[2]
    tries = int(_cfg(cfg, "F2B_LEDGER_TRIES", 3))
    for i in range(tries):
        try:
            val = _query_ledger(path, now - RANGES["30d"] - 86400)
            break
        except sqlite3.OperationalError as e:
            if "locked" not in str(e) and "busy" not in str(e):
                raise
            if i == tries - 1:
                with _lock:
                    stale = _cache["ledger"][2]
                if stale is not None:
                    return dict(stale, stale=True)
                raise LedgerBusy(str(e))
            time.sleep(0.15)
    with _lock:
        _cache["ledger"] = (key, now, val)
    return val


def ledger_for(cfg, ips):
    """Ledger rows of these addresses (any time), for the failures behind the bans on one page."""
    ips = [i for i in ips if i][:200]
    if not ips:
        return []
    try:
        con = _connect(_cfg(cfg, "F2B_LEDGER", LEDGER_FILE))
        try:
            cols = {r[1] for r in con.execute("PRAGMA table_info(bans)")}
            q = "SELECT ip, jail, t, NULL, {} FROM bans WHERE ip IN ({})".format(
                "failures" if "failures" in cols else "NULL", ",".join("?" * len(ips)))
            return [tuple(r) for r in con.execute(q, ips)]
        finally:
            con.close()
    except (sqlite3.Error, OSError):
        return []


def _ledger_state(cfg, data, now):
    """(ledger dict or None, {"available", "message", "busy"})."""
    try:
        led = read_ledger(cfg, now)
        return led, {"available": True, "message": "Showing the last reading: the record was busy" if led.get("stale") else None,
                     "busy": bool(led.get("stale"))}
    except OSError:
        if data and data.get("ledger_error"):
            msg = "The ban record couldn't be updated: {}".format(str(data["ledger_error"])[:200])
        elif data and "ledger" in data:
            msg = "The all-time ban record starts with the collector's next run (every 2 minutes)."
        else:
            msg = "The all-time ban record arrives with a newer swizzin: run box update on the server."
        return None, {"available": False, "message": msg, "busy": False}
    except LedgerBusy:
        return None, {"available": False, "message": "The ban record is being written right now; this refreshes in a moment.",
                      "busy": True}
    except sqlite3.Error as e:
        return None, {"available": False, "message": "The ban record couldn't be read: {}".format(str(e)[:200]), "busy": False}


def state_of(data, has_client, now):
    """(state, message) for the page's banner."""
    if data is None:
        if not has_client:
            return "not_installed", ("fail2ban isn't installed on this server, so nothing is blocking password guessing. "
                                     "Install it with apt install fail2ban, then run box update so swizzin adds its jails.")
        return "no_collector", ("The panel reads fail2ban through swizzin's collector (swizzin-f2b.timer), which isn't "
                                "installed yet: run box update on the server.")
    if data.get("_error"):
        return "error", "The collector's file couldn't be read: {}".format(data["_error"][:200])
    if not has_client:
        return "not_installed", ("fail2ban isn't installed on this server. Install it with apt install fail2ban, "
                                 "then run box update so swizzin adds its jails.")
    if not data.get("running"):
        return "not_running", "fail2ban isn't running, so nothing is being banned. Start it with systemctl start fail2ban."
    age = now - (_int(data.get("updated")) or data.get("_mtime") or now)
    if "active" not in data or "jail_config" not in data:
        return "old", ("This server's swizzin is older than this page: run box update for every active ban, "
                       "the all-time record and changing settings from here.")
    if age > STALE:
        return "stale", "The collector last ran {} minutes ago (swizzin-f2b.timer should run every 2 minutes).".format(int(age // 60))
    return "ok", None


# ----------------------------------------------------------------------------- the helper
def _cmd(cfg):
    fake = (cfg or {}).get("F2B_CMD")
    return list(fake) if fake else ["sudo", "-n", F2B_HELPER]


def actions_available(cfg=None):
    """True once swizzin has installed panel-f2b and the sudo rule for it (box update)."""
    if (cfg or {}).get("F2B_CMD"):
        return True
    now = time.time()
    if now - _sudo["checked"] > (300 if _sudo["ok"] else 60):
        _sudo["checked"] = now
        try:
            _sudo["ok"] = sp.run(("sudo", "-n", "-l", F2B_HELPER), stdout=sp.DEVNULL, stderr=sp.DEVNULL,
                                 timeout=10).returncode == 0
        except (OSError, sp.SubprocessError, sp.TimeoutExpired):
            _sudo["ok"] = False
    return _sudo["ok"]


def run_helper(cfg, args, timeout=90):
    try:
        p = sp.run(_cmd(cfg) + list(args), stdout=sp.PIPE, stderr=sp.PIPE, timeout=timeout, universal_newlines=True)
        return p.returncode, (p.stdout or "").strip(), (p.stderr or "").strip()
    except sp.TimeoutExpired:
        return 124, "", "fail2ban didn't answer in time"
    except (OSError, sp.SubprocessError, sp.TimeoutExpired) as e:
        return 127, "", str(e)


SUDO_REFUSED = re.compile(r"^sudo:|a password is required|is not allowed to execute|a terminal is required|may not run sudo", re.I | re.M)


def result(rc, out, err):
    """Exit code -> (ok, message, http status, needs_update). 0 ok, 1 failed, 2 refused, 3 not available, 4 busy."""
    line = (err or out or "").strip().splitlines()
    line = line[-1][:300] if line else ""
    if rc == 0:
        return True, out.strip().splitlines()[-1] if out.strip() else "done", 200, False
    if rc == 1 and SUDO_REFUSED.search(err or ""):
        return False, NEEDS_UPDATE, 503, True
    if rc == 1:
        return False, line or "fail2ban refused the change", 502, False
    if rc == 2:
        return False, "Refused: {}".format(line) if line else "Refused: the request wasn't valid", 400, False
    if rc == 3:
        return False, line or "fail2ban isn't installed or isn't running", 409, False
    if rc == 4:
        return False, "Another fail2ban change is still running; try again in a moment", 409, False
    if rc == 124:
        return False, line or "fail2ban didn't answer in time", 504, False
    if rc == 127:
        return False, "Couldn't run sudo: {}".format(line) if line else "Couldn't run sudo", 503, False
    return False, line or "fail2ban helper failed (exit {})".format(rc), 502, False


def validate(data, jails, mine):
    """The helper's arguments for a request from the page; raises ValueError with what's wrong."""
    if not isinstance(data, dict):
        raise ValueError("bad request")
    act = data.get("action")
    jails = set(jails or [])

    def jail(required=True):
        j = data.get("jail")
        if j in (None, "") and not required:
            return None
        j = str(j or "")
        if not JAIL_RE.match(j):
            raise ValueError("'{}' is not a jail name".format(j[:60]))
        if jails and j not in jails:
            raise ValueError("fail2ban isn't running a jail called {}".format(j))
        return j

    def addr():
        ip = norm_ip(data.get("ip"))
        if not ip:
            raise ValueError("'{}' is not an IP address".format(str(data.get("ip") or "")[:60]))
        return ip

    if act == "unban":
        ip, j = addr(), jail(required=False)
        return ["unban", ip] + ([j] if j else [])
    if act == "ban":
        ip, j = addr(), jail()
        a = ipaddress.ip_address(ip)
        if a.is_loopback or a.is_unspecified or a.is_multicast:
            raise ValueError("{} can't be banned (loopback, unspecified or multicast)".format(ip))
        if ip in set(mine or []):
            raise ValueError("{} is the address you're using the panel from: banning it would lock you out".format(ip))
        return ["ban", ip, j]
    if act == "set":
        j, key = jail(), data.get("key")
        if key not in LIMITS:
            raise ValueError("only bantime, findtime and maxretry can be changed here")
        v = data.get("value")
        if isinstance(v, bool) or not re.match(r"^-?[0-9]{1,9}$", str(v).strip()):
            raise ValueError("{} must be a whole number".format(key))
        n = int(str(v).strip())
        lo, hi = LIMITS[key]
        if not (lo <= n <= hi or (key == "bantime" and n == -1)):
            if key == "maxretry":
                raise ValueError("max retry must be 1 to 100")
            raise ValueError("{} must be 1 minute to 365 days{}".format(
                "ban time" if key == "bantime" else "find time", " or permanent" if key == "bantime" else ""))
        return ["set", j, key, str(n)]
    if act in ("ignore_add", "ignore_remove"):
        return ["ignore", "add" if act == "ignore_add" else "remove", norm_net(data.get("net") or data.get("ip"))]
    raise ValueError("unknown action")


# ----------------------------------------------------------------------------- what the routes return
def _jail_names(data):
    names = [j.get("name") for j in (data or {}).get("jails") or [] if isinstance(j, dict) and j.get("name")]
    for n in ((data or {}).get("jail_config") or {}):
        if n not in names:
            names.append(n)
    return names


def _active(data):
    act = (data or {}).get("active")
    if not isinstance(act, list):
        return []
    return [a for a in act if isinstance(a, dict) and a.get("ip") and a.get("jail")]


def summary(cfg, rng, tzo=0, you=None, now=None):
    rk = range_key(rng)
    if not rk:
        return {"error": "range must be 24h, 7d or 30d"}, 400
    now = int(now or time.time())
    span = RANGES[rk]
    data = read_json(cfg)
    state, message = state_of(data, installed(), now)
    d = data if isinstance(data, dict) and not data.get("_error") else {}
    led, ledger = _ledger_state(cfg, d, now)
    if state in ("not_installed", "no_collector") and not led:
        ledger["message"] = None             # the banner already says what to do
    cfgs = d.get("jail_config") if isinstance(d.get("jail_config"), dict) else {}
    active = apply_pending(_active(d), _int(d.get("updated")), cfgs, now)
    rows = in_window(led["rows"], now, span) if led else []
    counts = per_jail(rows)
    ips = {r[IP] for r in rows}
    cc = ipcountry.countries(ips, cfg) if ips else {}
    act_by_jail = {}
    for a in active:
        act_by_jail[a["jail"]] = act_by_jail.get(a["jail"], 0) + 1
    jails = []
    stats = {j.get("name"): j for j in d.get("jails") or [] if isinstance(j, dict)}
    for name in sorted(set(_jail_names(d)) | set(counts), key=lambda n: (-(counts.get(n, 0)), n)):
        s, c = stats.get(name) or {}, cfgs.get(name) or {}
        jails.append({
            "name": name, "running": name in stats or name in cfgs,
            "enabled": bool(c.get("enabled", name in stats)),
            "currently_banned": s.get("currently_banned"), "currently_failed": s.get("currently_failed"),
            "total_banned": s.get("total_banned"), "total_failed": s.get("total_failed"),
            "bantime": c.get("bantime"), "findtime": c.get("findtime"), "maxretry": c.get("maxretry"),
            "filter": c.get("filter"), "backend": c.get("backend"), "ignoreip": c.get("ignoreip") or [],
            "window_bans": counts.get(name, 0) if led else None, "active": act_by_jail.get(name, s.get("currently_banned") or 0),
            "alltime_bans": (led.get("jails") or {}).get(name, 0) if led else None,
        })
    banned_now = len(active) if "active" in d else _int(d.get("banned_now"), sum(j["currently_banned"] or 0 for j in jails))
    can = actions_available(cfg) if state not in ("not_installed", "no_collector") else False
    return {
        "state": state, "message": message, "now": now, "range": rk, "span": span, "range_words": RANGE_WORDS[rk],
        "updated": _int(d.get("updated")) or d.get("_mtime"), "running": bool(d.get("running")),
        "you": (you or [None])[0], "you_all": you or [],
        "alltime": {"ips": led["ips"] if led else None, "bans": led["bans"] if led else None,
                    "first": led["first"] if led else None,
                    "permanent": sum(1 for a in active if a.get("end") is None) if "active" in d else None},
        "live": {"banned_now": banned_now, "bans": len(rows) if led else None, "ips": len(ips) if led else None,
                 "busiest": busiest(counts), "failing": sum(j["currently_failed"] or 0 for j in jails)},
        "countries": dict(by_country(rows, cc), lookups=bool((cfg or {}).get("PLACE_LOOKUPS", True))),
        "jails": jails,
        "timeline": timeline(led["rows"], now, span, tzo) if led else None,
        "ledger": ledger,
        "actions": {"available": bool(can), "message": None if can else
                    ("fail2ban isn't set up on this server, so nothing can be changed from here"
                     if state in ("not_installed", "no_collector") else
                     "Run box update on the server to unban, ban and change fail2ban's settings from the panel")},
        "limits": LIMITS,
    }


def active_page(cfg, q=None, ccs=None, pg=1, per=10):
    data = read_json(cfg)
    d = data if isinstance(data, dict) and not data.get("_error") else {}
    cfgs = d.get("jail_config") if isinstance(d.get("jail_config"), dict) else {}
    items = [dict(a) for a in apply_pending(_active(d), _int(d.get("updated")), cfgs)]
    cc = ipcountry.countries({a["ip"] for a in items}, cfg) if items else {}
    for a in items:
        a["cc"] = cc.get(a["ip"])
        a["permanent"] = a.get("end") is None
    total_all = len(items)
    out = page(search(items, q, codes(ccs)), pg, per)
    rows = ledger_for(cfg, [a["ip"] for a in out["items"]])
    for a in out["items"]:
        a["failures"] = pick_failures(a, rows)
    out.update({"all": total_all, "updated": _int(d.get("updated")), "available": "active" in d})
    return out


def top_page(cfg, rng, q=None, ccs=None, pg=1, per=10, now=None):
    rk = range_key(rng)
    if not rk:
        return {"error": "range must be 24h, 7d or 30d"}, 400
    now = int(now or time.time())
    led, ledger = _ledger_state(cfg, read_json(cfg) or {}, now)
    rows = in_window(led["rows"], now, RANGES[rk]) if led else []
    items = top_ips(rows)
    cc = ipcountry.countries({a["ip"] for a in items}, cfg) if items else {}
    for a in items:
        a["cc"] = cc.get(a["ip"])
    out = page(search(items, q, codes(ccs)), pg, per)
    out.update({"all": len(items), "range": rk, "ledger": ledger})
    return out


def ignore_list(cfg):
    """The panel's never-ban list ({"web": [...], "sshd": [...]}), cached 30 s."""
    now = time.time()
    with _lock:
        t, val = _cache["ignore"]
        if val is not None and now - t < 30:
            return val
    if not actions_available(cfg):
        return {"available": False, "message": NEEDS_UPDATE, "web": [], "sshd": []}
    rc, out, err = run_helper(cfg, ["ignore", "list"], timeout=30)
    ok, msg, _status, upd = result(rc, out, err)
    if not ok:
        return {"available": False, "message": msg, "web": [], "sshd": [], "needs_update": upd}
    try:
        d = json.loads(out)
        val = {"available": True, "message": None,
               "web": [str(x) for x in d.get("web") or []][:200], "sshd": [str(x) for x in d.get("sshd") or []][:200]}
    except (ValueError, AttributeError):
        return {"available": False, "message": "The helper's answer couldn't be read", "web": [], "sshd": []}
    with _lock:
        _cache["ignore"] = (now, val)
    return val


def action(cfg, data, mine):
    """Run one change. Returns (body, status)."""
    d = read_json(cfg) or {}
    try:
        args = validate(data, _jail_names(d) if not d.get("_error") else [], mine)
    except ValueError as e:
        return {"ok": False, "error": str(e)}, 400
    if not actions_available(cfg):
        return {"ok": False, "error": NEEDS_UPDATE, "needs_update": True}, 503
    rc, out, err = run_helper(cfg, args)
    ok, msg, status, upd = result(rc, out, err)
    if not ok:
        return {"ok": False, "error": msg, "needs_update": upd, "code": rc}, status
    now = time.time()
    with _lock:
        if args[0] == "unban":
            _pending["unban"][(args[1], args[2] if len(args) > 2 else None)] = now
        elif args[0] == "ban":
            _pending["ban"].append({"ip": args[1], "jail": args[2], "start": int(now)})
        elif args[0] == "ignore":
            _cache["ignore"] = (0, None)
    words = {"unban": "Unbanned {}".format(args[1]) + (" from {}".format(args[2]) if len(args) > 2 else " from every jail"),
             "ban": "Banned {} in {}".format(args[1], args[2] if len(args) > 2 else ""),
             "set": "Saved {} for {}".format(args[2] if len(args) > 2 else "", args[1] if len(args) > 1 else ""),
             "ignore": "{} {} {} the never-ban list".format("Added" if args[1:2] == ["add"] else "Removed",
                                                           args[-1], "to" if args[1:2] == ["add"] else "from")}
    return {"ok": True, "message": words.get(args[0], msg), "args": args}, 200

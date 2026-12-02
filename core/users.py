"""Users page: who can sign in to the panel, the server's own accounts, and when each panel user was last seen.

Dashboard users are the entries of the panel's htpasswd file (what the login checks; the panel passes the
names it already loaded). Their role follows the panel's own rule (swizzin.py _is_admin): the ADMIN_USER is
the server's owner; on a shared server everyone else is a plain user, otherwise every login is an admin.

Last seen: the panel notes the time of a signed-in request at most once a minute per user, in lastseen.json
next to prefs.json (0600). Only {"name": unix time} is stored: no addresses, no browsers, no passwords.

System accounts are /etc/passwd entries with uid >= 1000 (people, not services; 65534 "nobody" left out).
With quotas installed (/install/.quota.lock) each user's disk quota is read with `sudo -n quota -wpu`, the
same command the panel's quota card uses, cached for 2 minutes.
"""
import json
import os
import re
import subprocess as sp
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PASSWD = os.environ.get("SWZ_TEST_PASSWD", "/etc/passwd")
QUOTA_LOCK = "/install/.quota.lock"
THROTTLE = 60                 # seconds between two writes for the same user
MAX_USERS = 500
NAME_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,63}$")
_lock = threading.Lock()
_mem = {}                     # user -> last time written (this process)
_quota_cache = {"t": 0, "data": {}}


# --------------------------------------------------------------------------- last seen
def _file(cfg):
    cfg = cfg or {}
    if cfg.get("LASTSEEN_FILE"):
        return cfg["LASTSEEN_FILE"]
    prefs = cfg.get("PREFS_FILE") or os.path.join(os.path.dirname(HERE), "prefs.json")
    return os.path.join(os.path.dirname(os.path.abspath(prefs)), "lastseen.json")


def _load(path):
    try:
        with open(path) as f:
            d = json.load(f)
    except (OSError, ValueError):
        return {}
    if not isinstance(d, dict):
        return {}
    return {k: int(v) for k, v in d.items() if isinstance(k, str) and NAME_RE.match(k) and isinstance(v, (int, float))}


def due(user, now=None):
    """Cheap check before validating a login: has this user's minute passed?"""
    now = time.time() if now is None else now
    return now - _mem.get(user, 0) >= THROTTLE


def touch(cfg, user, now=None):
    """Note that `user` made a signed-in request now. Writes at most once a minute per user; True if written."""
    now = time.time() if now is None else now
    if not isinstance(user, str) or not NAME_RE.match(user) or not due(user, now):
        return False
    path = _file(cfg)
    with _lock:
        if not due(user, now):
            return False
        _mem[user] = now
        if len(_mem) > MAX_USERS * 2:
            _mem.clear()
            _mem[user] = now
        data = _load(path)
        data[user] = int(now)
        if len(data) > MAX_USERS:       # never grows without bound: keep the most recent
            data = dict(sorted(data.items(), key=lambda kv: -kv[1])[:MAX_USERS])
        tmp = path + ".tmp"
        try:
            with open(tmp, "w") as f:
                json.dump(data, f)
            os.chmod(tmp, 0o600)
            os.replace(tmp, path)
        except OSError:
            return False
    return True


def last_seen(cfg):
    return _load(_file(cfg))


# --------------------------------------------------------------------------- accounts
def system_accounts(path=None):
    """[{name, uid, home, shell, login}] for uid >= 1000 (not nobody), by uid."""
    out = []
    try:
        with open(path or PASSWD, encoding="utf-8", errors="replace") as f:
            lines = f.read().splitlines()
    except OSError:
        return out
    for ln in lines:
        p = ln.split(":")
        if len(p) < 7 or not p[2].isdigit():
            continue
        uid = int(p[2])
        if uid < 1000 or uid >= 65534:
            continue
        shell = p[6].strip()
        out.append({"name": p[0], "uid": uid, "home": p[5], "shell": shell,
                    "login": not shell.endswith(("/nologin", "/false")) and bool(shell)})
    out.sort(key=lambda a: a["uid"])
    return out


def parse_quota(text):
    """`quota -wpu <user>` output -> {"fs", "used", "limit", "hard"} in bytes, or None (no quota / unreadable).
    Blocks are KiB; a "*" after the number means over the soft limit."""
    for ln in (text or "").splitlines():
        p = ln.split()
        if len(p) >= 4 and p[0].startswith("/") and re.match(r"^\d+\*?$", p[1]):
            used = int(p[1].rstrip("*")) * 1024
            soft = int(p[2]) * 1024 if p[2].isdigit() else 0
            hard = int(p[3]) * 1024 if p[3].isdigit() else 0
            limit = soft or hard
            if not limit:
                return None
            return {"fs": p[0], "used": used, "limit": limit, "hard": hard or None, "over": p[1].endswith("*")}
    return None


def quotas(names, cmd=None, now=None):
    """{name: quota or None} for these users, cached 2 minutes."""
    now = time.time() if now is None else now
    if now - _quota_cache["t"] < 120 and all(n in _quota_cache["data"] for n in names):
        return dict(_quota_cache["data"])
    out = {}
    for n in names:
        if not NAME_RE.match(n):
            continue
        try:
            p = sp.run(list(cmd or ["sudo", "-n", "quota", "-wpu"]) + [n], stdin=sp.DEVNULL, stdout=sp.PIPE,
                       stderr=sp.DEVNULL, universal_newlines=True, timeout=5)
            out[n] = parse_quota(p.stdout) if p.returncode in (0, 1) else None
        except (OSError, sp.SubprocessError, sp.TimeoutExpired):
            out[n] = None
    _quota_cache.update(t=now, data=dict(out))
    return out


# --------------------------------------------------------------------------- the page
def get(cfg, panel_users, admin_user, shared, quota_on=None, passwd=None, quota_cmd=None, now=None):
    now = time.time() if now is None else now
    seen = last_seen(cfg)
    accounts = system_accounts(passwd)
    by_name = {a["name"]: a for a in accounts}
    names = sorted({u for u in panel_users or [] if isinstance(u, str) and u})
    quota_on = os.path.isfile(QUOTA_LOCK) if quota_on is None else quota_on
    q = quotas([n for n in names if n in by_name], quota_cmd, now) if quota_on else {}
    dash = []
    for n in names:
        owner = n == admin_user
        dash.append({"name": n, "role": "admin" if owner or not shared else "user", "owner": owner,
                     "last_seen": seen.get(n), "system": n in by_name, "quota": q.get(n)})
    dash.sort(key=lambda u: (not u["owner"], -(u["last_seen"] or 0), u["name"]))
    panel_set = set(names)
    sysacc = [dict(a, panel=a["name"] in panel_set) for a in accounts]
    recent = sorted(({"name": n, "t": t} for n, t in seen.items() if n in panel_set), key=lambda r: -r["t"])[:8]
    return {"t": int(now), "dashboard": dash, "system": sysacc, "recent": recent, "quota": bool(quota_on),
            "shared": bool(shared), "admin_user": admin_user,
            "counts": {"dashboard": len(dash), "system": len(sysacc), "admins": sum(1 for u in dash if u["role"] == "admin"),
                       "active_24h": sum(1 for u in dash if u["last_seen"] and now - u["last_seen"] < 86400),
                       "login": sum(1 for a in sysacc if a["login"])}}

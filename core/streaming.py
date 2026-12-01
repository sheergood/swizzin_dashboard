"""Streaming Dashboard: who's watching (Plex sessions, core/plex.py), the Plex libraries, what was added
lately, the last week's watch history, and whether Plex, Jellyfin and Emby are installed and answering.

Everything goes to the local servers only, with the Plex token the panel already uses (core/plex.py: PLEX_TOKEN
in swizzin.cfg or /var/lib/swizzin/plex-token); the token never reaches the browser. Jellyfin and Emby keep
their API keys in their own databases, which only their service user can read, so for them the panel only
asks the public "is it up, which version" endpoint and says that streams need their own page.
Library counts are cached 5 minutes, recently added and history 1 minute; sessions 2 seconds (core/plex.py).
"""
import os
import threading
import time
import warnings

import requests

from core import plex

INSTALL_DIR = os.environ.get("SWZ_TEST_INSTALL", "/install")
LIB_TTL = 300
RECENT_TTL = 60
HISTORY_TTL = 60
PROBE_TTL = 60
HISTORY_DAYS = 7

_cache = {}
_lock = threading.Lock()


def _cached(key, ttl, fn):
    now = time.time()
    with _lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    val = fn()
    with _lock:
        _cache[key] = (time.time(), val)
    return val


def _installed(name, install_dir=None):
    return os.path.exists(os.path.join(install_dir or INSTALL_DIR, "." + name + ".lock"))


def _plex_conn(cfg):
    tok = plex._token(cfg)
    url = str((cfg or {}).get("PLEX_URL") or "http://127.0.0.1:32400").rstrip("/")
    return url, tok


def _plex_get(cfg, path, params=None, size=None, timeout=5):
    url, tok = _plex_conn(cfg)
    h = {"Accept": "application/json", "X-Plex-Client-Identifier": "swizzin-panel", "X-Plex-Product": "swizzin panel"}
    if tok:
        h["X-Plex-Token"] = tok
    if size is not None:
        h["X-Plex-Container-Start"], h["X-Plex-Container-Size"] = "0", str(size)
    r = requests.get(url + path, params=params or {}, headers=h, timeout=timeout, allow_redirects=False)
    if r.status_code in (401, 403):
        raise PermissionError("Plex refused the token")
    r.raise_for_status()
    return (r.json() or {}).get("MediaContainer") or {}


def _int(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


# ------------------------------------------------------------------------------------------------ libraries
TYPE_WORD = {"movie": "Movies", "show": "TV shows", "artist": "Music", "photo": "Photos"}


def parse_sections(mc):
    out = []
    for d in (mc or {}).get("Directory") or []:
        if isinstance(d, dict) and d.get("key") is not None and d.get("type") in TYPE_WORD:
            out.append({"key": str(d["key"])[:12], "title": str(d.get("title") or "")[:80], "type": d["type"]})
    return out


def totals(libs):
    t = {"movies": 0, "shows": 0, "episodes": 0, "artists": 0, "tracks": 0, "photos": 0}
    for l in libs:
        if l["type"] == "movie":
            t["movies"] += l.get("count") or 0
        elif l["type"] == "show":
            t["shows"] += l.get("count") or 0
            t["episodes"] += l.get("items") or 0
        elif l["type"] == "artist":
            t["artists"] += l.get("count") or 0
            t["tracks"] += l.get("items") or 0
        elif l["type"] == "photo":
            t["photos"] += l.get("count") or 0
    return t


def libraries(cfg):
    """{"ok", "libraries": [{key, title, type, count, items}], "totals"}: items are episodes / tracks."""
    def load():
        try:
            libs = parse_sections(_plex_get(cfg, "/library/sections"))
            for l in libs[:40]:
                path = "/library/sections/{}/all".format(l["key"])
                l["count"] = _int(_plex_get(cfg, path, size=0).get("totalSize"))
                sub = {"show": 4, "artist": 10}.get(l["type"])
                l["items"] = _int(_plex_get(cfg, path, {"type": sub}, size=0).get("totalSize")) if sub else None
            return {"ok": True, "libraries": libs, "totals": totals(libs)}
        except (requests.RequestException, ValueError, PermissionError) as e:
            return {"ok": False, "error": str(e)[:120] if isinstance(e, PermissionError) else "Plex didn't answer"}
    return _cached(("libs",) + _plex_conn(cfg), LIB_TTL, load)


# ------------------------------------------------------------------------------------------------ recently added
def parse_item(m):
    """A library item (recently added or history) as {type, title, subtitle, year, library}."""
    t = m.get("type")
    if t == "season":
        title, sub = m.get("parentTitle") or m.get("title"), m.get("title")
        if m.get("leafCount"):
            sub = "{} · {} episode{}".format(sub, m["leafCount"], "" if m["leafCount"] == 1 else "s")
    elif t == "album":
        title, sub = m.get("title"), m.get("parentTitle")
    elif t == "show":
        title, sub = m.get("title"), str(m["year"]) if m.get("year") else None
    else:
        title, sub = plex._title(m)
    return {"type": t if t in ("movie", "episode", "season", "show", "album", "track", "artist", "photo", "clip") else "other",
            "title": str(title or "Unknown")[:160], "subtitle": str(sub)[:160] if sub else None,
            "year": _int(m.get("year")), "library": str(m.get("librarySectionTitle") or "")[:80] or None,
            "duration": _int(m.get("duration"))}


def recently_added(cfg, n=30):
    def load():
        try:
            mc = _plex_get(cfg, "/library/recentlyAdded", size=n)
        except (requests.RequestException, ValueError, PermissionError):
            return {"ok": False, "items": []}
        items = []
        for m in (mc.get("Metadata") or [])[:n]:
            if isinstance(m, dict):
                it = parse_item(m)
                it["added"] = _int(m.get("addedAt"))
                items.append(it)
        items.sort(key=lambda i: -(i["added"] or 0))
        return {"ok": True, "items": items}
    return _cached(("recent", n) + _plex_conn(cfg), RECENT_TTL, load)


# ------------------------------------------------------------------------------------------------ history
def parse_history(mc, accounts):
    out = []
    for m in (mc or {}).get("Metadata") or []:
        if not isinstance(m, dict):
            continue
        it = parse_item(m)
        it["viewed"] = _int(m.get("viewedAt"))
        aid = _int(m.get("accountID"))
        it["user"] = accounts.get(aid) or ("Account {}".format(aid) if aid is not None else "Unknown")
        out.append(it)
    out.sort(key=lambda i: -(i["viewed"] or 0))
    return out


def history(cfg, days=HISTORY_DAYS, now=None):
    """Plays in the last `days` days from Plex's own history (/status/sessions/history/all)."""
    if not _installed("plex"):
        return {"available": False, "reason": "not-installed"}
    if not _plex_conn(cfg)[1]:
        return {"available": False, "reason": "no_token"}
    now = int(time.time() if now is None else now)
    since = now - days * 86400

    def load():
        try:
            acc = {}
            try:
                for a in _plex_get(cfg, "/accounts").get("Account") or []:
                    if isinstance(a, dict) and _int(a.get("id")) is not None:
                        acc[_int(a["id"])] = str(a.get("name") or "")[:60] or None
            except (requests.RequestException, ValueError):
                pass
            mc = _plex_get(cfg, "/status/sessions/history/all", {"sort": "viewedAt:desc", "viewedAt>": since}, size=500)
        except PermissionError:
            return {"available": False, "reason": "unauthorized"}
        except (requests.RequestException, ValueError):
            return {"available": False, "reason": "unreachable"}
        plays = [p for p in parse_history(mc, acc) if (p["viewed"] or 0) >= since]
        users = {}
        for p in plays:
            users[p["user"]] = users.get(p["user"], 0) + 1
        return {"available": True, "since": since, "days": days, "plays": plays[:500], "count": len(plays),
                "users": sorted(({"user": u, "plays": n} for u, n in users.items()), key=lambda x: -x["plays"]),
                "t": int(time.time())}
    return _cached(("hist", days, since // 60) + _plex_conn(cfg), HISTORY_TTL, load)


# ------------------------------------------------------------------------------------------------ servers
def _probe(urls):
    """The first of urls whose /System/Info/Public answers: {"ok", "version", "name"}."""
    for u in urls:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")      # Jellyfin's local HTTPS has a self-signed certificate
                r = requests.get(u, timeout=2, verify=False, allow_redirects=False, headers={"Accept": "application/json"})
            if r.status_code == 200:
                j = r.json()
                if isinstance(j, dict):
                    return {"ok": True, "version": str(j.get("Version") or "")[:40] or None,
                            "product": str(j.get("ProductName") or "")[:60] or None}
        except (requests.RequestException, ValueError):
            continue
    return {"ok": False, "version": None, "product": None}


def servers(cfg, plex_state=None, install_dir=None):
    out = []
    if _installed("plex", install_dir):
        st = (plex_state or {}).get("status")
        def ident():
            try:
                return {"ok": True, "version": str(_plex_get(cfg, "/identity", timeout=2).get("version") or "")[:40] or None}
            except (requests.RequestException, ValueError, PermissionError):
                return {"ok": False, "version": None}
        idn = _cached(("plexid",) + _plex_conn(cfg), PROBE_TTL, ident)
        out.append({"id": "plex", "name": "Plex", "installed": True, "reachable": bool(idn["ok"] or st == "ok"),
                    "version": idn.get("version"), "connected": st == "ok", "state": st or "unknown"})
    for sid, name, default in (("jellyfin", "Jellyfin", ["https://127.0.0.1:8920/System/Info/Public",
                                                          "http://127.0.0.1:8096/System/Info/Public"]),
                               ("emby", "Emby", ["http://127.0.0.1:8096/emby/System/Info/Public"])):
        if not _installed(sid, install_dir):
            continue
        base = (cfg or {}).get(sid.upper() + "_URL")
        urls = [str(base).rstrip("/") + ("/emby" if sid == "emby" else "") + "/System/Info/Public"] if base else default
        pr = _cached(("probe", sid, tuple(urls)), PROBE_TTL, lambda: _probe(urls))
        if pr["ok"] and sid == "emby" and (pr.get("product") or "").lower().startswith("jellyfin"):
            pr = {"ok": False, "version": None}           # that port is Jellyfin's, not Emby's
        out.append({"id": sid, "name": name, "installed": True, "reachable": pr["ok"], "version": pr.get("version"),
                    "connected": False, "state": "no_key"})
    return out


# ------------------------------------------------------------------------------------------------ all of it
def stats(sessions):
    s = {"active": 0, "playing": 0, "paused": 0, "buffering": 0, "transcoding": 0, "hw": 0, "direct_play": 0,
         "direct_stream": 0, "bandwidth": 0, "lan": 0, "remote": 0}
    for x in sessions or []:
        s["active"] += 1
        s[x.get("state") if x.get("state") in ("playing", "paused", "buffering") else "playing"] += 1
        d = x.get("decision")
        if d == "transcode":
            s["transcoding"] += 1
            s["hw"] += 1 if x.get("hw") else 0
        elif d == "direct stream":
            s["direct_stream"] += 1
        else:
            s["direct_play"] += 1
        s["bandwidth"] += x.get("bandwidth") or 0
        s["lan" if x.get("location") == "LAN" else "remote"] += 1
    return s


def get(cfg):
    np = plex.now_playing(cfg)
    out = {"t": int(time.time()), "plex": np, "servers": servers(cfg, np),
           "stats": stats(np.get("sessions") if np.get("status") == "ok" else [])}
    if np.get("installed") and np.get("status") in ("ok",):
        out["libraries"] = libraries(cfg)
        out["recent"] = recently_added(cfg)
    return out

"""App Dashboard: every installed app in one table (state, version, address, what it uses), and the catalogue
of swizzin apps with the command that installs each.

Where the answers come from (nothing here needs root)
  status             the same check the Applications card uses (util.apps_status), plus one
                     `systemctl show` for every unit at once: failed or not, since when, restarts, its cgroup
  CPU and memory     the unit's own cgroup (/sys/fs/cgroup/<ControlGroup>/memory.current, cpu.stat; the v1
                     memory and cpuacct controllers on older systems). CPU is the change between two reads,
                     so the first look at a unit says "measuring"
  version / update   swizzin's update check (core/updates.py)
  24-hour uptime     the panel's own once-a-minute sampler (core/uptime.py)
  address            the app's nginx location (its profile) and the local port nginx passes it to
                     (/etc/nginx/apps/<app>.conf, or the per-user upstream in /etc/nginx/conf.d/<user>.<app>.conf)
  catalogue          /etc/swizzin/scripts/install/*.sh (or the list below when the panel can't read it) and
                     /install/.<app>.lock for what's installed
  quota              `sudo -n quota -wpu <user>` (the rule swizzin's quota setup already gives the panel)

Start, stop and restart stay on /apps/service (panel-systemctl): this module only reads.
"""
import os
import re
import subprocess as sp
import threading
import time

INSTALL_DIR = os.environ.get("SWZ_TEST_INSTALL", "/install")
SCRIPTS_DIR = os.environ.get("SWZ_TEST_SCRIPTS", "/etc/swizzin/scripts/install")
CGROUP_ROOT = os.environ.get("SWZ_TEST_CGROUP", "/sys/fs/cgroup")
NGINX_DIR = os.environ.get("SWZ_TEST_NGINX", "/etc/nginx")

NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
UNIT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9@._-]{0,100}$")
USER_RE = re.compile(r"^[a-z_][a-z0-9_.-]{0,31}$")

# ------------------------------------------------------------------------------------------------ categories
CATEGORIES = (
    ("media-servers", "Media servers"),
    ("media-management", "Media management"),
    ("download-clients", "Download clients"),
    ("indexers", "Indexers"),
    ("automation", "Automation"),
    ("files", "Files & sync"),
    ("chat", "Chat & IRC"),
    ("monitoring", "Monitoring"),
    ("system", "System"),
    ("utilities", "Utilities"),
)
CATEGORY_LABEL = dict(CATEGORIES)
DEFAULT_CATEGORY = "utilities"

# swizzin app name -> (category, display name, one line on what it is)
APPS = {
    "plex": ("media-servers", "Plex", "Media server: stream your movies, shows and music to any device"),
    "emby": ("media-servers", "Emby", "Media server with live TV and a web player"),
    "jellyfin": ("media-servers", "Jellyfin", "Free, open-source media server"),
    "airsonic": ("media-servers", "Airsonic", "Music streaming server"),
    "navidrome": ("media-servers", "Navidrome", "Music server compatible with Subsonic apps"),
    "subsonic": ("media-servers", "Subsonic", "Music streaming server"),
    "mango": ("media-servers", "Mango", "Manga and comics reader"),
    "calibre": ("media-servers", "Calibre", "E-book library manager (command line)"),
    "calibrecs": ("media-servers", "Calibre Content Server", "Serve your Calibre e-book library"),
    "calibreweb": ("media-servers", "Calibre Web", "Web reader and manager for a Calibre library"),
    "sonarr": ("media-management", "Sonarr", "Finds, downloads and organises TV shows"),
    "sonarrold": ("media-management", "Sonarr (v2)", "The older Sonarr, per user"),
    "radarr": ("media-management", "Radarr", "Finds, downloads and organises movies"),
    "lidarr": ("media-management", "Lidarr", "Finds, downloads and organises music"),
    "readarr": ("media-management", "Readarr", "Finds, downloads and organises books"),
    "bazarr": ("media-management", "Bazarr", "Subtitles for Sonarr and Radarr"),
    "medusa": ("media-management", "Medusa", "TV show manager"),
    "sickchill": ("media-management", "SickChill", "TV show manager"),
    "sickgear": ("media-management", "SickGear", "TV show manager"),
    "mylar": ("media-management", "Mylar", "Comic book manager"),
    "couchpotato": ("media-management", "CouchPotato", "Movie manager"),
    "headphones": ("media-management", "Headphones", "Music manager"),
    "ombi": ("media-management", "Ombi", "Lets your users request movies and shows"),
    "tautulli": ("media-management", "Tautulli", "Plex statistics and watch history"),
    "jfago": ("media-management", "jfa-go", "Invites and accounts for Jellyfin"),
    "qbittorrent": ("download-clients", "qBittorrent", "BitTorrent client"),
    "deluge": ("download-clients", "Deluge", "BitTorrent client"),
    "delugeweb": ("download-clients", "Deluge Web", "Deluge's web interface"),
    "rtorrent": ("download-clients", "rTorrent", "BitTorrent client (use with ruTorrent or Flood)"),
    "rutorrent": ("download-clients", "ruTorrent", "Web interface for rTorrent"),
    "flood": ("download-clients", "Flood", "Modern web interface for torrent clients"),
    "transmission": ("download-clients", "Transmission", "BitTorrent client"),
    "qui": ("download-clients", "qui", "Web interface for qBittorrent instances"),
    "nzbget": ("download-clients", "NZBGet", "Usenet downloader"),
    "sabnzbd": ("download-clients", "SABnzbd", "Usenet downloader"),
    "pyload": ("download-clients", "pyLoad", "Download manager for file hosts"),
    "rapidleech": ("download-clients", "Rapidleech", "Download from file hosts to the server"),
    "jackett": ("indexers", "Jackett", "Torrent indexer proxy for the *arr apps"),
    "prowlarr": ("indexers", "Prowlarr", "Indexer manager for the *arr apps"),
    "nzbhydra": ("indexers", "NZBHydra2", "Usenet indexer meta search"),
    "autobrr": ("automation", "autobrr", "Grabs releases from IRC announces into your clients"),
    "autodl": ("automation", "AutoDL irssi", "IRC announce downloader for rTorrent"),
    "filebrowser": ("files", "File Browser", "Manage files on the server from the browser"),
    "fbquantum": ("files", "FileBrowser Quantum", "File manager with sharing and search"),
    "nextcloud": ("files", "Nextcloud", "Your own cloud: files, calendar, contacts"),
    "syncthing": ("files", "Syncthing", "Sync folders between devices"),
    "btsync": ("files", "Resilio Sync", "Sync folders between devices"),
    "rclone": ("files", "rclone", "Copy and mount cloud storage"),
    "vsftpd": ("files", "vsftpd", "FTP server"),
    "lounge": ("chat", "The Lounge", "IRC client in the browser"),
    "znc": ("chat", "ZNC", "IRC bouncer"),
    "quassel": ("chat", "Quassel", "IRC core for Quassel clients"),
    "netdata": ("monitoring", "Netdata", "Real-time server monitoring"),
    "librespeed": ("monitoring", "LibreSpeed", "Speed test you host yourself"),
    "netronome": ("monitoring", "Netronome", "Network speed tests on a schedule"),
    "webmin": ("system", "Webmin", "Server administration in the browser"),
    "shellinabox": ("system", "Shell In A Box", "A terminal in the browser"),
    "x2go": ("system", "X2Go", "Remote desktop"),
    "wireguard": ("system", "WireGuard", "VPN"),
    "nginx": ("system", "nginx", "The web server in front of your apps"),
    "panel": ("system", "swizzin panel", "This dashboard"),
    "letsencrypt": ("system", "Let's Encrypt", "Free HTTPS certificates"),
    "quota": ("system", "Quota", "Disk quotas per user"),
    "ffmpeg": ("system", "FFmpeg", "Audio and video tools"),
    "duckdns": ("system", "Duck DNS", "Free dynamic DNS name"),
    "organizr": ("utilities", "Organizr", "One page for all your apps"),
    "xmrig": ("utilities", "XMRig", "Cryptocurrency miner"),
}


def category(name):
    """Category key of a swizzin app (unknown apps are Utilities)."""
    return APPS.get(str(name or "").lower(), (DEFAULT_CATEGORY,))[0]


def category_label(key):
    return CATEGORY_LABEL.get(key, CATEGORY_LABEL[DEFAULT_CATEGORY])


def pretty(name):
    return APPS[name][1] if name in APPS else str(name)


# ------------------------------------------------------------------------------------------------ systemd
SHOW_PROPS = ("Id", "LoadState", "ActiveState", "SubState", "UnitFileState", "Result", "NRestarts",
              "ActiveEnterTimestampMonotonic", "InactiveEnterTimestampMonotonic", "ControlGroup", "MainPID")


def unit_for(systemd, user):
    """'qbittorrent@' + user -> 'qbittorrent@user.service'; False / '' (a web app) -> None."""
    if not systemd or not isinstance(systemd, str):
        return None
    u = systemd + user if systemd.endswith("@") else systemd
    if not u.endswith(".service"):
        u += ".service"
    return u if UNIT_RE.match(u) else None


def parse_show(text):
    """`systemctl show -p ... a.service b.service` output -> {Id: {prop: value}} (blocks split by blank lines)."""
    out, cur = {}, {}
    for line in (text or "").splitlines() + [""]:
        line = line.strip()
        if not line:
            if cur.get("Id"):
                out[cur["Id"]] = cur
            cur = {}
            continue
        k, sep, v = line.partition("=")
        if sep:
            cur[k] = v
    return out


def systemd_show(units, timeout=6):
    units = [u for u in units if u and UNIT_RE.match(u)]
    if not units:
        return {}
    try:
        p = sp.run(["systemctl", "show", "--no-pager", "-p", ",".join(SHOW_PROPS), "--"] + units,
                   stdout=sp.PIPE, stderr=sp.DEVNULL, timeout=timeout, universal_newlines=True)
    except (OSError, sp.SubprocessError, sp.TimeoutExpired):
        return {}
    return parse_show(p.stdout)


def mono_to_unix(us, now=None, mono=None):
    """A systemd *TimestampMonotonic value (µs of CLOCK_MONOTONIC) as unix time; 0 / junk -> None."""
    try:
        us = int(us)
    except (TypeError, ValueError):
        return None
    if us <= 0:
        return None
    now = time.time() if now is None else now
    mono = time.monotonic() if mono is None else mono
    return int(now - (mono - us / 1e6))


# ------------------------------------------------------------------------------------------------ cgroups
def _read(path):
    try:
        with open(path) as f:
            return f.read()
    except (OSError, UnicodeDecodeError):
        return None


def _int(v):
    try:
        return int(str(v).strip())
    except (TypeError, ValueError):
        return None


def _stat_kv(text):
    out = {}
    for line in (text or "").splitlines():
        p = line.split()
        if len(p) == 2:
            v = _int(p[1])
            if v is not None:
                out[p[0]] = v
    return out


def cgroup_usage(cg, root=None):
    """What a systemd unit's cgroup uses now: {"mem", "cache", "cpu_usec", "tasks"} (None where unreadable).
    cg is the unit's ControlGroup (/system.slice/system-qbittorrent.slice/qbittorrent@bob.service).
    mem is the working set: memory.current minus inactive file cache (the part the kernel drops first),
    the way `docker stats` counts it; cache is the file cache charged to it (a torrent client's is large)."""
    root = root or CGROUP_ROOT
    out = {"mem": None, "cache": None, "cpu_usec": None, "tasks": None, "v": None}
    if not cg or not isinstance(cg, str) or not cg.startswith("/") or ".." in cg:
        return out
    v2 = root + cg
    cur = _int(_read(v2 + "/memory.current"))
    if cur is not None or os.path.exists(v2 + "/cgroup.procs") and os.path.exists(root + "/cgroup.controllers"):
        out["v"] = 2
        st = _stat_kv(_read(v2 + "/memory.stat"))
        if cur is not None:
            inactive = st.get("inactive_file", 0)
            out["mem"] = max(cur - inactive, 0)
            out["cache"] = st.get("file")
        out["cpu_usec"] = _stat_kv(_read(v2 + "/cpu.stat")).get("usage_usec")
        out["tasks"] = _int(_read(v2 + "/pids.current"))
        return out
    # cgroup v1 (and hybrid): one tree per controller
    mem = _int(_read(root + "/memory" + cg + "/memory.usage_in_bytes"))
    if mem is not None:
        st = _stat_kv(_read(root + "/memory" + cg + "/memory.stat"))
        out["mem"] = max(mem - st.get("total_inactive_file", st.get("inactive_file", 0)), 0)
        out["cache"] = st.get("total_cache", st.get("cache"))
        out["v"] = 1
    for d in ("cpu,cpuacct", "cpuacct", "cpuacct,cpu"):
        ns = _int(_read(root + "/" + d + cg + "/cpuacct.usage"))
        if ns is not None:
            out["cpu_usec"], out["v"] = ns // 1000, 1
            break
    out["tasks"] = _int(_read(root + "/pids" + cg + "/pids.current"))
    return out


_cpu_prev = {}      # unit -> (monotonic seconds, usage µs)
_cpu_lock = threading.Lock()


def cpu_percent(unit, usec, mono=None):
    """CPU used by a unit since the last read, in % of one core (100 = one core busy). None the first time,
    when the counter went backwards (the unit restarted) or the reads are too close together."""
    if usec is None:
        return None
    mono = time.monotonic() if mono is None else mono
    with _cpu_lock:
        prev = _cpu_prev.get(unit)
        _cpu_prev[unit] = (mono, usec)
        if len(_cpu_prev) > 500:
            _cpu_prev.clear()
    if not prev or mono - prev[0] < 0.5 or usec < prev[1]:
        return None
    return round(100.0 * (usec - prev[1]) / ((mono - prev[0]) * 1e6), 1)


# ------------------------------------------------------------------------------------------------ address
_PORT_RES = (
    re.compile(r"proxy_pass\s+https?://(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})"),
    re.compile(r"^\s*server\s+(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})", re.M),
)


def parse_nginx_port(text):
    """The local port an nginx app config passes requests to; 'socket' for a unix socket; None if neither."""
    if not text:
        return None
    for rx in _PORT_RES:
        m = rx.search(text)
        if m and 0 < int(m.group(1)) < 65536:
            return int(m.group(1))
    if re.search(r"(proxy_pass|server)\s+(https?://)?unix:", text):
        return "socket"
    return None


def app_address(name, url, user, nginx_dir=None):
    """{"url", "path", "port", "socket"} for an app: its nginx location (from the profile URL) and the port
    behind it, where the panel can tell."""
    nginx_dir = nginx_dir or NGINX_DIR
    out = {"url": url or None, "path": None, "port": None, "socket": False}
    m = re.match(r"^[a-z]+://[^/]*?(?::(\d{1,5}))?(/.*)?$", str(url or ""))
    if m:
        if m.group(1):
            out["port"] = int(m.group(1))          # a direct port (Plex :32400, ZNC, Resilio Sync)
        out["path"] = m.group(2) or None
    if out["port"] is None and NAME_RE.match(name or ""):
        port = parse_nginx_port(_read(os.path.join(nginx_dir, "apps", name + ".conf")))
        if port is None and user and USER_RE.match(user):
            port = parse_nginx_port(_read(os.path.join(nginx_dir, "conf.d", "{}.{}.conf".format(user, name))))
        if port == "socket":
            out["socket"] = True
        elif port:
            out["port"] = port
    return out


# ------------------------------------------------------------------------------------------------ rows
def state_of(st, show, systemd):
    """running | stopped | failed | web (no service: a page nginx serves) | unknown."""
    if not systemd:
        return "web"
    if st is None and not show:
        return "unknown"
    # the Applications card's own check (a process of that user), or systemd saying it's active
    if (st is not None and st.get("active")) or (show and show.get("ActiveState") in ("active", "reloading")):
        return "running"
    if show and (show.get("ActiveState") == "failed" or show.get("Result") not in (None, "", "success")
                 and show.get("ActiveState") != "active"):
        return "failed"
    return "stopped"


def _uptime_map(report):
    out = {}
    for a in (report or {}).get("apps") or []:
        if isinstance(a, dict) and a.get("name"):
            out[a["name"]] = {"pct": a.get("pct"), "hours": a.get("hours") or [], "now": a.get("now")}
    return out


def build_rows(pages, statuses, user, upd=None, uptime_report=None, show=None, usage=None, nginx_dir=None, now=None,
               mono=None):
    """One row per installed app the user can see. pages: util.generate_page_list; statuses: util.apps_status;
    upd: updates.status(); uptime_report: uptime.report(); show: systemd_show(); usage: unit -> cgroup_usage()."""
    st_map = {s.get("name"): s for s in (statuses or []) if isinstance(s, dict)}
    upd_apps = ((upd or {}).get("apps") or {}) if isinstance(upd, dict) else {}
    up = _uptime_map(uptime_report)
    show = show or {}
    usage = usage or {}
    rows = []
    for p in pages or []:
        name = p.get("name")
        if not name:
            continue
        unit = unit_for(p.get("systemd"), user)
        sh = show.get(unit) if unit else None
        st = st_map.get(name)
        cat = category(name)
        row = {"name": name, "pretty": p.get("pretty_name") or pretty(name), "img": p.get("img") or name,
               "category": cat, "category_label": category_label(cat), "unit": unit,
               "state": state_of(st, sh, p.get("systemd")), "enabled": bool(st and st.get("enabled")),
               "controllable": bool(unit and st is not None)}
        row.update(app_address(name, p.get("url"), user, nginx_dir))
        u = upd_apps.get(name) if isinstance(upd_apps.get(name), dict) else None
        if u:
            row["version"] = u.get("installed")
            row["latest"] = u.get("latest")
            # waiting = what the Updates page counts: a held app keeps its version until it is released
            row["update"] = bool(u.get("available")) and not u.get("hidden") and not u.get("held")
            row["update_action"] = u.get("action")
            row["held"] = u.get("held")
            row["job"] = (u.get("job") or {}).get("state") if isinstance(u.get("job"), dict) else None
            row["checked"] = u.get("checked")
        else:
            row.update(version=None, latest=None, update=False, update_action=None, held=None, job=None, checked=None)
        if sh:
            active = sh.get("ActiveState") == "active"
            row["since"] = mono_to_unix(sh.get("ActiveEnterTimestampMonotonic" if active else
                                               "InactiveEnterTimestampMonotonic"), now, mono)
            row["restarts"] = _int(sh.get("NRestarts"))
            row["sub"] = sh.get("SubState") or None
            row["cgroup"] = sh.get("ControlGroup") or None
        else:
            row.update(since=None, restarts=None, sub=None, cgroup=None)
        us = usage.get(unit) if unit else None
        row["mem"] = us.get("mem") if us else None
        row["cache"] = us.get("cache") if us else None
        row["tasks"] = us.get("tasks") if us else None
        row["cpu"] = us.get("cpu") if us else None
        row["measured"] = bool(us and (us.get("mem") is not None or us.get("cpu_usec") is not None))
        row["uptime"] = up.get(name)
        rows.append(row)
    return rows


# ------------------------------------------------------------------------------------------------ query
FILTERS = ("all", "running", "stopped", "updates")
SORTS = ("name", "status", "category", "version", "cpu", "mem", "uptime")
UP_WARN = 99.0            # an app up less than this share of the last 24 hours is flagged
STATE_ORDER = {"failed": 0, "stopped": 1, "unknown": 2, "running": 3, "web": 4}


def _matches(row, flt):
    if flt == "running":
        return row["state"] == "running"
    if flt == "stopped":
        return row["state"] in ("stopped", "failed")
    if flt == "updates":
        return bool(row.get("update"))
    return True


def _vkey(v):
    return tuple(int(x) for x in re.findall(r"\d+", str(v or ""))[:4]) or (-1,)


def up_pct(row):
    """The app's share of the last 24 hours it was running (None: no samples, or nothing to check)."""
    u = row.get("uptime")
    return u.get("pct") if isinstance(u, dict) else None


def query(rows, flt="all", q="", sort="name", desc=False, page=1, per=10):
    """Filter (All / Running / Stopped incl. failed / Updates), search (name, category, port, path), sort, page.
    Counts are for the search, per filter, so the tabs say what each would show."""
    flt = flt if flt in FILTERS else "all"
    sort = sort if sort in SORTS else "name"
    try:
        per = int(per)
    except (TypeError, ValueError):
        per = 10
    per = per if per in (10, 25, 50) else 10
    try:
        page = max(1, int(page))
    except (TypeError, ValueError):
        page = 1
    q = str(q or "").strip().lower()[:60]

    def hit(r):
        if not q:
            return True
        hay = " ".join(str(x) for x in (r["name"], r["pretty"], r["category_label"], r.get("port") or "",
                                        r.get("path") or "", r.get("unit") or "")).lower()
        return q in hay
    found = [r for r in rows if hit(r)]
    counts = {f: sum(1 for r in found if _matches(r, f)) for f in FILTERS}
    counts["failed"] = sum(1 for r in found if r["state"] == "failed")
    sel = [r for r in found if _matches(r, flt)]
    keys = {
        "name": lambda r: r["pretty"].lower(),
        "status": lambda r: (STATE_ORDER.get(r["state"], 9), r["pretty"].lower()),
        "category": lambda r: (r["category_label"], r["pretty"].lower()),
        "version": lambda r: (not r.get("update"), _vkey(r.get("version")), r["pretty"].lower()),
        "cpu": lambda r: (r.get("cpu") is None, -(r.get("cpu") or 0) if not desc else (r.get("cpu") or 0)),
        "mem": lambda r: (r.get("mem") is None, -(r.get("mem") or 0) if not desc else (r.get("mem") or 0)),
        "uptime": lambda r: (up_pct(r) is None, (up_pct(r) or 0) if not desc else -(up_pct(r) or 0), r["pretty"].lower()),
    }
    if sort in ("cpu", "mem", "uptime"):
        # cpu/mem: biggest first by default; uptime: least up first (the apps that went down); "desc" flips;
        # unmeasured always last
        sel.sort(key=keys[sort])
    else:
        sel.sort(key=keys[sort], reverse=bool(desc))
    pages = max(1, (len(sel) + per - 1) // per)
    page = min(page, pages)
    return {"rows": sel[(page - 1) * per:page * per], "total": len(sel), "page": page, "pages": pages, "per": per,
            "filter": flt, "sort": sort, "desc": bool(desc), "q": q, "counts": counts, "all": len(rows)}


# ------------------------------------------------------------------------------------------------ quota
def parse_quota(text):
    """`quota -wpu <user>` -> {"fs", "used", "soft", "hard", "over"} in bytes (blocks are KiB); None without one."""
    for line in (text or "").splitlines():
        p = line.split()
        if len(p) >= 4 and (p[0].startswith("/") or ":" in p[0]) and re.match(r"^\d+\*?$", p[1]):
            used, soft, hard = int(p[1].rstrip("*")), _int(p[2]), _int(p[3])
            if soft is None or hard is None:
                continue
            limit = soft or hard
            if not limit:
                return None
            return {"fs": p[0], "used": used * 1024, "soft": soft * 1024, "hard": hard * 1024,
                    "total": limit * 1024, "over": p[1].endswith("*")}
    return None


_quota_cache = {"t": 0.0, "key": None, "data": None}


def quotas(users, install_dir=None, ttl=60, runner=None):
    """Disk quota of each panel user, when swizzin's quota is installed. {"enabled": False} otherwise."""
    install_dir = install_dir or INSTALL_DIR
    if not os.path.exists(os.path.join(install_dir, ".quota.lock")):
        return {"enabled": False}
    users = sorted(u for u in (users or []) if isinstance(u, str) and USER_RE.match(u))[:60]
    key = tuple(users)
    now = time.time()
    if _quota_cache["data"] is not None and _quota_cache["key"] == key and now - _quota_cache["t"] < ttl:
        return _quota_cache["data"]
    run = runner or _run_quota
    out = []
    for u in users:
        q = parse_quota(run(u))
        out.append(dict(q, user=u) if q else {"user": u, "total": None})
    data = {"enabled": True, "users": out, "t": int(now)}
    _quota_cache.update(t=now, key=key, data=data)
    return data


def _run_quota(user):
    try:
        p = sp.run(["sudo", "-n", "quota", "-wpu", user], stdout=sp.PIPE, stderr=sp.DEVNULL, timeout=5,
                   universal_newlines=True)
        return p.stdout
    except (OSError, sp.SubprocessError, sp.TimeoutExpired):
        return ""


# ------------------------------------------------------------------------------------------------ overview
_ov_cache = {"t": 0.0, "key": None, "rows": None}
_ov_lock = threading.Lock()
TTL = 4


def invalidate():
    """An app was installed, removed or got its settings back: the next answer reads everything again."""
    with _ov_lock:
        _ov_cache.update(t=0.0, rows=None)


def overview(cfg, user, host, pages_fn, status_fn, upd_fn=None, uptime_fn=None, show_fn=None, usage_fn=None,
             now=None):
    """Every installed app's row (cached a few seconds: search and paging re-use it)."""
    key = (user, host)
    t = time.time()
    with _ov_lock:
        if _ov_cache["rows"] is not None and _ov_cache["key"] == key and t - _ov_cache["t"] < TTL:
            return _ov_cache["rows"]
    pages = pages_fn() or []
    try:
        statuses = status_fn()
    except Exception:
        statuses = None
    try:
        upd = upd_fn() if upd_fn else None
    except Exception:
        upd = None
    try:
        up = uptime_fn([p["name"] for p in pages]) if uptime_fn else None
    except Exception:
        up = None
    units = [unit_for(p.get("systemd"), user) for p in pages]
    show = (show_fn or systemd_show)([u for u in units if u])
    mono = time.monotonic()
    usage = {}
    for u in units:
        if not u:
            continue
        cg = (show.get(u) or {}).get("ControlGroup")
        if not cg:
            continue
        us = (usage_fn or cgroup_usage)(cg)
        us["cpu"] = cpu_percent(u, us.get("cpu_usec"), mono) if show.get(u, {}).get("ActiveState") == "active" else None
        usage[u] = us
    rows = build_rows(pages, statuses, user, upd, up, show, usage, now=now)
    with _ov_lock:
        _ov_cache.update(t=t, key=key, rows=rows)
    return rows


def summary(rows):
    """Counts for the header and the Downloads card."""
    out = {"installed": len(rows), "running": 0, "stopped": 0, "failed": 0, "web": 0, "updates": 0,
           "below99": 0, "download_clients": []}
    for r in rows:
        out[r["state"]] = out.get(r["state"], 0) + 1
        out["updates"] += 1 if r.get("update") else 0
        pct = up_pct(r)
        out["below99"] += 1 if pct is not None and pct < UP_WARN else 0
        if r["category"] == "download-clients":
            out["download_clients"].append({"name": r["name"], "pretty": r["pretty"], "state": r["state"],
                                            "url": r.get("url"), "img": r.get("img")})
    return out


# ------------------------------------------------------------------------------------------------ catalogue
def with_icons(items, icon_dir, key="img"):
    """Mark which items have a picture in static/img/apps (the page shows a letter for the rest, without
    asking the server for a file that isn't there)."""
    try:
        have = {n[:-4] for n in os.listdir(icon_dir) if n.endswith(".png")}
    except OSError:
        have = set()
    for it in items:
        it["icon"] = str(it.get(key) or it.get("name")) in have
    return items


def catalogue(install_dir=None, scripts_dir=None, urls=None):
    """Every app swizzin can install: installed (a /install/.<app>.lock) or available, with its category and
    the exact command (installs run as root from a shell; the panel never runs them). urls: name -> link
    for installed apps the user can open."""
    install_dir = install_dir or INSTALL_DIR
    scripts_dir = scripts_dir or SCRIPTS_DIR
    urls = urls or {}
    source = "scripts"
    try:
        names = {n[:-3] for n in os.listdir(scripts_dir) if n.endswith(".sh") and NAME_RE.match(n[:-3])}
    except OSError:
        names = set()
    if not names:
        source = "builtin"
        names = set(APPS) - {"sonarrold", "delugeweb", "autodl"}
    try:
        locks = {n[1:-5] for n in os.listdir(install_dir) if n.startswith(".") and n.endswith(".lock")
                 and NAME_RE.match(n[1:-5])}
    except OSError:
        locks = set()
    out = []
    for n in sorted(names | (locks & set(APPS))):
        cat = category(n)
        inst = n in locks
        out.append({"name": n, "pretty": pretty(n), "category": cat, "category_label": category_label(cat),
                    "desc": APPS[n][2] if n in APPS else "", "installed": inst,
                    "command": None if inst else "sudo box install " + n,
                    "remove": "sudo box remove " + n if inst else None, "url": urls.get(n) if inst else None})
    out.sort(key=lambda a: (a["pretty"].lower(), a["name"]))
    cats = []
    for k, label in CATEGORIES:
        n = sum(1 for a in out if a["category"] == k)
        if n:
            cats.append({"key": k, "label": label, "count": n})
    return {"source": source, "apps": out, "installed": sum(1 for a in out if a["installed"]),
            "available": sum(1 for a in out if not a["installed"]), "categories": cats}

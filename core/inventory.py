"""Diagnostics, Inventory tab: the operating system and the versions of the core software on the server.

Each program is asked for its version the way it answers without root (`nginx -v`, `php -v`, ...), with a
3-second limit, several at a time. A program that isn't on the PATH (plus the sbin folders, where nginx
lives) is "not installed"; one that is there but doesn't answer in time or in a known way shows "installed"
without a number. The answer is kept 10 minutes; Refresh asks again (at most every 10 s).
"""
import os
import platform
import re
import shutil
import subprocess as sp
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from core import hardware as hw

CACHE_S = 600
EXTRA_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
_lock = threading.Lock()
_cache = {"t": 0, "data": None}

# key, label, commands to try (first one found on the PATH), version pattern, what it is
TOOLS = (
    ("nginx", "nginx", [["nginx", "-v"]], r"nginx/(\S+)", "The web server in front of the panel and every app."),
    ("php", "PHP", [["php", "-v"]], r"^PHP (\d+\.\d+\.\d+\S*)", "Runs ruTorrent, Organizr and other PHP apps (php-fpm)."),
    ("python3", "Python 3", [["python3", "--version"]], r"Python (\S+)", "The system Python. The panel itself runs in its own virtual environment."),
    ("sqlite3", "sqlite3", [["sqlite3", "--version"]], r"^(\d+\.\d+(?:\.\d+)*)", "Command-line tool for the SQLite databases most apps keep."),
    ("fail2ban", "fail2ban", [["fail2ban-client", "--version"], ["fail2ban-server", "--version"]], r"v?(\d+\.\d+(?:\.\d+)*)",
     "Blocks addresses that keep failing to log in."),
    ("vnstat", "vnStat", [["vnstat", "--version"]], r"vnStat (\S+)", "Counts the data the server sends and receives."),
    ("smartctl", "smartmontools", [["smartctl", "--version"]], r"smartctl (\d+\.\d+)", "Reads the drives' SMART health."),
    ("ffmpeg", "FFmpeg", [["ffmpeg", "-version"]], r"ffmpeg version (\S+)", "Converts audio and video; used by media apps."),
    ("mediainfo", "MediaInfo", [["mediainfo", "--version"]], r"v(\d+(?:\.\d+)+)", "Reads media files' details."),
    ("mono", "Mono", [["mono", "--version"]], r"version (\d+(?:\.\d+)+)", "The .NET runtime older apps (Jackett, Sonarr v3) need."),
    ("dotnet", ".NET", [["dotnet", "--list-runtimes"]], r"Microsoft\.NETCore\.App (\d+(?:\.\d+)+)", "The shared .NET runtime, if installed system-wide."),
    ("java", "Java", [["java", "-version"]], r'version "([^"]+)"', "Needed by a few apps (Ubooquity, Airsonic)."),
    ("node", "Node.js", [["node", "--version"]], r"v(\d+(?:\.\d+)+)", "JavaScript runtime used by some apps (The Lounge, Flood)."),
    ("docker", "Docker", [["docker", "--version"]], r"version (\d+(?:\.\d+)+)", "Container engine."),
    ("redis", "Redis", [["redis-server", "--version"]], r"v=(\d+(?:\.\d+)+)", "In-memory database some apps use."),
    ("mariadb", "MariaDB / MySQL", [["mariadb", "--version"], ["mysql", "--version"]], r"(\d+\.\d+\.\d+)(?:-MariaDB)?", "Database server (Nextcloud)."),
    ("rclone", "rclone", [["rclone", "version"]], r"rclone v(\S+)", "Syncs and mounts cloud storage."),
    ("wireguard", "WireGuard tools", [["wg", "--version"]], r"v(\d+(?:\.\d+)+)", "VPN tunnels."),
    ("openssl", "OpenSSL", [["openssl", "version"]], r"OpenSSL (\S+)", "The TLS library behind https."),
    ("openssh", "OpenSSH", [["ssh", "-V"]], r"OpenSSH_(\d[0-9.p]*)", "Remote login."),
    ("git", "git", [["git", "--version"]], r"git version (\S+)", "Used by box update to fetch swizzin."),
    ("curl", "curl", [["curl", "--version"]], r"^curl (\S+)", "Downloads used by the installers."),
    ("systemd", "systemd", [["systemctl", "--version"]], r"^systemd (\d+)", "Starts and watches every service."),
    ("sudo", "sudo", [["sudo", "-V"]], r"^Sudo version (\S+)", "How the panel asks for the few root actions it may do."),
    ("quota", "quota tools", [["quota", "-V"]], r"version (\d+(?:\.\d+)+)", "Disk quotas per user (shared servers)."),
    ("mdadm", "mdadm", [["mdadm", "--version"]], r"v(\d+(?:\.\d+)+)", "Software RAID."),
    ("zfs", "ZFS", [["zfs", "version"]], r"zfs-(\d+(?:\.\d+)+)", "ZFS pools."),
)


def parse(pattern, text):
    """The first capture of pattern in the program's output (stdout + stderr), or None."""
    m = re.search(pattern, text or "", re.M)
    return m.group(1).strip() if m else None


def _search_path(path=None):
    base = path if path is not None else os.environ.get("PATH", "")
    if path is not None:
        return base
    seen, out = set(), []
    for p in (base + ":" + EXTRA_PATH).split(":"):
        if p and p not in seen:
            seen.add(p)
            out.append(p)
    return ":".join(out)


def probe(tool, path=None, timeout=3):
    """{key, label, installed, version, path, info} for one TOOLS entry."""
    key, label, cmds, pattern, info = tool
    search = _search_path(path)
    out = {"key": key, "label": label, "installed": False, "version": None, "path": None, "info": info}
    for cmd in cmds:
        exe = shutil.which(cmd[0], path=search)
        if not exe:
            continue
        out["installed"], out["path"] = True, exe
        try:
            p = sp.run([exe] + cmd[1:], stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.STDOUT, timeout=timeout,
                       universal_newlines=True, env=dict(os.environ, LC_ALL="C", LANG="C", PATH=search))
            out["version"] = parse(pattern, p.stdout)
        except (OSError, sp.SubprocessError, sp.TimeoutExpired, ValueError):
            pass
        break
    return out


def os_info():
    s = {}
    try:
        s = hw.static_info()
    except Exception:
        pass
    pretty, version_id = s.get("os"), None
    for line in (hw._read("/etc/os-release", "") or "").splitlines():
        if line.startswith("VERSION_ID="):
            version_id = line.split("=", 1)[1].strip('"')
    return {"os": pretty or platform.system(), "os_version": version_id, "kernel": platform.release(),
            "arch": platform.machine(), "hostname": s.get("hostname")}


def collect(path=None, tools=TOOLS, timeout=3):
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=6) as ex:
        items = list(ex.map(lambda t: probe(t, path, timeout), tools))
    data = os_info()
    data.update({"t": int(time.time()), "took": round(time.time() - t0, 2), "items": items,
                 "installed": sum(1 for i in items if i["installed"]), "total": len(items)})
    return data


def get(fresh=False, path=None):
    now = time.time()
    with _lock:
        d, age = _cache["data"], now - _cache["t"]
        if d is not None and (age < CACHE_S and not (fresh and age >= 10)):
            return d
    data = collect(path)
    with _lock:
        _cache.update(t=now, data=data)
    return data

"""The log viewer: logs the panel's own user can read, by name only.

A request names a log ("apt-upgrade", "upgrade-sonarr", ...); the name is looked up in the list built here
from fixed paths and a listing of /var/lib/swizzin/upgrades, so a request can never point at another file
(no paths, no "..", no symlinks out of those folders). Reading is from the end (the last `tail` lines, at
most 256 KiB), and follow mode asks for what was added after an offset: a file that got shorter was
rotated or restarted, and the answer starts over from its tail.
"""
import glob
import os
import re

from core import diag

UPGRADES_DIR = os.environ.get("SWZ_TEST_UPGRADES", "/var/lib/swizzin/upgrades")
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,48}$")
MAX_BYTES = 256 * 1024
MAX_TAIL = 2000
_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\(B|\r")

FIXED = (
    # name, title, what it is, config key, default path
    ("apt-upgrade", "System packages upgrade", "Output of the last apt-get upgrade started from the panel.",
     "APT_LOG_FILE", "/var/lib/swizzin/apt-upgrade.log"),
    ("apt-history", "APT history", "Every apt install, upgrade and removal on the server (/var/log/apt/history.log).",
     "APT_HISTORY_FILE", "/var/log/apt/history.log"),
    ("dpkg", "dpkg", "Package-level changes dpkg made (/var/log/dpkg.log).", "DPKG_LOG_FILE", "/var/log/dpkg.log"),
    ("panel-auth", "Panel failed logins", "Wrong panel passwords by address, the file fail2ban's swizzin-panel jail reads.",
     "AUTH_LOG", "/var/log/swizzin-panel/auth.log"),
)


def catalog(cfg=None):
    """{name: {name, title, info, group, path (None for the panel's own log)}}"""
    cfg = cfg or {}
    out = {"panel": {"name": "panel", "title": "Panel", "group": "Panel", "path": None,
                     "info": "Warnings and errors the panel logged since it started (kept in memory, newest 500)."}}
    for name, title, info, key, default in FIXED:
        out[name] = {"name": name, "title": title, "info": info, "group": "Panel" if name == "panel-auth" else "System",
                     "path": cfg.get(key) or default}
    updir = cfg.get("UPGRADES_DIR") or UPGRADES_DIR
    for p in sorted(glob.glob(os.path.join(updir, "*.log"))):
        app = os.path.basename(p)[:-4]
        if not re.match(r"^[a-z0-9_-]{1,40}$", app) or os.path.islink(p):
            continue
        out["upgrade-" + app] = {"name": "upgrade-" + app, "title": "{} upgrade".format(app.capitalize()), "group": "App upgrades",
                                 "path": p, "info": "Output of the last panel upgrade or rollback of {}.".format(app)}
    return out


def available(cfg=None):
    out = []
    for e in catalog(cfg).values():
        d = {k: e[k] for k in ("name", "title", "info", "group")}
        if e["path"] is None:
            d.update(exists=True, readable=True, size=None, mtime=None)
        else:
            try:
                st = os.stat(e["path"])
                d.update(exists=True, size=st.st_size, mtime=int(st.st_mtime), readable=os.access(e["path"], os.R_OK))
            except OSError:
                d.update(exists=False, size=None, mtime=None, readable=False)
        out.append(d)
    return out


def _tail_lines(text, n):
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    return lines[-n:]


def read(cfg, name, tail=200, offset=None):
    """{name, title, lines, offset, size, mtime, reset, truncated} or {"error"} for an unknown / unreadable log."""
    if not isinstance(name, str) or not NAME_RE.match(name):
        return {"error": "Unknown log"}
    e = catalog(cfg).get(name)
    if not e:
        return {"error": "Unknown log"}
    try:
        tail = max(1, min(MAX_TAIL, int(tail)))
    except (TypeError, ValueError):
        tail = 200
    base = {"name": name, "title": e["title"], "info": e["info"]}
    if e["path"] is None:                               # the panel's own log: a ring buffer, offset = sequence
        seq, lines = diag.ring_since(None if offset is None else _int(offset))
        base.update(lines=lines[-tail:], offset=seq, size=None, mtime=None, reset=offset is None, truncated=False)
        return base
    try:
        with open(e["path"], "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            off = _int(offset)
            reset = off is None or off > size
            if not reset:
                f.seek(off)
                chunk = f.read(MAX_BYTES)
                cut = chunk.rfind(b"\n")                   # only whole lines; the rest comes next time
                if cut < 0 and len(chunk) < MAX_BYTES:
                    base.update(lines=[], offset=off, size=size, reset=False, truncated=False)
                else:
                    chunk = chunk[:cut + 1] if cut >= 0 else chunk
                    text = chunk.decode("utf-8", "replace")
                    base.update(lines=_tail_lines(_ANSI.sub("", text), tail), offset=off + len(chunk),
                                size=size, reset=False, truncated=len(chunk) >= MAX_BYTES)
            else:
                f.seek(max(0, size - MAX_BYTES))
                text = f.read().decode("utf-8", "replace")
                if size > MAX_BYTES:
                    text = text.split("\n", 1)[-1]
                base.update(lines=_tail_lines(_ANSI.sub("", text), tail), offset=size, size=size, reset=True,
                            truncated=size > MAX_BYTES)
            base["mtime"] = int(os.fstat(f.fileno()).st_mtime)
    except OSError as ex:
        if not os.path.exists(e["path"]):
            return dict(base, error="This log doesn't exist yet", missing=True)
        return dict(base, error="The panel can't read this log ({})".format(ex.strerror or "permission denied"))
    return base


def _int(v):
    try:
        v = int(v)
        return v if v >= 0 else None
    except (TypeError, ValueError):
        return None

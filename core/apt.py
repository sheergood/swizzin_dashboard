"""System packages (APT) on the Updates page: what can be upgraded, refreshing the list, upgrading.

Root work goes through swizzin's helper, `sudo -n /etc/swizzin/scripts/panel-apt` (the only package
commands the panel may run as root; `box update` adds the sudo rule once the installed panel mentions it):

  panel-apt list                 JSON [{"name","from","to","origin","arch","security"}]
  panel-apt refresh              apt-get update: up to 10 minutes, so it runs in a background thread here and
                                 the page polls GET /api/apt for its state
  panel-apt upgrade --by USER    starts `apt-get upgrade` (never dist-upgrade, never removes a package) as
                                 the transient unit swizzin-apt-upgrade; progress in apt-upgrade.json and its
                                 output in apt-upgrade.log under /var/lib/swizzin (root:swizzin 0640)

Before `box update` has added the rule, the list is still read with `apt list --upgradable` as the panel's
own user (no root needed for that), and the buttons say what to do. A state file that says "running" from
an earlier boot (its "boot" differs from /proc/sys/kernel/random/boot_id) was cut off by a restart and is
shown as interrupted.
"""
import glob
import json
import os
import re
import subprocess as sp
import threading
import time

from core import audit
from core import sudo

APT_HELPER = "/etc/swizzin/scripts/panel-apt"
STATE_FILE = os.environ.get("SWZ_TEST_APT_STATE", "/var/lib/swizzin/apt-upgrade.json")
LOG_FILE = os.environ.get("SWZ_TEST_APT_LOG", "/var/lib/swizzin/apt-upgrade.log")
BOOT_ID = "/proc/sys/kernel/random/boot_id"
REBOOT_FILE = "/var/run/reboot-required"
LISTS_DIR = "/var/lib/apt/lists"
DPKG_STATUS = "/var/lib/dpkg/status"
LIST_CACHE_S = 600
USER_RE = re.compile(r"^[a-z_][a-z0-9_.-]{0,31}$")
_LINE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9+.:_-]*)/(\S+)\s+(\S+)\s+(\S+)\s+\[upgradable from:\s*([^\]\s]+)\s*\]")

_lock = threading.Lock()
_list = {"t": 0, "key": None, "data": None, "error": None, "via": None}
_refresh = {"state": None, "started": None, "finished": None, "message": None, "by": None}


def _cmd(cfg):
    return sudo.command(cfg, "APT_CMD", APT_HELPER)


def _p(cfg, key, default):
    return (cfg or {}).get(key) or default


# --------------------------------------------------------------------------- parsing
def parse_list(text):
    """`apt list --upgradable` output -> the helper's JSON shape."""
    out = []
    for ln in (text or "").splitlines():
        m = _LINE.match(ln.strip())
        if not m:
            continue
        name, suites, new, arch, old = m.groups()
        out.append({"name": name, "from": old, "to": new, "origin": suites, "arch": arch,
                    "security": any("security" in s for s in suites.split(","))})
    return out


def clean_list(data):
    """The helper's JSON, checked: a list of packages with string fields, sorted (security first)."""
    if not isinstance(data, list):
        return None
    out = []
    for p in data:
        if not isinstance(p, dict) or not isinstance(p.get("name"), str):
            continue
        out.append({"name": p["name"][:100], "from": str(p.get("from") or "")[:80], "to": str(p.get("to") or "")[:80],
                    "origin": str(p.get("origin") or "")[:120], "arch": str(p.get("arch") or "")[:20],
                    "security": p.get("security") is True})
    out.sort(key=lambda p: (not p["security"], p["name"]))
    return out


def _read(path):
    try:
        with open(path) as f:
            return f.read()
    except (OSError, UnicodeDecodeError):
        return None


def read_state(path=None, boot_id=None, active=None):
    """The upgrade job's state file, normalised; None when there has never been one.
    boot_id: this boot's id (read when None); active: whether swizzin-apt-upgrade is running (None = unknown)."""
    raw = _read(path or STATE_FILE)
    if raw is None:
        return None
    try:
        st = json.loads(raw)
    except ValueError:
        return {"state": "unknown", "message": "The upgrade's state file couldn't be read"}
    if not isinstance(st, dict) or st.get("state") not in ("running", "done", "failed"):
        return {"state": "unknown", "message": "The upgrade's state file couldn't be read"}
    out = {k: st.get(k) for k in ("state", "started", "finished", "packages", "message", "by", "reboot_required")}
    for k in ("started", "finished", "packages"):
        if not isinstance(out[k], (int, float)) or isinstance(out[k], bool):
            out[k] = None
    out["message"] = str(out["message"])[:300] if out["message"] else None
    out["by"] = out["by"] if isinstance(out["by"], str) and USER_RE.match(out["by"]) else None
    out["reboot_required"] = out["reboot_required"] is True
    if out["state"] == "running":
        boot = boot_id if boot_id is not None else (_read(BOOT_ID) or "").strip()
        if st.get("boot") and boot and st.get("boot") != boot:
            out.update(state="interrupted", stale=True,
                       message="The server restarted while this upgrade was running. Run it again to finish; "
                               "apt picks up where it stopped.")
        elif active is False and out["started"] and time.time() - out["started"] > 120:
            out.update(state="interrupted", stale=True,
                       message="The upgrade job stopped without saying how it went. Check the log below.")
    return out


def _unit_active():
    try:
        return sp.run(["systemctl", "is-active", "-q", "swizzin-apt-upgrade.service"], stdout=sp.DEVNULL,
                      stderr=sp.DEVNULL, timeout=5).returncode == 0
    except (OSError, sp.SubprocessError, sp.TimeoutExpired):
        return None


def reboot_required(path=None):
    p = path or REBOOT_FILE
    if not os.path.exists(p):
        return None
    pkgs = [x.strip() for x in (_read(p + ".pkgs") or "").splitlines() if x.strip()]
    return {"since": int(os.path.getmtime(p)), "packages": sorted(set(pkgs))[:50]}


def last_refresh(lists=None):
    """When the package lists were last downloaded (newest Release file)."""
    newest = None
    for f in glob.glob(os.path.join(lists or LISTS_DIR, "*Release")):
        try:
            m = os.path.getmtime(f)
        except OSError:
            continue
        newest = m if newest is None else max(newest, m)
    return int(newest) if newest else None


# --------------------------------------------------------------------------- the list
def _list_key(cfg):
    out = []
    for p in (_p(cfg, "APT_LISTS_DIR", LISTS_DIR), DPKG_STATUS):
        try:
            out.append(os.path.getmtime(p))
        except OSError:
            out.append(0)
    return tuple(out)


def packages(cfg, fresh=False):
    """(list or None, error or None, via): from the helper, else `apt list --upgradable` unprivileged."""
    key = _list_key(cfg)
    now = time.time()
    with _lock:
        if _list["data"] is not None and not fresh and _list["key"] == key and now - _list["t"] < LIST_CACHE_S:
            return _list["data"], _list["error"], _list["via"]
    data, err, via = None, None, "helper"
    rc, out, e = sudo.run(_cmd(cfg), ["list"], timeout=90)
    if rc == 0:
        try:
            data = clean_list(json.loads(out))
        except ValueError:
            data = None
        if data is None:
            err = "The package list from the server couldn't be read"
    elif sudo.refused(rc, e) and not (cfg or {}).get("APT_CMD"):
        via = "apt"
        try:
            p = sp.run(["apt", "list", "--upgradable"], stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.DEVNULL,
                       universal_newlines=True, timeout=90, env=dict(os.environ, LC_ALL="C", LANG="C"))
            data = clean_list(parse_list(p.stdout)) if p.returncode == 0 else None
            if data is None:
                err = "apt couldn't list the upgradable packages"
        except (OSError, sp.SubprocessError, sp.TimeoutExpired):
            err = "apt isn't available on this server"
    else:
        err = sudo.message(rc, e, "Listing the packages")
    with _lock:
        _list.update(t=now, key=key, data=data, error=err, via=via)
    return data, err, via


# --------------------------------------------------------------------------- actions
def _refresh_job(cfg, user):
    rc, out, err = sudo.run(_cmd(cfg), ["refresh"], timeout=660)
    ok = rc == 0
    msg = "Package lists refreshed" if ok else sudo.message(rc, err, "Refreshing the package lists")
    with _lock:
        _refresh.update(state="done" if ok else "failed", finished=int(time.time()), message=msg)
        _list["t"] = 0
    audit.record(user, "apt.refresh", "package lists", "ok" if ok else ("refused" if sudo.refused(rc, err) else "failed"),
                 None if ok else msg)
    if ok:
        packages(cfg, fresh=True)


def refresh(cfg, user, start_thread=None):
    """Start `panel-apt refresh` in the background. (ok, message)."""
    with _lock:
        if _refresh["state"] == "running":
            return False, "The package lists are already being refreshed"
        _refresh.update(state="running", started=int(time.time()), finished=None, message="Refreshing the package lists",
                        by=user)
    (start_thread or (lambda fn, *a: threading.Thread(target=fn, args=a, daemon=True).start()))(_refresh_job, cfg, user)
    return True, "Refreshing the package lists; this can take a few minutes"


def upgrade(cfg, user, expect=None):
    """Start `panel-apt upgrade --by <user>`. expect: the count the admin confirmed (refused if the list grew)."""
    data, _, _ = packages(cfg)
    if data is not None and not data:
        return False, "Every package is up to date"
    if expect is not None and data is not None and isinstance(expect, int) and len(data) > expect:
        return False, "More packages can be upgraded than you confirmed ({} now); check the list and try again".format(len(data))
    args = ["upgrade"] + (["--by", user] if user and USER_RE.match(user) else [])
    rc, out, err = sudo.run(_cmd(cfg), args, timeout=60)
    n = len(data) if data else None
    target = "{} package{}".format(n, "" if n == 1 else "s") if n else "system packages"
    if rc == 0:
        audit.record(user, "apt.upgrade", target, "started")
        with _lock:
            _list["t"] = 0
        return True, "Upgrade started"
    msg = sudo.message(rc, err, "Starting the upgrade")
    audit.record(user, "apt.upgrade", target, "refused" if sudo.refused(rc, err) or rc in (2, 4) else "failed", msg)
    return False, msg


def log_tail(path=None, max_bytes=64 * 1024):
    p = path or LOG_FILE
    try:
        with open(p, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - max_bytes))
            text = f.read().decode("utf-8", "replace")
    except OSError:
        return None
    if size > max_bytes:
        text = text.split("\n", 1)[-1]
    return re.sub(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\(B|\r", "", text)


def status(cfg, fresh=False, with_log=False):
    data, err, via = packages(cfg, fresh)
    active = _unit_active()
    job = read_state(_p(cfg, "APT_STATE_FILE", STATE_FILE), active=active)
    if job and job.get("state") == "running" and active is True:
        job["active"] = True
    with _lock:
        ref = dict(_refresh) if _refresh["state"] else None
    out = {"t": int(time.time()), "available": data is not None, "packages": data or [], "count": len(data) if data else 0,
           "security": sum(1 for p in data or [] if p["security"]), "error": err, "via": via,
           "supported": via == "helper" and not (err == sudo.REFUSED), "refresh": ref, "job": job,
           "last_refresh": last_refresh(_p(cfg, "APT_LISTS_DIR", LISTS_DIR)),
           "reboot_required": reboot_required(_p(cfg, "REBOOT_FILE", REBOOT_FILE))}
    if with_log:
        out["log"] = log_tail(_p(cfg, "APT_LOG_FILE", LOG_FILE))
    return out

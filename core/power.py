"""Restart and power off the server from the panel, through swizzin's helper:

  sudo -n /etc/swizzin/scripts/panel-power status               {"pending": "reboot"|"poweroff"|null, "at": unix|null}
  sudo -n /etc/swizzin/scripts/panel-power reboot --by USER     shutdown -r +1 with a wall message naming USER
  sudo -n /etc/swizzin/scripts/panel-power poweroff --by USER   shutdown -P +1, the same way
  sudo -n /etc/swizzin/scripts/panel-power cancel               shutdown -c

The helper refuses (exit 4) while an upgrade, a box command or another apt runs. The UI makes the admin type
the server's host name first, and the route checks that name again. Status falls back to reading
/run/systemd/shutdown/scheduled (world-readable, what logind writes for `shutdown +N`) until `box update`
has added the sudo rule, so a restart scheduled from a shell still shows its banner.
(CPU governor and drop-caches live in the Hardware page's /api/hardware/action, not here.)
"""
import json
import os
import re
import socket
import threading
import time

from core import audit
from core import sudo

POWER_HELPER = "/etc/swizzin/scripts/panel-power"
SCHEDULED = os.environ.get("SWZ_TEST_SCHEDULED", "/run/systemd/shutdown/scheduled")
ACTIONS = ("reboot", "poweroff", "cancel")
USER_RE = re.compile(r"^[a-z_][a-z0-9_.-]{0,31}$")
_lock = threading.Lock()
_cache = {"t": 0, "data": None}


def _cmd(cfg):
    return sudo.command(cfg, "POWER_CMD", POWER_HELPER)


def parse_status(text):
    """The helper's JSON -> {"pending", "at"}, or None when it isn't that."""
    try:
        d = json.loads(text)
    except (ValueError, TypeError):
        return None
    if not isinstance(d, dict) or d.get("pending") not in (None, "reboot", "poweroff"):
        return None
    at = d.get("at")
    return {"pending": d.get("pending"), "at": int(at) if isinstance(at, (int, float)) and not isinstance(at, bool) else None}


def parse_scheduled(text):
    """logind's /run/systemd/shutdown/scheduled (USEC=, MODE=, ...) -> {"pending", "at"}; the same rules as the helper."""
    data = dict(ln.split("=", 1) for ln in (text or "").splitlines() if "=" in ln)
    mode = data.get("MODE", "").strip()
    try:
        at = int(data.get("USEC", "").strip()) // 1000000
    except ValueError:
        at = None
    if not mode or mode.startswith("dry-"):
        return {"pending": None, "at": None}
    return {"pending": "reboot" if mode in ("reboot", "kexec", "soft-reboot") else "poweroff", "at": at}


def _from_file(path=None):
    try:
        with open(path or SCHEDULED) as f:
            return parse_scheduled(f.read())
    except OSError:
        return {"pending": None, "at": None}


def hostname():
    return socket.gethostname()


def status(cfg, fresh=False):
    """{"pending", "at", "supported", "hostname", "message"?} (cached 3 s)."""
    now = time.time()
    with _lock:
        if _cache["data"] is not None and not fresh and now - _cache["t"] < 3:
            return dict(_cache["data"])
    rc, out, err = sudo.run(_cmd(cfg), ["status"], timeout=15)
    st = parse_status(out) if rc == 0 else None
    if st is not None:
        st["supported"] = True
    else:
        st = _from_file((cfg or {}).get("SCHEDULED_FILE"))
        st["supported"] = False
        st["message"] = sudo.message(rc, err, "Reading the restart status") if rc != 0 else "The server's answer couldn't be read"
    st["hostname"] = hostname()
    with _lock:
        _cache.update(t=now, data=dict(st))
    return st


def act(cfg, action, user, confirm=None):
    """reboot | poweroff | cancel. reboot / poweroff need confirm == the host name. -> (ok, message, status)."""
    if action not in ACTIONS:
        return False, "Unknown action", None
    if action != "cancel" and (confirm or "").strip() != hostname():
        return False, "Type the server's host name to confirm", None
    args = [action] + (["--by", user] if action != "cancel" and user and USER_RE.match(user) else [])
    rc, out, err = sudo.run(_cmd(cfg), args, timeout=60)
    with _lock:
        _cache["t"] = 0
    if rc == 0:
        st = parse_status(out) or status(cfg, fresh=True)
        st["supported"], st["hostname"] = True, hostname()
        if action == "cancel":
            msg = "Cancelled: the server stays on"
        else:
            msg = "The server {} in about a minute".format("restarts" if action == "reboot" else "powers off")
        audit.record(user, "power." + action, "server", "ok", msg)
        return True, msg, st
    msg = sudo.message(rc, err, {"reboot": "Restarting", "poweroff": "Powering off", "cancel": "Cancelling"}[action])
    audit.record(user, "power." + action, "server", "refused" if sudo.refused(rc, err) or rc in (2, 4) else "failed", msg)
    return False, msg, status(cfg, fresh=True)

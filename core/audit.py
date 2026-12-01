"""The panel's audit log: who did what from the panel, and how it went.

One JSON object per line in audit.jsonl, next to the panel's prefs.json (the panel's data folder, mode 0600):

    {"t": 1764583200, "user": "admin", "action": "power.reboot", "target": "server", "result": "ok", "detail": "..."}

Use it from any panel code that changes the server:

    from core import audit
    audit.record(user, "f2b.unban", "203.0.113.7 (sshd)", "ok")            # result: "ok" | "failed" | "refused" | ...
    audit.record(user, "apt.upgrade", "12 packages", "failed", "another apt is running")

record() never raises and never blocks for long: a log that can't be written only loses that line (and says
so in the panel's own log). Action names are "<area>.<verb>" (apt.refresh, apt.upgrade, power.reboot,
power.poweroff, power.cancel, ...). Never pass passwords, tokens or file contents; addresses only when the
action is about that address (a ban). The file is append-only; at about 1 MB it moves to audit.jsonl.1 (and
that one to .2), so at most ~3 MB is ever kept. recent() reads the newest entries back for the Diagnostics
page.
"""
import json
import logging
import os
import re
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_BYTES = 1 << 20
KEEP = 2                      # rotated files kept besides the current one
_lock = threading.Lock()
_state = {"path": os.environ.get("SWZ_AUDIT_FILE") or os.path.join(os.path.dirname(HERE), "audit.jsonl")}
_CTRL = re.compile(r"[\x00-\x1f\x7f]+")
log = logging.getLogger(__name__)


def configure(cfg):
    """Use cfg AUDIT_FILE, else audit.jsonl in the folder that holds the panel's prefs.json."""
    cfg = cfg or {}
    if cfg.get("AUDIT_FILE"):
        _state["path"] = cfg["AUDIT_FILE"]
    elif cfg.get("PREFS_FILE"):
        _state["path"] = os.path.join(os.path.dirname(os.path.abspath(cfg["PREFS_FILE"])), "audit.jsonl")
    return _state["path"]


def path():
    return _state["path"]


def _clean(v, n):
    if v is None:
        return None
    return _CTRL.sub(" ", str(v)).strip()[:n]


def _rotate(p):
    for i in range(KEEP, 0, -1):
        src = p if i == 1 else "{}.{}".format(p, i - 1)
        if os.path.exists(src):
            os.replace(src, "{}.{}".format(p, i))


def record(user, action, target=None, result="ok", detail=None, now=None):
    """Append one entry. Returns True when it was written."""
    entry = {"t": int(now if now is not None else time.time()), "user": _clean(user, 32) or "?",
             "action": _clean(action, 40) or "?", "target": _clean(target, 120), "result": _clean(result, 20) or "ok"}
    d = _clean(detail, 300)
    if d:
        entry["detail"] = d
    line = json.dumps(entry, sort_keys=True) + "\n"
    p = _state["path"]
    try:
        with _lock:
            try:
                size = os.path.getsize(p)
            except OSError:
                size = 0
            if size and size + len(line) > MAX_BYTES:
                _rotate(p)
            fd = os.open(p, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
            with os.fdopen(fd, "a") as f:
                f.write(line)
        return True
    except OSError as e:
        log.warning("audit log %s not written: %s", p, e)
        return False


def _lines(p):
    try:
        with open(p, encoding="utf-8", errors="replace") as f:
            return f.read().splitlines()
    except OSError:
        return []


def recent(limit=50, action=None):
    """Newest first; action filters by prefix ("apt." or "power.reboot")."""
    out = []
    p = _state["path"]
    for fp in [p] + ["{}.{}".format(p, i) for i in range(1, KEEP + 1)]:
        for ln in reversed(_lines(fp)):
            try:
                e = json.loads(ln)
            except ValueError:
                continue
            if not isinstance(e, dict) or not isinstance(e.get("t"), int):
                continue
            if action and not str(e.get("action", "")).startswith(action):
                continue
            out.append({k: e.get(k) for k in ("t", "user", "action", "target", "result", "detail")})
            if len(out) >= limit:
                return out
    return out

"""Installing and removing apps from the panel (Application Control: Install apps, and each app's Remove).

Root work goes through swizzin's helper, `sudo -n /etc/swizzin/scripts/panel-box` (`box update` adds the rule once
the installed panel mentions it; see swizzin's CHANGELOG sheergood-30):

  panel-box catalog                       JSON: every app, whether the panel can install / remove it, its options,
                                          and why not (installers that ask things only a terminal can answer)
  panel-box plan install|remove <app>     JSON: what's missing first, what's running that conflicts, what a
                                          removal keeps (paths and sizes) and for how long
  panel-box install <app> [options]       starts the job, prints its id; options: --version V, --source S,
                                          --claim-stdin (Plex: the token on stdin), --replace-running, --by USER
  panel-box remove <app> --by USER        starts the job; the app's settings are kept for 14 days first
  panel-box cancel | restore <copy> | discard <copy>

Jobs write /var/lib/swizzin/box/jobs/<id>.json (state) and <id>.log (everything box printed), and kept settings
/var/lib/swizzin/box/copies/<id>.json, all root:swizzin 0640: read here directly, as the panel's own user.
Exit codes: 0 ok, 1 failed, 2 bad request, 3 nothing to do, 4 busy, 7 SSH only, 8 needs something first.
"""
import json
import os
import re
import subprocess as sp
import threading
import time

from core import audit
from core import sudo

BOX_HELPER = "/etc/swizzin/scripts/panel-box"
STATE_DIR = os.environ.get("SWZ_TEST_BOX_STATE", "/var/lib/swizzin/box")
LOCKS_DIR = os.environ.get("SWZ_TEST_BOX_LOCKS", "/install")
APP_RE = re.compile(r"^[a-z0-9-]{1,30}$")
ID_RE = re.compile(r"^[0-9]{8}-[0-9]{6}-[a-z0-9-]{1,40}$")
USER_RE = re.compile(r"^[a-z_][a-z0-9_.-]{0,31}$")
CLAIM_RE = re.compile(r"^claim-[A-Za-z0-9_-]{8,64}$")
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\([AB0-9]|\r")
CATALOG_TTL = 60
ERROR_TTL = 15
LOG_CHUNK = 64 * 1024
MAX_JOBS = 20
ACTIONS = ("install", "remove", "cancel", "restore", "discard")
RUNNING = ("queued", "running")
BOOT_ID = "/proc/sys/kernel/random/boot_id"

_lock = threading.Lock()
_cat = {"t": 0.0, "data": None, "error": None}


def _cmd(cfg):
    return sudo.command(cfg, "BOX_CMD", BOX_HELPER)


def _state_dir(cfg):
    return (cfg or {}).get("BOX_STATE") or STATE_DIR


def installed(app, cfg=None):
    return os.path.isfile(os.path.join((cfg or {}).get("BOX_LOCKS") or LOCKS_DIR, ".{}.lock".format(app)))


# --------------------------------------------------------------------------- reading state
def _read_json(path):
    try:
        with open(path) as f:
            d = json.load(f)
        return d if isinstance(d, dict) else None
    except (OSError, ValueError):
        return None


def _boot():
    try:
        with open(BOOT_ID) as f:
            return f.read().strip()
    except OSError:
        return ""


def clean_job(d, boot=None):
    """A job's state file, checked (only the fields the page shows). One still "running" from an earlier boot
    was cut off by a restart: "interrupted"."""
    if not isinstance(d, dict) or not ID_RE.match(str(d.get("id") or "")):
        return None
    out = {"id": d["id"], "action": d.get("action") if d.get("action") in ("install", "remove") else None,
           "app": d.get("app") if APP_RE.match(str(d.get("app") or "")) else None,
           "by": d.get("by") if USER_RE.match(str(d.get("by") or "")) else None,
           "state": d.get("state") if d.get("state") in ("queued", "running", "done", "failed", "cancelled") else "unknown",
           "note": str(d.get("note") or "")[:300] or None,
           "copy": d.get("copy") if ID_RE.match(str(d.get("copy") or "")) else None}
    for k in ("queued", "started", "ended", "rc"):
        v = d.get(k)
        out[k] = v if isinstance(v, int) and not isinstance(v, bool) else None
    if not out["action"] or not out["app"]:
        return None
    if out["state"] == "running" and boot and d.get("boot") and d.get("boot") != boot:
        out["state"] = "interrupted"
        out["note"] = out["note"] or "The server restarted while this ran: check the app, and run it again if needed"
    return out


def jobs(cfg=None, limit=MAX_JOBS):
    """Newest first."""
    d = os.path.join(_state_dir(cfg), "jobs")
    try:
        names = sorted((n for n in os.listdir(d) if n.endswith(".json") and ID_RE.match(n[:-5])), reverse=True)
    except OSError:
        return []
    out, boot = [], _boot()
    for n in names[:limit]:
        j = clean_job(_read_json(os.path.join(d, n)), boot)
        if j:
            out.append(j)
    return out


def clean_copy(c, cfg=None, now=None):
    if not isinstance(c, dict) or not ID_RE.match(str(c.get("id") or "")) or not APP_RE.match(str(c.get("app") or "")):
        return None
    now = time.time() if now is None else now
    paths = []
    for e in c.get("paths") or []:
        if isinstance(e, dict) and isinstance(e.get("path"), str):
            b = e.get("bytes")
            paths.append({"path": e["path"][:300], "bytes": b if isinstance(b, int) and not isinstance(b, bool) else None})
    r = c.get("restored") if isinstance(c.get("restored"), dict) else None
    exp = c.get("expires") if isinstance(c.get("expires"), int) else None
    out = {"id": c["id"], "app": c["app"], "by": c.get("by") if USER_RE.match(str(c.get("by") or "")) else None,
           "created": c.get("created") if isinstance(c.get("created"), int) else None, "expires": exp,
           "bytes": c.get("bytes") if isinstance(c.get("bytes"), int) else None, "paths": paths,
           "restored": {"at": r.get("at"), "by": r.get("by")} if r else None,
           "installed": installed(c["app"], cfg)}
    out["can_restore"] = bool(out["installed"] and not out["restored"] and (exp is None or exp > now))
    return out


def copies(cfg=None, now=None):
    d = os.path.join(_state_dir(cfg), "copies")
    try:
        names = sorted((n for n in os.listdir(d) if n.endswith(".json") and ID_RE.match(n[:-5])), reverse=True)
    except OSError:
        return []
    out = []
    for n in names:
        c = clean_copy(_read_json(os.path.join(d, n)), cfg, now)
        if c:
            out.append(c)
    return out


def log_chunk(cfg, jid, offset=0):
    """(text, next offset) of a job's log from byte `offset` (at most LOG_CHUNK), without terminal codes."""
    if not ID_RE.match(jid or ""):
        return None, 0
    p = os.path.join(_state_dir(cfg), "jobs", jid + ".log")
    try:
        with open(p, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            offset = max(0, min(int(offset or 0), size))
            if size - offset > LOG_CHUNK * 4 and offset == 0:
                offset = size - LOG_CHUNK * 4      # a long compile: start near the end
            f.seek(offset)
            raw = f.read(LOG_CHUNK)
    except (OSError, ValueError):
        return None, 0
    return ANSI.sub("", raw.decode("utf-8", "replace")), offset + len(raw)


# --------------------------------------------------------------------------- the helper
def clean_catalog(d):
    """The helper's catalogue, checked."""
    if not isinstance(d, dict) or not isinstance(d.get("apps"), dict):
        return None
    apps = {}
    for name, a in d["apps"].items():
        if not APP_RE.match(str(name)) or not isinstance(a, dict):
            continue
        opts = {}
        o = a.get("options") if isinstance(a.get("options"), dict) else {}
        for k in ("version", "source"):
            if isinstance(o.get(k), list):
                opts[k] = [str(v)[:20] for v in o[k] if isinstance(v, str)][:12]
        if o.get("claim") is True:
            opts["claim"] = True
        apps[name] = {"install": a.get("install") is True, "remove": a.get("remove") is True,
                      "why": str(a.get("why") or "")[:240] or None, "options": opts,
                      "needs": [x for x in (a.get("needs") or []) if isinstance(x, str) and APP_RE.match(x)],
                      "conflicts": [x for x in (a.get("conflicts") or []) if isinstance(x, str) and APP_RE.match(x)]}
    kd = d.get("keep_days")
    return {"apps": apps, "keep_days": kd if isinstance(kd, int) else 14}


def catalog(cfg, fresh=False):
    """(catalogue or None, why not). Cached a minute: it only changes with box update."""
    with _lock:
        age = time.time() - _cat["t"]
        if not fresh and _cat["data"] is not None and age < CATALOG_TTL:
            return _cat["data"], None
        if not fresh and _cat["error"] and age < ERROR_TTL:      # not asking sudo again on every poll
            return None, _cat["error"]
    rc, out, err = sudo.run(_cmd(cfg), ["catalog"], timeout=20)
    if rc != 0:
        why = sudo.message(rc, err, "Reading the app list")
        with _lock:
            _cat.update(t=time.time(), data=None, error=why)
        return None, why
    try:
        data = clean_catalog(json.loads(out))
    except ValueError:
        data = None
    if data is None:
        return None, "The server's app list couldn't be read"
    with _lock:
        _cat.update(t=time.time(), data=data, error=None)
    return data, None


def plan(cfg, action, app):
    """What an install or removal would do (the dialog shows it before you confirm)."""
    if action not in ("install", "remove") or not APP_RE.match(app or ""):
        return None, "bad request"
    rc, out, err = sudo.run(_cmd(cfg), ["plan", action, app], timeout=60)
    if rc != 0:
        return None, sudo.message(rc, err, "Checking " + app)
    try:
        d = json.loads(out)
    except ValueError:
        return None, "The server's answer couldn't be read"
    if not isinstance(d, dict):
        return None, "The server's answer couldn't be read"
    keep = []
    for e in d.get("keep") or []:
        if isinstance(e, dict) and isinstance(e.get("path"), str):
            b = e.get("bytes")
            keep.append({"path": e["path"][:300], "bytes": b if isinstance(b, int) and not isinstance(b, bool) else None})
    names = lambda k: [x for x in (d.get(k) or []) if isinstance(x, str) and APP_RE.match(x)]   # noqa: E731
    return {"app": app, "action": action, "can": d.get("can") is True, "why": str(d.get("why") or "")[:240] or None,
            "needs_missing": names("needs_missing"), "conflicts_running": names("conflicts_running"),
            "also_removes": names("also_removes"), "keep": keep,
            "keep_bytes": d.get("keep_bytes") if isinstance(d.get("keep_bytes"), int) else None,
            "keep_days": d.get("keep_days") if isinstance(d.get("keep_days"), int) else 14}, None


def _helper(cfg, args, stdin_text=None, timeout=60):
    if stdin_text is None:
        return sudo.run(_cmd(cfg), args, timeout=timeout)
    try:
        p = sp.run(_cmd(cfg) + list(args), input=stdin_text, stdout=sp.PIPE, stderr=sp.PIPE, timeout=timeout,
                   universal_newlines=True)
        return p.returncode, p.stdout or "", p.stderr or ""
    except sp.TimeoutExpired:
        return 124, "", "timed out after {} s".format(timeout)
    except (OSError, ValueError, sp.SubprocessError, sp.TimeoutExpired) as e:
        return 127, "", str(e)


def _msg(rc, err, what):
    if rc in (7, 8):
        line = ""
        for ln in (err or "").splitlines():
            if ln.strip():
                line = re.sub(r"^panel-[a-z0-9-]+: ", "", ln.strip())[:240]
        return line or "This can't be done from the panel"
    return sudo.message(rc, err, what)


def act(cfg, user, action, app=None, options=None, copy=None):
    """Start an install / removal, cancel the running one, restore or discard a kept copy.
    Returns (ok, message, job id or None)."""
    if action not in ACTIONS:
        return False, "Unknown action", None
    by = user if USER_RE.match(user or "") else None
    byarg = ["--by", by] if by else []
    o = options if isinstance(options, dict) else {}
    if action in ("install", "remove"):
        if not APP_RE.match(app or ""):
            return False, "Unknown app", None
        args, stdin_text = [action, app], None
        if action == "install":
            if isinstance(o.get("version"), str) and o["version"]:
                args += ["--version", o["version"][:20]]
            if isinstance(o.get("source"), str) and o["source"]:
                args += ["--source", o["source"][:20]]
            claim = str(o.get("claim") or "").strip()
            if claim:
                if not CLAIM_RE.match(claim):
                    return False, "That isn't a Plex claim token: they look like claim-xxxxxxxxxxxx (plex.tv/claim)", None
                args.append("--claim-stdin")
                stdin_text = claim + "\n"
            if o.get("replace") is True:
                args.append("--replace-running")
        rc, out, err = _helper(cfg, args + byarg, stdin_text)
        jid = out.strip().splitlines()[-1] if rc == 0 and out.strip() else None
        ok = rc == 0 and bool(jid and ID_RE.match(jid))
        audit.record(user, "app " + action, app, "started" if ok else "refused",
                     None if ok else _msg(rc, err, action.capitalize() + " " + app))
        if not ok:
            return False, _msg(rc, err, action.capitalize() + " " + app) if rc else "The server didn't start the job", None
        return True, "{} started".format("Installing " + app if action == "install" else "Removing " + app), jid
    if action == "cancel":
        rc, out, err = _helper(cfg, ["cancel"])
        audit.record(user, "app job cancel", None, "ok" if rc == 0 else "failed")
        return rc == 0, "Cancelling: the job stops within a minute" if rc == 0 else _msg(rc, err, "Cancelling"), None
    if not ID_RE.match(copy or ""):
        return False, "Unknown copy", None
    rc, out, err = _helper(cfg, [action, copy] + byarg, timeout=300)
    audit.record(user, "app settings " + action, copy, "ok" if rc == 0 else "failed", None if rc == 0 else _msg(rc, err, action))
    if rc != 0:
        return False, _msg(rc, err, "Putting the settings back" if action == "restore" else "Deleting the copy"), None
    return True, "Settings put back" if action == "restore" else "Copy deleted", None


def status(cfg, now=None):
    """Everything the Install apps tab needs in one answer."""
    data, why = catalog(cfg)
    js = jobs(cfg)
    current = next((j for j in js if j["state"] in RUNNING), None)
    apps = {}
    if data:
        for name, a in data["apps"].items():
            a = dict(a)
            a["installed"] = installed(name, cfg)
            apps[name] = a
    return {"available": data is not None, "why": why, "keep_days": (data or {}).get("keep_days", 14), "apps": apps,
            "jobs": js, "current": current, "copies": copies(cfg, now)}

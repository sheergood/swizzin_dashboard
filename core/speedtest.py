"""Runs the M-Lab ndt7 speed test (core/ndt7.py) in a child process and keeps the latest result.

One test at a time, at most one every COOLDOWN seconds (a 1 Gbit/s test moves about 2.5 GB). It starts
when the admin presses the button, or from the Network Performance schedule (core/netperf.py), which
calls start() too, so both take exactly the same path. The result is saved so it survives restarts.

"One at a time" holds across panel processes as well: a run holds an exclusive lock on a file next to
the result (.speedtest.lock) for as long as it lasts, and start() refuses while anyone holds it.

While a test runs, status() also has a console: timestamped lines saying what the test is doing.
ON_FINISH callables get (cfg, result or None, error or None, info) when a run ends (netperf records
the history this way).
"""
import json
import os
import re
import sys
import threading
import time

try:
    import fcntl
except ImportError:  # pragma: no cover - not on Linux
    fcntl = None

try:  # under eventlet the panel's threads are green; use the matching non-blocking subprocess
    from eventlet.green import subprocess
except ImportError:  # pragma: no cover
    import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "ndt7.py")
COOLDOWN = 600
MAX_RUNTIME = 75
MAX_LOG = 400
SERVER_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{2,120}$")
TRIGGERS = ("manual", "scheduled")

_state = {"running": False, "phase": None, "mbps": None, "server": None, "error": None, "started": None,
          "down": None, "up": None, "rtt": None, "trigger": None, "requested": None, "finished": None, "log": []}
_lock = threading.Lock()
_run_fd = {"fd": None}
ON_FINISH = []


def result_file(cfg):
    return (cfg or {}).get("SPEEDTEST_FILE") or os.path.join(os.path.dirname(HERE), "speedtest.json")


def lock_file(cfg):
    return os.path.join(os.path.dirname(os.path.abspath(result_file(cfg))), ".speedtest.lock")


def last_result(cfg):
    try:
        with open(result_file(cfg)) as f:
            r = json.load(f)
        return r if isinstance(r, dict) and r.get("done") else None
    except (OSError, ValueError):
        return None


def _try_lock(path):
    """An open fd holding an exclusive lock on path, None when another process holds it.
    (Where locks aren't available, an fd without a lock: the in-process flag still guards.)"""
    try:
        fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    except OSError:
        return -1                                  # can't create the lock file: rely on the in-process flag
    if fcntl is None:
        return fd
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fd
    except (OSError, IOError):
        os.close(fd)
        return None


def _unlock(fd):
    if fd is None or fd < 0:
        return
    try:
        if fcntl is not None:
            fcntl.flock(fd, fcntl.LOCK_UN)
    except (OSError, IOError):
        pass
    try:
        os.close(fd)
    except OSError:
        pass


def busy_elsewhere(cfg):
    """True when another panel process is running a test right now."""
    with _lock:
        if _state["running"]:
            return False
    fd = _try_lock(lock_file(cfg))
    if fd is None:
        return True
    _unlock(fd)
    return False


def status(cfg):
    with _lock:
        s = dict(_state)
        s["log"] = list(_state["log"])
    s["last"] = last_result(cfg)
    last_at = (s["last"] or {}).get("at") or 0
    s["cooldown"] = max(0, int(last_at + COOLDOWN - time.time()))
    if not s["running"] and busy_elsewhere(cfg):
        s["running_elsewhere"] = True
    return s


def _log(text, now=None):
    """Append one console line (call with _lock held)."""
    log = _state["log"]
    log.append([round(time.time() if now is None else now, 2), text])
    if len(log) > MAX_LOG:
        del log[:len(log) - MAX_LOG]


def start(cfg, server=None, trigger="manual"):
    """Returns (started, message). server: an M-Lab machine name from the locate list, or None for the
    nearest. trigger: 'manual' or 'scheduled' (kept with the result)."""
    if server is not None and not (isinstance(server, str) and SERVER_RE.match(server)):
        return False, "That isn't an M-Lab server name."
    trigger = trigger if trigger in TRIGGERS else "manual"
    with _lock:
        if _state["running"]:
            return False, "A speed test is already running."
        last = last_result(cfg)
        if last and time.time() - last.get("at", 0) < COOLDOWN:
            return False, "Please wait {} more seconds between tests.".format(int(last["at"] + COOLDOWN - time.time()))
        fd = _try_lock(lock_file(cfg))
        if fd is None:
            return False, "A speed test is already running."
        _run_fd["fd"] = fd
        _state.update(running=True, phase="locate", mbps=None, server=None, error=None, started=time.time(),
                      down=None, up=None, rtt=None, trigger=trigger, requested=server, finished=None, log=[])
        _log("{} test started: {}".format("Scheduled" if trigger == "scheduled" else "Manual",
                                          server or "nearest M-Lab server (auto)"))
    t = threading.Thread(target=_run, args=(cfg,), name="ndt7")
    t.daemon = True
    t.start()
    return True, "started"


def _where(srv):
    srv = srv or {}
    place = ", ".join(x for x in (srv.get("city"), srv.get("country")) if x)
    return "{}{}".format(srv.get("machine") or "M-Lab", " ({})".format(place) if place else "")


def _progress(msg):
    """Fold one line from ndt7.py into the state and the console (call with _lock held)."""
    if msg.get("note"):
        _log(str(msg["note"])[:300])
    ph = msg.get("phase")
    if not ph:
        return
    prev = _state["phase"]
    _state.update(phase=ph, mbps=msg.get("mbps"))
    if msg.get("rtt_ms") is not None:
        _state["rtt"] = msg["rtt_ms"]
    if ph == "download" and msg.get("mbps") is not None:
        _state["down"] = msg["mbps"]
    if ph == "upload" and msg.get("mbps") is not None:
        _state["up"] = msg["mbps"]
    if msg.get("server"):
        _state["server"] = msg["server"]
        _log("Server: {}".format(_where(msg["server"])))
    if ph == "locate" and not any(l[1].startswith("Asking M-Lab") for l in _state["log"]):
        _log("Asking M-Lab's locate service for test servers…")
    if ph != prev and ph in ("download", "upload"):
        _log("Testing {} (about 10 s)…".format(ph))
    elif ph in ("download", "upload") and msg.get("mbps"):
        rtt = " · RTT {} ms".format(msg["rtt_ms"]) if msg.get("rtt_ms") is not None else ""
        _log("{} {} Mbit/s{}".format("↓" if ph == "download" else "↑", msg["mbps"], rtt))


def _run(cfg):
    final, error = None, None
    try:
        env = dict(os.environ, **(cfg or {}).get("NDT7_ENV", {}))
        with _lock:
            if _state.get("requested"):
                env["NDT7_SERVER"] = _state["requested"]
        p = subprocess.Popen([sys.executable, SCRIPT], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             universal_newlines=True, env=env)
        deadline = time.time() + MAX_RUNTIME
        for line in p.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if not isinstance(msg, dict):
                continue
            with _lock:
                _progress(msg)
            if msg.get("error"):
                error = msg["error"]
            if msg.get("done"):
                final = msg
            if time.time() > deadline:
                p.kill()
                error = "The speed test took too long and was stopped."
                break
        try:
            p.wait(timeout=5)
        except Exception:
            p.kill()
        finally:
            p.stdout.close()
    except Exception as e:  # noqa: BLE001
        error = "Couldn't run the speed test: {}".format(e)
    with _lock:
        trigger, requested = _state.get("trigger") or "manual", _state.get("requested")
    if final:
        final["trigger"] = trigger
        try:
            path = result_file(cfg)
            tmp = path + ".tmp"
            with open(tmp, "w") as f:
                json.dump(final, f)
            os.replace(tmp, path)
        except OSError as e:
            error = "Test finished but the result couldn't be saved: {}".format(e)
    elif not error:
        error = "The speed test ended without a result."
    with _lock:
        if final:
            _log("Done: ↓ {} Mbit/s · ↑ {} Mbit/s · latency {} ms{}".format(
                final.get("download"), final.get("upload"), final.get("latency_ms"),
                " · jitter {} ms".format(final["jitter_ms"]) if final.get("jitter_ms") is not None else ""))
        if error:
            _log("Failed: {}".format(error))
        server = _state.get("server")
        _state.update(running=False, phase=None, mbps=None, error=error, finished=time.time())
        fd, _run_fd["fd"] = _run_fd["fd"], None
    _unlock(fd)
    info = {"trigger": trigger, "requested": requested, "server": server}
    for fn in list(ON_FINISH):
        try:
            fn(cfg, final, error, info)
        except Exception:  # noqa: BLE001 - a history problem never breaks the test itself
            pass

"""Boot the panel with a throwaway config and hit every page/API. Run from the repo root:
    python tests/smoke.py
Fails (exit 1) if any route errors, so a broken panel never reaches a server."""
import base64
import os
import sys
import tempfile

if os.path.exists("swizzin.cfg"):
    sys.exit("swizzin.cfg exists here — refusing to run (this looks like a live panel). Run from a fresh clone.")
tmp = tempfile.mkdtemp()
htpasswd = os.path.join(tmp, "htpasswd")
import hashlib  # flask-htpasswd accepts {SHA} entries
digest = base64.b64encode(hashlib.sha1(b"smoke").digest()).decode()
open(htpasswd, "w").write("smoke:{SHA}" + digest + "\n")
open("swizzin.cfg", "w").write("ADMIN_USER = 'smoke'\nFLASK_HTPASSWD_PATH = %r\nRATELIMIT_ENABLED = False\nPLACE_LOOKUPS = False\nPREFS_FILE = %r\nSPEEDTEST_FILE = %r\n" % (
    htpasswd, os.path.join(tmp, "prefs.json"), os.path.join(tmp, "speedtest.json")))

sys.path.insert(0, os.getcwd())
try:
    import swizzin
finally:
    os.remove("swizzin.cfg")

client = swizzin.app.test_client()
auth = {"Authorization": "Basic " + base64.b64encode(b"smoke:smoke").decode()}
bad = 0
for path, needs_auth in [("/login", False), ("/", True), ("/classic", True), ("/api/system", True), ("/api/live", True),
                         ("/api/live", True), ("/api/storage", True), ("/api/traffic", True), ("/api/place", True),
                         ("/api/fail2ban", True), ("/api/weather?lat=1&lon=2", True), ("/apps/status", True),
                         ("/api/specs", True), ("/api/plex", True), ("/api/procs", True), ("/api/speedtest", True), ("/api/media", True), ("/api/uptime", True), ("/api/fail2ban", True), ("/api/diskuse", True),
                         ("/api/temps", True), ("/api/temps?range=30d", True), ("/api/health", True), ("/api/health?fresh=1", True), ("/api/temps?range=../../x", True),
                         ("/api/metrics", True), ("/api/metrics?range=7d&series=cpu,net", True), ("/api/metrics?range=5m&end=1700000000", True),
                         ("/api/hardware/detail", True), ("/api/hardware/detail?fresh=1", True), ("/api/hardware/raid", True),
                         ("/api/diagnostics", True), ("/api/diagnostics?advanced=1", True), ("/api/diagnostics?format=txt", True),
                         ("/api/diagnostics?format=zip", True), ("/api/users", True), ("/api/inventory", True), ("/api/apt", True),
                         ("/api/power", True), ("/api/logs", True), ("/api/logs?name=panel", True),
                         ("/api/netperf", True), ("/api/netperf?page=3&per=5&trigger=scheduled", True), ("/api/netperf?only=run", True),
                         ("/api/netperf?chart=30d", True), ("/api/netperf/history.csv", True), ("/api/netinfo", True),
                         ("/api/apps/overview", True), ("/api/apps/overview?filter=stopped&q=x&sort=mem&desc=1&page=9&per=25", True),
                         ("/api/apps/overview?filter=../../x&per=abc", True), ("/api/apps/catalogue", True), ("/api/streaming", True),
                         ("/api/streaming?history=1", True), ("/api/streaming?history=1&days=abc", True),
                         ("/api/f2b", True), ("/api/f2b?range=24h&tz=330", True), ("/api/f2b?range=30d", True), ("/api/f2b/active", True),
                         ("/api/f2b/active?q=198.51&page=2&per=25", True), ("/api/f2b/top?range=7d&q=sshd&cc=CN,RU", True), ("/api/f2b/ignore", True),
                         ("/api/box", True), ("/api/box/plan?action=install&app=sonarr", True), ("/api/box/plan?action=x&app=../y", True)]:
    r = client.get(path, headers=auth if needs_auth else {})
    ok = r.status_code == 200
    print("{:4} {}".format(r.status_code, path))
    bad += not ok
r = client.get("/api/health")
print("{:4} /api/health without auth (expect 401/302)".format(r.status_code))
bad += r.status_code not in (401, 302)
r = client.get("/api/system")
print("{:4} /api/system without auth (expect 401/302)".format(r.status_code))
bad += r.status_code not in (401, 302)
# the speed test only starts from our own XHR (cached Basic credentials ride along on any request)
r = client.post("/api/speedtest", headers=auth)
print("{:4} POST /api/speedtest without X-Requested-With (expect forbidden)".format(r.status_code))
bad += r.status_code != 403
xhr = dict(auth, **{"X-Requested-With": "XMLHttpRequest"})
wrong = {"Authorization": "Basic " + base64.b64encode(b"smoke:nope").decode()}
checks = []
# /auth/check is kept (rate limited) for FileBrowser Quantum setups from before v4
# /auth/check (older FileBrowser Quantum setups): right login 200 + user, wrong login 401, other user 403
r = client.get("/auth/check", headers=auth)
checks.append(("GET /auth/check right login", (r.status_code, r.headers.get("X-Swizzin-User")), (200, "smoke")))
checks.append(("GET /auth/check wrong login", client.get("/auth/check", headers=wrong).status_code, 401))
checks.append(("GET /auth/check not the app's user", client.get("/auth/check", headers=dict(auth, **{"X-Swizzin-Require-User": "someone"})).status_code, 403))
# rate limiter: only a VALID login is exempt (any Authorization header used to be)
with swizzin.app.test_request_context("/", headers=wrong):
    checks.append(("wrong login is rate limited", swizzin.check_authorization(), False))
with swizzin.app.test_request_context("/", headers=auth):
    checks.append(("right login is exempt", swizzin.check_authorization(), True))
# preferences: own XHR only, allowlisted keys and values only
checks.append(("POST /api/prefs without XHR", client.post("/api/prefs", headers=auth, json={"sky": "night"}).status_code, 403))
r = client.post("/api/prefs", headers=xhr, json={"sky": "night", "skytheme": "nordic", "evil": "<x>", "FLASK_SECRET": "x"})
checks.append(("POST /api/prefs keeps allowed keys", r.get_json(), {"sky": "night"}))
r = client.post("/api/prefs", headers=xhr, json={"sky": "../../etc/passwd"})
checks.append(("POST /api/prefs ignores bad values", r.get_json(), {"sky": "night"}))
checks.append(("POST /api/prefs junk body", client.post("/api/prefs", headers=xhr, data="not json").status_code, 200))
checks.append(("page carries saved prefs", b'"sky": "night"' in client.get("/", headers=auth).data, True))
# service control: own XHR only, known actions only
checks.append(("POST /apps/service without XHR", client.post("/apps/service", headers=auth, json={"application": "panel", "function": "restart"}).status_code, 403))
checks.append(("POST /apps/service bad action", client.post("/apps/service", headers=xhr, json={"application": "panel", "function": "mask"}).status_code, 400))
checks.append(("POST /apps/service bad name", client.post("/apps/service", headers=xhr, json={"application": "../x", "function": "restart"}).status_code, 400))
checks.append(("GET /api/updates", client.get("/api/updates", headers=auth).status_code, 200))
checks.append(("POST /api/updates without XHR", client.post("/api/updates", headers=auth, json={"action": "check"}).status_code, 403))
checks.append(("POST /api/updates bad action", client.post("/api/updates", headers=xhr, json={"action": "rm"}).status_code, 400))
r = client.post("/api/updates", headers=xhr, json={"action": "upgrade", "app": "qbittorrent"})
checks.append(("POST /api/updates qBittorrent refused", (r.status_code, r.get_json().get("ok")), (200, False)))
r = client.post("/api/updates", headers=xhr, json={"action": "upgrade", "app": "../../x"})
checks.append(("POST /api/updates bad app refused", r.get_json().get("ok"), False))
checks.append(("GET /api/updates log of a bad name", client.get("/api/updates?log=../../etc/passwd", headers=auth).get_json().get("log"), ""))
page = client.get("/", headers=auth).get_data(as_text=True)
import re as _re
checks.append(("page links glass.js with a version (?v=)", bool(_re.search(r'js/glass\.js\?v=\d+', page)), True))
checks.append(("page links glass.css with a version (?v=)", bool(_re.search(r'css/glass\.css\?v=\d+', page)), True))
checks.append(("versioned static file is served", client.get(_re.search(r'/static/js/glass\.js\?v=\d+', page).group(0)).status_code, 200))
# the module scripts: core and shell first, every static/js/page-*.js linked (with its css), glass.js last
order = [page.find(x) for x in ("js/core.js?v=", "js/chart.js?v=", "js/shell.js?v=", "js/pages.js?v=", "js/glass.js?v=")]
checks.append(("page links core, chart, shell, pages, glass in that order", all(o > 0 for o in order) and order == sorted(order), True))
for f in sorted(os.listdir("static/js")):
    if f.startswith("page-") and f.endswith(".js"):
        checks.append(("page links " + f, bool(_re.search(r'js/' + _re.escape(f) + r'\?v=\d+', page)), True))
        css = "static/css/" + f[:-3] + ".css"
        if os.path.exists(css):
            checks.append(("page links " + css[7:], bool(_re.search(_re.escape(css[7:]) + r'\?v=\d+', page)), True))
checks.append(("page links core.css", "css/core.css?v=" in page, True))
checks.append(("page tells the scripts the metrics URL", '"metrics": "/api/metrics"' in page or "metrics: \"/api/metrics\"" in page, True))
checks.append(("GET /api/updates history", client.get("/api/updates?history=1", headers=auth).status_code, 200))
checks.append(("GET /api/updates history log of a bad id", client.get("/api/updates?hlog=../../etc/passwd", headers=auth).get_json().get("log"), ""))
for act in ("rollback", "hold", "release", "hide", "unhide"):
    checks.append(("POST /api/updates {} without XHR".format(act), client.post("/api/updates", headers=auth, json={"action": act, "app": "autobrr"}).status_code, 403))
    r = client.post("/api/updates", headers=xhr, json={"action": act, "app": "../../x"})
    checks.append(("POST /api/updates {} bad app refused".format(act), (r.status_code, r.get_json().get("ok")), (200, False)))
r = client.get("/", headers=auth)
checks.append(("X-Frame-Options", r.headers.get("X-Frame-Options"), "SAMEORIGIN"))
checks.append(("nosniff", r.headers.get("X-Content-Type-Options"), "nosniff"))
checks.append(("signing secret is not the public default", swizzin.app.config["FLASK_SECRET"] != "What's the password?" and len(swizzin.app.config["FLASK_SECRET"]) >= 32, True))
h = client.get("/api/health", headers=auth).get_json()
checks.append(("GET /api/health shape", sorted(h) if isinstance(h, dict) else h, ["areas", "attention", "score", "sources", "state", "t"]))
checks.append(("GET /api/health score is 0..100", isinstance(h.get("score"), int) and 0 <= h["score"] <= 100, True))
# metrics history: a missing collector database is a message, never an error; bad ranges are refused
m = client.get("/api/metrics?range=24h&series=cpu", headers=auth).get_json()
checks.append(("GET /api/metrics answers with available + span", ("available" in m, m.get("span")), (True, 86400)))
checks.append(("GET /api/metrics without its database explains", bool(m.get("available") or m.get("message")), True))
checks.append(("GET /api/metrics bad range", client.get("/api/metrics?range=../../etc", headers=auth).status_code, 400))
checks.append(("GET /api/metrics without auth", client.get("/api/metrics").status_code in (401, 302), True))
# Hardware Health / Software RAID: shapes, admin only, root actions only from our own XHR and only known ones
hd_ = client.get("/api/hardware/detail", headers=auth).get_json()
checks.append(("GET /api/hardware/detail shape", sorted(hd_), ["actions", "cpu", "hidden", "memory", "notices", "platform", "t"]))
checks.append(("GET /api/hardware/raid shape", sorted(client.get("/api/hardware/raid", headers=auth).get_json()), ["arrays", "hw_volumes", "mdstat", "smart", "t"]))
checks.append(("GET /api/hardware/detail without auth", client.get("/api/hardware/detail").status_code in (401, 302), True))
checks.append(("GET /api/hardware/raid without auth", client.get("/api/hardware/raid").status_code in (401, 302), True))
checks.append(("POST /api/hardware/action without XHR", client.post("/api/hardware/action", headers=auth, json={"action": "drop-caches"}).status_code, 403))
checks.append(("POST /api/hardware/action unknown action", client.post("/api/hardware/action", headers=xhr, json={"action": "reboot"}).status_code, 400))
r = client.post("/api/hardware/action", headers=xhr, json={"action": "governor", "value": "x; rm -rf /"})
checks.append(("POST /api/hardware/action bad governor refused", r.get_json().get("ok"), False))
r = client.post("/api/prefs", headers=xhr, json={"hw_hidden": ["throttle", "../x"]})
checks.append(("POST /api/prefs keeps valid hidden notices only", r.get_json().get("hw_hidden"), ["throttle"]))
checks.append(("GET /api/hardware/detail carries hidden notices", client.get("/api/hardware/detail", headers=auth).get_json().get("hidden"), ["throttle"]))
# System pages: admin only, no login refused, POSTs need our XHR, logs by name only, exports scrubbed
for path in ("/api/diagnostics", "/api/users", "/api/inventory", "/api/apt", "/api/power", "/api/logs"):
    checks.append(("GET {} without auth".format(path), client.get(path).status_code in (401, 302), True))
checks.append(("GET /api/diagnostics shape", [g["id"] for g in client.get("/api/diagnostics", headers=auth).get_json()["groups"]],
               ["application", "system", "services", "health", "audit"]))
checks.append(("GET /api/diagnostics bad format", client.get("/api/diagnostics?format=exe", headers=auth).status_code, 400))
checks.append(("GET /api/diagnostics txt leaves out the user name", b"smoke" in client.get("/api/diagnostics?format=txt", headers=auth).data, False))
checks.append(("GET /api/logs path refused", client.get("/api/logs?name=../../etc/passwd", headers=auth).status_code, 404))
checks.append(("GET /api/users counts the login", client.get("/api/users", headers=auth).get_json()["counts"]["dashboard"], 1))
checks.append(("POST /api/power without XHR", client.post("/api/power", headers=auth, json={"action": "cancel"}).status_code, 403))
checks.append(("POST /api/power bad action", client.post("/api/power", headers=xhr, json={"action": "halt"}).status_code, 400))
r = client.post("/api/power", headers=xhr, json={"action": "reboot", "confirm": "not-this-host"})
checks.append(("POST /api/power reboot without the host name", (r.status_code, r.get_json().get("ok")), (200, False)))
checks.append(("POST /api/apt without XHR", client.post("/api/apt", headers=auth, json={"action": "refresh"}).status_code, 403))
checks.append(("POST /api/apt bad action", client.post("/api/apt", headers=xhr, json={"action": "dist-upgrade"}).status_code, 400))
# Network Performance: own XHR only, validated schedule, never without a login
checks.append(("GET /api/netperf without auth", client.get("/api/netperf").status_code in (401, 302), True))
checks.append(("GET /api/netinfo without auth", client.get("/api/netinfo").status_code in (401, 302), True))
checks.append(("GET /api/netperf/history.csv without auth", client.get("/api/netperf/history.csv").status_code in (401, 302), True))
checks.append(("POST /api/netperf without XHR", client.post("/api/netperf", headers=auth, json={"action": "run"}).status_code, 403))
checks.append(("POST /api/netperf bad action", client.post("/api/netperf", headers=xhr, json={"action": "rm"}).status_code, 400))
checks.append(("POST /api/netperf bad schedule", client.post("/api/netperf", headers=xhr, json={"action": "schedule", "interval_h": 999}).status_code, 400))
r = client.post("/api/netperf", headers=xhr, json={"action": "schedule", "enabled": False, "interval_h": 12, "retention_d": 30})
checks.append(("POST /api/netperf schedule saved", (r.status_code, (r.get_json() or {}).get("schedule", {}).get("interval_h")), (200, 12)))
r = client.post("/api/netperf", headers=xhr, json={"action": "run", "server": "../../etc"})
checks.append(("POST /api/netperf bad server refused", (r.status_code, (r.get_json() or {}).get("ok")), (200, False)))
checks.append(("GET /api/netperf bad chart range", client.get("/api/netperf?chart=1y", headers=auth).status_code, 400))
n = client.get("/api/netperf", headers=auth).get_json()
checks.append(("GET /api/netperf shape", all(k in n for k in ("run", "schedule", "history", "next_run", "scheduler", "summary")), True))
checks.append(("GET /api/netperf/history.csv is CSV", client.get("/api/netperf/history.csv", headers=auth).mimetype, "text/csv"))
ni = client.get("/api/netinfo", headers=auth).get_json()
checks.append(("GET /api/netinfo shape", sorted(ni), ["iface", "t", "vnstat"]))
# App Dashboard / Streaming Dashboard: admin only, never an error page, the shape the pages read
checks.append(("GET /api/apps/overview without auth", client.get("/api/apps/overview").status_code in (401, 302), True))
checks.append(("GET /api/streaming without auth", client.get("/api/streaming").status_code in (401, 302), True))
o = client.get("/api/apps/overview?per=25", headers=auth).get_json()
checks.append(("GET /api/apps/overview shape", sorted(k for k in o if k in ("rows", "counts", "summary", "quota", "page", "per")),
               ["counts", "page", "per", "quota", "rows", "summary"]))
c = client.get("/api/apps/catalogue", headers=auth).get_json()
checks.append(("GET /api/apps/catalogue lists apps with commands", bool(c.get("apps")) and all(a["installed"] or a["command"].startswith("sudo box install ") for a in c["apps"]), True))
s_ = client.get("/api/streaming", headers=auth).get_json()
checks.append(("GET /api/streaming shape", sorted(k for k in s_ if k in ("plex", "servers", "stats")), ["plex", "servers", "stats"]))
checks.append(("GET /api/streaming never sends the Plex token", "X-Plex-Token" not in client.get("/api/streaming", headers=auth).get_data(as_text=True), True))
# Fail2Ban Protection: missing data is a state, never an error; changes only from our own XHR, checked first
f = client.get("/api/f2b?range=7d", headers=auth).get_json()
checks.append(("GET /api/f2b explains its state", (f.get("state") in ("not_installed", "no_collector", "ok", "not_running", "old", "stale", "error"), bool(f.get("ledger"))), (True, True)))
checks.append(("GET /api/f2b bad range", client.get("/api/f2b?range=../../etc", headers=auth).status_code, 400))
checks.append(("GET /api/f2b/top bad range", client.get("/api/f2b/top?range=1y", headers=auth).status_code, 400))
for p_ in ("/api/f2b", "/api/f2b/active", "/api/f2b/top", "/api/f2b/ignore"):
    checks.append(("GET {} without auth".format(p_), client.get(p_).status_code in (401, 302), True))
checks.append(("POST /api/f2b/action without XHR", client.post("/api/f2b/action", headers=auth, json={"action": "unban", "ip": "198.51.100.1"}).status_code, 403))
checks.append(("POST /api/f2b/action without auth", client.post("/api/f2b/action", json={"action": "unban"}).status_code in (401, 302), True))
r = client.post("/api/f2b/action", headers=xhr, json={"action": "ban", "ip": "not-an-ip", "jail": "sshd"})
checks.append(("POST /api/f2b/action bad address refused", (r.get_json().get("status"), r.get_json().get("ok")), (400, False)))
r = client.post("/api/f2b/action", headers=dict(xhr, **{"X-Real-IP": "203.0.113.50"}), json={"action": "ban", "ip": "203.0.113.50", "jail": "sshd"},
                environ_base={"REMOTE_ADDR": "127.0.0.1"})
checks.append(("POST /api/f2b/action refuses your own address", (r.get_json().get("ok"), "lock you out" in (r.get_json().get("error") or "")), (False, True)))
r = client.post("/api/f2b/action", headers=xhr, json={"action": "flush"})
checks.append(("POST /api/f2b/action unknown action", (r.status_code, r.get_json().get("status")), (200, 400)))
# installs and removals: only from our own XHR, admin only; without the helper they say why and start nothing
checks.append(("POST /api/box/action without XHR", client.post("/api/box/action", headers=auth, json={"action": "install", "app": "sonarr"}).status_code, 403))
checks.append(("POST /api/box/action without auth", client.post("/api/box/action", json={"action": "install"}).status_code in (401, 302), True))
r = client.post("/api/box/action", headers=xhr, json={"action": "format", "app": "sonarr"})
checks.append(("POST /api/box/action unknown action", r.status_code, 400))
r = client.post("/api/box/action", headers=xhr, json={"action": "install", "app": "../../etc"})
checks.append(("POST /api/box/action bad app refused", (r.get_json().get("ok"), r.get_json().get("job")), (False, None)))
r = client.get("/api/box/log?id=../../etc/passwd", headers=auth)
checks.append(("GET /api/box/log bad id", r.status_code, 404))
r = client.get("/api/box", headers=auth).get_json()
checks.append(("GET /api/box shape", sorted(k for k in r if k in ("available", "apps", "jobs", "current", "copies", "keep_days")),
               ["apps", "available", "copies", "current", "jobs", "keep_days"]))
for name, got, want in checks:
    print("{!s:>5} {} (expect {})".format(got if not isinstance(got, dict) else "ok" if got == want else got, name, want if not isinstance(want, dict) else "ok"))
    bad += got != want
sys.exit(1 if bad else 0)

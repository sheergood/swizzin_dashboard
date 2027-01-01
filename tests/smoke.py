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
                         ("/api/temps", True), ("/api/temps?range=30d", True), ("/api/temps?range=../../x", True),
                         ("/api/metrics", True), ("/api/metrics?range=7d&series=cpu,net", True),
                         ("/api/metrics?range=365d&series=disk,load", True), ("/api/metrics?range=5m&end=1700000000", True)]:
    r = client.get(path, headers=auth if needs_auth else {})
    ok = r.status_code == 200
    print("{:4} {}".format(r.status_code, path))
    bad += not ok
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
checks.append(("GET / with /login?next= referrer gets 401 challenge", client.get("/", headers={"Referer": "http://localhost/login?next=/fbquantum/"}).status_code, 401))
checks.append(("GET / with bad Bearer token does not 500", client.get("/", headers={"Authorization": "Bearer not-a-token"}).status_code in (302, 401), True))
checks.append(("GET / with bad access_token does not 500", client.get("/?access_token=not-a-token").status_code in (302, 401), True))
checks.append(("GET /api/weather missing coords -> 400", client.get("/api/weather", headers=auth).status_code, 400))
checks.append(("GET /api/weather NaN coords -> 400", client.get("/api/weather?lat=nan&lon=0", headers=auth).status_code, 400))
checks.append(("GET /stats/network when SHAREDSERVER=False -> 404", client.get("/stats/network", headers=auth).status_code, 404))
checks.append(("GET /logout renders themed page", b"Signed out" in client.get("/logout", headers=auth).data, True))
# metrics history: a missing collector database is a message, never an error; bad ranges are refused
m = client.get("/api/metrics?range=24h&series=cpu", headers=auth).get_json()
checks.append(("GET /api/metrics answers with available + span", ("available" in m, m.get("span")), (True, 86400)))
checks.append(("GET /api/metrics without its database explains", bool(m.get("available") or m.get("message")), True))
checks.append(("GET /api/metrics bad range", client.get("/api/metrics?range=../../etc", headers=auth).status_code, 400))
checks.append(("GET /api/metrics without auth", client.get("/api/metrics").status_code in (401, 302), True))
# per-app use (swizzin sheergood-33): the list is the admin's; tile figures are for everyone, their own apps only
a = client.get("/api/metrics/apps?range=24h", headers=auth)
checks.append(("GET /api/metrics/apps answers (a message without the database)",
               (a.status_code, "available" in (a.get_json() or {})), (200, True)))
checks.append(("GET /api/metrics/apps bad range", client.get("/api/metrics/apps?range=../x", headers=auth).status_code, 400))
u = client.get("/api/apps/usage", headers=auth)
checks.append(("GET /api/apps/usage gives figures per app", (u.status_code, isinstance((u.get_json() or {}).get("apps"), dict)),
               (200, True)))
checks.append(("GET /api/apps/usage without auth", client.get("/api/apps/usage").status_code in (401, 302), True))
is_admin = swizzin._is_admin
swizzin._is_admin = lambda user: False             # as another user of a shared server
try:
    checks.append(("GET /api/metrics/apps as a non-admin", client.get("/api/metrics/apps?range=24h", headers=auth).status_code, 403))
    checks.append(("GET /api/apps/usage as a non-admin", client.get("/api/apps/usage", headers=auth).status_code, 200))
finally:
    swizzin._is_admin = is_admin
for name, got, want in checks:
    print("{!s:>5} {} (expect {})".format(got if not isinstance(got, dict) else "ok" if got == want else got, name, want if not isinstance(want, dict) else "ok"))
    bad += got != want
sys.exit(1 if bad else 0)

#!/usr/bin/env python
#Prep the websockets with eventlet workers
import eventlet
eventlet.monkey_patch()

import flask
from core.htpasswd import HtPasswdAuth
from core.middleware import PrefixMiddleware
from flask_socketio import SocketIO, emit
from threading import Thread, Lock
from packaging import version
import os
import core.config
import requests
import time
from werkzeug.middleware.proxy_fix import ProxyFix
import calendar
import hashlib
import re
import secrets
import logging

logging.basicConfig(level=logging.WARN)

async_mode = None

#Prep flask
app = flask.Flask(__name__)
app.wsgi_app = ProxyFix(app.wsgi_app)

#Config the app
app.config.from_object('core.config.Config')
app.config.from_pyfile('swizzin.cfg', silent=True)
admin_user = app.config['ADMIN_USER']
htpasswd = HtPasswdAuth(app)

#Config the base url
if app.config['URLBASE'] == "/":
    app.config['URLBASE'] = ""

def _signing_secret():
    """The token-signing secret must not be the public default; make one per install."""
    if app.config.get('FLASK_SECRET') not in (None, "", "What's the password?"):
        return app.config['FLASK_SECRET']
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.flask_secret')
    try:
        with open(path) as f:
            v = f.read().strip()
        if len(v) >= 32:
            return v
    except OSError:
        pass
    v = secrets.token_hex(32)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            f.write(v)
    except OSError:
        pass   # still random for this run; tokens just don't survive a restart
    return v
app.config['FLASK_SECRET'] = _signing_secret()

app.wsgi_app = PrefixMiddleware(app.wsgi_app, prefix=app.config['URLBASE'])
socketio = SocketIO(app,  path='{}/socket.io'.format(app.config['URLBASE']), async_mode=async_mode)

#Config rate limiting
_auth_cache = {}

def _valid_basic():
    """True when the request carries a valid swizzin login (Basic auth). Cached 5 min per
    login + htpasswd version: htpasswd hashes are deliberately slow and the dashboard polls."""
    a = flask.request.authorization
    if not a or not a.username or not a.password:
        return False
    try:
        stamp = os.stat(app.config['FLASK_HTPASSWD_PATH']).st_mtime
    except OSError:
        stamp = 0
    key = hashlib.sha256("{}\0{}\0{}".format(a.username, a.password, stamp).encode()).hexdigest()
    now = time.time()
    hit = _auth_cache.get(key)
    if hit and now - hit[1] < 300:
        return hit[0]
    ok = bool(htpasswd.users.check_password(a.username, a.password))
    if len(_auth_cache) > 512:
        _auth_cache.clear()
    _auth_cache[key] = (ok, now)
    return ok

#Config rate limiting
def check_authorization():
    # Signed-in users are never rate limited. Only a *valid* login counts: exempting any request
    # that merely had an Authorization header let password guessing run without a limit.
    try:
        return _valid_basic()
    except Exception:
        return False


if app.config['RATELIMIT_ENABLED'] == True:
    from flask_limiter import Limiter
    from flask_limiter.util import get_remote_address
    limiter = Limiter(
        get_remote_address,
        app=app,
        default_limits=[app.config['RATELIMIT_DEFAULT']],
        default_limits_exempt_when=check_authorization,
        default_limits_per_method=True
    )

from core.util import *
import core.hardware as hw
import core.diskuse as diskuse
import core.temps as temps
import core.place as place
import core.specs as specs
import core.plex as plex
import core.speedtest as speedtest
import core.prefs as prefs
import core.ipcountry as ipcountry
import core.uptime as uptime
import core.arr as arr
import core.updates as updates
import core.health as health
import core.metrics as metrics

#Prepare the background threads
thread = None
thread_lock = Lock()
thread2 = None
thread2_lock = Lock()


#Background thread functions
def current_speed(app):
    """ Thread for interface speed """
    #Modified for our uses from https://stackoverflow.com/a/26853086
    with app.app_context():
        #print("Starting current speed for", interface)
        interface = get_default_interface()
        (tx_prev, rx_prev, total_prev) = (0, 0, 0)
        while(True):
            tx = get_nic_bytes('tx', interface)
            rx = get_nic_bytes('rx', interface)
            total = tx + rx
            if tx_prev > 0:
                tx_speed = tx - tx_prev
                #print('TX: ', tx_speed, 'bps')
                tx_speed = str(GetHumanReadableBi(tx_speed)) + "/s"
            if rx_prev > 0:
                rx_speed = rx - rx_prev
                #print('RX: ', rx_speed, 'bps')
                rx_speed = str(GetHumanReadableBi(rx_speed)) + "/s"
            if total_prev > 0:
                total_speed = total - total_prev
                #print("TOTAL: ', total_speed, 'bps')
                total_speed = str(GetHumanReadableBi(total_speed)) + "/s"
                emit('speed', {'interface': interface, 'tx': tx_speed, 'rx': rx_speed, 'total': total_speed}, namespace='/websocket', broadcast=True)
            time.sleep(1)
            tx_prev = tx
            rx_prev = rx
            total_prev = total

def io_wait(app):
    """ Thread for iowait emission """
    #https://stackoverflow.com/a/7299268
    tick = os.sysconf(os.sysconf_names['SC_CLK_TCK'])
    numcpu = os.cpu_count()
    interval = 10
    with app.app_context():
        while(True):
            readstats = open('/proc/stat')
            procstats = readstats.readlines()[0].split()
            user, nice, sys, idle, iowait, irq, sirq = ( float(procstats[1]), float(procstats[2]),
                                            float(procstats[3]), float(procstats[4]),
                                            float(procstats[5]), float(procstats[6]),
                                            float(procstats[7]) )
            readstats.close()
            time.sleep(interval)
            readstats = open('/proc/stat')
            procstats = readstats.readlines()[0].split()
            userd, niced, sysd, idled, iowaitd, irqd, sirqd = ( float(procstats[1]), float(procstats[2]),
                                            float(procstats[3]), float(procstats[4]),
                                            float(procstats[5]), float(procstats[6]),
                                            float(procstats[7]) )
            readstats.close()
            iowait = '{0:.1f}'.format(((iowaitd - iowait)* 100 / tick ) / numcpu / interval)
            #times = psutil.cpu_times_percent(interval=10)
            emit('iowait', {'iowait': iowait}, namespace='/websocket', broadcast=True)


@app.before_request
def reload_htpasswd():
    """ 
    This function ensures htpasswd is reloaded and up-to-date before every request.
    """ 
    htpasswd.load_users(app)

#@app.after_request
#def apply_headers(response):
#    if flask.request.referrer == "{}login".format(flask.request.host_url):
#        response.headers["WWW-Authenticate"] = 'basic realm="{0}"'.format(current_app.config['FLASK_AUTH_REALM'])
#    if flask.request.referrer == "{}login/auth".format(flask.request.host_url):
#        response.headers["WWW-Authenticate"] = 'basic realm="{0}"'.format(current_app.config['FLASK_AUTH_REALM'])
#    if flask.request.referrer == "{}logout".format(flask.request.host_url):
#        response.headers["WWW-Authenticate"] = 'basic realm="{0}"'.format(current_app.config['FLASK_AUTH_REALM'])
#    return response

@app.errorhandler(401)
def unauthorized(e):
    if app.config['FORMS_LOGIN']:
        if app.config['URLBASE'] == "":
            urlbase = app.config['URLBASE']
        elif app.config['URLBASE'].startswith("/"):
            urlbase = app.config['URLBASE'][1:]
        if not urlbase == "" and not urlbase.endswith("/"):
            urlbase = urlbase + "/"
        if flask.request.referrer == "{host}{urlbase}login".format(host=flask.request.host_url, urlbase=urlbase):
            return authenticate()
        elif flask.request.referrer == "{host}{urlbase}login/auth".format(host=flask.request.host_url, urlbase=urlbase):
            return authenticate()
        elif flask.request.headers.get('X-Requested-With') == 'XMLHttpRequest':
            return "UNAUTHORIZED", 401
        else:
            return flask.redirect(flask.url_for('login'))
    else:
        return authenticate()

def authenticate():
    """
    Sends a 401 response that enables basic auth
    """
    return flask.Response(
        'Could not verify your access level for that URL.\n'
        'You have to login with proper credentials',
        401,
        {'WWW-Authenticate': 'basic realm="{0}"'.format(
            current_app.config['FLASK_AUTH_REALM']
        )}
    )

@app.url_defaults
def _static_version(endpoint, values):
    """Every static file link carries its file's modification time (?v=...), so after a panel update the
    browser fetches the new JS/CSS at once instead of running a cached copy against the new page."""
    if endpoint != 'static':
        return
    name = values.get('filename') or ''
    if not name or name.endswith('/') or 'v' in values:
        return
    try:
        values['v'] = int(os.stat(os.path.join(app.static_folder, name)).st_mtime)
    except (OSError, ValueError):
        pass

@app.after_request
def _security_headers(r):
    h = r.headers
    h.setdefault('X-Frame-Options', 'SAMEORIGIN')        # no clickjacking of the service buttons
    h.setdefault('X-Content-Type-Options', 'nosniff')
    h.setdefault('Referrer-Policy', 'same-origin')
    if flask.request.path.startswith(('/api/', '/apps/', '/stats/')) and r.mimetype == 'application/json':
        h.setdefault('Cache-Control', 'no-store')
    return r

def _same_site_xhr():
    """State-changing requests must come from our own pages. The browser attaches the saved Basic
    login to any request, so without this another website could press our buttons; it can't add
    X-Requested-With without a CORS preflight, which we never answer."""
    if flask.request.headers.get('X-Requested-With') != 'XMLHttpRequest':
        return False
    origin = flask.request.headers.get('Origin')
    return not origin or origin.split('://', 1)[-1] == flask.request.host

#Begin routes
@app.route('/')
@htpasswd.required
def index(user):
    #global thread
    #if thread is None:
    #    thread = Thread(target=current_speed)
    #    thread.start()
    pages = generate_page_list(user)
    mounts = get_mounts()
    if os.path.isfile("/install/.quota.lock"):
        quota = True
    else:
        quota = False
    if os.path.isfile("/install/.sbio.lock"):
        vendor = "sbio"
    else:
        vendor = "swizzin"
    return flask.render_template('index.html', title='{user} - swizzin'.format(user=user), user=user, pages=pages, quota=quota, vendor=vendor, mounts=mounts, admin=_is_admin(user), prefs=prefs.get(app.config, user),
                                 page_modules=_page_modules())

def _page_modules():
    """Every static/js/page-<name>.js is linked on the dashboard (with static/css/page-<name>.css when it
    exists), in name order, so a new page is just its own files: see static/js/README.md."""
    out = []
    try:
        names = sorted(os.listdir(os.path.join(app.static_folder, 'js')))
    except OSError:
        names = []
    for n in names:
        m = re.match(r'^page-([a-z][a-z0-9-]*)\.js$', n)
        if m:
            css = os.path.isfile(os.path.join(app.static_folder, 'css', 'page-{}.css'.format(m.group(1))))
            out.append({"name": m.group(1), "css": css})
    return out

@app.route('/classic')
@htpasswd.required
def classic(user):
    pages = generate_page_list(user)
    mounts = get_mounts()
    quota = os.path.isfile("/install/.quota.lock")
    vendor = "sbio" if os.path.isfile("/install/.sbio.lock") else "swizzin"
    return flask.render_template('classic.html', title='{user} - swizzin dashboard'.format(user=user), user=user, pages=pages, quota=quota, vendor=vendor, mounts=mounts, async_mode=socketio.async_mode)

def _is_admin(user):
    return user == admin_user or not app.config['SHAREDSERVER']

import functools

def _api(fn):
    """Admin-only JSON endpoint that never takes the panel down: errors come back as JSON."""
    @functools.wraps(fn)
    def wrapper(user, *a, **k):
        if not _is_admin(user):
            return flask.jsonify({"error": "forbidden"}), 403
        try:
            out = fn(user, *a, **k)
            if isinstance(out, tuple):                 # (body, status)
                return flask.jsonify(out[0]), out[1]
            return flask.jsonify(out)
        except Exception as e:
            app.logger.exception("panel api %s failed", flask.request.path)
            return flask.jsonify({"error": "{}: {}".format(type(e).__name__, e)}), 500
    return wrapper

@app.route('/api/system')
@htpasswd.required
@_api
def api_system(user):
    return hw.system()

@app.route('/api/live')
@htpasswd.required
@_api
def api_live(user):
    return hw.live()

@app.route('/api/storage')
@htpasswd.required
@_api
def api_storage(user):
    return {"mounts": hw.mounts_usage(get_mounts()), "drives": hw.drives(), "raid": hw.raid()}

@app.route('/api/diskuse')
@htpasswd.required
@_api
def api_diskuse(user):
    """Disk history (30 days), growth forecast and what's using each filesystem (core/diskuse.py)."""
    return diskuse.get(get_mounts(), app.config)

@app.route('/api/temps')
@htpasswd.required
@_api
def api_temps(user):
    """Every sensor now and the trend per group over ?range=1h|24h|7d|30d (core/temps.py)."""
    return temps.get(flask.request.args.get("range", "24h"))

@app.route('/api/place')
@htpasswd.required
@_api
def api_place(user):
    return place.place(app.config, hw._default_iface())

@app.route('/api/weather')
@htpasswd.required
@_api
def api_weather(user):
    return {"weather": place.device_weather(app.config, flask.request.args["lat"], flask.request.args["lon"])}

@app.route('/api/fail2ban')
@htpasswd.required
@_api
def api_fail2ban(user):
    d = hw.fail2ban()
    if d.get("available"):
        recent = d.get("recent") or []
        counts = d.pop("ips_7d", None)
        window = "7d"
        if not isinstance(counts, list):        # older collector: count what the recent list has
            window, tally = "recent", {}
            for b in recent:
                tally[b.get("ip")] = tally.get(b.get("ip"), 0) + 1
            counts = list(tally.items())
        counts = [(c[0], int(c[1])) for c in counts[:500] if isinstance(c, (list, tuple)) and len(c) == 2]
        failing = d.get("failing") if isinstance(d.get("failing"), list) else []
        cc = ipcountry.countries({ip for ip, _ in counts} | {b.get("ip") for b in recent} |
                                 {f.get("ip") for f in failing if isinstance(f, dict)}, app.config)
        for b in recent:
            b["cc"] = cc.get(b.get("ip"))
        for f in failing:
            if isinstance(f, dict):
                f["cc"] = cc.get(f.get("ip"))
        top, other, unknown = ipcountry.summarize(counts, cc)
        d["countries"] = {"top": top, "other": other, "unknown": unknown, "window": window,
                          "lookups": bool(app.config.get("PLACE_LOOKUPS", True))}
    return d

@app.route('/api/procs')
@htpasswd.required
@_api
def api_procs(user):
    return hw.processes()

@app.route('/api/traffic')
@htpasswd.required
@_api
def api_traffic(user):
    return hw.traffic()

@app.route('/api/specs')
@htpasswd.required
@_api
def api_specs(user):
    return specs.specs(app.config)

@app.route('/api/plex')
@htpasswd.required
@_api
def api_plex(user):
    return plex.now_playing(app.config)

@app.route('/api/speedtest', methods=['GET', 'POST'])
@htpasswd.required
@_api
def api_speedtest(user):
    if flask.request.method == 'POST':
        # The browser sends cached Basic credentials with any request, so a plain cross-site form
        # could start a 2 GB transfer. Require the header only our own XHR sets (a cross-site page
        # can't add it without a CORS preflight, which we never answer) and a matching Origin.
        if not _same_site_xhr():
            return {"error": "forbidden"}, 403
        ok, msg = speedtest.start(app.config)
        st = speedtest.status(app.config)
        st["started_now"], st["message"] = ok, msg
        return st
    return speedtest.status(app.config)

@app.route('/api/prefs', methods=['GET', 'POST'])
@htpasswd.required
def api_prefs(user):
    if flask.request.method == 'POST':
        if not _same_site_xhr():
            return flask.jsonify({"error": "forbidden"}), 403
        data = flask.request.get_json(silent=True)
        try:
            return flask.jsonify(prefs.update(app.config, user, data))
        except OSError as e:
            app.logger.warning("couldn't save preferences: %s", e)
            return flask.jsonify({"error": "couldn't save preferences"}), 500
    return flask.jsonify(prefs.get(app.config, user))

@app.route('/api/media')
@htpasswd.required
@_api
def api_media(user):
    return arr.media(app.config)

@app.route('/api/updates', methods=['GET', 'POST'])
@htpasswd.required
@_api
def api_updates(user):
    """App updates.
    GET: status; ?log=<app> (current job's log); ?history=1[&app=<app>][&failed=1]; ?hlog=<history id>
    POST {"action": ...}: check | upgrade (app, major) | rollback (app) | hold / release (app) | hide / unhide (app)"""
    if flask.request.method == 'POST':
        if not _same_site_xhr():
            return {"error": "forbidden"}, 403
        data = flask.request.get_json(silent=True)
        data = data if isinstance(data, dict) else {}
        action = data.get('action')
        name = str(data.get('app') or '')[:40]
        if action == 'check':
            ok, msg = updates.check(app.config)
        elif action == 'upgrade':
            ok, msg = updates.upgrade(app.config, name, major=data.get('major') is True, user=user)
        elif action == 'rollback':
            ok, msg = updates.rollback(app.config, name, user=user)
        elif action in ('hold', 'release'):
            ok, msg = updates.hold(app.config, name, action == 'hold', user=user)
        elif action in ('hide', 'unhide'):
            ok, msg = updates.hide(app.config, name, action == 'hide')
        else:
            return {"error": "unknown action"}, 400
        st = updates.status(app.config)
        st["ok"], st["message"] = ok, msg
        return st
    args = flask.request.args
    if args.get('history') is not None:
        return updates.history(app.config, app=(args.get('app') or '')[:40] or None, failed=args.get('failed') == '1')
    if args.get('hlog') is not None:
        return {"id": args.get('hlog')[:40], "log": updates.history_log(app.config, args.get('hlog')[:40])}
    name = args.get('log')
    if name is not None:
        return {"app": name[:40], "log": updates.log(app.config, name[:40])}
    return updates.status(app.config)

@app.route('/api/health')
@htpasswd.required
@_api
def api_health(user):
    """Overview: health score, status per area, what needs attention and how fresh each collector's data is
    (core/health.py; cached 20 s, ?fresh=1 from the Refresh button)."""
    def names():
        return {p["name"]: p["pretty_name"] for p in generate_page_list(user)}
    return health.get(app.config, get_mounts(), lambda: apps_status(user), names,
                      fresh=flask.request.args.get("fresh") == "1")

@app.route('/api/metrics')
@htpasswd.required
@_api
def api_metrics(user):
    """Telemetry history from swizzin's metrics collector (core/metrics.py):
    ?range=5m|15m|1h|6h|24h|7d|30d (or e.g. 90m) &series=cpu,load,mem,swap,net,disk,procs &end=<unix time>"""
    a = flask.request.args
    return metrics.get(app.config, a.get("range"), a.get("series"), a.get("end"))

@app.route('/api/uptime')
@htpasswd.required
@_api
def api_uptime(user):
    try:
        installed = [a["name"] for a in apps_status(user)]
    except Exception:
        installed = None
    return uptime.report(app.config, installed)

# --- System: diagnostics, users, inventory, system packages (APT), power, logs, audit log ---
import core.audit as audit
import core.diag as diag
import core.users as users
import core.inventory as inventory
import core.apt as aptpkg
import core.power as power
import core.logs as logs

audit.configure(app.config)        # audit.jsonl next to prefs.json; other panel code calls audit.record(...)
diag.install_ring()                # the panel's newest warnings and errors, for Diagnostics and the log viewer

@app.after_request
def _note_last_seen(r):
    """Users page "last seen": a signed-in request notes its user's time, at most once a minute per user
    (core/users.py). Only the time is kept; never the address. Never affects the response."""
    try:
        a = flask.request.authorization
        if a and a.username and r.status_code < 400 and users.due(a.username) and _valid_basic():
            users.touch(app.config, a.username)
    except Exception:
        pass
    return r

def _admin_file(fn):
    """Like _api for routes that may answer with a file (text, zip) instead of JSON."""
    @functools.wraps(fn)
    def wrapper(user, *a, **k):
        if not _is_admin(user):
            return flask.jsonify({"error": "forbidden"}), 403
        try:
            out = fn(user, *a, **k)
            if isinstance(out, flask.Response):
                return out
            if isinstance(out, tuple):
                return flask.jsonify(out[0]), out[1]
            return flask.jsonify(out)
        except Exception as e:
            app.logger.exception("panel api %s failed", flask.request.path)
            return flask.jsonify({"error": "{}: {}".format(type(e).__name__, e)}), 500
    return wrapper

def _diag_ctx(user, fresh=False):
    def names():
        return {p["name"]: p["pretty_name"] for p in generate_page_list(user)}
    try:
        h = health.get(app.config, get_mounts(), lambda: apps_status(user), names, fresh=fresh)
    except Exception:
        h = None
    try:
        mounts = get_mounts()
    except Exception:
        mounts = []
    return {"cfg": app.config, "host": power.hostname(), "mounts": mounts, "health": h}

@app.route('/api/diagnostics')
@htpasswd.required
@_admin_file
def api_diagnostics(user):
    """The diagnostics report (core/diag.py): ?format=json (default) | txt | zip, &advanced=1 for full detail,
    &share=1 for the JSON with addresses and user names taken out (txt and zip always are), &download=1."""
    a = flask.request.args
    fmt_ = a.get('format', 'json')
    if fmt_ not in ('json', 'txt', 'zip'):
        return {"error": "format must be json, txt or zip"}, 400
    report = diag.collect(_diag_ctx(user, a.get('fresh') == '1'), advanced=a.get('advanced') == '1')
    names = diag.scrub_names(htpasswd.users.users())
    stamp = time.strftime('%Y%m%d-%H%M', time.gmtime(report["t"]))
    base = "swizzin-diagnostics-{}-{}".format(re.sub(r'[^A-Za-z0-9.-]', '', report.get("host") or "server")[:40], stamp)
    if fmt_ == 'json':
        if a.get('share') == '1' or a.get('download') == '1':
            report = diag.shareable(report, names)
        if a.get('download') == '1':
            r = flask.Response(flask.json.dumps(report, indent=1), mimetype='application/json')
            r.headers['Content-Disposition'] = 'attachment; filename="{}.json"'.format(base)
            return r
        return report
    if fmt_ == 'txt':
        r = flask.Response(diag.text(diag.shareable(report, names)), mimetype='text/plain')
        if a.get('download') == '1':
            r.headers['Content-Disposition'] = 'attachment; filename="{}.txt"'.format(base)
    else:
        r = flask.Response(diag.bundle(report, names), mimetype='application/zip')
        r.headers['Content-Disposition'] = 'attachment; filename="{}.zip"'.format(base)
    r.headers['Cache-Control'] = 'no-store'
    return r

@app.route('/api/users')
@htpasswd.required
@_api
def api_users(user):
    """Panel logins with role, last seen and quota; the server's people accounts (core/users.py)."""
    return users.get(app.config, htpasswd.users.users(), admin_user, bool(app.config['SHAREDSERVER']))

@app.route('/api/inventory')
@htpasswd.required
@_api
def api_inventory(user):
    """OS, kernel and the versions of core software (core/inventory.py; cached 10 min, ?fresh=1 asks again)."""
    return inventory.get(fresh=flask.request.args.get('fresh') == '1')

@app.route('/api/apt', methods=['GET', 'POST'])
@htpasswd.required
@_api
def api_apt(user):
    """System packages (core/apt.py). GET: the upgradable list, refresh / upgrade state (?log=1 adds the upgrade's
    log, ?fresh=1 lists again). POST {"action": "refresh"} | {"action": "upgrade", "count": n confirmed}."""
    if flask.request.method == 'POST':
        if not _same_site_xhr():
            return {"error": "forbidden"}, 403
        data = flask.request.get_json(silent=True)
        data = data if isinstance(data, dict) else {}
        action = data.get('action')
        if action == 'refresh':
            ok, msg = aptpkg.refresh(app.config, user)
        elif action == 'upgrade':
            n = data.get('count')
            ok, msg = aptpkg.upgrade(app.config, user, n if isinstance(n, int) and not isinstance(n, bool) else None)
        else:
            return {"error": "unknown action"}, 400
        st = aptpkg.status(app.config, with_log=True)
        st["ok"], st["message"] = ok, msg
        return st
    a = flask.request.args
    return aptpkg.status(app.config, fresh=a.get('fresh') == '1', with_log=a.get('log') == '1')

@app.route('/api/power', methods=['GET', 'POST'])
@htpasswd.required
@_api
def api_power(user):
    """A pending restart / power-off (core/power.py). POST {"action": "reboot"|"poweroff", "confirm": host name}
    or {"action": "cancel"}."""
    if flask.request.method == 'POST':
        if not _same_site_xhr():
            return {"error": "forbidden"}, 403
        data = flask.request.get_json(silent=True)
        data = data if isinstance(data, dict) else {}
        action = data.get('action')
        if action not in power.ACTIONS:
            return {"error": "unknown action"}, 400
        ok, msg, st = power.act(app.config, action, user, str(data.get('confirm') or '')[:255])
        out = dict(st or power.status(app.config))
        out["ok"], out["message"] = ok, msg
        return out
    return power.status(app.config, fresh=flask.request.args.get('fresh') == '1')

@app.route('/api/logs')
@htpasswd.required
@_api
def api_logs(user):
    """Without ?name: the logs the viewer offers. ?name=<log>&tail=<lines>[&offset=<from>]: its end, or what
    was added after offset (follow mode). Names only, from core/logs.py's own list: never a path."""
    a = flask.request.args
    name = a.get('name')
    if not name:
        return {"logs": logs.available(app.config)}
    out = logs.read(app.config, name[:60], a.get('tail', 200), a.get('offset'))
    if out.get("error") == "Unknown log":
        return out, 404
    return out


# --- Hardware and RAID arrays (Storage) ---
import core.hwdetail as hwdetail
_hw_sampler = {"on": False}

@app.route('/api/hardware/detail')
@htpasswd.required
@_api
def api_hardware_detail(user):
    """Hardware: platform, CPU (governor, temperatures, fans, throttling, vulnerabilities, crash dumps),
    memory (modules, ECC, page cache) and notices, plus the notices this user hid (core/hwdetail.py; 10 s cache)."""
    if not _hw_sampler["on"] and app.config.get("HW_SAMPLER", True):
        _hw_sampler["on"] = True      # from now on, one throttle-counter sample a minute (15-minute counts)
        socketio.start_background_task(hwdetail.sampler_loop, socketio.sleep)
    d = dict(hwdetail.detail(fresh=flask.request.args.get("fresh") == "1"))
    d["hidden"] = prefs.get(app.config, user).get("hw_hidden", [])
    return d

@app.route('/api/hardware/raid')
@htpasswd.required
@_api
def api_hardware_raid(user):
    """Software RAID: every md array and ZFS pool with its members' state and SMART, and rebuild progress."""
    return hwdetail.raid_detail(fresh=flask.request.args.get("fresh") == "1")

@app.route('/api/hardware/action', methods=['POST'])
@htpasswd.required
@_api
def api_hardware_action(user):
    """POST {"action": "governor" | "profile", "value": name} or {"action": "drop-caches"}: runs swizzin's
    panel-power helper as root (sudo). The page asks for confirmation first."""
    if not _same_site_xhr():
        return {"error": "forbidden"}, 403
    data = flask.request.get_json(silent=True)
    data = data if isinstance(data, dict) else {}
    act = data.get("action")
    if act not in ("governor", "profile", "drop-caches"):
        return {"error": "unknown action"}, 400
    value = data.get("value")
    body, status = hwdetail.action(app.config, act, str(value)[:40] if value is not None else None)
    app.logger.info("hardware action %s %s by %s: %s", act, value if act != "drop-caches" else "",
                    user, body.get("message"))
    return body, status
# --- Network Performance and Network ---
import core.netperf as netperf
import core.netinfo as netinfo

def _int_arg(name, default):
    try:
        return int(flask.request.args.get(name, default))
    except (TypeError, ValueError):
        return default

@app.route('/api/netperf', methods=['GET', 'POST'])
@htpasswd.required
@_api
def api_netperf(user):
    """Speed tests (core/netperf.py, core/speedtest.py).
    GET: state, schedule and one page of history (?page=&per=&trigger=manual|scheduled); ?only=run (the
    running test and its console); ?chart=7d|30d|90d|365d|all (down/up/latency over time); ?servers=1
    (M-Lab servers on offer for the picker, &fresh=1 to ask again).
    POST {"action": "run", "server": null|"<machine>"} | {"action": "schedule", "enabled", "interval_h", "retention_d"}"""
    a = flask.request.args
    if flask.request.method == 'POST':
        if not _same_site_xhr():
            return {"error": "forbidden"}, 403
        data = flask.request.get_json(silent=True)
        data = data if isinstance(data, dict) else {}
        action = data.get('action')
        if action == 'run':
            server = data.get('server')
            ok, msg = netperf.run(app.config, server if isinstance(server, str) and server else None)
            app.logger.info("speed test %s by %s: %s", "started" if ok else "refused", user, msg)
            out = {"run": netperf.run_state(app.config)}
            out["ok"], out["message"] = ok, msg
            return out
        if action == 'schedule':
            res, err = netperf.save_schedule(app.config, data)
            if err:
                return {"error": err}, 400
            app.logger.info("speed test schedule saved by %s", user)
            st = netperf.state(app.config, _int_arg('page', 1), _int_arg('per', netperf.PER_PAGE), a.get('trigger'))
            st["ok"], st["removed"] = True, res["removed"]
            return st
        return {"error": "unknown action"}, 400
    if a.get('only') == 'run':
        return {"run": netperf.run_state(app.config), "now": int(time.time())}
    if a.get('chart') is not None:
        c = netperf.chart(app.config, a.get('chart'))
        return ({"chart": c} if c else ({"error": "range must be 7d, 30d, 90d, 365d or all"}, 400))
    if a.get('servers') is not None:
        return netperf.servers(app.config, fresh=a.get('fresh') == '1')
    return netperf.state(app.config, _int_arg('page', 1), _int_arg('per', netperf.PER_PAGE), a.get('trigger'))

@app.route('/api/netperf/history.csv')
@htpasswd.required
def api_netperf_csv(user):
    """Every test in the history as CSV, oldest first (admin only)."""
    if not _is_admin(user):
        return flask.jsonify({"error": "forbidden"}), 403
    try:
        body = netperf.to_csv(netperf.history(app.config).since())
    except Exception as e:
        app.logger.exception("speed test CSV failed")
        return flask.jsonify({"error": "{}: {}".format(type(e).__name__, e)}), 500
    r = flask.Response(body, mimetype='text/csv')
    r.headers['Content-Disposition'] = 'attachment; filename="swizzin-speedtests-{}.csv"'.format(time.strftime('%Y-%m-%d'))
    r.headers['Cache-Control'] = 'no-store'
    return r

@app.route('/api/netinfo')
@htpasswd.required
@_api
def api_netinfo(user):
    """The main interface (link, MTU, MAC, addresses, gateways, counters) and vnStat's hourly, daily, monthly
    and top-day tables (core/netinfo.py; vnStat cached 60 s, ?fresh=1 from the Refresh button)."""
    return netinfo.get(fresh=flask.request.args.get('fresh') == '1')

def start_netperf_scheduler():
    """The speed test schedule's checker. Started by the server entry points (below, and wsgi.py), not on
    import, so tests and tools that import the panel don't run it. Every panel process starts one; only
    the holder of the lock file acts (core/netperf.py)."""
    if app.config.get('NETPERF_SCHEDULER', True):
        netperf.ensure_scheduler(app.config, socketio.start_background_task)
# --- App Dashboard and Streaming Dashboard ---
import core.appdash as appdash
import core.streaming as streaming

@app.route('/api/apps/overview')
@htpasswd.required
@_api
def api_apps_overview(user):
    """App Dashboard (core/appdash.py): installed apps with state, version, address, CPU / memory of their
    service and 24 h uptime. ?filter=all|running|stopped|updates &q= &sort=name|status|category|version|cpu|mem
    &desc=1 &page= &per=10|25|50. Start / stop / restart stay on POST /apps/service."""
    a = flask.request.args
    rows = appdash.overview(app.config, user, flask.request.host, lambda: generate_page_list(user),
                            lambda: apps_status(user), lambda: updates.status(app.config),
                            lambda names: uptime.report(app.config, names))
    out = appdash.query(rows, a.get("filter"), a.get("q"), a.get("sort"), a.get("desc") == "1",
                        a.get("page"), a.get("per"))
    appdash.with_icons(out["rows"], os.path.join(app.static_folder, 'img', 'apps'))
    out["summary"] = appdash.summary(rows)
    appdash.with_icons(out["summary"]["download_clients"], os.path.join(app.static_folder, 'img', 'apps'))
    try:
        names = htpasswd.users.users()
    except Exception:
        names = [user]
    out["quota"] = appdash.quotas(names)
    out["t"] = int(time.time())
    return out

@app.route('/api/apps/catalogue')
@htpasswd.required
@_api
def api_apps_catalogue(user):
    """Every app swizzin can install, installed or not, with the `sudo box install <app>` to run."""
    c = appdash.catalogue(urls={p["name"]: p["url"] for p in generate_page_list(user) if p.get("url")})
    appdash.with_icons(c["apps"], os.path.join(app.static_folder, 'img', 'apps'), key="name")
    return c

@app.route('/api/streaming')
@htpasswd.required
@_api
def api_streaming(user):
    """Streaming Dashboard (core/streaming.py): Plex sessions, libraries, recently added, servers.
    ?history=1 [&days=1..30]: Plex watch history instead."""
    a = flask.request.args
    if a.get("history") == "1":
        try:
            days = min(max(int(a.get("days", streaming.HISTORY_DAYS)), 1), 30)
        except ValueError:
            days = streaming.HISTORY_DAYS
        return streaming.history(app.config, days)
    return streaming.get(app.config)
# --- Fail2Ban Protection ---
import core.f2b as f2b

def _f2b_you():
    """The addresses the admin is browsing from (behind nginx: X-Real-IP / X-Forwarded-For, trusted only
    from loopback). The panel never bans these."""
    return f2b.client_addresses(flask.request.environ, flask.request.headers)

@app.route('/api/f2b')
@htpasswd.required
@_api
def api_f2b(user):
    """Fail2Ban Protection page (core/f2b.py): ?range=24h|7d|30d &tz=<minutes east of UTC, for daily buckets>"""
    a = flask.request.args
    return f2b.summary(app.config, a.get("range"), f2b.tz_offset(a.get("tz")), you=_f2b_you())

@app.route('/api/f2b/active')
@htpasswd.required
@_api
def api_f2b_active(user):
    """Every ban in force, searched and paged here: ?q=&cc=CN,TW&page=&per=10|25|50"""
    a = flask.request.args
    return f2b.active_page(app.config, a.get("q"), a.get("cc"), a.get("page"), a.get("per"))

@app.route('/api/f2b/top')
@htpasswd.required
@_api
def api_f2b_top(user):
    """Addresses with the most ban events in the range: ?range=&q=&cc=&page=&per="""
    a = flask.request.args
    return f2b.top_page(app.config, a.get("range"), a.get("q"), a.get("cc"), a.get("page"), a.get("per"))

@app.route('/api/f2b/ignore')
@htpasswd.required
@_api
def api_f2b_ignore(user):
    """The panel's never-ban list, from panel-f2b ignore list."""
    return f2b.ignore_list(app.config)

@app.route('/api/f2b/action', methods=['POST'])
@htpasswd.required
@_api
def api_f2b_action(user):
    """{action: unban|ban|set|ignore_add|ignore_remove, ip, jail, key, value, net} -> panel-f2b via sudo."""
    if not _same_site_xhr():
        return {"error": "forbidden"}, 403
    data = flask.request.get_json(silent=True)
    body, status = f2b.action(app.config, data if isinstance(data, dict) else {}, _f2b_you())
    app.logger.warning("fail2ban %s by %s: %s", (data or {}).get("action") if isinstance(data, dict) else "?", user,
                       body.get("message") or body.get("error"))
    # a refused or failed change is an answer, not a broken request: the page reads ok/error (status in the body)
    body["status"] = status
    return body, 200


# --- Install and remove apps (Application Control: Install apps, each app's Remove) ---
import core.boxjobs as boxjobs


@app.route('/api/box')
@htpasswd.required
@_api
def api_box(user):
    """Installs and removals (core/boxjobs.py): the catalogue (what the panel can install, its options and why
    not), the recent jobs and the running one, and the settings kept from removed apps."""
    return boxjobs.status(app.config)


@app.route('/api/box/plan')
@htpasswd.required
@_api
def api_box_plan(user):
    """?action=install|remove&app=X: what's missing first, what conflicts, what a removal keeps."""
    a = flask.request.args
    d, why = boxjobs.plan(app.config, a.get('action') or '', (a.get('app') or '')[:30])
    return d if d else {"error": why or "bad request"}


@app.route('/api/box/log')
@htpasswd.required
@_api
def api_box_log(user):
    """?id=<job>&offset=<bytes>: the job's output from that point, its state, and the next offset."""
    a = flask.request.args
    jid = (a.get('id') or '')[:80]
    try:
        off = int(a.get('offset') or 0)
    except ValueError:
        off = 0
    text, nxt = boxjobs.log_chunk(app.config, jid, off)
    job = next((j for j in boxjobs.jobs(app.config) if j["id"] == jid), None)
    if text is None or job is None:
        return {"error": "no such job"}, 404
    return {"text": text, "offset": nxt, "job": job}


@app.route('/api/box/action', methods=['POST'])
@htpasswd.required
@_api
def api_box_action(user):
    """{action: install|remove|cancel|restore|discard, app, options: {version, source, claim, replace}, copy}."""
    if not _same_site_xhr():
        return {"error": "forbidden"}, 403
    data = flask.request.get_json(silent=True)
    data = data if isinstance(data, dict) else {}
    action = data.get('action')
    if action not in boxjobs.ACTIONS:
        return {"error": "unknown action"}, 400
    ok, msg, jid = boxjobs.act(app.config, user, action, str(data.get('app') or '')[:30] or None,
                               data.get('options'), str(data.get('copy') or '')[:80] or None)
    app.logger.warning("app %s %s by %s: %s", action, data.get('app') or data.get('copy') or '', user, msg)
    if ok and action in ("install", "remove", "restore"):
        appdash.invalidate()
    out = boxjobs.status(app.config)
    out.update(ok=ok, message=msg, job=jid)
    return out

def _uptime_loop():
    """Once a minute: which installed apps are running (for the 24-hour uptime strips)."""
    while True:
        try:
            with app.app_context():
                uptime.record(apps_status(admin_user), app.config)
        except Exception as e:  # never let the sampler die
            app.logger.warning("uptime sample failed: %s", e)
        socketio.sleep(uptime.INTERVAL)

@socketio.on('connect', namespace='/websocket')
def socket_connect():
    global thread
    global thread2
    if not _valid_basic():
        return False          # live stats are for signed-in users only
    with thread_lock:
        if thread is None:
            thread = socketio.start_background_task(current_speed, (flask.current_app._get_current_object()))
    with thread2_lock:
        if thread2 is None:
            thread2 = socketio.start_background_task(io_wait, (flask.current_app._get_current_object()))
    emit('my_response', {'data': 'Connected', 'count': 0})

@app.route('/stats')
@app.route('/stats/')
@htpasswd.required
def stats(user):
    pages = generate_page_list(user)
    return flask.render_template('stats.html', title='Stats', user=user, pages=pages)

@app.route('/stats/netdata/')
@app.route('/stats/netdata/<path:p>',methods=['GET'])
@htpasswd.required
def netdataproxy(user, p = ''):
    if not _is_admin(user):
        return flask.Response("Forbidden", 403)     # netdata shows every process and user on the box
    SITE = 'http://127.0.0.1:19999/{}'.format(p)
    if flask.request.method=='GET':
        if flask.request.args:
            querystring = flask.request.query_string.decode('utf-8')
            resp = requests.get("{SITE}?{querystring}".format(SITE=SITE,querystring=querystring), timeout=30)
        else:
            resp = requests.get("{SITE}".format(SITE=SITE), timeout=30)
        excluded_headers = ['content-encoding', 'content-length', 'transfer-encoding', 'connection']
        headers = [(name, value) for (name, value) in  resp.raw.headers.items() if name.lower() not in excluded_headers]
        response = flask.Response(resp.content, resp.status_code, headers)
        return response
    #elif flask.request.method=='POST':
    #    resp = requests.post(f'{SITE}',json=request.get_json())
    #    excluded_headers = ['content-encoding', 'content-length', 'transfer-encoding', 'connection']
    #    headers = [(name, value) for (name, value) in resp.raw.headers.items() if name.lower() not in excluded_headers]
    #    response = flask.Response(resp.content, resp.status_code, headers)
    #    return response
    #elif flask.request.method=='DELETE':
    #    resp = requests.delete(f'{SITE}').content
    #    response = flask.Response(resp.content, resp.status_code, headers)
    #    return response


@app.route('/apps/status')
@htpasswd.required
def app_status(user):
    apps = apps_status(user)
    return flask.jsonify(apps)

@app.route('/apps/service', methods=['POST'])
@htpasswd.required
def service(user):
    if not _same_site_xhr():
        return flask.Response("Access denied", 403)
    data = flask.request.get_json(silent=True) or {}
    application, function = data.get('application'), data.get('function')
    if function not in SERVICE_ACTIONS or not isinstance(application, str) or not re.match(r'^[a-z0-9_]{1,40}$', application):
        return flask.Response("Bad request", 400)
    try:
        profile = str_to_class(application+"_meta")(user)
    except Exception:
        try:
            profile = str_to_class(application+"_meta")
        except Exception:
            return """Application profile not found."""
    multiuser = getattr(profile, 'multiuser', False)
    if multiuser == False and user != admin_user:
        return """Access denied"""
    unit = getattr(profile, 'systemd', application)
    if not isinstance(unit, str):
        unit = application
    if unit.endswith("@"):
        unit = unit+user
    if not re.match(r'^[A-Za-z0-9][A-Za-z0-9@._-]{0,100}$', unit):
        return flask.Response("Bad request", 400)
    result = systemctl(function, unit)
    return str(result)

SERVICE_ACTIONS = ("start", "stop", "restart", "enable", "disable")


@app.route('/stats/loadavg')
@htpasswd.required
def loadavg(user):
    loadavg = open("/proc/loadavg").readline().split(" ")[:3]
    numcpu = os.cpu_count()
    perutil = '{0:.2f}'.format((float(loadavg[0]) / numcpu) * 100)
    return flask.jsonify({"1m": loadavg[0], "5m": loadavg[1], "15m": loadavg[2], "perutil": perutil})

@app.route('/stats/vnstat')
@htpasswd.required
def vnstat(user):
    #stats = []
    interface = get_default_interface()
    vnstat_info = vnstat_data(interface, "h")
    vnstat_jsonversion = vnstat_info["jsonversion"]
    if vnstat_jsonversion == "1":
        qh = "hours"
        qd = "days"
        qm = "months"
        qt = "tops"
        thisday = 0
        thismonth = 0
        hour = int(time.strftime("%H"))
        lasthour = hour - 1
        if lasthour == -1:
            lasthour = 23
        read_unit = GetHumanReadableKB
    elif vnstat_jsonversion == "2":
        qh = "hour"
        qd = "day"
        qm = "month"
        qt = "top"
        thisday = vnstat_data(interface, "d")['interfaces'][0]['traffic']['day'][-1]["id"]
        thismonth = vnstat_data(interface, "m")['interfaces'][0]['traffic']['month'][-1]["id"]
        hour = vnstat_info['interfaces'][0]['traffic']['hour'][-1]["id"]
        lasthour = vnstat_info['interfaces'][0]['traffic']['hour'][-2]["id"]
        read_unit = GetHumanReadableB
    statsh = vnstat_parse(interface, "h", qh, read_unit, hour)
    statslh = vnstat_parse(interface, "h", qh, read_unit, lasthour)
    statsd = vnstat_parse(interface, "d", qd, read_unit, thisday)
    statsm = vnstat_parse(interface, "m", qm, read_unit, thismonth)
    statsa = vnstat_parse(interface, "h", "total", read_unit)
    #statsa = vnstat_parse(interface, "m", "total", 0)
    days = vnstat_data(interface, "d")['interfaces'][0]['traffic'][qd][::-1]
    timeline = []
    for t in days[:10]:
        date = t['date']
        year = date['year']
        month = calendar.month_abbr[date['month']]
        day = date['day']
        date = "{month} {day}, {year}".format(year=year, month=month, day=day)
        rx = read_unit(t['rx'])
        tx =read_unit(t['tx'])
        total = read_unit(t['tx'] + t['rx'])
        timeline.append({"date": date, "rx": rx, "tx": tx, "total": total})

    if app.config['NETWORK_INFO_TOP']:
        if not app.config['NETWORK_INFO_CUTOFF'] or app.config['NETWORK_INFO_CUTOFF'] == "YYYY-MM-DD":
            tops = vnstat_data(interface, "t")['interfaces'][0]['traffic'][qt]
        else:
            tops = vnstat_data(interface, "t", app.config['NETWORK_INFO_CUTOFF'])['interfaces'][0]['traffic'][qt]
        top = []
        for t in tops[:app.config['NETWORK_INFO_TOPSTATS']]:
            date = t['date']
            year = date['year']
            month = calendar.month_abbr[date['month']]
            day = date['day']
            date = "{month} {day}, {year}".format(year=year, month=month, day=day)
            rx = read_unit(t['rx'])
            tx =read_unit(t['tx'])
            total = read_unit(t['tx'] + t['rx'])
            top.append({"date": date, "rx": rx, "tx": tx, "total": total})

    columns = {"date", "rx", "tx", "total"}
    #stats = []
    #stats.extend({"statsh": statsh, "statslh": statslh, "statsd": statsd, "statsm": statsm, "statsa": statsa, "top": top})
    #print(stats)
    #return flask.jsonify({"statsh": statsh, "statslh": statslh, "statsd": statsd, "statsm": statsm, "statsa": statsa, "top": top})
    return flask.render_template('top.html', user=user, timeline=timeline, day=statsd, month=statsm, hour=statsh, lasthour=statslh, alltime=statsa, colnames=columns, top=top if app.config['NETWORK_INFO_TOP'] else None)

@app.route('/stats/disk')
@htpasswd.required
def disk_free(user):
    mounts = get_mounts()
    data = {}
    for mount in mounts:
        total, used, free, usage = disk_usage(mount)
        data[mount] = {"disktotal": total, "diskused": used, "diskfree": free, "perutil": usage}
    return flask.jsonify(data)

@app.route('/stats/quota')
@htpasswd.required
def quota_free(user):
    if os.path.isfile("/install/.quota.lock"):
        total, used, free, usage = quota_usage(user)
        return flask.jsonify({"quota": {"disktotal": total, "diskused": used, "diskfree": free, "perutil": usage}})
    else:
        return """Quota not installed"""

@app.route('/stats/boot')
@htpasswd.required
def boot_time(user):
    return boottimeutc

@app.route('/stats/ram')
@htpasswd.required
def ram_stats(user):
    ramstats = dict((i.split()[0].rstrip(':'),int(i.split()[1])) for i in open('/proc/meminfo').readlines())
    ramtotal = GetHumanReadableKiB(ramstats['MemTotal'])
    ramfree = GetHumanReadableKiB(ramstats['MemAvailable'])
    ramused = GetHumanReadableKiB(ramstats['MemTotal'] - ramstats['MemAvailable'])
    perutil = '{0:.2f}'.format((ramstats['MemTotal'] - ramstats['MemAvailable']) / ramstats['MemTotal'] * 100)
    return flask.jsonify({"ramtotal": ramtotal, "ramfree": ramfree, "ramused": ramused, "perutil": perutil})

@app.route('/stats/network')
@htpasswd.required
def network_quota(user):
    if app.config['SHAREDSERVER'] is True:
        total, used, free, usage = network_quota_usage(user)
    return flask.jsonify({"nettotal": total, "netused": used, "netfree": free, "perutil": usage})


@app.route('/auth/check')
def auth_check():
    """Kept for FileBrowser Quantum setups from before its own login page (config v3, Nov 27 2026):
    their nginx asks here, with auth_request, whether the browser's saved swizzin login is valid.
    `box update` moves such servers to v4, which doesn't use this; it stays so a v4 move that fails and
    rolls back still works. Not exempt from rate limiting: only a correct login passes freely (see
    check_authorization), so it can't be used to guess passwords faster than the login page."""
    a = flask.request.authorization
    if not _valid_basic():
        return flask.Response("", 401)
    required = flask.request.headers.get('X-Swizzin-Require-User')
    if required and a.username != required:
        return flask.Response("", 403)
    r = flask.Response("", 200)
    r.headers['X-Swizzin-User'] = a.username
    r.headers['Cache-Control'] = 'no-store'
    return r

@app.route('/login')
def login():
    return flask.render_template('login.html', title='swizzin login')

@app.route('/login/auth')
@htpasswd.required
def auth(user):
    return """
        <div>You have been logged in. Redirecting to home...</div>    

<script>
    setTimeout(function () {{
        window.location.href = "{}";
    }}, 500);
</script>
    """.format(flask.url_for('index'))


@app.route('/logout')
@htpasswd.required
def logout(user):
    return flask.render_template('logout.html')

if __name__ == '__main__':
    if app.config.get('UPTIME_SAMPLER', True):
        socketio.start_background_task(_uptime_loop)
    start_netperf_scheduler()
    socketio.run(app, host=app.config['HOST'], port=app.config['PORT'])

    #app.run(debug=True,host='0.0.0.0', port=8333)

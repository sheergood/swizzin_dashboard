"""Unit tests for the App Dashboard and Streaming Dashboard (core/appdash.py, core/streaming.py).
stdlib unittest + mock, temp files, no root, no network.

    python -m unittest tests.test_appdash -v
"""
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import core.appdash as ad  # noqa: E402
import core.streaming as streaming  # noqa: E402


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)


class Categories(unittest.TestCase):
    def test_known_apps(self):
        self.assertEqual(ad.category("plex"), "media-servers")
        self.assertEqual(ad.category("sonarr"), "media-management")
        self.assertEqual(ad.category("qbittorrent"), "download-clients")
        self.assertEqual(ad.category("prowlarr"), "indexers")
        self.assertEqual(ad.category("autobrr"), "automation")
        self.assertEqual(ad.category("Jackett"), "indexers")          # case doesn't matter

    def test_unknown_is_utilities(self):
        self.assertEqual(ad.category("somethingnew"), "utilities")
        self.assertEqual(ad.category(None), "utilities")
        self.assertEqual(ad.category_label("nope"), "Utilities")

    def test_every_app_has_a_real_category(self):
        for name, (cat, pretty, desc) in ad.APPS.items():
            self.assertIn(cat, ad.CATEGORY_LABEL, name)
            self.assertTrue(pretty and desc, name)


def row(name, state="running", update=False, cpu=None, mem=None, port=None, cat=None):
    c = cat or ad.category(name)
    return {"name": name, "pretty": ad.pretty(name), "category": c, "category_label": ad.category_label(c), "state": state,
            "update": update, "version": "1.2.3", "cpu": cpu, "mem": mem, "port": port, "path": "/" + name, "unit": name + ".service"}


class Query(unittest.TestCase):
    rows = [row("sonarr"), row("radarr", "stopped", update=True), row("plex", "failed", cpu=12.5, mem=900),
            row("qbittorrent", update=True, cpu=40.0, mem=300), row("bazarr"), row("jackett", "stopped"),
            row("organizr", "web")] + [row("app%d" % i) for i in range(20)]

    def test_counts_per_filter(self):
        r = ad.query(self.rows)
        self.assertEqual(r["counts"], {"all": 27, "running": 23, "stopped": 3, "updates": 2, "failed": 1})
        self.assertEqual(r["total"], 27)

    def test_filters(self):
        self.assertEqual({x["name"] for x in ad.query(self.rows, "stopped")["rows"]}, {"radarr", "plex", "jackett"})
        self.assertEqual({x["name"] for x in ad.query(self.rows, "updates")["rows"]}, {"radarr", "qbittorrent"})
        self.assertEqual(ad.query(self.rows, "bogus")["filter"], "all")

    def test_paging(self):
        r = ad.query(self.rows, per=10, page=3)
        self.assertEqual((r["page"], r["pages"], len(r["rows"])), (3, 3, 7))
        r = ad.query(self.rows, per=25, page=99)              # past the end -> the last page
        self.assertEqual((r["page"], r["pages"], len(r["rows"])), (2, 2, 2))
        self.assertEqual(ad.query(self.rows, per=7)["per"], 10)   # only 10 / 25 / 50
        self.assertEqual(ad.query(self.rows, page="x")["page"], 1)

    def test_search_counts_follow_the_search(self):
        r = ad.query(self.rows, q="download")                  # category label
        self.assertEqual([x["name"] for x in r["rows"]], ["qbittorrent"])
        self.assertEqual(r["counts"]["all"], 1)
        self.assertEqual(ad.query(self.rows, q="media serv")["rows"][0]["name"], "plex")

    def test_sorts(self):
        names = [x["name"] for x in ad.query(self.rows, sort="status", per=50)["rows"]]
        self.assertEqual(names[0], "plex")                     # failed first
        self.assertEqual(names[-1], "organizr")                # web apps last
        cpu = [x["name"] for x in ad.query(self.rows, sort="cpu", per=50)["rows"]][:2]
        self.assertEqual(cpu, ["qbittorrent", "plex"])         # biggest first, unmeasured last
        cpu = [x["name"] for x in ad.query(self.rows, sort="cpu", desc=True, per=50)["rows"]][:2]
        self.assertEqual(cpu, ["plex", "qbittorrent"])
        upd = [x["name"] for x in ad.query(self.rows, sort="version", per=50)["rows"]][:2]
        self.assertEqual(set(upd), {"radarr", "qbittorrent"})  # updates first
        za = ad.query(self.rows, sort="name", desc=True, per=50)["rows"]
        self.assertEqual(za[0]["pretty"].lower(), max(x["pretty"].lower() for x in self.rows))

    def test_uptime_sort_puts_the_apps_that_went_down_first(self):
        def up(name, pct, state="running"):
            r = row(name, state)
            r["uptime"] = None if pct is None else {"pct": pct, "hours": [], "now": "up"}
            return r
        rows = [up("sonarr", 100.0), up("radarr", 87.5), up("plex", 99.9), up("organizr", None, "web"),
                up("bazarr", 87.5)]
        names = [x["name"] for x in ad.query(rows, sort="uptime", per=50)["rows"]]
        self.assertEqual(names, ["bazarr", "radarr", "plex", "sonarr", "organizr"])   # ties by name, no data last
        names = [x["name"] for x in ad.query(rows, sort="uptime", desc=True, per=50)["rows"]]
        self.assertEqual(names, ["sonarr", "plex", "bazarr", "radarr", "organizr"])
        summ = ad.summary(rows)
        self.assertEqual(summ["below99"], 2)                    # radarr and bazarr; plex's 99.9% is fine


class Cgroups(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root)

    def test_v2(self):
        cg = "/system.slice/system-qbittorrent.slice/qbittorrent@bob.service"
        write(self.root + "/cgroup.controllers", "cpu memory pids\n")
        d = self.root + cg
        write(d + "/memory.current", "1500000000\n")
        write(d + "/memory.stat", "anon 300000000\nfile 1200000000\ninactive_file 1000000000\nactive_file 200000000\n")
        write(d + "/cpu.stat", "usage_usec 123456789\nuser_usec 100000000\nsystem_usec 23456789\n")
        write(d + "/pids.current", "17\n")
        u = ad.cgroup_usage(cg, self.root)
        self.assertEqual(u, {"mem": 500000000, "cache": 1200000000, "cpu_usec": 123456789, "tasks": 17, "v": 2})

    def test_v1(self):
        cg = "/system.slice/sonarr.service"
        write(self.root + "/memory" + cg + "/memory.usage_in_bytes", "800000000\n")
        write(self.root + "/memory" + cg + "/memory.stat", "cache 600000000\ntotal_cache 600000000\ntotal_inactive_file 500000000\n")
        write(self.root + "/cpu,cpuacct" + cg + "/cpuacct.usage", "9000000000\n")
        write(self.root + "/pids" + cg + "/pids.current", "40\n")
        u = ad.cgroup_usage(cg, self.root)
        self.assertEqual(u, {"mem": 300000000, "cache": 600000000, "cpu_usec": 9000000, "tasks": 40, "v": 1})

    def test_missing_or_unsafe(self):
        empty = {"mem": None, "cache": None, "cpu_usec": None, "tasks": None, "v": None}
        self.assertEqual(ad.cgroup_usage("/system.slice/nope.service", self.root), empty)
        self.assertEqual(ad.cgroup_usage("/../../etc", self.root), empty)
        self.assertEqual(ad.cgroup_usage("", self.root), empty)

    def test_cpu_percent(self):
        ad._cpu_prev.clear()
        self.assertIsNone(ad.cpu_percent("x.service", 1000000, mono=100.0))       # first look: measuring
        self.assertEqual(ad.cpu_percent("x.service", 3000000, mono=110.0), 20.0)  # 2 s of CPU in 10 s
        self.assertIsNone(ad.cpu_percent("x.service", 10, mono=120.0))            # restarted: counter went back
        self.assertIsNone(ad.cpu_percent("x.service", None, mono=130.0))


class Systemd(unittest.TestCase):
    SHOW = ("Id=sonarr.service\nActiveState=active\nSubState=running\nResult=success\nNRestarts=2\n"
            "ActiveEnterTimestampMonotonic=5000000\nControlGroup=/system.slice/sonarr.service\n\n"
            "Id=plexmediaserver.service\nActiveState=failed\nSubState=failed\nResult=exit-code\n"
            "InactiveEnterTimestampMonotonic=8000000\nControlGroup=\n\n"
            "Id=bazarr.service\nActiveState=inactive\nResult=success\n")

    def test_parse_show(self):
        d = ad.parse_show(self.SHOW)
        self.assertEqual(sorted(d), ["bazarr.service", "plexmediaserver.service", "sonarr.service"])
        self.assertEqual(d["sonarr.service"]["NRestarts"], "2")

    def test_unit_names(self):
        self.assertEqual(ad.unit_for("qbittorrent@", "bob"), "qbittorrent@bob.service")
        self.assertEqual(ad.unit_for("sonarr", "bob"), "sonarr.service")
        self.assertIsNone(ad.unit_for(False, "bob"))
        self.assertIsNone(ad.unit_for("bad unit;rm", "bob"))

    def test_mono_to_unix(self):
        self.assertEqual(ad.mono_to_unix("5000000", now=1000.0, mono=105.0), 900)
        self.assertIsNone(ad.mono_to_unix("0", now=1000.0, mono=10.0))
        self.assertIsNone(ad.mono_to_unix(None))

    def test_states(self):
        sh = ad.parse_show(self.SHOW)
        self.assertEqual(ad.state_of({"active": True}, sh["sonarr.service"], "sonarr"), "running")
        self.assertEqual(ad.state_of({"active": False}, sh["plexmediaserver.service"], "plexmediaserver"), "failed")
        self.assertEqual(ad.state_of({"active": False}, sh["bazarr.service"], "bazarr"), "stopped")
        self.assertEqual(ad.state_of(None, None, False), "web")
        self.assertEqual(ad.state_of(None, None, "x"), "unknown")

    def test_build_rows(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        write(tmp + "/apps/sonarr.conf", "location /sonarr {\n  proxy_pass http://127.0.0.1:8989;\n}\n")
        write(tmp + "/apps/qbittorrent.conf", "location /qbittorrent/ {\n proxy_pass http://$remote_user.qbittorrent/;\n}\n")
        write(tmp + "/conf.d/bob.qbittorrent.conf", "upstream bob.qbittorrent {\n  server 127.0.0.1:43211;\n}\n")
        pages = [{"name": "sonarr", "pretty_name": "Sonarr", "url": "https://h/sonarr", "systemd": "sonarr", "img": "sonarr"},
                 {"name": "plex", "pretty_name": "Plex", "url": "http://h:32400/web", "systemd": "plexmediaserver", "img": "plex"},
                 {"name": "qbittorrent", "pretty_name": "qBittorrent", "url": "https://h/qbittorrent", "systemd": "qbittorrent@", "img": "qbittorrent"},
                 {"name": "organizr", "pretty_name": "Organizr", "url": "https://h/organizr", "systemd": False, "img": "organizr"}]
        statuses = [{"name": "sonarr", "active": True, "enabled": True}, {"name": "plex", "active": False, "enabled": True},
                    {"name": "qbittorrent", "active": True, "enabled": False}]
        upd = {"apps": {"sonarr": {"installed": "4.0.1", "latest": "4.0.2", "available": True, "action": "upgrade",
                                   "held": None, "job": None, "checked": 1},
                        # held at its version: newer one out, but not waiting (the Updates page lists it under Held)
                        "plex": {"installed": "1.40", "latest": "1.41", "available": True, "action": "held",
                                 "held": {"version": "1.40", "since": 1, "by": "admin"}, "job": None, "checked": 1}}}
        uptime = {"apps": [{"name": "sonarr", "pct": 99.5, "hours": [None] * 24, "now": "up"}]}
        show = ad.parse_show(self.SHOW)
        usage = {"sonarr.service": {"mem": 10, "cache": 20, "cpu_usec": 5, "tasks": 3, "cpu": 1.5}}
        rows = {r["name"]: r for r in ad.build_rows(pages, statuses, "bob", upd, uptime, show, usage, nginx_dir=tmp,
                                                    now=1000.0, mono=105.0)}
        s = rows["sonarr"]
        self.assertEqual((s["state"], s["port"], s["path"], s["version"], s["update"], s["restarts"], s["since"]),
                         ("running", 8989, "/sonarr", "4.0.1", True, 2, 900))
        self.assertEqual((s["mem"], s["cpu"], s["uptime"]["pct"], s["category"]), (10, 1.5, 99.5, "media-management"))
        self.assertEqual((rows["plex"]["state"], rows["plex"]["port"], rows["plex"]["path"]), ("failed", 32400, "/web"))
        self.assertEqual((rows["plex"]["update"], rows["plex"]["held"]["version"], rows["plex"]["latest"]), (False, "1.40", "1.41"))
        self.assertEqual([x["name"] for x in ad.query(list(rows.values()), "updates")["rows"]], ["sonarr"])
        q = rows["qbittorrent"]
        self.assertEqual((q["unit"], q["port"], q["enabled"], q["controllable"]), ("qbittorrent@bob.service", 43211, False, True))
        self.assertEqual((rows["organizr"]["state"], rows["organizr"]["controllable"]), ("web", False))
        summ = ad.summary(list(rows.values()))
        self.assertEqual((summ["running"], summ["failed"], summ["web"], summ["updates"]), (2, 1, 1, 1))
        self.assertEqual([c["name"] for c in summ["download_clients"]], ["qbittorrent"])

    def test_nginx_socket_and_none(self):
        self.assertEqual(ad.parse_nginx_port("proxy_pass http://unix:/run/fbq.sock;"), "socket")
        self.assertIsNone(ad.parse_nginx_port("root /srv/www;"))
        self.assertEqual(ad.parse_nginx_port("proxy_pass https://127.0.0.1:8920;"), 8920)


class Quota(unittest.TestCase):
    OUT = ("Disk quotas for user bob (uid 1001): \n     Filesystem  blocks   quota   limit   grace   files   quota   limit   grace\n"
           "      /dev/sda1 1048576* 1000000 1100000  604800     123       0       0       0\n")

    def test_parse(self):
        q = ad.parse_quota(self.OUT)
        self.assertEqual((q["fs"], q["used"], q["total"], q["hard"], q["over"]),
                         ("/dev/sda1", 1048576 * 1024, 1000000 * 1024, 1100000 * 1024, True))
        self.assertIsNone(ad.parse_quota("Disk quotas for user x (uid 1): none\n"))
        self.assertIsNone(ad.parse_quota(""))

    def test_only_with_quota_installed(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        self.assertEqual(ad.quotas(["bob"], install_dir=tmp), {"enabled": False})
        write(tmp + "/.quota.lock", "")
        ad._quota_cache.update(t=0, key=None, data=None)
        d = ad.quotas(["bob", "alice", "../root"], install_dir=tmp, runner=lambda u: self.OUT if u == "bob" else "")
        self.assertTrue(d["enabled"])
        self.assertEqual([u["user"] for u in d["users"]], ["alice", "bob"])
        self.assertIsNone(d["users"][0]["total"])
        self.assertEqual(d["users"][1]["total"], 1000000 * 1024)


class Catalogue(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.inst, self.scripts = self.tmp + "/install", self.tmp + "/scripts"
        for n in ("sonarr", "plex", "jackett", "newthing", "Bad Name"):
            write(self.scripts + "/" + n + ".sh", "#!/bin/bash\n")
        write(self.scripts + "/README", "")
        for n in ("sonarr", "plex", "nginx"):
            write(self.inst + "/." + n + ".lock", "")

    def test_from_scripts(self):
        c = ad.catalogue(self.inst, self.scripts, urls={"sonarr": "https://h/sonarr"})
        by = {a["name"]: a for a in c["apps"]}
        self.assertEqual(c["source"], "scripts")
        self.assertEqual(sorted(by), ["jackett", "newthing", "nginx", "plex", "sonarr"])   # nginx: lock of a known app
        self.assertTrue(by["sonarr"]["installed"])
        self.assertIsNone(by["sonarr"]["command"])
        self.assertEqual(by["sonarr"]["url"], "https://h/sonarr")
        self.assertEqual(by["jackett"]["command"], "sudo box install jackett")
        self.assertEqual(by["newthing"]["category"], "utilities")
        self.assertEqual((c["installed"], c["available"]), (3, 2))
        self.assertEqual({k["key"] for k in c["categories"]}, {"media-management", "media-servers", "indexers", "system", "utilities"})

    def test_builtin_when_unreadable(self):
        c = ad.catalogue(self.inst, self.tmp + "/nope")
        self.assertEqual(c["source"], "builtin")
        self.assertIn("qbittorrent", {a["name"] for a in c["apps"]})
        self.assertNotIn("delugeweb", {a["name"] for a in c["apps"]})


class Streaming(unittest.TestCase):
    def test_sections_and_totals(self):
        libs = streaming.parse_sections({"Directory": [{"key": "1", "type": "movie", "title": "Movies"},
                                                       {"key": "2", "type": "show", "title": "TV"},
                                                       {"key": "3", "type": "artist", "title": "Music"},
                                                       {"key": "4", "type": "weird", "title": "x"}, "junk"]})
        self.assertEqual([l["key"] for l in libs], ["1", "2", "3"])
        libs[0]["count"], libs[1]["count"], libs[1]["items"], libs[2]["count"], libs[2]["items"] = 37, 6, 54, 3, 120
        t = streaming.totals(libs)
        self.assertEqual((t["movies"], t["shows"], t["episodes"], t["artists"], t["tracks"]), (37, 6, 54, 3, 120))

    def test_items(self):
        ep = streaming.parse_item({"type": "episode", "grandparentTitle": "Show", "title": "Pilot", "parentIndex": 1, "index": 2})
        self.assertEqual((ep["title"], ep["subtitle"]), ("Show", "S01E02 · Pilot"))
        se = streaming.parse_item({"type": "season", "parentTitle": "Show", "title": "Season 2", "leafCount": 8})
        self.assertEqual((se["title"], se["subtitle"]), ("Show", "Season 2 · 8 episodes"))
        mv = streaming.parse_item({"type": "movie", "title": "Film", "year": 2024, "librarySectionTitle": "Movies"})
        self.assertEqual((mv["title"], mv["subtitle"], mv["library"]), ("Film", "2024", "Movies"))
        self.assertEqual(streaming.parse_item({"type": "nonsense"})["type"], "other")

    def test_history(self):
        mc = {"Metadata": [{"type": "movie", "title": "A", "viewedAt": 100, "accountID": 1},
                           {"type": "movie", "title": "B", "viewedAt": 300, "accountID": 9}]}
        h = streaming.parse_history(mc, {1: "admin"})
        self.assertEqual([(p["title"], p["user"]) for p in h], [("B", "Account 9"), ("A", "admin")])

    def test_stats(self):
        s = streaming.stats([{"state": "playing", "decision": "transcode", "hw": True, "bandwidth": 8000, "location": "LAN"},
                             {"state": "paused", "decision": "direct play", "bandwidth": 2000, "location": "Remote"},
                             {"state": "buffering", "decision": "direct stream", "bandwidth": None}])
        self.assertEqual((s["active"], s["playing"], s["paused"], s["buffering"], s["transcoding"], s["hw"],
                          s["direct_play"], s["direct_stream"], s["bandwidth"], s["lan"]), (3, 1, 1, 1, 1, 1, 1, 1, 10000, 1))

    def test_servers_without_keys(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        write(tmp + "/.jellyfin.lock", "")
        write(tmp + "/.emby.lock", "")
        streaming._cache.clear()
        with mock.patch.object(streaming, "_probe", side_effect=[{"ok": True, "version": "10.10.3", "product": "Jellyfin Server"},
                                                                  {"ok": True, "version": "10.10.3", "product": "Jellyfin Server"}]):
            sv = {s["id"]: s for s in streaming.servers({}, None, install_dir=tmp)}
        self.assertNotIn("plex", sv)
        self.assertEqual((sv["jellyfin"]["reachable"], sv["jellyfin"]["version"], sv["jellyfin"]["connected"]), (True, "10.10.3", False))
        self.assertFalse(sv["emby"]["reachable"])           # port 8096 answered as Jellyfin, not Emby

    def test_history_needs_plex(self):
        with mock.patch.object(streaming, "_installed", return_value=False):
            self.assertEqual(streaming.history({}), {"available": False, "reason": "not-installed"})
        with mock.patch.object(streaming, "_installed", return_value=True), \
                mock.patch.object(streaming.plex, "_token", return_value=None):
            self.assertEqual(streaming.history({})["reason"], "no_token")


if __name__ == "__main__":
    unittest.main()

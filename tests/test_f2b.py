"""Fail2Ban Protection (core/f2b.py): aggregations, windows, search and paging, the admin's own address,
the helper's exit codes, and missing or locked data. stdlib unittest, no root, no fail2ban, no network.

    python -m unittest tests.test_f2b -v
"""
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import core.f2b as f2b  # noqa: E402

NOW = 1764592200          # 2025-12-01 12:30:00 UTC
H, D = 3600, 86400


def rows():
    # (ip, jail, t, bantime, failures)
    return [
        ("198.51.100.1", "sshd", NOW - 10 * 60, 600, 5),
        ("198.51.100.1", "sshd", NOW - 3 * H, 600, 6),
        ("198.51.100.1", "recidive", NOW - 3 * H + 5, -1, 3),
        ("203.0.113.7", "sshd", NOW - 2 * D, 600, 5),
        ("203.0.113.8", "swizzin-panel", NOW - 6 * D, 3600, 10),
        ("192.168.1.5", "sshd", NOW - 20 * D, 600, 4),
        ("203.0.113.9", "sshd", NOW - 40 * D, 600, 5),       # outside every window
    ]


class Windows(unittest.TestCase):
    def test_window_filters(self):
        self.assertEqual(len(f2b.in_window(rows(), NOW, f2b.RANGES["24h"])), 3)
        self.assertEqual(len(f2b.in_window(rows(), NOW, f2b.RANGES["7d"])), 5)
        self.assertEqual(len(f2b.in_window(rows(), NOW, f2b.RANGES["30d"])), 6)

    def test_boundary_is_exclusive_at_the_start(self):
        r = [("1.1.1.1", "sshd", NOW - D, None, None), ("1.1.1.2", "sshd", NOW - D + 1, None, None)]
        self.assertEqual([x[0] for x in f2b.in_window(r, NOW, D)], ["1.1.1.2"])

    def test_range_key(self):
        self.assertEqual(f2b.range_key(None), "7d")
        self.assertEqual(f2b.range_key("30d"), "30d")
        self.assertIsNone(f2b.range_key("../etc"))

    def test_tz_offset_clamped(self):
        self.assertEqual(f2b.tz_offset("330"), 330)
        self.assertEqual(f2b.tz_offset("99999"), 840)
        self.assertEqual(f2b.tz_offset("x"), 0)


class Aggregations(unittest.TestCase):
    def test_per_jail_and_busiest(self):
        w = f2b.in_window(rows(), NOW, f2b.RANGES["7d"])
        c = f2b.per_jail(w)
        self.assertEqual(c, {"sshd": 3, "recidive": 1, "swizzin-panel": 1})
        self.assertEqual(f2b.busiest(c), {"jail": "sshd", "bans": 3})
        self.assertIsNone(f2b.busiest({}))
        # a tie goes to the name first in order, so the figure doesn't flicker between refreshes
        self.assertEqual(f2b.busiest({"b": 2, "a": 2})["jail"], "a")

    def test_distinct_ips(self):
        self.assertEqual(f2b.distinct_ips(f2b.in_window(rows(), NOW, f2b.RANGES["7d"])), 3)

    def test_by_country_counts_distinct_addresses(self):
        w = f2b.in_window(rows(), NOW, f2b.RANGES["30d"])
        cc = {"198.51.100.1": "CN", "203.0.113.7": "RU", "203.0.113.8": "CN"}
        out = f2b.by_country(w, cc)
        self.assertEqual(out["rows"][0], {"cc": "CN", "ips": 2, "bans": 4})
        self.assertEqual(out["rows"][1], {"cc": "RU", "ips": 1, "bans": 1})
        self.assertEqual(out["total_ips"], 4)
        self.assertEqual(out["unknown"], 1)
        self.assertEqual(out["private"], 1)       # 192.168.x is never looked up
        self.assertEqual(out["pending"], 0)

    def test_by_country_top_and_other(self):
        r = [("198.51.100.{}".format(i), "sshd", NOW - 60, None, None) for i in range(5)]
        cc = {"198.51.100.{}".format(i): c for i, c in enumerate(["CN", "RU", "US", "DE", "FR"])}
        out = f2b.by_country(r, cc, top=2)
        self.assertEqual(len(out["rows"]), 2)
        self.assertEqual(out["other"], {"countries": 3, "ips": 3, "bans": 3})

    def test_public_address_without_country_is_pending(self):
        out = f2b.by_country([("8.8.8.8", "sshd", NOW, None, None)], {})
        self.assertEqual((out["pending"], out["private"]), (1, 0))

    def test_top_ips(self):
        top = f2b.top_ips(f2b.in_window(rows(), NOW, f2b.RANGES["7d"]))
        self.assertEqual(top[0]["ip"], "198.51.100.1")
        self.assertEqual(top[0]["bans"], 3)
        self.assertEqual(top[0]["jails"], ["sshd", "recidive"])
        self.assertEqual(top[0]["last"], NOW - 10 * 60)
        self.assertEqual([t["ip"] for t in top[1:]], ["203.0.113.7", "203.0.113.8"])   # same count: newest first

    def test_timeline_hourly(self):
        tl = f2b.timeline(rows(), NOW, f2b.RANGES["24h"])
        self.assertEqual(tl["step"], H)
        self.assertEqual(len(tl["t"]), 25)                     # the hour 24 h ago, partly in the window, to now
        self.assertEqual(tl["t"][-1], NOW - NOW % H)
        self.assertEqual(sum(tl["total"]), 3)
        self.assertEqual(tl["total"][-1], 1)
        self.assertEqual([s["name"] for s in tl["series"]], ["sshd", "recidive"])
        self.assertEqual(sum(tl["data"]["j0"]) + sum(tl["data"]["j1"]), 3)

    def test_timeline_daily_local_days(self):
        tl = f2b.timeline(rows(), NOW, f2b.RANGES["7d"], tzo=330)    # India: days start at 18:30 UTC
        self.assertEqual(tl["step"], D)
        self.assertTrue(all((t + 330 * 60) % D == 0 for t in tl["t"]))
        self.assertEqual(len(tl["t"]), 8)
        self.assertEqual(sum(tl["total"]), 5)

    def test_timeline_groups_small_jails_as_other(self):
        r = [("1.1.1.{}".format(i), "j{}".format(i), NOW - 60 * (i + 1), None, None) for i in range(7)]
        tl = f2b.timeline(r, NOW, D, max_jails=4)
        self.assertEqual(len(tl["series"]), 5)
        self.assertEqual(tl["series"][-1]["key"], "other")
        self.assertEqual(sum(tl["data"]["other"]), 3)

    def test_timeline_empty_has_one_series_of_zeros(self):
        tl = f2b.timeline([], NOW, D)
        self.assertEqual(tl["series"], [{"key": "total", "name": "Bans"}])
        self.assertEqual(sum(tl["data"]["total"]), 0)
        self.assertEqual(len(tl["data"]["total"]), len(tl["t"]))

    def test_pick_failures(self):
        r = rows()
        self.assertEqual(f2b.pick_failures({"ip": "198.51.100.1", "jail": "sshd", "start": NOW - 3 * H}, r), 6)
        self.assertEqual(f2b.pick_failures({"ip": "198.51.100.1", "jail": "sshd", "start": None}, r), 5)   # newest
        self.assertIsNone(f2b.pick_failures({"ip": "9.9.9.9", "jail": "sshd", "start": NOW}, r))


class SearchPaging(unittest.TestCase):
    items = [{"ip": "198.51.100.{}".format(i), "jail": "sshd" if i % 2 else "recidive", "cc": "CN" if i < 5 else "RU"}
             for i in range(23)] + [{"ip": "2001:db8::1", "jail": "swizzin-panel", "cc": None}]

    def test_ip_prefix(self):
        self.assertEqual(len(f2b.search(self.items, "198.51.100.1")), 11)    # .1 and .10-.19
        self.assertEqual(len(f2b.search(self.items, "2001:DB8")), 1)

    def test_jail_and_country(self):
        self.assertEqual(len(f2b.search(self.items, "panel")), 1)
        self.assertEqual(len(f2b.search(self.items, "recid")), 12)
        self.assertEqual(len(f2b.search(self.items, "cn")), 5)
        self.assertEqual(len(f2b.search(self.items, "russ", {"RU"})), 18)   # the browser matched "Russia" -> RU
        self.assertEqual(len(f2b.search(self.items, "")), 24)

    def test_codes_param(self):
        self.assertEqual(f2b.codes("cn,TW,xxx,<s>,"), {"CN", "TW"})

    def test_paging(self):
        p = f2b.page(self.items, 3, 10)
        self.assertEqual((p["page"], p["pages"], p["per"], p["total"], len(p["items"])), (3, 3, 10, 24, 4))
        self.assertEqual(f2b.page(self.items, 99, 25)["page"], 1)            # clamped
        self.assertEqual(f2b.page(self.items, "x", 7)["per"], 10)            # only 10 / 25 / 50
        self.assertEqual(f2b.page([], 1, 10)["pages"], 1)


class ClientAddress(unittest.TestCase):
    def test_behind_nginx(self):
        env = {"REMOTE_ADDR": "203.0.113.50", "werkzeug.proxy_fix.orig": {"REMOTE_ADDR": "127.0.0.1"}}
        got = f2b.client_addresses(env, {"X-Real-IP": "203.0.113.50", "X-Forwarded-For": "10.0.0.2, 203.0.113.50"})
        self.assertEqual(got, ["203.0.113.50", "10.0.0.2"])

    def test_headers_ignored_from_a_direct_client(self):
        env = {"REMOTE_ADDR": "1.2.3.4", "werkzeug.proxy_fix.orig": {"REMOTE_ADDR": "198.51.100.9"}}
        got = f2b.client_addresses(env, {"X-Real-IP": "1.2.3.4", "X-Forwarded-For": "1.2.3.4"})
        self.assertEqual(got, ["198.51.100.9"])

    def test_ipv4_mapped_and_ipv6_loopback(self):
        env = {"REMOTE_ADDR": "::1"}
        self.assertEqual(f2b.client_addresses(env, {"X-Real-IP": "::ffff:203.0.113.5"}), ["203.0.113.5"])
        self.assertEqual(f2b.client_addresses({"REMOTE_ADDR": "::1"}, {}), ["::1"])

    def test_old_werkzeug_key(self):
        env = {"REMOTE_ADDR": "5.5.5.5", "werkzeug.proxy_fix.orig_remote_addr": "127.0.0.1"}
        self.assertEqual(f2b.client_addresses(env, {"X-Real-IP": "203.0.113.1"}), ["203.0.113.1"])


class Validate(unittest.TestCase):
    jails = ["sshd", "recidive"]

    def test_own_address_refused(self):
        with self.assertRaises(ValueError) as e:
            f2b.validate({"action": "ban", "ip": "203.0.113.50", "jail": "sshd"}, self.jails, ["203.0.113.50"])
        self.assertIn("lock you out", str(e.exception))
        with self.assertRaises(ValueError):
            f2b.validate({"action": "ban", "ip": "::ffff:203.0.113.50", "jail": "sshd"}, self.jails, ["203.0.113.50"])

    def test_ban(self):
        self.assertEqual(f2b.validate({"action": "ban", "ip": "198.51.100.4", "jail": "sshd"}, self.jails, []),
                         ["ban", "198.51.100.4", "sshd"])
        for bad in ({"ip": "127.0.0.1", "jail": "sshd"}, {"ip": "x", "jail": "sshd"}, {"ip": "1.2.3.4", "jail": "nope"},
                    {"ip": "1.2.3.4", "jail": "-rf"}, {"ip": "1.2.3.4"}):
            with self.assertRaises(ValueError):
                f2b.validate(dict(bad, action="ban"), self.jails, [])

    def test_unban(self):
        self.assertEqual(f2b.validate({"action": "unban", "ip": "198.51.100.4"}, self.jails, []), ["unban", "198.51.100.4"])
        self.assertEqual(f2b.validate({"action": "unban", "ip": "198.51.100.4", "jail": "sshd"}, self.jails, []),
                         ["unban", "198.51.100.4", "sshd"])

    def test_set_ranges(self):
        ok = lambda k, v: f2b.validate({"action": "set", "jail": "sshd", "key": k, "value": v}, self.jails, [])  # noqa: E731
        self.assertEqual(ok("bantime", -1), ["set", "sshd", "bantime", "-1"])
        self.assertEqual(ok("bantime", "3600"), ["set", "sshd", "bantime", "3600"])
        self.assertEqual(ok("maxretry", 100), ["set", "sshd", "maxretry", "100"])
        for k, v in (("bantime", 59), ("findtime", -1), ("findtime", 31536001), ("maxretry", 0), ("maxretry", 101),
                     ("bantime", True), ("bantime", "1h"), ("ignoreip", "1"), ("bantime", None)):
            with self.assertRaises(ValueError):
                ok(k, v)

    def test_ignore(self):
        self.assertEqual(f2b.validate({"action": "ignore_add", "net": "203.0.113.9/24"}, self.jails, []),
                         ["ignore", "add", "203.0.113.0/24"])
        self.assertEqual(f2b.validate({"action": "ignore_remove", "net": "2001:db8::1"}, self.jails, []),
                         ["ignore", "remove", "2001:db8::1"])
        for bad in ("10.0.0.0/7", "2001::/16", "1.2.3.4/33", "example.com", "1.2.3.4 5.6.7.8"):
            with self.assertRaises(ValueError):
                f2b.validate({"action": "ignore_add", "net": bad}, self.jails, [])

    def test_unknown(self):
        with self.assertRaises(ValueError):
            f2b.validate({"action": "flush"}, self.jails, [])
        with self.assertRaises(ValueError):
            f2b.validate(["ban"], self.jails, [])


class ExitCodes(unittest.TestCase):
    def test_mapping(self):
        self.assertEqual(f2b.result(0, "unbanned\n", ""), (True, "unbanned", 200, False))
        ok, msg, st, upd = f2b.result(1, "", "sudo: a password is required")
        self.assertEqual((ok, msg, st, upd), (False, f2b.NEEDS_UPDATE, 503, True))
        self.assertEqual(f2b.result(1, "", "1.2.3.4 is not banned in sshd")[1], "1.2.3.4 is not banned in sshd")
        self.assertTrue(f2b.result(2, "", "1.2.3.4 is in sshd's ignoreip")[1].startswith("Refused: "))
        self.assertEqual(f2b.result(2, "", "x")[2], 400)
        self.assertEqual(f2b.result(3, "", "fail2ban isn't running")[1:3], ("fail2ban isn't running", 409))
        self.assertIn("try again", f2b.result(4, "", "busy")[1])
        self.assertEqual(f2b.result(124, "", "")[2], 504)
        self.assertEqual(f2b.result(127, "", "No such file")[2], 503)


class Fixture(unittest.TestCase):
    """A fake /var/lib/swizzin with fail2ban.json and the ledger."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.json = os.path.join(self.dir, "fail2ban.json")
        self.ledger = os.path.join(self.dir, "f2b-ledger.sqlite3")
        self.cfg = {"F2B_JSON": self.json, "F2B_LEDGER": self.ledger, "PLACE_LOOKUPS": False,
                    "IPCOUNTRY_FILE": os.path.join(self.dir, "ipcountry.json"), "F2B_CMD": ["true"]}
        f2b._cache.update({"json": (None, None), "ledger": (None, 0, None), "ignore": (0, None)})
        f2b._pending["unban"].clear()
        f2b._pending["ban"][:] = []
        import core.ipcountry as ipc
        ipc._state["cache"] = None
        self.addCleanup(lambda: setattr(ipc, "_state", dict(ipc._state, cache=None)))
        self.addCleanup(shutil.rmtree, self.dir)
        self.patches = [mock.patch.object(f2b, "installed", return_value=True)]
        for p in self.patches:
            p.start()
            self.addCleanup(p.stop)

    def write_json(self, **over):
        d = {"updated": NOW - 60, "running": True,
             "jails": [{"name": "sshd", "currently_banned": 2, "total_banned": 9, "currently_failed": 1, "total_failed": 30},
                       {"name": "recidive", "currently_banned": 1, "total_banned": 1, "currently_failed": 0, "total_failed": 0}],
             "active": [{"ip": "198.51.100.1", "jail": "sshd", "start": NOW - 10 * 60, "end": NOW + 50 * 60},
                        {"ip": "203.0.113.7", "jail": "sshd", "start": NOW - 2 * D, "end": None},
                        {"ip": "198.51.100.1", "jail": "recidive", "start": NOW - 3 * H + 5, "end": None}],
             "jail_config": {"sshd": {"bantime": 600, "findtime": 600, "maxretry": 5, "ignoreip": ["127.0.0.0/8"],
                                      "backend": "systemd", "filter": "sshd", "enabled": True},
                             "recidive": {"bantime": -1, "findtime": 86400, "maxretry": 5, "ignoreip": [],
                                          "backend": "auto", "filter": None, "enabled": True}},
             "ledger": True}
        d.update(over)
        for k in [k for k, v in over.items() if v is None]:
            del d[k]
        with open(self.json, "w") as f:
            json.dump(d, f)
        f2b._cache["json"] = (None, None)

    def write_ledger(self, data=None):
        con = sqlite3.connect(self.ledger)
        con.execute("CREATE TABLE bans (id INTEGER PRIMARY KEY, ip TEXT, jail TEXT, t INTEGER, bantime INTEGER, "
                    "failures INTEGER, UNIQUE(ip, jail, t))")
        con.executemany("INSERT INTO bans (ip, jail, t, bantime, failures) VALUES (?, ?, ?, ?, ?)", data or rows())
        con.commit()
        con.close()
        f2b._cache["ledger"] = (None, 0, None)


class Readers(Fixture):
    def test_full_summary(self):
        self.write_json()
        self.write_ledger()
        s = f2b.summary(self.cfg, "7d", 0, you=["203.0.113.200"], now=NOW)
        self.assertEqual(s["state"], "ok")
        self.assertEqual(s["alltime"], {"ips": 5, "bans": 7, "first": NOW - 40 * D, "permanent": 2})
        self.assertEqual(s["live"]["banned_now"], 3)
        self.assertEqual((s["live"]["bans"], s["live"]["ips"]), (5, 3))
        self.assertEqual(s["live"]["busiest"], {"jail": "sshd", "bans": 3})
        self.assertEqual(s["you"], "203.0.113.200")
        sshd = [j for j in s["jails"] if j["name"] == "sshd"][0]
        self.assertEqual((sshd["window_bans"], sshd["active"], sshd["alltime_bans"], sshd["bantime"]), (3, 2, 5, 600))
        self.assertTrue(s["actions"]["available"])
        self.assertTrue(s["ledger"]["available"])
        self.assertEqual(sum(s["timeline"]["total"]), 5)

    def test_bad_range(self):
        self.assertEqual(f2b.summary(self.cfg, "1y")[1], 400)
        self.assertEqual(f2b.top_page(self.cfg, "1y")[1], 400)

    def test_missing_json_and_ledger(self):
        s = f2b.summary(self.cfg, "24h", now=NOW)
        self.assertEqual(s["state"], "no_collector")
        self.assertIn("box update", s["message"])
        self.assertFalse(s["ledger"]["available"])
        self.assertIsNone(s["alltime"]["ips"])
        self.assertIsNone(s["timeline"])
        self.assertEqual(f2b.active_page(self.cfg)["total"], 0)
        self.assertEqual(f2b.top_page(self.cfg, "7d")["total"], 0)

    def test_not_installed(self):
        with mock.patch.object(f2b, "installed", return_value=False):
            cfg = dict(self.cfg)
            del cfg["F2B_CMD"]
            s = f2b.summary(cfg, "7d", now=NOW)
        self.assertEqual(s["state"], "not_installed")
        self.assertFalse(s["actions"]["available"])

    def test_not_running(self):
        self.write_json(running=False, jails=[], active=[])
        self.assertEqual(f2b.summary(self.cfg, "7d", now=NOW)["state"], "not_running")

    def test_old_swizzin_without_active_or_ledger(self):
        self.write_json(active=None, jail_config=None, ledger=None, banned_now=4)
        s = f2b.summary(self.cfg, "7d", now=NOW)
        self.assertEqual(s["state"], "old")
        self.assertIn("box update", s["message"])
        self.assertEqual(s["live"]["banned_now"], 4)
        self.assertIsNone(s["alltime"]["permanent"])
        self.assertIn("box update", s["ledger"]["message"])
        self.assertFalse(f2b.active_page(self.cfg)["available"])

    def test_stale_collector(self):
        self.write_json(updated=NOW - 3600)
        self.assertEqual(f2b.summary(self.cfg, "7d", now=NOW)["state"], "stale")

    def test_broken_json(self):
        with open(self.json, "w") as f:
            f.write("{half")
        s = f2b.summary(self.cfg, "7d", now=NOW)
        self.assertEqual(s["state"], "error")

    def test_ledger_error_reported(self):
        self.write_json(ledger=False, ledger_error="disk full")
        s = f2b.summary(self.cfg, "7d", now=NOW)
        self.assertIn("disk full", s["ledger"]["message"])

    def test_ledger_locked(self):
        self.write_json()
        self.write_ledger()
        cfg = dict(self.cfg, F2B_LEDGER_TRIES=2)
        lock = sqlite3.connect(self.ledger, timeout=0)
        lock.execute("BEGIN EXCLUSIVE")
        try:
            with mock.patch.object(f2b, "_connect", side_effect=lambda p: sqlite3.connect(
                    "file:{}?mode=ro".format(p), uri=True, timeout=0.01)):
                s = f2b.summary(cfg, "7d", now=NOW)
                self.assertFalse(s["ledger"]["available"])
                self.assertTrue(s["ledger"]["busy"])
                self.assertIsNone(s["alltime"]["ips"])
                self.assertEqual(s["live"]["banned_now"], 3)      # the live figures still show
        finally:
            lock.rollback()
            lock.close()
        # once readable it's cached; locked again (file changed) -> the last reading, marked busy
        s = f2b.summary(cfg, "7d", now=NOW)
        self.assertTrue(s["ledger"]["available"])
        f2b._cache["ledger"] = (("changed",), 0, f2b._cache["ledger"][2])
        lock = sqlite3.connect(self.ledger, timeout=0)
        lock.execute("BEGIN EXCLUSIVE")
        try:
            with mock.patch.object(f2b, "_connect", side_effect=lambda p: sqlite3.connect(
                    "file:{}?mode=ro".format(p), uri=True, timeout=0.01)):
                s = f2b.summary(cfg, "7d", now=NOW)
            self.assertTrue(s["ledger"]["busy"])
            self.assertEqual(s["alltime"]["ips"], 5)
        finally:
            lock.rollback()
            lock.close()

    def test_ledger_without_table(self):
        self.write_json()
        sqlite3.connect(self.ledger).close()
        with open(self.ledger, "wb") as f:
            f.write(b"")
        con = sqlite3.connect(self.ledger)
        con.execute("CREATE TABLE other (x)")
        con.commit()
        con.close()
        s = f2b.summary(self.cfg, "7d", now=NOW)
        self.assertFalse(s["ledger"]["available"])
        self.assertIn("couldn't be read", s["ledger"]["message"])

    def test_active_page_search_failures(self):
        self.write_json()
        self.write_ledger()
        with mock.patch("core.ipcountry.countries", return_value={"198.51.100.1": "CN", "203.0.113.7": "RU"}):
            p = f2b.active_page(self.cfg, "", None, 1, 10)
            self.assertEqual(p["total"], 3)
            first = p["items"][0]
            self.assertEqual((first["ip"], first["cc"], first["failures"], first["permanent"]), ("198.51.100.1", "CN", 5, False))
            self.assertEqual(f2b.active_page(self.cfg, "203.")["total"], 1)
            self.assertEqual(f2b.active_page(self.cfg, "recidive")["total"], 1)
            self.assertEqual(f2b.active_page(self.cfg, "ru")["total"], 1)
            self.assertEqual(f2b.active_page(self.cfg, "china", "CN")["total"], 2)

    def test_top_page(self):
        self.write_json()
        self.write_ledger()
        p = f2b.top_page(self.cfg, "24h", now=NOW)
        self.assertEqual((p["total"], p["items"][0]["bans"]), (1, 3))
        p = f2b.top_page(self.cfg, "30d", per=25, now=NOW)
        self.assertEqual((p["total"], p["per"]), (4, 25))


class Actions(Fixture):
    def helper(self, rc, out="", err=""):
        return mock.patch.object(f2b, "run_helper", return_value=(rc, out, err))

    def test_unban_hides_the_row_until_the_collector_catches_up(self):
        self.write_json()
        with self.helper(0, "unbanned") as h:
            body, st = f2b.action(self.cfg, {"action": "unban", "ip": "198.51.100.1", "jail": "sshd"}, [])
        self.assertEqual(st, 200)
        h.assert_called_once_with(self.cfg, ["unban", "198.51.100.1", "sshd"])
        self.assertTrue(body["ok"])
        self.assertEqual(f2b.active_page(self.cfg)["total"], 2)
        # a newer snapshot is the truth again
        self.write_json(updated=int(time.time()) + 5)
        self.assertEqual(f2b.active_page(self.cfg)["total"], 3)

    def test_ban_shows_at_once(self):
        self.write_json()
        with self.helper(0, "banned"):
            body, st = f2b.action(self.cfg, {"action": "ban", "ip": "198.51.100.77", "jail": "recidive"}, ["203.0.113.200"])
        self.assertEqual(st, 200)
        items = f2b.active_page(self.cfg)["items"]
        self.assertEqual((items[0]["ip"], items[0]["pending"], items[0]["end"]), ("198.51.100.77", True, None))

    def test_own_address_never_reaches_the_helper(self):
        self.write_json()
        with self.helper(0) as h:
            body, st = f2b.action(self.cfg, {"action": "ban", "ip": "203.0.113.200", "jail": "sshd"}, ["203.0.113.200"])
        self.assertEqual(st, 400)
        self.assertIn("lock you out", body["error"])
        h.assert_not_called()

    def test_sudo_rule_missing(self):
        self.write_json()
        with self.helper(1, "", "sudo: a password is required"):
            body, st = f2b.action(self.cfg, {"action": "unban", "ip": "198.51.100.1"}, [])
        self.assertEqual((st, body["needs_update"], body["error"]), (503, True, f2b.NEEDS_UPDATE))

    def test_no_helper_rule_detected_up_front(self):
        self.write_json()
        cfg = dict(self.cfg)
        del cfg["F2B_CMD"]
        with mock.patch.object(f2b, "actions_available", return_value=False), self.helper(0) as h:
            body, st = f2b.action(cfg, {"action": "unban", "ip": "198.51.100.1"}, [])
            self.assertEqual(st, 503)
            h.assert_not_called()
            self.assertEqual(f2b.ignore_list(cfg)["message"], f2b.NEEDS_UPDATE)

    def test_helper_refusal_and_busy(self):
        self.write_json()
        with self.helper(2, "", "198.51.100.4 is in sshd's ignoreip"):
            body, st = f2b.action(self.cfg, {"action": "ban", "ip": "198.51.100.4", "jail": "sshd"}, [])
        self.assertEqual(st, 400)
        self.assertIn("ignoreip", body["error"])
        with self.helper(4, "", "busy"):
            self.assertEqual(f2b.action(self.cfg, {"action": "set", "jail": "sshd", "key": "maxretry", "value": 3}, [])[1], 409)

    def test_ignore_list(self):
        with self.helper(0, json.dumps({"web": ["203.0.113.0/24"], "sshd": ["203.0.113.0/24"]})):
            d = f2b.ignore_list(self.cfg)
        self.assertEqual((d["available"], d["web"]), (True, ["203.0.113.0/24"]))
        # cached; an add clears the cache
        with self.helper(0, "added"):
            f2b.action(self.cfg, {"action": "ignore_add", "net": "198.51.100.9"}, [])
        with self.helper(0, json.dumps({"web": ["198.51.100.9"], "sshd": []})):
            self.assertEqual(f2b.ignore_list(self.cfg)["web"], ["198.51.100.9"])

    def test_real_helper_command_line(self):
        # the sudo rule is only written when the panel's code names the helper (panel_sudoers)
        self.assertEqual(f2b._cmd({}), ["sudo", "-n", "/etc/swizzin/scripts/panel-f2b"])
        rc, out, err = f2b.run_helper({"F2B_CMD": [sys.executable, "-c", "import sys; print('saved'); sys.exit(0)"]}, [])
        self.assertEqual((rc, out), (0, "saved"))
        rc, out, err = f2b.run_helper({"F2B_CMD": ["/nonexistent/helper"]}, [])
        self.assertEqual(rc, 127)


if __name__ == "__main__":
    unittest.main()

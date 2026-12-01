"""Unit tests for the System pages: diagnostics, users, inventory, system packages, power, logs, audit log
(stdlib unittest, temp files and fake helper scripts; no root, no network).

    python -m unittest tests.test_system -v
"""
import io
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
import zipfile
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import core.apt as apt  # noqa: E402
import core.audit as audit  # noqa: E402
import core.diag as diag  # noqa: E402
import core.inventory as inventory  # noqa: E402
import core.logs as logs  # noqa: E402
import core.power as power  # noqa: E402
import core.sudo as sudo  # noqa: E402
import core.users as users  # noqa: E402


class Tmp(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.d, True)
        self._audit = audit.path()
        audit.configure({"AUDIT_FILE": os.path.join(self.d, "audit.jsonl")})
        self.addCleanup(audit.configure, {"AUDIT_FILE": self._audit})

    def p(self, *a):
        return os.path.join(self.d, *a)

    def script(self, name, body):
        path = self.p(name)
        with open(path, "w") as f:
            f.write("#!/bin/sh\n" + body)
        os.chmod(path, 0o755)
        return path


# ----------------------------------------------------------------------------- diagnostics
class Scrub(unittest.TestCase):
    def test_addresses(self):
        t = diag.scrub("from 203.0.113.7 and 2001:db8::1, at 14:32:05 (fe80::1%eth0) local 127.0.0.1 ::1 any 0.0.0.0")
        self.assertNotIn("203.0.113.7", t)
        self.assertNotIn("2001:db8::1", t)
        self.assertNotIn("fe80::1", t)
        self.assertIn("[IPv4]", t)
        self.assertIn("[IPv6]", t)
        self.assertIn("14:32:05", t)             # a clock time is not an address
        self.assertIn("127.0.0.1", t)            # loopback says nothing about anyone
        self.assertIn("0.0.0.0", t)

    def test_names_homes_and_host(self):
        t = diag.scrub("bob logged in; /home/alice/files; Ubuntu 24.04; bobby; host bob-server", ["bob", "alice", "ubuntu"], keep="bob-server")
        self.assertNotIn("bob logged", t)
        self.assertIn("[user] logged", t)
        self.assertIn("/home/[user]/files", t)
        self.assertIn("Ubuntu 24.04", t)         # user names are matched as written (lower case)
        self.assertIn("bobby", t)                # whole names only
        self.assertIn("bob-server", t)           # the host name stays even when it contains a user name

    def test_scrub_obj_and_bundle(self):
        report = {"t": 1700000000, "host": "box", "advanced": False, "groups": [
            {"id": "audit", "title": "Audit", "rows": [{"k": "2023", "v": "bob · power.reboot from 198.51.100.4"}],
             "entries": [{"t": 1, "user": "bob", "action": "power.reboot", "target": "server", "result": "ok"}]}]}
        safe = diag.shareable(report, ["bob"])
        self.assertTrue(safe["scrubbed"])
        self.assertEqual(safe["groups"][0]["entries"][0]["user"], "[user]")
        self.assertEqual(report["groups"][0]["entries"][0]["user"], "bob")     # the original is untouched
        z = zipfile.ZipFile(io.BytesIO(diag.bundle(report, ["bob"], ["WARNING bob failed from 192.0.2.9"])))
        self.assertEqual(sorted(z.namelist()), ["diagnostics.json", "diagnostics.txt", "panel-log.txt"])
        everything = "".join(z.read(n).decode() for n in z.namelist())
        for leak in ("bob", "198.51.100.4", "192.0.2.9"):
            self.assertNotIn(leak, everything)
        self.assertIn("swizzin panel diagnostics · box", z.read("diagnostics.txt").decode())

    def test_text(self):
        t = diag.text({"t": 0, "host": "h", "groups": [{"title": "Services", "rows": [
            {"k": "nginx.service", "v": "active (running)", "state": "ok"}, {"k": "x.timer", "v": "failed", "state": "crit"}]}]})
        self.assertIn("Services\n  nginx.service active (running)\n", t)
        self.assertIn("[problem]", t)


class Services(unittest.TestCase):
    SHOW = ("Id=nginx.service\nLoadState=loaded\nActiveState=active\nSubState=running\nUnitFileState=enabled\nResult=success\n"
            "ActiveEnterTimestampMonotonic=1000000\nLastTriggerUSecMonotonic=0\n\n"
            "Id=swizzin-smart.timer\nLoadState=loaded\nActiveState=active\nSubState=waiting\nUnitFileState=enabled\nResult=success\n"
            "ActiveEnterTimestampMonotonic=1000000\nLastTriggerUSecMonotonic=3000000000\n\n"
            "Id=swizzin-smart.service\nLoadState=loaded\nActiveState=failed\nSubState=failed\nUnitFileState=static\nResult=exit-code\n"
            "ActiveEnterTimestampMonotonic=0\nLastTriggerUSecMonotonic=0\n\n"
            "Id=fail2ban.service\nLoadState=not-found\nActiveState=inactive\nSubState=dead\nUnitFileState=\nResult=success\n"
            "ActiveEnterTimestampMonotonic=0\nLastTriggerUSecMonotonic=0\n")

    def test_parse_and_rows(self):
        blocks = {b["Id"]: b for b in diag.parse_show(self.SHOW)}
        self.assertEqual(len(blocks), 4)
        now = 1001 + 3600
        r = diag.unit_row(blocks["nginx.service"], btime=1000, now=now)
        self.assertEqual(r["state"], "ok")
        self.assertIn("for 1h 0m", r["v"])
        t = diag.unit_row(blocks["swizzin-smart.timer"], btime=1000, result_of=blocks["swizzin-smart.service"], now=now)
        self.assertEqual(t["state"], "crit")             # the timer runs, its job's last run failed
        self.assertIn("last run failed (exit-code)", t["v"])
        self.assertIn("last run 10 min ago", t["v"])
        self.assertEqual(diag.unit_row(blocks["fail2ban.service"])["v"], "not installed")

    def test_dist_versions(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        for n in ("Flask-2.3.3.dist-info", "flask_socketio-5.3.6.dist-info", "eventlet-0.33.3-py3.11.egg-info", "notes.txt"):
            os.mkdir(os.path.join(d, n))
        v = diag.dist_versions(paths=[d])
        self.assertEqual(v, {"flask": "2.3.3", "flask-socketio": "5.3.6", "eventlet": "0.33.3"})

    def test_ring(self):
        import logging
        diag.install_ring()
        seq0, _ = diag.ring_since(None)
        logging.getLogger("swizzin.test").warning("ring test line")
        seq1, new = diag.ring_since(seq0)
        self.assertEqual(new[-1].split(" ", 2)[2], "WARNING swizzin.test: ring test line")
        self.assertEqual(diag.ring_since(seq1)[1], [])


# ----------------------------------------------------------------------------- users
class Users(Tmp):
    def cfg(self):
        return {"PREFS_FILE": self.p("prefs.json")}

    def test_last_seen_throttle(self):
        users._mem.clear()
        cfg = self.cfg()
        self.assertTrue(users.touch(cfg, "alice", now=1000))
        self.assertFalse(users.touch(cfg, "alice", now=1030))        # within the minute: no write
        self.assertTrue(users.touch(cfg, "bob", now=1030))           # per user
        self.assertTrue(users.touch(cfg, "alice", now=1061))
        with open(self.p("lastseen.json")) as f:
            data = json.load(f)
        self.assertEqual(data, {"alice": 1061, "bob": 1030})          # only names and times
        self.assertEqual(oct(os.stat(self.p("lastseen.json")).st_mode & 0o777), "0o600")
        self.assertFalse(users.touch(cfg, "../evil", now=5000))
        self.assertFalse(users.touch(cfg, "x" * 80, now=5000))

    def test_due_is_cheap_and_per_user(self):
        users._mem.clear()
        users._mem["a"] = 100
        self.assertFalse(users.due("a", 150))
        self.assertTrue(users.due("a", 161))
        self.assertTrue(users.due("b", 150))

    def test_accounts_quota_and_roles(self):
        with open(self.p("passwd"), "w") as f:
            f.write("root:x:0:0::/root:/bin/bash\nadmin:x:1000:1000::/home/admin:/bin/bash\nbob:x:1001:1001::/home/bob:/usr/sbin/nologin\n"
                    "nobody:x:65534:65534::/nonexistent:/usr/sbin/nologin\nbroken line\n")
        acc = users.system_accounts(self.p("passwd"))
        self.assertEqual([(a["name"], a["login"]) for a in acc], [("admin", True), ("bob", False)])
        q = users.parse_quota("Disk quotas for user bob (uid 1001):\n     Filesystem  blocks   quota   limit   grace   files   quota   limit   grace\n"
                              "      /dev/md1 1048576* 1000000 1100000   6days    120       0       0\n")
        self.assertEqual(q, {"fs": "/dev/md1", "used": 1048576 * 1024, "limit": 1000000 * 1024, "hard": 1100000 * 1024, "over": True})
        self.assertIsNone(users.parse_quota("Disk quotas for user x (uid 1): none\n"))
        users._mem.clear()
        users.touch(self.cfg(), "bob", now=time.time())
        single = users.get(self.cfg(), ["admin", "bob", "kiosk"], "admin", False, quota_on=False, passwd=self.p("passwd"))
        self.assertEqual({u["name"]: u["role"] for u in single["dashboard"]}, {"admin": "admin", "bob": "admin", "kiosk": "admin"})
        self.assertEqual(single["counts"]["dashboard"], 3)
        self.assertEqual(single["counts"]["system"], 2)
        self.assertEqual([r["name"] for r in single["recent"]], ["bob"])
        shared = users.get(self.cfg(), ["admin", "bob"], "admin", True, quota_on=False, passwd=self.p("passwd"))
        self.assertEqual({u["name"]: u["role"] for u in shared["dashboard"]}, {"admin": "admin", "bob": "user"})
        self.assertTrue(shared["dashboard"][0]["owner"])


# ----------------------------------------------------------------------------- inventory
class Inventory(Tmp):
    def test_fake_binaries(self):
        b = self.p("bin")
        os.mkdir(b)
        for name, out in (("nginx", "nginx version: nginx/1.22.1 >&2"), ("php", "'PHP 8.2.7 (cli) (built: Jun 9 2023)'"),
                          ("redis-server", "'Redis server v=7.0.15 sha=00000000:0 malloc=jemalloc-5.3.0'"), ("vnstat", "'garbage'")):
            with open(os.path.join(b, name), "w") as f:
                f.write("#!/bin/sh\necho " + out + "\n")
            os.chmod(os.path.join(b, name), 0o755)
        with open(os.path.join(b, "ffmpeg"), "w") as f:
            f.write("#!/bin/sh\nsleep 5\n")
        os.chmod(os.path.join(b, "ffmpeg"), 0o755)
        tools = [t for t in inventory.TOOLS if t[0] in ("nginx", "php", "redis", "vnstat", "docker", "ffmpeg")]
        d = inventory.collect(path=b, tools=tools, timeout=1)
        got = {i["key"]: (i["installed"], i["version"]) for i in d["items"]}
        self.assertEqual(got["nginx"], (True, "1.22.1"))             # nginx -v answers on stderr
        self.assertEqual(got["php"], (True, "8.2.7"))
        self.assertEqual(got["redis"], (True, "7.0.15"))
        self.assertEqual(got["vnstat"], (True, None))                # there, but no version we recognise
        self.assertEqual(got["docker"], (False, None))               # not installed
        self.assertEqual(got["ffmpeg"], (True, None))                # didn't answer in time
        self.assertEqual(d["installed"], 5)

    def test_patterns(self):
        pat = {t[0]: t[3] for t in inventory.TOOLS}
        cases = {"sqlite3": ("3.40.1 2022-12-28 14:03:47 df5c", "3.40.1"), "fail2ban": ("Fail2Ban v1.0.2", "1.0.2"),
                 "smartctl": ("smartctl 7.3 2022-02-28 r5338 [x86_64-linux]", "7.3"), "mono": ("Mono JIT compiler version 6.12.0.200 (tarball)", "6.12.0.200"),
                 "dotnet": ("Microsoft.AspNetCore.App 8.0.1 [/x]\nMicrosoft.NETCore.App 8.0.1 [/usr/share/dotnet]", "8.0.1"),
                 "docker": ("Docker version 24.0.5, build ced0996", "24.0.5"), "rclone": ("rclone v1.60.1\n- os/version: debian", "1.60.1"),
                 "mariadb": ("mysql  Ver 15.1 Distrib 10.11.6-MariaDB, for debian-linux-gnu", "10.11.6"), "openssh": ("OpenSSH_9.2p1 Debian-2+deb12u3, OpenSSL 3.0.15", "9.2p1"),
                 "systemd": ("systemd 252 (252.33-1~deb12u1)\n+PAM", "252"), "java": ('openjdk version "17.0.13" 2024-10-15', "17.0.13"),
                 "ffmpeg": ("ffmpeg version 5.1.6-0+deb12u1 Copyright (c)", "5.1.6-0+deb12u1"), "zfs": ("zfs-2.1.11-1\nzfs-kmod-2.1.11-1", "2.1.11")}
        for key, (text, want) in cases.items():
            self.assertEqual(inventory.parse(pat[key], text), want, key)


# ----------------------------------------------------------------------------- system packages
LIST = """Listing...
libssl3/bookworm-security 3.0.16-1~deb12u1 amd64 [upgradable from: 3.0.15-1~deb12u1]
tzdata/bookworm-updates,bookworm 2025a-0+deb12u1 all [upgradable from: 2024a-0+deb12u1]
not a package line
"""


class Apt(Tmp):
    def test_parse_list(self):
        got = apt.clean_list(apt.parse_list(LIST))
        self.assertEqual([(p["name"], p["from"], p["to"], p["security"]) for p in got],
                         [("libssl3", "3.0.15-1~deb12u1", "3.0.16-1~deb12u1", True), ("tzdata", "2024a-0+deb12u1", "2025a-0+deb12u1", False)])
        self.assertIsNone(apt.clean_list({"not": "a list"}))
        self.assertEqual(apt.clean_list([{"name": "x", "security": "yes"}, 5])[0]["security"], False)

    def write_state(self, **st):
        with open(self.p("state.json"), "w") as f:
            json.dump(st, f)
        return self.p("state.json")

    def test_state_and_stale_boot(self):
        self.assertIsNone(apt.read_state(self.p("none.json")))
        p = self.write_state(state="running", started=int(time.time()) - 30, finished=None, packages=3, message="x", by="admin", boot="AAA", reboot_required=False)
        self.assertEqual(apt.read_state(p, boot_id="AAA")["state"], "running")
        stale = apt.read_state(p, boot_id="BBB")
        self.assertEqual(stale["state"], "interrupted")
        self.assertTrue(stale["stale"])
        p = self.write_state(state="running", started=int(time.time()) - 600, boot="AAA", by="../x")
        gone = apt.read_state(p, boot_id="AAA", active=False)
        self.assertEqual(gone["state"], "interrupted")                # the unit isn't running any more
        self.assertIsNone(gone["by"])                                 # never trusted
        self.assertEqual(apt.read_state(p, boot_id="AAA", active=None)["state"], "running")
        with open(p, "w") as f:
            f.write("{half")
        self.assertEqual(apt.read_state(p)["state"], "unknown")

    def cfg(self, body):
        return {"APT_CMD": [self.script("panel-apt", body)], "APT_STATE_FILE": self.p("state.json"), "APT_LOG_FILE": self.p("log"),
                "APT_LISTS_DIR": self.d, "REBOOT_FILE": self.p("reboot-required")}

    def test_status_upgrade_and_exit_codes(self):
        pk = json.dumps([{"name": "openssl", "from": "1", "to": "2", "origin": "bookworm-security", "arch": "amd64", "security": True}])
        cfg = self.cfg('case "$1" in list) echo \'%s\' ;; upgrade) echo "panel-apt: another apt or dpkg is running" >&2; exit 4 ;; esac\n' % pk)
        apt._list["t"] = 0
        st = apt.status(cfg, fresh=True)
        self.assertEqual((st["count"], st["security"], st["supported"], st["via"]), (1, 1, True, "helper"))
        ok, msg = apt.upgrade(cfg, "admin")
        self.assertFalse(ok)
        self.assertEqual(msg, "Another apt or dpkg is running")
        self.assertEqual(audit.recent(1)[0]["result"], "refused")
        # sudo without the rule yet
        cfg = self.cfg('echo "sudo: a password is required" >&2; exit 1\n')
        apt._list["t"] = 0
        st = apt.status(cfg, fresh=True)
        self.assertFalse(st["supported"])
        self.assertEqual(st["error"], sudo.REFUSED)
        apt._list.update(t=time.time(), key=apt._list_key(cfg), data=[{"name": "a"}], error=None, via="helper")
        self.assertEqual(apt.upgrade(cfg, "admin"), (False, sudo.REFUSED))

    def test_upgrade_ok_and_count_check(self):
        cfg = self.cfg('case "$1" in list) echo \'[{"name":"a"},{"name":"b"}]\' ;; upgrade) [ "$2 $3" = "--by admin" ] && echo started ;; esac\n')
        apt._list["t"] = 0
        self.assertFalse(apt.upgrade(cfg, "admin", expect=1)[0])     # the list grew since the admin confirmed
        self.assertEqual(apt.upgrade(cfg, "admin", expect=2), (True, "Upgrade started"))
        e = audit.recent(1)[0]
        self.assertEqual((e["user"], e["action"], e["target"], e["result"]), ("admin", "apt.upgrade", "2 packages", "started"))

    def test_refresh_in_background(self):
        cfg = self.cfg('case "$1" in refresh) echo refreshed ;; list) echo "[]" ;; esac\n')
        jobs = []
        apt._refresh.update(state=None)
        ok, _ = apt.refresh(cfg, "admin", start_thread=lambda fn, *a: jobs.append((fn, a)))
        self.assertTrue(ok)
        self.assertEqual(apt._refresh["state"], "running")
        self.assertFalse(apt.refresh(cfg, "admin", start_thread=lambda *a: None)[0])   # one at a time
        fn, a = jobs[0]
        fn(*a)
        self.assertEqual(apt._refresh["state"], "done")
        self.assertEqual(audit.recent(1)[0]["action"], "apt.refresh")

    def test_reboot_required(self):
        self.assertIsNone(apt.reboot_required(self.p("reboot-required")))
        with open(self.p("reboot-required"), "w") as f:
            f.write("*** System restart required ***\n")
        with open(self.p("reboot-required.pkgs"), "w") as f:
            f.write("libc6\nlinux-image-6.1.0-29-amd64\nlibc6\n")
        self.assertEqual(apt.reboot_required(self.p("reboot-required"))["packages"], ["libc6", "linux-image-6.1.0-29-amd64"])


# ----------------------------------------------------------------------------- power
class Power(Tmp):
    def test_parse(self):
        self.assertEqual(power.parse_status('{"pending": "reboot", "at": 1700000060}'), {"pending": "reboot", "at": 1700000060})
        self.assertIsNone(power.parse_status('{"pending": "explode"}'))
        self.assertIsNone(power.parse_status("nope"))
        self.assertEqual(power.parse_scheduled("USEC=1700000060000000\nWARN_WALL=1\nMODE=reboot\n"), {"pending": "reboot", "at": 1700000060})
        self.assertEqual(power.parse_scheduled("USEC=1700000060000000\nMODE=poweroff\n")["pending"], "poweroff")
        self.assertEqual(power.parse_scheduled("USEC=1\nMODE=dry-reboot\n"), {"pending": None, "at": None})

    def cfg(self, body):
        return {"POWER_CMD": [self.script("panel-power", body)], "SCHEDULED_FILE": self.p("scheduled")}

    def test_actions_and_exit_codes(self):
        host = power.hostname()
        cfg = self.cfg('case "$1" in reboot) echo \'{"pending": "reboot", "at": 1700000060}\' ;; cancel) echo \'{"pending": null, "at": null}\' ;; '
                       'poweroff) echo "panel-power: an upgrade from the panel is running; try again when it\'s done" >&2; exit 4 ;; '
                       'status) echo \'{"pending": null, "at": null}\' ;; esac\n')
        self.assertEqual(power.act(cfg, "reboot", "admin", "not-" + host)[0], False)   # host name must match
        self.assertEqual(power.act(cfg, "shutdown", "admin", host)[0], False)
        ok, msg, st = power.act(cfg, "reboot", "admin", host)
        self.assertTrue(ok)
        self.assertEqual(st["pending"], "reboot")
        self.assertEqual(audit.recent(1)[0]["action"], "power.reboot")
        ok, msg, st = power.act(cfg, "poweroff", "admin", host)
        self.assertFalse(ok)
        self.assertEqual(msg, "An upgrade from the panel is running; try again when it's done")
        self.assertEqual(audit.recent(1)[0]["result"], "refused")
        self.assertTrue(power.act(cfg, "cancel", "admin")[0])                          # no host name needed to cancel

    def test_status_without_sudo_reads_logind(self):
        cfg = self.cfg('echo "sudo: a password is required" >&2; exit 1\n')
        with open(self.p("scheduled"), "w") as f:
            f.write("USEC=1700000060000000\nMODE=poweroff\n")
        st = power.status(cfg, fresh=True)
        self.assertEqual((st["pending"], st["at"], st["supported"]), ("poweroff", 1700000060, False))
        self.assertEqual(st["message"], sudo.REFUSED)
        ok, msg, _ = power.act(cfg, "cancel", "admin")
        self.assertEqual((ok, msg), (False, sudo.REFUSED))

    def test_sudo_messages(self):
        self.assertTrue(sudo.refused(1, "sudo: a password is required"))
        self.assertTrue(sudo.refused(127, "No such file"))
        self.assertFalse(sudo.refused(1, "panel-apt: sudo: command not found in the list"))
        self.assertEqual(sudo.message(2, "usage: panel-power status"), "The server refused this request")
        self.assertEqual(sudo.message(3, "panel-power: CPU frequency scaling isn't available"), "CPU frequency scaling isn't available")
        self.assertIn("try again", sudo.message(4, ""))
        self.assertIn("too long", sudo.message(124, "", "Refreshing"))
        self.assertEqual(sudo.run(["/nonexistent/helper"], []), (127, "", sudo.run(["/nonexistent/helper"], [])[2]))


# ----------------------------------------------------------------------------- audit log
class Audit(Tmp):
    def test_record_recent_filter(self):
        audit.record("admin", "apt.refresh", "lists", "ok", now=10)
        audit.record("bob\nevil", "power.reboot", "server", "failed", "x" * 500, now=20)
        r = audit.recent(10)
        self.assertEqual([e["action"] for e in r], ["power.reboot", "apt.refresh"])
        self.assertEqual(r[0]["user"], "bob evil")                     # no control characters, one line per entry
        self.assertEqual(len(r[0]["detail"]), 300)
        self.assertEqual([e["action"] for e in audit.recent(10, action="apt.")], ["apt.refresh"])
        self.assertEqual(oct(os.stat(audit.path()).st_mode & 0o777), "0o600")

    def test_rotation_keeps_two(self):
        with mock.patch.object(audit, "MAX_BYTES", 400):
            for i in range(40):
                audit.record("admin", "test.n", str(i), "ok", now=i)
        p = audit.path()
        self.assertTrue(os.path.exists(p + ".1"))
        self.assertTrue(os.path.exists(p + ".2"))
        self.assertFalse(os.path.exists(p + ".3"))
        self.assertLessEqual(os.path.getsize(p), 400)
        r = audit.recent(5)
        self.assertEqual([e["target"] for e in r], ["39", "38", "37", "36", "35"])     # newest first across files

    def test_never_raises(self):
        audit.configure({"AUDIT_FILE": self.p("missing-dir", "audit.jsonl")})
        with self.assertLogs("core.audit", "WARNING"):
            self.assertFalse(audit.record("admin", "x.y", "z", "ok"))
        self.assertEqual(audit.recent(), [])

    def test_configure_next_to_prefs(self):
        self.assertEqual(audit.configure({"PREFS_FILE": self.p("prefs.json")}), self.p("audit.jsonl"))


# ----------------------------------------------------------------------------- logs
class Logs(Tmp):
    def cfg(self):
        os.makedirs(self.p("upgrades"))
        with open(self.p("upgrades", "sonarr.log"), "w") as f:
            f.write("one\ntwo\n")
        with open(self.p("secret"), "w") as f:
            f.write("root only\n")
        os.symlink(self.p("secret"), self.p("upgrades", "evil.log"))
        with open(self.p("apt.log"), "w") as f:
            f.write("".join("line %d\n" % i for i in range(300)))
        return {"UPGRADES_DIR": self.p("upgrades"), "APT_LOG_FILE": self.p("apt.log"), "APT_HISTORY_FILE": self.p("nope.log")}

    def test_names_only(self):
        cfg = self.cfg()
        names = [x["name"] for x in logs.available(cfg)]
        self.assertIn("upgrade-sonarr", names)
        self.assertNotIn("upgrade-evil", names)                          # a symlink is not followed
        for bad in ("../../etc/passwd", "/etc/passwd", "upgrade-../secret", "upgrade-evil", "apt-upgrade/../x", "", None, "Panel"):
            self.assertEqual(logs.read(cfg, bad).get("error"), "Unknown log", bad)
        self.assertEqual(logs.read(cfg, "upgrade-sonarr")["lines"], ["one", "two"])
        self.assertTrue(logs.read(cfg, "apt-history").get("missing"))

    def test_tail_and_follow(self):
        cfg = self.cfg()
        first = logs.read(cfg, "apt-upgrade", tail=5)
        self.assertEqual(first["lines"], ["line %d" % i for i in range(295, 300)])
        self.assertTrue(first["reset"])
        with open(self.p("apt.log"), "a") as f:
            f.write("new 1\nnew 2\npartial")
        more = logs.read(cfg, "apt-upgrade", tail=50, offset=first["offset"])
        self.assertEqual(more["lines"], ["new 1", "new 2"])               # only whole lines
        self.assertFalse(more["reset"])
        with open(self.p("apt.log"), "a") as f:
            f.write(" done\n")
        self.assertEqual(logs.read(cfg, "apt-upgrade", offset=more["offset"])["lines"], ["partial done"])
        with open(self.p("apt.log"), "w") as f:
            f.write("fresh\n")                                         # rotated / restarted: start over
        again = logs.read(cfg, "apt-upgrade", offset=more["offset"] + 20)
        self.assertTrue(again["reset"])
        self.assertEqual(again["lines"], ["fresh"])
        self.assertEqual(logs.read(cfg, "apt-upgrade", tail="lots")["lines"], ["fresh"])

    def test_panel_ring(self):
        out = logs.read({}, "panel")
        self.assertIsNone(out.get("error"))
        self.assertIsInstance(out["offset"], int)


if __name__ == "__main__":
    unittest.main()

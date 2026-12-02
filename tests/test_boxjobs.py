"""Unit tests for installs and removals from the panel (core/boxjobs.py), with a fake panel-box.

    python -m unittest tests.test_boxjobs -v
"""
import json
import os
import shutil
import stat
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import core.boxjobs as bj  # noqa: E402

FAKE = """#!/bin/sh
# records its arguments and stdin, answers like panel-box
echo "$@" >> "{d}/args"
cat > "{d}/stdin"
case "$1" in
  catalog) echo '{cat}' ;;
  plan) echo '{{"can": true, "keep": [{{"path": "/home/a/.config/Sonarr", "bytes": 1234}}, {{"path": 5}}], "keep_days": 14, "needs_missing": ["nginx", "../x"], "conflicts_running": [], "also_removes": ["rutorrent"]}}' ;;
  install) [ "$2" = "letsencrypt" ] && {{ echo "panel-box: Asks for your domain: run box install letsencrypt over SSH" >&2; exit 7; }}
           [ "$2" = "emby" ] && {{ echo "panel-box: emby can't run next to jellyfin" >&2; exit 8; }}
           [ "$2" = "radarr" ] && {{ echo "panel-box: An app upgrade is running; try again when it's done" >&2; exit 4; }}
           echo "20261202-101500-install-$2" ;;
  remove) echo "20261202-101500-remove-$2" ;;
  cancel) echo cancelling ;;
  restore) [ "$2" = "20261202-101500-remove-gone" ] && {{ echo "panel-box: no such copy (it may have expired)" >&2; exit 3; }}
           echo "restored 1" ;;
  discard) echo discarded ;;
  *) exit 2 ;;
esac
"""
CATALOG = {"version": 1, "keep_days": 14, "apps": {
    "sonarr": {"install": True, "remove": True, "why": None, "options": {}, "needs": [], "conflicts": []},
    "qbittorrent": {"install": True, "remove": True, "options": {"version": ["latest", "repo", "5.1"]}, "needs": [], "conflicts": []},
    "plex": {"install": True, "remove": True, "options": {"claim": True}},
    "letsencrypt": {"install": False, "remove": False, "why": "Asks for your domain"},
    "../evil": {"install": True}, "x": "not a dict"}}


class BoxJobs(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.state = os.path.join(self.d, "state")
        self.locks = os.path.join(self.d, "locks")
        for p in ("state/jobs", "state/copies", "locks"):
            os.makedirs(os.path.join(self.d, p))
        fake = os.path.join(self.d, "panel-box")
        with open(fake, "w") as f:
            f.write(FAKE.format(d=self.d, cat=json.dumps(CATALOG)))
        os.chmod(fake, os.stat(fake).st_mode | stat.S_IEXEC)
        self.cfg = {"BOX_CMD": [fake], "BOX_STATE": self.state, "BOX_LOCKS": self.locks}
        bj._cat.update(t=0.0, data=None, error=None)
        self.audit = mock.patch.object(bj.audit, "record").start()

    def tearDown(self):
        mock.patch.stopall()
        shutil.rmtree(self.d, ignore_errors=True)

    def args(self):
        with open(os.path.join(self.d, "args")) as f:
            return f.read().splitlines()

    def put(self, kind, obj, name=None):
        p = os.path.join(self.state, kind, (name or obj["id"]) + ".json")
        with open(p, "w") as f:
            json.dump(obj, f)
        return p

    # ------------------------------------------------------------------ catalogue, plan
    def test_catalog_is_checked_and_cached(self):
        d, why = bj.catalog(self.cfg)
        self.assertIsNone(why)
        self.assertEqual(sorted(d["apps"]), ["letsencrypt", "plex", "qbittorrent", "sonarr"])   # bad names dropped
        self.assertEqual(d["apps"]["qbittorrent"]["options"]["version"], ["latest", "repo", "5.1"])
        self.assertTrue(d["apps"]["plex"]["options"]["claim"])
        bj.catalog(self.cfg)
        self.assertEqual(self.args().count("catalog"), 1)          # cached

    def test_catalog_without_the_sudo_rule(self):
        with mock.patch.object(bj.sudo, "run", return_value=(1, "", "sudo: a password is required")):
            d, why = bj.catalog(self.cfg, fresh=True)
        self.assertIsNone(d)
        self.assertEqual(why, bj.sudo.REFUSED)
        st = bj.status(self.cfg)
        self.assertFalse(st["available"])

    def test_plan(self):
        p, why = bj.plan(self.cfg, "remove", "sonarr")
        self.assertEqual(p["keep"], [{"path": "/home/a/.config/Sonarr", "bytes": 1234}])
        self.assertEqual(p["needs_missing"], ["nginx"])
        self.assertEqual(p["also_removes"], ["rutorrent"])
        self.assertEqual(bj.plan(self.cfg, "format", "sonarr"), (None, "bad request"))
        self.assertEqual(bj.plan(self.cfg, "install", "../x"), (None, "bad request"))

    # ------------------------------------------------------------------ actions
    def test_install_options_and_audit(self):
        ok, msg, jid = bj.act(self.cfg, "alice", "install", "qbittorrent", {"version": "5.1", "source": ""})
        self.assertTrue(ok, msg)
        self.assertEqual(jid, "20261202-101500-install-qbittorrent")
        self.assertEqual(self.args()[-1], "install qbittorrent --version 5.1 --by alice")
        self.audit.assert_called_with("alice", "app install", "qbittorrent", "started", None)

    def test_claim_token_goes_on_stdin_only(self):
        ok, msg, jid = bj.act(self.cfg, "alice", "install", "plex", {"claim": " claim-AbCdEf123456 "})
        self.assertTrue(ok, msg)
        self.assertEqual(self.args()[-1], "install plex --claim-stdin --by alice")
        with open(os.path.join(self.d, "stdin")) as f:
            self.assertEqual(f.read(), "claim-AbCdEf123456\n")
        ok, msg, _ = bj.act(self.cfg, "alice", "install", "plex", {"claim": "my password"})
        self.assertFalse(ok)
        self.assertIn("claim token", msg)

    def test_refusals_say_why(self):
        ok, msg, _ = bj.act(self.cfg, "alice", "install", "letsencrypt")
        self.assertEqual((ok, msg), (False, "Asks for your domain: run box install letsencrypt over SSH"))
        ok, msg, _ = bj.act(self.cfg, "alice", "install", "emby")
        self.assertIn("next to jellyfin", msg)
        ok, msg, _ = bj.act(self.cfg, "alice", "install", "radarr")
        self.assertIn("upgrade is running", msg)
        self.assertEqual(bj.act(self.cfg, "alice", "install", "../x")[:2], (False, "Unknown app"))
        self.assertEqual(bj.act(self.cfg, "alice", "format")[:2], (False, "Unknown action"))
        self.assertEqual(bj.act(self.cfg, "alice", "restore", copy="../x")[:2], (False, "Unknown copy"))

    def test_replace_running_and_remove(self):
        bj.act(self.cfg, "alice", "install", "sonarr", {"replace": True})
        self.assertEqual(self.args()[-1], "install sonarr --replace-running --by alice")
        ok, msg, jid = bj.act(self.cfg, "alice", "remove", "sonarr")
        self.assertEqual((ok, jid), (True, "20261202-101500-remove-sonarr"))
        self.assertEqual(self.args()[-1], "remove sonarr --by alice")

    def test_restore_discard_cancel(self):
        self.assertEqual(bj.act(self.cfg, "alice", "restore", copy="20261202-101500-remove-sonarr")[:2], (True, "Settings put back"))
        self.assertEqual(self.args()[-1], "restore 20261202-101500-remove-sonarr --by alice")
        ok, msg, _ = bj.act(self.cfg, "alice", "restore", copy="20261202-101500-remove-gone")
        self.assertEqual((ok, msg), (False, "No such copy (it may have expired)"))
        self.assertTrue(bj.act(self.cfg, "alice", "discard", copy="20261202-101500-remove-sonarr")[0])
        self.assertTrue(bj.act(self.cfg, "alice", "cancel")[0])

    # ------------------------------------------------------------------ jobs, logs, copies
    def test_jobs_newest_first_checked_and_interrupted(self):
        self.put("jobs", {"id": "20261201-090000-install-sonarr", "action": "install", "app": "sonarr", "state": "done",
                          "started": 1, "ended": 2, "by": "alice"})
        self.put("jobs", {"id": "20261202-090000-remove-plex", "action": "remove", "app": "plex", "state": "running",
                          "boot": "old-boot", "copy": "20261202-090000-remove-plex"})
        self.put("jobs", {"id": "20261202-100000-install-x", "action": "rm -rf", "app": "x", "state": "done"})
        self.put("jobs", {"id": "bad"}, name="20261202-110000-install-y")
        with mock.patch.object(bj, "_boot", return_value="new-boot"):
            js = bj.jobs(self.cfg)
        self.assertEqual([j["id"] for j in js], ["20261202-090000-remove-plex", "20261201-090000-install-sonarr"])
        self.assertEqual(js[0]["state"], "interrupted")
        self.assertIn("restarted", js[0]["note"])
        with mock.patch.object(bj, "_boot", return_value="old-boot"):
            self.assertEqual(bj.jobs(self.cfg)[0]["state"], "running")
            st = bj.status(self.cfg)
        self.assertEqual(st["current"]["app"], "plex")

    def test_log_chunks_without_terminal_codes(self):
        jid = "20261202-090000-install-sonarr"
        with open(os.path.join(self.state, "jobs", jid + ".log"), "wb") as f:
            f.write(b"\x1b[32mInstalling sonarr\x1b[0m\r\nline two\n")
        text, nxt = bj.log_chunk(self.cfg, jid, 0)
        self.assertEqual(text, "Installing sonarr\nline two\n")
        self.assertEqual(bj.log_chunk(self.cfg, jid, nxt), ("", nxt))
        self.assertEqual(bj.log_chunk(self.cfg, "../../etc/passwd", 0), (None, 0))
        # a very long log (a compile) starts near its end
        with open(os.path.join(self.state, "jobs", jid + ".log"), "wb") as f:
            f.write(b"x" * (bj.LOG_CHUNK * 6))
        text, nxt = bj.log_chunk(self.cfg, jid, 0)
        self.assertEqual(nxt, bj.LOG_CHUNK * 3)

    def test_copies(self):
        now = time.time()
        self.put("copies", {"id": "20261202-090000-remove-sonarr", "app": "sonarr", "created": int(now), "expires": int(now) + 86400,
                            "paths": [{"path": "/home/a/.config/Sonarr", "stored": "/secret", "bytes": 5}], "bytes": 5, "restored": None})
        self.put("copies", {"id": "20261201-090000-remove-plex", "app": "plex", "created": 1, "expires": int(now) + 86400,
                            "paths": [], "restored": {"at": 5, "by": "alice"}})
        cs = bj.copies(self.cfg, now)
        self.assertEqual([c["app"] for c in cs], ["sonarr", "plex"])
        self.assertNotIn("stored", cs[0]["paths"][0])                 # where the copy lives stays server-side
        self.assertFalse(cs[0]["can_restore"])                       # sonarr isn't installed again yet
        open(os.path.join(self.locks, ".sonarr.lock"), "w").close()
        self.assertTrue(bj.copies(self.cfg, now)[0]["can_restore"])
        self.assertFalse(bj.copies(self.cfg, now)[1]["can_restore"])   # already put back


if __name__ == "__main__":
    unittest.main()

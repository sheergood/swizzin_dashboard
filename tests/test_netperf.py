"""Network Performance (core/netperf.py, core/speedtest.py) and the Network page's details (core/netinfo.py).

The ndt7 client itself is never run here: speedtest's child process is replaced by a fake that prints the
lines ndt7.py would (tests/test_core.py runs the real client against a local fake M-Lab)."""
import datetime as dt
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core import netinfo, netperf, speedtest  # noqa: E402

H = 3600


class FakePopen(object):
    """Stands in for the ndt7.py child process: prints the given JSON lines."""
    lines = []

    def __init__(self, *a, **k):
        self.env = k.get("env") or {}
        FakePopen.last_env = self.env
        self.stdout = iter([json.dumps(x) + "\n" for x in FakePopen.lines])

    def wait(self, timeout=None):
        return 0

    def kill(self):
        pass


class _Stdout(list):
    def close(self):
        pass


def fake_popen(lines):
    class P(FakePopen):
        def __init__(self, *a, **k):
            FakePopen.__init__(self, *a, **k)
            self.stdout = _Stdout(json.dumps(x) + "\n" for x in lines)
    return P


GOOD = [{"phase": "locate"},
        {"phase": "download", "mbps": 0, "server": {"machine": "mlab1-ams00.example", "site": "ams00", "city": "Amsterdam", "country": "NL"}},
        {"phase": "download", "mbps": 410.5, "rtt_ms": 12.3},
        {"phase": "upload", "mbps": 0},
        {"phase": "upload", "mbps": 220.1, "rtt_ms": 13.0},
        {"done": True, "download": 420.0, "upload": 230.5, "latency_ms": 11.8, "jitter_ms": 0.9, "bytes": 812000000,
         "server": {"machine": "mlab1-ams00.example", "site": "ams00", "city": "Amsterdam", "country": "NL"}, "at": None}]


class Base(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.cfg = {"SPEEDTEST_FILE": os.path.join(self.d, "speedtest.json")}
        speedtest._state.update(running=False, log=[])
        speedtest._run_fd["fd"] = None
        netperf._sched.update(fd=None, pid=None, started=None, thread=False, status=None, checked=None)

    def tearDown(self):
        netperf.release()

    def run_fake(self, lines, trigger="manual", server=None):
        lines = [dict(x) for x in lines]
        for x in lines:
            if x.get("done"):
                x["at"] = int(time.time())
        with mock.patch.object(speedtest.subprocess, "Popen", fake_popen(lines)), \
                mock.patch.object(speedtest.threading, "Thread") as T:
            ok, msg = speedtest.start(self.cfg, server=server, trigger=trigger)
            self.assertTrue(ok, msg)
            self.assertTrue(T.called)
            speedtest._run(self.cfg)                   # the thread's work, here


# ----------------------------------------------------------------------------- schedule maths
class Schedule(unittest.TestCase):
    def test_clean_accepts_and_keeps_current(self):
        s, err = netperf.clean_schedule({"enabled": True, "interval_h": "12", "retention_d": 0})
        self.assertIsNone(err)
        self.assertEqual((s["enabled"], s["interval_h"], s["retention_d"]), (True, 12, 0))
        s, err = netperf.clean_schedule({"retention_d": 30}, {"enabled": True, "interval_h": 3, "retention_d": 90})
        self.assertEqual((s["enabled"], s["interval_h"], s["retention_d"]), (True, 3, 30))

    def test_clean_refuses(self):
        for bad in ({"interval_h": 169}, {"interval_h": -1}, {"interval_h": 1.5}, {"interval_h": "x"}, {"interval_h": True},
                    {"retention_d": 3651}, {"enabled": "yes"}, {"enabled": 1}):
            s, err = netperf.clean_schedule(bad)
            self.assertIsNone(s, bad)
            self.assertTrue(err, bad)
        self.assertIsNotNone(netperf.clean_schedule("nope")[1])
        self.assertEqual(netperf.clean_schedule({"interval_h": 168})[0]["interval_h"], 168)
        self.assertEqual(netperf.clean_schedule({"interval_h": 2.0})[0]["interval_h"], 2)

    def test_off_and_manual_only(self):
        now = 1000000
        self.assertIsNone(netperf.next_run({"enabled": False, "interval_h": 6}, now - 10, now))
        self.assertIsNone(netperf.next_run({"enabled": True, "interval_h": 0}, now - 10, now))
        self.assertIsNone(netperf.next_run(None, None, now))
        self.assertFalse(netperf.is_due({"enabled": True, "interval_h": 0}, None, now))

    def test_next_from_last_run_or_saved(self):
        now = 1000000
        s = {"enabled": True, "interval_h": 6, "saved_at": now - 10 * H}
        # a test 2 h ago: next one 4 h from now (any test resets the clock)
        self.assertEqual(netperf.next_run(s, now - 2 * H, now), now + 4 * H)
        # nothing since the schedule was saved 10 h ago: overdue, due now
        self.assertEqual(netperf.next_run(s, now - 30 * H, now), now - 4 * H)
        self.assertTrue(netperf.is_due(s, now - 30 * H, now))
        # saved after the last test: counted from the save
        s2 = dict(s, saved_at=now - H)
        self.assertEqual(netperf.next_run(s2, now - 30 * H, now), now + 5 * H)
        # never run, never saved: one interval from now
        self.assertEqual(netperf.next_run({"enabled": True, "interval_h": 1}, None, now), now + H)

    def test_restart_keeps_plan_and_waits_after_boot(self):
        now = 1000000
        s = {"enabled": True, "interval_h": 6, "saved_at": now - 20 * H}
        started = now - 10                     # the panel just came back; the run was due 8 h ago
        self.assertEqual(netperf.next_run(s, now - 14 * H, now, started), started + netperf.START_GRACE)
        self.assertFalse(netperf.is_due(s, now - 14 * H, now, started))
        self.assertTrue(netperf.is_due(s, now - 14 * H, started + netperf.START_GRACE, started))
        # not missed: the plan from disk stands
        self.assertEqual(netperf.next_run(s, now - H, now, started), now + 5 * H)

    def test_retention_cutoff(self):
        self.assertIsNone(netperf.prune_cutoff(0, 1000000))
        self.assertIsNone(netperf.prune_cutoff(None, 1000000))
        self.assertEqual(netperf.prune_cutoff(2, 1000000), 1000000 - 2 * 86400)

    def test_page_info(self):
        self.assertEqual(netperf.page_info(0, 1, 25), (1, 1, 0, 25))
        self.assertEqual(netperf.page_info(51, 3, 25), (3, 3, 50, 25))
        self.assertEqual(netperf.page_info(51, 9, 25), (3, 3, 50, 25))
        self.assertEqual(netperf.page_info(51, -2, 25), (1, 3, 0, 25))
        self.assertEqual(netperf.page_info(51, "x", "y"), (1, 3, 0, 25))
        self.assertEqual(netperf.page_info(1000, 1, 100000)[3], netperf.MAX_PER_PAGE)


# ----------------------------------------------------------------------------- history store
class HistoryStore(Base):
    def add(self, h, t, ok=1, trigger="manual", down=100.0):
        h.add({"t": t, "trigger": trigger, "ok": ok, "server": "m", "down": down if ok else None, "up": 50.0 if ok else None,
               "latency": 10.0 if ok else None, "error": None if ok else "boom"})

    def test_paging_order_and_filter(self):
        h = netperf.history(self.cfg)
        for i in range(60):
            self.add(h, 1000 + i, trigger="scheduled" if i % 3 == 0 else "manual", down=float(i))
        p = h.page(1, 25)
        self.assertEqual((p["total"], p["pages"], p["page"], len(p["rows"])), (60, 3, 1, 25))
        self.assertEqual(p["rows"][0]["t"], 1059)                   # newest first
        p3 = h.page(3, 25)
        self.assertEqual(len(p3["rows"]), 10)
        self.assertEqual(p3["rows"][-1]["t"], 1000)
        self.assertEqual(h.page(99, 25)["page"], 3)                 # clamped
        s = h.page(1, 25, "scheduled")
        self.assertEqual((s["total"], s["trigger"]), (20, "scheduled"))
        self.assertTrue(all(r["trigger"] == "scheduled" for r in s["rows"]))
        self.assertEqual(h.page(1, 25, "evil' OR 1=1")["total"], 60)   # unknown filter = all
        self.assertEqual([r["t"] for r in h.since(1057)], [1057, 1058, 1059])

    def test_prune(self):
        h = netperf.history(self.cfg)
        now = 10 * 86400
        for t in (now - 5 * 86400, now - 3 * 86400, now - 86400, now):
            self.add(h, t)
        self.assertEqual(h.prune(netperf.prune_cutoff(2, now)), 2)
        self.assertEqual(h.count(), 2)
        self.assertEqual(h.prune(None), 0)

    def test_record_applies_retention(self):
        netperf.update_schedule(self.cfg, retention_d=1)
        h = netperf.history(self.cfg)
        self.add(h, int(time.time()) - 3 * 86400)
        netperf.record(self.cfg, None, "M-Lab said no", {"trigger": "scheduled", "requested": "mlab1-x"})
        rows = h.page()["rows"]
        self.assertEqual(len(rows), 1)                             # the old one went
        self.assertEqual((rows[0]["ok"], rows[0]["trigger"], rows[0]["error"], rows[0]["server"]), (0, "scheduled", "M-Lab said no", "mlab1-x"))

    def test_csv_and_summary(self):
        now = int(time.time())
        rows = [{"t": now - 60, "trigger": "manual", "ok": 1, "server": "mlab1-ams00", "city": "Amsterdam, \"NH\"", "country": "NL",
                 "down": 100.0, "up": 50.0, "latency": 10.0, "jitter": None, "bytes": 5, "error": None},
                {"t": now - 30, "trigger": "scheduled", "ok": 0, "server": None, "city": None, "country": None,
                 "down": None, "up": None, "latency": None, "jitter": None, "bytes": None, "error": "boom"},
                {"t": now, "trigger": "manual", "ok": 1, "server": "x", "city": None, "country": None,
                 "down": 300.0, "up": 70.0, "latency": 14.0, "jitter": 1.0, "bytes": None, "error": None}]
        text = netperf.to_csv(rows).splitlines()
        self.assertEqual(len(text), 4)
        self.assertTrue(text[0].startswith("time_utc,unix_time,trigger,result"))
        self.assertIn('"Amsterdam, ""NH"""', text[1])
        self.assertIn(",failed,", text[2])
        s = netperf.summarize(rows, now)
        self.assertEqual((s["tests"], s["failed"], s["down_median"], s["down_best"], s["latency_median"]), (2, 1, 200.0, 300.0, 12.0))
        self.assertIsNone(netperf.summarize([], now)["down_median"])

    def test_thin_keeps_newest(self):
        rows = [{"t": i} for i in range(5000)]
        out = netperf.thin(rows, 100)
        self.assertEqual(len(out), 100)
        self.assertEqual(out[-1]["t"], 4999)
        self.assertEqual(netperf.thin(rows[:10], 100), rows[:10])

    def test_chart_ranges(self):
        self.assertIsNone(netperf.chart(self.cfg, "1y"))
        h = netperf.history(self.cfg)
        now = int(time.time())
        self.add(h, now - 40 * 86400)
        self.add(h, now - 86400, down=200.0)
        self.add(h, now - 600, ok=0)
        c = netperf.chart(self.cfg, "30d")
        self.assertEqual((c["range"], c["down"]), ("30d", [200.0]))    # failed tests aren't on the chart
        self.assertEqual(len(netperf.chart(self.cfg, "all")["t"]), 2)

    def test_legacy_result_imported_once(self):
        with open(self.cfg["SPEEDTEST_FILE"], "w") as f:
            json.dump({"done": True, "download": 90.0, "upload": 9.0, "latency_ms": 20.0, "at": int(time.time()) - 99,
                       "server": {"machine": "mlab1-old", "city": "Paris", "country": "FR"}}, f)
        st = netperf.state(self.cfg)
        self.assertEqual(st["history"]["total"], 1)
        self.assertEqual(st["history"]["rows"][0]["city"], "Paris")
        netperf.history(self.cfg).prune(time.time() + 1)
        self.assertEqual(netperf.state(self.cfg)["history"]["total"], 0)  # not imported again


# ----------------------------------------------------------------------------- runs (ndt7 mocked)
class Runs(Base):
    def test_manual_run_recorded_with_console(self):
        self.run_fake(GOOD, server="mlab1-ams00.example")
        st = speedtest.status(self.cfg)
        self.assertFalse(st["running"])
        self.assertIsNone(st["error"])
        self.assertEqual((st["down"], st["up"], st["rtt"]), (410.5, 220.1, 13.0))
        self.assertEqual(FakePopen.last_env.get("NDT7_SERVER"), "mlab1-ams00.example")
        text = "\n".join(l[1] for l in st["log"])
        for want in ("Manual test started", "Server: mlab1-ams00.example (Amsterdam, NL)", "Testing download", "Testing upload", "Done:", "jitter 0.9 ms"):
            self.assertIn(want, text)
        self.assertTrue(all(isinstance(l[0], float) for l in st["log"]))
        rows = netperf.history(self.cfg).page()["rows"]
        self.assertEqual(len(rows), 1)
        r = rows[0]
        self.assertEqual((r["ok"], r["trigger"], r["down"], r["up"], r["latency"], r["jitter"], r["city"]),
                         (1, "manual", 420.0, 230.5, 11.8, 0.9, "Amsterdam"))
        self.assertEqual(speedtest.last_result(self.cfg)["trigger"], "manual")

    def test_failed_run_recorded(self):
        self.run_fake([{"phase": "locate"}, {"error": "couldn't reach the M-Lab locate service (timed out)"}], trigger="scheduled")
        st = speedtest.status(self.cfg)
        self.assertIn("locate service", st["error"])
        self.assertIn("Failed:", st["log"][-1][1])
        r = netperf.history(self.cfg).page()["rows"][0]
        self.assertEqual((r["ok"], r["trigger"]), (0, "scheduled"))
        self.assertIsNone(speedtest.last_result(self.cfg))         # a failure isn't "the last result"

    def test_bad_server_name_refused(self):
        for bad in ("../x", "a b", "", "x" * 200, 5):
            ok, msg = speedtest.start(self.cfg, server=bad)
            self.assertFalse(ok, bad)
            self.assertFalse(speedtest._state["running"])

    def test_no_overlap_in_process(self):
        with mock.patch.object(speedtest.threading, "Thread"):
            self.assertTrue(speedtest.start(self.cfg)[0])
            ok, msg = speedtest.start(self.cfg, trigger="scheduled")
            self.assertFalse(ok)
            self.assertIn("already running", msg)
        speedtest._state["running"] = False
        speedtest._unlock(speedtest._run_fd["fd"])
        speedtest._run_fd["fd"] = None

    def test_no_overlap_across_processes(self):
        holder = hold_lock(speedtest.lock_file(self.cfg))
        try:
            self.assertTrue(speedtest.busy_elsewhere(self.cfg))
            self.assertTrue(speedtest.status(self.cfg).get("running_elsewhere"))
            ok, msg = speedtest.start(self.cfg)
            self.assertFalse(ok)
            self.assertIn("already running", msg)
            self.assertFalse(speedtest._state["running"])
            # the scheduler waits instead of starting a second test
            netperf.update_schedule(self.cfg, enabled=True, interval_h=1, saved_at=time.time() - 2 * H)
            self.assertEqual(netperf.tick(self.cfg, start=mock.Mock()), "busy")
        finally:
            holder.kill()
            holder.wait()
        self.assertFalse(speedtest.busy_elsewhere(self.cfg))


def hold_lock(path):
    """Another process holding an flock on path until killed."""
    code = "import fcntl,os,sys,time\nfd=os.open(sys.argv[1],os.O_RDWR|os.O_CREAT)\nfcntl.flock(fd,fcntl.LOCK_EX)\nprint('held',flush=True)\ntime.sleep(60)\n"
    p = subprocess.Popen([sys.executable, "-c", code, path], stdout=subprocess.PIPE, universal_newlines=True)
    assert p.stdout.readline().strip() == "held"
    p.stdout.close()
    return p


# ----------------------------------------------------------------------------- the scheduler
class Scheduler(Base):
    def test_tick_runs_when_due_and_only_then(self):
        now = time.time()
        start = mock.Mock(return_value=(True, "started"))
        self.assertEqual(netperf.tick(self.cfg, now, start), "off")
        netperf.save_schedule(self.cfg, {"enabled": True, "interval_h": 2, "retention_d": 0})
        self.assertEqual(netperf.tick(self.cfg, now, start), "waiting")
        start.assert_not_called()
        later = now + 2 * H + 1
        self.assertEqual(netperf.tick(self.cfg, later, start), "started")
        start.assert_called_once_with(self.cfg, trigger="scheduled")
        self.assertEqual(netperf.load_schedule(self.cfg)["last_attempt"], later)
        # the attempt counts as a run: nothing more until another interval has passed
        self.assertEqual(netperf.tick(self.cfg, later + 60, start), "waiting")
        self.assertEqual(start.call_count, 1)

    def test_tick_waits_for_a_manual_run_and_cooldown(self):
        netperf.update_schedule(self.cfg, enabled=True, interval_h=1, saved_at=time.time() - 3 * H)
        start = mock.Mock(return_value=(True, "started"))
        speedtest._state["running"] = True
        try:
            self.assertEqual(netperf.tick(self.cfg, start=start), "busy")
        finally:
            speedtest._state["running"] = False
        start.assert_not_called()
        # a manual test just finished: it resets the clock, so the schedule isn't due any more
        self.run_fake(GOOD)
        self.assertEqual(netperf.tick(self.cfg, start=start), "waiting")
        start.assert_not_called()

    def test_scheduled_run_takes_the_manual_path(self):
        netperf.update_schedule(self.cfg, enabled=True, interval_h=1, saved_at=time.time() - 3 * H)
        lines = [dict(x) for x in GOOD]
        lines[-1]["at"] = int(time.time())
        with mock.patch.object(speedtest.subprocess, "Popen", fake_popen(lines)), \
                mock.patch.object(speedtest.threading, "Thread") as T:
            self.assertEqual(netperf.tick(self.cfg), "started")
            self.assertTrue(T.called)
            speedtest._run(self.cfg)
        r = netperf.history(self.cfg).page()["rows"][0]
        self.assertEqual((r["trigger"], r["ok"], r["down"]), ("scheduled", 1, 420.0))
        self.assertTrue(speedtest.status(self.cfg)["log"][0][1].startswith("Scheduled test started"))

    def test_single_scheduler_lock(self):
        self.assertTrue(netperf.acquire(self.cfg))
        self.assertTrue(netperf.acquire(self.cfg))                  # idempotent in the holder
        self.assertTrue(netperf.scheduler_state(self.cfg)["here"])
        netperf.release()
        holder = hold_lock(netperf.scheduler_lock_file(self.cfg))
        try:
            self.assertFalse(netperf.acquire(self.cfg))             # another process's scheduler is active
            s = netperf.scheduler_state(self.cfg)
            self.assertEqual((s["here"], s["elsewhere"], s["active"]), (False, True, True))
        finally:
            holder.kill()
            holder.wait()
        self.assertTrue(netperf.acquire(self.cfg))                  # it died: this one takes over

    def test_ensure_scheduler_once(self):
        spawned = []
        self.assertTrue(netperf.ensure_scheduler(self.cfg, spawn=lambda *a: spawned.append(a)))
        self.assertFalse(netperf.ensure_scheduler(self.cfg, spawn=lambda *a: spawned.append(a)))
        self.assertEqual(len(spawned), 1)
        self.assertIs(spawned[0][0], netperf._loop)

    def test_loop_survives_errors(self):
        calls = []

        def sleep(_):
            calls.append(1)
            if len(calls) >= 2:
                raise KeyboardInterrupt
        with mock.patch.object(netperf, "tick", side_effect=RuntimeError("disk full")):
            with self.assertRaises(KeyboardInterrupt):
                netperf._loop(self.cfg, sleep)
        self.assertEqual(len(calls), 2)

    def test_save_schedule_restarts_clock_and_prunes(self):
        h = netperf.history(self.cfg)
        h.add({"t": int(time.time()) - 10 * 86400, "trigger": "manual", "ok": 1})
        res, err = netperf.save_schedule(self.cfg, {"enabled": True, "interval_h": 4, "retention_d": 5})
        self.assertIsNone(err)
        self.assertEqual(res["removed"], 1)
        s = netperf.load_schedule(self.cfg)
        self.assertAlmostEqual(s["saved_at"], time.time(), delta=5)
        before = s["saved_at"]
        netperf.save_schedule(self.cfg, {"retention_d": 7})       # retention only: the plan's clock stays
        self.assertEqual(netperf.load_schedule(self.cfg)["saved_at"], before)
        self.assertIsNotNone(netperf.save_schedule(self.cfg, {"interval_h": 500})[1])
        with open(netperf.schedule_file(self.cfg), "w") as f:
            f.write("{broken")
        self.assertEqual(netperf.load_schedule(self.cfg)["enabled"], False)   # a damaged file = defaults

    def test_state_shape(self):
        netperf.save_schedule(self.cfg, {"enabled": True, "interval_h": 6})
        st = netperf.state(self.cfg)
        for k in ("run", "schedule", "last_run", "next_run", "scheduler", "history", "summary", "limits", "oldest"):
            self.assertIn(k, st)
        self.assertAlmostEqual(st["next_run"], time.time() + 6 * H, delta=10)
        self.assertEqual(st["limits"]["interval_max"], 168)


# ----------------------------------------------------------------------------- server picker
class Servers(Base):
    def test_locate_failure_is_a_message(self):
        netperf._servers.update(t=0, data=None)
        cfg = dict(self.cfg, NDT7_ENV={"NDT7_LOCATE": "http://127.0.0.1:9/v2/nearest/ndt/ndt7"})
        with mock.patch.dict(os.environ, {"no_proxy": "*", "NO_PROXY": "*"}):
            d = netperf.servers(cfg, fresh=True)
        self.assertEqual(d["servers"], [])
        self.assertIn("locate service", d["error"])

    def test_site_and_preference(self):
        from core import ndt7
        self.assertEqual(ndt7.site_of("mlab1-lga03.mlab-oti.measurement-lab.org"), "lga03")
        self.assertEqual(ndt7.site_of("ndt-mlab2-ams08.mlab-oti.measurement-lab.org"), "ams08")
        self.assertIsNone(ndt7.site_of("example.org"))
        found = [("d1", "u1", {"machine": "mlab1-ams00.x", "site": "ams00"}), ("d2", "u2", {"machine": "mlab2-fra01.x", "site": "fra01"}),
                 ("d3", "u3", {"machine": "mlab3-fra01.x", "site": "fra01"})]
        with mock.patch.object(ndt7, "locate_all", return_value=found):
            self.assertEqual(ndt7.locate("mlab2-fra01.x")[:2], ("d2", "u2"))
            dl, _, _, note = ndt7.locate("mlab1-fra01.x")                     # same site, other machine
            self.assertEqual(dl, "d2")
            self.assertIn("same site", note)
            dl, _, _, note = ndt7.locate("mlab1-zzz99.x")
            self.assertEqual(dl, "d1")
            self.assertIn("nearest", note)
            self.assertIsNone(ndt7.locate()[3])
        self.assertEqual(ndt7.jitter_ms([10, 12, 11, 15]), 2.33)
        self.assertIsNone(ndt7.jitter_ms([10, 12]))


# ----------------------------------------------------------------------------- interface details
class NetInfo(unittest.TestCase):
    def test_link_speed_and_duplex(self):
        self.assertEqual(netinfo.link_speed("1000\n"), 1000)
        for raw in ("-1", "0", "", None, "x"):
            self.assertIsNone(netinfo.link_speed(raw))
        self.assertEqual(netinfo.duplex("full\n"), "full")
        self.assertIsNone(netinfo.duplex("unknown"))

    def test_ip_json(self):
        text = json.dumps([{"ifname": "eth0", "addr_info": [
            {"family": "inet", "local": "203.0.113.5", "prefixlen": 24, "scope": "global"},
            {"family": "inet6", "local": "fe80::1", "prefixlen": 64, "scope": "link"},
            {"family": "inet6", "local": "2001:db8::5", "prefixlen": 64, "scope": "global", "dynamic": True}]}])
        a = netinfo.sort_addresses(netinfo.parse_ip_json(text))
        self.assertEqual([x["address"] for x in a], ["203.0.113.5", "2001:db8::5", "fe80::1"])
        self.assertTrue(a[1]["dynamic"])
        self.assertIsNone(netinfo.parse_ip_json("not json"))
        self.assertEqual(netinfo.parse_ip_json("{}"), [])

    def test_proc_fallbacks(self):
        inet6 = ("20010db8000000000000000000000005 02 40 00 80     eth0\n"
                 "fe800000000000000000000000000001 02 40 20 80     eth0\n"
                 "00000000000000000000000000000001 01 80 10 80       lo\n")
        a = netinfo.parse_if_inet6(inet6, "eth0")
        self.assertEqual([(x["address"], x["prefix"], x["scope"]) for x in a], [("2001:db8::5", 64, "global"), ("fe80::1", 64, "link")])
        route = ("Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\n"
                 "eth0\t00000000\t0100000A\t0003\t0\t0\t0\t00000000\n"
                 "eth0\t0000000A\t00000000\t0001\t0\t0\t0\t00FFFFFF\n")
        self.assertEqual(netinfo.parse_route_gw(route, "eth0"), "10.0.0.1")
        self.assertIsNone(netinfo.parse_route_gw(route, "eth1"))
        v6 = ("00000000000000000000000000000000 00 00000000000000000000000000000000 00 fe800000000000000000000000000001 "
              "00000400 00000001 00000000 00000003     eth0\n")
        self.assertEqual(netinfo.parse_ipv6_route_gw(v6, "eth0"), "fe80::1")
        self.assertIsNone(netinfo.parse_ipv6_route_gw(v6, "eth1"))

    def test_interface_reads_sysfs(self):
        d = tempfile.mkdtemp()
        base = os.path.join(d, "eth9")
        os.makedirs(os.path.join(base, "statistics"))
        for k, v in (("speed", "10000"), ("duplex", "full"), ("mtu", "9000"), ("address", "52:54:00:12:34:56"), ("operstate", "up"),
                     ("statistics/rx_bytes", "123"), ("statistics/tx_errors", "0")):
            with open(os.path.join(base, k), "w") as f:
                f.write(v + "\n")
        with mock.patch.object(netinfo, "SYS_NET", d), mock.patch.object(netinfo.shutil, "which", return_value=None), \
                mock.patch.object(netinfo, "PROC_NET", d):
            i = netinfo.interface("eth9")
        self.assertEqual((i["speed"], i["duplex"], i["mtu"], i["mac"], i["stats"]["rx_bytes"]), (10000, "full", 9000, "52:54:00:12:34:56", 123))
        self.assertEqual(i["addr_source"], "proc")
        with mock.patch.object(netinfo, "SYS_NET", d):
            self.assertFalse(netinfo.interface("nope0")["available"])


# ----------------------------------------------------------------------------- vnStat tables
def _v2(now):
    today = now.date()
    days = [{"id": i, "date": {"year": d.year, "month": d.month, "day": d.day}, "rx": 1000 * (i + 1), "tx": 100 * (i + 1)}
            for i, d in enumerate(today - dt.timedelta(days=k) for k in range(40, -1, -1))]
    hours = []
    for k in range(30, -1, -1):
        h = (now - dt.timedelta(hours=k)).replace(minute=0, second=0, microsecond=0)
        if k == 5:
            continue                                            # an hour with no traffic has no row
        hours.append({"date": {"year": h.year, "month": h.month, "day": h.day}, "time": {"hour": h.hour, "minute": 0}, "rx": 10, "tx": 1})
    months = [{"date": {"year": today.year, "month": today.month}, "rx": 5000, "tx": 500}]
    pm = today.replace(day=1) - dt.timedelta(days=1)
    months.append({"date": {"year": pm.year, "month": pm.month}, "rx": 4000, "tx": 400})
    iface = {"name": "eth0", "created": {"date": {"year": 2020, "month": 1, "day": 1}},
             "traffic": {"total": {"rx": 9999, "tx": 888}, "hour": hours, "day": days, "month": months,
                         "top": [{"date": {"year": today.year, "month": today.month, "day": today.day}, "rx": 1, "tx": 1},
                                 {"date": {"year": 2026, "month": 1, "day": 3}, "rx": 900000, "tx": 9}]}}
    other = {"name": "docker0", "traffic": {}}
    j = {"jsonversion": "2", "interfaces": [other, iface]}
    return {"h": j, "d": j, "m": j, "t": j}


class VnStat(unittest.TestCase):
    def test_v2_tables(self):
        now = dt.datetime(2026, 12, 1, 14, 37)
        v = netinfo.parse_vnstat(_v2(now), "eth0", now)
        self.assertTrue(v["available"])
        self.assertEqual((v["iface"], v["version"], v["since"]), ("eth0", 2, "2020-01-01"))
        self.assertEqual(len(v["hours"]), 24)
        self.assertEqual(v["hours"][-1]["label"], "2026-12-01 14:00")
        self.assertTrue(v["hours"][-1]["current"])
        self.assertEqual(v["hours"][-6]["rx"], 0)                  # the missing hour is a zero, not a gap
        self.assertEqual(len(v["days"]), 30)
        self.assertEqual(v["days"][-1]["date"], "2026-12-01")
        self.assertEqual(v["days"][-1]["rx"], 41000)
        self.assertEqual(len(v["months"]), 12)
        self.assertEqual(v["months"][-1]["month"], "2026-12")
        self.assertEqual(v["months"][-2]["rx"], 4000)
        self.assertEqual(v["top"][0]["date"], "2026-01-03")       # biggest first
        t = v["totals"]
        self.assertEqual((t["today"]["rx"], t["yesterday"]["rx"], t["month"]["rx"], t["prev_month"]["rx"], t["all"]["rx"]),
                         (41000, 40000, 5000, 4000, 9999))
        self.assertEqual(v["interfaces"], ["docker0", "eth0"])

    def test_v1_kib_and_created_cut(self):
        now = dt.datetime(2026, 12, 1, 3, 0)
        j = {"jsonversion": "1", "interfaces": [{"id": "ens3", "created": {"date": {"year": 2026, "month": 11, "day": 28}},
             "traffic": {"total": {"rx": 2, "tx": 1},
                         "days": [{"id": 0, "date": {"year": 2026, "month": 12, "day": 1}, "rx": 3, "tx": 1}],
                         "hours": [{"id": 2, "date": {"year": 2026, "month": 12, "day": 1}, "rx": 5, "tx": 5}],
                         "months": [{"id": 0, "date": {"year": 2026, "month": 12}, "rx": 7, "tx": 7}],
                         "tops": [{"id": 0, "date": {"year": 2026, "month": 11, "day": 30}, "time": {"hour": 1, "minute": 0}, "rx": 4, "tx": 4}]}}]}
        v = netinfo.parse_vnstat({"h": j, "d": j, "m": j, "t": j}, "eth0", now)
        self.assertEqual(v["iface"], "ens3")
        self.assertEqual(v["totals"]["all"], {"rx": 2048, "tx": 1024})
        self.assertEqual(len(v["days"]), 4)                        # Nov 28 .. Dec 1: nothing before vnStat started
        self.assertEqual(len(v["months"]), 2)
        self.assertEqual([h["rx"] for h in v["hours"] if h["label"].endswith("02:00")], [5120])
        self.assertEqual(v["top"][0]["rx"], 4096)

    def test_missing(self):
        self.assertFalse(netinfo.parse_vnstat({}, "eth0", dt.datetime.now())["available"])
        self.assertFalse(netinfo.parse_vnstat({"d": {"jsonversion": "2", "interfaces": []}}, "eth0", dt.datetime.now())["available"])
        # a partly broken answer still gives what it has
        v = netinfo.parse_vnstat({"d": _v2(dt.datetime(2026, 12, 1, 9))["d"], "h": None, "m": None, "t": None}, "eth0", dt.datetime(2026, 12, 1, 9))
        self.assertTrue(v["available"])


if __name__ == "__main__":
    unittest.main()

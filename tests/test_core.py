"""Unit tests for the panel's calculations and failure handling (stdlib unittest, no root, no network).

    python -m unittest discover -s tests -v
"""
import datetime as dt
import json
import os
import sys
import tempfile
import time
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import core.hardware as hw  # noqa: E402
import core.place as place  # noqa: E402

TiB = 2 ** 40


# ----------------------------------------------------------------------------- SMART
class Smart(unittest.TestCase):
    def nvme(self, **log):
        base = {"percentage_used": 23, "available_spare": 100, "data_units_written": 1000000, "data_units_read": 2000000,
                "media_errors": 0, "unsafe_shutdowns": 3, "temperature": 41}
        base.update(log)
        return {"device": {"protocol": "NVMe"}, "model_name": "X", "smart_status": {"passed": True},
                "power_on_time": {"hours": 100}, "nvme_smart_health_information_log": base}

    def ata(self, attrs, rot=0, lb=512):
        return {"device": {"protocol": "ATA"}, "model_name": "Y", "rotation_rate": rot, "logical_block_size": lb,
                "smart_status": {"passed": True}, "temperature": {"current": 35},
                "ata_smart_attributes": {"table": [dict(id=i, name=n, value=v, worst=v, thresh=t, raw={"value": r, "string": str(r)})
                                                   for i, n, v, t, r in attrs]}}

    def test_nvme_units(self):
        d = hw._parse_smart("nvme0n1", self.nvme())
        self.assertEqual(d["kind"], "NVMe")
        self.assertEqual(d["written"], 1000000 * 512000)        # NVMe data unit = 1000 x 512 bytes
        self.assertEqual(d["read"], 2000000 * 512000)
        self.assertEqual(d["wear_used"], 23)
        self.assertEqual(d["temp"], 41)                           # falls back to the NVMe log temperature

    def test_nvme_wear_over_100(self):                            # percentage_used may exceed 100 on worn drives
        d = hw._parse_smart("nvme0n1", self.nvme(percentage_used=117))
        self.assertEqual(d["wear_used"], 117)

    def test_sata_ssd_lbas_and_wear_priority(self):
        d = hw._parse_smart("sda", self.ata([(241, "Total_LBAs_Written", 100, 0, 1000), (177, "Wear_Leveling_Count", 90, 0, 50),
                                             (233, "Media_Wearout_Indicator", 80, 0, 0)]))
        self.assertEqual(d["kind"], "SSD")
        self.assertEqual(d["written"], 1000 * 512)
        self.assertEqual(d["wear_used"], 20)                      # 233 has priority over 177

    def test_sata_4k_logical_blocks(self):
        d = hw._parse_smart("sda", self.ata([(241, "Total_LBAs_Written", 100, 0, 10)], lb=4096))
        self.assertEqual(d["written"], 40960)

    def test_vendor_write_units(self):
        g = hw._parse_smart("sda", self.ata([(241, "Host_Writes_GiB", 100, 0, 7)]))
        m = hw._parse_smart("sda", self.ata([(241, "Host_Writes_32MiB", 100, 0, 3)]))
        self.assertEqual(g["written"], 7 * 2 ** 30)
        self.assertEqual(m["written"], 3 * 32 * 2 ** 20)

    def test_hdd_attributes_and_states(self):
        d = hw._parse_smart("sdb", self.ata([(5, "Reallocated_Sector_Ct", 100, 5, 8), (197, "Current_Pending_Sector", 100, 0, 0),
                                             (10, "Spin_Retry_Count", 50, 60, 0), (9, "Power_On_Hours", 90, 0, 1)], rot=7200))
        self.assertEqual(d["kind"], "HDD")
        self.assertIsNone(d["wear_used"])                         # no wear for spinning disks
        states = {a["id"]: a["state"] for a in d["attrs"]}
        self.assertEqual(states[5], "warn")                       # reallocated sectors present
        self.assertEqual(states[197], "good")
        self.assertEqual(states[10], "crit")                      # normalized value <= threshold
        self.assertEqual(d["realloc"], 8)

    def test_disks_behind_raid_controllers(self):
        ata = self.ata([(5, "Reallocated_Sector_Ct", 100, 10, 0)])

        def on(ctrl, t):
            return dict(ata, device={"protocol": "ATA", "name": ctrl, "type": t})

        def names(files):
            with tempfile.TemporaryDirectory() as tmp:
                for fname, j in files.items():
                    with open(os.path.join(tmp, fname), "w") as f:
                        json.dump(j, f)
                with mock.patch.object(hw, "SMART_DIR", tmp):
                    return sorted(d["name"] for d in hw.drives() if d.get("behind_controller"))
        # one controller: smartctl's own name, with the old and the new file names
        self.assertEqual(names({"hw-megaraid-0.json": on("/dev/bus/0", "megaraid,0")}), ["megaraid,0"])
        self.assertEqual(names({"hw-bus-0-megaraid-0.json": on("/dev/bus/0", "megaraid,0")}), ["megaraid,0"])
        self.assertEqual(names({"hw-bus-0-megaraid-1.json": ata}), ["megaraid,1"])        # no device block
        self.assertEqual(names({"hw-megaraid-1.json": ata}), ["megaraid,1"])
        # two controllers, each with a disk 0: they're told apart
        self.assertEqual(names({"hw-bus-0-megaraid-0.json": on("/dev/bus/0", "megaraid,0"),
                                "hw-bus-1-megaraid-0.json": on("/dev/bus/1", "megaraid,0")}),
                         ["megaraid,0 on /dev/bus/0", "megaraid,0 on /dev/bus/1"])

    def test_garbage_smart_file_is_ignored(self):
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "vda.json"), "w") as f:
                f.write("{not json")
            with mock.patch.object(hw, "SMART_DIR", tmp):
                drives = hw.drives()                              # must not raise
            self.assertTrue(all(isinstance(d, dict) for d in drives))


# ----------------------------------------------------------------------------- RAID
MDSTAT = """Personalities : [raid1] [raid6] [raid5] [raid4] [raid10]
md127 : inactive sdc1[1](S)
      976630464 blocks super 1.2

md5 : active raid5 sdf1[3] sde1[1] sdd1[0] sdg1[4](S)
      3906764800 blocks super 1.2 level 5, 512k chunk, algorithm 2 [3/3] [UUU]
      [=======>.............]  resync = 38.2% (746210816/1953382400) finish=101.3min speed=198582K/sec

md4 : active (auto-read-only) raid1 nvme1n1p2[1] nvme0n1p2[0]
      523264 blocks super 1.2 [2/2] [UU]
        resync=PENDING

md1 : active raid1 sdb2[2](F) sda2[0]
      523264 blocks super 1.2 [2/1] [U_]

md0 : active raid1 sdb3[2] sda3[0]
      5860000000 blocks super 1.2 [2/1] [U_]
      [=>...................]  recovery =  8.5% (498100000/5860000000) finish=596.2min speed=149872K/sec

unused devices: <none>
"""


class Raid(unittest.TestCase):
    def setUp(self):
        self.f = tempfile.NamedTemporaryFile("w", delete=False)
        self.f.write(MDSTAT)
        self.f.close()
        self.p = mock.patch.object(hw, "MDSTAT", self.f.name)
        self.p.start()

    def tearDown(self):
        self.p.stop()
        os.unlink(self.f.name)

    def test_parse(self):
        a = {x["name"]: x for x in hw.mdraid()}
        self.assertEqual(set(a), {"md127", "md5", "md4", "md1", "md0"})
        self.assertEqual(a["md127"]["health"], "inactive")
        self.assertEqual(a["md5"]["level"], "raid5")
        self.assertEqual(a["md5"]["health"], "checking")          # resync on a complete array
        self.assertAlmostEqual(a["md5"]["progress"], 38.2)
        self.assertEqual(sum(m["spare"] for m in a["md5"]["members"]), 1)
        self.assertEqual(a["md4"]["level"], "raid1")              # "(auto-read-only)" must not hide the level
        self.assertEqual([m["disk"] for m in a["md4"]["members"]], ["nvme1n1", "nvme0n1"])
        self.assertEqual(a["md1"]["health"], "degraded")
        self.assertTrue(any(m["failed"] for m in a["md1"]["members"]))
        self.assertEqual(a["md0"]["health"], "rebuilding")
        self.assertAlmostEqual(a["md0"]["finish"], 596.2 * 60)
        self.assertEqual(a["md0"]["size"], 5860000000 * 1024)
        self.assertEqual(a["md0"]["speed"], 149872 * 1024)

    def test_membership(self):
        mo = hw.raid()["member_of"]
        self.assertIn("md1 ✗", mo["sdb"])
        self.assertIn("md0", mo["sda"])

    def test_missing_or_garbage_mdstat(self):
        with mock.patch.object(hw, "MDSTAT", "/nonexistent/mdstat"):
            self.assertEqual(hw.mdraid(), [])
        with open(self.f.name, "w") as f:
            f.write("md9 : garbage line without anything\n   ??? \n")
        self.assertIsInstance(hw.mdraid(), list)                  # never raises

    def test_parent_disk(self):
        self.assertEqual(hw._parent_disk("nvme0n1p3"), "nvme0n1")
        self.assertEqual(hw._parent_disk("sda12"), "sda")
        self.assertEqual(hw._parent_disk("mmcblk0p1"), "mmcblk0")


# ----------------------------------------------------------------------------- traffic (vnstat)
def vnstat_payload(mode, v2=True, today=None):
    today = today or dt.date.today()
    unit = 1 if v2 else 1024
    days = []
    for i in range(40):
        d = today - dt.timedelta(days=i)
        days.append({"date": {"year": d.year, "month": d.month, "day": d.day}, "rx": (i + 1) * 1000 // unit * unit // unit, "tx": (i + 1) * 3000 // unit})
    months = [{"date": {"year": today.year, "month": today.month}, "rx": 111, "tx": 222}]
    now = dt.datetime.now().replace(minute=0, second=0, microsecond=0)
    hours = []
    for i in range(30):
        t = now - dt.timedelta(hours=i)
        e = {"date": {"year": t.year, "month": t.month, "day": t.day}, "rx": i + 1, "tx": 2 * (i + 1)}
        if v2:
            e["time"] = {"hour": t.hour, "minute": 0}
        else:
            e["id"] = t.hour
        hours.append(e)
    key = {"d": "day", "m": "month", "h": "hour"} if v2 else {"d": "days", "m": "months", "h": "hours"}
    traffic = {"total": {"rx": 5000, "tx": 9000}, key[mode]: {"d": days, "m": months, "h": hours}[mode]}
    return {"jsonversion": "2" if v2 else "1", "interfaces": [{"name": "eth0", "created": {"date": {"year": 2024, "month": 3, "day": 14}}, "traffic": traffic}]}


class Traffic(unittest.TestCase):
    def run_with(self, v2):
        hw._traffic_cache.update(t=0, data=None)
        with mock.patch.object(hw, "_vnstat_json", side_effect=lambda m: vnstat_payload(m, v2)), \
             mock.patch.object(hw.shutil, "which", return_value="/usr/bin/vnstat"), \
             mock.patch.object(hw, "_default_iface", return_value="eth0"):
            return hw.traffic()

    def test_v2_totals(self):
        t = self.run_with(True)
        self.assertTrue(t["available"])
        self.assertEqual(t["today"], {"rx": 1000, "tx": 3000})
        self.assertEqual(t["yesterday"], {"rx": 2000, "tx": 6000})
        self.assertEqual(t["last7"]["tx"], sum((i + 1) * 3000 for i in range(7)))
        wd = dt.date.today().weekday()                            # Monday..today
        self.assertEqual(t["week"]["tx"], sum((i + 1) * 3000 for i in range(wd + 1)))
        self.assertEqual(t["all"], {"rx": 5000, "tx": 9000})
        self.assertEqual(t["month"], {"rx": 111, "tx": 222})
        self.assertEqual(len(t["days"]), 7)
        self.assertEqual(t["days"][-1]["date"], dt.date.today().isoformat())
        self.assertEqual(len(t["hours"]), 24)
        self.assertEqual(t["hours"][-1], dict(time=t["hours"][-1]["time"], rx=1, tx=2))   # current hour
        self.assertEqual(t["hours"][0]["tx"], 2 * 24)                                      # 23 hours ago
        self.assertEqual(t["since"], "2024-03-14")

    def test_v1_kib_units(self):
        t = self.run_with(False)
        self.assertEqual(t["all"], {"rx": 5000 * 1024, "tx": 9000 * 1024})
        self.assertEqual(t["hours"][-1]["tx"], 2 * 1024)

    def test_vnstat_missing_or_failing(self):
        hw._traffic_cache.update(t=0, data=None)
        with mock.patch.object(hw.shutil, "which", return_value=None):
            self.assertFalse(hw.traffic()["available"])
        hw._traffic_cache.update(t=0, data=None)
        with mock.patch.object(hw.shutil, "which", return_value="/usr/bin/vnstat"), \
             mock.patch.object(hw, "_vnstat_json", side_effect=ValueError("bad json")):
            self.assertFalse(hw.traffic()["available"])


# ----------------------------------------------------------------------------- other collectors
class Collectors(unittest.TestCase):
    def test_fail2ban_missing_and_garbage(self):
        with mock.patch.object(hw, "F2B_FILE", "/nonexistent.json"):
            self.assertFalse(hw.fail2ban()["available"])
        with tempfile.NamedTemporaryFile("w", suffix=".json") as f:
            f.write("{broken"); f.flush()
            with mock.patch.object(hw, "F2B_FILE", f.name):
                self.assertFalse(hw.fail2ban()["available"])

    def test_live_twice_has_rates(self):
        hw.live()
        d = hw.live()
        self.assertIsNotNone(d["cpu"]["total"])
        self.assertTrue(0 <= d["cpu"]["total"] <= 100)
        self.assertTrue(all(c is None or 0 <= c <= 100 for c in d["cpu"]["cores"]))
        self.assertGreater(d["mem"]["total"], 0)

    def test_processes_shape(self):
        hw.processes()
        p = hw.processes()
        self.assertGreater(p["count"], 0)
        self.assertTrue(all(r["cpu"] >= 0 and r["rss"] >= 0 for r in p["procs"]))
        self.assertTrue(all("key" not in r for r in p["procs"]))   # internal key never leaks to JSON

    def test_place_offline_and_bad_coords(self):
        cfg = {"PLACE_LOOKUPS": False}
        out = place.place(cfg, None)
        self.assertIsNone(out["geo"])
        self.assertIn("tz", out["time"])
        with self.assertRaises(ValueError):
            place.device_weather({}, 123, 0)                       # latitude out of range
        self.assertIsNone(place.device_weather({"PLACE_LOOKUPS": False}, 25, 81))

    def test_public_ip_filters(self):
        self.assertFalse(place._is_public("192.168.1.2"))
        self.assertFalse(place._is_public("fe80::1"))
        self.assertTrue(place._is_public("51.38.71.204"))



# ----------------------------------------------------------------------------- integrated GPU (fake sysfs)
class IGpu(unittest.TestCase):
    def make(self, vendor, slot, files, driver="i915", render=True):
        root = tempfile.mkdtemp()
        drm, devs = os.path.join(root, "drm"), os.path.join(root, "devices", slot)
        os.makedirs(drm); os.makedirs(devs); os.makedirs(os.path.join(root, "drivers", driver))
        os.symlink(os.path.join(root, "drivers", driver), os.path.join(devs, "driver"))
        if render:
            os.makedirs(os.path.join(devs, "drm", "renderD128"))
        card = os.path.join(drm, "card0"); os.makedirs(card)
        os.symlink(devs, os.path.join(card, "device"))
        files = dict(files, **{"device/vendor": vendor})
        for rel, val in files.items():
            p = os.path.join(card, rel); os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "w") as f:
                f.write(str(val))
        return root, card

    def gpus(self, root, plex=False, plex_in_group=False):
        inst = tempfile.mkdtemp()
        if plex:
            open(os.path.join(inst, ".plex.lock"), "w").close()
        grp = os.path.join(inst, "group")
        with open(grp, "w") as f:
            f.write("render:x:993:%s\nvideo:x:44:\n" % ("plex" if plex_in_group else ""))
        hw._gpu_cache.update(t=0, data=[]); hw._idle_prev.clear()
        with mock.patch.object(hw, "DRM", os.path.join(root, "drm")), mock.patch.object(hw, "INSTALL_DIR", inst), \
             mock.patch.object(hw, "GROUP_FILE", grp), mock.patch.object(hw.shutil, "which", return_value=None):
            return hw._gpus()

    def test_intel_igpu_detected_with_clock_and_load(self):
        root, card = self.make("0x8086", "0000:00:02.0", {"gt/gt0/rc6_residency_ms": 1000, "gt/gt0/rps_act_freq_mhz": 350,
                                                          "gt/gt0/rps_RP0_freq_mhz": 1150})
        g = self.gpus(root)[0]
        self.assertTrue(g["integrated"])
        self.assertEqual((g["vendor"], g["name"], g["driver"]), ("Intel", "Intel integrated graphics", "i915"))
        self.assertEqual((g["clock"], g["clock_max"]), (350, 1150))
        self.assertEqual(g["render_node"], "/dev/dri/renderD128")
        self.assertIsNone(g["util"])                                  # first sample: no delta yet
        # 2 s later the GPU slept 1.5 s of them -> 25 % busy
        g2 = {"util": None}
        hw._intel_metrics(card, g2, 100.0)
        with open(card + "/gt/gt0/rc6_residency_ms", "w") as f:
            f.write("2500")
        hw._intel_metrics(card, g2, 102.0)
        self.assertAlmostEqual(g2["util"], 25.0)

    def test_older_kernel_paths_and_clamping(self):
        root, card = self.make("0x8086", "0000:00:02.0", {"power/rc6_residency_ms": 0, "gt_act_freq_mhz": 300, "gt_RP0_freq_mhz": 1200})
        g = {"util": None}
        hw._idle_prev.clear()
        hw._intel_metrics(card, g, 10.0)
        with open(card + "/power/rc6_residency_ms", "w") as f:
            f.write("999999")                                       # counter jump -> clamp, never negative
        hw._intel_metrics(card, g, 11.0)
        self.assertEqual(g["util"], 0.0)
        self.assertEqual((g["clock"], g["clock_max"]), (300, 1200))

    def test_intel_arc_is_not_integrated(self):
        root, _ = self.make("0x8086", "0000:03:00.0", {}, driver="xe")
        self.assertFalse(self.gpus(root)[0]["integrated"])

    def test_amd_apu_vs_discrete(self):
        apu, _ = self.make("0x1002", "0000:05:00.0", {"device/mem_info_vram_total": 512 * 2 ** 20, "device/gpu_busy_percent": 7}, driver="amdgpu")
        dgpu, _ = self.make("0x1002", "0000:03:00.0", {"device/mem_info_vram_total": 8 * 2 ** 30}, driver="amdgpu")
        a = self.gpus(apu)[0]
        self.assertTrue(a["integrated"]); self.assertEqual(a["util"], 7)
        self.assertFalse(self.gpus(dgpu)[0]["integrated"])

    def test_no_gpu_means_no_card(self):
        root = tempfile.mkdtemp(); os.makedirs(os.path.join(root, "drm"))
        self.assertEqual(self.gpus(root), [])

    def test_plex_hw_transcode_hint(self):
        root, _ = self.make("0x8086", "0000:00:02.0", {})
        self.assertNotIn("hw_transcode", {k for k, v in self.gpus(root)[0].items() if v is not None})  # no Plex: no hint
        self.assertEqual(self.gpus(root, plex=True)[0]["hw_transcode"], {"group": "render", "ok": False})
        self.assertEqual(self.gpus(root, plex=True, plex_in_group=True)[0]["hw_transcode"], {"group": "render", "ok": True})


# ----------------------------------------------------------------------------- Plex now playing
import core.plex as plex  # noqa: E402

FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "plex_sessions.json")


class Plex(unittest.TestCase):
    def sessions(self):
        with open(FIXTURE) as f:
            return [plex.parse_session(m) for m in json.load(f)["MediaContainer"]["Metadata"]]

    def test_decisions(self):
        ep, mv, tr = self.sessions()
        self.assertEqual((ep["decision"], ep["hw"], ep["location"]), ("direct play", False, "LAN"))
        self.assertEqual((ep["title"], ep["subtitle"]), ("Northern Lights", "S02E07 · The Long Night"))
        self.assertAlmostEqual(ep["progress"], 38.3)
        self.assertEqual((mv["decision"], mv["hw"], mv["quality"], mv["out_quality"]), ("transcode", True, "4K", "1080p"))
        self.assertIn("video hevc → h264", mv["reasons"]); self.assertIn("subtitles burned in", mv["reasons"])
        self.assertEqual(mv["location"], "Remote")
        self.assertEqual((tr["decision"], tr["state"], tr["throttled"]), ("direct stream", "paused", True))
        self.assertEqual((tr["title"], tr["subtitle"]), ("Blue Hour", "Lumen · Night Drive"))

    def test_garbage_session_does_not_crash(self):
        s = plex.parse_session({"Media": "nope", "Player": None, "duration": "x"})
        self.assertEqual(s["decision"], "direct play"); self.assertIsNone(s["progress"])

    def test_states(self):
        inst = tempfile.mkdtemp()
        with mock.patch.object(hw, "INSTALL_DIR", inst):
            self.assertEqual(plex.now_playing({}), {"installed": False})
            open(os.path.join(inst, ".plex.lock"), "w").close()
            with mock.patch.object(plex, "TOKEN_FILE", "/nonexistent"):
                self.assertEqual(plex.now_playing({})["status"], "no_token")
            plex._cache.update(data=None)
            with mock.patch.object(plex.requests, "get", side_effect=plex.requests.ConnectionError()):
                self.assertEqual(plex.now_playing({"PLEX_TOKEN": "t"})["status"], "unreachable")
            plex._cache.update(data=None)
            with mock.patch.object(plex.requests, "get", return_value=mock.Mock(status_code=401)):
                self.assertEqual(plex.now_playing({"PLEX_TOKEN": "t2"})["status"], "unauthorized")
            plex._cache.update(data=None)
            with open(FIXTURE) as f:
                payload = json.load(f)
            with mock.patch.object(plex.requests, "get", return_value=mock.Mock(status_code=200, json=lambda: payload)):
                d = plex.now_playing({"PLEX_TOKEN": "t3"})
            self.assertEqual((d["count"], d["transcodes"], d["hw_transcodes"]), (3, 1, 1))
            self.assertEqual(d["bandwidth"], 12450 + 8200 + 320)
            self.assertEqual([s["state"] for s in d["sessions"]], ["playing", "playing", "paused"])
            self.assertNotIn("t3", json.dumps(d))                  # the token never reaches the browser


# ----------------------------------------------------------------------------- server specs
import core.specs as specs  # noqa: E402


class Specs(unittest.TestCase):
    def test_board_and_junk_filtering(self):
        dmi = tempfile.mkdtemp()
        for k, v in {"board_vendor": "Intel Corporation", "board_name": "DH67BL", "board_version": "AAG10189-213",
                     "product_name": "To Be Filled By O.E.M.", "bios_version": "BLH6710H.86A.0163.2018.1023.1559",
                     "bios_date": "10/23/2018", "bios_vendor": "Intel Corp."}.items():
            with open(os.path.join(dmi, k), "w") as f:
                f.write(v + "\n")
        with mock.patch.object(specs, "DMI", dmi):
            b = specs.board()
        self.assertEqual(b["motherboard"], "Intel DH67BL"); self.assertEqual(b["motherboard_version"], "AAG10189-213")
        self.assertNotIn("system", b)                               # OEM placeholder dropped
        self.assertEqual(b["bios"], "BLH6710H.86A.0163.2018.1023.1559")

    def test_memory_grouping_and_vendor_codes(self):
        mods = [{"size": 8 * 2 ** 30, "type": "DDR3", "speed": "1333 MT/s", "manufacturer": "0x2C00", "part": "16KTF1G64AZ-1G9P1"}] * 2 + \
               [{"size": 8 * 2 ** 30, "type": "DDR3", "speed": "1333 MT/s", "manufacturer": None, "part": "16KTF1G64AZ-1G9P1"}] * 2
        f = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False); json.dump({"memory": mods}, f); f.close()
        with mock.patch.object(specs, "HOSTINFO", f.name):
            m = specs.memory()
        self.assertEqual(m["modules"], 4)
        self.assertEqual([(g["vendor"], g["count"]) for g in m["groups"]], [("Micron", 4)])
        with mock.patch.object(specs, "HOSTINFO", "/nonexistent"):
            self.assertEqual(specs.memory()["groups"], [])          # no root scan yet: total only

    def test_storage_groups_raid_members(self):
        drives = [{"name": "sda", "model": "SAMSUNG MZ7LM480HMHQ-00005", "capacity": 480103981056, "kind": "SSD"},
                  {"name": "sdb", "model": "SAMSUNG MZ7LM480HMHQ-00005", "capacity": 480103981056, "kind": "SSD"}]
        raid = {"md": [{"name": "md2", "level": "raid0"}], "zfs": [], "member_of": {"sda": ["md2"], "sdb": ["md2"]}}
        with mock.patch.object(hw, "drives", return_value=drives), mock.patch.object(hw, "raid", return_value=raid):
            st = specs.storage()
        self.assertEqual(len(st), 1)
        self.assertEqual((st[0]["count"], st[0]["raid"]), (2, [{"name": "md2", "level": "raid0"}]))

    def test_specs_never_raise(self):
        with mock.patch.object(specs, "storage", side_effect=RuntimeError("boom")):
            specs._cache.update(data=None)
            d = specs.specs({"SERVER_BANDWIDTH": "1Gbit/s unmetered and guaranteed"})
        self.assertIsNone(d["storage"]); self.assertEqual(d["bandwidth_note"], "1Gbit/s unmetered and guaranteed")
        self.assertTrue(d["hostname"])


# ----------------------------------------------------------------------------- speed test (fake M-Lab)
class SpeedTest(unittest.TestCase):
    """Runs the real ndt7 client against tests/tools/fake_ndt7.py on localhost (plain ws, 1 s each way)."""

    @classmethod
    def setUpClass(cls):
        import socket
        import subprocess
        here = os.path.dirname(os.path.abspath(__file__))
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            cls.port = s.getsockname()[1]
        env = dict(os.environ, FAKE_NDT7_MBPS="80", FAKE_NDT7_SECONDS="1")
        cls.srv = subprocess.Popen([sys.executable, os.path.join(here, "tools", "fake_ndt7.py"), str(cls.port)],
                                   stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, universal_newlines=True)
        cls.srv.stdout.readline()
        cls.env = {"NDT7_LOCATE": "http://127.0.0.1:{}/v2/nearest/ndt/ndt7".format(cls.port), "NDT7_DURATION": "1",
                   "no_proxy": "*", "NO_PROXY": "*"}

    @classmethod
    def tearDownClass(cls):
        cls.srv.kill()
        cls.srv.wait()
        cls.srv.stdout.close()

    def run_client(self, **extra):
        import subprocess
        script = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "core", "ndt7.py")
        out = subprocess.run([sys.executable, script], stdout=subprocess.PIPE, timeout=60, universal_newlines=True,
                             env=dict(os.environ, **dict(self.env, **extra)))
        return out.returncode, [json.loads(l) for l in out.stdout.splitlines()]

    def test_full_run(self):
        code, lines = self.run_client()
        self.assertEqual(code, 0)
        final = lines[-1]
        self.assertTrue(final["done"])
        self.assertGreater(final["download"], 40)          # server paces at 80 Mbit/s
        self.assertLess(final["download"], 100)
        self.assertGreater(final["upload"], 1)
        self.assertEqual(final["upload_measured_by"], "server")
        self.assertEqual(final["latency_ms"], 4.2)
        self.assertEqual(final["server"]["city"], "Amsterdam")
        self.assertEqual([l["phase"] for l in lines if "phase" in l][0], "locate")

    def test_handshake_matches_rfc6455(self):
        # the worked example in RFC 6455 section 1.3; checked independently of our fake server
        sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "core"))
        import ndt7
        self.assertEqual(ndt7.accept_for(b"dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")

    def test_unreachable_is_a_message(self):
        code, lines = self.run_client(NDT7_LOCATE="http://127.0.0.1:9/v2/nearest/ndt/ndt7")
        self.assertEqual(code, 1)
        self.assertIn("couldn't reach the M-Lab locate service", lines[-1]["error"])

    def test_cooldown_and_single_run(self):
        import core.speedtest as st
        with tempfile.TemporaryDirectory() as d:
            cfg = {"SPEEDTEST_FILE": os.path.join(d, "s.json"), "NDT7_ENV": self.env}
            with mock.patch.object(st.threading, "Thread") as T:   # don't really run; check the guard
                ok, _ = st.start(cfg)
                self.assertTrue(ok)
                ok, msg = st.start(cfg)
                self.assertFalse(ok)
                self.assertIn("already running", msg)
            st._run(cfg)                                          # the real run, in this thread
            s = st.status(cfg)
            self.assertFalse(s["running"])
            self.assertIsNone(s["error"])
            self.assertGreater(s["last"]["download"], 40)
            self.assertGreater(s["cooldown"], 590)
            ok, msg = st.start(cfg)
            self.assertFalse(ok)
            self.assertIn("wait", msg)
            with open(cfg["SPEEDTEST_FILE"], "w") as f:
                f.write("{broken")
            self.assertIsNone(st.status(cfg)["last"])               # a damaged file never breaks the panel


# ----------------------------------------------------------------------------- per-core temperatures (fake sysfs)
class CoreTemps(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        hw_ = os.path.join(self.d, "hwmon", "hwmon3")
        os.makedirs(hw_)
        files = {"name": "coretemp", "temp1_label": "Package id 0", "temp1_input": "41000",
                 "temp2_label": "Core 0", "temp2_input": "38000", "temp2_max": "85000",
                 "temp3_label": "Core 1", "temp3_input": "44000", "temp3_max": "85000",
                 "temp10_label": "Core 8", "temp10_input": "36000"}   # core_id numbering can have gaps
        for k, v in files.items():
            with open(os.path.join(hw_, k), "w") as f:
                f.write(v + "\n")
        for cpu, core in enumerate([0, 1, 8, 0, 1, 8]):                # siblings far apart, as Linux numbers them
            t = os.path.join(self.d, "cpu", "cpu%d" % cpu, "topology")
            os.makedirs(t)
            for k, v in (("physical_package_id", "0"), ("core_id", str(core))):
                with open(os.path.join(t, k), "w") as f:
                    f.write(v + "\n")
        self.p = [mock.patch.object(hw, "HWMON", os.path.join(self.d, "hwmon")),
                  mock.patch.object(hw, "CPU_SYS", os.path.join(self.d, "cpu")),
                  mock.patch.dict(hw._topology, clear=True)]
        for p in self.p:
            p.start()

    def tearDown(self):
        for p in self.p:
            p.stop()
        import shutil
        shutil.rmtree(self.d)

    def test_threads_follow_topology(self):
        pkg, cores, by_core, _ = hw._temps()
        self.assertEqual(pkg, 41.0)
        self.assertEqual(sorted(cores), [36.0, 38.0, 44.0])
        tt = hw._thread_temps(6, by_core)
        self.assertEqual([t["c"] for t in tt], [38.0, 44.0, 36.0, 38.0, 44.0, 36.0])
        self.assertEqual(tt[0]["high"], 85.0)
        self.assertIsNone(tt[2]["high"])

    def test_no_sensors_means_no_temps(self):
        self.assertEqual(hw._thread_temps(6, {}), [])

    def test_missing_topology_is_none_not_a_crash(self):
        _, _, by_core, _ = hw._temps()
        tt = hw._thread_temps(8, by_core)                          # cpu6/cpu7 don't exist here
        self.assertIsNone(tt[6])
        self.assertIsNone(tt[7])


# ----------------------------------------------------------------------------- bans by country
class IpCountry(unittest.TestCase):
    def setUp(self):
        import core.ipcountry as ic
        self.ic = ic
        self.d = tempfile.mkdtemp()
        self.cfg = {"IPCOUNTRY_FILE": os.path.join(self.d, "c.json")}
        ic._state.update(cache=None, running=False, pending=set(), dirty=False, blocked_until=0)

    def run_sync(self):
        """Run the background worker inline so the test is deterministic."""
        with mock.patch.object(self.ic.threading, "Thread") as T, mock.patch.object(self.ic.time, "sleep"):
            out = self.ic.countries(self.ips, self.cfg)
            if T.called:
                self.ic._worker(self.cfg)
        return out

    def test_private_addresses_never_leave(self):
        for ip in ("10.0.0.1", "192.168.1.9", "127.0.0.1", "::1", "fe80::1", "not-an-ip", "0.0.0.0"):
            self.assertIsNone(self.ic.public_ip(ip))
        self.assertEqual(self.ic.public_ip(" 8.8.8.8 "), "8.8.8.8")

    def test_lookup_cache_and_summary(self):
        self.ips = ["1.1.1.1", "8.8.8.8", "10.0.0.1"]
        calls = []
        def fake(ip, session=None):
            calls.append(ip)
            return {"1.1.1.1": "AU", "8.8.8.8": "US"}[ip], None
        with mock.patch.object(self.ic, "lookup_one", side_effect=fake):
            self.assertEqual(self.run_sync(), {})                       # first call only queues
            self.assertEqual(sorted(calls), ["1.1.1.1", "8.8.8.8"])     # private one never looked up
            got = self.run_sync()
        self.assertEqual(got, {"1.1.1.1": "AU", "8.8.8.8": "US"})
        self.assertEqual(len(calls), 2)                                 # cached: no second lookup
        self.ic._state["cache"] = None                                  # survives a restart (file)
        with mock.patch.object(self.ic, "lookup_one", side_effect=AssertionError("should be cached")):
            self.assertEqual(self.run_sync(), {"1.1.1.1": "AU", "8.8.8.8": "US"})
        top, other, unknown = self.ic.summarize([("1.1.1.1", 5), ("8.8.8.8", 9), ("9.9.9.9", 2)], got)
        self.assertEqual([r["cc"] for r in top], ["US", "AU"])
        self.assertEqual((top[0]["bans"], other, unknown), (9, 0, 2))

    def test_rate_limit_backs_off(self):
        self.ips = ["1.1.1.1", "8.8.8.8"]
        with mock.patch.object(self.ic, "lookup_one", return_value=(None, 120)) as L:
            self.run_sync()
            self.assertEqual(L.call_count, 1)                           # stops at the first 429
            self.run_sync()
            self.assertEqual(L.call_count, 1)                           # and waits out Retry-After
        self.assertGreater(self.ic._state["blocked_until"], time.time() + 100)

    def test_lookups_off(self):
        self.ips = ["1.1.1.1"]
        self.cfg["PLACE_LOOKUPS"] = False
        with mock.patch.object(self.ic, "lookup_one", side_effect=AssertionError("lookups are off")):
            self.assertEqual(self.run_sync(), {})

    def test_bad_answers_are_ignored(self):
        r = mock.Mock(status_code=200, headers={}, json=lambda: {"country": "<script>"})
        r.raise_for_status = lambda: None
        self.assertEqual(self.ic.lookup_one("1.1.1.1", session=mock.Mock(get=lambda *a, **k: r)), (None, None))


# ----------------------------------------------------------------------------- app uptime
class Uptime(unittest.TestCase):
    def setUp(self):
        import core.uptime as up
        self.up = up
        self.d = tempfile.mkdtemp()
        self.cfg = {"UPTIME_FILE": os.path.join(self.d, "u.json")}
        up._state.update(data=None, saved=0.0)

    def test_up_down_off_and_gaps(self):
        t0 = 1_800_000_000 // 3600 * 3600          # start of an hour
        for m in range(60):                       # hour 1: plex down for 15 minutes, sonarr off on purpose
            self.up.record([{"name": "plex", "active": m >= 15, "enabled": True},
                            {"name": "sonarr", "active": False, "enabled": False}], self.cfg, now=t0 + m * 60)
        # hour 2: panel not running (no samples); hour 3: all fine
        for m in range(60):
            self.up.record([{"name": "plex", "active": True, "enabled": True}], self.cfg, now=t0 + 7200 + m * 60)
        r = self.up.report(self.cfg, ["plex", "sonarr", "radarr"], now=t0 + 7200 + 3599)
        plex = r["apps"][0]
        self.assertEqual(plex["hours"][-3], {"up": 45, "expected": 60, "off": 0})
        self.assertIsNone(plex["hours"][-2])                     # gap is "no data", not downtime
        self.assertEqual(plex["hours"][-1]["up"], 60)
        self.assertEqual(plex["pct"], round(100 * 105 / 120, 2))
        sonarr = r["apps"][1]
        self.assertEqual(sonarr["hours"][-3], {"up": 0, "expected": 0, "off": 60})
        self.assertIsNone(sonarr["pct"])                         # off on purpose: no uptime figure
        self.assertEqual(r["apps"][2]["name"], "radarr")          # installed but never sampled yet
        self.assertEqual(r["apps"][2]["pct"], None)

    def test_persists_and_prunes(self):
        t0 = 1_800_000_000
        self.up.record([{"name": "plex", "active": True, "enabled": True}], self.cfg, now=t0)
        self.up.save(self.cfg)
        self.up._state["data"] = None
        self.up.record([{"name": "plex", "active": True, "enabled": True}], self.cfg, now=t0 + 60 * 3600)
        hours = [k for k in self.up._state["data"]["apps"]["plex"] if not k.startswith("_")]
        self.assertEqual(len(hours), 1)                          # the 60-hour-old bucket was pruned

    def test_damaged_file(self):
        with open(self.cfg["UPTIME_FILE"], "w") as f:
            f.write("{nope")
        self.assertEqual(self.up.report(self.cfg)["apps"], [])


# ----------------------------------------------------------------------------- media queue (fake Sonarr/Radarr)
class MediaQueue(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import socket
        import subprocess
        here = os.path.dirname(os.path.abspath(__file__))
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            cls.port = s.getsockname()[1]
        cls.srv = subprocess.Popen([sys.executable, os.path.join(here, "tools", "fake_arr.py"), str(cls.port)],
                                   stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, universal_newlines=True)
        cls.srv.stdout.readline()

    @classmethod
    def tearDownClass(cls):
        cls.srv.kill()
        cls.srv.wait()
        cls.srv.stdout.close()

    def setUp(self):
        import core.arr as arr
        self.arr = arr
        arr._cache.update(t=0, data=None)
        self.d = tempfile.mkdtemp()
        self.cfg = {"ARR_FILE": os.path.join(self.d, "arr.json")}

    def write(self, conf):
        with open(self.cfg["ARR_FILE"], "w") as f:
            json.dump(conf, f)

    def test_queue_and_upcoming(self):
        base = "http://127.0.0.1:{}".format(self.port)
        self.write({"sonarr": {"url": base + "/sonarr", "key": "s" * 32}, "radarr": {"url": base + "/radarr", "key": "r" * 32}})
        d = self.arr.media(self.cfg)
        self.assertTrue(d["available"])
        self.assertTrue(all(a["ok"] for a in d["apps"]))
        q = {x["title"]: x for x in d["queue"]}
        self.assertEqual(q["The <b>Show</b>"]["sub"], "S03E06 · Pilot Light")   # raw text; the page escapes it
        self.assertEqual(q["The <b>Show</b>"]["pct"], 65.0)
        self.assertEqual(q["Film"]["pct"], 75.0)
        self.assertTrue(q["Stuck Show"]["warn"])
        self.assertIsNone(q["Stuck Show"]["pct"])
        up = [u["title"] for u in d["upcoming"]]
        self.assertEqual(up, ["The Show", "New Film (2026)"])                    # old film outside the week is dropped
        self.assertEqual(d["upcoming"][1]["sub"], "Digital release")

    def test_one_app_down_or_wrong_key(self):
        base = "http://127.0.0.1:{}".format(self.port)
        self.write({"sonarr": {"url": base + "/sonarr", "key": "x" * 32}, "radarr": {"url": base + "/broken", "key": "r" * 32}})
        d = self.arr.media(self.cfg)
        errs = {a["name"]: a.get("error") for a in d["apps"]}
        self.assertEqual(errs, {"sonarr": "API key rejected", "radarr": "not answering"})
        self.assertEqual(d["queue"], [])

    def test_only_local_addresses_are_used(self):
        self.write({"sonarr": {"url": "http://evil.example:80", "key": "s" * 32},
                    "radarr": {"url": "http://127.0.0.1:7878/radarr", "key": "bad key!"}})
        self.assertEqual(self.arr.media(self.cfg), {"available": False, "reason": "no-apps"})
        self.assertEqual(self.arr.media({"ARR_FILE": os.path.join(self.d, "missing.json")})["reason"], "not-configured")


if __name__ == "__main__":
    unittest.main(verbosity=2)


class Updates(unittest.TestCase):
    """App updates: merging the root check's answer, starting upgrades, *arr self-updates."""
    @classmethod
    def setUpClass(cls):
        import socket
        import subprocess
        here = os.path.dirname(os.path.abspath(__file__))
        cls.srv = {}
        for mode in ("ok", "fail", "noop", "major"):
            with socket.socket() as s:
                s.bind(("127.0.0.1", 0))
                port = s.getsockname()[1]
            p = subprocess.Popen([sys.executable, os.path.join(here, "tools", "fake_servarr.py"), str(port), mode],
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, universal_newlines=True)
            p.stdout.readline()
            cls.srv[mode] = (p, port)

    @classmethod
    def tearDownClass(cls):
        for p, _ in cls.srv.values():
            p.kill()
            p.wait()
            p.stdout.close()

    def setUp(self):
        import core.updates as up
        self.up = up
        self.d = tempfile.mkdtemp()
        up._mem.update(check_at=0.0, pending={}, rechecked={})
        self.saved_dir = up.UPGRADES_DIR
        up.UPGRADES_DIR = os.path.join(self.d, "upgrades")
        os.makedirs(up.UPGRADES_DIR)
        self.calls = os.path.join(self.d, "calls")
        self.rc = os.path.join(self.d, "rc")
        fake = os.path.join(self.d, "fake-upgrade")
        with open(fake, "w") as f:
            f.write('#!/bin/sh\necho "$1" >> "{}"\nrc=$(cat "{}" 2>/dev/null || echo 0)\n'
                    '[ "$rc" = 4 ] && echo "panel-upgrade: another upgrade is running" >&2\nexit "$rc"\n'.format(self.calls, self.rc))
        os.chmod(fake, 0o755)
        self.cfg = {"UPDATES_FILE": os.path.join(self.d, "updates.json"), "ARR_FILE": os.path.join(self.d, "arr.json"),
                    "UPDATE_JOBS_FILE": os.path.join(self.d, "jobs.json"), "UPGRADE_CMD": [fake]}
        now = int(time.time()) - 60
        self.write("updates.json", {"checked": now, "apps": {
            "autobrr": {"installed": "1.48.0", "latest": "1.50.0", "available": True, "notes": "- fix", "url": "https://github.com/x", "checked": now},
            "plex": {"installed": "1.41.3.9314", "latest": "1.41.3.9314", "available": False, "checked": now},
            "qbittorrent": {"installed": "4.6.7", "latest": "5.0.4", "available": True, "url": "javascript:alert(1)", "checked": now},
            "sonarr": {"installed": "4.0.10.2544", "latest": "4.0.11.2680", "available": True, "method": "self", "checked": now},
            "evil": {"installed": "1", "latest": "2", "available": True}}})

    def tearDown(self):
        self.up.UPGRADES_DIR = self.saved_dir

    def write(self, name, obj):
        with open(os.path.join(self.d, name), "w") as f:
            json.dump(obj, f)

    def arr(self, mode):
        port = self.srv[mode][1]
        self.write("arr.json", {"sonarr": {"url": "http://127.0.0.1:{}/sonarr".format(port), "key": "s" * 32}})

    def calls_made(self):
        try:
            with open(self.calls) as f:
                return f.read().split()
        except OSError:
            return []

    def test_status_merges_and_filters(self):
        st = self.up.status(self.cfg)
        self.assertNotIn("evil", st["apps"])
        self.assertEqual(st["apps"]["qbittorrent"]["action"], "notify")
        self.assertIsNone(st["apps"]["qbittorrent"]["url"])               # only https links reach the page
        self.assertEqual(st["apps"]["autobrr"]["action"], "upgrade")
        self.assertEqual(st["apps"]["sonarr"]["action"], "blocked")        # no API details yet
        self.assertFalse(st["checking"])

    def test_without_sudo_rule_root_apps_wait_for_box_update(self):
        cfg = dict(self.cfg)
        del cfg["UPGRADE_CMD"]
        with mock.patch.object(self.up, "supported", return_value=False):
            st = self.up.status(cfg)
            self.assertEqual(st["apps"]["autobrr"]["action"], "needs-update")
            ok, msg = self.up.upgrade(cfg, "autobrr")
        self.assertFalse(ok)
        self.assertIn("box update", msg)

    def test_qbittorrent_and_unknown_apps_are_refused(self):
        for app in ("qbittorrent", "nginx", "../x", ""):
            ok, _ = self.up.upgrade(self.cfg, app)
            self.assertFalse(ok, app)
        self.assertEqual(self.calls_made(), [])

    def test_no_update_waiting_is_refused(self):
        ok, msg = self.up.upgrade(self.cfg, "plex")
        self.assertFalse(ok)
        self.assertEqual(self.calls_made(), [])

    def test_root_upgrade_starts_once(self):
        ok, msg = self.up.upgrade(self.cfg, "autobrr")
        self.assertTrue(ok, msg)
        self.assertEqual(self.calls_made(), ["autobrr"])
        st = self.up.status(self.cfg)
        self.assertEqual(st["apps"]["autobrr"]["job"]["state"], "running")   # "Starting…" before the job writes
        self.assertEqual(st["busy"], "autobrr")
        self.arr("ok")
        ok, msg = self.up.upgrade(self.cfg, "sonarr")                         # one at a time
        self.assertFalse(ok)
        self.assertIn("one at a time", msg)
        with open(os.path.join(self.up.UPGRADES_DIR, "autobrr.json"), "w") as f:  # job ran and finished fast
            json.dump({"state": "done", "message": "autobrr upgraded", "started": int(time.time()), "finished": int(time.time())}, f)
        st = self.up.status(self.cfg)
        self.assertIsNone(st["busy"])                                         # not held up by the start grace
        self.assertEqual(st["apps"]["autobrr"]["job"]["state"], "done")

    def test_a_finished_panel_update_asks_for_a_check_so_its_card_settles(self):
        done = int(time.time()) - 20 * 60                                     # updated 20 minutes ago
        with open(os.path.join(self.up.UPGRADES_DIR, "autobrr.json"), "w") as f:
            json.dump({"state": "done", "message": "autobrr upgraded", "started": done - 60, "finished": done}, f)
        self.write("updates.json", {"checked": done - 3600, "apps": {
            "autobrr": {"installed": "1.48.0", "latest": "1.50.0", "available": True, "checked": done - 3600}}})
        st = self.up.status(self.cfg)
        self.assertEqual(st["apps"]["autobrr"]["job"]["state"], "done")      # not confirmed by a check yet
        checks = lambda: [c for c in self.calls_made() if c == "check"]
        self.assertEqual(checks(), ["check"])                                 # so it asks for one
        self.up.status(self.cfg)
        self.assertEqual(checks(), ["check"])                                 # once
        now = int(time.time())
        self.write("updates.json", {"checked": now, "apps": {
            "autobrr": {"installed": "1.50.0", "latest": "1.50.0", "available": False, "checked": now}}})
        a = self.up.status(self.cfg)["apps"]["autobrr"]
        self.assertIsNone(a["job"])                                           # back to plain "Up to date"
        self.assertFalse(a["available"])

    def done_job(self, finished, checked):
        with open(os.path.join(self.up.UPGRADES_DIR, "autobrr.json"), "w") as f:
            json.dump({"state": "done", "message": "autobrr upgraded", "started": finished - 60, "finished": finished}, f)
        self.write("updates.json", {"checked": checked, "apps": {"autobrr": {
            "installed": "1.50.0" if checked > finished else "1.48.0", "latest": "1.50.0",
            "available": checked <= finished, "checked": checked}}})

    def test_a_check_started_just_after_a_panel_update_settles_its_card(self):
        done = int(time.time()) - 20 * 60
        self.done_job(done, done + 2)                                         # the automatic check, 2 s later
        a = self.up.status(self.cfg)["apps"]["autobrr"]
        self.assertIsNone(a["job"])
        self.assertEqual([c for c in self.calls_made() if c == "check"], [])

    def test_a_check_request_that_fails_is_tried_again_later(self):
        done = int(time.time()) - 20 * 60
        self.done_job(done, done - 3600)
        with open(self.rc, "w") as f:
            f.write("1")                                                      # the helper can't start a check
        checks = lambda: [c for c in self.calls_made() if c == "check"]
        now = time.time()
        with mock.patch.object(self.up.time, "time", return_value=now):
            self.up.status(self.cfg)
            self.up.status(self.cfg)
        self.assertEqual(checks(), ["check"])                                 # not on every poll
        os.remove(self.rc)
        with mock.patch.object(self.up.time, "time", return_value=now + self.up.CHECK_COOLDOWN + 1):
            st = self.up.status(self.cfg)
        self.assertEqual(checks(), ["check", "check"])                        # but again after the cool-down
        self.assertTrue(st["checking"])

    def test_the_answer_that_asks_for_a_check_says_it_is_checking(self):
        done = int(time.time()) - 20 * 60
        self.done_job(done, done - 3600)
        st = self.up.status(self.cfg)
        self.assertEqual([c for c in self.calls_made() if c == "check"], ["check"])
        self.assertTrue(st["checking"])                                       # so the page polls fast right away

    def test_root_job_progress_and_stale(self):
        path = os.path.join(self.up.UPGRADES_DIR, "autobrr.json")
        with open(path, "w") as f:
            json.dump({"app": "autobrr", "state": "running", "message": "Upgrading", "started": int(time.time()), "finished": None}, f)
        self.assertEqual(self.up.status(self.cfg)["busy"], "autobrr")
        with open(path, "w") as f:
            json.dump({"app": "autobrr", "state": "running", "started": int(time.time()) - 3 * 3600, "finished": None}, f)
        st = self.up.status(self.cfg)
        self.assertEqual(st["apps"]["autobrr"]["job"]["state"], "failed")     # killed part-way: not stuck "running"
        self.assertIsNone(st["busy"])

    def test_busy_server_message(self):
        with open(self.rc, "w") as f:
            f.write("4")
        ok, msg = self.up.upgrade(self.cfg, "autobrr")
        self.assertFalse(ok)
        self.assertIn("Another upgrade is running", msg)
        self.assertIsNone(self.up.status(self.cfg)["busy"])

    def test_arr_self_update_succeeds(self):
        self.arr("ok")
        self.assertEqual(self.up.status(self.cfg)["apps"]["sonarr"]["action"], "upgrade")
        ok, msg = self.up.upgrade(self.cfg, "sonarr")
        self.assertTrue(ok, msg)
        deadline = time.time() + 10
        while time.time() < deadline:
            st = self.up.status(self.cfg)
            if st["apps"]["sonarr"]["job"]["state"] != "running":
                break
            time.sleep(0.3)
        a = st["apps"]["sonarr"]
        self.assertEqual(a["job"]["state"], "done")
        self.assertEqual(a["installed"], "4.0.11.2680")
        self.assertFalse(a["available"])
        self.assertIn("check", self.calls_made())                             # asks the server for a fresh check
        self.assertIn("4.0.11", self.up.log(self.cfg, "sonarr"))

    def test_arr_updater_failure_is_reported(self):
        self.arr("fail")
        self.assertTrue(self.up.upgrade(self.cfg, "sonarr")[0])
        a = self.up.status(self.cfg)["apps"]["sonarr"]
        self.assertEqual(a["job"]["state"], "failed")
        self.assertIn("isn't writable", a["job"]["message"])

    def test_arr_noop_ends_as_failed_not_forever(self):
        self.arr("noop")
        self.assertTrue(self.up.upgrade(self.cfg, "sonarr")[0])
        self.assertEqual(self.up.status(self.cfg)["apps"]["sonarr"]["job"]["state"], "running")
        with open(self.cfg["UPDATE_JOBS_FILE"]) as f:
            jobs = json.load(f)
        jobs["sonarr"]["started"] -= 300
        with open(self.cfg["UPDATE_JOBS_FILE"], "w") as f:
            json.dump(jobs, f)
        j = self.up.status(self.cfg)["apps"]["sonarr"]["job"]
        self.assertEqual(j["state"], "failed")
        self.assertIn("No update to install", j["message"])      # the app's own words

    def test_arr_address_must_be_local(self):
        self.write("arr.json", {"sonarr": {"url": "http://evil.example:80", "key": "s" * 32}})
        self.assertEqual(self.up.status(self.cfg)["apps"]["sonarr"]["action"], "blocked")
        self.assertFalse(self.up.upgrade(self.cfg, "sonarr")[0])

    def test_check_has_a_cooldown(self):
        self.assertTrue(self.up.check(self.cfg)[0])
        self.assertTrue(self.up.status(self.cfg)["checking"])
        ok, msg = self.up.check(self.cfg)
        self.assertFalse(ok)
        self.assertEqual(self.calls_made(), ["check"])

    def test_log_is_capped_and_clean(self):
        with open(os.path.join(self.up.UPGRADES_DIR, "plex.log"), "w") as f:
            f.write("\x1b[1;32mok\x1b[0m\n" + "x" * 100 + "\n" + ("line\n" * 20000))
        text = self.up.log(self.cfg, "plex")
        self.assertLessEqual(len(text), self.up.LOG_MAX + 4)
        self.assertNotIn("\x1b", text)
        self.assertEqual(self.up.log(self.cfg, "../../etc/passwd"), "")

    def test_arr_already_updated_elsewhere_is_not_reinstalled(self):
        self.arr("ok")
        self.write("updates.json", {"checked": int(time.time()), "apps": {
            "sonarr": {"installed": "4.0.9.1", "latest": "4.0.10.2544", "available": True, "method": "self"}}})
        ok, msg = self.up.upgrade(self.cfg, "sonarr")                         # the app already runs 4.0.10
        self.assertFalse(ok)
        self.assertIn("already on", msg)
        self.assertEqual(self.calls_made(), ["check"])

    def test_major_version_needs_its_own_confirmation(self):
        self.arr("major")
        self.write("updates.json", {"checked": int(time.time()), "apps": {
            "sonarr": {"installed": "4.0.10.2544", "latest": "5.0.0.100", "available": True, "method": "self"}}})
        a = self.up.status(self.cfg)["apps"]["sonarr"]
        self.assertTrue(a["major"])
        ok, msg = self.up.upgrade(self.cfg, "sonarr")                         # e.g. from Update all
        self.assertFalse(ok)
        self.assertIn("major version", msg)
        ok, msg = self.up.upgrade(self.cfg, "sonarr", major=True)             # confirmed in its dialog
        self.assertTrue(ok, msg)
        deadline = time.time() + 10
        while time.time() < deadline:
            j = self.up.status(self.cfg)["apps"]["sonarr"]["job"]
            if j["state"] != "running":
                break
            time.sleep(0.3)
        self.assertEqual(j["state"], "done")
        self.assertIn("confirmed", self.up.log(self.cfg, "sonarr"))

    def test_new_apps_and_torrent_apps(self):
        now = int(time.time())
        self.write("updates.json", {"checked": now, "apps": {
            "navidrome": {"installed": "0.63.0", "latest": "0.64.2", "available": True, "checked": now},
            "jellyfin": {"installed": "10.10.6", "latest": "10.10.7", "available": True, "checked": now},
            "rtorrent": {"installed": "0.15.1", "latest": "0.16.29", "available": True, "checked": now},
            "transmission": {"installed": "4.0.5", "latest": "4.1.4", "available": True, "checked": now}}})
        st = self.up.status(self.cfg)["apps"]
        self.assertEqual((st["navidrome"]["action"], st["jellyfin"]["action"]), ("upgrade", "upgrade"))
        self.assertEqual((st["rtorrent"]["action"], st["transmission"]["action"]), ("notify", "notify"))
        for app in ("rtorrent", "transmission"):
            ok, msg = self.up.upgrade(self.cfg, app)
            self.assertFalse(ok)
            self.assertIn("Torrent apps", msg)
        self.assertTrue(self.up.upgrade(self.cfg, "navidrome")[0])
        self.assertEqual(self.calls_made(), ["navidrome"])


class AuthLog(unittest.TestCase):
    """Wrong panel passwords for fail2ban: only time + address, deduplicated, never loopback."""
    def setUp(self):
        import core.authlog as al
        self.al = al
        al._seen.clear()
        self.d = tempfile.mkdtemp()
        self.path = os.path.join(self.d, "auth.log")

    def lines(self):
        try:
            with open(self.path) as f:
                return f.read().splitlines()
        except OSError:
            return []

    def test_line_has_only_time_and_address(self):
        self.assertTrue(self.al.failed("203.0.113.7", 'evil"\nfrom 1.2.3.4', "pw", self.path))
        ln = self.lines()
        self.assertEqual(len(ln), 1)
        self.assertRegex(ln[0], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d{4} swizzin-panel: login failed from 203\.0\.113\.7$")

    def test_same_attempt_counts_once_but_guesses_add_up(self):
        for _ in range(20):                                   # a browser re-sending a stale saved password
            self.al.failed("203.0.113.7", "prateek", "old", self.path)
        self.assertEqual(len(self.lines()), 1)
        for i in range(8):                                    # guessing
            self.al.failed("203.0.113.7", "prateek", "guess%d" % i, self.path)
        self.assertEqual(len(self.lines()), 9)

    def test_loopback_and_junk_are_not_written(self):
        for ip in ("127.0.0.1", "::1", "", None, "not-an-ip", "1.2.3.4, 5.6.7.8"):
            self.assertFalse(self.al.failed(ip, "u", "p", self.path))
        self.assertEqual(self.lines(), [])
        self.assertTrue(self.al.failed("::ffff:198.51.100.2", "u", "p", self.path))
        self.assertTrue(self.lines()[0].endswith("from 198.51.100.2"))

    def test_no_jail_no_log(self):
        self.assertFalse(self.al.failed("203.0.113.7", "u", "p", os.path.join(self.d, "missing", "auth.log")))

    def test_rotates_when_big(self):
        with open(self.path, "w") as f:
            f.write("x" * (self.al.MAX_BYTES + 10))
        self.al.failed("203.0.113.8", "u", "p", self.path)
        self.assertTrue(os.path.exists(self.path + ".1"))
        self.assertEqual(len(self.lines()), 1)


class TestUpdateHistoryRollbackHold(unittest.TestCase):
    """Servers with panel-upgrade's newer commands: history, rollback, hold/release, hide, *arr as root jobs."""

    def setUp(self):
        import core.updates as up
        self.up = up
        self.d = tempfile.mkdtemp()
        up._mem.update(check_at=0.0, pending={}, kind={})
        up._feat.update(checked=0.0, set=frozenset())
        self.saved_dir = up.UPGRADES_DIR
        up.UPGRADES_DIR = os.path.join(self.d, "upgrades")
        os.makedirs(os.path.join(up.UPGRADES_DIR, "history"))
        self.calls = os.path.join(self.d, "calls")
        self.rc = os.path.join(self.d, "rc")
        fake = os.path.join(self.d, "fake-upgrade")
        with open(fake, "w") as f:
            f.write('#!/bin/sh\nif [ "$1" = features ]; then echo "history rollback hold arr"; exit 0; fi\n'
                    'echo "$*" >> "{}"\nrc=$(cat "{}" 2>/dev/null || echo 0)\n'
                    '[ "$rc" = 6 ] && echo "panel-upgrade: autobrr was changed after that update" >&2\nexit "$rc"\n'.format(self.calls, self.rc))
        os.chmod(fake, 0o755)
        self.cfg = {"UPDATES_FILE": os.path.join(self.d, "updates.json"), "ARR_FILE": os.path.join(self.d, "arr.json"),
                    "UPDATE_JOBS_FILE": os.path.join(self.d, "jobs.json"), "UPDATE_PREFS_FILE": os.path.join(self.d, "prefs.json"),
                    "UPGRADE_CMD": [fake]}
        now = int(time.time()) - 60
        self.write("updates.json", {"checked": now, "apps": {
            "autobrr": {"installed": "1.50.0", "latest": "1.51.0", "available": True, "checked": now},
            "radarr": {"installed": "6.0.1.1", "latest": "6.1.0.1", "available": True, "method": "self", "checked": now},
            "prowlarr": {"installed": "2.6.5.1", "latest": "3.1.0.1", "available": True, "method": "self", "checked": now},
            "jellyfin": {"installed": "10.11.0", "latest": "10.11.0", "available": False, "checked": now},
            "qbittorrent": {"installed": "5.1.2", "latest": "5.1.4", "available": True, "checked": now}}})

    def tearDown(self):
        self.up.UPGRADES_DIR = self.saved_dir
        self.up._feat.update(checked=0.0, set=frozenset())

    def write(self, name, obj, root=False):
        path = os.path.join(self.up.UPGRADES_DIR if root else self.d, name)
        with open(path, "w") as f:
            json.dump(obj, f)

    def calls_made(self):
        try:
            with open(self.calls) as f:
                return [l.strip() for l in f]
        except OSError:
            return []

    def test_features_and_hold_blocks_updates(self):
        self.write("holds.json", {"radarr": {"version": "6.0.1.1", "since": 1, "by": "admin"}}, root=True)
        st = self.up.status(self.cfg)
        self.assertEqual(st["features"], ["arr", "history", "hold", "rollback"])
        r = st["apps"]["radarr"]
        self.assertEqual(r["action"], "held")
        self.assertEqual(r["held"]["version"], "6.0.1.1")
        self.assertTrue(r["can_hold"])
        self.assertFalse(st["apps"]["qbittorrent"]["can_hold"])
        ok, msg = self.up.upgrade(self.cfg, "radarr", user="admin")
        self.assertFalse(ok)
        self.assertIn("held", msg)
        self.assertEqual(self.calls_made(), [])

    def test_arr_upgrade_runs_as_root_job_with_user(self):
        ok, msg = self.up.upgrade(self.cfg, "radarr", user="admin")
        self.assertTrue(ok, msg)
        self.assertEqual(self.calls_made(), ["radarr --by admin"])
        st = self.up.status(self.cfg)
        self.assertEqual(st["busy"], "radarr")
        self.assertEqual(st["apps"]["radarr"]["job"]["state"], "running")

    def test_major_needs_confirmation_then_passes_flag(self):
        ok, msg = self.up.upgrade(self.cfg, "prowlarr", user="admin")
        self.assertFalse(ok)
        self.assertIn("major", msg)
        ok, msg = self.up.upgrade(self.cfg, "prowlarr", major=True, user="admin")
        self.assertTrue(ok, msg)
        self.assertEqual(self.calls_made(), ["prowlarr --major --by admin"])

    def test_bad_user_name_is_not_passed(self):
        ok, _ = self.up.upgrade(self.cfg, "autobrr", user="x;rm -rf /")
        self.assertTrue(ok)
        self.assertEqual(self.calls_made(), ["autobrr"])

    def test_rollback_offered_only_when_it_fits(self):
        self.write("rollback.json", {"autobrr": {"previous": "1.49.0", "current": "1.50.0", "at": 5},
                                     "jellyfin": {"previous": "10.10.7", "current": "10.10.9", "at": 5}}, root=True)
        st = self.up.status(self.cfg)
        self.assertEqual(st["apps"]["autobrr"]["rollback"]["previous"], "1.49.0")
        self.assertIsNone(st["apps"]["jellyfin"]["rollback"])          # installed since: copy doesn't fit
        ok, msg = self.up.rollback(self.cfg, "autobrr", user="admin")
        self.assertTrue(ok, msg)
        self.assertEqual(self.calls_made(), ["rollback autobrr --by admin"])
        st = self.up.status(self.cfg)
        self.assertEqual(st["apps"]["autobrr"]["job"]["kind"], "rollback")
        ok, msg = self.up.rollback(self.cfg, "radarr")
        self.assertFalse(ok)
        self.assertIn("no earlier version", msg)

    def test_rollback_refusal_reason_from_server(self):
        self.write("rollback.json", {"autobrr": {"previous": "1.49.0", "current": "1.50.0"}}, root=True)
        with open(self.rc, "w") as f:
            f.write("6")
        ok, msg = self.up.rollback(self.cfg, "autobrr")
        self.assertFalse(ok)
        self.assertEqual(msg, "Autobrr was changed after that update")

    def test_hold_and_release(self):
        ok, msg = self.up.hold(self.cfg, "jellyfin", True, user="admin")
        self.assertTrue(ok, msg)
        ok, msg = self.up.hold(self.cfg, "jellyfin", False, user="admin")
        self.assertTrue(ok, msg)
        self.assertEqual(self.calls_made(), ["hold jellyfin --by admin", "release jellyfin --by admin"])
        ok, msg = self.up.hold(self.cfg, "qbittorrent", True)
        self.assertFalse(ok)

    def test_failed_hold_shows_the_servers_reason(self):
        # panel-upgrade exits 1 with the reason when a hold or release fails (swizzin sheergood-26)
        self.assertEqual(self.up._root_msg(1, "panel-upgrade: couldn't hold jellyfin: disk full", "hold"),
                         "Couldn't hold jellyfin: disk full")
        self.assertEqual(self.up._root_msg(1, "", "hold"), "Couldn't start the hold (1)")

    def test_hide_torrent_notice_until_newer(self):
        ok, msg = self.up.hide(self.cfg, "qbittorrent", True)
        self.assertTrue(ok, msg)
        self.assertTrue(self.up.status(self.cfg)["apps"]["qbittorrent"]["hidden"])
        with open(self.cfg["UPDATES_FILE"]) as f:
            apps = json.load(f)
        apps["apps"]["qbittorrent"]["latest"] = "5.1.5"
        self.write("updates.json", apps)
        self.assertFalse(self.up.status(self.cfg)["apps"]["qbittorrent"]["hidden"])
        self.assertFalse(self.up.hide(self.cfg, "autobrr", True)[0])
        self.assertTrue(self.up.hide(self.cfg, "qbittorrent", False)[0])

    def test_history_filters_and_log_paths(self):
        ents = [
            {"id": "1795870111-990374", "app": "autobrr", "action": "upgrade", "result": "done", "from": "1", "to": "2", "log": True},
            {"id": "1795870112-aaaaaa", "app": "radarr", "action": "upgrade", "result": "failed", "message": "x", "log": False},
            {"id": "../../etc/passwd", "app": "radarr", "action": "upgrade", "result": "failed"},
            {"id": "1795870113-bbbbbb", "app": "evil", "action": "upgrade", "result": "done"},
            "junk"]
        self.write("history.json", {"entries": ents}, root=True)
        with open(os.path.join(self.up.UPGRADES_DIR, "history", "1795870111-990374.log"), "w") as f:
            f.write("job log")
        h = self.up.history(self.cfg)
        self.assertEqual([e["id"] for e in h["entries"]], ["1795870111-990374", "1795870112-aaaaaa"])
        self.assertEqual([e["app"] for e in self.up.history(self.cfg, failed=True)["entries"]], ["radarr"])
        self.assertEqual([e["app"] for e in self.up.history(self.cfg, app="autobrr")["entries"]], ["autobrr"])
        self.assertEqual(self.up.history_log(self.cfg, "1795870111-990374"), "job log")
        self.assertEqual(self.up.history_log(self.cfg, "../history"), "")
        self.assertEqual(self.up.history_log(self.cfg, "1795870111-990374/../../x"), "")

    def test_old_server_keeps_working_without_features(self):
        with open(self.cfg["UPGRADE_CMD"][0], "w") as f:
            f.write('#!/bin/sh\nif [ "$1" = features ]; then exit 2; fi\necho "$*" >> "{}"\nexit 0\n'.format(self.calls))
        self.up._feat.update(checked=0.0, set=frozenset())
        st = self.up.status(self.cfg)
        self.assertEqual(st["features"], [])
        self.assertFalse(self.up.history(self.cfg)["supported"])
        self.assertFalse(self.up.rollback(self.cfg, "autobrr")[0])
        ok, _ = self.up.upgrade(self.cfg, "autobrr", user="admin")
        self.assertTrue(ok)
        self.assertEqual(self.calls_made(), ["autobrr"])            # no --by for an old panel-upgrade


class TestSudoDetection(unittest.TestCase):
    """The panel's user may not see into /etc/swizzin (root umask 027/077): only sudo's answer counts."""

    def test_upgrade_rule_found_without_seeing_the_file(self):
        import core.updates as up
        up._sudo.update(checked=0.0, ok=False)
        ok = mock.Mock(returncode=0)
        with mock.patch("os.path.isfile", return_value=False), mock.patch.object(up.sp, "run", return_value=ok) as run:
            self.assertTrue(up.supported({}))
        self.assertEqual(run.call_args[0][0], ("sudo", "-n", "-l", up.PANEL_UPG))
        up._sudo.update(checked=0.0, ok=False)
        # listing refused, but the command itself is allowed
        with mock.patch.object(up.sp, "run", side_effect=[mock.Mock(returncode=1), mock.Mock(returncode=0)]) as run:
            self.assertTrue(up.supported({}))
        self.assertEqual(run.call_args[0][0], ("sudo", "-n", up.PANEL_UPG, "features"))
        up._sudo.update(checked=0.0, ok=False)
        with mock.patch.object(up.sp, "run", return_value=mock.Mock(returncode=1)):
            self.assertFalse(up.supported({}))
        up._sudo.update(checked=0.0, ok=False)

    def test_wrapper_found_without_seeing_the_file(self):
        import core.util as ut
        ut._ctl.update(checked=0.0, wrapper=False)
        with mock.patch("os.path.isfile", return_value=False), \
                mock.patch.object(ut.sp, "run", return_value=mock.Mock(returncode=0)):
            self.assertTrue(ut._use_wrapper())
        ut._ctl.update(checked=0.0, wrapper=False)
        with mock.patch.object(ut.sp, "run", return_value=mock.Mock(returncode=1)):
            self.assertFalse(ut._use_wrapper())
        ut._ctl.update(checked=0.0, wrapper=False)


class TestDiskForecast(unittest.TestCase):
    """The Memory & storage card's growth rate, "full in about" and "added this week" (core/diskuse.py)."""
    G = 1024 ** 3

    def setUp(self):
        import core.diskuse as du
        self.du = du
        self.now = 1_800_000_000

    def series(self, days, per_day, start=500, every=3 * 3600):
        n = int(days * 86400 / every)
        return [[self.now - (n - i) * every, int((start + per_day * (i * every / 86400)) * self.G), 900 * self.G, 0] for i in range(n)]

    def test_steady_growth(self):
        pts = self.series(20, 2.0)
        used_now = int((500 + 2.0 * 20) * self.G)
        f = self.du.forecast(pts, used_now, 256 * self.G, self.now)
        self.assertTrue(f["enough"])
        self.assertAlmostEqual(f["per_day"] / self.G, 2.0, places=2)
        self.assertAlmostEqual(f["full_days"], 128.0, delta=0.2)
        self.assertAlmostEqual((f["full_at"] - self.now) / 86400, 256 / (f["per_day"] / self.G), delta=0.01)
        # newest sample at least 7 days old is 7 days old (every 3 h lands on it): 14 GiB added
        self.assertAlmostEqual(f["added"] / self.G, 14.0, delta=0.01)
        self.assertEqual(self.now - f["added_since"], 7 * 86400)

    def test_only_last_14_days_count(self):
        old = self.series(30, 10.0)[: int(16 * 8)]          # fast growth long ago
        recent = [[t, u, s, a] for t, u, s, a in self.series(14, 1.0, start=900)]
        f = self.du.forecast(old + recent, int(914 * self.G), 100 * self.G, self.now)
        self.assertAlmostEqual(f["per_day"] / self.G, 1.0, places=1)

    def test_flat_and_shrinking_never_fill(self):
        f = self.du.forecast(self.series(10, 0.0), 500 * self.G, 100 * self.G, self.now)
        self.assertIsNone(f["full_days"])
        self.assertAlmostEqual(f["per_day"], 0, delta=1024)
        f = self.du.forecast(self.series(10, -3.0, start=800), 770 * self.G, 100 * self.G, self.now)
        self.assertLess(f["per_day"], 0)
        self.assertIsNone(f["full_at"])
        self.assertLess(f["added"], 0)
        tiny = self.du.forecast(self.series(10, 0.02), int(500.2 * self.G), 100 * self.G, self.now)   # 20 MiB/day
        self.assertIsNone(tiny["full_days"])

    def test_not_enough_history(self):
        f = self.du.forecast(self.series(1.5, 5.0), 508 * self.G, 100 * self.G, self.now)
        self.assertFalse(f["enough"])
        self.assertIsNone(f["per_day"])
        self.assertAlmostEqual(f["added"] / self.G, 508 - 500, delta=0.7)     # since the oldest sample
        f = self.du.forecast([], 500 * self.G, 100 * self.G, self.now)
        self.assertFalse(f["enough"])
        self.assertIsNone(f["added"])

    def test_bad_samples_ignored(self):
        pts = self.series(10, 1.0) + [["x", 1, 2, 3], [self.now - 5, -1, 2, 3], [self.now + 999, 1, 2, 3], "junk", [1, 2]]
        f = self.du.forecast(pts, int(510 * self.G), 100 * self.G, self.now)
        self.assertAlmostEqual(f["per_day"] / self.G, 1.0, places=2)

    def test_card_data(self):
        d = tempfile.mkdtemp()
        hist, use = os.path.join(d, "h.json"), os.path.join(d, "u.json")
        now = time.time()
        with open(hist, "w") as f:
            json.dump({"mounts": {"/": [[now - i * 600, 1, 2, 1] for i in range(1000, 0, -1)]}}, f)
        with open(use, "w") as f:
            json.dump({"scanned": int(now - 3600), "took": 9.5, "mounts": {"/": {"used": 1000, "size": 4000, "cats": [
                {"key": "downloads", "label": "Downloads", "bytes": 600, "top": [{"path": "/home/u/torrents", "bytes": 600}, "junk"]},
                {"key": "logs", "label": "Logs", "bytes": "x"},
                {"key": "system", "label": "System", "bytes": 300}]}}}, f)
        out = self.du.get(["/"], {"DISK_HISTORY_FILE": hist, "DISK_USAGE_FILE": use}, now)
        m = out["mounts"]["/"]
        self.assertTrue(out["collector"])
        self.assertEqual(out["took"], 9.5)
        self.assertLessEqual(len(m["points"]), self.du.MAX_POINTS + 1)
        self.assertEqual(m["points"][-1][1], m["used"])                         # ends on the live reading
        self.assertEqual([c["key"] for c in m["usage"]["cats"]], ["downloads", "system"])
        self.assertEqual(m["usage"]["other"], 100)                             # 1000 - 600 - 300
        self.assertEqual(len(m["usage"]["cats"][0]["top"]), 1)
        out = self.du.get(["/"], {"DISK_HISTORY_FILE": hist + ".none", "DISK_USAGE_FILE": use + ".none"}, now)
        self.assertFalse(out["collector"])
        self.assertIsNone(out["mounts"]["/"]["usage"])


class TestBoardSensors(unittest.TestCase):
    """A board chip's unconnected inputs (0 °C, 127 °C) aren't shown as sensors (DH67BL: nct6775 AUXTIN = 127)."""

    def test_unconnected_inputs_dropped(self):
        import core.hardware as hw
        d = tempfile.mkdtemp()
        chip = os.path.join(d, "hwmon3")
        os.makedirs(chip)
        vals = {"SYSTIN": 35000, "CPUTIN": 29000, "AUXTIN": 127000, "PECI Agent 0": 35000,
                "PCH_CHIP_TEMP": 47000, "PCH_CPU_TEMP": 0, "PECI Agent 1": 0}
        with open(os.path.join(chip, "name"), "w") as f:
            f.write("nct6775\n")
        for i, (label, v) in enumerate(vals.items(), 1):
            with open(os.path.join(chip, "temp%d_input" % i), "w") as f:
                f.write("%d\n" % v)
            with open(os.path.join(chip, "temp%d_label" % i), "w") as f:
                f.write(label + "\n")
        saved = hw.HWMON
        hw.HWMON = d
        try:
            _, _, _, others = hw._temps()
        finally:
            hw.HWMON = saved
        self.assertEqual([o["name"] for o in others],
                         ["nct6775 SYSTIN", "nct6775 CPUTIN", "nct6775 PECI Agent 0", "nct6775 PCH_CHIP_TEMP"])


class TestTemperatures(unittest.TestCase):
    """The Temperatures card's lines, lowest/highest and levels (core/temps.py), from the files
    swizzin's panel-sensors-collect writes."""
    PKG, CORE, SYS, PCH, SDA = ("hw:coretemp:coretemp.0:Package id 0", "hw:coretemp:coretemp.0:hottest-core",
                                "hw:nct6775:nct6775.656:SYSTIN", "hw:nct6775:nct6775.656:PCH_CHIP_TEMP", "smart:WD-1")

    def setUp(self):
        import core.temps as temps
        self.temps = temps
        self.dir = tempfile.mkdtemp(prefix="swz-temps-")
        self.saved = temps.BASE
        temps.BASE = self.dir
        self.now = 1_800_000_000 - 1_800_000_000 % 3600 + 1800      # half past an hour
        self.meta = {self.PKG: ("cpu", "CPU package", 98), self.CORE: ("cpu", "Hottest core", 98),
                     self.SYS: ("motherboard", "System (SYSTIN)", 80), self.PCH: ("chipset", "Chipset (PCH)", 95),
                     self.SDA: ("drives", "sda · WD", 60)}

    def tearDown(self):
        import shutil
        self.temps.BASE = self.saved
        shutil.rmtree(self.dir, ignore_errors=True)

    def write(self, current, recent=(), hours=None, t=None):
        sensors = [{"id": k, "group": g, "label": lab, "source": "x", "c": current[k], "limit": lim}
                   for k, (g, lab, lim) in self.meta.items() if k in current]
        with open(os.path.join(self.dir, "current.json"), "w") as f:
            json.dump({"t": t or self.now, "sensors": sensors}, f)
        with open(os.path.join(self.dir, "recent.jsonl"), "w") as f:
            for tt, v in recent:
                f.write(json.dumps({"t": tt, "v": v}) + "\n")
        if hours is not None:
            with open(os.path.join(self.dir, "hourly.json"), "w") as f:
                json.dump({"rolled": self.now - self.now % 3600, "hours": {str(h): v for h, v in hours.items()},
                           "sensors": {k: {"group": g, "label": lab, "source": "x", "limit": lim}
                                       for k, (g, lab, lim) in self.meta.items()}}, f)

    def test_no_collector(self):
        self.assertEqual(self.temps.get("24h", self.now), {"available": False})

    def test_hour_every_reading_hottest_of_group(self):
        recent = [(self.now - 3600 + i * 120, {self.PKG: 40 + i % 5, self.CORE: 43 - i % 5, self.SYS: 35, self.PCH: 47})
                  for i in range(31)]
        self.write({self.PKG: 44, self.CORE: 39, self.SYS: 35, self.PCH: 47}, recent)
        d = self.temps.get("1h", self.now)
        self.assertEqual(len(d["series"]["t"]), 31)
        cpu = d["series"]["lines"]["cpu"]
        self.assertEqual(cpu, [float(max(40 + i % 5, 43 - i % 5)) for i in range(31)])
        g = {x["key"]: x for x in d["groups"]}
        self.assertEqual((g["cpu"]["now"], g["cpu"]["hottest"]), (44, "CPU package"))
        # highest: the hottest any CPU sensor got; lowest: the coolest the line (hottest sensor) got
        self.assertEqual((g["cpu"]["low"], g["cpu"]["high"]), (42, 44))
        self.assertEqual(min(cpu), 42)                      # max(40+k, 43-k) for k = 0..4
        self.assertEqual([x["key"] for x in d["groups"]], ["cpu", "chipset", "motherboard"])
        self.assertEqual(g["chipset"]["level"], "ok")

    def test_gap_breaks_the_line(self):
        recent = [(self.now - 3000 + i * 120, {self.PKG: 40}) for i in range(5)] + \
                 [(self.now - 600 + i * 120, {self.PKG: 50}) for i in range(5)]
        self.write({self.PKG: 50}, recent)
        line = self.temps.get("1h", self.now)["series"]["lines"]["cpu"]
        self.assertEqual(line, [40.0] * 5 + [None] + [50.0] * 5)

    def test_day_ten_minute_averages(self):
        # 5 readings per 10 minutes: 40, 41, 42, 43, 44 -> 42 each step; one step with nothing -> None
        recent = []
        for step in range(144):
            if step == 100:
                continue
            for k in range(5):
                recent.append((self.now - 86400 + step * 600 + k * 120, {self.PKG: 40 + k}))
        self.write({self.PKG: 44}, recent)
        d = self.temps.get("24h", self.now)
        line = d["series"]["lines"]["cpu"]
        self.assertEqual(d["step"], 600)
        vals = [v for v in line if v is not None]
        self.assertTrue(all(v == 42.0 for v in vals))
        self.assertEqual(line.count(None), 1)
        g = d["groups"][0]
        self.assertEqual((g["low"], g["high"]), (40, 44))     # real readings, not the averages

    def test_week_uses_hourly_and_keeps_peaks(self):
        h0 = self.now - self.now % 3600
        hours = {h0 - i * 3600: {self.PKG: [38, 45.5, 71], self.SDA: [33, 34, 36]} for i in range(1, 7 * 24)}
        # the hour under way isn't rolled up yet: it comes from the readings
        recent = [(h0 + i * 120, {self.PKG: 50, self.SDA: 35}) for i in range(15)]
        self.write({self.PKG: 50, self.SDA: 35}, recent, hours)
        d = self.temps.get("7d", self.now)
        g = {x["key"]: x for x in d["groups"]}
        self.assertEqual(g["cpu"]["high"], 71)                # the short spike inside an hour still shows
        self.assertEqual(g["cpu"]["low"], 38)
        per = {x["id"]: (x["low"], x["high"]) for x in d["sensors"]}
        self.assertEqual(per[self.PKG], (38, 71))
        self.assertEqual(per[self.SDA], (33, 36))
        line = d["series"]["lines"]["cpu"]
        self.assertEqual(line[-1], 50.0)                       # this hour, from the readings
        self.assertEqual(line[-2], 45.5)                       # finished hours: their average
        self.assertEqual(d["series"]["t"][-1], h0)
        self.assertEqual(g["drives"]["limit"], 60)

    def test_month_three_hour_steps(self):
        h0 = self.now - self.now % 3600
        hours = {h0 - i * 3600: {self.PKG: [30, 30 + (i % 3) * 3, 60]} for i in range(1, 30 * 24)}
        self.write({self.PKG: 40}, [], hours)
        d = self.temps.get("30d", self.now)
        self.assertEqual(d["step"], 3 * 3600)
        self.assertTrue(len(d["series"]["t"]) <= 241)
        full = [v for v in d["series"]["lines"]["cpu"][1:-1] if v is not None]
        self.assertTrue(full and all(v == 33.0 for v in full))  # (30 + 33 + 36) / 3

    def test_levels_and_stale(self):
        self.write({self.PKG: 90, self.PCH: 96, self.SYS: 60})
        d = self.temps.get("1h", self.now)
        lv = {s["id"]: s["level"] for s in d["sensors"]}
        self.assertEqual(lv, {self.PKG: "warm", self.PCH: "hot", self.SYS: "ok"})
        self.assertFalse(d["stale"])
        old = self.temps.get("1h", self.now + 3600)
        self.assertTrue(old["stale"])
        self.assertTrue(all(s["c"] is None for s in old["sensors"]))   # an old reading isn't shown as "now"

    def test_bad_values_ignored(self):
        self.write({self.PKG: 40}, [(self.now - 60, {self.PKG: 127, self.SYS: 0, self.PCH: "x"}), (self.now - 30, {self.PKG: 41})])
        with open(os.path.join(self.dir, "recent.jsonl"), "a") as f:
            f.write("garbage\n")
        d = self.temps.get("1h", self.now)
        self.assertEqual(d["series"]["lines"]["cpu"], [None, 41.0] if len(d["series"]["t"]) == 2 else [41.0])
        self.assertEqual((d["groups"][0]["low"], d["groups"][0]["high"]), (41, 41))
        self.assertEqual(self.temps.get("bogus", self.now)["range"], "24h")


class TestAuditRegressions(unittest.TestCase):
    def test_every_subprocess_except_names_timeout_expired(self):
        import glob
        import re
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        bad = []
        for p in sorted(glob.glob(os.path.join(root, "core", "*.py"))) + [os.path.join(root, "swizzin.py")]:
            with open(p, encoding="utf-8") as f:
                for n, line in enumerate(f, 1):
                    m = re.search(r"except\s*\(([^)]*)\)", line)
                    if m and "SubprocessError" in m.group(1) and "TimeoutExpired" not in m.group(1):
                        bad.append("{}:{}: {}".format(os.path.relpath(p, root), n, line.strip()))
        self.assertEqual(bad, [], "add sp.TimeoutExpired:\n" + "\n".join(bad))

    def test_device_weather_rejects_non_finite_coords(self):
        for lat, lon in (("nan", "0"), ("inf", "0"), ("0", "-inf"), ("91", "0")):
            with self.assertRaises(ValueError):
                place.device_weather({"PLACE_LOOKUPS": False}, lat, lon)

# ----------------------------------------------------------------------------- metrics history (/api/metrics)
import sqlite3  # noqa: E402
import core.metrics as metrics  # noqa: E402

M_COLS = ["cpu_user", "cpu_system", "cpu_iowait", "cpu_steal", "cpu_other", "cpu_total", "cpu_total_max",
          "load1", "load5", "load15", "mem_total", "mem_used", "mem_cached", "mem_buffers", "mem_available",
          "swap_total", "swap_used", "net_rx", "net_tx", "net_rx_max", "net_tx_max",
          "disk_read", "disk_write", "disk_read_max", "disk_write_max", "procs_running", "procs_blocked"]


def metrics_db(path, now, tiers=None, started=None, cols=M_COLS):
    """A database laid out like swizzin's collector writes it (contract C1); tiers: {name: (step, seconds)}."""
    con = sqlite3.connect(path)
    con.execute("PRAGMA journal_mode=DELETE")
    for tb in ("raw", "m1", "h1", "d1"):
        con.execute("CREATE TABLE {} (t INTEGER PRIMARY KEY, {})".format(tb, ", ".join(c + " REAL" for c in cols)))
    con.execute("CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)")
    con.executemany("INSERT INTO meta VALUES (?, ?)", [("version", "1"), ("iface", "eth0"), ("ncpu", "8"),
                                                      ("started", str(started or now - 90 * 86400))])
    for tb, (step, span) in (tiers or {}).items():
        rows = []
        for t in range((now - span) // step * step, now + 1, step):
            v = dict((c, 10.0) for c in cols)
            v["cpu_total"] = 20.0 + (t // step) % 3            # 20, 21, 22, ...
            v["cpu_total_max"] = 50.0 if (t // step) % 50 == 0 else v["cpu_total"]
            v["net_rx"] = 1000.0
            rows.append([t] + [v[c] for c in cols])
        con.executemany("INSERT INTO {} (t, {}) VALUES (?, {})".format(tb, ", ".join(cols), ", ".join("?" * len(cols))), rows)
    con.commit()
    con.close()


def app_db(path, now, since=None, minutes=60):
    """metrics_db plus the per-app tables swizzin's collector adds (sheergood-33): the server at 20 % CPU and
    1000 MiB used every minute; qBittorrent at 10 % and 400 MiB every minute; Plex at 4 % (peak 30 %) and 200 MiB
    in every other minute only (a quiet minute has no row)."""
    MiB = 1024 * 1024
    metrics_db(path, now, {"m1": (60, minutes * 60)})
    con = sqlite3.connect(path)
    con.execute("UPDATE m1 SET cpu_total = 20, mem_used = ?", (1000 * MiB,))
    for tb in ("app_m1", "app_h1", "app_d1"):
        con.execute("CREATE TABLE {} (t INTEGER, unit TEXT, cpu REAL, cpu_max REAL, mem INTEGER, mem_max INTEGER, "
                    "PRIMARY KEY (t, unit)) WITHOUT ROWID".format(tb))
    con.execute("INSERT INTO meta VALUES ('apps_since', ?)", (str(since or now - 86400),))
    for i, (t,) in enumerate(con.execute("SELECT t FROM m1 ORDER BY t").fetchall()):
        con.execute("INSERT INTO app_m1 VALUES (?, 'system.slice/qbittorrent@alice.service', 10, 12, ?, ?)",
                    (t, 400 * MiB, 410 * MiB))
        if i % 2 == 0:
            con.execute("INSERT INTO app_m1 VALUES (?, 'system.slice/plexmediaserver.service', 4, ?, ?, ?)",
                        (t, 30 if i == 0 else 4, 200 * MiB, 200 * MiB))
    con.commit()
    con.close()


import core.appusage as appusage  # noqa: E402


class TestAppUsage(unittest.TestCase):
    MiB = 1024 * 1024

    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.t = 1000.0
        self.units = {"system.slice/qbittorrent@alice.service": [5000000, 300 * self.MiB, 100 * self.MiB],
                      "system.slice/plexmediaserver.service": [0, 900 * self.MiB, 100 * self.MiB]}
        self.write()
        self.live = appusage.Rates(root=self.root, clock=lambda: self.t, ncpu=lambda: 2)

    def write(self):
        for rel, (usec, cur, cache) in self.units.items():
            d = os.path.join(self.root, "sys/fs/cgroup", rel)
            os.makedirs(d, exist_ok=True)
            for name, text in (("cpu.stat", "usage_usec {}\nuser_usec 0\n".format(usec)),
                               ("memory.current", "{}\n".format(cur)),
                               ("memory.stat", "anon {}\nfile {}\n".format(cur - cache, cache))):
                with open(os.path.join(d, name), "w") as f:
                    f.write(text)

    def test_an_instance_in_its_template_slice(self):
        # systemd runs qbittorrent@bob.service in system.slice/system-qbittorrent.slice unless the unit sets Slice=
        self.units["system.slice/system-qbittorrent.slice/qbittorrent@bob.service"] = [0, 150 * self.MiB, 50 * self.MiB]
        self.write()
        bob = appusage.tile_unit("qbittorrent@", "bob", admin=False)
        self.live.sample([bob])
        self.t += 5
        self.units["system.slice/system-qbittorrent.slice/qbittorrent@bob.service"][0] += 500000    # 5 %
        self.write()
        self.assertEqual(self.live.sample([bob]), {bob: {"cpu": 5.0, "mem": 100 * self.MiB}})

    def test_cpu_share_and_memory_without_cache(self):
        qb, plex = "system.slice/qbittorrent@alice.service", "system.slice/plexmediaserver.service"
        first = self.live.sample([qb, plex])
        self.assertEqual(first[qb], {"cpu": None, "mem": 200 * self.MiB})     # no rate from one reading
        self.t += 5
        self.units[qb][0] += 1000000                  # 1 s of CPU in 5 s on 2 CPUs = 10 %
        self.units[plex][0] += 4000000                # 40 %
        self.write()
        self.assertEqual(self.live.sample([qb, plex, "system.slice/gone.service"]),
                         {qb: {"cpu": 10.0, "mem": 200 * self.MiB}, plex: {"cpu": 40.0, "mem": 800 * self.MiB}})

    def test_two_pollers_at_once_share_the_rate(self):
        qb = "system.slice/qbittorrent@alice.service"
        self.live.sample([qb])
        self.t += 5
        self.units[qb][0] += 1000000
        self.write()
        self.assertEqual(self.live.sample([qb])[qb]["cpu"], 10.0)
        self.t += 0.2                                  # another tab asks straight after: too short to measure
        self.assertEqual(self.live.sample([qb])[qb]["cpu"], 10.0)
        self.t += 4.8
        self.units[qb][0] += 500000                    # the next full interval is measured from the last real one
        self.write()
        self.assertEqual(self.live.sample([qb])[qb]["cpu"], 5.0)

    def test_labels(self):
        names = {"qbittorrent@": "qBittorrent", "plexmediaserver": "Plex", "sonarr@": "Sonarr"}
        users = {1000: "alice", 1001: "bob"}

        def getpwuid(uid):
            if uid not in users:
                raise KeyError(uid)
            return types.SimpleNamespace(pw_name=users[uid])
        units = ["system.slice/qbittorrent@alice.service", "system.slice/qbittorrent@bob.service",
                 "system.slice/sonarr@alice.service", "system.slice/plexmediaserver.service",
                 "user.slice/user-1000.slice", "user.slice/user-4242.slice",
                 "system.slice/docker-0123456789abcdef0123456789abcdef.scope", "system.slice/nginx.service",
                 "system.slice/emby-server.service"]                      # removed since: no profile any more
        self.assertEqual(appusage.labels(units, names, getpwuid), {
            "system.slice/qbittorrent@alice.service": "qBittorrent · alice",   # two users run it
            "system.slice/qbittorrent@bob.service": "qBittorrent · bob",
            "system.slice/sonarr@alice.service": "Sonarr",                    # only alice does
            "system.slice/plexmediaserver.service": "Plex",
            "user.slice/user-1000.slice": "alice · SSH",
            "user.slice/user-4242.slice": "user 4242 · SSH",
            "system.slice/docker-0123456789abcdef0123456789abcdef.scope": "Docker 0123456789ab",
            "system.slice/nginx.service": "nginx",
            "system.slice/emby-server.service": "emby-server"})

    def test_a_tile_reads_its_own_unit(self):
        self.assertEqual(appusage.tile_unit("qbittorrent@", "alice", admin=False), "system.slice/qbittorrent@alice.service")
        self.assertEqual(appusage.tile_unit("qbittorrent@", "admin", admin=True), "system.slice/qbittorrent@admin.service")
        self.assertEqual(appusage.tile_unit("plexmediaserver", "admin", admin=True), "system.slice/plexmediaserver.service")
        # a service shared by everyone is the admin's to see; other users see figures only for their own copies
        self.assertIsNone(appusage.tile_unit("plexmediaserver", "alice", admin=False))
        for bad in (False, None, "", "../x@", "a b", "x@"):
            self.assertIsNone(appusage.tile_unit(bad, "../root" if bad == "x@" else "alice", admin=True), bad)


class TestAppHistory(unittest.TestCase):
    NOW = 1_800_000_000 - 1_800_000_000 % 86400 + 43200        # on a minute: the hour holds 60 whole minutes
    MiB = 1024 * 1024

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.db = os.path.join(self.d, "metrics.sqlite3")
        metrics._cache.clear()

    def cfg(self):
        return {"METRICS_DB": self.db}

    def test_averages_peaks_and_everything_else(self):
        app_db(self.db, self.NOW)
        out = metrics.apps(self.cfg(), "1h", now=self.NOW)
        self.assertTrue(out["available"])
        MiB = self.MiB
        self.assertEqual(out["apps"], [
            {"unit": "system.slice/qbittorrent@alice.service", "cpu": 10.0, "cpu_peak": 12.0,
             "mem": 400 * MiB, "mem_peak": 410 * MiB},
            {"unit": "system.slice/plexmediaserver.service", "cpu": 2.0, "cpu_peak": 30.0,     # quiet half counts as 0
             "mem": 100 * MiB, "mem_peak": 200 * MiB}])
        # what the server used that no busy unit accounts for: 20 - 10 - 2 % and 1000 - 400 - 100 MiB
        self.assertEqual(out["other"], {"cpu": 8.0, "mem": 500 * MiB})
        self.assertEqual(out["total"], {"cpu": 20.0, "mem": 1000 * MiB})

    def test_the_count_and_the_sums_come_from_one_look(self):
        # the collector commits a minute between the server count and the per-app sums: they must not mix
        app_db(self.db, self.NOW, minutes=30)
        t = self.NOW - 3000                        # a minute inside the hour the fixture left empty
        db, real = self.db, metrics._connect

        class Con:
            def __init__(self, con):
                self.con = con

            def execute(self, sql, *a):
                if "GROUP BY unit" in sql:         # after the count, before the sums
                    w = sqlite3.connect(db, timeout=0)
                    try:
                        w.execute("INSERT INTO m1 (t, cpu_total, mem_used) VALUES (?, 20, 0)", (t,))
                        w.execute("INSERT INTO app_m1 VALUES (?, 'system.slice/qbittorrent@alice.service', "
                                  "1000, 1000, 0, 0)", (t,))
                        w.commit()
                    except sqlite3.OperationalError:
                        pass                       # held off until the reads are done
                    finally:
                        w.close()
                return self.con.execute(sql, *a)

            def close(self):
                self.con.close()

        metrics._connect = lambda *a, **k: Con(real(*a, **k))
        try:
            out = metrics.apps(self.cfg(), "1h", now=self.NOW)
        finally:
            metrics._connect = real
        self.assertEqual(out["apps"][0]["cpu"], 10.0)

    def test_a_long_window_the_day_of_the_update_reads_the_minutes(self):
        # updated 15 minutes ago: no hour has closed yet, so a 30-day window has only minutes since then to show
        app_db(self.db, self.NOW, since=self.NOW - 900)
        con = sqlite3.connect(self.db)
        con.execute("DELETE FROM app_m1 WHERE t < ?", (self.NOW - 900,))
        con.commit()
        con.close()
        out = metrics.apps(self.cfg(), "30d", now=self.NOW)
        self.assertEqual([(a["unit"], a["cpu"]) for a in out["apps"]][:1], [("system.slice/qbittorrent@alice.service", 10.0)])
        self.assertEqual(out["tier"], "app_m1")

    def test_a_window_reaching_back_before_app_history_began(self):
        # updated half an hour ago: the app rows cover 30 minutes, the server's history the whole hour
        app_db(self.db, self.NOW, since=self.NOW - 1800)
        con = sqlite3.connect(self.db)
        con.execute("DELETE FROM app_m1 WHERE t < ?", (self.NOW - 1800,))
        con.commit()
        con.close()
        out = metrics.apps(self.cfg(), "1h", now=self.NOW)
        qb = out["apps"][0]
        self.assertEqual((qb["unit"], qb["cpu"]), ("system.slice/qbittorrent@alice.service", 10.0))   # not 5.0
        self.assertEqual(out["since"], self.NOW - 1800)
        self.assertEqual(out["other"]["cpu"], 8.0)

    def test_long_windows_read_the_hours(self):
        now = self.NOW
        metrics_db(self.db, now, {"h1": (3600, 30 * 86400)})
        con = sqlite3.connect(self.db)
        con.execute("UPDATE h1 SET cpu_total = 20, mem_used = 1000")
        for tb in ("app_m1", "app_h1", "app_d1"):
            con.execute("CREATE TABLE {} (t INTEGER, unit TEXT, cpu REAL, cpu_max REAL, mem INTEGER, mem_max INTEGER, "
                        "PRIMARY KEY (t, unit)) WITHOUT ROWID".format(tb))
        con.execute("INSERT INTO meta VALUES ('apps_since', ?)", (str(now - 60 * 86400),))
        con.execute("INSERT INTO app_h1 SELECT t, 'system.slice/sonarr.service', 3, 50, 300, 900 FROM h1")
        con.commit()
        con.close()
        out = metrics.apps(self.cfg(), "30d", now=now)
        self.assertEqual(out["tier"], "app_h1")
        self.assertEqual(out["apps"], [{"unit": "system.slice/sonarr.service", "cpu": 3.0, "cpu_peak": 50.0,
                                        "mem": 300, "mem_peak": 900}])
        self.assertEqual(out["other"], {"cpu": 17.0, "mem": 700})

    def test_before_box_update(self):
        metrics_db(self.db, self.NOW, {"m1": (60, 3600)})           # a collector from before per-app history
        out = metrics.apps(self.cfg(), "24h", now=self.NOW)
        self.assertEqual((out["available"], out["reason"]), (False, "no_apps"))
        self.assertIn("box update", out["message"])
        self.assertEqual(metrics.apps({"METRICS_DB": self.db + ".gone"}, "24h", now=self.NOW)["reason"], "missing")
        self.assertEqual(metrics.apps(self.cfg(), "forever", now=self.NOW)[1], 400)


class TestMetrics(unittest.TestCase):
    NOW = 1_800_000_000 - 1_800_000_000 % 86400 + 43210

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.db = os.path.join(self.d, "metrics.sqlite3")
        metrics._cache.clear()

    def cfg(self):
        return {"METRICS_DB": self.db}

    def test_ranges(self):
        self.assertEqual([metrics.parse_range(r) for r in ("5m", "15m", "1h", "6h", "24h", "7d", "30d")],
                         [300, 900, 3600, 21600, 86400, 604800, 2592000])
        self.assertEqual(metrics.parse_range("90m"), 5400)              # zoom halves / doubles freely
        self.assertEqual(metrics.parse_range("2h"), 7200)
        for bad in ("", None, "0m", "30s", "999d", "1y", "-5m", "5 m", "1e3s", "../x", "x" * 50,
                    "\u00b2m", "\u0661\u0665m", "\uff11h"):           # superscript, Arabic-Indic, full-width digits
            self.assertIsNone(metrics.parse_range(bad), bad)

    def test_series(self):
        self.assertEqual(metrics.parse_series("net,cpu,nope"), ["cpu", "net"])
        self.assertEqual(metrics.parse_series(""), list(metrics.SERIES))
        self.assertEqual(metrics.parse_series("nope"), list(metrics.SERIES))

    def test_tier_per_range(self):
        now = self.NOW

        def tier(r, started=None):
            span = metrics.parse_range(r)
            return metrics.pick_tier(span, now - span, now, now, started=started)
        self.assertEqual([tier(r) for r in ("5m", "15m", "1h", "6h", "24h", "7d", "30d")],
                         ["raw", "raw", "raw", "m1", "m1", "m1", "h1"])
        self.assertEqual(tier("90d"), "h1")
        self.assertEqual(tier("365d"), "h1")                             # the chart's 1 y
        self.assertEqual(tier("400d"), "h1")
        # only the part the collector has been running for counts: 30 days of a two-hour-old install
        self.assertEqual(tier("30d", started=now - 7200), "m1")

    def test_tier_follows_retention(self):
        now = self.NOW
        # an hour three days ago: raw samples are kept 48 h, so minute buckets
        self.assertEqual(metrics.pick_tier(3600, now - 3 * 86400 - 3600, now - 3 * 86400, now), "m1")
        # a day 40 days ago: minute buckets are kept 30 days
        self.assertEqual(metrics.pick_tier(86400, now - 41 * 86400, now - 40 * 86400, now), "h1")
        self.assertEqual(metrics.pick_tier(86400, now - 500 * 86400, now - 499 * 86400, now), "d1")

    def test_bucket_width(self):
        self.assertEqual(metrics.bucket_width(3600, 5), 5)              # 720 raw samples: as they are
        self.assertEqual(metrics.bucket_width(86400, 60), 120)
        self.assertEqual(metrics.bucket_width(604800, 60), 900)
        self.assertEqual(metrics.bucket_width(2592000, 3600), 3600)
        for span, step in ((300, 5), (86400, 60), (604800, 60), (2592000, 3600), (400 * 86400, 3600)):
            w = metrics.bucket_width(span, step)
            self.assertEqual(w % step, 0)
            self.assertLessEqual(span / w, metrics.MAX_POINTS)

    def test_downsample_keeps_spikes(self):
        rows = [(t, 10.0, 10.0 if t != 1030 else 95.0) for t in range(1000, 1120, 5)]
        ts, out = metrics.downsample(rows, ["cpu_total", "cpu_total_max"], 60, peaks=["cpu_total_max"])
        self.assertEqual(ts, [960, 1020, 1080])                          # aligned to the clock, not the first row
        self.assertEqual(out["cpu_total"], [10.0, 10.0, 10.0])
        self.assertEqual(out["cpu_total_max"], [10.0, 95.0, 10.0])        # the 5-second spike survives as the peak

    def test_downsample_mean_and_gaps(self):
        rows = [(0, 1.0, None), (5, 3.0, None), (600, None, 4.0)]
        ts, out = metrics.downsample(rows, ["a", "b"], 60)
        self.assertEqual(ts, [0, 600])                                     # empty buckets are left out
        self.assertEqual(out["a"], [2.0, None])
        self.assertEqual(out["b"], [None, 4.0])
        self.assertEqual(metrics.downsample([], ["a"], 60), ([], {"a": []}))

    def test_window(self):
        self.assertEqual(metrics.window(3600, None, 10000), (6400, 10000, True))
        self.assertEqual(metrics.window(3600, "5000", 10000), (1400, 5000, False))
        self.assertEqual(metrics.window(3600, "99999", 10000), (6400, 10000, True))   # the future is now
        self.assertEqual(metrics.window(3600, "junk", 10000), (6400, 10000, True))
        for huge in ("inf", "-inf", "nan", "1e309"):                           # no OverflowError, no 500
            self.assertEqual(metrics.window(3600, huge, 10000), (6400, 10000, True), huge)

    def test_missing_db(self):
        out = metrics.get(self.cfg(), "1h", now=self.NOW)
        self.assertFalse(out["available"])
        self.assertEqual(out["reason"], "missing")
        self.assertIn("box update", out["message"])

    def test_bad_range_is_400(self):
        for bad in ("forever", "\u00b2m"):
            body, status = metrics.get(self.cfg(), bad, now=self.NOW)
            self.assertEqual(status, 400, bad)

    def test_not_a_database(self):
        with open(self.db, "w") as f:
            f.write("garbage" * 100)
        out = metrics.get(self.cfg(), "1h", now=self.NOW)
        self.assertFalse(out["available"])
        self.assertEqual(out["reason"], "unreadable")

    def test_empty_database(self):
        metrics_db(self.db, self.NOW)
        out = metrics.get(self.cfg(), "1h", now=self.NOW)
        self.assertTrue(out["available"])
        self.assertTrue(out["empty"])
        self.assertEqual(out["t"], [])
        self.assertIn("hasn't written", out["message"])

    def test_every_range_stays_within_budget(self):
        now = self.NOW
        metrics_db(self.db, now, {"raw": (5, 48 * 3600), "m1": (60, 30 * 86400), "h1": (3600, 60 * 86400)})
        for r in ("5m", "15m", "1h", "6h", "24h", "7d", "30d"):
            out = metrics.get(self.cfg(), r, "cpu,net", now=now)
            self.assertTrue(out["available"], r)
            n = len(out["t"])
            self.assertGreater(n, 10, r)
            self.assertLessEqual(n, metrics.MAX_POINTS + 2, r)
            self.assertEqual(sorted(out["data"]), sorted(metrics.SERIES["cpu"] + metrics.SERIES["net"]))
            self.assertTrue(all(len(v) == n for v in out["data"].values()), r)
            self.assertGreaterEqual(out["t"][0], out["start"] - out["step"])
            self.assertLessEqual(out["t"][-1], out["end"])
        out = metrics.get(self.cfg(), "7d", "cpu", now=now)
        self.assertEqual((out["tier"], out["step"]), ("m1", 900))
        self.assertEqual(max(out["data"]["cpu_total_max"]), 50.0)           # peaks kept through downsampling
        self.assertLess(max(out["data"]["cpu_total"]), 23)
        self.assertEqual(out["meta"]["iface"], "eth0")
        self.assertEqual(out["meta"]["ncpu"], 8)

    def test_older_collector_without_a_column(self):
        cols = [c for c in M_COLS if c not in ("cpu_steal", "net_rx_max")]
        metrics_db(self.db, self.NOW, {"raw": (5, 3600)}, cols=cols)
        out = metrics.get(self.cfg(), "15m", "cpu,net", now=self.NOW)
        self.assertTrue(all(v is None for v in out["data"]["cpu_steal"]))
        self.assertEqual(out["data"]["net_rx_max"][-1], 1000.0)             # falls back to the mean column

    def test_shifted_window_and_cache(self):
        now = self.NOW
        metrics_db(self.db, now, {"raw": (5, 48 * 3600), "m1": (60, 30 * 86400)})
        out = metrics.get(self.cfg(), "1h", "cpu", end_arg=now - 3 * 86400, now=now)
        self.assertFalse(out["live"])
        self.assertEqual(out["tier"], "m1")
        self.assertEqual(out["end"], now - 3 * 86400)
        live = metrics.get(self.cfg(), "1h", "cpu", now=now)
        self.assertIs(metrics.get(self.cfg(), "1h", "cpu", now=now), live)    # cached for a few seconds

    def test_locked_database(self):
        now = self.NOW
        metrics_db(self.db, now, {"raw": (5, 3600)})
        first = metrics.get(self.cfg(), "15m", "cpu", now=now)
        self.assertTrue(first["available"])
        w = sqlite3.connect(self.db, timeout=0)
        w.execute("BEGIN EXCLUSIVE")                                        # the collector mid-write
        try:
            with mock.patch.object(metrics, "_connect", lambda p, timeout=1.0: sqlite3.connect(
                    "file:{}?mode=ro".format(p), uri=True, timeout=0.05)), mock.patch.object(metrics.time, "sleep"):
                for k in list(metrics._cache):                              # the cached answer has expired
                    metrics._cache[k] = (0, metrics._cache[k][1])
                stale = metrics.get(self.cfg(), "15m", "cpu", now=now)
                self.assertTrue(stale["stale"])                             # serves what it had
                self.assertEqual(stale["t"], first["t"])
                metrics._cache.clear()
                busy = metrics.get(self.cfg(), "15m", "cpu", now=now)
                self.assertFalse(busy["available"])
                self.assertEqual(busy["reason"], "busy")
        finally:
            w.rollback()
            w.close()
        self.assertTrue(metrics.get(self.cfg(), "15m", "cpu", now=now)["available"])

    def test_locked_database_never_serves_another_window(self):
        now = self.NOW
        metrics_db(self.db, now, {"raw": (5, 3600)})
        past = metrics.get(self.cfg(), "15m", "cpu", end_arg=now - 600, now=now)
        self.assertFalse(past["live"])
        w = sqlite3.connect(self.db, timeout=0)
        w.execute("BEGIN EXCLUSIVE")
        try:
            with mock.patch.object(metrics, "_connect", lambda p, timeout=1.0: sqlite3.connect(
                    "file:{}?mode=ro".format(p), uri=True, timeout=0.05)), mock.patch.object(metrics.time, "sleep"):
                live = metrics.get(self.cfg(), "15m", "cpu", now=now)
                self.assertFalse(live["available"])                         # not the earlier window, marked stale
                self.assertEqual(live["reason"], "busy")
                self.assertTrue(live["live"])
        finally:
            w.rollback()
            w.close()

    def test_read_only(self):
        now = self.NOW
        metrics_db(self.db, now, {"raw": (5, 3600)})
        before = os.stat(self.db).st_mtime_ns
        metrics.get(self.cfg(), "1h", now=now)
        self.assertEqual(os.stat(self.db).st_mtime_ns, before)
        self.assertEqual(sorted(os.listdir(self.d)), ["metrics.sqlite3"])  # no -journal / -wal / -shm left behind

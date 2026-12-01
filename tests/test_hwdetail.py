"""Hardware Health and Software RAID (core/hwdetail.py) against fake /sys and /proc trees.

    python -m unittest tests.test_hwdetail -v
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
import core.hardware as hw  # noqa: E402
import core.hwdetail as hd  # noqa: E402
import core.prefs as prefs  # noqa: E402
import core.temps as temps  # noqa: E402

CPUINFO = """processor\t: 0
vendor_id\t: GenuineIntel
cpu family\t: 6
model\t\t: 183
model name\t: 13th Gen Intel(R) Core(TM)  i9-13900K
stepping\t: 1
microcode\t: 0x12f
physical id\t: 0
core id\t\t: 0
flags\t\t: fpu vme de pse

processor\t: 1
vendor_id\t: GenuineIntel
model name\t: 13th Gen Intel(R) Core(TM)  i9-13900K
microcode\t: 0x12f
physical id\t: 0
core id\t\t: 0
flags\t\t: fpu vme de pse

processor\t: 2
model name\t: 13th Gen Intel(R) Core(TM)  i9-13900K
physical id\t: 0
core id\t\t: 1
flags\t\t: fpu vme de pse

processor\t: 3
model name\t: 13th Gen Intel(R) Core(TM)  i9-13900K
physical id\t: 0
core id\t\t: 1
flags\t\t: fpu vme de pse
"""

MDSTAT = """Personalities : [raid1] [raid6] [raid5] [raid4]
md1 : active raid5 sdc2[4] sdd2[3] sdb2[1] sda2[0]
      5860270080 blocks super 1.2 level 5, 512k chunk, algorithm 2 [4/3] [UU_U]
      [===========>.........]  recovery = 56.2% (1097728000/1953423360) finish=85.0min speed=156353K/sec
      bitmap: 0/15 pages [0KB], 65536KB chunk

md0 : active raid1 sdb1[1] sda1[0]
      1953382464 blocks super 1.2 [2/2] [UU]

unused devices: <none>
"""

ZPOOL = """  pool: tank
 state: DEGRADED
status: One or more devices is currently being resilvered.
action: Wait for the resilver to complete.
  scan: resilver in progress since Sun Dec  1 10:00:00 2026
\t1.23T scanned at 512M/s, 800G issued at 300M/s, 2.00T total
\t400G resilvered, 40.00% done, 01:10:00 to go
config:

\tNAME            STATE     READ WRITE CKSUM
\ttank            DEGRADED     0     0     0
\t  raidz1-0      DEGRADED     0     0     0
\t    /dev/sde1   ONLINE       0     0     0
\t    replacing-1 DEGRADED     0     0     0
\t      /dev/sdf1 UNAVAIL      3   120     0
\t      /dev/sdh1 ONLINE       0     0     0  (resilvering)
\t    /dev/sdg1   ONLINE       0     0     2
\tspares
\t  /dev/sdi1     AVAIL

errors: No known data errors
"""


class Tree(unittest.TestCase):
    """A temporary root with helpers to write files into it."""

    def setUp(self):
        self.root = tempfile.mkdtemp()
        hd._cache.clear()
        hd._static.clear()

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def w(self, path, text):
        full = self.root + path
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w") as f:
            f.write(text)
        return full


# ----------------------------------------------------------------------------- parsers
class Parsers(unittest.TestCase):
    def test_cpuinfo(self):
        c = hd.parse_cpuinfo(CPUINFO)
        self.assertEqual(c["model"], "13th Gen Intel(R) Core(TM) i9-13900K")      # spaces squeezed
        self.assertEqual((c["threads"], c["cores"], c["sockets"]), (4, 2, 1))
        self.assertEqual(c["microcode"], "0x12f")
        self.assertFalse(c["hypervisor"])
        self.assertTrue(hd.parse_cpuinfo(CPUINFO.replace("fpu vme", "fpu hypervisor vme"))["hypervisor"])
        self.assertEqual(hd.parse_cpuinfo("")["threads"], 0)

    def test_cpu_list(self):
        self.assertEqual(hd.parse_cpu_list("0-3,6,8-9\n"), [0, 1, 2, 3, 6, 8, 9])
        self.assertEqual(hd.parse_cpu_list(""), [])
        self.assertEqual(hd.parse_cpu_list("3-1"), [])
        self.assertEqual(hd.parse_cpu_list("x"), [])

    def test_vulnerability_verdicts(self):
        c = hd.classify_vuln
        self.assertEqual(c("Not affected"), "unaffected")
        self.assertEqual(c("Mitigation: PTI"), "mitigated")
        self.assertEqual(c("KVM: Mitigation: VMX disabled"), "mitigated")
        self.assertEqual(c("Vulnerable: Clear CPU buffers attempted, no microcode; SMT vulnerable"), "vulnerable")
        self.assertEqual(c("Processor vulnerable"), "vulnerable")
        self.assertEqual(c("Unknown: Dependent on hypervisor status"), "unknown")
        self.assertEqual(c(""), "unknown")

    def test_meminfo(self):
        m = hd.parse_meminfo("MemTotal:       16000000 kB\nHardwareCorrupted:     8 kB\nHugePages_Total:       0\n")
        self.assertEqual(m["MemTotal"], 16000000 * 1024)
        self.assertEqual(m["HardwareCorrupted"], 8192)
        self.assertEqual(m["HugePages_Total"], 0)

    def test_detect_virt(self):
        d = hd.detect_virt
        self.assertEqual(d("none\n", True, "QEMU"), ("bare-metal", None, "none"))     # systemd-detect-virt wins
        self.assertEqual(d("kvm\n", False, None), ("vm", "KVM", "kvm"))
        self.assertEqual(d("lxc\n", False, None)[0], "container")
        self.assertEqual(d(None, False, None, container_hint="docker"), ("container", "Docker", "docker"))
        self.assertEqual(d(None, False, "QEMU Standard PC (Q35 + ICH9, 2009)"), ("vm", "QEMU", "qemu"))
        self.assertEqual(d(None, False, "Microsoft Corporation Virtual Machine"), ("vm", "Hyper-V", "microsoft"))
        self.assertEqual(d(None, True, "ASUS ROG STRIX")[0], "vm")                    # only the cpuinfo flag
        self.assertEqual(d(None, False, "ASUS ROG STRIX"), ("bare-metal", None, "none"))
        self.assertEqual(d(None, False, None)[0], "unknown")

    def test_profiles(self):
        out = "  performance:\n    Driver: intel_pstate\n\n* balanced:\n    Driver: intel_pstate\n\n  power-saver:\n"
        self.assertEqual(hd.parse_profiles(out), {"current": "balanced", "available": ["performance", "balanced", "power-saver"]})
        self.assertIsNone(hd.parse_profiles(""))

    def test_md_state(self):
        self.assertEqual(hd.md_state("raid1", 2, 2, False, False), "healthy")
        self.assertEqual(hd.md_state("raid1", 2, 1, False, False), "critical")     # one copy left
        self.assertEqual(hd.md_state("raid1", 3, 2, False, False), "degraded")     # still mirrored
        self.assertEqual(hd.md_state("raid5", 4, 3, False, False), "critical")
        self.assertEqual(hd.md_state("raid5", 4, 2, False, False), "failed")
        self.assertEqual(hd.md_state("raid6", 6, 5, False, False), "degraded")
        self.assertEqual(hd.md_state("raid6", 6, 4, False, False), "critical")
        self.assertEqual(hd.md_state("raid0", 2, 2, False, True), "failed")       # inactive

    def test_zpool_status(self):
        p = hd.parse_zpool_status(ZPOOL)["tank"]
        self.assertEqual(p["state"], "DEGRADED")
        self.assertEqual(p["progress"], {"pct": 40.0, "eta": 4200, "speed": 300 * 1024 ** 2, "action": "resilver"})
        names = [(d["name"], d["state"], d["vdev"], d["parent"]) for d in p["devices"]]
        self.assertEqual(names, [("/dev/sde1", "ONLINE", "raidz1-0", "raidz1-0"),
                                 ("/dev/sdf1", "UNAVAIL", "raidz1-0", "replacing-1"),
                                 ("/dev/sdh1", "ONLINE", "raidz1-0", "replacing-1"),
                                 ("/dev/sdg1", "ONLINE", "raidz1-0", "raidz1-0"),
                                 ("/dev/sdi1", "AVAIL", "spares", "spares")])
        self.assertTrue(p["devices"][2]["resilvering"])
        self.assertEqual(p["errors"], "No known data errors")
        done = hd.parse_zpool_status("  pool: a\n state: ONLINE\n  scan: scrub repaired 0B in 00:10:00 with 0 errors on Sun\n")
        self.assertIsNone(done["a"]["progress"])

    def test_zfs_arrays(self):
        pools = [{"name": "tank", "size": 4 * 2 ** 40, "alloc": 2 ** 40, "free": 3 * 2 ** 40, "health": "DEGRADED", "frag": 3, "cap": 25}]
        drives = {"sdf": {"name": "sdf", "smart": True, "healthy": False, "temp": 41, "realloc": 8}}
        a = hd.zfs_arrays(pools, ZPOOL, drives)[0]
        self.assertEqual((a["state"], a["activity"], a["level"]), ("degraded", "rebuilding", "raidz1"))
        self.assertEqual((a["want"], a["have"]), (3, 2))       # the replacing pair is one position, spares none
        st = {m["dev"]: m["state"] for m in a["members"]}
        self.assertEqual(st, {"sde1": "active", "sdf1": "faulty", "sdh1": "rebuilding", "sdg1": "active", "sdi1": "spare"})
        bad = [m for m in a["members"] if m["dev"] == "sdf1"][0]
        self.assertEqual(bad["drive"]["bad_sectors"], 8)
        self.assertEqual(bad["errors"], 2)                     # read and write errors


# ----------------------------------------------------------------------------- readers on a fake tree
class Platform(Tree):
    def test_dmi_and_virt(self):
        for k, v in {"sys_vendor": "ASUSTeK COMPUTER INC.", "product_name": "System Product Name",
                     "product_family": "Desktop", "chassis_type": "3", "board_vendor": "ASUSTeK COMPUTER INC.",
                     "board_name": "ROG STRIX Z790-E GAMING WIFI", "board_version": "Rev 1.xx",
                     "bios_vendor": "American Megatrends Inc.", "bios_version": "1801", "bios_date": "07/15/2024",
                     "bios_release": "5.35"}.items():
            self.w("/sys/class/dmi/id/" + k, v + "\n")
        self.w("/proc/cpuinfo", CPUINFO)
        self.w("/detect-virt", "none\n")
        p = hd.platform_info(self.root)
        self.assertEqual(p["type"], "bare-metal")
        self.assertIsNone(p["product"])                       # SMBIOS placeholder dropped
        self.assertEqual(p["chassis"], "Desktop")
        self.assertEqual((p["board"], p["board_rev"], p["bios_release"]), ("ROG STRIX Z790-E GAMING WIFI", "Rev 1.xx", "5.35"))
        self.assertEqual((p["vendor"], p["bios_vendor"]), ("ASUSTeK", "American Megatrends"))

    def test_vm_without_detect_virt(self):
        self.w("/sys/class/dmi/id/sys_vendor", "QEMU\n")
        self.w("/sys/class/dmi/id/product_name", "Standard PC (Q35 + ICH9, 2009)\n")
        self.w("/proc/cpuinfo", CPUINFO.replace("fpu vme", "fpu hypervisor vme"))
        p = hd.platform_info(self.root)
        self.assertEqual((p["type"], p["hypervisor"]), ("vm", "QEMU"))


class Cpu(Tree):
    def cpus(self, n=4, throttle=None):
        self.w("/sys/devices/system/cpu/online", "0-{}\n".format(n - 2))
        self.w("/sys/devices/system/cpu/present", "0-{}\n".format(n - 1))
        for i in range(n):
            b = "/sys/devices/system/cpu/cpu{}".format(i)
            self.w(b + "/topology/physical_package_id", "0")
            self.w(b + "/topology/core_id", str(i // 2))           # hyper-thread pairs share a core
            if throttle:
                self.w(b + "/thermal_throttle/core_throttle_count", str(throttle[0][i // 2]))
                self.w(b + "/thermal_throttle/package_throttle_count", str(throttle[1]))

    def test_online_and_governor(self):
        self.cpus()
        on = hd.cpu_online(self.root)
        self.assertEqual((on["online"], on["present"], on["offline"]), (3, 4, [3]))
        self.assertIsNone(hd.governor_info(self.root))            # no cpufreq: a VPS
        base = "/sys/devices/system/cpu/cpu0/cpufreq/"
        self.w(base + "scaling_available_governors", "performance powersave\n")
        self.w(base + "scaling_governor", "powersave\n")
        self.w(base + "scaling_driver", "intel_pstate\n")
        self.w("/sys/devices/system/cpu/intel_pstate/no_turbo", "0\n")
        g = hd.governor_info(self.root)
        self.assertEqual((g["current"], g["available"], g["driver"], g["turbo"]), ("powersave", ["performance", "powersave"], "intel_pstate", True))

    def test_throttle_counts_dedupe_hyperthreads(self):
        self.assertIsNone(hd.throttle_counts(self.root))           # no counters (AMD, VMs)
        self.cpus(throttle=([5, 1], 2))
        self.assertEqual(hd.throttle_counts(self.root), (6, 2))   # 2 cores x 2 threads, package once

    def test_throttle_window(self):
        t = hd.Throttle()
        t0 = 1000000
        t.record(t0, (10, 0), "boot")
        s = t.summary(t0, (10, 0))
        self.assertEqual((s["recent_core"], s["covered"], s["active"]), (0, 0, False))
        for i in range(1, 21):                                     # a sample a minute for 20 minutes
            t.record(t0 + 60 * i, (10 + (6 if i == 18 else 0), 0) if i < 18 else (16, 0), "boot")
        now = t0 + 20 * 60
        s = t.summary(now, (16, 0))
        self.assertEqual(s["recent_core"], 6)                      # the rise happened inside the last 15 min
        self.assertEqual(s["covered"], 15 * 60)
        self.assertTrue(s["active"])                               # 2 minutes ago
        s = t.summary(now + 10 * 60, (16, 0))
        self.assertFalse(s["active"])
        t.record(now + 60, (1, 0), "boot2")                        # reboot: counters start over
        self.assertEqual(t.summary(now + 60, (1, 0))["recent_core"], 0)
        self.assertEqual(t.summary(now, None), {"available": False})

    def test_fans(self):
        self.w("/hw/hwmon2/name", "nct6798\n")
        self.w("/hw/hwmon2/fan1_input", "935\n")
        self.w("/hw/hwmon2/fan1_label", "Chassis Fan 1\n")
        self.w("/hw/hwmon2/fan2_input", "1182\n")
        self.w("/hw/hwmon2/fan3_input", "0\n")
        f = hd.fans(self.root + "/hw")
        self.assertEqual([(x["label"], x["rpm"]) for x in f["fans"]], [("Chassis Fan 1", 935), ("Fan 2", 1182)])
        self.assertEqual(f["stopped"], 1)

    def test_vulnerabilities(self):
        base = "/sys/devices/system/cpu/vulnerabilities/"
        self.w(base + "meltdown", "Not affected\n")
        self.w(base + "spectre_v2", "Mitigation: Enhanced IBRS; BHI: Vulnerable\n")
        self.w(base + "mds", "Vulnerable: Clear CPU buffers attempted, no microcode\n")
        v = hd.vulnerabilities(self.root)
        self.assertEqual(v["counts"], {"mitigated": 1, "vulnerable": 1, "unknown": 0, "unaffected": 1})
        self.assertEqual(v["list"][0]["name"], "mds")             # worst first
        self.assertTrue(v["list"][1]["partial"])

    def test_crash_dumps(self):
        self.assertEqual(hd.crash_dumps(self.root)["kernel"], 0)       # no folder: nothing saved
        os.makedirs(self.root + "/var/crash/202607031200")
        self.w("/var/crash/202607031200/dmesg.202607031200", "x")
        self.w("/var/crash/_usr_bin_python3.1000.crash", "x")
        self.w("/var/crash/kexec_cmd", "x")
        c = hd.crash_dumps(self.root)
        self.assertEqual((c["readable"], c["kernel"], c["apps"]), (True, 1, 1))
        self.assertIsInstance(c["newest"], int)


class Memory(Tree):
    def test_edac(self):
        self.assertFalse(hd.edac(self.root)["available"])
        mc = "/sys/devices/system/edac/mc/mc0/"
        self.w(mc + "ce_count", "3\n")
        self.w(mc + "ue_count", "0\n")
        self.w(mc + "mc_name", "Skylake Socket#0 IMC#0\n")
        self.w(mc + "dimm0/size", "16384\n")
        self.w(mc + "dimm0/dimm_label", "CPU_SrcID#0_MC#0_Chan#0_DIMM#0\n")
        self.w(mc + "dimm0/dimm_edac_mode", "SECDED\n")
        self.w(mc + "dimm0/dimm_ce_count", "3\n")
        e = hd.edac(self.root)
        self.assertEqual((e["ce"], e["ue"], e["modes"]), (3, 0, ["SECDED"]))
        self.assertEqual(e["dimms"][0]["ce"], 3)

    def test_memory_info_and_modules(self):
        self.w("/proc/meminfo", "MemTotal: 65000000 kB\nMemAvailable: 30000000 kB\nCached: 2000000 kB\nBuffers: 100000 kB\n"
                                "Shmem: 100000 kB\nDirty: 1000 kB\nHardwareCorrupted: 0 kB\n")
        m = hd.memory_info(self.root)
        self.assertIsNone(m["modules"])                            # host collector hasn't run
        self.assertEqual(m["corrupted"], 0)
        self.assertEqual(m["cache"], 2100000 * 1024)
        self.w("/var/lib/swizzin/hostinfo.json", json.dumps({"updated": 1, "memory": [
            {"size": 34359738368, "type": "DDR5", "speed": "5600 MT/s", "manufacturer": "Kingston", "part": "KF556C40-32", "slot": "DIMM_A2"},
            {"size": 34359738368, "type": "DDR5", "speed": "5600 MT/s", "manufacturer": "0198", "part": "KF556C40-32", "slot": "DIMM_B2"},
            "junk"]}))
        m = hd.memory_info(self.root)
        self.assertEqual(len(m["modules"]), 2)
        self.assertEqual(m["installed"], 64 * 2 ** 30)
        self.assertEqual(m["modules"][1]["manufacturer"], "Kingston")   # JEDEC code named

    def test_dimm_temps_from_sensors(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        now = int(time.time())
        with open(os.path.join(d, "current.json"), "w") as f:
            json.dump({"t": now, "sensors": [{"id": "hwmon:jc42-0", "group": "ram", "label": "DIMM 1", "c": 41.0, "limit": 85},
                                             {"id": "hwmon:x", "group": "cpu", "label": "CPU", "c": 99.0, "limit": 95}]}, f)
        with mock.patch.object(temps, "BASE", d):
            self.assertEqual([(x["label"], x["c"]) for x in hd.dimm_temps(now)], [("DIMM 1", 41.0)])
            self.assertEqual([x["label"] for x in hd.hot_sensors(now)], ["CPU"])
            self.assertEqual(hd.dimm_temps(now + 3600), [])        # collector stopped: no stale numbers


class Notices(unittest.TestCase):
    def test_generated(self):
        cpu = {"throttle": {"active": True, "recent_core": 6, "recent_package": 0, "window": 900, "covered": 900},
               "vulns": {"list": [{"name": "mds", "state": "vulnerable"}, {"name": "l1tf", "state": "mitigated"}]},
               "crash": {"kernel": 1, "pstore": 0, "newest": 1780000000},
               "temps": {"package": 50, "high": 100}, "online": {"offline": []}}
        mem = {"ecc": {"ce": 2, "ue": 1}, "corrupted": 4096}
        n = hd.notices(cpu, mem, [{"id": "ipmi:Inlet Temp", "label": "Inlet Temp", "c": 44.0, "limit": 42}])
        ids = [x["id"] for x in n]
        self.assertEqual(ids[:3], ["ecc-ue:1", "mem-corrupted", "hot:ipmi:inlet-temp"])   # critical first
        self.assertIn("throttle", ids)
        self.assertIn("vuln:mds", ids)
        self.assertIn("crash:1780000000", ids)
        self.assertIn("6 events in the last 15 min", [x for x in n if x["id"] == "throttle"][0]["detail"])
        for i in ids:                                              # every id can be stored in prefs
            self.assertTrue(prefs.LISTS["hw_hidden"][0].match(i), i)
        self.assertEqual(hd.notices({}, {}, []), [])


# ----------------------------------------------------------------------------- RAID on a fake tree
class Raid(Tree):
    def test_md_rebuild_joined_with_drives(self):
        mdstat = self.w("/proc/mdstat", MDSTAT)
        self.w("/proc/self/mounts", "/dev/md0 /boot ext4 rw 0 0\n/dev/mapper/vg-home /home\\040dir ext4 rw 0 0\n")
        self.w("/sys/block/md1/holders/dm-0/dm/name", "vg-home\n")
        self.w("/sys/block/md1/md/array_state", "clean\n")
        self.w("/sys/block/md1/md/sync_action", "recover\n")
        for dev, st, rec in (("sda2", "in_sync", "none"), ("sdb2", "in_sync", "none"), ("sdc2", "spare", "123456"),
                             ("sdd2", "in_sync", "none")):
            self.w("/sys/block/md1/md/dev-{}/state".format(dev), st + "\n")
            self.w("/sys/block/md1/md/dev-{}/recovery_start".format(dev), rec + "\n")
        drives = {"sdb": {"name": "sdb", "smart": True, "healthy": True, "temp": 40, "power_on_hours": 10500, "realloc": 2, "pending": 0},
                  "sda": {"name": "sda", "smart": True, "healthy": True, "temp": 37}}
        with mock.patch.object(hw, "MDSTAT", mdstat):
            arrays = hd.md_arrays(self.root, hw.mdraid(), drives)
        md1, md0 = arrays
        self.assertEqual((md1["level"], md1["state"], md1["activity"]), ("raid5", "critical", "rebuilding"))
        self.assertEqual((md1["want"], md1["have"], md1["missing_slots"]), (4, 3, []))   # sdc2 is filling slot 2
        self.assertEqual(md1["progress"], {"action": "recovery", "pct": 56.2, "eta": 5100.0, "speed": 156353 * 1024})
        self.assertEqual({m["dev"]: m["state"] for m in md1["members"]}, {"sda2": "active", "sdb2": "active", "sdc2": "rebuilding", "sdd2": "active"})
        sdb = [m for m in md1["members"] if m["dev"] == "sdb2"][0]
        self.assertEqual((sdb["disk"], sdb["drive"]["bad_sectors"], sdb["drive"]["temp"]), ("sdb", 2, 40))
        self.assertIsNone([m for m in md1["members"] if m["dev"] == "sdc2"][0]["drive"])   # no SMART file
        self.assertEqual(md1["mounts"], ["/home dir"])                # LVM on the array, escapes decoded
        self.assertEqual((md0["state"], md0["activity"], md0["mounts"]), ("healthy", "active", ["/boot"]))

    def test_md_degraded_lists_the_empty_slot(self):
        mdstat = self.w("/proc/mdstat", "md2 : active raid1 sdb3[1](F) sda3[0]\n      1000 blocks super 1.2 [2/1] [U_]\n")
        with mock.patch.object(hw, "MDSTAT", mdstat):
            a = hd.md_arrays(self.root, hw.mdraid(), {})[0]
        self.assertEqual((a["state"], a["activity"], a["missing_slots"]), ("critical", "active", [1]))
        self.assertEqual([m["state"] for m in a["members"]], ["active", "faulty"])

    def test_md_rebuild_without_sysfs(self):
        mdstat = self.w("/proc/mdstat", MDSTAT)
        with mock.patch.object(hw, "MDSTAT", mdstat):
            md1 = hd.md_arrays(self.root, hw.mdraid(), {})[0]
        self.assertEqual([m["state"] for m in md1["members"]], ["active", "active", "active", "rebuilding"])  # sdc2[4]


# ----------------------------------------------------------------------------- actions (panel-power)
class Actions(Tree):
    def fake(self, code, out="", err=""):
        p = os.path.join(self.root, "fake-power")
        self.w("/out", out)
        self.w("/err", err + "\n")
        with open(p, "w") as f:
            f.write('#!/bin/sh\necho "$@" > {0}/args\ncat {0}/out\ncat {0}/err >&2\nexit {1}\n'.format(self.root, code))
        os.chmod(p, os.stat(p).st_mode | stat.S_IEXEC)
        return {"POWER_CMD": [p]}

    def args(self):
        with open(self.root + "/args") as f:
            return f.read().split()

    def test_drop_caches(self):
        body, code = hd.action(self.fake(0, "1073741824"), "drop-caches")
        self.assertEqual((code, body["ok"], body["freed"]), (200, True, 1073741824))
        self.assertIn("1.0 GiB freed", body["message"])
        self.assertEqual(self.args(), ["drop-caches"])

    def test_sudo_not_set_up(self):
        body, _ = hd.action(self.fake(1, "", "sudo: a password is required"), "drop-caches")
        self.assertEqual((body["ok"], body.get("setup")), (False, True))
        self.assertIn("box update", body["message"])

    def test_exit_codes(self):
        body, _ = hd.action(self.fake(3, "", "panel-power: the page cache can't be dropped here"), "drop-caches")
        self.assertEqual((body["unavailable"], body["message"]), (True, "the page cache can't be dropped here"))
        body, _ = hd.action(self.fake(4, "", "panel-power: busy"), "drop-caches")
        self.assertTrue(body["busy"])
        body, _ = hd.action(self.fake(1, "", "panel-power: couldn't drop the page cache: EPERM"), "drop-caches")
        self.assertEqual(body["message"], "couldn't drop the page cache: EPERM")

    def test_governor_checked_before_sudo(self):
        cfg = self.fake(0, json.dumps({"current": "performance", "available": ["performance", "powersave"], "driver": "x"}))
        with mock.patch.object(hd, "ROOT", self.root):
            body, _ = hd.action(cfg, "governor", "performance")
            self.assertTrue(body["unavailable"])                 # no cpufreq here: hidden, helper not run
            self.assertFalse(os.path.exists(self.root + "/args"))
            self.w("/sys/devices/system/cpu/cpu0/cpufreq/scaling_available_governors", "performance powersave\n")
            body, code = hd.action(cfg, "governor", "ondemand; reboot")
            self.assertEqual((code, body["ok"]), (400, False))
            body, code = hd.action(cfg, "governor", "performance")
            self.assertEqual((code, body["ok"], body["state"]["current"]), (200, True, "performance"))
            self.assertEqual(self.args(), ["governor", "performance"])
            body, code = hd.action(cfg, "reboot")
            self.assertEqual(code, 400)


class Prefs(unittest.TestCase):
    def test_hidden_list(self):
        c = prefs.clean({"hw_hidden": ["throttle", "crash:123", "../x", 5, "throttle", "A"], "sky": "day"})
        self.assertEqual(c, {"hw_hidden": ["throttle", "crash:123"], "sky": "day"})
        self.assertEqual(len(prefs.clean({"hw_hidden": ["n%d" % i for i in range(80)]})["hw_hidden"]), 50)
        self.assertEqual(prefs.clean({"hw_hidden": "throttle"}), {})


if __name__ == "__main__":
    unittest.main()

"""The Hardware page and Storage's RAID arrays section: the detail behind the Storage and CPU cards.

Everything is read without root from /proc, /sys and the files swizzin's root collectors write:
  platform     /sys/class/dmi/id (the world-readable fields; serials and UUIDs are root-only and skipped),
               systemd-detect-virt when it runs, else /proc/cpuinfo's "hypervisor" flag and the DMI vendor
  CPU          /proc/cpuinfo (model, microcode), cpufreq (governor), powerprofilesctl (profile, when
               installed), /sys/devices/system/cpu/{online,present}, thermal_throttle counters,
               vulnerabilities/*, hwmon fans, core temperatures (core/hardware.py), /var/crash
  memory       /proc/meminfo, EDAC (/sys/devices/system/edac/mc), module list from the host collector
               (/var/lib/swizzin/hostinfo.json, core/specs.py), DIMM sensors from the sensors collector
               (core/temps.py)
  RAID         /proc/mdstat (core/hardware.py) plus /sys/block/md*/md for the per-member state, mounts,
               SMART per member disk (core/hardware.py drives()), and `zpool status` for ZFS pools

Root actions (CPU governor / power profile, dropping the page cache) go through swizzin's
/etc/swizzin/scripts/panel-power helper with sudo -n; the helper checks every argument itself.

Throttle events: the kernel only keeps counts since boot, so a small history of the counts (one sample a
minute while the panel runs, kept for an hour, in memory) gives "events in the last 15 minutes".

Readers take a `root` (a fake filesystem tree for the tests; "" on a server).
"""
import glob
import json
import os
import re
import shutil
import subprocess as sp
import threading
import time

from core import hardware as hw
from core import specs
from core import temps

ROOT = os.environ.get("SWZ_TEST_HWROOT", "")      # tests only
POWER_HELPER = "/etc/swizzin/scripts/panel-power"
CACHE_S = 10
THROTTLE_WINDOW = 15 * 60
THROTTLE_KEEP = 3600
THROTTLE_ACTIVE = 3 * 60          # a count went up within this long: throttling now
SAMPLE_EVERY = 60
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")

_lock = threading.Lock()
_cache = {}                        # key -> (time, data)
_static = {}


def _root(root):
    return ROOT if root is None else root


def _read(path, default=None):
    return hw._read(path, default)


def _int(v):
    try:
        return int(str(v).strip())
    except (TypeError, ValueError):
        return None


def _run(cmd, timeout=3):
    if not shutil.which(cmd[0]):
        return None
    try:
        p = sp.run(cmd, stdout=sp.PIPE, stderr=sp.DEVNULL, universal_newlines=True, timeout=timeout)
        return p.stdout if p.returncode in (0, 1) else None   # systemd-detect-virt exits 1 for "none"
    except Exception:
        return None


# --------------------------------------------------------------------------- pure parsers

def parse_cpuinfo(text):
    """model, vendor, microcode, hypervisor flag, threads, cores, sockets from /proc/cpuinfo."""
    out = {"model": None, "vendor": None, "microcode": None, "hypervisor": False, "threads": 0,
           "cores": 0, "sockets": 0, "family": None, "model_id": None, "stepping": None}
    phys, cores, block = set(), set(), {}

    def done(b):
        if not b:
            return
        out["threads"] += 1
        if "physical id" in b:
            phys.add(b["physical id"])
            if "core id" in b:
                cores.add((b["physical id"], b["core id"]))
    for line in (text or "").splitlines():
        if not line.strip():
            done(block)
            block = {}
            continue
        if ":" not in line:
            continue
        k, v = [x.strip() for x in line.split(":", 1)]
        block[k] = v
        if k == "model name" and not out["model"]:
            out["model"] = " ".join(v.split())
        elif k == "vendor_id" and not out["vendor"]:
            out["vendor"] = v
        elif k == "microcode" and not out["microcode"]:
            out["microcode"] = v
        elif k in ("flags", "Features") and " hypervisor" in " " + v + " " and "hypervisor" in v.split():
            out["hypervisor"] = True
        elif k == "cpu family" and out["family"] is None:
            out["family"] = v
        elif k == "model" and out["model_id"] is None:
            out["model_id"] = v
        elif k == "stepping" and out["stepping"] is None:
            out["stepping"] = v
        elif k == "Hardware" and not out["model"]:      # ARM boards
            out["model"] = v
    done(block)
    out["sockets"] = len(phys) or (1 if out["threads"] else 0)
    out["cores"] = len(cores) or out["threads"]
    return out


def parse_cpu_list(text):
    """'0-3,6,8-9' -> [0, 1, 2, 3, 6, 8, 9]; '' or junk -> []."""
    out = []
    for part in (text or "").strip().split(","):
        part = part.strip()
        if not part:
            continue
        m = re.match(r"^(\d+)(?:-(\d+))?$", part)
        if not m:
            return []
        a = int(m.group(1))
        b = int(m.group(2)) if m.group(2) else a
        if b < a or b - a > 65536:
            return []
        out.extend(range(a, b + 1))
    return out


def classify_vuln(text):
    """The kernel's one-line verdict -> 'unaffected' | 'mitigated' | 'vulnerable' | 'unknown'."""
    t = (text or "").strip()
    low = t.lower()
    if low.startswith("not affected"):
        return "unaffected"
    if low.startswith(("vulnerable", "processor vulnerable")):
        return "vulnerable"
    if low.startswith("mitigation") or re.match(r"^[a-z]+: mitigation", low):
        return "mitigated"
    return "unknown"


def parse_meminfo(text):
    out = {}
    for line in (text or "").splitlines():
        m = re.match(r"^(\w+(?:\(\w+\))?):\s+(\d+)(?:\s+kB)?", line)
        if m:
            out[m.group(1)] = int(m.group(2)) * (1024 if line.rstrip().endswith("kB") else 1)
    return out


CHASSIS = {1: "Other", 2: "Unknown", 3: "Desktop", 4: "Low-profile desktop", 5: "Pizza box", 6: "Mini tower",
           7: "Tower", 8: "Portable", 9: "Laptop", 10: "Notebook", 11: "Handheld", 12: "Docking station",
           13: "All-in-one", 14: "Sub-notebook", 15: "Space-saving", 16: "Lunch box", 17: "Main server chassis",
           18: "Expansion chassis", 19: "Sub-chassis", 20: "Bus expansion chassis", 21: "Peripheral chassis",
           22: "RAID chassis", 23: "Rack mount", 24: "Sealed-case PC", 25: "Multi-system chassis",
           26: "CompactPCI", 27: "AdvancedTCA", 28: "Blade", 29: "Blade enclosure", 30: "Tablet",
           31: "Convertible", 32: "Detachable", 33: "IoT gateway", 34: "Embedded PC", 35: "Mini PC", 36: "Stick PC"}

VIRT_NAMES = {"kvm": "KVM", "qemu": "QEMU", "vmware": "VMware", "microsoft": "Hyper-V", "oracle": "VirtualBox",
              "xen": "Xen", "bochs": "Bochs", "uml": "User-mode Linux", "parallels": "Parallels", "bhyve": "bhyve",
              "qnx": "QNX", "acrn": "ACRN", "powervm": "PowerVM", "zvm": "z/VM", "amazon": "AWS Nitro",
              "apple": "Apple Virtualization", "sre": "LMHS SRE", "google": "Google Compute Engine",
              "openvz": "OpenVZ", "lxc": "LXC", "lxc-libvirt": "LXC (libvirt)", "systemd-nspawn": "systemd-nspawn",
              "docker": "Docker", "podman": "Podman", "rkt": "rkt", "wsl": "WSL", "proot": "proot", "pouch": "Pouch"}
CONTAINERS = ("openvz", "lxc", "lxc-libvirt", "systemd-nspawn", "docker", "podman", "rkt", "wsl", "proot", "pouch")
# DMI vendor / product strings that give a virtual machine away (when systemd-detect-virt isn't there)
_DMI_VM = (("qemu", "qemu"), ("kvm", "kvm"), ("vmware", "vmware"), ("virtualbox", "oracle"), ("innotek", "oracle"),
           ("xen", "xen"), ("bochs", "bochs"), ("parallels", "parallels"), ("bhyve", "bhyve"),
           ("amazon ec2", "amazon"), ("google compute engine", "google"), ("droplet", "kvm"),
           ("openstack", "kvm"), ("hetzner vserver", "kvm"), ("virtual machine", "microsoft"), ("hvm domu", "xen"))


def detect_virt(detect_out, hyper_flag, dmi_text, hyp_type=None, container_hint=None):
    """(type, hypervisor name, raw id). type: 'bare-metal' | 'vm' | 'container' | 'unknown'.

    detect_out: systemd-detect-virt's output (None when it couldn't run). The others are fallbacks."""
    v = (detect_out or "").strip().splitlines()
    v = v[0].strip().lower() if v else None
    if v:
        if v == "none":
            return "bare-metal", None, "none"
        return ("container" if v in CONTAINERS else "vm"), VIRT_NAMES.get(v, v), v
    if container_hint:
        return "container", VIRT_NAMES.get(container_hint, container_hint), container_hint
    low = (dmi_text or "").lower()
    for needle, vid in _DMI_VM:
        if needle in low:
            return "vm", VIRT_NAMES.get(vid, vid), vid
    if hyp_type:
        vid = hyp_type.strip().lower()
        return "vm", VIRT_NAMES.get(vid, hyp_type), vid
    if hyper_flag:
        return "vm", None, "unknown"
    if dmi_text is None and detect_out is None:
        return "unknown", None, None
    return "bare-metal", None, "none"


# --------------------------------------------------------------------------- platform

def _dmi(root, name):
    return specs._clean(_read(os.path.join(root + "/sys/class/dmi/id", name)))


def _vendor(v):
    """'ASUSTeK COMPUTER INC.' -> 'ASUSTeK', 'American Megatrends International, LLC.' -> 'American Megatrends'"""
    return (specs._tidy_vendor(v) or v) if v else None


def platform_info(root=None):
    root = _root(root)
    key = ("platform", root)
    if key in _static:
        return _static[key]
    f = {k: _dmi(root, k) for k in ("sys_vendor", "product_name", "product_family", "product_version", "chassis_type",
                                    "chassis_vendor", "board_vendor", "board_name", "board_version", "bios_vendor",
                                    "bios_version", "bios_date", "bios_release", "ec_firmware_release")}
    cpu = parse_cpuinfo(_read(root + "/proc/cpuinfo", ""))
    detect = _run(["systemd-detect-virt"]) if not root else _read(root + "/detect-virt")
    hint = None
    if os.path.exists(root + "/proc/vz") and not os.path.exists(root + "/proc/bc"):
        hint = "openvz"
    elif os.path.exists(root + "/.dockerenv"):
        hint = "docker"
    else:
        c = _read(root + "/run/systemd/container")
        hint = c.strip().lower() if c else None
    dmi_text = " ".join(filter(None, [f["sys_vendor"], f["product_name"], f["board_vendor"], f["bios_vendor"]])) \
        if os.path.isdir(root + "/sys/class/dmi/id") else None
    kind, hyper, vid = detect_virt(detect, cpu["hypervisor"], dmi_text, _read(root + "/sys/hypervisor/type"), hint)
    ct = _int(f["chassis_type"])
    out = {"type": kind, "hypervisor": hyper, "virt": vid,
           "vendor": _vendor(f["sys_vendor"]), "product": f["product_name"], "family": f["product_family"],
           "version": f["product_version"],
           "chassis": CHASSIS.get(ct) if ct is not None else f["chassis_type"],
           "board_vendor": _vendor(f["board_vendor"]), "board": f["board_name"], "board_rev": f["board_version"],
           "bios_vendor": _vendor(f["bios_vendor"]), "bios_version": f["bios_version"], "bios_date": f["bios_date"],
           "bios_release": f["bios_release"], "ec_release": f["ec_firmware_release"],
           "dmi": os.path.isdir(root + "/sys/class/dmi/id")}
    _static[key] = out
    return out


# --------------------------------------------------------------------------- CPU

def governor_info(root=None):
    """{current, available, driver, epp, turbo} from cpufreq, or None when the CPU has no frequency scaling
    (most VPSes): exactly when panel-power governor answers 'not available' (exit 3)."""
    root = _root(root)
    base = root + "/sys/devices/system/cpu/cpu0/cpufreq"
    avail = (_read(base + "/scaling_available_governors") or "").split()
    if not avail:
        return None
    turbo = None
    no_turbo = _read(root + "/sys/devices/system/cpu/intel_pstate/no_turbo")
    boost = _read(root + "/sys/devices/system/cpu/cpufreq/boost")
    if no_turbo in ("0", "1"):
        turbo = no_turbo == "0"
    elif boost in ("0", "1"):
        turbo = boost == "1"
    return {"current": _read(base + "/scaling_governor"), "available": avail, "driver": _read(base + "/scaling_driver"),
            "epp": _read(base + "/energy_performance_preference"), "turbo": turbo,
            "min_mhz": round((_int(_read(base + "/scaling_min_freq")) or 0) / 1000) or None,
            "max_mhz": round((_int(_read(base + "/scaling_max_freq")) or 0) / 1000) or None}


def parse_profiles(text):
    """powerprofilesctl list -> {current, available}; None when it printed nothing usable."""
    avail, cur = [], None
    for ln in (text or "").splitlines():
        m = re.match(r"^\s*(\*)?\s*([a-z0-9][a-z0-9_-]*):\s*$", ln)
        if m:
            avail.append(m.group(2))
            if m.group(1):
                cur = m.group(2)
    return {"current": cur, "available": avail} if avail else None


def profile_info(root=None):
    """power-profiles-daemon's profiles (no root needed to read them); cached a minute."""
    if _root(root):
        return parse_profiles(_read(_root(root) + "/powerprofiles"))
    hit = _cache.get("profiles")
    if hit and time.time() - hit[0] < 60:
        return hit[1]
    data = parse_profiles(_run(["powerprofilesctl", "list"], 4))
    _cache["profiles"] = (time.time(), data)
    return data


def cpu_online(root=None):
    root = _root(root)
    online = parse_cpu_list(_read(root + "/sys/devices/system/cpu/online"))
    present = parse_cpu_list(_read(root + "/sys/devices/system/cpu/present"))
    offline = sorted(set(present) - set(online))
    return {"online": len(online) or None, "present": len(present) or None, "offline": offline[:64]}


def cpu_temps():
    """Package and per-core temperatures from the kernel's CPU sensor (core/hardware.py)."""
    try:
        pkg, _cores, by_core, _others = hw._temps()
    except Exception:
        return {"package": None, "cores": [], "high": None}
    pkgs = sorted({k[0] for k in by_core})
    cores = []
    for (p, c), v in sorted(by_core.items()):
        label = "Core {}".format(c) if len(pkgs) < 2 else "CPU {} core {}".format(p, c)
        cores.append({"label": label, "c": v["c"], "high": v.get("high")})
    highs = [c["high"] for c in cores if c["high"]]
    return {"package": pkg, "cores": cores, "high": min(highs) if highs else None,
            "max": max([c["c"] for c in cores] + ([pkg] if pkg is not None else [])) if (cores or pkg is not None) else None}


def fans(hwmon):
    """Every fan the board reports: [{label, rpm, chip}] (spinning first); headers reading 0 are counted
    separately, since an empty header and a stopped fan look the same."""
    out, stopped = [], 0
    for hwd in sorted(glob.glob(os.path.join(hwmon, "hwmon*"))):
        chip = _read(os.path.join(hwd, "name"), "") or ""
        for inp in sorted(glob.glob(os.path.join(hwd, "fan*_input")), key=lambda p: _int(re.sub(r"\D", "", os.path.basename(p))) or 0):
            rpm = _int(_read(inp))
            if rpm is None or rpm < 0 or rpm > 60000:
                continue
            n = re.sub(r"\D", "", os.path.basename(inp))
            label = _read(inp.replace("_input", "_label")) or "Fan {}".format(n)
            if rpm == 0:
                stopped += 1
                continue
            out.append({"label": " ".join(label.split())[:40], "rpm": rpm, "chip": chip[:24],
                        "min": _int(_read(inp.replace("_input", "_min"))) or None})
    return {"fans": out, "stopped": stopped}


def throttle_counts(root=None):
    """(core events, package events) since boot: each physical core and package counted once (hyper-threads
    report the same core's counter); None when the CPU doesn't have the counters (AMD, ARM, VMs)."""
    root = _root(root)
    core, pkg, seen = {}, {}, False
    for d in glob.glob(root + "/sys/devices/system/cpu/cpu[0-9]*"):
        tt = os.path.join(d, "thermal_throttle")
        if not os.path.isdir(tt):
            continue
        seen = True
        p = _int(_read(os.path.join(d, "topology/physical_package_id"))) or 0
        c = _int(_read(os.path.join(d, "topology/core_id")))
        cc = _int(_read(os.path.join(tt, "core_throttle_count")))
        pc = _int(_read(os.path.join(tt, "package_throttle_count")))
        if cc is not None:
            key = (p, c if c is not None else d)
            core[key] = max(core.get(key, 0), cc)
        if pc is not None:
            pkg[p] = max(pkg.get(p, 0), pc)
    if not seen:
        return None
    return sum(core.values()), sum(pkg.values())


class Throttle(object):
    """Samples of the since-boot counters, to tell how many throttle events happened recently."""

    def __init__(self):
        self.samples = []          # [(t, core, package)], oldest first, about a minute apart
        self.boot = None
        self.latest = None         # the counts last seen (every call), to notice a rise at once
        self.last_change = None

    def record(self, now, counts, boot=None):
        if counts is None:
            return
        if boot != self.boot or (self.latest and (counts[0] < self.latest[0] or counts[1] < self.latest[1])):
            self.samples, self.latest, self.last_change, self.boot = [], None, None, boot   # rebooted: counters reset
        if self.latest and (counts[0] > self.latest[0] or counts[1] > self.latest[1]):
            self.last_change = now
        self.latest = tuple(counts)
        if not self.samples or now - self.samples[-1][0] >= SAMPLE_EVERY - 5:
            self.samples.append((now, counts[0], counts[1]))
        self.samples = [s for s in self.samples if now - s[0] <= THROTTLE_KEEP] or self.samples[-1:]

    def summary(self, now, counts):
        """Events in the last 15 minutes (or since the first sample, when that is more recent: `covered`
        says how long), and whether a counter went up in the last few minutes."""
        if counts is None:
            return {"available": False}
        base = None
        for s in self.samples:
            if s[0] <= now - THROTTLE_WINDOW:
                base = s
        if base is None and self.samples:
            base = self.samples[0]
        out = {"available": True, "core": counts[0], "package": counts[1], "window": THROTTLE_WINDOW,
               "covered": int(now - base[0]) if base else 0, "recent_core": None, "recent_package": None,
               "active": bool(self.last_change and now - self.last_change <= THROTTLE_ACTIVE),
               "last_change": int(self.last_change) if self.last_change else None}
        if base:
            out["recent_core"] = max(0, counts[0] - base[1])
            out["recent_package"] = max(0, counts[1] - base[2])
        return out


_throttle = Throttle()
_sampler = {"started": False}


def _boot_id(root):
    return _read(_root(root) + "/proc/sys/kernel/random/boot_id")


def sample_throttle(root=None, now=None):
    now = now or time.time()
    counts = throttle_counts(root)
    with _lock:
        _throttle.record(now, counts, _boot_id(root))
    return counts


def sampler_loop(sleep):
    """Background: one throttle sample a minute so the 15-minute count covers time nobody had the page open.
    `sleep` is the server's cooperative sleep (socketio.sleep)."""
    while True:
        try:
            if sample_throttle() is None:
                return              # this CPU has no counters: nothing to watch
        except Exception:
            pass
        sleep(SAMPLE_EVERY)


def vulnerabilities(root=None):
    root = _root(root)
    rows = []
    for p in sorted(glob.glob(root + "/sys/devices/system/cpu/vulnerabilities/*")):
        text = " ".join((_read(p) or "").split())
        state = classify_vuln(text)
        # "Mitigation: ...; BHI: Vulnerable": mitigated, with a part left open (often SMT or one sub-issue)
        rows.append({"name": os.path.basename(p), "state": state, "text": text[:300],
                     "partial": state == "mitigated" and "vulnerable" in text.lower()})
    counts = {k: sum(1 for r in rows if r["state"] == k) for k in ("mitigated", "vulnerable", "unknown", "unaffected")}
    order = ("vulnerable", "unknown", "mitigated", "unaffected")
    rows.sort(key=lambda r: (order.index(r["state"]), r["name"]))
    return {"available": bool(rows), "counts": counts, "list": rows}


def crash_dumps(root=None):
    """Kernel crash dumps saved by kdump-tools (/var/crash/<date>/) or Ubuntu's apport (linux-image-*.crash),
    plus kernel oops logs systemd-pstore saved. Application crash reports (*.crash) are counted apart."""
    root = _root(root)
    out = {"readable": False, "kernel": 0, "apps": 0, "newest": None, "pstore": 0, "path": "/var/crash"}
    newest = []
    for base in ("/var/crash", "/var/lib/systemd/pstore"):
        try:
            names = os.listdir(root + base)
        except FileNotFoundError:          # never created: nothing was ever saved there
            out["readable"] = True
            continue
        except OSError:
            continue
        out["readable"] = True
        for n in names:
            if n.startswith(".") or n in ("kexec_cmd", "lost+found"):
                continue
            full = os.path.join(root + base, n)
            try:
                st = os.stat(full)
            except OSError:
                continue
            is_dir = os.path.isdir(full)
            if base.endswith("pstore"):
                if is_dir or n.startswith("dmesg"):
                    out["pstore"] += 1
                    newest.append(st.st_mtime)
            elif is_dir or n.startswith("linux-image") or n.startswith(("dump.", "dmesg.")):
                out["kernel"] += 1
                newest.append(st.st_mtime)
            elif n.endswith(".crash"):
                out["apps"] += 1
    out["newest"] = int(max(newest)) if newest else None
    return out


def cpu_info(root=None, now=None):
    root = _root(root)
    now = now or time.time()
    ci = parse_cpuinfo(_read(root + "/proc/cpuinfo", ""))
    counts = throttle_counts(root)
    with _lock:
        _throttle.record(now, counts, _boot_id(root))
        thr = _throttle.summary(now, counts)
    hwmon = root + "/sys/class/hwmon" if root else hw.HWMON
    return {"model": ci["model"], "vendor": ci["vendor"], "microcode": ci["microcode"],
            "family": ci["family"], "model_id": ci["model_id"], "stepping": ci["stepping"],
            "threads": ci["threads"], "cores": ci["cores"], "sockets": ci["sockets"],
            "online": cpu_online(root), "governor": governor_info(root), "profile": profile_info(root),
            "temps": cpu_temps(), "fans": fans(hwmon), "throttle": thr,
            "vulns": vulnerabilities(root), "crash": crash_dumps(root)}


# --------------------------------------------------------------------------- memory

def edac(root=None):
    """ECC error counters the kernel's EDAC driver keeps per memory controller and DIMM."""
    root = _root(root)
    mcs = sorted(glob.glob(root + "/sys/devices/system/edac/mc/mc[0-9]*"), key=lambda p: _int(re.sub(r"\D", "", os.path.basename(p))) or 0)
    if not mcs:
        return {"available": False}
    ctrls, dimms, modes = [], [], set()
    for mc in mcs:
        ce, ue = _int(_read(mc + "/ce_count")) or 0, _int(_read(mc + "/ue_count")) or 0
        ctrls.append({"name": os.path.basename(mc), "driver": _read(mc + "/mc_name"), "ce": ce, "ue": ue,
                      "size_mb": _int(_read(mc + "/size_mb"))})
        for d in sorted(glob.glob(mc + "/dimm[0-9]*") + glob.glob(mc + "/rank[0-9]*")):
            size = _int(_read(d + "/size"))
            if not size:
                continue
            mode = _read(d + "/dimm_edac_mode")
            if mode and mode.lower() not in ("unknown", "none"):
                modes.add(mode)
            dimms.append({"label": (_read(d + "/dimm_label") or _read(d + "/dimm_location") or os.path.basename(d))[:60],
                          "size_mb": size, "type": _read(d + "/dimm_mem_type"), "mode": mode,
                          "ce": _int(_read(d + "/dimm_ce_count")), "ue": _int(_read(d + "/dimm_ue_count"))})
    return {"available": True, "controllers": ctrls, "dimms": dimms, "modes": sorted(modes),
            "ce": sum(c["ce"] for c in ctrls), "ue": sum(c["ue"] for c in ctrls)}


def _hostinfo(root):
    path = root + "/var/lib/swizzin/hostinfo.json" if root else specs.HOSTINFO
    try:
        with open(path) as f:
            d = json.load(f)
        return d if isinstance(d, dict) else None, os.path.getmtime(path)
    except (OSError, ValueError):
        return None, None


def modules(root=None):
    """DIMMs from the host collector (dmidecode, run as root hourly). None until it has run."""
    info, mtime = _hostinfo(_root(root))
    mods = (info or {}).get("memory")
    if not isinstance(mods, list):
        return None, mtime, (info or {}).get("slots")
    out = []
    for m in mods:
        if not isinstance(m, dict) or not m.get("size"):
            continue
        out.append({"slot": m.get("slot"), "size": m.get("size") if isinstance(m.get("size"), int) else None,
                    "type": m.get("type"), "speed": m.get("speed"), "manufacturer": specs._ram_vendor(m),
                    "part": m.get("part"), "form": m.get("form")})
    slots = (info or {}).get("slots")
    return out, mtime, slots if isinstance(slots, int) and slots > 0 else None


def dimm_temps(now=None):
    """DIMM temperatures from the sensors collector (RAM group), [] when it has none or is late."""
    cur = temps._load("current.json")
    if not cur or not isinstance(cur.get("sensors"), list):
        return []
    t = cur.get("t") if isinstance(cur.get("t"), int) else 0
    if (now or time.time()) - t > temps.STALE:
        return []
    out = []
    for s in cur["sensors"]:
        if isinstance(s, dict) and s.get("group") == "ram" and temps._num(s.get("c")):
            lim = s.get("limit") if temps._num(s.get("limit")) else None
            out.append({"label": str(s.get("label") or s.get("id"))[:60], "c": float(s["c"]), "limit": lim,
                        "level": temps.level(float(s["c"]), lim)})
    return out


def hot_sensors(now=None):
    """Sensors at or past their limit in the collector's latest reading."""
    cur = temps._load("current.json")
    if not cur or not isinstance(cur.get("sensors"), list):
        return []
    t = cur.get("t") if isinstance(cur.get("t"), int) else 0
    if (now or time.time()) - t > temps.STALE:
        return []
    out = []
    for s in cur["sensors"]:
        if not isinstance(s, dict) or not temps._num(s.get("c")):
            continue
        lim = s.get("limit") if temps._num(s.get("limit")) else None
        if temps.level(float(s["c"]), lim) == "hot":
            out.append({"id": str(s.get("id") or s.get("label"))[:60], "label": str(s.get("label") or s.get("id"))[:60],
                        "c": float(s["c"]), "limit": lim})
    return out


def memory_info(root=None, now=None):
    root = _root(root)
    mi = parse_meminfo(_read(root + "/proc/meminfo", ""))
    mods, mtime, slots = modules(root)
    e = edac(root)
    cache = mi.get("Cached", 0) + mi.get("Buffers", 0)
    return {"visible": mi.get("MemTotal"), "available": mi.get("MemAvailable"),
            "installed": sum(m["size"] or 0 for m in mods) or None if mods else None,
            "modules": mods, "slots": slots, "modules_age": int((now or time.time()) - mtime) if mtime else None,
            "corrupted": mi.get("HardwareCorrupted"), "ecc": e, "dimm_temps": dimm_temps(now),
            "cache": cache, "cache_droppable": max(0, cache - mi.get("Shmem", 0) - mi.get("Dirty", 0)),
            "shmem": mi.get("Shmem"), "dirty": mi.get("Dirty")}


# --------------------------------------------------------------------------- notices

def _plural(n, one, many=None):
    return "{} {}".format(n, one if n == 1 else (many or one + "s"))


def notices(cpu, mem, hot):
    """What deserves a look, worst first. Each id names the problem; ids that include a count or date come
    back after "Hide" when something new happens (a newer crash dump, more uncorrectable errors)."""
    out = []
    thr = cpu.get("throttle") or {}
    if thr.get("active"):
        n = (thr.get("recent_core") or 0) + (thr.get("recent_package") or 0)
        out.append({"id": "throttle", "level": "warn", "text": "Thermal throttling active",
                    "detail": "{} in the last {} min: the CPU is slowing itself down to stay cool.".format(
                        _plural(n, "event"), max(1, min(thr.get("window", 900), thr.get("covered") or 0) // 60))})
    v = (cpu.get("vulns") or {}).get("list") or []
    bad = [x["name"].replace("_", " ") for x in v if x["state"] == "vulnerable"]
    if bad:
        out.append({"id": "vuln:" + ",".join(sorted(x["name"] for x in v if x["state"] == "vulnerable"))[:70], "level": "warn",
                    "text": "CPU vulnerable to {}".format(_plural(len(bad), "known issue")),
                    "detail": "Not mitigated: {}. A kernel or microcode update usually fixes this.".format(", ".join(bad[:6]))})
    e = mem.get("ecc") or {}
    if e.get("ue"):
        out.append({"id": "ecc-ue:{}".format(e["ue"]), "level": "crit", "text": "Uncorrectable memory errors: {}".format(e["ue"]),
                    "detail": "ECC found errors it could not fix. Replace the failing module soon."})
    if e.get("ce"):
        out.append({"id": "ecc-ce", "level": "warn", "text": "Corrected memory errors: {}".format(e["ce"]),
                    "detail": "ECC fixed these, but a module that keeps producing them is wearing out."})
    if mem.get("corrupted"):
        out.append({"id": "mem-corrupted", "level": "crit", "text": "Memory marked corrupted",
                    "detail": "The kernel took {} kB of RAM out of use after hardware errors.".format(mem["corrupted"] // 1024)})
    cr = cpu.get("crash") or {}
    nk = (cr.get("kernel") or 0) + (cr.get("pstore") or 0)
    if nk:
        out.append({"id": "crash:{}".format(cr.get("newest") or 0), "level": "warn",
                    "text": "{} saved".format(_plural(nk, "kernel crash dump")),
                    "detail": "The kernel crashed at some point; the newest dump is in /var/crash or /var/lib/systemd/pstore."})
    for s in hot[:4]:
        out.append({"id": "hot:" + re.sub(r"[^a-z0-9:._-]", "-", s["id"].lower())[:60], "level": "crit",
                    "text": "{} is hot: {:.0f}°C".format(s["label"], s["c"]),
                    "detail": "At or past its limit{}.".format(" of {:.0f}°C".format(s["limit"]) if s.get("limit") else "")})
    t = cpu.get("temps") or {}
    if t.get("package") is not None and t.get("high") and t["package"] >= t["high"] and not hot:
        out.append({"id": "hot:cpu-package", "level": "crit", "text": "CPU is hot: {:.0f}°C".format(t["package"]),
                    "detail": "At or past its rated maximum of {:.0f}°C.".format(t["high"])})
    on = cpu.get("online") or {}
    if on.get("offline"):
        out.append({"id": "cpu-offline", "level": "info", "text": "{} offline".format(_plural(len(on["offline"]), "CPU thread")),
                    "detail": "Threads {} are present but switched off.".format(", ".join(str(x) for x in on["offline"][:12]))})
    rank = {"crit": 0, "warn": 1, "info": 2}
    out.sort(key=lambda n: rank.get(n["level"], 3))
    return out


# --------------------------------------------------------------------------- the Hardware page

def detail(root=None, now=None, fresh=False):
    root = _root(root)
    t = time.time()
    hit = _cache.get(("detail", root))
    if hit and not fresh and t - hit[0] < CACHE_S:
        return hit[1]
    now = now or t
    cpu = cpu_info(root, now)
    mem = memory_info(root, now)
    hot = hot_sensors(now)
    plat = platform_info(root)
    gov = cpu.get("governor")
    data = {"t": int(now), "platform": plat, "cpu": cpu, "memory": mem,
            "notices": notices(cpu, mem, hot),
            "actions": {"governor": bool(gov) and plat["type"] != "container",
                        "profile": bool(cpu.get("profile")), "drop_caches": plat["type"] != "container"}}
    _cache[("detail", root)] = (t, data)
    return data


# --------------------------------------------------------------------------- Storage, RAID arrays

LEVEL_TOLERANCE = {"raid1": None, "raid4": 1, "raid5": 1, "raid6": 2, "raid10": 1, "raid0": 0, "linear": 0}


def md_state(level, want, have, failed, inactive):
    """'healthy' | 'degraded' | 'critical' | 'failed'.

    Critical: still working but one more disk failure loses data (a RAID 5 missing one disk)."""
    if inactive:
        return "failed"
    missing = max(0, (want or 0) - (have or 0)) if want else (1 if failed else 0)
    if not missing:
        return "healthy"
    tol = LEVEL_TOLERANCE.get(level)
    if tol is None:                     # mirror: all but one copy may go
        tol = max(0, (want or 1) - 1)
    left = tol - missing
    return "failed" if left < 0 else "critical" if left == 0 else "degraded"


def _mounts(root):
    """{device path: [mount points]} from /proc/self/mounts (octal escapes decoded)."""
    out = {}
    for line in (_read(root + "/proc/self/mounts", "") or _read(root + "/proc/mounts", "") or "").splitlines():
        f = line.split()
        if len(f) < 2 or not f[0].startswith("/dev/"):
            continue
        mp = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), f[1])
        out.setdefault(f[0], []).append(mp)
    return out


def _md_mounts(root, name, mounts):
    """Where an array is mounted: /dev/mdX, /dev/md/<name>, or LVM / dm-crypt on top of it."""
    found = list(mounts.get("/dev/" + name, []))
    for dev, mps in mounts.items():
        if dev.startswith("/dev/md/") and os.path.basename(os.path.realpath(root + dev) if root else os.path.realpath(dev)) == name:
            found.extend(mps)
    for holder in glob.glob(root + "/sys/block/{}/holders/*".format(name)):
        dm = _read(os.path.join(holder, "dm/name"))
        if dm:
            found.extend(mounts.get("/dev/mapper/" + dm, []))
            found.extend(mounts.get("/dev/" + os.path.basename(holder), []))
    seen, out = set(), []
    for m in found:
        if m not in seen:
            seen.add(m)
            out.append(m)
    return out


MEMBER_WORD = {"in_sync": "active", "faulty": "faulty", "spare": "spare", "write_mostly": "active", "blocked": "blocked",
               "writemostly": "active", "replacement": "rebuilding", "want_replacement": "active", "journal": "journal"}


def md_sysfs(root, name):
    """What /sys/block/mdX/md says: array_state, sync_action, per-member state and recovery progress."""
    base = root + "/sys/block/{}/md".format(name)
    out = {"array_state": _read(base + "/array_state"), "sync_action": _read(base + "/sync_action"),
           "degraded": _int(_read(base + "/degraded")), "raid_disks": _int(_read(base + "/raid_disks")),
           "chunk": _int(_read(base + "/chunk_size")), "metadata": _read(base + "/metadata_version"),
           "mismatch": _int(_read(base + "/mismatch_cnt")), "sync_speed": _int(_read(base + "/sync_speed")),
           "sync_completed": _read(base + "/sync_completed"), "uuid": _read(base + "/uuid"),
           "size": (_int(_read(root + "/sys/block/{}/size".format(name))) or 0) * 512 or None, "members": {}}
    for d in glob.glob(base + "/dev-*"):
        dev = os.path.basename(d)[4:]
        st = (_read(d + "/state") or "").split(",")
        rec = _read(d + "/recovery_start")
        out["members"][dev] = {"state": [s for s in st if s], "rebuilding": bool(rec and rec != "none"),
                               "errors": _int(_read(d + "/errors")), "slot": _read(d + "/slot")}
    return out


def _member_drive(drv):
    if not drv:
        return None
    bad = (drv.get("realloc") or 0) + (drv.get("pending") or 0) + (drv.get("uncorrectable") or 0)
    return {"model": drv.get("model"), "kind": drv.get("kind"), "capacity": drv.get("capacity"),
            "smart": bool(drv.get("smart")), "healthy": drv.get("healthy"), "temp": drv.get("temp"),
            "power_on_hours": drv.get("power_on_hours"), "realloc": drv.get("realloc"), "pending": drv.get("pending"),
            "uncorrectable": drv.get("uncorrectable"), "media_errors": drv.get("media_errors"),
            "wear_used": drv.get("wear_used"), "bad_sectors": bad, "smart_age": drv.get("smart_age")}


def md_arrays(root, md, drives_by_name):
    mounts = _mounts(root)
    out = []
    for a in md:
        name = a["name"]
        sy = md_sysfs(root, name)
        failed = any(m["failed"] for m in a["members"])
        inactive = a["state"] != "active" or (sy["array_state"] in ("inactive", "clear"))
        state = md_state(a["level"], a["want"], a["have"], failed, inactive)
        action = a.get("action")
        if sy["sync_action"] in ("recover", "resync", "reshape", "check", "repair") and not action:
            action = {"recover": "recovery"}.get(sy["sync_action"], sy["sync_action"])
        activity = ("inactive" if inactive else
                    "rebuilding" if action == "recovery" else action if action in ("resync", "reshape", "check", "repair") else
                    "pending" if action == "pending" else
                    "read-only" if sy["array_state"] in ("readonly", "read-auto") else "active")
        members = []
        for m in sorted(a["members"], key=lambda x: x["slot"]):
            s = sy["members"].get(m["dev"], {})
            words = s.get("state") or []
            if m["failed"] or "faulty" in words:
                ms = "faulty"
            elif s.get("rebuilding") or (action == "recovery" and not m["spare"] and not words and a.get("want")
                                         and m["slot"] >= a["want"]):
                ms = "rebuilding"          # the disk being rebuilt (sysfs: recovery_start; mdstat: a new role number)
            elif m["spare"] or "spare" in words:
                ms = "spare"
            elif "in_sync" in words or not words:
                ms = "active"
            else:
                ms = MEMBER_WORD.get(words[0], words[0])
            members.append({"dev": m["dev"], "disk": m["disk"], "slot": m["slot"], "state": ms,
                            "write_mostly": "write_mostly" in words, "errors": s.get("errors"),
                            "drive": _member_drive(drives_by_name.get(m["disk"]))})
        missing = []
        if a.get("map"):
            missing = [i for i, ch in enumerate(a["map"]) if ch == "_"]
        # a disk being rebuilt is filling one of the empty slots: don't count that slot as missing too
        missing = missing[sum(1 for m in members if m["state"] == "rebuilding"):]
        prog = None
        if a.get("progress") is not None or action in ("recovery", "resync", "reshape", "check", "repair"):
            prog = {"action": action, "pct": a.get("progress"), "eta": a.get("finish"),
                    "speed": a.get("speed") or ((sy["sync_speed"] or 0) * 1024 or None)}
        out.append({"kind": "md", "name": name, "level": a["level"], "state": state, "activity": activity,
                    "size": a.get("size") or sy["size"], "mounts": _md_mounts(root, name, mounts),
                    "want": a.get("want") or sy["raid_disks"], "have": a.get("have"), "map": a.get("map"),
                    "missing_slots": missing, "members": members, "progress": prog,
                    "chunk": sy["chunk"], "metadata": sy["metadata"], "mismatch": sy["mismatch"],
                    "array_state": sy["array_state"], "uuid": sy["uuid"]})
    return out


VDEV_RE = re.compile(r"^(mirror|raidz\d?|draid\d?[:\w]*|replacing|spare|spares|logs?|cache|special|dedup)(-\d+)?$")
ZSTATES = ("ONLINE", "DEGRADED", "FAULTED", "OFFLINE", "UNAVAIL", "REMOVED", "AVAIL", "INUSE", "SUSPENDED")


def parse_zpool_status(text):
    """`zpool status -P -L` -> {pool: {state, scan, progress, errors, devices: [{name, state, vdev, read, write,
    cksum, resilvering}]}}"""
    pools, cur, name, section, vdev = {}, None, None, None, None
    for line in (text or "").splitlines():
        m = re.match(r"^\s*pool:\s*(\S+)", line)
        if m:
            name = m.group(1)
            cur = pools[name] = {"state": None, "scan": None, "progress": None, "errors": None, "devices": []}
            section, vdev = None, None
            continue
        if cur is None:
            continue
        m = re.match(r"^\s*(state|status|action|see|scan|config|errors):\s*(.*)$", line)
        if m:
            section = m.group(1)
            if section == "state":
                cur["state"] = m.group(2).strip()
            elif section == "scan":
                cur["scan"] = m.group(2).strip()
            elif section == "errors":
                cur["errors"] = m.group(2).strip()
            if section != "scan":
                continue
        if section == "scan":
            m = re.search(r"([\d.]+)%\s+done(?:,\s*(\d+(?::\d+)+|\d+ days? \d+(?::\d+)+)\s+to go)?", line)
            if m and "in progress" in (cur["scan"] or ""):
                eta = None
                if m.group(2):
                    days = re.match(r"(\d+) days? (.*)", m.group(2))
                    hms = days.group(2) if days else m.group(2)
                    parts = [int(x) for x in hms.split(":")]
                    while len(parts) < 3:
                        parts.insert(0, 0)
                    eta = parts[0] * 3600 + parts[1] * 60 + parts[2] + (int(days.group(1)) * 86400 if days else 0)
                cur["progress"] = {"pct": float(m.group(1)), "eta": eta, "speed": None,
                                   "action": "resilver" if "resilver" in cur["scan"] else "scrub"}
            m = re.search(r"issued at\s+([\d.]+)([KMGT]?)/s", line) or re.search(r"at\s+([\d.]+)([KMGT]?)/s", line)
            if m and "in progress" in (cur["scan"] or ""):
                cur["_speed"] = int(float(m.group(1)) * 1024 ** " KMGT".index(m.group(2) or " "))
            if cur["progress"] is not None and cur.get("_speed"):
                cur["progress"]["speed"] = cur["_speed"]
            continue
        if section != "config":
            continue
        f = line.split()
        if not f or f[0] == "NAME" or f[0] == name:
            continue
        indent = len(line.expandtabs(8)) - len(line.expandtabs(8).lstrip())
        while vdev and vdev[-1][0] >= indent:      # back out of the groups this row isn't inside
            vdev.pop()
        if VDEV_RE.match(f[0]):
            vdev = (vdev or []) + [(indent, f[0])]
            continue
        if len(f) >= 2 and f[1] in ZSTATES:
            cur["devices"].append({"name": f[0], "state": f[1], "vdev": vdev[0][1] if vdev else None,
                                   "parent": vdev[-1][1] if vdev else None,
                                   "read": f[2] if len(f) > 2 else None, "write": f[3] if len(f) > 3 else None,
                                   "cksum": f[4] if len(f) > 4 else None, "resilvering": "resilvering" in line})
    for p in pools.values():
        p.pop("_speed", None)
    return pools


def zfs_arrays(pools, status_text, drives_by_name, root=""):
    st = parse_zpool_status(status_text)
    out = []
    for p in pools:
        s = st.get(p["name"], {})
        health = (p.get("health") or s.get("state") or "").upper()
        state = {"ONLINE": "healthy", "DEGRADED": "degraded", "FAULTED": "failed", "UNAVAIL": "failed",
                 "SUSPENDED": "failed"}.get(health, "degraded" if health else "healthy")
        prog = s.get("progress")
        activity = "rebuilding" if prog and prog["action"] == "resilver" else "check" if prog else "active"
        members = []
        vdevs = set()
        for d in s.get("devices", []):
            dev = os.path.basename(d["name"])
            disk = hw._parent_disk(dev)
            if d.get("vdev"):
                vdevs.add(d["vdev"].split("-")[0])
            ms = {"ONLINE": "active", "DEGRADED": "active", "FAULTED": "faulty", "UNAVAIL": "faulty", "REMOVED": "faulty",
                  "OFFLINE": "offline", "AVAIL": "spare", "INUSE": "spare"}.get(d["state"], d["state"].lower())
            if d.get("resilvering") or ((d.get("parent") or "").startswith("replacing") and prog and ms == "active"):
                ms = "rebuilding"
            errs = [x for x in (d.get("read"), d.get("write"), d.get("cksum")) if x not in (None, "0")]
            members.append({"dev": dev, "disk": disk, "slot": None, "state": ms, "errors": len(errs) or None,
                            "zfs_errors": {"read": d.get("read"), "write": d.get("write"), "cksum": d.get("cksum")},
                            "drive": _member_drive(drives_by_name.get(disk))})
        level = ",".join(sorted(v for v in vdevs if v not in ("spares", "logs", "cache", "spare", "log", "replacing"))) or "stripe"
        # data positions: a "replacing" group (old disk + its replacement) is one position, spares aren't any;
        # a position counts as in once a disk in it is online and not still resilvering
        pos = {}
        for d, m in zip(s.get("devices", []), members):
            if d.get("vdev") in ("spares", "logs", "cache", "log") or m["state"] == "spare":
                continue
            key = d["parent"] if (d.get("parent") or "").startswith(("replacing", "spare-")) else d["name"]
            pos[key] = pos.get(key, False) or m["state"] == "active"
        out.append({"kind": "zfs", "name": p["name"], "level": level, "state": state, "activity": activity,
                    "health": health, "size": p.get("size"), "alloc": p.get("alloc"), "cap": p.get("cap"),
                    "frag": p.get("frag"), "mounts": [], "want": len(pos) or None,
                    "have": sum(1 for v in pos.values() if v) if pos else None, "members": members, "missing_slots": [],
                    "progress": prog and {"action": prog["action"], "pct": prog["pct"], "eta": prog["eta"], "speed": prog.get("speed")},
                    "scan": s.get("scan"), "errors": s.get("errors")})
    return out


def raid_detail(root=None, fresh=False):
    root = _root(root)
    t = time.time()
    hit = _cache.get(("raid", root))
    if hit and not fresh and t - hit[0] < CACHE_S:
        return hit[1]
    r = hw.raid()
    try:
        drives = hw.drives()
    except Exception:
        drives = []
    by_name = {d["name"]: d for d in drives}
    arrays = md_arrays(root, r.get("md") or [], by_name)
    zs = ""
    if r.get("zfs") and not root:
        zs = hw._run(["zpool", "status", "-P", "-L"], 5)
    elif r.get("zfs"):
        zs = _read(root + "/zpool-status", "")
    arrays += zfs_arrays(r.get("zfs") or [], zs, by_name, root)
    hw_vols = [{"name": d["name"], "model": d.get("model"), "capacity": d.get("capacity"), "healthy": d.get("healthy")}
               for d in drives if d.get("hw_raid")]
    data = {"t": int(t), "arrays": arrays, "hw_volumes": hw_vols, "mdstat": os.path.exists(hw.MDSTAT),
            "smart": any(d.get("smart") for d in drives)}
    _cache[("raid", root)] = (t, data)
    return data


# --------------------------------------------------------------------------- actions (root, via panel-power)

def _power_cmd(cfg):
    fake = (cfg or {}).get("POWER_CMD")       # tests and the dev runner only
    return list(fake) if fake else ["sudo", "-n", POWER_HELPER]


def _sudo_refused(msg):
    low = (msg or "").lower()
    return "password is required" in low or "a terminal is required" in low or "not allowed to execute" in low \
        or "may not run sudo" in low or "no such file" in low or "command not found" in low


def run_helper(cfg, args, timeout=120):
    """(exit code, output, error line) of panel-power."""
    try:
        p = sp.run(_power_cmd(cfg) + list(args), stdout=sp.PIPE, stderr=sp.PIPE, universal_newlines=True, timeout=timeout)
        lines = [ln.strip() for ln in (p.stderr or "").splitlines() if ln.strip()]
        return p.returncode, (p.stdout or "").strip(), (lines[-1] if lines else "")[:300]
    except sp.TimeoutExpired:
        return 124, "", "the server didn't answer in time"
    except OSError as e:
        return 127, "", str(e)


def action(cfg, name, value=None):
    """Run one hardware action. Returns (body, http status). body: {ok, message, unavailable?, ...}."""
    if name == "governor":
        gov = governor_info()
        if not gov:
            return {"ok": False, "unavailable": True, "message": "CPU frequency scaling isn't available on this server"}, 200
        if not isinstance(value, str) or not NAME_RE.match(value) or value not in gov["available"]:
            return {"ok": False, "message": "Unknown governor"}, 400
        args = ["governor", value]
    elif name == "profile":
        prof = profile_info()
        if not prof:
            return {"ok": False, "unavailable": True, "message": "power-profiles-daemon isn't running on this server"}, 200
        if not isinstance(value, str) or not NAME_RE.match(value) or value not in prof["available"]:
            return {"ok": False, "message": "Unknown power profile"}, 400
        args = ["profile", value]
    elif name == "drop-caches":
        args = ["drop-caches"]
    else:
        return {"ok": False, "message": "unknown action"}, 400
    code, out, err = run_helper(cfg, args)
    err = err or ""
    if err.startswith("panel-power: "):
        err = err[len("panel-power: "):]
    _cache.pop(("detail", ROOT), None)
    _cache.pop("profiles", None)
    if code == 0:
        body = {"ok": True}
        if name == "drop-caches":
            freed = _int(out.splitlines()[-1] if out else None)
            body.update(freed=freed, message="Page cache dropped" + (": {} freed".format(_human(freed)) if freed else ""))
        else:
            try:
                body["state"] = json.loads(out)
            except ValueError:
                body["state"] = None
            body["message"] = "{} set to {}".format("Governor" if name == "governor" else "Power profile", value)
        return body, 200
    if code == 1 and _sudo_refused(err):
        return {"ok": False, "setup": True, "message": "Run box update on the server to enable this"}, 200
    if code == 3:
        return {"ok": False, "unavailable": True, "message": err or "Not available on this server"}, 200
    if code == 4:
        return {"ok": False, "busy": True, "message": err or "The server is busy; try again in a moment"}, 200
    if code == 2:
        return {"ok": False, "message": err or "The server refused this request"}, 200
    if code == 127:
        return {"ok": False, "setup": True, "message": "Run box update on the server to enable this"}, 200
    return {"ok": False, "message": err or "It didn't work (exit {})".format(code)}, 200


def _human(n):
    if not n:
        return "0 B"
    for unit in ("B", "KiB", "MiB", "GiB", "TiB"):
        if abs(n) < 1024 or unit == "TiB":
            return ("{:.0f} {}" if unit == "B" else "{:.1f} {}").format(n, unit)
        n /= 1024.0

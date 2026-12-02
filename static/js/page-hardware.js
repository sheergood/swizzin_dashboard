/* Hardware (System Dashboard): what the machine is (platform), how the processor is doing (governor,
   temperatures, fans, throttling, vulnerabilities, crash dumps) and the memory (modules, ECC, page cache),
   with a notices bar for anything that needs a look. Data: /api/hardware/detail (core/hwdetail.py), every 15 s
   while the page is open. Root actions (governor, power profile, drop page cache) go to /api/hardware/action
   after a confirm dialog. Under these columns the template's Temperatures (every sensor, with its history) and
   GPU cards (glass.js); #/hardware/temperatures scrolls to the temperatures (#/thermals is an alias). */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages, { esc, fmt, icon, ui, bus } = S;
  if (!S.admin) return;

  const I = {
    board: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><rect x="8" y="8" width="8" height="8" rx="1.2"/><path d="M8 3.5V6M12 3.5V6M16 3.5V6M8 18v2.5M12 18v2.5M16 18v2.5M3.5 12H6M18 12h2.5"/>',
    eyeoff: '<path d="M3.5 12s3-6 8.5-6c1.6 0 3 .5 4.2 1.2M20.5 12s-3 6-8.5 6c-1.6 0-3-.5-4.2-1.2"/><path d="M10 10.2a2.6 2.6 0 0 0 3.8 3.6"/><path d="M4 4l16 16"/>',
    eye: '<path d="M3.5 12s3-6 8.5-6 8.5 6 8.5 6-3 6-8.5 6-8.5-6-8.5-6z"/><circle cx="12" cy="12" r="2.6"/>',
    close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    fan: '<circle cx="12" cy="12" r="1.8"/><path d="M12 10.2c0-3.4.6-6.2 3-6.2 2.6 0 2.4 3.8-1.6 6.6M13.8 12c3.4 0 6.2.6 6.2 3 0 2.6-3.8 2.4-6.6-1.6M12 13.8c0 3.4-.6 6.2-3 6.2-2.6 0-2.4-3.8 1.6-6.6M10.2 12c-3.4 0-6.2-.6-6.2-3 0-2.6 3.8-2.4 6.6 1.6"/>',
    broom: '<path d="M14.5 3.5l-4 8"/><path d="M7 11.5h7.5l2 9H5z"/><path d="M9 15.5v5M12.5 15.5v5"/>',
  };
  const st = { el: null, d: null, timer: 0, shown: false, busy: false, showHidden: false, edit: null,
    dismissed: new Set(), hidden: [], loadErr: null };
  try { JSON.parse(sessionStorage.getItem("swz.hwDismissed") || "[]").forEach((x) => st.dismissed.add(x)); } catch (_) { /* no storage */ }
  const q = (sel) => st.el && st.el.querySelector(sel);
  const cap = (t) => String(t || "").charAt(0).toUpperCase() + String(t || "").slice(1);
  const plural = (n, one, many) => `${fmt.num(n)} ${n === 1 ? one : many || one + "s"}`;
  const tempCls = (c, high) => (c == null ? "" : S.lvl(c, high ? high - 10 : 80, high || 92));
  const tempHTML = (c, high) => (c == null ? "–" : `<span class="lv ${tempCls(c, high)}">${fmt.temp(c)}</span>`);
  const dash = (v) => (v == null || v === "" ? `<span class="muted">not reported</span>` : esc(v));
  const KIND = { "bare-metal": "Bare metal", vm: "Virtual machine", container: "Container", unknown: "Unknown" };
  const VULN = { vulnerable: ["crit", "Vulnerable"], unknown: ["warn", "Unknown"], mitigated: ["good", "Mitigated"], unaffected: ["", "Not affected"] };

  /* repaint a card body without losing which <details> are open or where the keyboard focus was */
  function setBody(card, html) {
    const open = {};
    card.querySelectorAll("details[data-k]").forEach((d) => { open[d.dataset.k] = d.open; });
    card.body.innerHTML = html;
    card.querySelectorAll("details[data-k]").forEach((d) => { if (d.dataset.k in open) d.open = open[d.dataset.k]; });
  }
  function focusSel() {
    const a = document.activeElement;
    if (!a || !st.el || !st.el.contains(a) || a === document.body) return null;
    for (const k of ["hide", "unhide", "dismiss", "edit", "apply", "goCard"]) {
      if (a.dataset && a.dataset[k]) return `[data-${k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())}="${CSS.escape(a.dataset[k])}"]`;
    }
    if (a.id) return "#" + CSS.escape(a.id);
    if (a.hasAttribute("data-drop")) return "[data-drop]";
    if (a.classList.contains("hwn-toggle")) return ".hwn-toggle";
    const d = a.tagName === "SUMMARY" && a.parentElement.dataset.k;
    return d ? `details[data-k="${CSS.escape(d)}"] > summary` : null;
  }

  /* ------------------------------------------------------------ notices */
  const NOTICE_TARGET = { throttle: "hwCpu", vuln: "hwCpu", crash: "hwCpu", "cpu-offline": "hwCpu", hot: "hwCpu",
    "ecc-ue": "hwMem", "ecc-ce": "hwMem", "mem-corrupted": "hwMem" };
  const LV_ICON = { crit: "alert", warn: "alert", info: "info" };
  function noticeRow(n, hidden) {
    const target = NOTICE_TARGET[n.id.split(":")[0]];
    const acts = hidden
      ? `<button type="button" class="hwn-btn" data-unhide="${esc(n.id)}" aria-label="Show this notice again: ${esc(n.text)}" title="Show again">${icon(I.eye, 16)}</button>`
      : `<button type="button" class="hwn-btn" data-hide="${esc(n.id)}" aria-label="Hide this notice for good: ${esc(n.text)}" title="Hide (remembered for your login)">${icon(I.eyeoff, 16)}</button>`
        + `<button type="button" class="hwn-btn" data-dismiss="${esc(n.id)}" aria-label="Dismiss for now: ${esc(n.text)}" title="Dismiss until you reload the panel">${icon(I.close, 16)}</button>`;
    return `<li class="hwn ${esc(n.level)}${hidden ? " is-hidden" : ""}"><span class="hwn-ico" aria-hidden="true">${icon(LV_ICON[n.level] || "info", 16)}</span>
      <span class="hwn-txt"><b>${esc(n.text)}</b><span class="sr">${n.level === "crit" ? "(critical)" : n.level === "warn" ? "(warning)" : "(note)"}</span> <span class="muted">${esc(n.detail || "")}</span></span>
      ${target ? `<button type="button" class="pill pop-mini hwn-go" data-go-card="${target}">Show</button>` : ""}<span class="hwn-acts">${acts}</span></li>`;
  }
  function paintNotices() {
    const box = q("#hwNotices"); if (!box || !st.d) return;
    const all = st.d.notices || [], hid = new Set(st.hidden);
    const shown = all.filter((n) => !hid.has(n.id) && !st.dismissed.has(n.id));
    const hiddenNow = all.filter((n) => hid.has(n.id));
    const dismissedNow = all.filter((n) => st.dismissed.has(n.id) && !hid.has(n.id)).length;
    const worst = shown.some((n) => n.level === "crit") ? "crit" : shown.some((n) => n.level === "warn") ? "warn" : "";
    box.className = "glass card hwn-bar" + (worst ? " lv-" + worst : "");
    const head = shown.length ? "" : `<div class="hwn-clear"><span class="ha-dot good" aria-hidden="true"></span><b>${all.length ? "Nothing else needs a look" : "No hardware warnings"}</b>
      <span class="muted">${all.length ? "" : "Throttling, CPU vulnerabilities, memory errors, crash dumps and hot sensors are checked on every refresh."}${dismissedNow ? ` ${plural(dismissedNow, "notice")} dismissed for now.` : ""}</span></div>`;
    box.innerHTML = `<div class="hwn-wrap"><h2 class="sr">Hardware notices</h2>${head}
      ${shown.length ? `<ul class="hwn-list" aria-label="Hardware notices">${shown.map((n) => noticeRow(n, false)).join("")}</ul>` : ""}
      ${hiddenNow.length ? `<button type="button" class="hwn-toggle" aria-expanded="${st.showHidden}" aria-controls="hwnHidden">${icon("chevron", 14)}Hidden notices: ${hiddenNow.length}</button>` : ""}
      ${hiddenNow.length && st.showHidden ? `<ul class="hwn-list hwn-hidden" id="hwnHidden" aria-label="Hidden notices">${hiddenNow.map((n) => noticeRow(n, true)).join("")}</ul>` : ""}</div>`;
  }
  async function saveHidden(next) {
    const prev = st.hidden;
    st.hidden = next.slice(-50); paintNotices();
    try {
      const r = await S.postJSON(S.api.prefs, { hw_hidden: st.hidden });
      st.hidden = Array.isArray(r.hw_hidden) ? r.hw_hidden : st.hidden; paintNotices();
    } catch (e) { st.hidden = prev; paintNotices(); S.toast("Couldn't save that: " + e.message); }
  }
  function onNoticeClick(e) {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.hide) { saveHidden(st.hidden.filter((x) => x !== b.dataset.hide).concat([b.dataset.hide])); S.toast("Hidden. “Hidden notices” brings it back."); }
    else if (b.dataset.unhide) saveHidden(st.hidden.filter((x) => x !== b.dataset.unhide));
    else if (b.dataset.dismiss) {
      st.dismissed.add(b.dataset.dismiss);
      try { sessionStorage.setItem("swz.hwDismissed", JSON.stringify([...st.dismissed])); } catch (_) { /* no storage */ }
      paintNotices();
      const f = q("#hwNotices .hwn-btn, #hwNotices .hwn-toggle"); if (f) f.focus();
    } else if (b.classList.contains("hwn-toggle")) { st.showHidden = !st.showHidden; paintNotices(); const t = q(".hwn-toggle"); if (t) t.focus(); }
    else if (b.dataset.goCard) { const c = q("#" + b.dataset.goCard); if (c) { c.scrollIntoView({ block: "start", behavior: S.calm() ? "auto" : "smooth" }); c.classList.remove("flash"); void c.offsetWidth; c.classList.add("flash"); } }
  }

  /* ------------------------------------------------------------ platform */
  function paintPlatform() {
    const c = q("#hwPlat"); if (!c || !st.d) return;
    const p = st.d.platform || {};
    const type = `${esc(KIND[p.type] || p.type || "Unknown")}${p.hypervisor ? ` <span class="muted">· ${esc(p.hypervisor)}</span>` : ""}`;
    const rows = [
      ["Type", type, p.type === "container" ? "This panel runs inside a container: the hardware figures below belong to the host and some can't be read from here."
        : "Detected with systemd-detect-virt, else the processor's hypervisor flag and the firmware's vendor name."],
    ].concat(!p.dmi ? [] : [
      ["System vendor", dash(p.vendor)], ["Product", dash(p.product)], ["Family", dash(p.family)],
      p.version ? ["Version", esc(p.version)] : null,
      ["Chassis", dash(p.chassis), "The enclosure type the firmware reports (SMBIOS)."],
      ["Board vendor", dash(p.board_vendor)], ["Board", dash(p.board)], ["Board revision", dash(p.board_rev)],
      ["BIOS", dash([p.bios_vendor, p.bios_version].filter(Boolean).join(" · ") || null), "Firmware vendor and version."],
      ["BIOS date", dash(p.bios_date)],
      ["Firmware release", dash(p.bios_release), "The firmware's own release number (SMBIOS BIOS release), useful when comparing with the vendor's download page."],
      p.ec_release ? ["Embedded controller", esc(p.ec_release), "Firmware release of the embedded controller (fans, power buttons, battery on laptops)."] : null,
    ]);
    setBody(c, (p.dmi ? "" : `<p class="hwd-note">${icon("info", 15)}<span>The firmware doesn't describe this machine (no DMI tables): normal for containers and many ARM boards.</span></p>`)
      + ui.kv(rows) + (p.dmi ? `<p class="hw-foot muted">Serial numbers and UUIDs are readable by root only, so they aren't shown.</p>` : ""));
  }

  /* ------------------------------------------------------------ CPU */
  function chipsHTML(list, cls) {
    return `<ul class="hw-chips ${cls || ""}">${list.map(([k, v]) => `<li><span>${esc(k)}</span><b>${v}</b></li>`).join("")}</ul>`;
  }
  function editorHTML(kind, cur, avail) {
    return `<span class="hw-edit"><label class="sr" for="hwSel-${kind}">${kind === "governor" ? "CPU governor" : "Power profile"}</label>
      <select id="hwSel-${kind}">${avail.map((g) => `<option value="${esc(g)}"${g === cur ? " selected" : ""}>${esc(g)}</option>`).join("")}</select>
      <button type="button" class="pill pop-mini" data-apply="${kind}">Apply</button><button type="button" class="hwn-btn" data-cancel aria-label="Cancel">${icon(I.close, 15)}</button></span>`;
  }
  function paintCpu() {
    const c = q("#hwCpu"); if (!c || !st.d) return;
    const cpu = st.d.cpu || {}, act = st.d.actions || {}, g = cpu.governor, pr = cpu.profile;
    c.setSub(cpu.model || "Processor");
    const on = cpu.online || {};
    const topo = [cpu.sockets > 1 ? plural(cpu.sockets, "socket") : null, cpu.cores ? plural(cpu.cores, "core") : null, cpu.threads ? plural(cpu.threads, "thread") : null].filter(Boolean).join(" · ");
    const govVal = !g ? `<span class="muted">no frequency scaling</span>`
      : st.edit === "governor" ? editorHTML("governor", g.current, g.available)
      : `<b>${esc(g.current || "–")}</b>${g.turbo != null ? ` <span class="muted">· Turbo ${g.turbo ? "on" : "off"}</span>` : ""}`
        + (act.governor && g.available.length > 1 && !st.noGov ? ` <button type="button" class="hw-link" data-edit="governor">Change</button>` : "");
    const profVal = !pr ? null : st.edit === "profile" ? editorHTML("profile", pr.current, pr.available)
      : `<b>${esc(pr.current || "–")}</b>${act.profile && pr.available.length > 1 && !st.noProf ? ` <button type="button" class="hw-link" data-edit="profile">Change</button>` : ""}`;
    const t = cpu.temps || {};
    const tempRow = t.package != null || (t.cores || []).length
      ? `${tempHTML(t.package != null ? t.package : t.max, t.high)}${t.max != null && t.package != null ? ` <span class="muted">· max ${fmt.temp(t.max)}</span>` : ""}`
      : `<span class="muted">no CPU sensor${(st.d.platform || {}).type === "vm" ? " (virtual machine)" : ""}</span>`;
    const cores = (t.cores || []);
    const fans = (cpu.fans || {}).fans || [], stopped = (cpu.fans || {}).stopped || 0;
    const th = cpu.throttle || {};
    let thrVal, thrLine = "";
    if (!th.available) thrVal = `<span class="muted">not reported by this CPU</span>`;
    else {
      thrVal = `<span class="lv ${th.active ? "warn" : ""}">Core: <b>${fmt.num(th.core)}</b> / package: <b>${fmt.num(th.package)}</b></span>`;
      const recent = (th.recent_core || 0) + (th.recent_package || 0), mins = Math.round(Math.min(th.window, th.covered) / 60);
      thrLine = `<p class="hw-line ${th.active ? "lv warn" : "muted"}">${th.active ? `${icon("alert", 13)}Throttling now: ` : "Since boot. "}`
        + (th.covered < 60 ? "Recent events are counted from now on." : `${recent ? plural(recent, "event") : "No events"} in the last ${mins} min${th.covered < th.window ? " (watched so far)" : ""}`)
        + `${th.last_change && !th.active ? ` · last ${fmt.agoTs(th.last_change)}` : ""}</p>`;
    }
    const v = cpu.vulns || {}, vc = v.counts || {};
    const vulnVal = !v.available ? `<span class="muted">not reported by this kernel</span>`
      : vc.vulnerable ? `<span class="lv crit"><b>${vc.vulnerable}</b> vulnerable</span>` : vc.unknown ? `<span class="lv warn">${vc.unknown} unknown</span>` : `<span class="lv good">None open</span>`;
    const cr = cpu.crash || {}, nk = (cr.kernel || 0) + (cr.pstore || 0);
    const crashVal = !cr.readable ? `<span class="muted">/var/crash not readable</span>`
      : `<span class="lv ${nk ? "warn" : ""}"><b>${fmt.num(nk)}</b></span>${cr.newest ? ` <span class="muted">· newest ${esc(fmt.time(cr.newest, { year: "numeric", month: "short", day: "numeric" }))}</span>` : ""}${cr.apps ? ` <span class="muted">· ${plural(cr.apps, "app crash report")}</span>` : ""}`;
    const rows = [
      ["Model", esc(cpu.model || "–")],
      ["Microcode", cpu.microcode ? `<code>${esc(cpu.microcode)}</code>` : dash(null), "The processor's firmware patch level, loaded at boot. Vendors fix CPU bugs and security issues with microcode updates (the intel-microcode / amd64-microcode packages)."],
      ["Topology", esc(topo || "–")],
      ["Cores online", on.present ? `<span class="lv ${on.online < on.present ? "warn" : ""}">${on.online} / ${on.present} online</span>${(on.offline || []).length ? ` <span class="muted">· off: ${esc(on.offline.slice(0, 8).join(", "))}${on.offline.length > 8 ? "…" : ""}</span>` : ""}` : "–",
        "Threads the kernel is using out of those present. A thread can be switched off for power, by a boot option, or after a hardware fault."],
      ["Governor", govVal, `How the kernel picks the clock speed${g && g.driver ? ` (driver: ${g.driver}${g.epp ? `, energy preference: ${g.epp}` : ""})` : ""}. performance keeps it high; powersave with intel_pstate or amd-pstate still boosts under load. A change lasts until the next restart.`],
      profVal ? ["Power profile", profVal, "power-profiles-daemon's setting (performance, balanced, power-saver)."] : null,
      ["Temperature", tempRow, `Package is the whole processor, max the hottest core. Above its limit${t.high ? ` (${fmt.temp(t.high)} here)` : ""} the CPU slows itself down (throttles).`],
    ];
    const rows2 = [
      ["Throttle events", thrVal, "How often the CPU had to slow down because it got too hot (the kernel's thermal_throttle counters). A few under heavy load are harmless; a steady stream means cooling trouble."],
      ["Vulnerabilities", vulnVal, "Known processor security issues (Spectre, Meltdown and others) and whether the kernel works around them."],
      ["Kernel crash dumps", crashVal, "Saved after a kernel crash by kdump or systemd-pstore (in /var/crash and /var/lib/systemd/pstore). Application crash reports are counted apart."],
    ];
    const vlist = v.available ? `<details class="hw-more" data-k="vulns"><summary>${vc.mitigated} mitigated · ${vc.unknown} unknown · ${vc.unaffected} not affected</summary>
      <ul class="hw-vlist">${v.list.map((x) => `<li><span class="badge ${VULN[x.state][0]}">${VULN[x.state][1]}</span><b>${esc(x.name.replace(/_/g, " "))}</b><small class="muted">${esc(x.text)}${x.partial ? " (part of it is left open)" : ""}</small></li>`).join("")}</ul></details>` : "";
    setBody(c, ui.kv(rows)
      + (cores.length ? `<details class="hw-more" data-k="cores"${cores.length <= 8 ? " open" : ""}><summary>Per-core temperatures · ${cores.length}</summary>${chipsHTML(cores.map((x) => [x.label, tempHTML(x.c, x.high)]), "two")}</details>` : "")
      + `<div class="hw-sub"><span class="hw-sub-h">${icon(I.fan, 14)}Fans</span>${fans.length ? chipsHTML(fans.map((f) => [f.label, `${fmt.num(f.rpm)} rpm`]), "fans")
        : `<p class="hw-line muted">${stopped ? `${plural(stopped, "fan header")} reading 0 rpm (nothing connected, or stopped).` : "No fan sensors: normal on virtual machines and on servers whose fans the management controller runs."}</p>`}
        ${fans.length && stopped ? `<p class="hw-line muted">${plural(stopped, "more header")} reading 0 rpm.</p>` : ""}</div>`
      + ui.kv(rows2.slice(0, 1)) + thrLine + ui.kv(rows2.slice(1, 2)) + vlist + ui.kv(rows2.slice(2)));
  }

  /* ------------------------------------------------------------ memory */
  function paintMem() {
    const c = q("#hwMem"); if (!c || !st.d) return;
    const m = st.d.memory || {}, e = m.ecc || {}, mods = m.modules, act = st.d.actions || {};
    const installed = m.installed ? `<b>${fmt.bytes(m.installed, 0)}</b>` : mods === null ? `<span class="muted">not known yet</span>` : "–";
    const eccVal = e.available ? `<span class="lv good">Active</span>${e.modes && e.modes.length ? ` <span class="muted">· ${esc(e.modes.join(", "))}</span>` : ""}${e.controllers && e.controllers[0] && e.controllers[0].driver ? ` <span class="muted">· ${esc(e.controllers[0].driver)}</span>` : ""}`
      : `<span class="muted">Not detected</span>`;
    const eccErr = e.available ? `<span class="lv ${e.ue ? "crit" : e.ce ? "warn" : ""}">${fmt.num(e.ce)} corrected · ${fmt.num(e.ue)} uncorrectable</span>` : `<span class="muted">Not exposed</span>`;
    const dimms = m.dimm_temps || [];
    const modsLine = mods ? `Populated: <b>${mods.length}</b>${m.slots ? ` / ${m.slots}` : ""}${m.installed ? ` · ${fmt.bytes(m.installed, 0)}` : ""}` : `<span class="muted">${mods === null ? "waiting for the host collector" : "none reported"}</span>`;
    const rows = [
      ["Visible total", `<b>${fmt.bytes(m.visible, 1)}</b>`, "Memory the kernel can use. It's a little less than what's installed: the firmware, the kernel itself and any integrated graphics reserve some."],
      ["Installed", installed, mods === null ? "Read from the memory modules by swizzin's host collector (it needs root and runs hourly). Run box update on the server if this stays empty." : "The sum of the installed modules, as the firmware lists them."],
      ["Corrupted", m.corrupted == null ? dash(null) : `<span class="lv ${m.corrupted ? "crit" : ""}">${fmt.bytes(m.corrupted)}</span>`, "Memory the kernel took out of use after hardware errors (HardwareCorrupted). Anything above 0 means a module is failing."],
      ["ECC", eccVal, "Error-correcting memory, seen through the kernel's EDAC driver. Not detected means the RAM has no ECC, or the board's EDAC driver isn't loaded."],
      ["ECC errors", eccErr, "Corrected errors were fixed on the fly; a module that keeps producing them is wearing out. Uncorrectable errors mean data was lost: replace that module."],
    ];
    const modTable = mods && mods.length ? `<details class="hw-more hw-kvsum" data-k="modules"><summary><span>Modules</span><span>${modsLine}</span></summary><div class="hw-tbl-wrap"><table class="hw-tbl">
      <thead><tr><th scope="col">Slot</th><th scope="col">Size</th><th scope="col">Type</th><th scope="col">Speed</th><th scope="col">Maker</th><th scope="col">Part</th></tr></thead>
      <tbody>${mods.map((x) => `<tr><td>${esc(x.slot || "–")}</td><td class="num">${x.size ? fmt.bytes(x.size, 0) : "–"}</td><td>${esc(x.type || "–")}</td><td>${esc(x.speed || "–")}</td><td>${esc(x.manufacturer || "–")}</td><td><code>${esc(x.part || "–")}</code></td></tr>`).join("")}</tbody></table></div></details>` : "";
    const ec = (e.dimms || []).filter((x) => x.ce || x.ue);
    setBody(c, ui.kv(rows)
      + (ec.length ? `<ul class="hw-chips">${ec.map((x) => `<li><span>${esc(x.label)}</span><b class="lv ${x.ue ? "crit" : "warn"}">${fmt.num(x.ce || 0)} / ${fmt.num(x.ue || 0)}</b></li>`).join("")}</ul>` : "")
      + `<div class="hw-sub"><span class="hw-sub-h">${icon("thermo", 14)}DIMM temperatures${ui.info("From the memory modules' own sensors (jc42 / spd5118), read by swizzin's sensors collector every 2 minutes.", "DIMM temperatures")}</span>${dimms.length ? chipsHTML(dimms.map((x) => [x.label, tempHTML(x.c, x.limit)]), "two")
        : `<p class="hw-line muted">No DIMM sensors reported. Many modules have none; some need the jc42 or spd5118 driver.</p>`}</div>`
      + (modTable || ui.kv([["Modules", modsLine, "Memory modules the firmware lists (SMBIOS), with their slot, size, type, speed and part number."]]))
      + `<div class="hw-opt"><div class="hw-opt-h"><span class="hw-sub-h">${icon(I.broom, 14)}Optimize memory</span>${ui.info("Linux keeps recently read files in memory (page cache) and gives that memory back the moment a program needs it, so a large cache is healthy. Dropping it only helps to measure disk speed cold or after a big one-off copy; files are read from disk again afterwards.", "Optimize memory")}</div>
        ${ui.kv([["Page cache", `<b>${fmt.bytes(m.cache)}</b>`, "Cached + Buffers in /proc/meminfo."],
                 ["Can be dropped", `${fmt.bytes(m.cache_droppable)}`, "Clean cached file data. Shared memory (tmpfs) and pages still being written aren't dropped."]])}
        ${act.drop_caches && !st.noDrop ? `<button type="button" class="pill hw-drop" data-drop${st.busy ? " disabled" : ""}>${icon(I.broom, 15)}<span>${st.busy ? "Working…" : "Drop page cache"}</span></button>` : ""}</div>`);
  }

  /* ------------------------------------------------------------ actions */
  async function runAction(body, okFmt) {
    st.busy = true; paintMem();
    try {
      const r = await S.postJSON(S.url("api/hardware/action"), body);
      if (r.ok) { S.toast(okFmt ? okFmt(r) : cap(r.message)); st.edit = null; await load(true); return; }
      if (r.unavailable) {
        if (body.action === "governor") st.noGov = true; else if (body.action === "profile") st.noProf = true; else st.noDrop = true;
      }
      S.toast(cap(r.message) || "It didn't work");
    } catch (e) { S.toast("It didn't work: " + e.message); }
    finally {
      st.busy = false; st.edit = null; paint();
      const f = q(body.action === "drop-caches" ? "[data-drop]" : `[data-edit="${body.action}"]`);   // keyboard users stay where they were
      if (f) f.focus({ preventScroll: true });
    }
  }
  async function onCardClick(e) {
    const b = e.target.closest("button"); if (!b || !st.d) return;
    if (b.dataset.edit) { st.edit = b.dataset.edit; paintCpu(); const s = q("#hwSel-" + st.edit); if (s) s.focus(); return; }
    if (b.hasAttribute("data-cancel")) { const k = st.edit; st.edit = null; paintCpu(); const f = q(`[data-edit="${k}"]`); if (f) f.focus(); return; }
    if (b.dataset.apply) {
      const kind = b.dataset.apply, sel = q("#hwSel-" + kind), to = sel && sel.value;
      const cur = kind === "governor" ? (st.d.cpu.governor || {}).current : (st.d.cpu.profile || {}).current;
      if (!to || to === cur) { st.edit = null; paintCpu(); return; }
      const ok = await S.confirm({ title: kind === "governor" ? "Change the CPU governor?" : "Change the power profile?",
        html: kind === "governor"
          ? `Every CPU switches from <b>${esc(cur || "–")}</b> to <b>${esc(to)}</b> right away. It lasts until the server restarts.`
          : `power-profiles-daemon switches from <b>${esc(cur || "–")}</b> to <b>${esc(to)}</b>.`,
        confirm: "Switch to " + to });
      if (ok) runAction({ action: kind, value: to });
      return;
    }
    if (b.hasAttribute("data-drop")) {
      const m = st.d.memory || {};
      const ok = await S.confirm({ title: "Drop the page cache?",
        html: `Writes pending data to disk, then lets go of about <b>${fmt.bytes(m.cache_droppable)}</b> of cached files. Nothing is lost, but apps read from disk again for a while, so the server can feel slower at first.`,
        confirm: "Drop page cache" });
      if (ok) runAction({ action: "drop-caches" }, (r) => (r.freed != null ? `Page cache dropped: ${fmt.bytes(r.freed)} freed` : r.message));
    }
  }

  /* ------------------------------------------------------------ loading */
  function paint() { paintNotices(); paintPlatform(); paintCpu(); paintMem(); meta(); }
  function meta() {
    if (P.current() !== "hardware") return;
    P.setMeta("hardware", st.d ? `Sampled ${fmt.agoTs(st.d.t)}` : st.loadErr ? "Couldn't load" : "Loading…");
  }
  async function load(fresh) {
    clearTimeout(st.timer);
    try {
      const d = await S.getJSON(S.url("api/hardware/detail") + (fresh ? "?fresh=1" : ""));
      st.d = d; st.loadErr = null;
      if (Array.isArray(d.hidden)) st.hidden = d.hidden;
      // a repaint every 15 s must not move the keyboard focus or close an open editor
      const fsel = focusSel();
      paintNotices(); paintPlatform();
      if (!st.edit) paintCpu();
      paintMem(); meta();
      if (fsel && !st.el.contains(document.activeElement)) { const f = q(fsel); if (f) f.focus({ preventScroll: true }); }
      const n = (d.notices || []).filter((x) => x.level !== "info" && !st.hidden.includes(x.id));
      S.nav.badge("hardware", n.length, n.length ? plural(n.length, "hardware warning") : "", n.some((x) => x.level === "crit") ? "crit" : "warn");
    } catch (e) {
      st.loadErr = e.message;
      if (!st.d) ["#hwPlat", "#hwCpu", "#hwMem"].forEach((id) => { const c = q(id); if (c) c.body.innerHTML = ui.empty("Couldn't read the hardware details: " + e.message); });
      meta();
    }
    if (st.shown) st.timer = setTimeout(load, 15000);
  }

  function render(el) {
    st.el = el;
    const bar = document.createElement("section");
    bar.id = "hwNotices"; bar.className = "glass card hwn-bar"; bar.dataset.span = "12";
    bar.setAttribute("aria-label", "Hardware notices");
    bar.innerHTML = `<div class="hwn-wrap"><span class="muted">Checking…</span></div>`;
    const plat = ui.card({ id: "hwPlat", span: 4, stamp: false, icon: I.board, tone: "teal", title: "Platform", subtitle: "What this machine is",
      info: "Read from the firmware's SMBIOS tables (/sys/class/dmi/id), without root." });
    const cpu = ui.card({ id: "hwCpu", span: 4, stamp: false, icon: "cpu", tone: "blue", title: "CPU", subtitle: "Processor",
      tools: `<a class="pill pop-mini" href="#/performance">CPU &amp; Memory →</a>` });
    const mem = ui.card({ id: "hwMem", span: 4, stamp: false, icon: "memory", tone: "violet", title: "Memory", subtitle: "Modules, error correction and cache",
      tools: `<a class="pill pop-mini" href="#/hardware/temperatures">Temperatures ↓</a>` });
    [plat, cpu, mem].forEach((c) => { c.body.innerHTML = `<div class="hw-skel" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>`; });
    [bar, plat, cpu, mem].forEach((c) => el.appendChild(c));
    bar.addEventListener("click", onNoticeClick);
    cpu.addEventListener("click", onCardClick); mem.addEventListener("click", onCardClick);
    cpu.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && st.edit) { e.stopPropagation(); const k = st.edit; st.edit = null; paintCpu(); const f = q(`[data-edit="${k}"]`); if (f) f.focus(); }
    });
    bus.on("refresh", () => { if (st.shown) load(true); });
  }

  P.register({
    id: "hardware", group: "system", order: 45, icon: I.board, title: "Hardware",
    subtitle: "Platform, processor and memory, every temperature sensor and the GPU: throttling, security fixes, ECC and modules.",
    render,
    onShow(el, arg) {
      if (!st.shown) { st.shown = true; load(); st.metaTimer = setInterval(meta, 5000); }
      if (arg === "temperatures") {
        const c = document.getElementById("tpCard");
        if (c) requestAnimationFrame(() => { c.scrollIntoView({ block: "start", behavior: S.calm() ? "auto" : "smooth" }); c.classList.remove("flash"); void c.offsetWidth; c.classList.add("flash"); });
      }
    },
    onHide() { st.shown = false; clearTimeout(st.timer); clearInterval(st.metaTimer); st.edit = null; },
    commands: () => [{ label: "Free memory: drop the page cache", hint: "Hardware", run() { S.go("hardware"); } },
      { label: "Temperatures", hint: "Hardware · every sensor and its history", run() { S.go("hardware", { arg: "temperatures" }); } }],
  });
})();

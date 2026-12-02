/* Storage (System). The template's cards (glass.js) are the filesystems, the drives with their SMART
   detail and the disk history with what's using the disk; this module adds, in this order on the page:
   - RAID arrays (after the filesystems): one card per mdadm array and ZFS pool with its level, health, what it's
     doing (rebuild, resync, check) with progress, speed and time left, where it's mounted, its live I/O, and each
     member disk with its state, temperature, age and SMART verdict. Data: /api/hardware/raid (core/hwdetail.py),
     every 10 s while the page is open and the server has arrays (rebuilds move), else every minute. A server
     without arrays gets one compact line. A member's disk name opens that drive's SMART detail below.
   - Disk I/O history (after the disk history): the standard history panel (SWZ.telemetry, chart.js).
   #/storage/raid scrolls to the arrays (#/raid is an alias), #/storage/<disk> opens a drive's detail. The menu
   badge when an array is degraded or rebuilding comes from the storage data glass.js already loads. */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages, { esc, fmt, icon, ui, bus } = S;
  if (!S.admin) return;

  const I = {
    raid: '<rect x="3.5" y="4" width="17" height="5" rx="1.6"/><rect x="3.5" y="10" width="17" height="5" rx="1.6"/><rect x="3.5" y="16" width="17" height="4.5" rx="1.6"/><path d="M7 6.5h.01M7 12.5h.01M7 18.2h.01"/>',
    folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
    drive: '<rect x="3.5" y="6.5" width="17" height="11" rx="2"/><path d="M3.5 13.5h17M16.5 15.6h.01"/>',
  };
  const STATE = { healthy: ["good", "Healthy"], degraded: ["warn", "Degraded"], critical: ["crit", "Critical"], failed: ["crit", "Failed"] };
  const ACT = { active: ["good", "Active"], rebuilding: ["warn", "Rebuilding"], resync: ["warn", "Resync"], reshape: ["warn", "Reshape"],
    check: ["", "Checking"], repair: ["warn", "Repairing"], pending: ["warn", "Rebuild queued"], "read-only": ["", "Read-only"], inactive: ["crit", "Inactive"] };
  const MEMBER = { active: ["good", "Active"], rebuilding: ["warn", "Rebuilding"], spare: ["", "Spare"], faulty: ["crit", "Faulty"],
    offline: ["warn", "Offline"], blocked: ["crit", "Blocked"], journal: ["", "Journal"] };
  const ACTION_WORD = { recovery: "Recovery", resync: "Resync", reshape: "Reshape", check: "Check", repair: "Repair", resilver: "Resilver", scrub: "Scrub", pending: "Waiting to start" };
  const st = { el: null, d: null, timer: 0, shown: false, err: null, io: null };
  const q = (sel) => st.el && st.el.querySelector(sel);
  const badge = (pair, extra) => `<span class="badge ${pair[0]}">${esc(pair[1])}${extra || ""}</span>`;
  const levelTag = (a) => a.kind === "zfs" ? (a.level || "zfs").toUpperCase().replace(/,/g, " + ") : String(a.level || "").replace(/^raid/i, "RAID").replace(/^linear$/, "Linear");

  function age(h) {
    if (h == null) return null;
    return h >= 8760 ? `${(h / 8760).toFixed(1)} yrs` : h >= 720 ? `${Math.round(h / 730)} mo` : `${fmt.num(h)} h`;
  }
  function memberHTML(m, a) {
    const dr = m.drive, pair = MEMBER[m.state] || ["", m.state];
    const bits = [];
    if (dr) {
      const hot = dr.kind === "NVMe" ? [70, 80] : dr.kind === "HDD" ? [50, 60] : [60, 70];
      if (dr.temp != null) bits.push(`<span class="lv ${S.lvl(dr.temp, hot[0], hot[1])}" title="Temperature">${fmt.temp(dr.temp)}</span>`);
      if (dr.power_on_hours != null) bits.push(`<span title="Powered on for ${fmt.num(dr.power_on_hours)} hours">${age(dr.power_on_hours)}</span>`);
      if (dr.smart) bits.push(dr.healthy === false ? `<span class="lv crit">SMART failed</span>` : `<span class="lv good">SMART OK</span>`);
      else bits.push(`<span class="muted">no SMART data</span>`);
      if (dr.realloc) bits.push(`<span class="lv warn">${icon("alert", 13)}Reallocated sectors: ${fmt.num(dr.realloc)}</span>`);
      if (dr.pending) bits.push(`<span class="lv warn">${icon("alert", 13)}Pending sectors: ${fmt.num(dr.pending)}</span>`);
      if (dr.uncorrectable) bits.push(`<span class="lv crit">${icon("alert", 13)}Uncorrectable: ${fmt.num(dr.uncorrectable)}</span>`);
      if (dr.media_errors) bits.push(`<span class="lv crit">${icon("alert", 13)}Media errors: ${fmt.num(dr.media_errors)}</span>`);
    } else bits.push(`<span class="muted">no SMART data for /dev/${esc(m.disk)}</span>`);
    if (m.zfs_errors && m.errors) bits.push(`<span class="lv warn">errors R/W/C ${esc(m.zfs_errors.read)}/${esc(m.zfs_errors.write)}/${esc(m.zfs_errors.cksum)}</span>`);
    else if (m.errors) bits.push(`<span class="lv warn" title="Read errors md corrected on this member">${fmt.num(m.errors)} corrected read errors</span>`);
    if (m.write_mostly) bits.push(`<span class="muted">write-mostly</span>`);
    const title = dr && dr.model ? `${dr.model}${dr.capacity ? " · " + fmt.bytes(dr.capacity, 1) : ""}` : "";
    return `<li class="rd-mem ${esc(m.state)}"><span class="rd-mico" aria-hidden="true">${icon(I.drive, 16)}</span>
      <span class="rd-mname"><a href="#/storage/${encodeURIComponent(m.disk)}" title="${esc(title ? title + " — " : "")}SMART detail on the Storage page">${esc(m.dev)}</a>${m.slot != null && a.kind === "md" ? `<small class="muted">slot ${m.slot}</small>` : ""}</span>
      ${badge(pair)}<span class="rd-mbits">${bits.join("")}</span></li>`;
  }
  function progressHTML(a) {
    const p = a.progress; if (!p) return "";
    const pct = p.pct, word = ACTION_WORD[p.action] || p.action || "Working";
    const cls = a.activity === "check" ? "" : "warn";
    return `<div class="rd-prog"><div class="rd-prog-h"><span>${esc(word)} in progress</span><b>${pct != null ? pct.toFixed(1) + "%" : "–"}</b></div>
      <div class="rd-bar ${cls}" role="progressbar" aria-label="${esc(word)} of ${esc(a.name)}" aria-valuemin="0" aria-valuemax="100"${pct != null ? ` aria-valuenow="${pct.toFixed(1)}"` : ""}><i style="width:${Math.max(0, Math.min(100, pct || 0)).toFixed(1)}%"></i></div>
      <div class="rd-prog-f muted">${p.speed ? `<span>Speed: <b>${fmt.rate(p.speed)}</b></span>` : ""}${p.eta != null ? `<span>ETA: <b>${fmt.dur(p.eta)}</b></span>` : ""}${p.eta != null ? `<span>done about ${esc(fmt.time(Date.now() / 1000 + p.eta))}</span>` : ""}</div></div>`;
  }
  function arrayCard(a) {
    const sp = STATE[a.state] || ["", a.state], ap = ACT[a.activity] || ["", a.activity];
    const mounts = (a.mounts || []).length ? a.mounts.map((m) => `<code>${esc(m)}</code>`).join(", ") : `<span class="muted">${a.kind === "zfs" ? "ZFS datasets" : "not mounted"}</span>`;
    const size = a.kind === "zfs" && a.size ? `${fmt.bytes(a.alloc)} of ${fmt.bytes(a.size, 1)} · ${a.cap != null ? a.cap + "% full" : ""}` : a.size ? fmt.bytes(a.size, 1) : "–";
    const disks = a.want ? `Active disks: <b>${a.have != null ? a.have : "–"} / ${a.want}</b>` : "";
    const missing = (a.missing_slots || []).map((i) => `<li class="rd-mem missing"><span class="rd-mico" aria-hidden="true">${icon(I.drive, 16)}</span><span class="rd-mname"><span>missing</span><small class="muted">slot ${i}</small></span>${badge(["crit", "Missing"])}<span class="rd-mbits"><span class="muted">no disk in this slot: the array runs without it</span></span></li>`).join("");
    const extra = [];
    if (a.kind === "md") {
      if (a.chunk) extra.push(`chunk ${fmt.bytes(a.chunk, 0)}`);
      if (a.metadata) extra.push(`metadata ${esc(a.metadata)}`);
      if (a.mismatch) extra.push(`<span class="lv warn">${fmt.num(a.mismatch)} mismatched sectors at the last check</span>`);
    } else {
      if (a.frag != null) extra.push(`fragmentation ${a.frag}%`);
      if (a.scan && !a.progress) extra.push(esc(a.scan));
      if (a.errors && !/^No known data errors/i.test(a.errors)) extra.push(`<span class="lv crit">${esc(a.errors)}</span>`);
    }
    const s = document.createElement("section");
    s.className = "glass card rd-card"; s.dataset.span = "6"; s.dataset.arr = a.kind + ":" + a.name;
    s.setAttribute("aria-label", `${a.kind === "zfs" ? "ZFS pool" : "Array"} ${a.name}`);
    s.innerHTML = `<div class="rd-head"><h2><span class="rd-ico" aria-hidden="true">${icon(I.raid, 17)}</span><span>${esc(a.name)}</span></h2><span class="rd-level">${esc(levelTag(a))}</span>
        <span class="grow"></span>${badge(sp)}${badge(ap)}</div>
      <div class="rd-sum"><span>${icon(I.folder, 15)}${mounts}</span><span>${size}</span>${disks ? `<span>${disks}</span>` : ""}${a.kind === "md" ? `<span class="rd-io" data-rdio="${esc(a.name)}" title="Read and written through the array right now">I/O <b>–</b></span>` : ""}</div>
      <ul class="rd-mems" aria-label="Members of ${esc(a.name)}">${(a.members || []).map((m) => memberHTML(m, a)).join("")}${missing}</ul>
      ${!(a.members || []).length && !missing ? ui.empty("No member devices reported") : ""}
      ${progressHTML(a)}
      ${extra.length ? `<p class="rd-extra muted">${extra.join(" · ")}</p>` : ""}`;
    return s;
  }

  function paint() {
    const el = st.el; if (!el) return;
    const sum = q("#rdSum"), d = st.d;
    el.querySelectorAll(".rd-card").forEach((x) => x.remove());
    if (!d) {
      sum.body.hidden = false;
      sum.body.innerHTML = st.err ? ui.empty("Couldn't read the arrays: " + st.err) : `<div class="hw-skel" aria-hidden="true"><i></i><i></i></div>`;
      return;
    }
    const arr = d.arrays || [], hwv = d.hw_volumes || [];
    const n = (k) => arr.filter((a) => a.state === k).length;
    const busy = arr.filter((a) => a.progress).length;
    const hwNote = hwv.length ? `<p class="hw-line muted">${icon("info", 14)} ${hwv.length === 1 ? "A hardware RAID volume" : hwv.length + " hardware RAID volumes"} (${hwv.map((v) => esc(v.name)).join(", ")}) ${hwv.length === 1 ? "is" : "are"} managed by the controller and listed under Drives.</p>` : "";
    sum.classList.toggle("rd-compact", !arr.length);
    ui.setStamp(sum.stampEl, d.t);
    if (!arr.length) {
      // most servers: one compact line, so the drives stay near the top
      sum.setSub(`None on this server: mdadm arrays and ZFS pools would show here with their disks and rebuild progress${d.mdstat ? "" : " (the md driver isn't loaded)"}.`);
      sum.body.innerHTML = hwNote; sum.body.hidden = !hwNote;
      meta(); return;
    }
    sum.body.hidden = false;
    sum.setSub(`${arr.filter((a) => a.kind === "md").length} mdadm · ${arr.filter((a) => a.kind === "zfs").length} ZFS`);
    sum.body.innerHTML = `<div class="rd-counts"><div><small>Arrays detected</small><b>${arr.length}</b></div>
      <div><small>Healthy</small><b class="lv ${arr.length && n("healthy") === arr.length ? "good" : ""}">${n("healthy")}</b></div>
      <div><small>Degraded</small><b class="lv ${n("degraded") ? "warn" : ""}">${n("degraded")}</b></div>
      <div><small>Critical or failed</small><b class="lv ${n("critical") + n("failed") ? "crit" : ""}">${n("critical") + n("failed")}</b></div>
      <div><small>Rebuilding or checking</small><b class="lv ${busy ? "warn" : ""}">${busy}</b></div></div>
      ${hwNote}
      ${!d.smart ? `<p class="hw-line muted">${icon("info", 14)} Member temperatures and SMART need swizzin's SMART collector (<code>swizzin-smart.timer</code>, installed by box update).</p>` : ""}`;
    arr.forEach((a) => el.appendChild(arrayCard(a)));
    paintIO();
    meta();
  }
  // each md array's own read / write right now (ZFS pools aren't block devices the kernel counts)
  function paintIO() {
    const d = (bus.last("live") || {}).data, io = (d && d.disk_io) || {};
    if (!st.el) return;
    st.el.querySelectorAll("[data-rdio]").forEach((x) => {
      const v = io[x.dataset.rdio];
      x.querySelector("b").textContent = v ? `${fmt.rate(v.read)} read · ${fmt.rate(v.write)} write` : "–";
    });
  }
  function meta() {
    if (P.current() !== "storage") return;
    const arr = st.d && st.d.arrays;
    P.setMeta("storage", arr && arr.length ? `Arrays read ${fmt.agoTs(st.d.t)}` : st.err ? "Couldn't read the arrays" : "");
  }
  async function load(fresh) {
    clearTimeout(st.timer);
    // a repaint replaces the cards: put the focus back on the same link afterwards
    const a = document.activeElement, keep = a && st.el && st.el.contains(a) && a.getAttribute("href");
    try { st.d = await S.getJSON(S.url("api/hardware/raid") + (fresh ? "?fresh=1" : "")); st.err = null; } catch (e) { st.err = e.message; }
    paint();
    if (keep) { const f = st.el.querySelector(`a[href="${CSS.escape(keep)}"]`); if (f) f.focus({ preventScroll: true }); }
    if (st.shown) st.timer = setTimeout(load, st.d && (st.d.arrays || []).length ? 10000 : 60000);
  }

  // #/storage/<disk> (from a member above, or a link elsewhere) opens that drive's detail popover once the list is drawn
  function openDrive(dev) {
    let tries = 0;
    const open = () => {
      const row = document.querySelector(`#drives .drive-row[data-dev="${CSS.escape(dev)}"]`);
      if (row) {
        row.scrollIntoView({ block: "center" });      // instantly: the popover is placed under the row
        if (row.getAttribute("aria-expanded") !== "true") row.click();
        row.focus({ preventScroll: true });
      } else if (++tries < 20) setTimeout(open, 250);
    };
    setTimeout(open, 60);
  }
  // #/storage/raid: the arrays section
  function toArrays() {
    const c = q("#rdSum"); if (!c) return;
    requestAnimationFrame(() => { c.scrollIntoView({ block: "start", behavior: S.calm() ? "auto" : "smooth" }); c.classList.remove("flash"); void c.offsetWidth; c.classList.add("flash"); });
  }

  function render(el) {
    st.el = el;
    const sum = ui.card({ id: "rdSum", span: 12, icon: I.raid, tone: "amber", title: "RAID arrays", subtitle: "Checking…",
      info: "Linux software RAID (mdadm) and ZFS pools. Healthy: every disk is in. Degraded: a disk is missing but the data is still protected. Critical: one more failure loses data. Failed: the array can't run.",
      tools: `<a class="pill pop-mini" href="#/hardware">Hardware →</a>` });
    el.appendChild(sum);
    // disk I/O history, after the drives and the disk history (a card of its own on the page, like theirs); what
    // each disk reads, writes and how busy it is right now is on the Drives card
    st.io = S.telemetry.panel("disk", { id: "tm-disk", span: 12, range: "1h" });
    st.io.card.dataset.section = "storage";
    const after = document.getElementById("dkCard") || document.getElementById("drivesCard");
    if (after && after.parentElement === el.parentElement) after.after(st.io.card); else el.appendChild(st.io.card);
    bus.on("refresh", () => { if (st.shown) load(true); });
    let last = 0;
    bus.on("live", () => { if (st.shown && Date.now() - last > 1900) { last = Date.now(); paintIO(); } });
  }

  P.register({
    id: "storage", group: "system", order: 40, icon: "disk", title: "Storage",
    subtitle: "Filesystems, how fast they fill and what's using them, RAID arrays, each drive's health, and disk I/O over time.",
    render,
    onShow(el, arg) {
      if (!st.shown) { st.shown = true; load(); st.io.start(); st.metaTimer = setInterval(meta, 5000); }
      if (arg === "raid") toArrays(); else if (arg) openDrive(arg);
    },
    onHide() { st.shown = false; clearTimeout(st.timer); clearInterval(st.metaTimer); st.io.stop(); },
    commands: () => [{ label: "RAID arrays", hint: "Storage", run: () => S.go("storage", { arg: "raid" }) }],
  });

  // a menu badge when an array needs a look, from the storage data glass.js loads every minute anyway
  bus.on("storage", (s) => {
    const md = ((s && s.raid) || {}).md || [], zfs = ((s && s.raid) || {}).zfs || [];
    const bad = md.filter((a) => a.health === "degraded" || a.health === "inactive").length + zfs.filter((p) => p.health && p.health !== "ONLINE").length;
    const reb = md.filter((a) => a.health === "rebuilding").length;
    S.nav.badge("storage", bad + reb, bad ? `${bad} array${bad === 1 ? "" : "s"} degraded` : reb ? "Rebuilding" : "", bad ? "crit" : "warn");
  });
})();

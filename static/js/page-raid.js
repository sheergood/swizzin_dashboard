/* Software RAID (System Dashboard): one card per mdadm array and ZFS pool: level, health, what it's doing
   (rebuild, resync, check), where it's mounted, and each member disk with its state, temperature, age and SMART
   verdict. Data: /api/hardware/raid (core/hwdetail.py), every 10 s while the page is open (rebuilds move).
   A member's disk name opens that drive's SMART detail on the Storage page. Also: a menu badge when an array
   is degraded (from the Storage data glass.js already loads), and links between Storage and this page. */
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
  const st = { el: null, d: null, timer: 0, shown: false, err: null };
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
      <div class="rd-sum"><span>${icon(I.folder, 15)}${mounts}</span><span>${size}</span>${disks ? `<span>${disks}</span>` : ""}</div>
      <ul class="rd-mems" aria-label="Members of ${esc(a.name)}">${(a.members || []).map((m) => memberHTML(m, a)).join("")}${missing}</ul>
      ${!(a.members || []).length && !missing ? ui.empty("No member devices reported") : ""}
      ${progressHTML(a)}
      ${extra.length ? `<p class="rd-extra muted">${extra.join(" · ")}</p>` : ""}`;
    return s;
  }

  function paint() {
    const el = st.el; if (!el) return;
    const sum = q("#rdSum"), d = st.d;
    el.querySelectorAll(".rd-card, .rd-empty").forEach((x) => x.remove());
    if (!d) {
      sum.body.innerHTML = st.err ? ui.empty("Couldn't read the arrays: " + st.err) : `<div class="hw-skel" aria-hidden="true"><i></i><i></i></div>`;
      return;
    }
    const arr = d.arrays || [], hwv = d.hw_volumes || [];
    const n = (k) => arr.filter((a) => a.state === k).length;
    const busy = arr.filter((a) => a.progress).length;
    sum.setSub(arr.length ? `${arr.filter((a) => a.kind === "md").length} mdadm · ${arr.filter((a) => a.kind === "zfs").length} ZFS` : "None on this server");
    sum.body.innerHTML = `<div class="rd-counts"><div><small>Arrays detected</small><b>${arr.length}</b></div>
      <div><small>Healthy</small><b class="lv ${arr.length && n("healthy") === arr.length ? "good" : ""}">${n("healthy")}</b></div>
      <div><small>Degraded</small><b class="lv ${n("degraded") ? "warn" : ""}">${n("degraded")}</b></div>
      <div><small>Critical or failed</small><b class="lv ${n("critical") + n("failed") ? "crit" : ""}">${n("critical") + n("failed")}</b></div>
      <div><small>Rebuilding or checking</small><b class="lv ${busy ? "warn" : ""}">${busy}</b></div></div>
      ${hwv.length ? `<p class="hw-line muted">${icon("info", 14)} ${hwv.length === 1 ? "A hardware RAID volume" : hwv.length + " hardware RAID volumes"} (${hwv.map((v) => esc(v.name)).join(", ")}) ${hwv.length === 1 ? "is" : "are"} managed by the controller and listed on <a href="#/storage">Storage</a>.</p>` : ""}
      ${arr.length && !d.smart ? `<p class="hw-line muted">${icon("info", 14)} Member temperatures and SMART need swizzin's SMART collector (<code>swizzin-smart.timer</code>, installed by box update).</p>` : ""}`;
    ui.setStamp(sum.stampEl, d.t);
    if (!arr.length) {
      const e = document.createElement("section");
      e.className = "glass card rd-empty"; e.dataset.span = "12";
      e.innerHTML = `<div class="rd-none">${icon(I.raid, 34)}<h2>No software RAID here</h2><p class="muted">mdadm arrays (from <code>/proc/mdstat</code>) and ZFS pools appear here with their member disks, rebuild progress and SMART health. This server has none${d.mdstat ? "" : " (the md driver isn't loaded)"}.</p><a class="pill" href="#/storage">Drives on Storage →</a></div>`;
      el.appendChild(e);
    } else arr.forEach((a) => el.appendChild(arrayCard(a)));
    meta();
  }
  function meta() {
    if (P.current() !== "raid") return;
    P.setMeta("raid", st.d ? `Read ${fmt.agoTs(st.d.t)}` : st.err ? "Couldn't load" : "Loading…");
  }
  async function load(fresh) {
    clearTimeout(st.timer);
    // a repaint replaces the cards: put the focus back on the same link afterwards
    const a = document.activeElement, keep = a && st.el && st.el.contains(a) && a.getAttribute("href");
    try { st.d = await S.getJSON(S.url("api/hardware/raid") + (fresh ? "?fresh=1" : "")); st.err = null; } catch (e) { st.err = e.message; }
    paint();
    if (keep) { const f = st.el.querySelector(`a[href="${CSS.escape(keep)}"]`); if (f) f.focus({ preventScroll: true }); }
    if (st.shown) st.timer = setTimeout(load, 10000);
  }

  function render(el) {
    st.el = el;
    const sum = ui.card({ id: "rdSum", span: 12, icon: I.raid, tone: "amber", title: "Software RAID", subtitle: "Checking…",
      info: "Linux software RAID (mdadm) and ZFS pools. Healthy: every disk is in. Degraded: a disk is missing but the data is still protected. Critical: one more failure loses data. Failed: the array can't run.",
      tools: `<a class="pill pop-mini" href="#/storage">Storage →</a><a class="pill pop-mini" href="#/hardware">Hardware health →</a>` });
    el.appendChild(sum);
    bus.on("refresh", () => { if (st.shown) load(true); });
  }

  P.register({
    id: "raid", group: "system", order: 42, icon: I.raid, title: "Software RAID",
    subtitle: "Every mdadm array and ZFS pool: health, rebuild progress and each member disk.",
    render,
    onShow() { st.shown = true; load(); st.metaTimer = setInterval(meta, 5000); },
    onHide() { st.shown = false; clearTimeout(st.timer); clearInterval(st.metaTimer); },
  });

  /* ------------------------------------------------------------ Storage page: links both ways */
  // a menu badge when an array needs a look, from the storage data glass.js loads every minute anyway
  bus.on("storage", (s) => {
    const md = ((s && s.raid) || {}).md || [], zfs = ((s && s.raid) || {}).zfs || [];
    const bad = md.filter((a) => a.health === "degraded" || a.health === "inactive").length + zfs.filter((p) => p.health && p.health !== "ONLINE").length;
    const reb = md.filter((a) => a.health === "rebuilding").length;
    S.nav.badge("raid", bad + reb, bad ? `${bad} array${bad === 1 ? "" : "s"} degraded` : reb ? "Rebuilding" : "", bad ? "crit" : "warn");
    const head = document.querySelector("#drivesCard .card-head");
    if (head && !head.querySelector(".rd-link") && (md.length || zfs.length)) {
      const a = document.createElement("a");
      a.className = "pill pop-mini rd-link"; a.href = "#/raid"; a.textContent = "Software RAID →";
      head.appendChild(a);
    }
  });
  // #/storage/<disk> (from a member above) opens that drive's detail popover once the list is drawn
  P.onShow("storage", (arg) => {
    if (!arg) return;
    let tries = 0;
    const open = () => {
      const row = document.querySelector(`#drives .drive-row[data-dev="${CSS.escape(arg)}"]`);
      if (row) {
        row.scrollIntoView({ block: "center" });      // instantly: the popover is placed under the row
        if (row.getAttribute("aria-expanded") !== "true") row.click();
        row.focus({ preventScroll: true });
      } else if (++tries < 20) setTimeout(open, 250);
    };
    setTimeout(open, 60);
  });
})();

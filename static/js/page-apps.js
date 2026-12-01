/* App Dashboard (group "apps"): storage, CPU and memory, downloads, then Application Control (every installed app:
   state, version, address, what its service uses, start / stop / restart) and Package Management (every app swizzin
   can install, with the command). Also the Media queue page (the template's media card, glass.js).
   Data: /api/apps/overview and /api/apps/catalogue (core/appdash.py); live CPU / memory, storage and the media queue
   from what glass.js already loads (SWZ.bus). Actions go through the existing /apps/service (panel-systemctl). */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages, { $, esc, fmt, icon, ui, bus, store } = S;
  if (!S.admin) return;

  const IC = {
    stop: '<rect x="5.5" y="5.5" width="13" height="13" rx="2.5"/>',
    external: '<path d="M13.5 4.5h6v6"/><path d="M19.5 4.5L11 13"/><path d="M18 13.5v5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6h5"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    eyeOff: '<path d="M4 4l16 16"/><path d="M9.9 5.8A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6.3 7.4A16.6 16.6 0 0 0 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.3-1"/><path d="M10 10.1a2.8 2.8 0 0 0 3.9 3.9"/>',
    box: '<path d="M12 3l8.5 4.6v8.8L12 21l-8.5-4.6V7.6z"/><path d="M3.5 7.6L12 12.3l8.5-4.7M12 12.3V21"/>',
    sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    queue: '<path d="M4 6.5h16M4 12h16M4 17.5h10"/><path d="M17.5 15.5l2.5 2-2.5 2"/>',
    sort: '<path d="M8 9.5l4-4 4 4M8 14.5l4 4 4-4"/>',
    up: '<path d="M8 13.5l4-4 4 4"/>',
    down: '<path d="M8 10.5l4 4 4-4"/>',
  };
  const ico = (k, n = 16) => icon(IC[k] || k, n);
  const STATE = {
    running: ["Running", "good"], stopped: ["Stopped", ""], failed: ["Failed", "crit"], web: ["Web app", "info"], unknown: ["Checking", ""],
  };
  const st = {
    el: null, shown: false, data: null, timer: 0, seq: 0, firstCpu: false,
    tab: store.get("apps.tab", "control") === "packages" ? "packages" : "control",
    flt: "all", q: "", sort: store.get("apps.sort", "name"), desc: store.get("apps.desc", "0") === "1", page: 1,
    per: +store.get("apps.per", "10") || 10, open: new Set(), reveal: new Set(), busy: {},
    stTab: "system", mount: store.get("apps.mount", ""), cat: null, pkg: { flt: "all", q: "", cat: "all" },
  };
  const q = (sel) => st.el && st.el.querySelector(sel);
  // the app's picture, or its first letter when the panel has none (has = false: don't ask for a missing file)
  const iconBox = (cls, name, img, has) => `<span class="${cls}" data-letter="${esc((name || "?")[0])}">${has === false ? "" : `<img src="${S.iconBase}${encodeURIComponent(img)}.png" alt="" decoding="async" loading="lazy">`}</span>`;

  /* ------------------------------------------------------------ copy */
  async function copy(text, what) {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const t = document.createElement("textarea"); t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
        document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove();
      }
      S.toast(`Copied ${what || "to the clipboard"}`);
    } catch (_) { S.toast("Couldn't copy: select the text and copy it yourself"); }
  }

  /* ============================================================ top row */
  function topHTML() {
    return `
    <section class="glass card ad-stor" data-span="5" id="adStorage" aria-labelledby="adStorage-h">
      <div class="card-head"><div class="ch-main"><h2 id="adStorage-h"><span class="ch-ico tone-amber">${icon("disk", 16)}</span><span class="ch-title">Storage</span>${ui.info("Space on the server's filesystems (System), or each user's disk quota (Quota, when swizzin's quota is installed). Used counts the way df does: space reserved for root isn't free to use.", "Storage")}</h2></div>
        <div class="card-tools"><div class="seg ad-seg" role="tablist" aria-label="Storage view" id="adStTabs"><button type="button" role="tab" aria-selected="true" data-st="system">System</button></div>
        <a class="ad-link" href="#/storage" title="Storage & RAID">Details</a></div></div>
      <div class="card-body ad-stor-body" id="adStBody"><div class="ad-skel"></div></div>
    </section>
    <section class="glass card ad-gauges" data-span="4" id="adGauges" aria-labelledby="adGauges-h">
      <div class="card-head"><div class="ch-main"><h2 id="adGauges-h"><span class="ch-ico tone-blue">${icon("cpu", 16)}</span><span class="ch-title">CPU and memory</span>${ui.info("Live, every 2 seconds. CPU: share of all threads busy. Memory: what programs use (total minus available); cache that Linux can free at once isn't counted.", "CPU and memory")}</h2></div>
        <div class="card-tools"><a class="ad-link" href="#/performance">Details</a></div></div>
      <div class="card-body ad-gauge-row">${gaugeHTML("cpu", "CPU")}${gaugeHTML("mem", "Memory")}</div>
    </section>
    <section class="glass card ad-dl" data-span="3" id="adDl" aria-labelledby="adDl-h">
      <div class="card-head"><div class="ch-main"><h2 id="adDl-h"><span class="ch-ico tone-green">${icon("download", 16)}</span><span class="ch-title">Downloads</span>${ui.info("What Sonarr and Radarr are downloading, by download client, from their queues (updated every minute). The panel can't sign in to the torrent and Usenet clients themselves, so downloads you added there directly aren't counted.", "Downloads")}</h2></div></div>
      <div class="card-body" id="adDlBody"><div class="ad-skel"></div></div>
      <a class="ad-viewall" href="#/media">View all <span aria-hidden="true">›</span></a>
    </section>`;
  }
  function gaugeHTML(id, label) {
    return `<div class="ad-gauge" id="adG-${id}"><div class="ad-g-dial"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="g-track" cx="50" cy="50" r="42"/><circle class="g-arc" cx="50" cy="50" r="42"/></svg>
      <div class="ad-g-val"><b class="ad-g-num">–</b><small>${esc(label)}</small></div></div><div class="ad-g-sub"><span class="s1">&nbsp;</span><span class="s2">&nbsp;</span></div></div>`;
  }
  const ARC = 2 * Math.PI * 42 * 0.75;
  function setGauge(id, pct, lv, s1, s2, label) {
    const g = q("#adG-" + id); if (!g) return;
    const arc = g.querySelector(".g-arc"), v = pct == null ? 0 : Math.max(0, Math.min(100, pct));
    arc.style.strokeDasharray = `${(ARC * v / 100).toFixed(2)} 400`;
    g.className = "ad-gauge " + (lv || "");
    ui.tween(g.querySelector(".ad-g-num"), pct, (x) => x.toFixed(1) + "%");
    g.querySelector(".s1").innerHTML = s1 || "&nbsp;"; g.querySelector(".s2").innerHTML = s2 || "&nbsp;";
    g.setAttribute("role", "img"); g.setAttribute("aria-label", `${label}: ${pct == null ? "unknown" : pct.toFixed(1) + "%"}`);
  }
  function onLive(d) {
    if (!st.el || !d) return;
    const sys = (bus.last("system") || {}).data || {}, c = d.cpu || {}, m = d.mem || {};
    const threads = sys.cpu_threads || (c.cores || []).length || 1;
    setGauge("cpu", c.total, S.lvl(c.total, 75, 92),
      `${c.temp != null ? `<b>${fmt.temp(c.temp)}</b> · ` : ""}${threads} thread${threads === 1 ? "" : "s"}`,
      `Load ${fmt.load(d.load && d.load[0])}${c.freq_avg ? ` · ${fmt.mhz(c.freq_avg)}` : ""}`, "CPU");
    const mp = m.total ? (m.used / m.total) * 100 : null;
    setGauge("mem", mp, S.lvl(mp, 85, 95), `<b>${fmt.bytes(m.used)}</b> used`, `of ${fmt.bytes(m.total, 0)}${m.swap_total ? ` · swap ${fmt.pct((m.swap_used / m.swap_total) * 100)}` : ""}`, "Memory");
  }

  /* ------------------------------------------------------------ storage */
  function quotaOn() { return !!(st.data && st.data.quota && st.data.quota.enabled); }
  function paintStTabs() {
    const box = q("#adStTabs"); if (!box) return;
    const want = quotaOn() ? ["system", "quota"] : ["system"];
    if (!want.includes(st.stTab)) st.stTab = "system";
    const html = want.map((k) => `<button type="button" role="tab" aria-selected="${k === st.stTab}" data-st="${k}">${k === "system" ? "System" : "Quota"}</button>`).join("");
    if (box.dataset.sig !== html) { box.dataset.sig = html; box.innerHTML = html; }
  }
  function onStorage() {
    if (!st.el) return;
    paintStTabs();
    const body = q("#adStBody");
    if (st.stTab === "quota") { body.innerHTML = quotaHTML(); return; }
    const s = (bus.last("storage") || {}).data;
    if (!s) { body.innerHTML = `<div class="ad-skel"></div>`; return; }
    const mounts = (s.mounts || []).filter((m) => m.total > 0);
    if (!mounts.length) { body.innerHTML = ui.empty("The panel couldn't read any filesystem."); return; }
    const pctOf = (m) => (m.used / Math.max(m.used + m.free, 1)) * 100;
    const real = mounts.filter((m) => !m.readonly);
    let m = mounts.find((x) => x.mount === st.mount);
    if (!m) m = (real.length ? real : mounts).slice().sort((a, b) => b.total - a.total)[0];
    const p = pctOf(m), lv = S.lvl(p, 85, 95);
    const fullest = real.map((x) => Object.assign({ p: pctOf(x) }, x)).sort((a, b) => b.p - a.p)[0];
    const pick = mounts.length > 1 ? `<label class="ad-mount"><span class="sr">Filesystem</span><select id="adMount">${mounts.map((x) =>
      `<option value="${esc(x.mount)}"${x.mount === m.mount ? " selected" : ""}>${esc(x.mount)}</option>`).join("")}</select></label>` : `<code class="ad-mount-one">${esc(m.mount)}</code>`;
    body.innerHTML = `
      <div class="ad-st-big"><b>${esc(fmt.bytes(m.used))}</b><span>/ ${esc(fmt.bytes(m.total, 1))}</span>${pick}</div>
      <div class="ad-st-line"><span>Usage${m.readonly ? ` <span class="ad-tag">read-only</span>` : ""}</span><b class="ad-pct ${lv}">${fmt.pct(p, 1)}</b></div>
      <div class="bar ad-st-bar" role="img" aria-label="${esc(m.mount)}: ${fmt.pct(p, 1)} used"><i class="${lv}" style="width:${Math.max(p, .5).toFixed(1)}%"></i></div>
      <div class="ad-st-meta"><span>${icon("disk", 14)} <b>${esc(fmt.bytes(m.free))}</b> free</span><span>${icon("layers", 14)} ${mounts.length} filesystem${mounts.length === 1 ? "" : "s"}</span>
      ${fullest && fullest.mount !== m.mount && fullest.p >= 80 ? `<span class="ad-warnline">Fullest: <code>${esc(fullest.mount)}</code> ${fmt.pct(fullest.p)}</span>` : ""}</div>`;
  }
  function quotaHTML() {
    const qd = st.data && st.data.quota;
    if (!qd || !qd.enabled) return ui.empty("Disk quotas aren't installed on this server (box install quota).");
    const users = (qd.users || []).slice().sort((a, b) => (b.user === S.user) - (a.user === S.user) || a.user.localeCompare(b.user));
    if (!users.length) return ui.empty("No panel users found.");
    return `<div class="ad-quota" role="list">${users.map((u) => {
      if (!u.total) return `<div class="ad-q" role="listitem"><span class="ad-q-u">${esc(u.user)}${u.user === S.user ? ` <small>(you)</small>` : ""}</span><span class="muted">No quota set</span></div>`;
      const p = (u.used / u.total) * 100, lv = u.over ? "crit" : S.lvl(p, 85, 95);
      return `<div class="ad-q" role="listitem"><span class="ad-q-u">${esc(u.user)}${u.user === S.user ? ` <small>(you)</small>` : ""}</span>
        <span class="bar" role="img" aria-label="${esc(u.user)}: ${fmt.pct(p)} of the quota"><i class="${lv}" style="width:${Math.min(100, Math.max(p, .5)).toFixed(1)}%"></i></span>
        <span class="ad-q-v"><b>${esc(fmt.bytes(u.used))}</b> / ${esc(fmt.bytes(u.total, 0))}${u.over ? ` <span class="ad-tag crit">over</span>` : ""}</span></div>`;
    }).join("")}</div><p class="ad-fine">Quota on <code>${esc((users.find((u) => u.fs) || {}).fs || "–")}</code> · checked ${esc(fmt.agoTs(qd.t))}</p>`;
  }

  /* ------------------------------------------------------------ downloads (the *arr queues glass.js loads) */
  const ARRN = { sonarr: "Sonarr", radarr: "Radarr" };
  function onMedia() {
    const body = q("#adDlBody"); if (!body) return;
    const d = (bus.last("media") || {}).data, sum = st.data && st.data.summary;
    const clients = (sum && sum.download_clients) || [];
    if (!d) { body.innerHTML = `<div class="ad-skel"></div>`; return; }
    if (!d.available) {
      body.innerHTML = `<div class="ad-dl-big"><b>–</b><span>active</span></div>${clientChips(clients, {})}
        <p class="ad-fine">${d.reason === "not-configured" ? "Sonarr and Radarr's queues show here once swizzin shares their API keys with the panel: run <code>box update</code>." : "Install Sonarr or Radarr to see what they're downloading here."}</p>`;
      return;
    }
    const queue = d.queue || [], by = {}, apps = {};
    queue.forEach((x) => { const k = (x.client || "Unknown client").trim(); by[k] = (by[k] || 0) + 1; apps[x.app] = (apps[x.app] || 0) + 1; });
    const active = queue.filter((x) => /download/.test(x.state || "") || (x.pct != null && x.pct < 100)).length;
    const bad = (d.apps || []).filter((a) => !a.ok);
    body.innerHTML = `<div class="ad-dl-big"><b>${active}</b><span>active${queue.length !== active ? ` · ${queue.length} queued` : ""}</span></div>
      ${clientChips(clients, by)}
      <p class="ad-fine">${Object.keys(apps).length ? Object.keys(apps).map((a) => `${esc(ARRN[a] || a)} ${apps[a]}`).join(" · ") : "Nothing in Sonarr or Radarr's queue"}${bad.length ? ` · <span class="ad-warnline">${bad.map((a) => `${esc(ARRN[a.name] || a.name)} ${esc(a.error)}`).join(", ")}</span>` : ""}</p>`;
  }
  function clientChips(clients, by) {
    const used = new Set(), chips = [];
    clients.forEach((c) => {
      const key = Object.keys(by).find((k) => k.toLowerCase().replace(/\s/g, "").includes(c.name) || k.toLowerCase().includes(c.pretty.toLowerCase()));
      if (key) used.add(key);
      const n = key ? by[key] : 0, s = STATE[c.state] || STATE.unknown;
      chips.push(`<span class="ad-chip" title="${esc(c.pretty)}: ${esc(s[0])}${key ? ` · ${n} in the queue` : ""}">${iconBox("ad-chip-ico", c.pretty, c.img, c.icon)}<span>${esc(c.pretty)}</span><i class="ad-dot ${s[1]}" aria-hidden="true"></i>${n ? `<b class="ad-count">${n}</b>` : ""}<span class="sr">${esc(s[0])}</span></span>`);
    });
    Object.keys(by).filter((k) => !used.has(k)).forEach((k) => chips.push(`<span class="ad-chip"><span>${esc(k)}</span><b class="ad-count">${by[k]}</b></span>`));
    return chips.length ? `<div class="ad-chips">${chips.join("")}</div>` : `<p class="ad-fine">No download client installed.</p>`;
  }

  /* ============================================================ Application Control */
  function controlHTML() {
    return `<section class="glass card ad-ctl" data-span="12" id="adCtl" role="tabpanel" aria-labelledby="adTab-control">
      <div class="card-head"><div class="ch-main"><h2><span class="ch-ico tone-violet">${ico("sliders", 16)}</span><span class="ch-title">Application Control</span>${ui.info("Every app installed for you. Status is checked every 10 seconds; CPU and memory come from the app's own systemd service (its cgroup), so they include every process it started. Starting, stopping and restarting asks first, and goes through swizzin's panel-systemctl.", "Application Control")}</h2><p class="muted ch-sub" id="adCtlSub">Loading…</p></div>
        <div class="card-tools"><label class="sr" for="adSearch">Search apps</label><input class="search" id="adSearch" type="search" placeholder="Search apps, categories, ports…" autocomplete="off">${ui.stamp(null)}</div></div>
      <div class="ad-bar"><div class="ad-filters" role="group" aria-label="Show" id="adFilters"></div></div>
      <div class="ad-tablewrap" tabindex="-1"><table class="ad-table" aria-describedby="adCtlSub">
        <thead><tr><th class="c-x"><span class="sr">Details</span></th>
          <th class="c-app" data-sort="name">${sortBtn("name", "Application")}</th>
          <th class="c-st" data-sort="status">${sortBtn("status", "Status")}</th>
          <th class="c-ver" data-sort="version">${sortBtn("version", "Version")}</th>
          <th class="c-addr">Address ${ui.info("Where the app is: its port on this server (nginx passes the app's web address to it) and the path under your domain. Hidden until you show it, so screenshots don't give it away.", "Address")}</th>
          <th class="c-use" data-sort="mem">${sortBtn("mem", "Uses")} ${ui.info("Memory the app's service uses (its working set: without file cache the kernel can drop at once) and CPU since the last check, where 100% is one thread fully busy.", "Uses")}</th>
          <th class="c-act"><span>Actions</span></th></tr></thead>
        <tbody id="adRows"><tr><td colspan="7"><div class="ad-skel tall"></div></td></tr></tbody></table></div>
      <div class="ad-foot" id="adFoot"></div>
    </section>`;
  }
  function sortBtn(key, label) {
    return `<button type="button" class="ad-sort" data-sort="${key}">${esc(label)}<span class="ad-sort-i" aria-hidden="true"></span></button>`;
  }
  function paintSortHeads() {
    st.el.querySelectorAll("th[data-sort]").forEach((th) => {
      const on = th.dataset.sort === st.sort, i = th.querySelector(".ad-sort-i");
      th.setAttribute("aria-sort", on ? (st.desc !== (th.dataset.sort === "mem") ? "descending" : "ascending") : "none");
      i.innerHTML = on ? ico(st.desc !== (th.dataset.sort === "mem") ? "down" : "up", 13) : ico("sort", 13);
      th.classList.toggle("on", on);
    });
  }
  const FLT = [["all", "All"], ["running", "Running"], ["stopped", "Stopped"], ["updates", "Updates"]];
  function paintFilters(c) {
    const box = q("#adFilters"); if (!box) return;
    const html = FLT.map(([k, l]) => `<button type="button" class="ad-f ad-f-${k}" data-f="${k}" aria-pressed="${st.flt === k}"><i class="ad-dot ${k === "running" ? "good" : k === "stopped" ? (c && c.failed ? "crit" : "") : k === "updates" ? "warn" : "info"}" aria-hidden="true"></i>${l}<span class="ad-fc">${c ? c[k] : "–"}</span></button>`).join("")
      + (c && c.failed ? `<span class="ad-failnote" role="status">${ico("alert", 14)} ${c.failed} failed</span>` : "");
    if (box.dataset.sig !== html) { box.dataset.sig = html; box.innerHTML = html; }
  }
  function verText(v) { return v ? (/^\d/.test(v) ? v : v) : ""; }
  function addrHTML(r) {
    if (!r.port && !r.path && !r.socket) return `<span class="muted">–</span>`;
    const shown = st.reveal.has(r.name);
    const val = [r.port ? `:${r.port}` : r.socket ? "socket" : "", r.path || ""].filter(Boolean).join(" ");
    return `<span class="ad-addr"><span class="ad-addr-v${shown ? "" : " masked"}" ${shown ? "" : 'aria-hidden="true"'}>${shown ? esc(val) : "•••••"}</span>${shown ? "" : `<span class="sr">hidden</span>`}
      <button type="button" class="ad-ib" data-a="reveal" data-fk="${esc(r.name)}:reveal" aria-pressed="${shown}" aria-label="${shown ? "Hide" : "Show"} the address of ${esc(r.pretty)}" title="${shown ? "Hide" : "Show"}">${ico(shown ? "eyeOff" : "eye", 15)}</button>
      <button type="button" class="ad-ib" data-a="copy" data-fk="${esc(r.name)}:copy" aria-label="Copy the address of ${esc(r.pretty)}" title="Copy ${r.url ? "the link" : "the port"}">${icon("copy", 15)}</button></span>`;
  }
  function useHTML(r) {
    if (!r.measured) return `<span class="muted" title="${r.state === "web" ? "A page nginx serves: no service of its own" : r.state === "running" ? "No cgroup to read for this service" : "Not running"}">–</span>`;
    const cpu = r.cpu == null ? (r.state === "running" ? `<span class="muted">measuring…</span>` : "") : `<b>${fmt.pct(r.cpu, r.cpu < 10 ? 1 : 0)}</b> CPU`;
    return `<span class="ad-use"><span><b>${esc(fmt.bytes(r.mem))}</b></span><small>${cpu}</small></span>`;
  }
  function actHTML(r) {
    const b = st.busy[r.name], P2 = esc(r.pretty);
    const open = r.url ? `<a class="ad-ab" href="${esc(r.url)}" target="_blank" rel="noopener" data-fk="${esc(r.name)}:open" aria-label="Open ${P2} in a new tab" title="Open in a new tab">${ico("external", 16)}</a>` : `<span class="ad-ab ghost" aria-hidden="true"></span>`;
    if (!r.controllable) return `<span class="ad-acts"><span class="ad-ab ghost" aria-hidden="true"></span><span class="ad-ab ghost" aria-hidden="true"></span>${open}</span>`;
    if (b) return `<span class="ad-acts" role="status"><span class="ad-spin" aria-hidden="true"></span><span class="ad-busy">${esc({ start: "Starting", stop: "Stopping", restart: "Restarting", enable: "Enabling", disable: "Disabling" }[b] || "Working")}…</span>${open}</span>`;
    const run = r.state === "running";
    return `<span class="ad-acts">
      ${run ? `<button type="button" class="ad-ab stop" data-a="stop" data-fk="${esc(r.name)}:stop" aria-label="Stop ${P2}" title="Stop">${ico("stop", 16)}</button>`
        : `<button type="button" class="ad-ab start" data-a="start" data-fk="${esc(r.name)}:start" aria-label="Start ${P2}" title="Start">${icon("play", 16)}</button>`}
      <button type="button" class="ad-ab" data-a="restart" data-fk="${esc(r.name)}:restart" aria-label="Restart ${P2}" title="${run ? "Restart" : "Start it first"}"${run ? "" : " disabled"}>${icon("refresh", 16)}</button>
      ${open}</span>`;
  }
  function rowHTML(r) {
    const s = STATE[r.state] || STATE.unknown, open = st.open.has(r.name), id = "adD-" + r.name;
    const upd = r.job === "running" ? `<span class="ad-tag info">Updating…</span>` : r.update ? `<a class="ad-tag warn" href="#/updates" title="${esc(r.latest ? "Newest: " + r.latest : "")}">Update</a>` : r.held ? `<span class="ad-tag" title="Held at ${esc(r.held.version || "")}">Held</span>` : "";
    return `<tr class="ad-row${open ? " open" : ""}${r.state === "failed" ? " failed" : ""}" data-app="${esc(r.name)}">
      <td class="c-x"><button type="button" class="ad-x" data-a="expand" data-fk="${esc(r.name)}:expand" aria-expanded="${open}" aria-controls="${id}" aria-label="${open ? "Hide" : "Show"} details for ${esc(r.pretty)}">${icon("chevron", 16)}</button></td>
      <td class="c-app"><span class="ad-app">${iconBox("app-icon ad-ico", r.pretty, r.img, r.icon)}<span class="ad-app-t"><b>${esc(r.pretty)}</b><span class="ad-cat cat-${esc(r.category)}">${esc(r.category_label)}</span></span></span></td>
      <td class="c-st"><span class="badge ${s[1]}">${s[0]}</span>${r.state === "stopped" && r.enabled ? `<span class="ad-sub warnc" title="Set to start at boot, but not running">should be running</span>` : ""}</td>
      <td class="c-ver"><span class="ad-ver">${r.version ? `<code>${esc(verText(r.version))}</code>` : `<span class="muted" title="The update check doesn't follow this app's version">–</span>`}${upd}</span></td>
      <td class="c-addr">${addrHTML(r)}</td>
      <td class="c-use">${useHTML(r)}</td>
      <td class="c-act">${actHTML(r)}</td></tr>
      ${open ? `<tr class="ad-detail" id="${id}"><td colspan="7">${detailHTML(r)}</td></tr>` : ""}`;
  }

  /* expanded row: last 24 hours, what the service uses, the service itself, updates */
  function cellClass(c) {
    if (!c || !c.expected) return "off";
    const x = c.up / c.expected;
    return x >= 0.999 ? "ok" : x >= 0.5 ? "part" : "down";
  }
  function detailHTML(r) {
    const u = r.uptime, s = STATE[r.state] || STATE.unknown;
    const pct = u && u.pct != null ? (u.pct >= 99.995 ? "100%" : u.pct.toFixed(u.pct >= 99 ? 2 : 1) + "%") : "–";
    const strip = u && u.hours && u.hours.length ? `<span class="up-strip ad-strip" data-app="${esc(r.name)}" role="img" aria-label="${esc(r.pretty)}: ${pct} up in the last 24 hours">${u.hours.map((c, i) => `<i class="uc ${cellClass(c)}" data-h="${i}"></i>`).join("")}</span>
      <div class="ad-strip-x" aria-hidden="true"><span>24 h ago</span><span>now</span></div>` : `<p class="ad-fine">No samples yet: the panel checks every minute, and the strip fills in over a day.</p>`;
    const since = r.since ? `${fmt.time(r.since, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} <span class="muted">(${esc(fmt.agoTs(r.since))})</span>` : "–";
    const verRow = r.version || r.latest ? [
      ["Installed", r.version ? `<code>${esc(r.version)}</code>` : "–"],
      ["Newest", r.latest ? `<code>${esc(r.latest)}</code>` : "–"],
      ["Status", r.job === "running" ? "Updating now" : r.held ? `Held at <code>${esc(r.held.version || r.version || "")}</code>` : r.update ? (r.update_action === "notify" ? "Newer version out (update it yourself)" : `<b class="warnc">Update available</b>`) : "Up to date"],
      ["Checked", r.checked ? esc(fmt.agoTs(r.checked)) : "–"],
    ] : null;
    return `<div class="ad-det">
      <div class="ad-det-b"><div class="ad-det-h">Last 24 hours ${ui.info("Whether the app was running, checked once a minute by the panel. Green: running all hour; amber: down part of the hour; red: down most of it; grey: stopped on purpose, or the panel wasn't running.", "Last 24 hours")}<b class="ad-det-pct">${pct}</b></div>${strip}</div>
      <div class="ad-det-b"><div class="ad-det-h">Uses now</div>${ui.kv([
        ["CPU", r.cpu != null ? `<b>${fmt.pct(r.cpu, 1)}</b> <span class="muted">of one thread</span>` : r.measured && r.state === "running" ? `<span class="muted">measuring…</span>` : "–", "CPU time the service used since the last check (about 10 seconds), as a share of one thread."],
        ["Memory", r.mem != null ? `<b>${esc(fmt.bytes(r.mem))}</b>` : "–", "The service's working set: its memory without the file cache the kernel can drop at once."],
        ["File cache", r.cache != null ? esc(fmt.bytes(r.cache)) : "–", "File data the kernel cached for this service (a torrent client's can be large). It's freed as soon as anything else needs the memory."],
        ["Processes", r.tasks != null ? fmt.num(r.tasks) : "–", "Tasks (processes and threads) in the service's cgroup."],
      ])}${r.measured ? "" : `<p class="ad-fine">${r.state === "web" ? "A page nginx serves: it has no service of its own." : "Nothing to measure while the service isn't running."}</p>`}</div>
      <div class="ad-det-b"><div class="ad-det-h">Service</div>${ui.kv([
        ["Unit", r.unit ? `<code title="${esc(r.unit)}">${esc(r.unit.replace(/\.service$/, ""))}</code>` : "none (web app)", "The systemd service that runs the app (.service)."],
        ["State", `${esc(s[0])}${r.sub && r.sub !== "running" && r.sub !== "dead" ? ` <span class="muted">(${esc(r.sub)})</span>` : ""}`],
        [r.state === "running" ? "Running since" : "Stopped since", since, "When systemd last started (or stopped) the service: the last restart."],
        ["Restarted by systemd", r.restarts != null ? fmt.num(r.restarts) : "–", "How often systemd restarted the service by itself after it stopped unexpectedly, since it was last started by hand or the server booted."],
      ])}${r.controllable ? `<label class="ad-boot"><span>Start at boot</span><span class="switch"><input type="checkbox" data-a="boot" data-fk="${esc(r.name)}:boot"${r.enabled ? " checked" : ""} aria-label="Start ${esc(r.pretty)} at boot"><i></i></span></label>` : ""}</div>
      <div class="ad-det-b"><div class="ad-det-h">Updates</div>${verRow ? ui.kv(verRow) : `<p class="ad-fine">swizzin's update check doesn't follow this app. <code>box update</code> keeps swizzin's own scripts current; the app updates itself or with its packages.</p>`}
        <a class="ad-link" href="#/updates">Open in Updates <span aria-hidden="true">›</span></a></div>
    </div>`;
  }

  function paintControl() {
    const d = st.data; if (!d || !st.el) return;
    const sm = d.summary || {};
    q("#adCtlSub").textContent = `${sm.installed || 0} installed · ${sm.running || 0} running · ${(sm.stopped || 0) + (sm.failed || 0)} stopped${sm.failed ? ` (${sm.failed} failed)` : ""}${sm.updates ? ` · ${sm.updates} update${sm.updates === 1 ? "" : "s"}` : ""}`;
    paintFilters(d.counts); paintSortHeads();
    const fk = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.fk;
    const body = q("#adRows");
    body.innerHTML = d.rows.length ? d.rows.map(rowHTML).join("") : `<tr><td colspan="7">${ui.empty(st.q ? `No app matches “${st.q}”.` : st.flt === "updates" ? "Every app is up to date (as of the last update check)." : st.flt === "stopped" ? "Nothing is stopped." : st.flt === "running" ? "Nothing is running." : "No apps installed yet: see Package Management.")}</td></tr>`;
    if (fk) { const el = body.querySelector(`[data-fk="${CSS.escape(fk)}"]`); if (el) el.focus({ preventScroll: true }); }
    const a = d.total ? (d.page - 1) * d.per + 1 : 0, b = Math.min(d.page * d.per, d.total);
    q("#adFoot").innerHTML = `<span class="ad-show" role="status">Showing <b>${a}–${b}</b> of <b>${d.total}</b> ${d.total === 1 ? "app" : "apps"}</span>
      <span class="ad-pager"><label>Per page <select id="adPer">${[10, 25, 50].map((n) => `<option${n === d.per ? " selected" : ""}>${n}</option>`).join("")}</select></label>
      <button type="button" class="ad-pb" data-pg="1" aria-label="First page"${d.page <= 1 ? " disabled" : ""}>«</button>
      <button type="button" class="ad-pb" data-pg="${d.page - 1}" aria-label="Previous page"${d.page <= 1 ? " disabled" : ""}>‹</button>
      <span class="ad-pn">Page ${d.page} / ${d.pages}</span>
      <button type="button" class="ad-pb" data-pg="${d.page + 1}" aria-label="Next page"${d.page >= d.pages ? " disabled" : ""}>›</button>
      <button type="button" class="ad-pb" data-pg="${d.pages}" aria-label="Last page"${d.page >= d.pages ? " disabled" : ""}>»</button></span>`;
    ui.setStamp(st.el.querySelector("#adCtl .stamp"), d.t);
    P.setMeta("apps", `${sm.installed || 0} apps · ${sm.running || 0} running${sm.failed ? ` · ${sm.failed} failed` : ""}`);
  }

  async function load(soon) {
    if (!st.shown) return;
    clearTimeout(st.timer);
    const my = ++st.seq;
    const qs = new URLSearchParams({ filter: st.flt, q: st.q, sort: st.sort, desc: st.desc ? "1" : "0", page: st.page, per: st.per });
    try {
      const d = await S.getJSON(S.url("api/apps/overview?" + qs));
      if (my !== st.seq) return;                    // a newer request (typing, paging) is on its way
      st.data = d; st.page = d.page;
      paintControl(); onMedia(); paintStTabs(); if (st.stTab === "quota") onStorage();
      // CPU needs two reads of the service's counter: ask again soon the first time
      if (!st.firstCpu) { st.firstCpu = true; st.timer = setTimeout(load, 4600); return; }
    } catch (e) {
      if (my !== st.seq) return;
      if (!st.data) q("#adRows").innerHTML = `<tr><td colspan="7">${ui.empty("Couldn't load the apps: " + e.message)}</td></tr>`;
      else S.toast("Couldn't refresh the apps: " + e.message);
    }
    if (st.shown) st.timer = setTimeout(load, soon || (document.hidden ? 60000 : 10000));
  }

  /* start / stop / restart / start at boot: the same /apps/service the Applications card uses (panel-systemctl) */
  const VERB = {
    start: ["Start", "started", "It starts now; it'll be up in a few seconds."],
    stop: ["Stop", "stopped", "It stops until you start it again (or the server restarts, if it starts at boot). Anyone using it is cut off."],
    restart: ["Restart", "restarted", "It stops and starts again; anyone using it is cut off for a moment."],
    enable: ["Enable", "set to start at boot and started", "It starts now and every time the server boots."],
    disable: ["Disable", "stopped and won't start at boot", "It stops now and won't start when the server boots."],
  };
  async function service(app, fn) {
    const r = await fetch(S.api.service, { method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
      body: JSON.stringify({ application: app, function: fn }) });
    if (r.status === 401) { location.reload(); throw new Error("signed out"); }
    const txt = (await r.text()).trim();
    if (!r.ok) throw new Error(r.status === 403 ? "the panel refused the request: reload the page and try again" : `the panel answered ${r.status}`);
    if (txt === "0" || txt === "") return;
    const code = /^\d+$/.test(txt) ? +txt : null;
    if (code === null) throw new Error(txt.slice(0, 160));
    throw new Error({
      1: "it didn't work. If it keeps failing, run box update on the server to enable app control from the panel",
      2: "the server refused this request",
      3: "this service is managed outside the panel",
      4: "systemd is busy with this service: try again in a moment",
      5: "systemd doesn't know this service (is it installed?)",
    }[code] || `systemctl ended with code ${code}`);
  }
  async function act(r, fn) {
    const [verb, past, what] = VERB[fn];
    const ok = await S.confirm({ title: `${verb} ${r.pretty}?`, html: `<p>${esc(what)}</p><p class="muted">Service <code>${esc(r.unit || r.name)}</code></p>`,
      confirm: verb, danger: fn === "stop" || fn === "disable" });
    if (!ok) return false;
    st.busy[r.name] = fn; paintControl();
    let done = false;
    try { await service(r.name, fn); S.toast(`${r.pretty} ${past}`); done = true; }
    catch (e) { S.toast(`Couldn't ${verb.toLowerCase()} ${r.pretty}: ${e.message}`, "crit"); }
    delete st.busy[r.name];
    load(4000);
    return done;
  }
  const rowOf = (name) => st.data && st.data.rows.find((r) => r.name === name);

  /* ============================================================ Package Management */
  function pkgHTML() {
    return `<section class="glass card ad-pkg" data-span="12" id="adPkg" role="tabpanel" aria-labelledby="adTab-packages" hidden>
      <div class="card-head"><div class="ch-main"><h2><span class="ch-ico tone-teal">${ico("box", 16)}</span><span class="ch-title">Package Management</span>${ui.info("Every app swizzin can install, and which are installed (swizzin leaves a /install/.<app>.lock for each). Installing needs root, so it's done in a terminal on the server, not from the panel.", "Package Management")}</h2><p class="muted ch-sub" id="adPkgSub">Loading…</p></div>
        <div class="card-tools"><label class="sr" for="adPkgSearch">Search the catalogue</label><input class="search" id="adPkgSearch" type="search" placeholder="Search apps…" autocomplete="off"></div></div>
      <div class="ad-howto">${icon("info", 16)}<p>To install an app, sign in to the server over SSH and run its command: <code>sudo box install &lt;app&gt;</code>. swizzin sets it up behind nginx with your login, and it appears here and in Apps. <code>sudo box remove &lt;app&gt;</code> takes it off again.</p></div>
      <div class="ad-bar"><div class="ad-filters" role="group" aria-label="Show" id="adPkgF"></div>
        <label class="ad-catpick">Category <select id="adPkgCat"><option value="all">All categories</option></select></label></div>
      <div class="ad-pkgs" id="adPkgList" role="list"><div class="ad-skel tall"></div></div>
    </section>`;
  }
  async function loadCatalogue() {
    if (st.cat) return paintPkgs();
    try { st.cat = await S.getJSON(S.url("api/apps/catalogue")); }
    catch (e) { q("#adPkgList").innerHTML = ui.empty("Couldn't load the catalogue: " + e.message); return; }
    q("#adPkgCat").innerHTML = `<option value="all">All categories</option>` + st.cat.categories.map((c) => `<option value="${esc(c.key)}">${esc(c.label)} (${c.count})</option>`).join("");
    paintPkgs();
  }
  function paintPkgs() {
    const c = st.cat; if (!c || !st.el) return;
    const f = st.pkg, qq = f.q.toLowerCase();
    const inCat = c.apps.filter((a) => (f.cat === "all" || a.category === f.cat) && (!qq || (a.name + " " + a.pretty + " " + a.desc + " " + a.category_label).toLowerCase().includes(qq)));
    const n = { all: inCat.length, installed: inCat.filter((a) => a.installed).length, available: inCat.filter((a) => !a.installed).length };
    const list = inCat.filter((a) => f.flt === "all" || (f.flt === "installed") === a.installed);
    q("#adPkgSub").textContent = `${c.installed} installed · ${c.available} available${c.source === "builtin" ? " · the panel's own list (it can't read swizzin's install scripts here)" : ""}`;
    q("#adPkgF").innerHTML = [["all", "All"], ["installed", "Installed"], ["available", "Available"]].map(([k, l]) =>
      `<button type="button" class="ad-f" data-pf="${k}" aria-pressed="${f.flt === k}"><i class="ad-dot ${k === "installed" ? "good" : k === "available" ? "info" : ""}" aria-hidden="true"></i>${l}<span class="ad-fc">${n[k]}</span></button>`).join("");
    q("#adPkgList").innerHTML = list.length ? list.map((a) => `<div class="ad-pk${a.installed ? " inst" : ""}" role="listitem">
      <div class="ad-pk-top">${iconBox("app-icon ad-ico", a.pretty, a.name, a.icon)}<div class="ad-pk-t"><b>${esc(a.pretty)}</b><span class="ad-cat cat-${esc(a.category)}">${esc(a.category_label)}</span></div>
        ${a.installed ? `<span class="badge good">Installed</span>` : `<span class="badge">Available</span>`}</div>
      <p class="ad-pk-d">${esc(a.desc || "")}</p>
      ${a.installed ? `<div class="ad-pk-row">${a.url ? `<a class="ad-link" href="${esc(a.url)}" target="_blank" rel="noopener">Open ${ico("external", 13)}</a>` : ""}${(S.apps || []).some((x) => x.name === a.name) ? `<button type="button" class="ad-link" data-manage="${esc(a.name)}">In Application Control <span aria-hidden="true">›</span></button>` : `<span class="ad-fine">Part of the server's setup</span>`}</div>`
        : `<div class="ad-cmd"><code>${esc(a.command)}</code><button type="button" class="ad-ib" data-copy="${esc(a.command)}" aria-label="Copy: ${esc(a.command)}" title="Copy the command">${icon("copy", 15)}</button></div>`}
    </div>`).join("") : ui.empty(qq ? `Nothing in the catalogue matches “${f.q}”.` : "Nothing here.");
  }

  /* ============================================================ the page */
  function setTab(tab, focus) {
    st.tab = tab; store.set("apps.tab", tab);
    st.el.querySelectorAll(".ad-tab").forEach((b) => { const on = b.dataset.tab === tab; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    q("#adCtl").hidden = tab !== "control"; q("#adPkg").hidden = tab !== "packages";
    const up = $("uptimeCard"); if (up) up.classList.toggle("ad-offtab", tab !== "control");
    if (tab === "packages") loadCatalogue();
  }
  let qTimer = 0;
  function render(el) {
    st.el = el;
    el.innerHTML = topHTML()
      + `<div class="ad-tabs" data-span="12" role="tablist" aria-label="App Dashboard">
          <button type="button" class="ad-tab" role="tab" id="adTab-control" data-tab="control" aria-controls="adCtl">${ico("sliders", 16)}Application Control</button>
          <button type="button" class="ad-tab" role="tab" id="adTab-packages" data-tab="packages" aria-controls="adPkg">${ico("box", 16)}Package Management</button></div>`
      + controlHTML() + pkgHTML();
    setTab(st.tab);

    q("#adStTabs").addEventListener("click", (e) => { const b = e.target.closest("[data-st]"); if (!b) return; st.stTab = b.dataset.st; onStorage(); });
    q("#adStBody").addEventListener("change", (e) => { if (e.target.id === "adMount") { st.mount = e.target.value; store.set("apps.mount", st.mount); onStorage(); } });
    const tabs = q(".ad-tabs");
    tabs.addEventListener("click", (e) => { const b = e.target.closest(".ad-tab"); if (b) setTab(b.dataset.tab); });
    tabs.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
      e.preventDefault(); setTab(st.tab === "control" ? "packages" : "control", true);
    });
    q("#adSearch").addEventListener("input", (e) => {
      clearTimeout(qTimer); qTimer = setTimeout(() => { st.q = e.target.value.trim(); st.page = 1; load(); }, 220);
    });
    q("#adFilters").addEventListener("click", (e) => { const b = e.target.closest("[data-f]"); if (!b) return; st.flt = b.dataset.f; st.page = 1; load(); });
    q("#adCtl thead").addEventListener("click", (e) => {
      const b = e.target.closest("button.ad-sort"); if (!b) return;
      const k = b.dataset.sort;
      if (st.sort === k) st.desc = !st.desc; else { st.sort = k; st.desc = false; }
      store.set("apps.sort", st.sort); store.set("apps.desc", st.desc ? "1" : "0"); load();
    });
    q("#adFoot").addEventListener("click", (e) => { const b = e.target.closest("[data-pg]"); if (!b || b.disabled) return; st.page = +b.dataset.pg; load(); });
    q("#adFoot").addEventListener("change", (e) => { if (e.target.id === "adPer") { st.per = +e.target.value; store.set("apps.per", String(st.per)); st.page = 1; load(); } });
    const rows = q("#adRows");
    rows.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-a]"); if (!b || b.tagName === "INPUT") return;
      const tr = b.closest("tr"), name = tr && (tr.dataset.app || (tr.previousElementSibling && tr.previousElementSibling.dataset.app));
      const r = rowOf(name); if (!r) return;
      const a = b.dataset.a;
      if (a === "expand") { if (st.open.has(name)) st.open.delete(name); else st.open.add(name); paintControl(); return; }
      if (a === "reveal") { if (st.reveal.has(name)) st.reveal.delete(name); else st.reveal.add(name); paintControl(); return; }
      if (a === "copy") { copy(r.url || (r.port ? String(r.port) : r.path || ""), r.url ? "the link" : "the port"); return; }
      if (a === "start" || a === "stop" || a === "restart") act(r, a);
    });
    rows.addEventListener("change", async (e) => {
      const inp = e.target.closest('[data-a="boot"]'); if (!inp) return;
      const name = inp.closest("tr").previousElementSibling.dataset.app, r = rowOf(name), want = inp.checked;
      inp.checked = !want;                        // only flips once it really happened
      if (r && await act(r, want ? "enable" : "disable")) inp.checked = want;
    });
    // the uptime strip: what each hour was
    const HR = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric" });
    rows.addEventListener("pointermove", (e) => {
      const cell = e.target.closest(".ad-strip .uc"); if (!cell) { S.tip.hide(); return; }
      const r = rowOf(cell.parentElement.dataset.app); if (!r || !r.uptime) return;
      const i = +cell.dataset.h, c = r.uptime.hours[i], start = Math.floor(Date.now() / 3600000) * 3600 - (23 - i) * 3600;
      const what = !c ? "No data (the panel wasn't running)" : !c.expected ? "Stopped and disabled on purpose" : `Running ${c.up} of ${c.expected} minutes checked`;
      S.tip.show(`<div class="t-title">${esc(r.pretty)} · ${esc(HR.format(new Date(start * 1000)))}</div><div class="t-row"><span>${esc(what)}</span></div>`, e.clientX, e.clientY);
    });
    rows.addEventListener("pointerleave", () => S.tip.hide());

    const pk = q("#adPkg");
    q("#adPkgSearch").addEventListener("input", (e) => { st.pkg.q = e.target.value.trim(); paintPkgs(); });
    q("#adPkgCat").addEventListener("change", (e) => { st.pkg.cat = e.target.value; paintPkgs(); });
    pk.addEventListener("click", (e) => {
      const f = e.target.closest("[data-pf]"); if (f) { st.pkg.flt = f.dataset.pf; paintPkgs(); return; }
      const c = e.target.closest("[data-copy]"); if (c) { copy(c.dataset.copy, "the command"); return; }
      const m = e.target.closest("[data-manage]");
      if (m) { const a = (st.cat.apps.find((x) => x.name === m.dataset.manage) || {}).pretty || m.dataset.manage;
        st.q = a; st.flt = "all"; st.page = 1; q("#adSearch").value = a; setTab("control"); load(); q("#adSearch").focus(); }
    });

    bus.on("live", onLive);
    bus.on("storage", onStorage);
    bus.on("media", onMedia);
    bus.on("refresh", () => { if (st.shown) { st.cat = null; load(); if (st.tab === "packages") loadCatalogue(); } });
    const l = bus.last("live"); if (l) onLive(l.data);
    onStorage(); onMedia();
  }

  P.register({
    id: "apps", group: "apps", order: 10, icon: "apps", title: "App Dashboard",
    subtitle: "Your installed apps: start, stop and restart them, their versions and what they use, and every app you can add.",
    render,
    onShow(el, arg) {
      st.shown = true;
      if (arg === "packages" || arg === "control") setTab(arg);
      else if (arg && ["running", "stopped", "updates", "all"].includes(arg)) { st.flt = arg; st.page = 1; }
      load();
    },
    onHide() { st.shown = false; clearTimeout(st.timer); S.tip.hide(); },
    commands: () => [
      { label: "Show stopped apps", hint: "App Dashboard", run() { S.go("apps", { arg: "stopped" }); } },
      { label: "Show apps with updates", hint: "App Dashboard", run() { S.go("apps", { arg: "updates" }); } },
      { label: "Install an app (package management)", hint: "App Dashboard", run() { S.go("apps", { arg: "packages" }); } },
    ],
  });
  // the old addresses (Applications, before the App Dashboard) open it
  P.alias("services", "apps");
  P.alias("applications", "apps");
  P.alias("packages", "apps");

  // down apps on the menu: enabled at boot but not running (glass.js checks every 10 s)
  bus.on("status", (list) => {
    const down = (list || []).filter((s) => s.enabled && !s.active).length;
    S.nav.badge("apps", down, `${down} app${down === 1 ? "" : "s"} down`, "crit");
  });

  /* ============================================================ Media queue (the template's card, glass.js) */
  P.register({
    id: "media", group: "apps", order: 20, icon: IC.queue, title: "Media queue",
    subtitle: "What Sonarr and Radarr are downloading now, and what's coming in the next 7 days.",
    render(el) {
      const c = ui.card({ id: "mediaWhy", span: 12, icon: "download", tone: "green", title: "Media queue", stamp: false,
        subtitle: "Sonarr and Radarr's download queues and calendars" });
      c.hidden = true; el.appendChild(c);
      const paint = (d) => {
        if (!d) return;
        c.hidden = !!d.available;
        c.body.innerHTML = d.available ? "" : ui.empty(d.reason === "not-configured"
          ? "The panel reads Sonarr and Radarr's queues with the API keys swizzin shares with it. Run box update on the server to set that up."
          : "Neither Sonarr nor Radarr is installed. Install one in App Dashboard › Package Management to see downloads and upcoming episodes here.");
      };
      bus.on("media", paint);
      const l = bus.last("media"); if (l) paint(l.data);
    },
  });
})();

/* Overview (System Dashboard): the KPI row, the health cards (speed test, live network, data sources) and the
   CPU and memory detail cards. The server health score, Needs attention, the status bar, apps at a glance and
   Plex stay in templates/index.html (glass.js) and show below these. Everything here comes from what glass.js
   already loads (SWZ.bus) plus one small /api/metrics call a minute for the 15-minute charts. */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages, { esc, fmt, icon, ui, bus } = S;

  if (!S.admin) {
    P.register({ id: "overview", admin: false, group: "apps", order: 10, icon: "dashboard", title: "Overview",
      subtitle: S.quota ? "Your disk quota and your apps." : "Your apps." });
    return;
  }

  const KPI = [
    { id: "cpu", label: "CPU", icon: "cpu", tone: "blue", unit: "%",
      info: "Share of all processor threads busy right now, averaged over the last 2 seconds (100% = every thread fully used)." },
    { id: "mem", label: "Memory", icon: "memory", tone: "violet", unit: "%",
      info: "Memory programs are using: total minus what Linux reports as available. Cache that can be freed at once doesn't count." },
    { id: "disk", label: "Disk", icon: "disk", tone: "amber", unit: "%",
      info: "The fullest of the server's filesystems (the ones the panel watches), by space used." },
    { id: "swap", label: "Swap", icon: "swap", tone: "teal", unit: "%",
      info: "Swap in use: memory moved to disk. A little is normal; a lot that keeps changing slows the server down." },
    { id: "today", label: "Today", icon: "today", tone: "green", unit: "",
      info: "Data received plus sent on the main network interface since midnight (server time), counted by vnStat." },
    { id: "month", label: "This month", icon: "calendar", tone: "pink", unit: "",
      info: "Data received plus sent on the main network interface this calendar month, counted by vnStat." },
  ];
  const st = { el: null, mini: [], metrics: null, metricsAt: 0, timer: 0, shown: false };
  const q = (sel) => st.el && st.el.querySelector(sel);

  function kpiHTML(k) {
    return `<section class="glass kpi tone-${k.tone}" data-span="2" id="kpi-${k.id}" aria-labelledby="kpi-${k.id}-l">
      <div class="kpi-top"><span class="kpi-ico" aria-hidden="true">${icon(k.icon, 17)}</span><span class="kpi-label" id="kpi-${k.id}-l">${esc(k.label)}</span>${ui.info(k.info, k.label)}<span class="kpi-flag" hidden></span></div>
      <div class="kpi-val"><b class="kpi-num">–</b><small class="kpi-unit">${esc(k.unit)}</small></div>
      <div class="kpi-bar" aria-hidden="true"${k.unit === "%" ? "" : " hidden"}><i></i></div>
      <div class="kpi-sub kpi-s1">&nbsp;</div><div class="kpi-sub kpi-s2">&nbsp;</div></section>`;
  }
  // value, level (good / warn / crit) and the two lines under it
  function setKpi(id, val, f, lv, s1, s2, barPct) {
    const k = q("#kpi-" + id); if (!k) return;
    ui.tween(k.querySelector(".kpi-num"), val, f);
    const bar = k.querySelector(".kpi-bar i");
    if (bar && barPct != null) bar.style.width = Math.max(0, Math.min(100, barPct)).toFixed(1) + "%";
    k.classList.remove("good", "warn", "crit"); if (lv) k.classList.add(lv);
    const flag = k.querySelector(".kpi-flag");
    flag.hidden = !(lv === "warn" || lv === "crit"); flag.textContent = lv === "crit" ? "High" : lv === "warn" ? "Watch" : "";
    flag.className = "kpi-flag " + (lv || "");
    k.querySelector(".kpi-s1").innerHTML = s1 || "&nbsp;"; k.querySelector(".kpi-s2").innerHTML = s2 || "&nbsp;";
  }
  const one = (v) => (v == null ? "–" : Number(v).toFixed(1));
  // a byte count split into the number (tweened) and its unit
  function bytesParts(n) {
    const t = fmt.bytes(n, 2), i = t.lastIndexOf(" ");
    return i < 0 ? [t, ""] : [t.slice(0, i), t.slice(i + 1)];
  }
  function setBytesKpi(id, n, s1, s2) {
    const k = q("#kpi-" + id); if (!k) return;
    const [num, unit] = bytesParts(n);
    const b = k.querySelector(".kpi-num"); b.dataset.v = ""; b.textContent = n == null ? "–" : num;
    k.querySelector(".kpi-unit").textContent = n == null ? "" : unit;
    k.querySelector(".kpi-s1").innerHTML = s1 || "&nbsp;"; k.querySelector(".kpi-s2").innerHTML = s2 || "&nbsp;";
  }

  /* ------------------------------------------------------------ painting from what glass.js loads */
  function onLive(d) {
    if (!st.el) return;
    const sys = (bus.last("system") || {}).data || {}, c = d.cpu || {}, m = d.mem || {};
    const threads = sys.cpu_threads || (c.cores || []).length || 1;
    setKpi("cpu", c.total, one, S.lvl(c.total, 75, 92),
      `Load <b>${fmt.load(d.load[0])}</b> · ${threads} thread${threads === 1 ? "" : "s"}`,
      `iowait ${fmt.pct(c.iowait, 1)}${c.freq_avg ? ` · ${fmt.mhz(c.freq_avg)}` : ""}`, c.total);
    const mp = m.total ? (m.used / m.total) * 100 : null;
    q("#kpi-swap .kpi-unit").textContent = m.swap_total ? "%" : "";
    setKpi("mem", mp, one, S.lvl(mp, 85, 95), `<b>${fmt.bytes(m.used)}</b> of ${fmt.bytes(m.total, 0)}`,
      `${fmt.bytes(m.available)} available · ${fmt.bytes(m.cache)} cache`, mp);
    if (m.swap_total) {
      const sp = (m.swap_used / m.swap_total) * 100;
      setKpi("swap", sp, one, S.lvl(sp, 50, 80), `<b>${fmt.bytes(m.swap_used)}</b> of ${fmt.bytes(m.swap_total, 0)}`, `${fmt.bytes(m.swap_total - m.swap_used)} free`, sp);
    } else {
      setKpi("swap", null, one, "", "No swap configured", "Memory only", 0);
      const k = q("#kpi-swap"); k.querySelector(".kpi-num").textContent = "Off"; k.querySelector(".kpi-unit").textContent = "";
    }
    paintNetLive(d, sys);
    paintCpu(d, sys); paintMem(d);
    st.mini.forEach((ch) => ch.live(d));
  }
  function onStorage(s) {
    if (!st.el || !s) return;
    const real = (s.mounts || []).filter((x) => x.total > 0 && !x.readonly);   // a read-only image is always "full"
    if (!real.length) { setKpi("disk", null, one, "", "No filesystems reported", "", 0); return; }
    // used of (used + free), as df and the health check count it: space reserved for root isn't free to use
    const full = real.map((x) => Object.assign({ p: (x.used / Math.max(x.used + x.free, 1)) * 100 }, x)).sort((a, b) => b.p - a.p)[0];
    setKpi("disk", full.p, one, S.lvl(full.p, 85, 95), `<code>${esc(full.mount)}</code> · ${fmt.bytes(full.used)} of ${fmt.bytes(full.total, 0)}`,
      `${fmt.bytes(full.free)} free${real.length > 1 ? ` · fullest of ${real.length}` : ""}`, full.p);
  }
  function onTraffic(t) {
    if (!st.el || !t) return;
    if (!t.available) {
      setBytesKpi("today", null, "vnStat isn't counting yet", esc(t.reason || "")); setBytesKpi("month", null, "vnStat isn't counting yet", "");
      return;
    }
    const tot = (x) => (x ? (x.rx || 0) + (x.tx || 0) : null);
    setBytesKpi("today", tot(t.today), `↓ ${fmt.bytes(t.today.rx)} · ↑ ${fmt.bytes(t.today.tx)}`, `Yesterday ${fmt.bytes(tot(t.yesterday))}`);
    const pj = t.month_projection;
    setBytesKpi("month", tot(t.month), `↓ ${fmt.bytes(t.month.rx)} · ↑ ${fmt.bytes(t.month.tx)}`,
      pj ? `On pace for ${fmt.bytes(pj.rx + pj.tx, 0)}` : `Last month ${fmt.bytes(tot(t.prev_month))}`);
    paintNetLive((bus.last("live") || {}).data, (bus.last("system") || {}).data || {});
  }

  function paintNetLive(d, sys) {
    const box = q("#ovNetBody"); if (!box || !d) return;
    const ifc = (d.net.ifaces || {})[d.net.iface] || {}, t = (bus.last("traffic") || {}).data;
    const link = sys.link_speed > 0 ? (sys.link_speed >= 1000 ? sys.link_speed / 1000 + " Gbit/s" : sys.link_speed + " Mbit/s") : null;
    const use = (v) => (sys.link_speed > 0 && v != null ? ` · ${Math.min(100, (v * 8) / (sys.link_speed * 1e4)).toFixed(v * 8 / (sys.link_speed * 1e6) < .1 ? 1 : 0)}% of the port` : "");
    q("#ovRx").textContent = fmt.rate(ifc.rx); q("#ovTx").textContent = fmt.rate(ifc.tx);
    q("#ovRxB").textContent = fmt.bits(ifc.rx) + use(ifc.rx); q("#ovTxB").textContent = fmt.bits(ifc.tx) + use(ifc.tx);
    q("#ovNetKv").innerHTML = ui.kv([
      ["Interface", `<code>${esc(d.net.iface || "–")}</code>`, "The interface with the default route: the one the internet traffic goes through."],
      ["Port speed", link ? esc(link) : "not reported", "The link speed the network card negotiated. Virtual machines often don't report one."],
      ["Since boot", `↓ ${fmt.bytes(ifc.rx_total)} · ↑ ${fmt.bytes(ifc.tx_total)}`, "Counted by the kernel since the server started."],
      t && t.available ? ["Today", `↓ ${fmt.bytes(t.today.rx)} · ↑ ${fmt.bytes(t.today.tx)}`] : null,
    ]);
    ui.setStamp(q("#ovNet").stampEl, d.ts);
  }

  function paintCpu(d, sys) {
    const box = q("#ovCpuKv"); if (!box) return;
    const c = d.cpu || {}, threads = sys.cpu_threads || (c.cores || []).length || 1, sp = c.split || {};
    q("#ovCpu").setSub(sys.cpu_model || "Processor");
    box.innerHTML = ui.kv([
      ["Usage", `<b>${fmt.pct(c.total, 1)}</b>${sp.user != null ? ` <span class="muted">user ${fmt.pct(sp.user, 1)} · system ${fmt.pct(sp.system, 1)}</span>` : ""}`,
        "Busy time across every thread over the last 2 seconds. User is programs, system is the kernel working for them."],
      ["Topology", sys.cpu_cores ? `${sys.cpu_cores} core${sys.cpu_cores === 1 ? "" : "s"} · ${threads} thread${threads === 1 ? "" : "s"}` : `${threads} thread${threads === 1 ? "" : "s"}`],
      ["Frequency", c.freq_avg ? `${fmt.mhz(c.freq_avg)} average · ${fmt.mhz(c.freq_max)} fastest${sys.cpu_max_mhz ? ` · up to ${fmt.mhz(sys.cpu_max_mhz)}` : ""}` : "not reported",
        "Clock speed right now. Cores slow down when idle to save power; that's normal."],
      ["Temperature", c.temp != null ? `<span class="lv ${S.lvl(c.temp, 80, 92)}">${fmt.temp(c.temp)}</span>` : "no sensor", "The processor package sensor. Above about 90°C most CPUs slow themselves down."],
      ["iowait", fmt.pct(c.iowait, 1), "Time the processor sat idle waiting for the disks. High iowait means storage is the bottleneck, not the CPU."],
      ["Load", `${fmt.load(d.load[0])} · ${fmt.load(d.load[1])} · ${fmt.load(d.load[2])} <span class="muted">(1, 5, 15 min)</span>`,
        `Programs running or waiting to run, averaged. Up to ${threads} (one per thread) the server keeps up.`],
      ["Uptime", fmt.dur(d.uptime)],
    ]);
    ui.setStamp(q("#ovCpu").stampEl, d.ts);
  }
  function paintMem(d) {
    const box = q("#ovMemKv"); if (!box) return;
    const m = d.mem || {}, t = m.total || 1;
    q("#ovMemBar").innerHTML = `<i style="width:${((m.used / t) * 100).toFixed(2)}%;background:var(--c-used)" title="Used by programs"></i>`
      + `<i style="width:${(Math.min(m.cache, t - m.used) / t * 100).toFixed(2)}%;background:var(--c-cache)" title="Cache and buffers"></i>`;
    box.innerHTML = ui.kv([
      ["Total", fmt.bytes(m.total, 1)],
      ["Used", `<b>${fmt.bytes(m.used)}</b> <span class="muted">${fmt.pct((m.used / t) * 100, 1)}</span>`, "Memory programs hold: total minus available."],
      ["Cache & buffers", fmt.bytes(m.cache), "Files Linux keeps in memory to make the next read fast. It's given back the moment a program needs it."],
      ["Available", fmt.bytes(m.available), "What programs can still get without the server swapping: free memory plus cache that can be dropped."],
      ["Swap", m.swap_total ? `${fmt.bytes(m.swap_used)} of ${fmt.bytes(m.swap_total, 0)}` : "none configured", "Memory pages moved to disk."],
    ]);
    ui.setStamp(q("#ovMem").stampEl, d.ts);
  }

  const SRC_WORD = { ok: "", warn: "late", crit: "stopped", unknown: "no data yet" };
  const H_CLS = { ok: "good", warn: "warn", crit: "crit", unknown: "" };
  function onHealth(h) {
    const box = q("#ovSrcList"); if (!box || !h) return;
    const list = h.sources || [], late = list.filter((x) => x.state === "warn" || x.state === "crit").length;
    q("#ovSrc").setSub(!list.length ? "None installed yet" : late ? `${late} of ${list.length} late: their cards show older numbers` : list.length === 1 ? "On time" : `All ${list.length} on time`);
    box.innerHTML = list.length ? list.map((x) => `<li title="${esc(x.unit || "")}"><span class="ha-dot ${H_CLS[x.state] || ""}" aria-hidden="true"></span>`
      + `<span class="src-name">${esc(x.name)}</span><span class="src-age ${H_CLS[x.state] || ""}">${x.age_s == null ? "no data yet" : esc(fmt.ago(x.age_s))}${SRC_WORD[x.state] && x.age_s != null ? " · " + SRC_WORD[x.state] : ""}</span></li>`).join("")
      : `<li class="empty">The background collectors aren't installed yet: run <code>box update</code> on the server.</li>`;
    ui.setStamp(q("#ovSrc").stampEl, h.t);
    meta();
  }
  function onSpeed(sp) {
    const c = q("#ovSpeed"); if (!c) return;
    ui.setStamp(c.stampEl, sp && sp.last ? sp.last.at : null);
  }

  // the freshness line under the title: how old each kind of data on this page is
  function meta() {
    if (P.current() !== "overview") return;
    const h = (bus.last("health") || {}).data, tr = bus.last("traffic"), m = st.metrics;
    const parts = [];
    if (h) parts.push(`Health checked ${fmt.agoTs(h.t)}`);
    parts.push(m && m.available && m.last ? `History ${fmt.agoTs(m.last)}` : m ? "History not installed" : "History…");
    if (tr && tr.data && tr.data.available) parts.push(`vnStat read ${fmt.ago((Date.now() - tr.t) / 1000)}`);
    P.setMeta("overview", parts.join(" · "));
  }

  /* ------------------------------------------------------------ 15-minute charts in the detail cards */
  function mini(host, o) {
    const ch = new S.TimeChart(host, Object.assign({ height: 92, compact: true, legend: false }, o));
    ch.live = (d) => {
      if (!st.metrics || !st.metrics.available || !d.ts) return;
      ch.append(d.ts, o.pick(d), [d.ts - 900, d.ts]);
    };
    st.mini.push(ch);
    return ch;
  }
  async function loadMetrics() {
    clearTimeout(st.timer);
    try {
      const r = await S.getJSON(S.api.metrics + "?range=15m&series=cpu,mem");
      st.metrics = r;
      st.mini.forEach((ch) => {
        if (!r.available) { ch.setData({ t: [], data: {}, step: 5 }, [r.start, r.end]); ch.message(r.message); return; }
        ch.setData({ t: r.t.slice(), data: JSON.parse(JSON.stringify(r.data)), step: r.step }, [r.start, r.end]);
        ch.message(r.empty ? r.message : null);
      });
    } catch (e) { st.mini.forEach((ch) => ch.message("Couldn't load the history.")); }
    meta();
    if (st.shown) st.timer = setTimeout(loadMetrics, 60000);
  }

  function render(el) {
    st.el = el;
    el.innerHTML = KPI.map(kpiHTML).join("");
    const speed = ui.card({ id: "ovSpeed", span: 4, icon: "speed", tone: "green", title: "Network performance",
      subtitle: "The last speed test from this server to the nearest M-Lab site",
      info: "Measured on the server (not in your browser) with M-Lab's ndt7 test, only when you start it. Each test moves a few GB.",
      tools: `<a class="pill pop-mini" href="#/netperf">Network Performance →</a>` });
    speed.body.innerHTML = `<div class="st st-card st-compact" data-speedtest><span class="muted">…</span></div>`;
    const net = ui.card({ id: "ovNet", span: 4, icon: "network", tone: "blue", title: "Network live", subtitle: "Throughput on the main interface, every 2 seconds",
      info: "Bytes received (down) and sent (up) per second on the interface with the default route." });
    net.body.innerHTML = `<div class="ov-net" id="ovNetBody"><div class="ov-rate"><span class="key"><i class="dot s1"></i>Down</span><b id="ovRx">–</b><small id="ovRxB"></small></div>`
      + `<div class="ov-rate"><span class="key"><i class="dot s2"></i>Up</span><b id="ovTx">–</b><small id="ovTxB"></small></div></div><div id="ovNetKv"></div>`;
    const src = ui.card({ id: "ovSrc", span: 4, icon: "layers", tone: "violet", title: "Data sources", subtitle: "Checking…",
      info: "The background collectors that feed these cards, when each last ran. One that's more than 3 runs late is marked late.",
      tools: `<a class="pill pop-mini" href="#/system">Details →</a>` });
    src.body.innerHTML = `<ul class="ov-srcs" id="ovSrcList"><li class="empty">Checking…</li></ul>`;
    const cpu = ui.card({ id: "ovCpu", span: 6, icon: "cpu", tone: "blue", title: "CPU", subtitle: "Processor",
      tools: `<a class="pill pop-mini" href="#/performance">CPU &amp; Memory →</a>` });
    cpu.body.innerHTML = `<div class="ov-mini-h"><span>Usage · last 15 minutes</span>${ui.info("CPU busy time from the metrics history (5-second samples), with the live number added every 2 seconds.", "CPU chart")}</div><div class="ov-mini" id="ovCpuChart"></div><div id="ovCpuKv"></div>`;
    const mem = ui.card({ id: "ovMem", span: 6, icon: "memory", tone: "violet", title: "Memory", subtitle: "Used, cache and swap",
      tools: `<a class="pill pop-mini" href="#/telemetry">History →</a>` });
    mem.body.innerHTML = `<div class="ov-mini-h"><span>Used · last 15 minutes</span>${ui.info("Memory used by programs from the metrics history, with the live number added every 2 seconds.", "Memory chart")}</div><div class="ov-mini" id="ovMemChart"></div>`
      + `<div class="bar ov-membar" id="ovMemBar" aria-hidden="true"></div><div class="legend-inline"><span><i style="background:var(--c-used)"></i>Used</span><span><i style="background:var(--c-cache)"></i>Cache &amp; buffers</span><span><i style="background:rgba(var(--hl),.12)"></i>Free</span></div><div id="ovMemKv"></div>`;
    [speed, net, src, cpu, mem].forEach((c) => el.appendChild(c));
    mini(el.querySelector("#ovCpuChart"), { id: "ov-cpu", label: "CPU usage, last 15 minutes", unit: "pct", max: 100,
      series: [{ key: "cpu_total", name: "CPU", color: "--c-user" }], pick: (d) => ({ cpu_total: d.cpu.total }) });
    mini(el.querySelector("#ovMemChart"), { id: "ov-mem", label: "Memory used, last 15 minutes", unit: "bytes",
      series: [{ key: "mem_used", name: "Used", color: "--c-used" }], pick: (d) => ({ mem_used: d.mem.used }) });
    bus.on("refresh", () => { if (st.shown) loadMetrics(); });
    bus.on("live", onLive); bus.on("storage", onStorage); bus.on("traffic", onTraffic); bus.on("health", onHealth); bus.on("speedtest", onSpeed);
    ["live", "storage", "traffic", "health", "speedtest"].forEach((n) => { const l = bus.last(n); if (l) ({ live: onLive, storage: onStorage, traffic: onTraffic, health: onHealth, speedtest: onSpeed })[n](l.data); });
  }

  P.register({
    id: "overview", group: "system", order: 10, icon: "dashboard", title: "Overview",
    subtitle: "How the server is doing right now, and anything that needs a look.",
    render,
    onShow() { st.shown = true; loadMetrics(); meta(); st.meta = setInterval(meta, 5000); },
    onHide() { st.shown = false; clearTimeout(st.timer); clearInterval(st.meta); },
  });
})();

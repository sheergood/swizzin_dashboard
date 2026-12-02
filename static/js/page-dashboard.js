/* Dashboard, the home page (#/), top to bottom: the time / IP / weather bar (template); the CPU and memory gauges
   beside the Disk, Swap, Today and This month figures (here; each label opens the page with the details); Server
   health and Needs attention (template); Network live and the last speed test (here); Application Control with its
   Applications, Downloads and Packages tabs (page-apps.js, placed here); App uptime (template). Everything here
   comes from what glass.js already loads (SWZ.bus); only Application Control asks the server for its own table.
   #/dashboard/<tab> opens a tab of Application Control (old addresses: pages.js). A shared server's other users
   get their apps and, with quotas, their disk. */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages, { esc, fmt, icon, ui, bus } = S;

  if (!S.admin) {
    P.register({ id: "dashboard", admin: false, group: "home", order: 10, icon: "dashboard", title: "Dashboard",
      subtitle: S.quota ? "Your disk quota and your apps." : "Your apps." });
    return;
  }

  const KPI = [
    { id: "disk", label: "Disk", icon: "disk", tone: "amber", unit: "%", go: "storage",
      info: "The fullest of the server's filesystems (the ones the panel watches), by space used." },
    { id: "swap", label: "Swap", icon: "swap", tone: "teal", unit: "%", go: "performance",
      info: "Swap in use: memory moved to disk. A little is normal; a lot that keeps changing slows the server down." },
    { id: "today", label: "Today", icon: "today", tone: "green", unit: "", go: "network/traffic",
      info: "Data received plus sent on the main network interface since midnight (server time), counted by vnStat." },
    { id: "month", label: "This month", icon: "calendar", tone: "pink", unit: "", go: "network/traffic",
      info: "Data received plus sent on the main network interface this calendar month, counted by vnStat." },
  ];
  const st = { el: null, net: null, speed: null };
  const q = (sel) => st.el && document.querySelector(sel);      // the top row is in the page's slot, the cards in the grid

  function kpiHTML(k) {
    return `<section class="glass kpi dash-kpi tone-${k.tone}" id="kpi-${k.id}" aria-labelledby="kpi-${k.id}-l">
      <div class="kpi-top"><span class="kpi-ico" aria-hidden="true">${icon(k.icon, 17)}</span><a class="kpi-label kpi-go" href="#/${k.go}" title="Open ${esc(P.title(k.go))}"><span id="kpi-${k.id}-l">${esc(k.label)}</span><span class="sr">, open ${esc(P.title(k.go))}</span></a>${ui.info(k.info, k.label)}<span class="kpi-flag" hidden></span></div>
      <div class="kpi-val"><b class="kpi-num">–</b><small class="kpi-unit">${esc(k.unit)}</small></div>
      <div class="kpi-bar" aria-hidden="true"${k.unit === "%" ? "" : " hidden"}><i></i></div>
      <div class="kpi-sub kpi-s1">&nbsp;</div><div class="kpi-sub kpi-s2">&nbsp;</div></section>`;
  }
  // CPU and memory as two dials, the width of two figures and the height of two rows of them
  function gaugesHTML() {
    return `<section class="glass card dash-gauges" id="dashGauges" aria-labelledby="dashGauges-h">
      <div class="card-head"><div class="ch-main"><h2 id="dashGauges-h"><span class="ch-ico tone-blue">${icon("cpu", 16)}</span><span class="ch-title">CPU and memory</span>${ui.info("Live, every 2 seconds. CPU: share of all processor threads busy (100% = every thread fully used). Memory: what programs use (total minus what Linux reports as available); cache that can be freed at once isn't counted.", "CPU and memory")}</h2></div>
        <div class="card-tools"><a class="ac-link" href="#/performance">CPU &amp; Memory <span aria-hidden="true">›</span></a></div></div>
      <div class="card-body dash-gauge-row">${gaugeHTML("cpu", "CPU")}${gaugeHTML("mem", "Memory")}</div>
    </section>`;
  }
  function gaugeHTML(id, label) {
    return `<div class="dash-gauge" id="dg-${id}"><div class="dash-g-dial"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="g-track" cx="50" cy="50" r="42"/><circle class="g-arc" cx="50" cy="50" r="42"/></svg>
      <div class="dash-g-val"><b class="dash-g-num">–</b><small>${esc(label)}</small></div></div><div class="dash-g-sub"><span class="s1">&nbsp;</span><span class="s2">&nbsp;</span></div></div>`;
  }
  const ARC = 2 * Math.PI * 42 * 0.75;                               // the dial is three quarters of a circle
  function setGauge(id, pct, lv, s1, s2, label) {
    const g = q("#dg-" + id); if (!g) return;
    const v = pct == null ? 0 : Math.max(0, Math.min(100, pct));
    g.querySelector(".g-arc").style.strokeDasharray = `${(ARC * v / 100).toFixed(2)} 400`;
    g.className = "dash-gauge " + (lv || "");
    ui.tween(g.querySelector(".dash-g-num"), pct, (x) => x.toFixed(1) + "%");
    g.querySelector(".s1").innerHTML = s1 || "&nbsp;"; g.querySelector(".s2").innerHTML = s2 || "&nbsp;";
    g.setAttribute("role", "img"); g.setAttribute("aria-label", `${label}: ${pct == null ? "unknown" : pct.toFixed(1) + "%"}`);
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
    setGauge("cpu", c.total, S.lvl(c.total, 75, 92),
      `${c.temp != null ? `<b>${fmt.temp(c.temp)}</b> · ` : ""}${threads} thread${threads === 1 ? "" : "s"}`,
      `Load ${fmt.load(d.load && d.load[0])}${c.freq_avg ? ` · ${fmt.mhz(c.freq_avg)}` : ""}`, "CPU");
    const mp = m.total ? (m.used / m.total) * 100 : null;
    setGauge("mem", mp, S.lvl(mp, 85, 95), `<b>${fmt.bytes(m.used)}</b> of ${fmt.bytes(m.total, 0)}`,
      `${fmt.bytes(m.available)} available`, "Memory");
    q("#kpi-swap .kpi-unit").textContent = m.swap_total ? "%" : "";
    if (m.swap_total) {
      const sp = (m.swap_used / m.swap_total) * 100;
      setKpi("swap", sp, one, S.lvl(sp, 50, 80), `<b>${fmt.bytes(m.swap_used)}</b> of ${fmt.bytes(m.swap_total, 0)}`, `${fmt.bytes(m.swap_total - m.swap_used)} free`, sp);
    } else {
      setKpi("swap", null, one, "", "No swap configured", "Memory only", 0);
      const k = q("#kpi-swap"); k.querySelector(".kpi-num").textContent = "Off"; k.querySelector(".kpi-unit").textContent = "";
    }
    paintNetLive(d, sys);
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

  function onSpeed(sp) {
    if (st.speed) ui.setStamp(st.speed.stampEl, sp && sp.last ? sp.last.at : null);
  }

  // the freshness line under the title: how old each kind of data on this page is
  function meta() {
    if (P.current() !== "dashboard") return;
    const h = (bus.last("health") || {}).data, tr = bus.last("traffic"), parts = [];
    if (h) parts.push(`Health checked ${fmt.agoTs(h.t)}`);
    if (tr && tr.data && tr.data.available) parts.push(`vnStat read ${fmt.ago((Date.now() - tr.t) / 1000)}`);
    P.setMeta("dashboard", parts.join(" · "));
  }

  function render(el) {
    st.el = el;
    el.innerHTML = gaugesHTML() + KPI.map(kpiHTML).join("");
    st.net = ui.card({ id: "ovNet", span: 6, icon: "network", tone: "blue", title: "Network live", subtitle: "Throughput on the main interface, every 2 seconds",
      info: "Bytes received (down) and sent (up) per second on the interface with the default route.",
      tools: `<a class="pill pop-mini" href="#/network/traffic">Network →</a>` });
    st.net.body.innerHTML = `<div class="ov-net" id="ovNetBody"><div class="ov-rate"><span class="key"><i class="dot s1"></i>Down</span><b id="ovRx">–</b><small id="ovRxB"></small></div>`
      + `<div class="ov-rate"><span class="key"><i class="dot s2"></i>Up</span><b id="ovTx">–</b><small id="ovTxB"></small></div></div><div id="ovNetKv"></div>`;
    st.speed = ui.card({ id: "ovSpeed", span: 6, icon: "speed", tone: "green", title: "Last speed test",
      subtitle: "From this server to the nearest M-Lab site",
      info: "Measured on the server (not in your browser) with M-Lab's ndt7 test. Tests are run, scheduled and kept on Network, Speed tests.",
      tools: `<a class="pill pop-mini" href="#/network/speed">Speed tests →</a>` });
    st.speed.body.innerHTML = `<div class="st st-card st-compact" data-speedtest="result"><span class="muted">…</span></div>`;
    // after Server health and Needs attention (template cards on this page), then Application Control; App uptime
    // (template) follows
    const after = document.getElementById("attnCard"), cards = [st.net, st.speed];
    if (S.appControl) cards.push(S.appControl.card());
    cards.forEach((c) => { c.dataset.section = "dashboard"; });
    if (after && after.parentElement === el.parentElement) after.after(...cards); else cards.forEach((c) => el.appendChild(c));
    bus.on("live", onLive); bus.on("storage", onStorage); bus.on("traffic", onTraffic); bus.on("health", meta); bus.on("speedtest", onSpeed);
    ["live", "storage", "traffic", "speedtest"].forEach((n) => { const l = bus.last(n); if (l) ({ live: onLive, storage: onStorage, traffic: onTraffic, speedtest: onSpeed })[n](l.data); });
  }

  P.register({
    id: "dashboard", group: "home", order: 10, icon: "dashboard", title: "Dashboard",
    subtitle: "How the server and your apps are doing right now, and anything that needs a look.",
    render,
    onShow(el, arg) {
      meta(); clearInterval(st.meta); st.meta = setInterval(meta, 5000);
      // #/dashboard/downloads, #/dashboard/stopped …: that tab or filter of Application Control, scrolled into view
      if (S.appControl && S.appControl.show(arg) && arg) {
        const c = document.getElementById("acCtl");
        requestAnimationFrame(() => c.scrollIntoView({ block: "start", behavior: S.calm() ? "auto" : "smooth" }));
      }
    },
    onHide() { clearInterval(st.meta); if (S.appControl) S.appControl.hide(); },
    commands: () => (S.appControl ? S.appControl.commands() : []),
  });
})();

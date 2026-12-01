/* Telemetry History (System Dashboard): CPU, memory & swap, network and disk I/O over time, from the history
   swizzin's metrics collector keeps (/api/metrics). Each card has its own toolbar and range. The chart
   definitions are shared with the CPU & Memory page through SWZ.telemetry. */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages, { esc, fmt, ui, bus } = S;
  if (!S.admin) return;

  const threads = () => (((bus.last("system") || {}).data || {}).cpu_threads) || null;
  const disksSum = (io, k) => Object.keys(io || {}).filter((n) => !/^md/.test(n)).reduce((a, n) => a + (io[n][k] || 0), 0);

  /* ------------------------------------------------------------ panel definitions (also used by page-performance.js) */
  const DEF = {
    cpu: (o) => Object.assign({
      title: "CPU metrics", subtitle: "Usage breakdown and load averages", icon: "cpu", tone: "blue", series: "cpu,load",
      info: "Where processor time went (stacked: user + system + iowait + steal + other = total busy), and how many programs wanted to run.",
      charts: [
        { title: "CPU usage", unit: "pct", max: 100, stacked: true, height: 220,
          info: "Share of all threads. Each colour is a kind of work; together they make the total. The dotted line is the peak within each point.",
          series: [
            { key: "cpu_user", name: "User", color: "--c-user", info: "Programs: torrent clients, media servers, everything you run." },
            { key: "cpu_system", name: "System", color: "--c-system", info: "The kernel working for programs: networking, file systems." },
            { key: "cpu_iowait", name: "iowait", color: "--c-iowait", info: "Idle, waiting for the disks. High iowait means storage is the bottleneck." },
            { key: "cpu_steal", name: "Steal", color: "--c-steal", info: "Time the virtual machine's host gave to someone else. Only on VMs." },
            { key: "cpu_other", name: "Other", color: "--c-other", info: "Low-priority (nice) programs and hardware interrupts." },
            { key: "cpu_total_max", name: "Peak", color: "--c-peak", type: "line", dash: true, info: "The highest 5-second total inside each point of the chart." },
          ] },
        { title: "CPU load", unit: "load", height: 150, label: "CPU load averages",
          info: "Programs running or waiting for a turn, averaged over 1, 5 and 15 minutes. Up to the number of threads, the server keeps up.",
          series: [
            { key: "load1", name: "1 min", color: "--c-load1" },
            { key: "load5", name: "5 min", color: "--c-load5", type: "line" },
            { key: "load15", name: "15 min", color: "--c-load15", type: "line" },
          ] },
      ],
      live: (d) => {
        const s = d.cpu.split || {}, peak = d.cpu.total;
        return { cpu_user: s.user, cpu_system: s.system, cpu_iowait: s.iowait, cpu_steal: s.steal, cpu_other: s.other, cpu_total_max: peak,
          load1: d.load[0], load5: d.load[1], load15: d.load[2] };
      },
      onData: (r, mp) => { const n = (r.meta && r.meta.ncpu) || threads(); mp.charts[1].o.refLines = n ? [{ value: n, label: `${n} threads` }] : []; mp.charts[1].draw(); },
    }, o || {}),
    mem: (o) => Object.assign({
      title: "Memory & swap", subtitle: "Used and cached memory against the total, then swap", icon: "memory", tone: "violet", series: "mem,swap",
      info: "Used is what programs hold (total minus available). Cache is file data Linux keeps to speed up reads and gives back when needed.",
      derive: (r) => ({ mem_cache: (r.mem_cached || 0) + (r.mem_buffers || 0) }),
      charts: [
        { title: "Memory", unit: "bytes", stacked: true, height: 220,
          series: [
            { key: "mem_used", name: "Used", color: "--c-used", info: "Held by programs." },
            { key: "mem_cache", name: "Cache & buffers", color: "--c-cache", info: "File data kept in memory; freed at once when a program needs it." },
            { key: "mem_total", name: "Total", color: "--c-total", type: "line", dash: true },
          ] },
        { title: "Swap", unit: "bytes", height: 130, label: "Swap usage",
          info: "Memory pages moved to disk. A steady amount is fine; a lot that keeps growing means memory is short.",
          series: [
            { key: "swap_used", name: "Swap used", color: "--c-swap" },
            { key: "swap_total", name: "Swap total", color: "--c-total", type: "line", dash: true },
          ] },
      ],
      live: (d) => ({ mem_used: d.mem.used, mem_cache: d.mem.cache, mem_total: d.mem.total, swap_used: d.mem.swap_used, swap_total: d.mem.swap_total }),
      onData: (r, mp) => {
        const tot = r.available && r.data ? (r.data.swap_total || []).filter((v) => v) : [1];
        if (r.available && !r.empty && !tot.length) mp.charts[1].message("No swap on this server in this window.");
      },
    }, o || {}),
    net: (o) => Object.assign({
      title: "Network throughput", subtitle: "Received and sent on the main interface", icon: "network", tone: "green", series: "net",
      info: "Bytes per second on the interface with the default route. The lighter band above each line is the peak inside each point.",
      charts: [
        { title: "", unit: "rate", height: 240, label: "Network throughput",
          series: [
            { key: "net_rx", name: "Received (RX)", color: "--s1", peak: "net_rx_max" },
            { key: "net_tx", name: "Sent (TX)", color: "--s2", peak: "net_tx_max" },
          ] },
      ],
      live: (d) => { const i = (d.net.ifaces || {})[d.net.iface] || {}; return { net_rx: i.rx, net_tx: i.tx }; },
    }, o || {}),
    disk: (o) => Object.assign({
      title: "Disk I/O", subtitle: "Read and written across the physical disks", icon: "disk", tone: "amber", series: "disk",
      info: "Bytes per second read from and written to whole disks (not partitions or RAID devices, so nothing is counted twice).",
      charts: [
        { title: "", unit: "rate", height: 200, label: "Disk read and write",
          series: [
            { key: "disk_read", name: "Read", color: "--c-read", peak: "disk_read_max" },
            { key: "disk_write", name: "Write", color: "--c-write", peak: "disk_write_max" },
          ] },
      ],
      live: (d) => ({ disk_read: disksSum(d.disk_io, "read"), disk_write: disksSum(d.disk_io, "write") }),
    }, o || {}),
  };

  // Network throughput: live throughput, the interface and the vnStat totals under the chart
  function netFooter(el) {
    el.classList.add("tm-cols");
    el.innerHTML = `<div class="tm-col"><h3>Live throughput ${ui.info("From the kernel's counters every 2 seconds.", "Live throughput")}</h3><div id="tmLive"></div></div>`
      + `<div class="tm-col"><h3>Interface ${ui.info("Which interface is charted and where the numbers come from.", "Interface")}</h3><div id="tmIf"></div></div>`
      + `<div class="tm-col"><h3>Traffic totals ${ui.info("Counted by vnStat, which keeps its own database of every day and month.", "Traffic totals")}</h3><div id="tmTot"></div></div>`;
    const paint = () => {
      const d = (bus.last("live") || {}).data, t = (bus.last("traffic") || {}).data, sys = (bus.last("system") || {}).data || {};
      const ifc = d ? (d.net.ifaces || {})[d.net.iface] || {} : {};
      const box = (id) => el.querySelector("#" + id);
      box("tmLive").innerHTML = ui.kv([
        ["RX", `<b>${fmt.rate(ifc.rx)}</b> <span class="muted">${fmt.bits(ifc.rx)}</span>`],
        ["TX", `<b>${fmt.rate(ifc.tx)}</b> <span class="muted">${fmt.bits(ifc.tx)}</span>`],
        ["Total", `${fmt.rate(ifc.rx != null ? ifc.rx + (ifc.tx || 0) : null)}`],
      ]);
      const m = el.closest(".mp") && el.closest(".mp")._resp;
      box("tmIf").innerHTML = ui.kv([
        ["Name", `<code>${esc((d && d.net.iface) || "–")}</code>`],
        ["Source", m && m.available ? `metrics collector${m.meta && m.meta.iface && d && m.meta.iface !== d.net.iface ? ` (${esc(m.meta.iface)})` : ""}` : "live counters only", "The history comes from swizzin's metrics collector; the live numbers from /proc/net/dev."],
        ["vnStat", t && t.available ? `<code>${esc(t.iface)}</code>` : "not counting", "The interface vnStat counts for the totals."],
        ["Port", sys.link_speed > 0 ? (sys.link_speed >= 1000 ? sys.link_speed / 1000 + " Gbit/s" : sys.link_speed + " Mbit/s") : "not reported"],
      ]);
      box("tmTot").innerHTML = t && t.available ? ui.kv([
        ["Today", `↓ ${fmt.bytes(t.today.rx)} · ↑ ${fmt.bytes(t.today.tx)}`],
        ["This month", `↓ ${fmt.bytes(t.month.rx)} · ↑ ${fmt.bytes(t.month.tx)}`],
        ["All time", `${fmt.bytes(t.all.rx + t.all.tx)}`],
      ]) : `<p class="muted">vnStat has no totals yet.</p>`;
    };
    let last = 0;
    bus.on("live", () => { if (Date.now() - last > 1900 && el.isConnected && !el.closest(".off-section")) { last = Date.now(); paint(); } });
    bus.on("traffic", paint); bus.on("system", paint);
    paint();
  }
  function diskFooter(el) {
    el.classList.add("tm-cols");
    el.innerHTML = `<div class="tm-col"><h3>Right now</h3><div class="tmd-now"></div></div><div class="tm-col tm-wide"><h3>Busiest disks ${ui.info("Share of the last 2 seconds each disk was busy with requests (like iostat's %util).", "Busiest disks")}</h3><div class="tmd-list"></div></div>`;
    const paint = () => {
      const d = (bus.last("live") || {}).data; if (!d) return;
      const io = d.disk_io || {}, names = Object.keys(io).filter((n) => !/^md/.test(n));
      el.querySelector(".tmd-now").innerHTML = ui.kv([["Read", `<b>${fmt.rate(disksSum(io, "read"))}</b>`], ["Write", `<b>${fmt.rate(disksSum(io, "write"))}</b>`], ["Disks", String(names.length)]]);
      const top = names.map((n) => [n, io[n]]).sort((a, b) => (b[1].busy || 0) - (a[1].busy || 0)).slice(0, 4);
      el.querySelector(".tmd-list").innerHTML = top.length ? top.map(([n, x]) => `<div class="row"><span class="name">${esc(n)}</span><span class="bar"><i style="width:${Math.max(.5, x.busy || 0)}%;background:var(--c-read)"></i></span><span class="val" title="${esc(n)}: ${fmt.pct(x.busy, 0)} busy, reading ${fmt.rate(x.read)}, writing ${fmt.rate(x.write)}"><b>${fmt.pct(x.busy, 0)}</b> · ↓ ${fmt.rate(x.read, 0)} ↑ ${fmt.rate(x.write, 0)}</span></div>`).join("") : `<p class="muted">No disks reported.</p>`;
    };
    let last = 0;
    bus.on("live", () => { if (Date.now() - last > 1900 && el.isConnected && !el.closest(".off-section")) { last = Date.now(); paint(); } });
    paint();
  }

  // make a panel; remembers its last answer for the footers
  function panel(kind, o) {
    const def = DEF[kind](o);
    const user = def.onData;
    def.onData = (r, mp) => { mp.card._resp = r; if (user) user(r, mp); };
    return new S.MetricPanel(def);
  }
  S.telemetry = { panel, DEF };

  const st = { panels: [], notice: null };
  function render(el) {
    st.notice = document.createElement("section");
    st.notice.className = "glass card tm-notice"; st.notice.dataset.span = "12"; st.notice.hidden = true;
    el.appendChild(st.notice);
    st.panels = [
      panel("cpu", { id: "tm-cpu", span: 12 }),
      panel("mem", { id: "tm-mem", span: 6 }),
      panel("disk", { id: "tm-disk", span: 6, footer: diskFooter }),
      panel("net", { id: "tm-net", span: 12, footer: netFooter }),
    ];
    st.panels.forEach((p) => el.appendChild(p.card));
    // one notice for the whole page when the collector isn't installed, instead of four
    const first = st.panels[0], orig = first.o.onData;
    first.o.onData = (r, mp) => {
      if (orig) orig(r, mp);
      st.notice.hidden = r.available || r.reason === "busy";
      if (!r.available) st.notice.innerHTML = `<div class="tm-nt">${S.icon("info", 20)}<div><b>History isn't available yet</b><p>${esc(r.message || "")}</p>`
        + `<p class="muted">The panel reads it from swizzin's metrics collector (<code>swizzin-metrics</code>), which <code>box update</code> installs. It samples every 5 seconds and keeps 48 hours at full detail, 30 days by the minute and 400 days by the hour.</p></div></div>`;
      P.setMeta("telemetry", r.available ? `History ${fmt.agoTs(r.last)} · 5-second samples from swizzin's metrics collector` : "History not available yet");
    };
  }
  P.register({
    id: "telemetry", group: "system", order: 30, icon: "chart", title: "Telemetry History",
    subtitle: "CPU, memory, network and disk from the last minutes to the last month. Point at a chart for exact values.",
    render,
    onShow() { st.panels.forEach((p) => p.start()); },
    onHide() { st.panels.forEach((p) => p.stop()); },
    commands: () => S.METRIC_RANGES.map(([k, , name]) => ({ group: "Telemetry", label: `Telemetry: last ${name}`, hint: "every chart",
      run: () => { S.go("telemetry"); st.panels.forEach((p) => { const b = p.card.querySelector(`[data-r="${k}"]`); if (b) b.click(); }); } })),
  });
})();

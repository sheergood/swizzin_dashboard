/* Network (System Dashboard), two tabs: Traffic (this file) and Speed tests (page-netperf.js).
   Traffic: throughput over time (the standard history chart, 5 minutes to 30 days, live for short ranges) with
   the live rate, the interface and vnStat's totals under it, then vnStat's tables: the last 24 hours, 30 days,
   12 months and the top days. Data: /api/metrics (via SWZ.telemetry), /api/live and /api/traffic (bus),
   /api/netinfo (core/netinfo.py) and the last speed test (bus "speedtest"). #/network/traffic, #/network/speed. */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages, { esc, fmt, ui, bus, icon, store } = S;
  if (!S.admin) return;

  const API = S.url("api/netinfo");
  const st = { el: null, panel: null, info: null, shown: false, timer: 0, reveal: false, tab: store.get("nw.tab", "days"), chart: null, foot: null };
  const q = (sel) => st.el && st.el.querySelector(sel);
  const TABS = [["hours", "Hourly", "Last 24 hours"], ["days", "Daily", "Last 30 days"], ["months", "Monthly", "Last 12 months"], ["top", "Top days", "Busiest days"]];

  /* ------------------------------------------------------------ masking */
  const mask4 = (a) => { const p = String(a).split("."); return p.length === 4 ? `${p[0]}.${p[1]}.•••.•••` : "•••"; };
  const mask6 = (a) => { const p = String(a).split(":").filter(Boolean); return p.length ? `${p.slice(0, 2).join(":")}:••••:…` : "•••"; };
  const maskMac = (m) => { const p = String(m || "").split(":"); return p.length === 6 ? `${p.slice(0, 3).join(":")}:••:••:••` : "–"; };
  const addr = (a) => (st.reveal ? `${a.address}${a.prefix != null ? "/" + a.prefix : ""}` : a.family === "inet" ? mask4(a.address) : mask6(a.address));
  const linkText = (mbps) => (mbps >= 1000 ? `${+(mbps / 1000).toFixed(1)} Gbit/s` : `${mbps} Mbit/s`);
  const portPct = (v, link) => (link > 0 && v != null ? ` · ${(Math.min(100, (v * 8) / (link * 1e4))).toFixed((v * 8) / (link * 1e6) < .1 ? 1 : 0)}% of the port` : "");

  /* ------------------------------------------------------------ the three columns under the chart */
  function footer(el) {
    st.foot = el;
    el.classList.add("tm-cols", "nw-cols");
    el.innerHTML = `<div class="tm-col"><h3>Live throughput ${ui.info("From the kernel's counters on the main interface, every 2 seconds.", "Live throughput")}</h3><div id="nwLive"></div></div>`
      + `<div class="tm-col"><h3>Interface ${ui.info("The interface with the default route: the one internet traffic goes through. Read from /sys/class/net and iproute2.", "Interface")}`
      + `<button type="button" class="nw-reveal" id="nwReveal" aria-pressed="false">${icon("search", 13)}<span>Show addresses</span></button></h3><div id="nwIf"></div></div>`
      + `<div class="tm-col"><h3>Traffic totals ${ui.info("Counted by vnStat, which keeps its own record of every hour, day and month (received = download, sent = upload).", "Traffic totals")}</h3><div id="nwTot"></div></div>`;
    el.querySelector("#nwReveal").addEventListener("click", (e) => {
      st.reveal = !st.reveal;
      const b = e.currentTarget; b.setAttribute("aria-pressed", String(st.reveal));
      b.querySelector("span").textContent = st.reveal ? "Hide addresses" : "Show addresses";
      paintIf();
    });
    paintLive(); paintIf(); paintTotals();
  }
  function paintLive() {
    const box = st.foot && st.foot.querySelector("#nwLive"); if (!box) return;
    const d = (bus.last("live") || {}).data, sys = (bus.last("system") || {}).data || {};
    const i = (st.info && st.info.iface) || {}, ifc = d ? (d.net.ifaces || {})[d.net.iface] || {} : {};
    const link = i.speed || sys.link_speed;
    const tot = ifc.rx != null ? ifc.rx + (ifc.tx || 0) : null;
    const s = i.stats || {}, errs = (s.rx_errors || 0) + (s.tx_errors || 0), drops = (s.rx_dropped || 0) + (s.tx_dropped || 0);
    box.innerHTML = ui.kv([
      ["RX (download)", `<b>${fmt.rate(ifc.rx)}</b> <span class="muted">${fmt.bits(ifc.rx)}${portPct(ifc.rx, link)}</span>`],
      ["TX (upload)", `<b>${fmt.rate(ifc.tx)}</b> <span class="muted">${fmt.bits(ifc.tx)}${portPct(ifc.tx, link)}</span>`],
      ["Total", `${fmt.rate(tot)} <span class="muted">${fmt.bits(tot)}</span>`],
      ["Since boot", ifc.rx_total != null ? `↓ ${fmt.bytes(ifc.rx_total)} · ↑ ${fmt.bytes(ifc.tx_total)}` : "–", "Counted by the kernel since the server started."],
      i.available ? ["Errors · drops", `<span class="${errs ? "lv warn" : ""}">${fmt.num(errs)}</span> · <span class="${drops ? "lv warn" : ""}">${fmt.num(drops)}</span>`,
        "Packets the interface couldn't receive or send (errors) and packets it threw away (drops) since boot. A few drops are normal; errors that keep rising point at a cable, card or driver problem."] : null,
    ]);
  }
  function paintIf() {
    const box = st.foot && st.foot.querySelector("#nwIf"); if (!box) return;
    const i = (st.info && st.info.iface) || null, d = (bus.last("live") || {}).data, sp = (bus.last("speedtest") || {}).data;
    const reveal = st.foot.querySelector("#nwReveal");
    if (!i) { box.innerHTML = `<p class="muted">Loading…</p>`; return; }
    if (!i.available) { box.innerHTML = `<p class="muted">${esc(i.reason || "No interface.")}</p>`; reveal.hidden = true; return; }
    const v4 = (i.addresses || []).filter((a) => a.family === "inet"), v6 = (i.addresses || []).filter((a) => a.family === "inet6" && a.scope === "global");
    reveal.hidden = !(v4.length || v6.length || i.mac);
    const m = st.panel && st.panel.resp;
    const last = sp && sp.last;
    box.innerHTML = ui.kv([
      ["Name", `<code>${esc(i.name)}</code> <span class="badge ${i.operstate === "up" ? "good" : i.operstate === "down" ? "crit" : ""}">${esc(i.operstate || "unknown")}</span>`],
      ["Link", i.speed ? `${esc(linkText(i.speed))}${i.duplex ? ` · ${esc(i.duplex)} duplex` : ""}` : i.virtual ? "virtual (no speed reported)" : "not reported",
        "The speed and duplex the network card negotiated with the switch. Virtual machines and some cloud servers don't report one."],
      ["MTU", i.mtu ? `${fmt.num(i.mtu)} bytes` : "–", "The largest packet the interface sends. 1500 is standard Ethernet; 9000 is a jumbo frame."],
      ["MAC", `<code>${esc(st.reveal ? i.mac || "–" : maskMac(i.mac))}</code>`, "The card's hardware address. Hidden until you press Show addresses."],
      ["IPv4", v4.length ? v4.map((a) => `<code>${esc(addr(a))}</code>`).join("<br>") : "none"],
      ["IPv6", v6.length ? v6.map((a) => `<code>${esc(addr(a))}</code>`).join("<br>") : "none", "Global IPv6 addresses (link-local ones aren't listed)."],
      ["Gateway", i.gateway4 || i.gateway6 ? `<code>${esc(st.reveal ? (i.gateway4 || i.gateway6) : i.gateway4 ? mask4(i.gateway4) : mask6(i.gateway6))}</code>` : "–"],
      i.driver ? ["Driver", `<code>${esc(i.driver)}</code>`] : null,
      ["TCP", `${esc(i.tcp_cc || "–")} · ${esc(i.qdisc || "–")}`, "TCP congestion control and the default queueing discipline. BBR with fq usually gets the most out of a long-distance line."],
      ["Source", `${d ? "live counters every 2 s" : "live counters…"}${m && m.available ? " · history from the metrics collector" : " · no history yet"}`,
        "Live numbers come from /proc/net/dev through the panel; the chart's history from swizzin's metrics collector (5-second samples)."],
      ["Speed test", last ? `↓ ${esc(mbit(last.download))} · ↑ ${esc(mbit(last.upload))} <span class="muted">${esc(fmt.agoTs(last.at))}</span> <a class="nw-link" href="#/network/speed">Details</a>` : `<a class="nw-link" href="#/network/speed">Run one in Speed tests</a>`],
    ]);
  }
  const mbit = (v) => (v == null ? "–" : v >= 1000 ? (v / 1000).toFixed(2) + " Gbit/s" : (v >= 100 ? Math.round(v) : (+v).toFixed(1)) + " Mbit/s");
  function totals() {
    const v = st.info && st.info.vnstat;
    if (v && v.available) return v.totals;
    const t = (bus.last("traffic") || {}).data;
    return t && t.available ? { today: t.today, yesterday: t.yesterday, month: t.month, prev_month: t.prev_month, all: t.all } : null;
  }
  function paintTotals() {
    const box = st.foot && st.foot.querySelector("#nwTot"); if (!box) return;
    const t = totals(), v = st.info && st.info.vnstat;
    if (!t) { box.innerHTML = `<p class="muted">${esc((v && v.reason) || "vnStat has no totals yet.")}</p>`; return; }
    const row = (label, x) => [label, `↓ <b>${fmt.bytes(x.rx)}</b> · ↑ ${fmt.bytes(x.tx)}`];
    box.innerHTML = ui.kv([
      ["Today RX", `<b>${fmt.bytes(t.today.rx)}</b>`], ["Today TX", `<b>${fmt.bytes(t.today.tx)}</b>`],
      row("Yesterday", t.yesterday), row("This month", t.month), row("Last month", t.prev_month), row("All time", t.all),
      v && v.since ? ["Counting since", esc(new Date(v.since + "T00:00").toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }))] : null,
    ]);
  }

  /* ------------------------------------------------------------ vnStat tables */
  const DAYF = new Intl.DateTimeFormat([], { weekday: "short", day: "numeric", month: "short" });
  const DAYY = new Intl.DateTimeFormat([], { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const MONF = new Intl.DateTimeFormat([], { month: "long", year: "numeric" });
  const parseDay = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d); };
  const hourLabel = (r) => { const h = r.label.slice(11, 13); return `${r.label.slice(0, 10) === todayIso() ? "Today" : "Yesterday"} ${h}:00–${String((+h + 1) % 24).padStart(2, "0")}:00`; };
  const todayIso = () => { const d = (st.info && st.info.vnstat && st.info.vnstat.days) || []; return d.length ? d[d.length - 1].date : ""; };
  function rowsFor(tab) {
    const v = st.info && st.info.vnstat; if (!v || !v.available) return [];
    if (tab === "hours") return v.hours.slice().reverse().map((r) => ({ label: hourLabel(r), rx: r.rx, tx: r.tx, cur: r.current, t: r.t }));
    if (tab === "days") return v.days.slice().reverse().map((r) => ({ label: DAYF.format(parseDay(r.date)), rx: r.rx, tx: r.tx, cur: r.current, t: r.t }));
    if (tab === "months") return v.months.slice().reverse().map((r) => ({ label: MONF.format(parseDay(r.month + "-01")), rx: r.rx, tx: r.tx, cur: r.current, t: r.t }));
    return v.top.map((r, i) => ({ label: DAYY.format(parseDay(r.date)), rank: i + 1, rx: r.rx, tx: r.tx, t: r.t }));
  }
  function paintVn() {
    const card = q("#nwVn"); if (!card) return;
    const v = st.info && st.info.vnstat;
    card.querySelectorAll(".nw-tabs [data-tab]").forEach((b) => { const on = b.dataset.tab === st.tab; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; });
    const body = card.querySelector(".nw-vn"), msg = card.querySelector(".nw-vn-msg");
    if (!v) { msg.hidden = false; msg.innerHTML = ui.empty("Loading vnStat…"); body.hidden = true; return; }
    if (!v.available) {
      msg.hidden = false; body.hidden = true;
      msg.innerHTML = `<div class="empty">${esc(v.reason || "vnStat isn't counting yet.")} vnStat saves its counts every 5 minutes once its service runs.</div>`;
      card.setSub("vnStat isn't counting yet"); return;
    }
    msg.hidden = true; body.hidden = false;
    const since = v.since ? ` since ${new Date(v.since + "T00:00").toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}` : "";
    card.setSub(`${TABS.find((t) => t[0] === st.tab)[2]} on ${v.iface}, counted by vnStat${since} · server time`);
    ui.setStamp(card.stampEl, v.t);
    const rows = rowsFor(st.tab);
    // chart (not for Top days: those aren't a time series)
    const chartBox = card.querySelector(".nw-vn-chart");
    chartBox.hidden = st.tab === "top";
    body.classList.toggle("top", st.tab === "top");
    if (st.tab !== "top") {
      const src = st.tab === "hours" ? v.hours : st.tab === "days" ? v.days : v.months;
      const step = st.tab === "hours" ? 3600 : st.tab === "days" ? 86400 : 30 * 86400;
      const t = src.map((r) => r.t), labels = rows.slice().reverse().map((r) => r.label);
      st.chart.o.when = (ts, i) => labels[i] || "";
      st.chart.setData({ t, step, data: { rx: src.map((r) => r.rx), tx: src.map((r) => r.tx) } }, t.length ? [t[0], t[t.length - 1]] : null);
      st.chart.message(t.length ? null : "No data in this period yet.");
      chartBox.querySelector(".nw-ch-note").textContent = st.tab === "hours" ? "Bytes per hour" : st.tab === "days" ? "Bytes per day" : "Bytes per month";
    }
    const max = Math.max(1, ...rows.map((r) => r.rx + r.tx));
    const sum = rows.reduce((a, r) => ({ rx: a.rx + r.rx, tx: a.tx + r.tx }), { rx: 0, tx: 0 });
    const n = rows.length || 1;
    const head = st.tab === "hours" ? "Hour" : st.tab === "days" ? "Day" : st.tab === "months" ? "Month" : "Day";
    card.querySelector(".nw-vn-table").innerHTML = rows.length ? `<table class="nw-table"><caption class="sr">${esc(TABS.find((x) => x[0] === st.tab)[2])}: data received and sent</caption><thead><tr>`
      + (st.tab === "top" ? `<th scope="col" class="num">#</th>` : "")
      + `<th scope="col">${head}</th><th scope="col" class="num">Received</th><th scope="col" class="num">Sent</th><th scope="col" class="num">Total</th><th scope="col"><span class="sr">Share</span></th></tr></thead><tbody>`
      + rows.map((r) => `<tr${r.cur ? ' class="cur"' : ""}>${st.tab === "top" ? `<td class="num muted">${r.rank}</td>` : ""}<td>${esc(r.label)}${r.cur ? ` <span class="nw-now">${st.tab === "months" ? "so far" : "now"}</span>` : ""}</td>`
        + `<td class="num">${fmt.bytes(r.rx)}</td><td class="num">${fmt.bytes(r.tx)}</td><td class="num"><b>${fmt.bytes(r.rx + r.tx)}</b></td>`
        + `<td class="nw-bar" aria-hidden="true"><span><i class="rx" style="width:${(r.rx / max * 100).toFixed(2)}%"></i><i class="tx" style="width:${(r.tx / max * 100).toFixed(2)}%"></i></span></td></tr>`).join("")
      + `</tbody>${st.tab === "top" ? "" : `<tfoot><tr><td>Total</td><td class="num">${fmt.bytes(sum.rx)}</td><td class="num">${fmt.bytes(sum.tx)}</td><td class="num"><b>${fmt.bytes(sum.rx + sum.tx)}</b></td><td></td></tr>`
        + `<tr class="avg"><td>Average</td><td class="num">${fmt.bytes(sum.rx / n)}</td><td class="num">${fmt.bytes(sum.tx / n)}</td><td class="num">${fmt.bytes((sum.rx + sum.tx) / n)}</td><td></td></tr></tfoot>`}</table>`
      : ui.empty("Nothing counted yet.");
  }

  async function loadInfo(fresh) {
    clearTimeout(st.timer);
    try { st.info = await S.getJSON(API + (fresh ? "?fresh=1" : "")); }
    catch (e) { if (!st.info) st.info = { iface: { available: false, reason: `Couldn't read the interface (${e.message}).` }, vnstat: { available: false, reason: `Couldn't read vnStat (${e.message}).` } }; }
    paintIf(); paintLive(); paintTotals(); paintVn(); meta();
    if (st.shown) st.timer = setTimeout(loadInfo, 60000);
  }
  function meta() {
    if (P.tabNow("network") !== "traffic") return;
    const parts = [], m = st.panel && st.panel.resp, v = st.info && st.info.vnstat, i = st.info && st.info.iface;
    if (i && i.available) parts.push(`${i.name}${i.speed ? " · " + linkText(i.speed) : ""}`);
    parts.push(m && m.available ? `History ${fmt.agoTs(m.last)}` : m ? "History not installed" : "History…");
    if (v && v.available) parts.push(`vnStat read ${fmt.agoTs(v.t)}`);
    P.setMeta("network", parts.join(" · "));
  }

  function render(el) {
    st.el = el;
    st.panel = S.telemetry.panel("net", { id: "nw-net", span: 12, range: "15m", title: "Network throughput",
      subtitle: "Received and sent on the main interface", footer,
      onData: (r, mp) => { mp.card._resp = r; const ifc = (r.meta && r.meta.iface) || ((bus.last("live") || {}).data || { net: {} }).net.iface;
        mp.card.setSub(ifc ? `Received (RX) and sent (TX) on ${ifc}${mp.span <= 3600 ? ", live" : ""}` : "Received and sent on the main interface"); paintIf(); meta(); } });
    const vn = ui.card({ id: "nwVn", span: 12, icon: "calendar", tone: "pink", title: "Data transferred", subtitle: "Counted by vnStat",
      info: "vnStat counts every byte through the interface and keeps hours, days and months. Received is download, sent is upload. Times are the server's.",
      tools: `<span class="seg nw-tabs" role="tablist" aria-label="vnStat period">${TABS.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="false" aria-controls="nwVnPanel">${l}</button>`).join("")}</span>` });
    vn.body.innerHTML = `<div class="nw-vn-msg"></div><div class="nw-vn" id="nwVnPanel" role="tabpanel" hidden>`
      + `<div class="nw-vn-chart"><div class="sub-head"><span class="nw-ch-note">Bytes per day</span></div><div class="nw-ch"></div></div>`
      + `<div class="nw-vn-table" tabindex="0" role="region" aria-label="vnStat table"></div></div>`;
    [st.panel.card, vn].forEach((c) => el.appendChild(c));
    st.chart = new S.TimeChart(vn.querySelector(".nw-ch"), { id: "nw-vn", label: "Data transferred", unit: "bytes", height: 230, points: true,
      series: [{ key: "rx", name: "Received", color: "--s1" }, { key: "tx", name: "Sent", color: "--s2" }] });
    const tabs = vn.querySelector(".nw-tabs");
    const pick = (b) => { st.tab = b.dataset.tab; store.set("nw.tab", st.tab); paintVn(); };
    tabs.addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) pick(b); });
    tabs.addEventListener("keydown", (e) => {
      const list = [...tabs.querySelectorAll("[data-tab]")], i = list.findIndex((b) => b.dataset.tab === st.tab);
      const j = e.key === "ArrowRight" ? (i + 1) % list.length : e.key === "ArrowLeft" ? (i - 1 + list.length) % list.length : e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : -1;
      if (j < 0) return;
      e.preventDefault(); pick(list[j]); list[j].focus();
    });
    let lastLive = 0;
    bus.on("live", () => { if (st.shown && Date.now() - lastLive > 1900) { lastLive = Date.now(); paintLive(); } });
    bus.on("traffic", () => { if (st.shown) paintTotals(); });
    bus.on("speedtest", () => { if (st.shown) paintIf(); });
    bus.on("system", () => { if (st.shown) paintLive(); });
    bus.on("refresh", () => { if (st.shown) loadInfo(true); });
    paintVn();
  }

  P.tab("network", {
    id: "traffic", title: "Traffic", order: 10, icon: "network", hint: "throughput, the interface and data transferred",
    render,
    onShow() { if (st.shown) return; st.shown = true; st.panel.start(); loadInfo(false); meta(); st.meta = setInterval(meta, 5000); },
    onHide() { st.shown = false; st.panel.stop(); clearTimeout(st.timer); clearInterval(st.meta); },
  });
  P.register(Object.assign({
    id: "network", group: "system", order: 60, icon: "network", title: "Network",
    subtitle: "Traffic from the last minutes to the last month, the interface and data transferred; speed tests on demand or on a schedule.",
  }, P.tabbed("network", { label: "Network", first: "traffic" })));
})();

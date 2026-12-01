/* swizzin glass dashboard — vanilla JS, no dependencies */
(() => {
  "use strict";
  const S = window.SWZ;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* Country flag as a bundled SVG (static/img/flags, from flag-icons, MIT): Windows shows flag emoji
     as two plain letters. If a flag file is ever missing, the country code chip takes its place. */
  const flagHTML = (cc, name) => S.flags && /^[A-Za-z]{2}$/.test(cc || "")
    ? `<img class="flag" src="${esc(S.flags + cc.toLowerCase())}.svg" width="18" height="13" alt="${esc(name || cc.toUpperCase())}" title="${esc(name || cc.toUpperCase())}" data-cc="${esc(cc.toUpperCase())}">`
    : "";
  document.addEventListener("error", (e) => {
    const im = e.target;
    if (im && im.classList && im.classList.contains("flag")) {
      const chip = document.createElement("span");
      chip.className = "cc"; chip.textContent = im.dataset.cc || ""; chip.title = im.title;
      im.replaceWith(chip);
    }
  }, true);  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const HISTORY = 90;           // points kept (90 × 2 s = 3 min)
  const LIVE_MS = 2000;

  /* ------------------------------------------------------------ formatting */
  const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];   // binary units, same as vnstat and qBittorrent
  function bytes(n, dp = 1) {
    if (n == null || isNaN(n)) return "–";
    let i = 0; n = Number(n);
    while (Math.abs(n) >= 1024 && i < UNITS.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n.toFixed(0) : n.toFixed(n >= 100 ? 0 : dp)) + " " + UNITS[i];
  }
  const rate = (n) => (n == null ? "–" : bytes(n) + "/s");
  const mbps = (n) => (n == null ? "–" : ((n * 8) / 1e6).toFixed(n * 8 >= 1e9 ? 0 : 1) + " Mbps");
  function dur(sec) {
    sec = Math.floor(sec); const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
  }
  const hours = (h) => (h == null ? "–" : h >= 24 * 365 ? (h / 8766).toFixed(1) + " y" : h >= 48 ? Math.round(h / 24) + " d" : h + " h");
  const pct = (v, dp = 0) => (v == null ? "–" : Number(v).toFixed(dp) + "%");
  const lvl = (v, w, c) => (v == null ? "" : v >= c ? "crit" : v >= w ? "warn" : "good");
  const LVL_TEXT = { good: "Normal", warn: "Warm", crit: "Hot" };
  const levelColor = (l) => ({ good: css("--good"), warn: css("--warn"), crit: css("--crit"), serious: css("--serious") }[l] || css("--s1"));

  /* ------------------------------------------------------------ fetch */
  async function getJSON(url) {
    const r = await fetch(url, { credentials: "same-origin", headers: { "X-Requested-With": "XMLHttpRequest" } });
    if (r.status === 401) { location.reload(); throw new Error("auth"); }
    if (!r.ok) throw new Error(r.status);
    return r.json();
  }

  /* CSS zoom applied on very large screens (see glass.css). getBoundingClientRect/clientX are in
     viewport pixels, while style.left/top are in zoomed CSS pixels, so positions are divided by it. */
  const zoom = () => document.documentElement.currentCSSZoom || parseFloat(getComputedStyle(document.documentElement).zoom) || 1;

  /* ------------------------------------------------------------ tooltip */
  const tip = $("tip");
  function showTip(html, x, y) {
    tip.innerHTML = html; tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let left = x + 16, top = y + 16;
    if (left + r.width > innerWidth - 8) left = x - r.width - 16;
    if (top + r.height > innerHeight - 8) top = y - r.height - 16;
    const z = zoom(); tip.style.left = left / z + "px"; tip.style.top = top / z + "px";
  }
  const hideTip = () => { tip.hidden = true; };

  // fail2ban jails swizzin sets up, in plain words (any other jail keeps its own name)
  const JAILS = { sshd: "SSH", "swizzin-panel": "panel login", "swizzin-nginx-auth": "app login", "swizzin-filebrowser": "file login", "swizzin-scan": "scanner" };
  const jailName = (n) => JAILS[n] || n;

  let toastTimer;
  function toast(msg) {
    const t = $("toast"); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2600);
  }

  /* ------------------------------------------------------------ chart */
  class LineChart {
    constructor(el, opts) {
      this.el = el; this.o = opts; this.data = opts.series.map(() => []);
      this.c = document.createElement("canvas"); el.appendChild(this.c);
      this.ctx = this.c.getContext("2d"); this.hover = null;
      new ResizeObserver(() => this.resize()).observe(el);
      el.addEventListener("pointermove", (e) => this.onMove(e));
      el.addEventListener("pointerleave", () => { this.hover = null; hideTip(); this.draw(); });
      this.resize();
    }
    push(values) {
      values.forEach((v, i) => { const d = this.data[i]; d.push(v); if (d.length > HISTORY) d.shift(); });
      this.draw();
      if (this.hover != null) this.tooltipAt(this.hover.i, this.hover.x, this.hover.y);
    }
    resize() {
      const dpr = devicePixelRatio || 1, z = zoom(), r = this.el.getBoundingClientRect();
      this.w = r.width / z; this.h = r.height / z;            // drawing units = layout px (match the page's text size)
      this.c.width = Math.round(r.width * dpr); this.c.height = Math.round(r.height * dpr);
      this.ctx.setTransform(dpr * z, 0, 0, dpr * z, 0, 0); this.draw();
    }
    max() {
      if (this.o.max) return this.o.max;
      let m = 0; this.data.forEach((d) => d.forEach((v) => { if (v > m) m = v; }));
      if (m <= 0) return 1;
      const p = Math.pow(1024, Math.floor(Math.log(m) / Math.log(1024)));   // nice ceiling in binary units
      const steps = [1, 2, 4, 8, 10, 20, 40, 80, 100, 200, 400, 800, 1000];   // divide cleanly into 4
      for (const s of steps) if (s * p >= m * 1.1) return s * p;
      return m * 1.2;
    }
    geom() { return { l: this.o.axisW || 48, r: 8, t: 10, b: 20 }; }
    draw() {
      const { ctx, w, h } = this; if (!w) return;
      const g = this.geom(), pw = w - g.l - g.r, ph = h - g.t - g.b, max = this.max();
      ctx.clearRect(0, 0, w, h);
      // recessive grid + axis labels (text in text inks)
      ctx.font = "11px " + css("--sans"); ctx.textBaseline = "middle"; ctx.textAlign = "right";
      for (let k = 0; k <= 4; k++) {
        const y = g.t + ph - (ph * k) / 4;
        ctx.strokeStyle = k === 0 ? css("--grid-strong") : css("--grid");
        ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(g.l, Math.round(y) + .5); ctx.lineTo(w - g.r, Math.round(y) + .5); ctx.stroke();
        ctx.fillStyle = css("--ink-3"); ctx.fillText(this.o.fmtAxis((max * k) / 4), g.l - 8, y);
      }
      ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      ctx.fillText("3 min ago", g.l, h - 4); ctx.textAlign = "right"; ctx.fillText("now", w - g.r, h - 4);
      const X = (i) => g.l + (pw * i) / (HISTORY - 1);
      const Y = (v) => g.t + ph - (Math.min(v, max) / max) * ph;
      this.data.forEach((d, si) => {
        if (d.length < 2) return;
        const off = HISTORY - d.length, color = this.o.series[si].color();
        const path = new Path2D();
        d.forEach((v, i) => (i ? path.lineTo(X(i + off), Y(v ?? 0)) : path.moveTo(X(i + off), Y(v ?? 0))));
        if (this.o.fill) {
          const area = new Path2D(path); area.lineTo(X(HISTORY - 1), g.t + ph); area.lineTo(X(off), g.t + ph); area.closePath();
          const grad = ctx.createLinearGradient(0, g.t, 0, g.t + ph);
          grad.addColorStop(0, color + (this.data.length > 1 ? "33" : "55")); grad.addColorStop(1, color + "00");
          ctx.fillStyle = grad; ctx.fill(area);
        }
        ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.lineCap = "round";
        ctx.shadowColor = color + "99"; ctx.shadowBlur = 8; ctx.stroke(path); ctx.shadowBlur = 0;
        // end marker with surface ring
        const lx = X(HISTORY - 1), ly = Y(d[d.length - 1] ?? 0);
        ctx.beginPath(); ctx.arc(lx, ly, 4, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = "rgba(10,12,20,.9)"; ctx.stroke();
      });
      if (this.hover != null) {
        const x = X(this.hover.i);
        ctx.strokeStyle = css("--cursor"); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(Math.round(x) + .5, g.t); ctx.lineTo(Math.round(x) + .5, g.t + ph); ctx.stroke();
        this.data.forEach((d, si) => {
          const v = d[this.hover.i - (HISTORY - d.length)]; if (v == null) return;
          ctx.beginPath(); ctx.arc(x, Y(v), 4.5, 0, Math.PI * 2); ctx.fillStyle = this.o.series[si].color(); ctx.fill();
          ctx.lineWidth = 2; ctx.strokeStyle = "rgba(10,12,20,.9)"; ctx.stroke();
        });
      }
    }
    onMove(e) {
      const z = zoom(), r = this.el.getBoundingClientRect(), g = this.geom();
      const pw = r.width / z - g.l - g.r;
      let i = Math.round((((e.clientX - r.left) / z - g.l) / pw) * (HISTORY - 1));
      const len = Math.max(...this.data.map((d) => d.length));
      i = Math.max(HISTORY - len, Math.min(HISTORY - 1, i));
      if (!len) return;
      this.hover = { i, x: e.clientX, y: e.clientY }; this.draw(); this.tooltipAt(i, e.clientX, e.clientY);
    }
    tooltipAt(i, x, y) {
      const ago = (HISTORY - 1 - i) * (LIVE_MS / 1000);
      let html = `<div class="t-title">${ago ? ago + " s ago" : "now"}</div>`;
      this.data.forEach((d, si) => {
        const v = d[i - (HISTORY - d.length)], s = this.o.series[si];
        html += `<div class="t-row"><span><i class="dot" style="background:${s.color()}"></i>${s.name}</span><b>${this.o.fmtTip(v)}</b></div>`;
      });
      showTip(html, x, y);
    }
  }

  /* ------------------------------------------------------------ motion
     Everything that moves stops for "reduce motion" (the system setting) and for the menu's Ambient motion
     switch (html[data-motion="off"]); CSS handles its own animations, this is for the ones made in script. */
  const reduceQ = window.matchMedia ? matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  const calm = () => document.documentElement.dataset.motion === "off" || reduceQ.matches;
  // a number that counts to its new value (600 ms, easing out) instead of jumping
  function tween(el, to, fmt) {
    if (!el) return;
    fmt = fmt || ((v) => String(Math.round(v)));
    const from = parseFloat(el.dataset.v);
    if (el._tw) cancelAnimationFrame(el._tw);
    if (to == null || isNaN(to)) { el.dataset.v = ""; el.textContent = "–"; return; }
    el.dataset.v = to;
    if (calm() || isNaN(from) || from === to || document.hidden) { el.textContent = fmt(to); return; }
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 600), e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(from + (to - from) * e);
      el._tw = k < 1 ? requestAnimationFrame(step) : 0;
    };
    el._tw = requestAnimationFrame(step);
  }

  /* ------------------------------------------------------------ ring */
  const CIRC = 2 * Math.PI * 50;
  function setRing(id, value, level) {
    const el = $(id); if (!el) return;
    el.style.strokeDashoffset = CIRC * (1 - Math.max(0, Math.min(100, value || 0)) / 100);
    const c = level && level !== "good" ? levelColor(level) : css("--s1");
    el.style.stroke = c; el.style.filter = `drop-shadow(0 0 6px ${c}88)`;
  }

  /* ------------------------------------------------------------ glass sheen + prefs */
  document.addEventListener("pointermove", (e) => {
    const g = e.target.closest && e.target.closest(".glass"); if (!g) return;
    const r = g.getBoundingClientRect();
    g.style.setProperty("--mx", e.clientX - r.left + "px"); g.style.setProperty("--my", e.clientY - r.top + "px");
  }, { passive: true });

  const store = {
    get(k, d) { try { const v = localStorage.getItem("swz." + k); return v == null ? d : v; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem("swz." + k, v); } catch (_) { /* storage unavailable */ } },
  };
  function applyPrefs() {
    document.documentElement.dataset.refraction = store.get("refraction", "on");
    document.documentElement.dataset.motion = store.get("motion", "on");
    $("optRefraction").checked = store.get("refraction", "on") === "on";
    $("optMotion").checked = store.get("motion", "on") === "on";
  }
  $("optRefraction").addEventListener("change", (e) => { store.set("refraction", e.target.checked ? "on" : "off"); applyPrefs(); });
  $("optMotion").addEventListener("change", (e) => { store.set("motion", e.target.checked ? "on" : "off"); applyPrefs(); });
  applyPrefs();

  /* ------------------------------------------------------------ living sky */
  const SKY = window.SWZ_SKY;
  let savePrefs = () => {};
  if (SKY) {
    SKY.init({ canvas: $("sky"), fps: 24, interactive: true, speed: .6, max: 200 });
    const SRC = { device: "this device's location", server: "the server's location", timezone: "your time zone (no location yet)" };
    const paintSkyMenu = (st) => {
      $("skyPhase").textContent = st.phase + (st.mode === "auto" ? ` · sun ${st.elevation >= 0 ? "+" : ""}${Math.round(st.elevation)}°` : "");
      $("skySrc").textContent = st.mode === "auto" ? `Obsidian & Porcelain follows the sun at ${SRC[st.source] || st.source}; updates every minute.` : `Always ${st.mode === "day" ? "light" : "dark"}. Choose Auto to follow the real sun.`;
      document.querySelectorAll(".sky-seg [data-skymode]").forEach((b) => { const on = b.dataset.skymode === st.mode; b.setAttribute("aria-selected", String(on)); b.setAttribute("aria-checked", String(on)); });
    };
    // remember the choice on the server too, so every browser you sign in from looks the same
    let prefTimer = 0;
    savePrefs = function () {
      clearTimeout(prefTimer);
      prefTimer = setTimeout(() => {
        fetch(S.api.prefs, { method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
          body: JSON.stringify({ sky: SKY.mode() }) }).catch(() => {});
      }, 400);
    };
    document.addEventListener("swz-sky", (e) => paintSkyMenu(e.detail));
    paintSkyMenu(SKY.state());
    document.querySelectorAll(".sky-seg [data-skymode]").forEach((b) => b.addEventListener("click", () => { SKY.setMode(b.dataset.skymode); savePrefs(); }));
  }

  const menu = $("menu"), menuBtn = $("menuBtn");
  menuBtn.addEventListener("click", (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; menuBtn.setAttribute("aria-expanded", String(!menu.hidden)); });
  document.addEventListener("click", (e) => { if (!menu.contains(e.target)) { menu.hidden = true; menuBtn.setAttribute("aria-expanded", "false"); } });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    hideTip();
    if (!menu.hidden) { const back = menu.contains(document.activeElement); menu.hidden = true; menuBtn.setAttribute("aria-expanded", "false"); if (back) menuBtn.focus(); }
  });

  /* ============================================================ ADMIN: system + live */
  let sys = null, threads = 1, drivesCache = [], lastLive = null, hostName = "";
  const cpuChart = S.admin ? new LineChart($("cpuChart"), {
    max: 100, fill: true,
    series: [{ name: "CPU", color: () => css("--s1") }],
    fmtAxis: (v) => v.toFixed(0) + "%", fmtTip: (v) => pct(v, 1),
  }) : null;
  const netChart = S.admin ? new LineChart($("netChart"), {
    fill: true, axisW: 72,
    series: [{ name: "Download", color: () => css("--s1") }, { name: "Upload", color: () => css("--s2") }],
    fmtAxis: (v) => (v ? bytes(v, 0) + "/s" : "0"), fmtTip: (v) => (v == null ? "–" : `${rate(v)} · ${mbps(v)}`),
  }) : null;

  async function loadSystem() {
    sys = await getJSON(S.api.system);
    threads = sys.cpu_threads || 1;
    $("host").textContent = sys.hostname;
    if ($("sysline")) $("sysline").textContent = `${sys.os} · ${sys.kernel}`;   // non-admin header
    hostName = sys.hostname; setTitle();
    renderInventory();
    $("cpuModel").textContent = `${sys.cpu_model} · ${sys.cpu_cores} cores / ${sys.cpu_threads} threads${sys.cpu_max_mhz ? " · up to " + (sys.cpu_max_mhz / 1000).toFixed(2) + " GHz" : ""}`;
    $("loadThreads").textContent = `${threads} threads`;
    const link = sys.link_speed && sys.link_speed > 0 ? (sys.link_speed >= 1000 ? sys.link_speed / 1000 + " Gbit" : sys.link_speed + " Mbit") : "–";
    $("netLink").textContent = `link ${link}`;
    $("netCc").textContent = [sys.tcp_cc, sys.qdisc].filter(Boolean).join(" · ") || "–";
  }

  let liveAt = 0;
  function renderLive(d) {
    // the charts and sparklines assume one point every LIVE_MS; after a gap (hidden tab, sleep, outage)
    // start them again rather than drawing minutes of history as seconds
    const now = Date.now();
    if (liveAt && now - liveAt > LIVE_MS * 4) {
      [cpuChart, netChart].forEach((ch) => { if (ch) ch.data = ch.data.map(() => []); });
      coreHist.length = 0; Object.keys(diskHist).forEach((k) => delete diskHist[k]);
    }
    liveAt = now;
    lastLive = d;
    liveState();
    const c = d.cpu;
    // CPU tile
    tween($("cpuPct"), c.total);
    setRing("cpuArc", c.total, lvl(c.total, 75, 92));
    $("cpuFreq").textContent = c.freq_avg ? `${(c.freq_avg / 1000).toFixed(2)} GHz avg` : "– GHz";
    $("cpuIowait").textContent = `iowait ${pct(c.iowait, 1)}`;
    const tl = lvl(c.temp, 80, 92), tb = $("cpuTempBadge");
    tb.className = "badge " + tl; tb.textContent = c.temp != null ? `${Math.round(c.temp)}°C · ${LVL_TEXT[tl]}` : "";
    // memory tile
    const m = d.mem, mp = m.total ? (m.used / m.total) * 100 : 0;
    tween($("memPct"), mp); setRing("memArc", mp, lvl(mp, 85, 95));
    $("memTotal").textContent = bytes(m.total, 0);
    $("memUsed").textContent = `${bytes(m.used)} used`;
    $("swapUsed").textContent = m.swap_total ? `swap ${bytes(m.swap_used)}` : "no swap";
    // network tile
    const ifc = d.net.ifaces[d.net.iface] || Object.values(d.net.ifaces)[0] || {};
    $("netRx").textContent = rate(ifc.rx); $("netTx").textContent = rate(ifc.tx);
    $("netIface").textContent = d.net.iface || ""; $("netIface2").textContent = d.net.iface || "–";
    $("netTotals").innerHTML = [
      ["Down now", mbps(ifc.rx)], ["Up now", mbps(ifc.tx)],
      ["Received since boot", bytes(ifc.rx_total)], ["Sent since boot", bytes(ifc.tx_total)],
      ["Ratio (up / down)", ifc.rx_total ? (ifc.tx_total / ifc.rx_total).toFixed(2) : "–"], ["Uptime", dur(d.uptime)],
    ].map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join("");
    // load tile
    $("load1").textContent = d.load[0].toFixed(2); $("load5").textContent = d.load[1].toFixed(2); $("load15").textContent = d.load[2].toFixed(2);
    $("loadPct").textContent = `${Math.round((d.load[0] / threads) * 100)}% of capacity`;
    $("uptime").textContent = `up ${dur(d.uptime)}`;
    // cpu card stats + cores
    $("cpuStats").innerHTML = [
      [c.temp != null ? Math.round(c.temp) + "°C" : "–", "package"],
      [c.freq_max ? (c.freq_max / 1000).toFixed(2) + " GHz" : "–", "fastest core"],
      [pct(c.iowait, 1), "iowait"],
    ].map(([v, k]) => `<div class="stat"><b>${v}</b><small>${k}</small></div>`).join("");
    const coresEl = $("cores");
    if (coresEl.children.length !== c.cores.length) {
      coresEl.innerHTML = c.cores.map((_, i) => `<div class="core" data-i="${i}"><span class="core-id">C${i}<span class="core-t"></span></span><b class="core-v">–</b><svg class="core-g" viewBox="0 0 ${CORE_HIST - 1} 100" preserveAspectRatio="none" aria-hidden="true"><path class="core-a"/><path class="core-l"/></svg></div>`).join("");
    }
    const tt = c.thread_temps || [];   // temperature of the physical core under each logical CPU
    c.cores.forEach((v, i) => {
      const h = coreHist[i] || (coreHist[i] = []);
      h.push(v == null ? 0 : v); if (h.length > CORE_HIST) h.shift();
      const el = coresEl.children[i], off = CORE_HIST - h.length;
      const pts = h.map((x, j) => `${j + off},${(100 - Math.min(100, x)).toFixed(1)}`).join(" L");
      el.querySelector(".core-l").setAttribute("d", "M" + pts);
      el.querySelector(".core-a").setAttribute("d", `M${off},100 L${pts} L${CORE_HIST - 1},100 Z`);
      el.querySelector(".core-v").textContent = v == null ? "–" : Math.round(v) + "%";
      const t = tt[i], te = el.querySelector(".core-t");
      el.dataset.t = t ? t.c : "";
      el.dataset.v = v;
      if (te) {
        te.textContent = t ? Math.round(t.c) + "°" : "";
        // the CPU's own "high" mark when it reports one (Intel coretemp: tempN_max), else 80/90 °C
        const hi = t && t.high ? t.high : 90, warn = hi - 10;
        te.className = "core-t" + (!t ? "" : t.c >= hi ? " crit" : t.c >= warn ? " warn" : "");
        te.title = t ? `Core temperature ${t.c}°C` + (t.high ? ` (high at ${Math.round(t.high)}°C)` : "") : "";
      }
      el.classList.toggle("hot", v >= 90); el.classList.toggle("busy", v >= 60 && v < 90);
    });
    $("coreTempsLine").textContent = c.core_temps.length ? `core temps ${Math.min(...c.core_temps)}–${Math.max(...c.core_temps)}°C` : "";
    cpuChart.push([c.total]);
    netChart.push([ifc.rx, ifc.tx]);
    renderGpus(d.gpus);
    renderMem(m);
    renderSensors(d.sensors, c.temp);
    renderDriveIO(d.disk_io, true);
  }

  // the Live mark in the top bar: pulses while numbers arrive, says so when they stop
  function liveState() {
    const el = $("live"); if (!el) return;
    const stale = !liveAt || Date.now() - liveAt > LIVE_MS * 4;
    el.classList.toggle("stale", stale);
    $("liveTxt").textContent = stale ? (liveAt ? "Paused" : "Connecting") : "Live";
    el.title = stale ? (liveAt ? `No new numbers since ${new Date(liveAt).toLocaleTimeString()}` : "Waiting for the first numbers")
      : "The numbers on this page update every 2 seconds";
  }

  const CORE_HIST = 60, coreHist = [];
  $("cores") && $("cores").addEventListener("pointermove", (e) => {
    const el = e.target.closest(".core"); if (!el) return hideTip();
    const i = +el.dataset.i, h = coreHist[i] || [], avg = h.length ? h.reduce((a, b) => a + b, 0) / h.length : null;
    showTip(`<div class="t-title">CPU ${i}</div><div class="t-row"><span>Now</span><b>${pct(el.dataset.v === "null" ? null : el.dataset.v, 1)}</b></div>
      <div class="t-row"><span>2-min avg</span><b>${pct(avg, 1)}</b></div><div class="t-row"><span>2-min peak</span><b>${pct(h.length ? Math.max(...h) : null, 0)}</b></div>` +
      (el.dataset.t ? `<div class="t-row"><span>Core temp</span><b>${el.dataset.t}°C</b></div>` : ""), e.clientX, e.clientY);
  });
  $("cores") && $("cores").addEventListener("pointerleave", hideTip);

  function barRow(name, parts, val, title) {
    const segs = parts.filter((p) => p.v > 0).map((p) => `<i style="width:${Math.max(p.v, 0.5).toFixed(2)}%;background:${p.c}" title="${esc(p.t || "")}"></i>`).join("");
    return `<div class="row" ${title ? `title="${esc(title)}"` : ""}><span class="name">${esc(name)}</span><span class="bar">${segs}</span><span class="val">${val}</span></div>`;
  }

  function renderMem(m) {
    const t = m.total || 1, apps = ((m.used) / t) * 100, cache = Math.min((m.cache / t) * 100, 100 - apps);
    let html = barRow("RAM", [{ v: apps, c: css("--s1"), t: "Used by apps" }, { v: cache, c: css("--s3"), t: "Cache / buffers" }],
      `${bytes(m.used)} / ${bytes(m.total, 0)}`);
    if (m.swap_total) {
      const sp = (m.swap_used / m.swap_total) * 100;
      html += barRow("Swap", [{ v: sp, c: levelColor(lvl(sp, 50, 80)) }], `${bytes(m.swap_used)} / ${bytes(m.swap_total, 0)}`);
    }
    html += `<div class="legend-inline"><span><i style="background:${css("--s1")}"></i>Used by apps</span><span><i style="background:${css("--s3")}"></i>Cache / buffers (reclaimable)</span></div>`;
    $("memBreak").innerHTML = html;
  }

  // the live feed's board sensors: only used by the Temperatures card until the server has the collector
  function renderSensors(list, cpuTemp) {
    tp.live = { cpu: cpuTemp, others: list || [] };
    if (tp.data && !tp.data.available) renderTemps();
  }

  function renderGpus(gpus) {
    const box = $("gpus");
    const igpu = gpus.length && gpus.every((g) => g.integrated);
    $("gpuTitle").textContent = igpu ? "Integrated graphics" : "Graphics";
    $("gpuNote").textContent = !gpus.length ? "No GPU detected"
      : igpu ? `${gpus.map((g) => g.vendor).join(" + ")} iGPU · ${gpus[0].driver || "kernel driver"}`
      : `${gpus.length} device${gpus.length > 1 ? "s" : ""} detected`;
    const card = $("gpuCard");
    // only shown when the CPU's iGPU (or a graphics card) is enabled and has a kernel driver
    card.hidden = !gpus.length;
    if (!gpus.length) { box.innerHTML = ""; return; }
    box.innerHTML = gpus.map((g) => {
      const vr = g.vram_total && !g.integrated ? (g.vram_used / g.vram_total) * 100 : null, tl = lvl(g.temp, 80, 90);
      const clockTxt = g.clock ? Math.round(g.clock) + (g.clock_max ? " / " + Math.round(g.clock_max) : "") + " MHz" : "–";
      const metrics = g.integrated ? [
        ["Render node", g.render_node ? g.render_node.replace("/dev/dri/", "") : "–"],
        ["PCI", g.slot ? g.slot.replace(/^0000:/, "") : "–"], ["Driver", g.driver || "–"],
      ] : [
        ["Load", pct(g.util)], ["Temp", g.temp != null ? Math.round(g.temp) + "°C" : "–"],
        ["Power", g.power != null ? g.power.toFixed(0) + (g.power_limit ? " / " + g.power_limit.toFixed(0) : "") + " W" : "–"],
        ["Clock", clockTxt], ["Fan", g.fan != null ? g.fan + "%" : g.fan_rpm ? g.fan_rpm + " rpm" : "–"],
        ["Encoders", g.encoders != null ? g.encoders : "–"],
      ];
      const hw = g.hw_transcode;
      const hwNote = !hw ? "" : hw.ok
        ? `<div class="hw-note good"><span class="dot"></span>Plex can use it for hardware transcoding${g.vendor === "Intel" ? " (Quick Sync)" : ""}</div>`
        : `<div class="hw-note warn"><span class="dot"></span>Plex isn't in the <code>${esc(hw.group)}</code> group, so it can't hardware-transcode yet:
           <code>usermod -aG ${esc(hw.group)} plex &amp;&amp; systemctl restart plexmediaserver</code></div>`;
      const loadLabel = g.integrated && g.vendor === "Intel" ? "Load (busy time)" : "Core";
      const clockPct = g.clock && g.clock_max ? (g.clock / g.clock_max) * 100 : null;
      return `<div class="gpu${g.integrated ? " igpu" : ""}">
        <div class="drive-top"><div class="drive-title"><b><span class="kind">${esc(g.vendor)}${g.integrated ? " · iGPU" : ""}</span>${esc(g.name)}</b></div>
          ${g.temp != null ? `<span class="badge ${tl}">${LVL_TEXT[tl]}</span>` : ""}</div>
        ${g.util != null || !g.integrated ? barRow(loadLabel, [{ v: g.util || 0, c: css("--s1") }], pct(g.util)) : ""}
        ${clockPct != null ? barRow("Clock", [{ v: clockPct, c: css("--s2") }], clockTxt) : ""}
        ${vr != null ? barRow("VRAM", [{ v: vr, c: css("--s3") }], `${bytes(g.vram_used)} / ${bytes(g.vram_total, 0)}`) : ""}
        <div class="metrics">${metrics.map(([k, v]) => `<div class="metric"><small>${k}</small><b>${esc(String(v))}</b></div>`).join("")}</div>
        ${hwNote}
      </div>`;
    }).join("");
  }

  /* ------------------------------------------------------------ storage */
  let raidCache = { md: [], zfs: [] };
  async function loadStorage() {
    const d = await getJSON(S.api.storage);
    drivesCache = d.drives; raidCache = d.raid || { md: [], zfs: [] };
    renderArrays();
    $("mounts").innerHTML = d.mounts.map((m) => {
      const p = (m.used / m.total) * 100, l = lvl(p, 85, 95);
      return barRow(m.mount, [{ v: p, c: l === "good" ? css("--s1") : levelColor(l) }], `${bytes(m.used)} / ${bytes(m.total, 0)} · ${pct(p)}`,
        `${bytes(m.free)} free`);
    }).join("") || `<div class="empty">No mounts reported</div>`;
    renderDrives();
  }

  /* ------------------------------------------------------------ disk history + what's using the disk
     From swizzin's root collector (swizzin-disk.timer): used space every 3 hours for the chart, growth
     over the last 14 days for "full in about", and a du scan every 6 hours for the breakdown. The maths is
     in core/diskuse.py; this only draws. Category colours are CSS variables, so every theme recolours it. */
  const dk = { data: null, mount: null, open: null };
  const DK_MIN = 50 * 1048576;                         // per day: less than this counts as steady
  const DK_OTHER = "Other: filesystem overhead, the swap file and files outside these folders";
  async function loadDiskUse() {
    if (!S.api.diskuse || !$("diskMore")) return;
    try { dk.data = await getJSON(S.api.diskuse); } catch (e) { return; }
    renderDiskUse();
  }
  const dkDate = (t, time) => new Date(t * 1000).toLocaleString([], time ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short" });
  const signed = (b) => (b > 0 ? "+" : b < 0 ? "−" : "") + bytes(Math.abs(b));
  function dkChart(m) {
    const pts = m.points || [];
    if (pts.length < 3) return `<p class="dk-note">Collecting: a reading is taken every 3 hours, so the chart and the forecast fill in over the next days.</p>`;
    const t0 = pts[0][0], t1 = pts[pts.length - 1][0], span = Math.max(t1 - t0, 1);
    let lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1]));
    const pad = Math.max((hi - lo) * 0.15, 1073741824);
    lo = Math.max(0, lo - pad); hi += pad;
    const showFull = m.size <= hi + (hi - lo) * 0.6;
    if (showFull) hi = m.size;
    const W = 600, H = 120, X = (t) => ((t - t0) / span) * W, Y = (v) => H - ((v - lo) / (hi - lo)) * H;
    const line = pts.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(" ");
    const area = `${line} L${W} ${H} L0 ${H} Z`;
    dk.pts = pts; dk.X = X; dk.Y = Y; dk.W = W; dk.H = H;
    return `<div class="dk-chart" role="img" aria-label="Used space from ${esc(dkDate(t0))} to now: ${esc(bytes(pts[0][1]))} to ${esc(bytes(pts[pts.length - 1][1]))}">
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <path d="${area}" class="dk-area"/><path d="${line}" class="dk-line" vector-effect="non-scaling-stroke"/>
        ${showFull ? `<line x1="0" x2="${W}" y1="1" y2="1" class="dk-full" vector-effect="non-scaling-stroke"/>` : ""}
      </svg>
      <span class="dk-y top">${showFull ? `${esc(bytes(m.size, 0))} full` : esc(bytes(hi, 0))}</span><span class="dk-y bot">${esc(bytes(lo, 0))}</span>
      <i class="dk-x" hidden></i><i class="dk-dot" hidden></i><span class="dk-tip" hidden></span>
      <div class="dk-hit"></div>
    </div>
    <div class="dk-axis"><span>${esc(dkDate(t0))}</span><span>now</span></div>`;
  }
  function dkTiles(m) {
    const f = m.forecast || {}, tile = (k, v, sub, cls) => `<div class="metric${cls ? " " + cls : ""}"><small>${k}</small><b>${v}</b><span>${sub}</span></div>`;
    let grow, full;
    if (!f.enough) {
      grow = tile("Growing", "–", "after 2 days of readings");
      full = tile("Full in about", "–", "after 2 days of readings");
    } else {
      const pd = f.per_day;
      grow = pd > DK_MIN ? tile("Growing", `${esc(signed(pd))}/day`, `last ${f.window_days} days`)
        : pd < -DK_MIN ? tile("Shrinking", `${esc(signed(pd))}/day`, `last ${f.window_days} days`)
        : tile("Growing", "Steady", "under 50 MiB a day");
      if (f.full_days == null) full = tile("Full in about", "Not filling", `at the last ${f.window_days} days' pace`);
      else {
        const d = f.full_days, cls = d < 14 ? "crit" : d < 60 ? "warn" : "";
        const v = d < 1 ? "under a day" : d > 3 * 365 ? "3+ years" : d >= 90 ? `${Math.round(d / 30.4)} months` : `${Math.round(d)} days`;
        full = tile("Full in about", esc(v), d > 3 * 365 ? "at this pace" : esc(new Date(f.full_at * 1000).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })), cls);
      }
    }
    const week = f.added == null ? tile("Added this week", "–", "after a day of readings")
      : tile(f.added_since && Date.now() / 1000 - f.added_since < 6.5 * 86400 ? "Added" : "Added this week", esc(signed(f.added)),
        f.added_since && Date.now() / 1000 - f.added_since < 6.5 * 86400 ? `since ${esc(dkDate(f.added_since))}` : "last 7 days");
    return `<div class="metrics dk-tiles">${grow}${full}${week}</div>`;
  }
  function dkUsage(d, m) {
    const u = m.usage;
    if (!u) return `<p class="dk-note">The first scan runs a few minutes after setup, then every 6 hours.</p>`;
    const rows = u.cats.map((c) => ({ key: c.key, label: c.label, b: c.bytes, color: `var(--du-${c.key}, var(--du-other))`, top: c.top || [], paths: c.paths || [] }));
    if (u.other > 0) rows.push({ key: "other", label: "Other", b: u.other, color: "var(--du-other)", top: [], paths: [], title: DK_OTHER });
    const max = Math.max(...rows.map((r) => r.b), 1), size = u.size || m.size || 1, used = u.used || 1;
    const segs = rows.filter((r) => r.b > 0).map((r) => `<i style="width:${((r.b / size) * 100).toFixed(3)}%;background:${r.color}" title="${esc(r.label)}: ${esc(bytes(r.b))}"></i>`).join("");
    const list = rows.map((r) => {
      const open = dk.open === r.key && (r.top.length || r.paths.length);
      const can = r.top.length || r.paths.length;
      const sub = open ? `<ul class="dk-top">${(r.top.length ? r.top : r.paths).map((t) => `<li><span title="${esc(t.path)}">${esc(t.path)}</span><b>${esc(bytes(t.b ?? t.bytes))}</b></li>`).join("")}</ul>` : "";
      return `<li class="dk-row${open ? " open" : ""}"><button type="button" class="dk-rb" ${can ? `data-dkc="${esc(r.key)}" aria-expanded="${!!open}"` : "disabled"} title="${esc(r.title || (can ? "Show its biggest folders" : ""))}">`
        + `<i class="dk-sw" style="background:${r.color}"></i><span class="dk-l">${esc(r.label)}</span><span class="dk-mini"><i style="width:${((r.b / max) * 100).toFixed(2)}%;background:${r.color}"></i></span>`
        + `<span class="dk-v">${esc(bytes(r.b))}<em>${pct((r.b / used) * 100)}</em></span></button>${sub}</li>`;
    }).join("");
    return `<div class="dk-stack" role="img" aria-label="Used ${esc(bytes(used))} of ${esc(bytes(size, 0))}">${segs}</div>
      <p class="dk-legend">Used ${esc(bytes(used))} of ${esc(bytes(size, 0))}${m.avail != null ? ` · ${esc(bytes(m.avail))} free` : ""}${u.over ? " · sizes approximate (compression or snapshots)" : ""}</p>
      <ul class="dk-list">${list}</ul>`;
  }
  function renderDiskUse() {
    const box = $("diskMore"), d = dk.data;
    if (!box || !d || !d.mounts) return;
    const names = Object.keys(d.mounts);
    if (!names.length) { box.hidden = true; return; }
    box.hidden = false;
    if (!d.collector) { box.innerHTML = `<p class="dk-note">Run <code>box update</code> on the server to see how the disk fills up over time and what's using it.</p>`; return; }
    if (!dk.mount || !d.mounts[dk.mount]) dk.mount = names.includes("/") ? "/" : names.sort((a, b) => d.mounts[b].used - d.mounts[a].used)[0];
    const m = d.mounts[dk.mount], pts = m.points || [];
    const days = pts.length > 1 ? (pts[pts.length - 1][0] - pts[0][0]) / 86400 : 0;
    const pick = names.length > 3
      ? `<select class="dk-pick" aria-label="Filesystem">${names.map((n) => `<option value="${esc(n)}"${n === dk.mount ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>`
      : names.length > 1 ? `<span class="dk-seg" role="group" aria-label="Filesystem">${names.map((n) => `<button type="button" data-dkm="${esc(n)}" class="${n === dk.mount ? "on" : ""}" aria-pressed="${n === dk.mount}">${esc(n)}</button>`).join("")}</span>` : "";
    const when = d.scanned ? `scanned ${agoTs(d.scanned)}` : "";
    const had = box.contains(document.activeElement) && document.activeElement.dataset;
    const focusKey = had && (document.activeElement.dataset.dkc || document.activeElement.dataset.dkm);
    box.innerHTML = `<div class="sub-head"><span>Disk · ${days >= 29 ? "last 30 days" : pts.length > 2 ? "since " + esc(dkDate(pts[0][0])) : "history"}</span>${pick}</div>
      ${dkChart(m)}${dkTiles(m)}
      <div class="sub-head"><span>What's using the disk</span><span class="dk-when">${esc(when)}</span></div>${dkUsage(d, m)}`;
    if (focusKey) { const f = box.querySelector(`[data-dkc="${CSS.escape(focusKey)}"], [data-dkm="${CSS.escape(focusKey)}"]`); if (f) f.focus({ preventScroll: true }); }
    else if (had && document.activeElement === document.body) { const sel = box.querySelector(".dk-pick"); if (sel) sel.focus({ preventScroll: true }); }
  }
  if ($("diskMore")) {
    $("diskMore").addEventListener("change", (e) => {
      if (e.target.classList.contains("dk-pick")) { dk.mount = e.target.value; dk.open = null; renderDiskUse(); }
    });
    $("diskMore").addEventListener("click", (e) => {
      const c = e.target.closest("[data-dkc]"), mm = e.target.closest("[data-dkm]");
      if (c) { dk.open = dk.open === c.dataset.dkc ? null : c.dataset.dkc; renderDiskUse(); }
      else if (mm) { dk.mount = mm.dataset.dkm; dk.open = null; renderDiskUse(); }
    });
    // hover: the reading nearest the pointer, with a guide line and a tooltip
    $("diskMore").addEventListener("pointermove", (e) => {
      const hit = e.target.closest(".dk-hit"); if (!hit || !dk.pts) return;
      const box = hit.parentElement, r = box.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width;
      let best = 0, bd = Infinity;
      dk.pts.forEach((p, i) => { const dd = Math.abs(dk.X(p[0]) / dk.W - fx); if (dd < bd) { bd = dd; best = i; } });
      const p = dk.pts[best], px = (dk.X(p[0]) / dk.W) * r.width, py = (dk.Y(p[1]) / dk.H) * r.height;
      const x = box.querySelector(".dk-x"), dot = box.querySelector(".dk-dot"), tip = box.querySelector(".dk-tip");
      x.hidden = dot.hidden = tip.hidden = false;
      x.style.left = `${px}px`; dot.style.left = `${px}px`; dot.style.top = `${py}px`;
      tip.textContent = `${best === dk.pts.length - 1 ? "Now" : dkDate(p[0], true)} · ${bytes(p[1])}`;
      const right = px < r.width * 0.6;               // beside the guide line, away from the edge
      tip.style.left = right ? `${px + 10}px` : "auto";
      tip.style.right = right ? "auto" : `${r.width - px + 10}px`;
    });
    $("diskMore").addEventListener("pointerleave", () => {
      $("diskMore").querySelectorAll(".dk-x, .dk-dot, .dk-tip").forEach((n) => { n.hidden = true; });
    }, true);
  }

  /* ------------------------------------------------------------ Temperatures
     The numbers are worked out in core/temps.py from swizzin's panel-sensors-collect; this only draws.
     Each group keeps one colour from the validated palette the disk categories use, in a fixed order, so a
     group's colour never changes with what else a server has. Groups past the seventh are neutral and
     dashed. Names are always beside the colour (toggles, tooltip, list), so colour is never the only cue. */
  const TP_COLOR = { cpu: "--du-downloads", chipset: "--du-media", motherboard: "--du-mediadata", ram: "--du-apps",
    drives: "--du-homes", inlet: "--du-logs", exhaust: "--du-system" };
  const tpColor = (g) => `var(${TP_COLOR[g] || "--du-other"})`;
  const TP_RANGES = [["1h", "1 h"], ["24h", "24 h"], ["7d", "7 days"], ["30d", "30 days"]];
  const TP_LVL = { ok: "good", warm: "warn", hot: "crit" };
  const TP_SRC = { coretemp: "CPU", k10temp: "CPU", zenpower: "CPU", IPMI: "controller", SMART: "SMART" };
  const tp = { range: "24h", off: new Set(), data: null, live: null, all: false, chart: null };
  try { tp.range = TP_RANGES.some((r) => r[0] === store.get("tpRange")) ? store.get("tpRange") : "24h"; tp.off = new Set(JSON.parse(store.get("tpOff", "[]"))); } catch (_) { /* defaults */ }
  const deg = (c) => (c == null ? "–" : `${Math.round(c)}°C`);
  const deg1 = (c) => (c == null ? "–" : `${(+c).toFixed(1)}°C`);
  const tpTime = (t, rng) => new Date(t * 1000).toLocaleString([], rng === "1h" || rng === "24h" ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", ...(rng === "7d" ? { hour: "2-digit", minute: "2-digit" } : {}) });

  async function loadTemps() {
    if (!S.api.temps || !$("tpCard")) return;
    const rng = tp.range;
    let d;
    try { d = await getJSON(`${S.api.temps}?range=${encodeURIComponent(rng)}`); } catch (e) { return; }
    if (rng !== tp.range) return;   // the range changed while this was loading; the newer request draws
    tp.data = d; renderTemps();
  }
  function tpPath(ts, vals, X, Y) {
    // a null is a gap: the line stops and starts again; a lone reading between gaps is drawn as a dot
    let d = "", open = false;
    vals.forEach((v, i) => {
      if (v == null) { open = false; return; }
      const lone = !open && (i + 1 >= vals.length || vals[i + 1] == null);
      d += `${open ? "L" : "M"}${X(ts[i]).toFixed(1)} ${Y(v).toFixed(1)}${lone ? " l0.01 0" : ""} `;
      open = true;
    });
    return d.trim();
  }
  function tpChart(d) {
    const ts = d.series.t || [], lines = d.series.lines || {};
    const shown = d.groups.filter((g) => !tp.off.has(g.key) && lines[g.key] && lines[g.key].some((v) => v != null));
    if (ts.length < 2) return `<p class="dk-note">Collecting: a reading is taken every 2 minutes${tp.range === "7d" || tp.range === "30d" ? " and rolled up every hour, so this range fills in over the next hours" : ", so the chart fills in over the next few minutes"}.</p>`;
    if (!shown.length) return `<p class="dk-note">Every group is switched off: pick one above to draw it.</p>`;
    const vals = shown.flatMap((g) => lines[g.key].filter((v) => v != null));
    let lo = Math.floor((Math.min(...vals) - 3) / 5) * 5, hi = Math.ceil((Math.max(...vals) + 3) / 5) * 5;
    lo = Math.max(lo, 0); if (hi - lo < 15) hi = lo + 15;
    const tick = hi - lo > 50 ? 20 : hi - lo > 25 ? 10 : 5;
    const t0 = ts[0], t1 = ts[ts.length - 1], span = Math.max(t1 - t0, 1);
    const W = 600, H = 170, X = (t) => ((t - t0) / span) * W, Y = (v) => H - ((v - lo) / (hi - lo)) * H;
    tp.chart = { ts, shown, lines, X, Y, W, H };
    let grid = "", ylab = "";
    for (let v = Math.ceil(lo / tick) * tick; v <= hi; v += tick) {
      grid += `<line x1="0" x2="${W}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="tp-grid" vector-effect="non-scaling-stroke"/>`;
      ylab += `<span class="tp-y" style="top:${((Y(v) / H) * 100).toFixed(2)}%">${v}°</span>`;
    }
    const paths = shown.map((g) => `<path d="${tpPath(ts, lines[g.key], X, Y)}" class="tp-line${TP_COLOR[g.key] ? "" : " dash"}" style="stroke:${tpColor(g.key)}" vector-effect="non-scaling-stroke"/>`).join("");
    const mid = ts[Math.floor(ts.length / 2)];
    const label = shown.map((g) => `${g.label} ${deg(g.low)} to ${deg(g.high)}`).join(", ");
    return `<div class="tp-chart" role="img" aria-label="${esc(`Temperatures over the last ${TP_RANGES.find((r) => r[0] === tp.range)[1]}: ${label}`)}">
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${grid}${paths}</svg>${ylab}
      <i class="dk-x" hidden></i><span class="tp-dots"></span><span class="dk-tip tp-tip" hidden></span><div class="dk-hit"></div>
    </div>
    <div class="dk-axis tp-axis"><span>${esc(tpTime(t0, tp.range))}</span><span>${esc(tpTime(mid, tp.range))}</span><span>now</span></div>`;
  }
  function tpTiles(d) {
    return `<div class="tp-groups" role="group" aria-label="Show or hide a group on the chart">${d.groups.map((g) => {
      const on = !tp.off.has(g.key), l = TP_LVL[g.level] || "good";
      const sub = g.low != null && g.high != null ? `${deg(g.low)}–${deg(g.high)}` : "no readings";
      const word = l === "good" ? "" : `<em class="tp-word ${l}">${LVL_TEXT[l]}</em>`;
      const title = `${g.label}: ${g.now != null ? `${deg1(g.now)} now (${g.hottest})` : "no reading now"}${g.limit ? ` · hot at ${Math.round(g.limit)}°C` : ""} · lowest–highest this range ${sub}${g.count > 1 ? ` · the hottest of ${g.count} sensors` : ""}`;
      return `<button type="button" class="tp-g${on ? "" : " off"}" data-tpg="${esc(g.key)}" aria-pressed="${on}" title="${esc(title)}">`
        + `<span class="tp-gl"><i class="tp-sw${TP_COLOR[g.key] ? "" : " dash"}" style="--c:${tpColor(g.key)}"></i>${esc(g.label)}${g.count > 1 ? `<small>${g.count}</small>` : ""}</span>`
        + `<b class="${l}">${deg(g.now)}${word}</b><span class="tp-gs">${esc(sub)}</span></button>`;
    }).join("")}</div>`;
  }
  function tpList(d) {
    const rows = d.sensors.map((s) => {
      const l = TP_LVL[s.level] || "good";
      return `<tr><td><i class="tp-sw${TP_COLOR[s.group] ? "" : " dash"}" style="--c:${tpColor(s.group)}"></i><span class="tp-sl" title="${esc(s.label)}">${esc(s.label)}</span></td>`
        + `<td class="tp-src">${esc(TP_SRC[s.source] || s.source || "")}</td><td class="num ${l === "good" ? "" : l}">${deg1(s.c)}${l === "good" ? "" : ` <em class="tp-word ${l}">${LVL_TEXT[l]}</em>`}</td>`
        + `<td class="num muted">${deg(s.low)}</td><td class="num muted">${deg(s.high)}</td><td class="num muted">${s.limit ? deg(s.limit) : "–"}</td></tr>`;
    }).join("");
    return `<div class="sub-head tp-lh"><button type="button" class="tp-all" aria-expanded="${tp.all}" aria-controls="tpTable">${tp.all ? "Hide" : "Show"} all ${d.sensors.length} sensors</button></div>
      <div class="tp-tablewrap" id="tpTable" ${tp.all ? "" : "hidden"}><table class="tp-table"><thead><tr><th>Sensor</th><th>From</th><th class="num">Now</th><th class="num">Lowest</th><th class="num">Highest</th><th class="num">Hot at</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  function renderTemps() {
    const card = $("tpCard"), body = $("tpBody"), note = $("tpNote"), seg = $("tpRange"), d = tp.data;
    if (!card || !d) return;
    if (!d.available) {
      // no collector yet (an older swizzin): today's readings from the live feed, and how to get the rest
      const live = tp.live || { others: [] };
      const items = (live.cpu != null ? [{ name: "CPU package", c: live.cpu }] : []).concat(live.others);
      card.hidden = !items.length; seg.hidden = true;
      note.textContent = "Now";
      body.innerHTML = `<div class="sensors">${items.map((s) => { const l = lvl(s.c, 70, 85); return `<span class="badge ${l}" title="${LVL_TEXT[l]}">${esc(s.name)} · ${Math.round(s.c)}°C</span>`; }).join("")}</div>
        <p class="dk-note">Run <code>box update</code> on the server to keep a temperature history and add the board, chipset, memory, drive and server-controller sensors.</p>`;
      return;
    }
    card.hidden = !d.sensors.length;
    if (!d.sensors.length) return;
    seg.hidden = false;
    seg.innerHTML = TP_RANGES.map(([k, l]) => `<button type="button" data-tpr="${k}" class="${k === tp.range ? "on" : ""}" aria-pressed="${k === tp.range}">${l}</button>`).join("");
    const hot = d.groups.filter((g) => g.now != null).sort((a, b) => b.now - a.now)[0];
    note.innerHTML = d.stale
      ? `<span class="tp-stale">No new reading since ${esc(agoTs(d.t))}: check <code>systemctl status swizzin-sensors.timer</code></span>`
      : `${hot ? `Hottest now: ${esc(hot.label)} ${deg(hot.now)}` : "–"} · updated ${esc(agoTs(d.t))}`;
    const focus = body.contains(document.activeElement) && document.activeElement.dataset.tpg;
    body.innerHTML = tpTiles(d) + tpChart(d) + tpList(d);
    if (focus) { const f = body.querySelector(`[data-tpg="${CSS.escape(focus)}"]`); if (f) f.focus({ preventScroll: true }); }
  }
  if ($("tpCard")) {
    $("tpRange").addEventListener("click", (e) => {
      const b = e.target.closest("[data-tpr]"); if (!b || b.dataset.tpr === tp.range) return;
      tp.range = b.dataset.tpr; store.set("tpRange", tp.range);
      [...$("tpRange").children].forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-pressed", x === b); });
      loadTemps();
    });
    $("tpBody").addEventListener("click", (e) => {
      const g = e.target.closest("[data-tpg]");
      if (g) {
        const k = g.dataset.tpg;
        if (tp.off.has(k)) tp.off.delete(k); else tp.off.add(k);
        store.set("tpOff", JSON.stringify([...tp.off]));
        renderTemps(); return;
      }
      if (e.target.closest(".tp-all")) { tp.all = !tp.all; renderTemps(); const b = $("tpBody").querySelector(".tp-all"); if (b) b.focus({ preventScroll: true }); }
    });
    // hover: every shown group at the reading nearest the pointer
    $("tpBody").addEventListener("pointermove", (e) => {
      const hit = e.target.closest(".dk-hit"), c = tp.chart; if (!hit || !c) return;
      const box = hit.parentElement, r = box.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width;
      let best = 0, bd = Infinity;
      c.ts.forEach((t, i) => { const dd = Math.abs(c.X(t) / c.W - fx); if (dd < bd) { bd = dd; best = i; } });
      const px = (c.X(c.ts[best]) / c.W) * r.width;
      const at = c.shown.map((g) => ({ g, v: c.lines[g.key][best] })).filter((a) => a.v != null).sort((a, b) => b.v - a.v);
      const x = box.querySelector(".dk-x"), tip = box.querySelector(".tp-tip"), dots = box.querySelector(".tp-dots");
      x.hidden = tip.hidden = false; x.style.left = `${px}px`;
      dots.innerHTML = at.map((a) => `<i class="tp-dot" style="left:${px}px;top:${((c.Y(a.v) / c.H) * r.height).toFixed(1)}px;background:${tpColor(a.g.key)}"></i>`).join("");
      const step = tp.data.step, when = best === c.ts.length - 1 ? "Latest" : tpTime(c.ts[best], tp.range === "30d" ? "7d" : tp.range);
      const what = step >= 3600 ? (step > 3600 ? `${step / 3600}-hour average` : "hourly average") : step > 120 ? `${step / 60}-minute average` : "reading";
      tip.innerHTML = `<div class="t-title">${esc(when)} <span class="muted">· ${what}</span></div>`
        + (at.length ? at.map((a) => `<div class="t-row"><span><i class="tp-sw${TP_COLOR[a.g.key] ? "" : " dash"}" style="--c:${tpColor(a.g.key)}"></i>${esc(a.g.label)}</span><b>${deg1(a.v)}</b></div>`).join("") : `<div class="t-row"><span>No reading</span></div>`);
      // beside the guide line on whichever side it fits, never past the card's edges
      const w = tip.offsetWidth, room = r.width;
      let left = px + 12 + w <= room ? px + 12 : px - 12 - w;
      left = Math.max(-30, Math.min(left, room - w));
      tip.style.left = `${left}px`; tip.style.right = "auto";
    });
    $("tpBody").addEventListener("pointerleave", () => {
      $("tpBody").querySelectorAll(".dk-x, .tp-tip").forEach((n) => { n.hidden = true; });
      $("tpBody").querySelectorAll(".tp-dots").forEach((n) => { n.innerHTML = ""; });
    }, true);
  }

  function driveHealth(dr) {
    if (!dr.smart) return { cls: "", text: "No SMART data" };
    const issues = [];
    if (dr.healthy === false) issues.push("SMART failed");
    if (dr.realloc > 0) issues.push(`${dr.realloc} reallocated`);
    if (dr.pending > 0) issues.push(`${dr.pending} pending`);
    if (dr.uncorrectable > 0) issues.push(`${dr.uncorrectable} uncorrectable`);
    if (dr.media_errors > 0) issues.push(`${dr.media_errors} media errors`);
    if (dr.spare != null && dr.spare < 20) issues.push(`spare ${dr.spare}%`);
    if (dr.healthy === false || dr.pending > 0 || dr.uncorrectable > 0 || (dr.wear_used ?? 0) >= 90) return { cls: "crit", text: "Failing", issues };
    if (issues.length || (dr.wear_used ?? 0) >= 75) return { cls: "warn", text: "Degraded", issues };
    return { cls: "good", text: "Healthy", issues };
  }

  const STATE_TXT = { good: "OK", warn: "Watch", crit: "Failing" };
  const STATE_ICON = { good: "✓", warn: "!", crit: "✕" };

  function ssdWear(dr) {
    if (dr.wear_used == null) {
      return `<div class="wear"><div class="wear-top"><span class="label">Wear level</span><b class="muted">Not reported</b></div>
        <p class="muted">This drive doesn't expose a wear indicator over SMART.</p></div>`;
    }
    const used = dr.wear_used, left = Math.max(0, 100 - used), l = lvl(used, 75, 90);
    let est = "";
    if (used >= 1 && dr.power_on_hours) {
      const hrsLeft = (dr.power_on_hours * left) / used;
      est = ` · about ${hrsLeft >= 8766 ? (hrsLeft / 8766).toFixed(1) + " years" : Math.round(hrsLeft / 24) + " days"} left at this pace`;
    }
    const tbw = dr.written != null && dr.power_on_hours ? ` · ${bytes(dr.written / (dr.power_on_hours / 24), 1)}/day written on average` : "";
    return `<div class="wear">
      <div class="wear-top"><span class="label">Wear level</span>${l === "good" ? "" : `<span class="badge ${l}">${STATE_ICON[l]} ${l === "warn" ? "Wearing" : "Near end of life"}</span>`}</div>
      <div class="wear-num"><b>${used}%</b><span>used</span><em>${left}% life left</em></div>
      <span class="bar wear-bar"><i style="width:${Math.max(used, 0.8)}%;background:${l === "good" ? css("--good") : levelColor(l)}"></i></span>
      <p class="muted">${dr.written != null ? bytes(dr.written, 1) + " written" : "Writes not reported"}${est}${tbw}</p>
    </div>`;
  }

  function hddSmart(dr) {
    if (!dr.attrs || !dr.attrs.length) return `<div class="empty">No SMART attributes reported</div>`;
    const key = dr.attrs.filter((a) => [1, 5, 7, 10, 184, 187, 188, 196, 197, 198, 199, 200].includes(a.id));
    const rest = dr.attrs.filter((a) => !key.includes(a));
    const row = (a) => `<tr class="${a.state}"><td class="id">${a.id}</td><td>${esc(a.name)}</td><td class="num">${esc(a.raw)}</td>
      <td class="num muted">${a.value ?? "–"}${a.thresh ? " / " + a.thresh : ""}</td>
      <td class="st"><span class="s-${a.state}">${STATE_ICON[a.state]} ${STATE_TXT[a.state]}</span></td></tr>`;
    const st = dr.self_test;
    return `<div class="smart">
      <div class="wear-top"><span class="label">SMART attributes</span>
        ${st ? `<span class="muted">Last self-test: ${esc(st.type || "")} · ${st.passed ? "passed" : esc(st.status || "failed")}${st.hours != null ? " at " + hours(st.hours) : ""}</span>` : ""}</div>
      <table class="smart-t"><thead><tr><th>ID</th><th>Attribute</th><th class="num">Raw</th><th class="num">Norm / Thr</th><th class="st">Status</th></tr></thead>
        <tbody>${key.map(row).join("")}</tbody></table>
      ${rest.length ? `<details><summary>${rest.length} more attributes</summary><table class="smart-t"><tbody>${rest.map(row).join("")}</tbody></table></details>` : ""}
    </div>`;
  }

  /* Drives: one compact row each; the full wear / SMART detail opens in a popover on click. */
  function driveDetail(dr) {
    const h = driveHealth(dr), hot = dr.kind === "NVMe" ? [70, 80] : dr.kind === "HDD" ? [50, 60] : [60, 70];
    const tl = lvl(dr.temp, hot[0], hot[1]), isHdd = dr.kind === "HDD";
    const metrics = isHdd ? [
      ["Temp", dr.temp != null ? `${dr.temp}°C` : "–", tl && tl !== "good" ? LVL_TEXT[tl] : ""],
      ["Power-on", hours(dr.power_on_hours)], ["Start/stops", dr.power_cycles ?? "–"],
    ] : [
      ["Temp", dr.temp != null ? `${dr.temp}°C` : "–", tl && tl !== "good" ? LVL_TEXT[tl] : ""],
      ["Power-on", hours(dr.power_on_hours)],
      [dr.kind === "NVMe" ? "Spare" : "Read", dr.kind === "NVMe" ? pct(dr.spare) : dr.read != null ? bytes(dr.read) : "–"],
    ];
    const body = !dr.smart ? `<div class="empty">No SMART data for this drive yet — <code>swizzin-smart.timer</code> refreshes every 10 min.</div>`
      : isHdd ? hddSmart(dr) : ssdWear(dr);
    return `<div class="drive-top">
        <div class="drive-title"><b><span class="kind">${esc(dr.kind)}</span>${esc(dr.model)}</b>
          <small>/dev/${esc(dr.name)} · ${bytes(dr.capacity, 2)}${dr.rpm ? " · " + dr.rpm + " rpm" : ""}${dr.firmware ? " · fw " + esc(dr.firmware) : ""}</small></div>
        <span class="badge ${h.cls}">${h.text}</span>
      </div>
      ${body}
      <div class="metrics">${metrics.map(([k, v, note]) => `<div class="metric"><small>${k}${note ? " · " + note : ""}</small><b>${v}</b></div>`).join("")}</div>
      <div class="io" data-dev="${esc(dr.name)}"><span>Read <b data-io="read">–</b></span><span>Write <b data-io="write">–</b></span><span>Busy <b data-io="busy">–</b></span></div>
      ${h.issues && h.issues.length ? `<div class="warnline">⚠ ${esc(h.issues.join(" · "))}</div>` : ""}`;
  }

  function renderDrives() {
    const box = $("drives");
    const anySmart = drivesCache.some((d) => d.smart);
    $("smartNote").textContent = anySmart ? "Click a drive for wear level (SSD) or SMART attributes (HDD)"
      : "Live I/O only — enable swizzin-smart.timer for wear level and SMART";
    const keepPop = openPop && openPop.pop.id === "popDrive" ? openPop.btn.dataset.dev : null;
    const keepFocus = box.contains(document.activeElement) ? document.activeElement.dataset.dev : null;
    box.innerHTML = drivesCache.map((dr, i) => {
      const h = driveHealth(dr), hot = dr.kind === "NVMe" ? [70, 80] : dr.kind === "HDD" ? [50, 60] : [60, 70];
      const tl = lvl(dr.temp, hot[0], hot[1]);
      let key = "";
      if (dr.kind !== "HDD" && dr.wear_used != null) {
        const l = lvl(dr.wear_used, 75, 90);
        key = `<span class="dr-wear" title="${100 - dr.wear_used}% life left"><span class="bar"><i style="width:${Math.max(dr.wear_used, 1)}%;background:${l === "good" ? css("--good") : levelColor(l)}"></i></span><b>${dr.wear_used}%</b><small>wear</small></span>`;
      } else if (dr.kind === "HDD" && dr.smart) {
        const bad = (dr.realloc || 0) + (dr.pending || 0) + (dr.uncorrectable || 0);
        key = `<span class="dr-wear"><b class="${bad ? "s-warn" : "s-good"}">${bad ? bad + " bad" : "0 bad"}</b><small>sectors</small></span>`;
      } else key = `<span class="dr-wear"><small>no SMART</small></span>`;
      return `<button class="drive-row" data-pop="popDrive" data-drive="${i}" aria-haspopup="dialog" aria-expanded="false" data-dev="${esc(dr.name)}">
        <span class="kind">${esc(dr.kind)}</span>
        <span class="dr-name"><b>${esc(dr.model)}</b><small>${esc(dr.name)} · ${bytes(dr.capacity, 1)}${dr.behind_controller ? " · behind RAID controller" : ""}${dr.hw_raid ? " · RAID volume" : ""}</small>${(dr.arrays || []).length ? `<span class="dr-arrays">${dr.arrays.map((a) => `<em class="${a.includes("✗") ? "bad" : ""}">${esc(a)}</em>`).join("")}</span>` : ""}</span>
        ${key}
        <span class="dr-busy" title="IO% — share of time the disk was busy"><small>IO</small><span class="bar"><i data-busy-bar></i></span><b data-io="busy">–</b></span>
        <span class="dr-io" title="Read"><span class="dr-io-head"><i class="dot s1"></i><b data-io="read">–</b></span><span class="spark" data-spark="read"></span></span>
        <span class="dr-io" title="Write"><span class="dr-io-head"><i class="dot s2"></i><b data-io="write">–</b></span><span class="spark" data-spark="write"></span></span>
        <span class="dr-temp ${tl && tl !== "good" ? "s-" + tl : ""}">${dr.temp != null ? dr.temp + "°" : "–"}</span>
        <span class="badge ${h.cls}">${h.text}</span>
      </button>`;
    }).join("") || `<div class="empty">No physical drives found</div>`;
    // the rows were rebuilt: point an open drive popover (and focus) at the new row for the same disk
    const rowFor = (dev) => dev != null && box.querySelector(`.drive-row[data-dev="${CSS.escape(dev)}"]`);
    if (keepPop != null) { const nb = rowFor(keepPop); if (nb) { openPop.btn = nb; nb.setAttribute("aria-expanded", "true"); } else closePop(); }
    if (keepFocus != null) { const f = rowFor(keepFocus); if (f) f.focus({ preventScroll: true }); }
    if (lastLive) renderDriveIO(lastLive.disk_io);
  }

  const RAID_HEALTH = { healthy: ["good", "Healthy"], checking: ["good", "Checking"], rebuilding: ["warn", "Rebuilding"],
    degraded: ["crit", "Degraded"], inactive: ["crit", "Inactive"] };
  function renderArrays() {
    const box = $("arrays"), md = raidCache.md || [], zfs = raidCache.zfs || [];
    const hwVols = drivesCache.filter((d) => d.hw_raid);
    box.hidden = !md.length && !zfs.length && !hwVols.length;
    if (box.hidden) return;
    const mdHtml = md.map((a) => {
      const [cls, label] = RAID_HEALTH[a.health] || ["", a.health];
      const prog = a.progress != null ? `<div class="array-prog"><span class="bar"><i style="width:${a.progress}%;background:${cls === "warn" ? css("--warn") : css("--s1")}"></i></span>
        <small>${esc(a.action)} ${a.progress.toFixed(1)}%${a.finish ? " · " + dur(a.finish) + " left" : ""}${a.speed ? " · " + rate(a.speed) : ""}</small></div>` : "";
      const members = a.members.map((m) => `<span class="member ${m.failed ? "bad" : m.spare ? "spare" : ""}" title="${m.failed ? "failed" : m.spare ? "spare" : "active"} · slot ${m.slot}">${m.failed ? "✕" : m.spare ? "◌" : "✓"} ${esc(m.dev)}</span>`).join("");
      return `<div class="array" data-md="${esc(a.name)}">
        <div class="array-top"><span class="kind">${esc((a.level || "").toUpperCase())}</span><b>${esc(a.name)}</b>
          <small>${a.size ? bytes(a.size, 2) : ""}${a.map ? " · [" + esc(a.map) + "]" : ""}</small>
          <span class="array-io" data-aio>–</span><span class="badge ${cls}">${label}</span></div>
        <div class="array-members">${members}</div>${prog}</div>`;
    }).join("");
    const zHtml = zfs.map((p) => {
      const ok = p.health === "ONLINE", cls = ok ? "good" : p.health === "DEGRADED" ? "warn" : "crit";
      return `<div class="array"><div class="array-top"><span class="kind">ZFS</span><b>${esc(p.name)}</b>
        <small>${bytes(p.alloc)} of ${bytes(p.size, 1)} · ${p.cap ?? "–"}% full${p.frag != null ? " · frag " + p.frag + "%" : ""}</small>
        <span class="array-io"></span><span class="badge ${cls}">${esc(p.health)}</span></div></div>`;
    }).join("");
    const hwHtml = hwVols.map((d) => `<div class="array"><div class="array-top"><span class="kind">HW RAID</span><b>${esc(d.name)}</b>
        <small>${esc(d.model)} · ${bytes(d.capacity, 1)} · controller volume${drivesCache.some((x) => x.behind_controller) ? " — member disks listed below" : " — install smartmontools for member disk health"}</small>
        <span class="array-io"></span><span class="badge ${d.healthy === false ? "crit" : ""}">${d.healthy === false ? "Failing" : "Volume"}</span></div></div>`).join("");
    box.innerHTML = `<div class="sub-head"><span>Arrays</span><span class="muted">${md.length ? md.length + " mdadm" : ""}${zfs.length ? (md.length ? " · " : "") + zfs.length + " ZFS" : ""}${hwVols.length ? ((md.length || zfs.length) ? " · " : "") + hwVols.length + " hardware" : ""}</span></div>` + mdHtml + zHtml + hwHtml;
    if (lastLive) renderDriveIO(lastLive.disk_io);
  }

  /* btop-style live disk I/O: per-disk history of read/write (30 samples = 1 min) drawn as block bars */
  const DISK_HIST = 30, diskHist = {};
  function sparkBars(vals, color) {
    const max = Math.max(256 * 1024, ...vals), n = DISK_HIST, w = 3, gap = 1;
    let out = "";
    for (let i = 0; i < n; i++) {
      const v = vals[i - (n - vals.length)];
      if (v == null) continue;
      const h = Math.max(v > 0 ? 1.5 : 0.6, (v / max) * 22);
      out += `<rect x="${i * (w + gap)}" y="${(22 - h).toFixed(1)}" width="${w}" height="${h.toFixed(1)}" rx="1" fill="${color}" opacity="${v > 0 ? 0.9 : 0.25}"/>`;
    }
    return `<svg viewBox="0 0 ${n * (w + gap)} 22" preserveAspectRatio="none" aria-hidden="true">${out}</svg>`;
  }
  function renderDriveIO(io, record = false) {
    let tr = 0, tw = 0;
    const physical = new Set(drivesCache.map((d) => d.name));
    for (const [dev, d] of Object.entries(io)) {
      if (!physical.has(dev) && !dev.startsWith("md")) continue;
      const h = diskHist[dev] || (diskHist[dev] = { r: [], w: [] });
      if (record) {   // one sample per live tick (repaints from storage reloads or a popover don't add any)
        h.r.push(d.read || 0); h.w.push(d.write || 0);
        if (h.r.length > DISK_HIST) { h.r.shift(); h.w.shift(); }
      }
      if (physical.has(dev)) { tr += d.read || 0; tw += d.write || 0; }   // arrays would double count
    }
    document.querySelectorAll(".array[data-md]").forEach((el) => {
      const d = io[el.dataset.md]; if (!d) return;
      el.querySelector("[data-aio]").textContent = `${rate(d.read)} read · ${rate(d.write)} write`;
    });
    const tot = $("diskTotals");
    if (tot) tot.innerHTML = `<span><i class="dot s1"></i>Read <b>${rate(tr)}</b></span><span><i class="dot s2"></i>Write <b>${rate(tw)}</b></span>`;
    const c1 = css("--s1"), c2 = css("--s2");
    document.querySelectorAll(".drive-row, #popDrive .io").forEach((el) => {
      const d = io[el.dataset.dev]; if (!d) return;
      const set = (k, v) => { const n = el.querySelector(`[data-io="${k}"]`); if (n) n.textContent = v; };
      set("read", rate(d.read)); set("write", rate(d.write)); set("busy", pct(d.busy));
      const bar = el.querySelector("[data-busy-bar]");
      if (bar) { const b = d.busy || 0, l = lvl(b, 70, 90); bar.style.width = Math.max(b, 1) + "%"; bar.style.background = l === "good" ? c1 : levelColor(l); }
      const h = diskHist[el.dataset.dev], sr = el.querySelector('[data-spark="read"]'), sw = el.querySelector('[data-spark="write"]');
      if (h && sr) sr.innerHTML = sparkBars(h.r, c1);
      if (h && sw) sw.innerHTML = sparkBars(h.w, c2);
    });
  }

  /* ============================================================ server identity */
  let clock = null;          // { skew, tz, offsetMin }
  /* weather icons: netdiag's set (static/js/wxicons.js), line style, real moon phase at night */
  const WXI = window.SWZ_WX;
  const wxSvg = (w, size) => WXI ? WXI.wxIcon(w.code, w.is_day, "line", size, w.is_day ? null : WXI.moonNow(w.lat)) : "";
  const fmtOffset = (m) => `UTC${m < 0 ? "−" : "+"}${String(Math.floor(Math.abs(m) / 60)).padStart(2, "0")}:${String(Math.abs(m) % 60).padStart(2, "0")}`;
  function zoneOk(tz) { try { new Intl.DateTimeFormat(undefined, { timeZone: tz }); return true; } catch (_) { return false; } }
  function hm(min) { const a = Math.abs(min), h = Math.floor(a / 60), m = a % 60; return (h ? h + "h" : "") + (m ? (h ? " " : "") + m + "m" : h ? "" : "0m"); }

  function tickClock() {
    if (!clock) return;
    const now = new Date(Date.now() + clock.skew);
    const zone = clock.tz && zoneOk(clock.tz) ? { timeZone: clock.tz } : null;
    const h12 = store.get("clock24", "off") !== "on";
    const tz = zone || { timeZone: "UTC" }, at = zone ? now : new Date(now.getTime() + clock.offsetMin * 60000);
    const parts = new Intl.DateTimeFormat("en-US", { ...tz, hour: h12 ? "numeric" : "2-digit", minute: "2-digit", second: "2-digit", hour12: h12 }).formatToParts(at);
    const get = (type) => (parts.find((p) => p.type === type) || {}).value || "";
    $("clockTime").textContent = `${h12 ? get("hour") : get("hour").replace(/^24/, "00")}:${get("minute")}:${get("second")}`;
    $("clockAmPm").textContent = h12 ? get("dayPeriod").toUpperCase() : "";
    if ($("liveClock")) $("liveClock").textContent = $("clockTime").textContent + (h12 ? " " + get("dayPeriod").toUpperCase() : "");
    $("clockDate").textContent = new Intl.DateTimeFormat(undefined, { ...tz, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(at);
    const mine = -new Date().getTimezoneOffset(), diff = clock.offsetMin - mine;
    $("clockYou").textContent = `Your time ${new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: h12 }).format(new Date())}`;
    $("clockOffset").textContent = diff === 0 ? "same time as you" : `server is ${hm(diff)} ${diff > 0 ? "ahead" : "behind"}`;
    $("clockBtn").textContent = h12 ? "Switch to 24-hour" : "Switch to 12-hour";
  }

  async function loadPlace() {
    const p = await getJSON(S.api.place);
    const tm = p.time;
    clock = { skew: tm.epoch_ms - Date.now(), tz: tm.tz, offsetMin: tm.offset_min };
    const named = tm.tz && tm.tz.includes("/") && !tm.tz.startsWith("Etc/");
    $("tzName").textContent = `${named ? tm.tz.replace(/_/g, " ") : tm.abbr} · ${fmtOffset(tm.offset_min)}`;
    $("tzShort").textContent = named ? tm.tz.split("/").pop().replace(/_/g, " ") : tm.abbr;
    tickClock();

    const g = p.geo || {}, loc = p.local || { v4: [], v6: [] }, pub = p.public || {};
    const setIp = (id, v) => { const el = $(id); el.textContent = v || "Not available"; el.classList.toggle("none", !v); el.title = v || "";
      el.nextElementSibling.hidden = !v; };
    setIp("ip4", pub.v4); setIp("ip4b", pub.v4); setIp("ip6", pub.v6);
    const where = g.city ? `${flagHTML(g.cc, g.country)}${esc(g.city)}` : "";
    $("ipWhere").innerHTML = where; $("ipWhere2").innerHTML = g.city ? `${where}, ${esc(g.country || g.cc)}` : "";
    const rows = [];
    // only show interface addresses when they differ from the public ones (NAT / extra IPs)
    loc.v4.filter((a) => a !== pub.v4).slice(0, 1).forEach((a) => rows.push([`Local IPv4 · ${p.iface}`, a]));
    loc.v6.filter((a) => a !== pub.v6).slice(0, 1).forEach((a) => rows.push([`Other IPv6 · ${p.iface}`, a]));
    if (g.isp) rows.push(["Provider", `${g.isp}${g.asn ? " · AS" + g.asn : ""}`, true]);
    if (!p.lookups) rows.push(["Lookups", "disabled in swizzin.cfg", true]);
    $("ipRows").innerHTML = rows.map(([k, v, sans]) => `<div><span>${esc(k)}</span><b class="${sans ? "sans" : ""}" title="${esc(v)}">${esc(v)}</b></div>`).join("");

    serverWeather = p.weather; serverLookups = p.lookups;
    const sLat = (p.weather && p.weather.lat) ?? (p.geo && p.geo.lat), sLon = (p.weather && p.weather.lon) ?? (p.geo && p.geo.lon);
    serverLoc = sLat != null && sLon != null ? { lat: sLat, lon: sLon } : null;
    if (SKY && serverLoc && store.get("wxMode", "server") !== "device") SKY.setLocation(serverLoc.lat, serverLoc.lon, "server");
    if (store.get("wxMode", "server") !== "device") renderWeather(p.weather, p.lookups);
  }

  let serverWeather = null, serverLookups = true, serverLoc = null;
  function renderWeather(w, lookups) {
    if (!w) {
      $("wxIcon").innerHTML = ""; $("wxIconBig").innerHTML = ""; $("wxTemp").textContent = "–"; $("wxTempBig").textContent = "–";
      $("wxText").textContent = lookups ? "Weather unavailable" : "Lookups disabled";
      $("wxPlace").textContent = ""; $("wxPlace2").textContent = ""; $("wxFeels").textContent = "–";
      $("wxFoot").textContent = ""; return;
    }
    const T = (v) => (v == null ? "–" : Math.round(v) + w.units.temp);
    const timeOnly = (iso) => (iso ? iso.slice(11, 16) : "–");
    $("wxPlace").textContent = w.place || ""; $("wxPlace2").textContent = w.place || "";
    const longName = (WXI && WXI.WX_CODES[w.code]) || w.text, shortName = (WXI && WXI.WX_SHORT[w.code]) || w.text;
    $("wxIcon").innerHTML = wxSvg(w, 28); $("wxIconBig").innerHTML = wxSvg(w, 64);
    $("wxTemp").textContent = T(w.temp); $("wxTempBig").textContent = T(w.temp);
    $("wxText").textContent = shortName;
    $("wxFeels").textContent = `${longName} · feels like ${T(w.feels)}`;
    if (WXI) {   // moon phase (lit fraction, waxing/waning) at this location's hemisphere
      const m = WXI.moonNow(w.lat);
      $("wxMoon").innerHTML = `<span class="moon-ico">${WXI.wxIcon(0, false, "line", 40, m)}</span>
        <span><b>${WXI.moonName(m.age)}</b><small>${Math.round(m.illum * 100)}% lit · day ${Math.round(m.age * 29.53)} of 29.5</small></span>`;
    }
    $("wxFoot").innerHTML = [
      ["H/L", `${T(w.high)} / ${T(w.low)}`], ["Humidity", w.humidity != null ? w.humidity + "%" : "–"],
      ["Wind", w.wind != null ? `${Math.round(w.wind)} ${w.units.wind}` : "–"],
      ["Rain", w.rain_chance != null ? w.rain_chance + "%" : "–"],
      ["Sun", `${timeOnly(w.sunrise)}–${timeOnly(w.sunset)}`],
    ].map(([k, v]) => `<span>${k} <b>${v}</b></span>`).join("");
  }

  async function deviceWeather(ask) {
    const btn = $("wxLocate");
    if (!navigator.geolocation || !window.isSecureContext) {
      toast("Device location needs the panel on https://"); store.set("wxMode", "server"); return false;
    }
    btn.classList.add("busy");
    try {
      const pos = await new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, no,
        { enableHighAccuracy: false, timeout: 10000, maximumAge: ask ? 0 : 30 * 60000 }));
      const q = `?lat=${pos.coords.latitude.toFixed(3)}&lon=${pos.coords.longitude.toFixed(3)}`;
      const r = await getJSON(S.api.weather + q);
      if (!r.weather) throw new Error(r.error || "no data");
      renderWeather(r.weather, true);
      if (SKY) SKY.setLocation(pos.coords.latitude, pos.coords.longitude, "device");
      btn.setAttribute("aria-pressed", "true"); btn.title = "Showing your location — click for the server's";
      store.set("wxMode", "device"); return true;
    } catch (err) {
      toast(err && err.code === 1 ? "Location permission denied" : "Couldn't get weather for your location");
      store.set("wxMode", "server"); btn.setAttribute("aria-pressed", "false"); renderWeather(serverWeather, serverLookups);
      return false;
    } finally { btn.classList.remove("busy"); }
  }
  if (S.admin) {
    $("wxLocate").addEventListener("click", () => {
      if (store.get("wxMode", "server") === "device") {
        store.set("wxMode", "server"); $("wxLocate").setAttribute("aria-pressed", "false");
        $("wxLocate").title = "Use this device's location"; renderWeather(serverWeather, serverLookups);
        if (SKY && serverLoc) SKY.setLocation(serverLoc.lat, serverLoc.lon, "server");
      } else deviceWeather(true);
    });
    $("clockBtn").addEventListener("click", () => { store.set("clock24", store.get("clock24", "off") === "on" ? "off" : "on"); tickClock(); });
  }

  /* ------------------------------------------------------------ status-bar popovers */
  let openPop = null;
  function closePop() {
    if (!openPop) return;
    openPop.pop.hidden = true; openPop.btn.setAttribute("aria-expanded", "false"); openPop = null;
  }
  function placePop(pop, anchor) {
    const z = zoom(), r = anchor.getBoundingClientRect(), w = pop.getBoundingClientRect().width;
    const left = Math.max(12, Math.min(r.left, innerWidth - w - 12));
    pop.style.left = (left + scrollX) / z + "px"; pop.style.top = (r.bottom + scrollY + 8) / z + "px";
  }
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pop]");
    if (btn) {
      const pop = $(btn.dataset.pop), same = openPop && openPop.pop === pop;
      closePop();
      if (!same) {
        if (btn.dataset.drive != null) { pop.innerHTML = `<div class="pop-scroll">${driveDetail(drivesCache[+btn.dataset.drive])}</div>`; if (lastLive) renderDriveIO(lastLive.disk_io); }
        if (btn.dataset.pop === "popSpecs") { loadSpecs(); loadSpeed(); }
        pop.hidden = false; placePop(pop, btn.closest(".sb") || btn); btn.setAttribute("aria-expanded", "true"); openPop = { pop, btn };
      }
      return;
    }
    if (openPop && !openPop.pop.contains(e.target)) closePop();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePop(); });
  addEventListener("resize", () => openPop && placePop(openPop.pop, openPop.btn.closest(".sb") || openPop.btn));

  /* ------------------------------------------------------------ server specs popover */
  let specsText = "";
  const gbit = (mbit) => (mbit == null ? null : mbit >= 1000 ? (mbit / 1000).toLocaleString() + " Gbit/s" : mbit + " Mbit/s");
  const decSize = (n) => {   // drive and DIMM labels use the maker's decimal/marketing sizes
    if (!n) return "";
    const tb = n / 1e12, gb = n / 1e9;
    return tb >= 1 ? (tb >= 10 ? Math.round(tb) : +tb.toFixed(1)) + " TB" : Math.round(gb) + " GB";
  };
  const ramSize = (n) => (n ? (n >= 2 ** 30 ? n / 2 ** 30 + " GB" : n / 2 ** 20 + " MB") : "");
  function renderSpecs(d) {
    const rows = [];   // [label, html value, plain-text value]
    const add = (k, html, text) => { if (html) rows.push([k, html, text != null ? text : html.replace(/<[^>]+>/g, "")]); };
    add("Hostname", esc(d.hostname) + (d.fqdn ? ` <small>${esc(d.fqdn)}</small>` : ""), d.hostname + (d.fqdn ? " (" + d.fqdn + ")" : ""));
    add("Operating system", esc(d.os));
    add("Kernel", esc([d.kernel, d.arch].filter(Boolean).join(" · ")));
    if (d.uptime != null) add("Uptime", esc(dur(d.uptime)));
    const cpuBits = [d.cpu_cores && `${d.cpu_cores} cores / ${d.cpu_threads} threads`, d.cpu_max_mhz && `up to ${(d.cpu_max_mhz / 1000).toFixed(2)} GHz`].filter(Boolean);
    add("CPU", esc(d.cpu) + (cpuBits.length ? ` <small>${esc(cpuBits.join(" · "))}</small>` : ""), d.cpu);
    const b = d.board || {};
    if (b.motherboard) add("Motherboard", esc(b.motherboard) + (b.motherboard_version ? ` <small>Version ${esc(b.motherboard_version)}</small>` : ""),
      b.motherboard + (b.motherboard_version ? ` (Version - ${b.motherboard_version})` : ""));
    if (b.system) add("System", esc(b.system));
    if (b.bios) add("BIOS", esc(b.bios) + (b.bios_detail ? ` <small>${esc(b.bios_detail)}</small>` : ""), b.bios);
    const m = d.memory || {};
    if (m.groups && m.groups.length) {
      const lines = m.groups.map((g) => [g.vendor, g.part].filter(Boolean).join(" ") + ` ${ramSize(g.size)} × ${g.count}` +
        ([g.type, g.speed].filter(Boolean).length ? ` · ${[g.type, g.speed].filter(Boolean).join(" ")}` : ""));
      add("RAM", lines.map(esc).join("<br>") + ` <small>${bytes(m.total, 0)} usable</small>`, lines.join("; "));
    } else if (m.total) add("RAM", `${bytes(m.total, 0)} <small>module details appear after the panel's hourly host scan</small>`, bytes(m.total, 0));
    for (const st of d.storage || []) {
      const raid = (st.raid || []).map((r) => `${(r.level || "").replace(/^raid/i, "RAID ")} (${r.name})`).join(", ");
      const line = `${st.model} ${decSize(st.capacity)} ${st.kind === "ZFS" ? "" : st.kind}${st.count > 1 ? " × " + st.count : ""}${raid ? " · " + raid : ""}`.replace(/\s+/g, " ").trim();
      add({ HDD: "HDD", ZFS: "ZFS", RAID: "RAID disk", NVMe: "NVMe SSD" }[st.kind] || "SSD", esc(line));
    }
    const nics = (d.network || []).filter((n) => n.kind === "Ethernet" || n.kind === "Wi-Fi");
    for (const n of nics) add(n.kind === "Wi-Fi" ? "Wi-Fi" : "Ethernet card", esc(n.name) + ` <small>${esc([n.iface, gbit(n.speed), !n.up ? "down" : ""].filter(Boolean).join(" · "))}</small>`, n.name);
    const def = nics.find((n) => n.default) || nics[0];
    if (d.bandwidth_note || (def && def.speed)) add("Public bandwidth", esc(d.bandwidth_note || `${gbit(def.speed)} port`) +
      (!d.bandwidth_note ? ` <small>set SERVER_BANDWIDTH in swizzin.cfg to describe your plan</small>` : ""), d.bandwidth_note || `${gbit(def.speed)} port`);
    portMbps = def && def.speed > 0 ? def.speed : null;
    add("Speed test", `<span class="st" data-speedtest>${speedHTML()}</span>`, "@speedtest");
    for (const g of d.graphics || []) add(g.integrated ? "iGPU" : "GPU", esc(g.name) + ` <small>${esc(g.state + (g.driver ? " · " + g.driver : ""))}</small>`, `${g.name} (${g.state})`);
    const row = ([k, v]) => `<div class="spec"><span>${esc(k)}</span><b>${v}</b></div>`;
    $("specs").innerHTML = rows.map(row).join("");
    // System page: the hardware here, the server's identity and software in Inventory beside it
    if ($("hwSpecs")) $("hwSpecs").innerHTML = rows.filter(([k]) => !SPEC_IDENTITY.includes(k)).map(row).join("");
    specsRows = rows.map(([k, , t]) => [k, t]);
    specsData = d;
    buildSpecsText();
    renderInventory();
  }
  const SPEC_IDENTITY = ["Hostname", "Operating system", "Kernel", "Uptime", "Motherboard", "System", "BIOS"];

  /* ------------------------------------------------------------ System page: inventory
     The server's identity and what it runs, from what the panel already has: /api/system, /api/specs
     (board, BIOS, the panel's and swizzin's release and commit) and the update check's installed versions. */
  let specsData = null;
  const verText = (v) => (v ? [v.release, v.commit].filter(Boolean).join(" · ") : null);
  function renderInventory() {
    const box = $("inventory"); if (!box || (!specsData && !sys)) return;
    const d = specsData || {}, b = d.board || {}, v = d.versions || {}, rows = [];
    const add = (k, html) => { if (html) rows.push(`<div class="spec"><span>${esc(k)}</span><b>${html}</b></div>`); };
    const host = d.hostname || (sys && sys.hostname);
    add("Host name", host ? esc(host) + (d.fqdn ? ` <small>${esc(d.fqdn)}</small>` : "") : "");
    add("Operating system", esc(d.os || (sys && sys.os) || ""));
    add("Kernel", esc([d.kernel || (sys && sys.kernel), d.arch || (sys && sys.arch)].filter(Boolean).join(" · ")));
    if (b.system) add("System", esc(b.system));
    if (b.motherboard) add("Motherboard", esc(b.motherboard) + (b.motherboard_version ? ` <small>Version ${esc(b.motherboard_version)}</small>` : ""));
    if (b.bios) add("BIOS", esc(b.bios) + (b.bios_detail ? ` <small>${esc(b.bios_detail)}</small>` : ""));
    if (sys && sys.boot) add("Started", esc(new Date(sys.boot * 1000).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }))
      + (lastLive ? ` <small>up ${esc(dur(lastLive.uptime))}</small>` : ""));
    if (specsData) {
      add("Panel", esc(verText(v.panel) || "unknown"));
      add("swizzin", v.swizzin ? esc(verText(v.swizzin)) : `unknown <small>/etc/swizzin isn't readable by the panel's user</small>`);
      add("Python", esc(v.python || ""));
    }
    const ver = upd.data ? Object.entries(upd.data.apps).filter(([, a]) => a.installed).sort((x, y) => prettyApp2(x[0]).localeCompare(prettyApp2(y[0]))) : [];
    if (ver.length) add("Apps", `<span class="vers">${ver.map(([n, a]) => `<span>${esc(prettyApp2(n))} <b title="${esc(vtxt(a.installed))}">${esc(vtxt(vshort(a.installed)))}</b></span>`).join("")}</span>`
      + `<small>as found by the update check</small>`);
    const html = rows.join("");
    if (box.dataset.sig !== html) { box.dataset.sig = html; box.innerHTML = html; }
  }

  /* ------------------------------------------------------------ speed test (M-Lab ndt7)
     The test runs on the server (core/ndt7.py), never in the viewer's browser, so it measures the
     server's own line to the nearest M-Lab site. It only starts when the admin presses the button. */
  let speed = null, speedTimer = null, specsRows = [], portMbps = null;
  const mbit = (v) => (v == null ? "–" : v >= 1000 ? (v / 1000).toFixed(2) + " Gbit/s" : (v >= 100 ? Math.round(v) : v.toFixed(1)) + " Mbit/s");
  const PHASE = { locate: "Finding the nearest M-Lab server…", download: "Testing download", upload: "Testing upload" };
  function speedPlain(r) {
    if (!r) return "not run yet";
    const where = r.server && [r.server.city, r.server.country].filter(Boolean).join(", ");
    return `↓ ${mbit(r.download)} / ↑ ${mbit(r.upload)}` + (r.latency_ms != null ? ` · ${r.latency_ms} ms ping` : "") +
      ` (M-Lab${where ? " " + where : ""}, ${new Date(r.at * 1000).toLocaleString()})`;
  }
  function buildSpecsText() {
    specsText = specsRows.map(([k, t]) => `${k} - ${t === "@speedtest" ? speedPlain(speed && speed.last) : t}`).join("\n");
  }
  function speedHTML() {
    const st = speed, last = st && st.last;
    const where = last && last.server && [last.server.city, last.server.country].filter(Boolean).join(", ");
    let h = "";
    if (st && st.running) {
      const live = st.phase !== "locate" && st.mbps != null ? ` <span class="st-live">${esc(mbit(st.mbps))}</span>` : "";
      const step = st.phase === "upload" ? 2 : st.phase === "download" ? 1 : 0;
      h += `<span class="st-run" role="status">${esc(PHASE[st.phase] || "Starting…")}${live}</span>
        <span class="st-steps" aria-hidden="true"><i class="${step === 1 ? "now" : step > 1 ? "on" : ""}"></i><i class="${step === 2 ? "now" : ""}"></i></span>`;
      if (st.server && st.server.city) h += `<small>${flagHTML(st.server.country)}M-Lab ${esc([st.server.city, st.server.country].filter(Boolean).join(", "))}</small>`;
    } else if (last) {
      h += `<span class="st-res"><span title="Download">↓ ${esc(mbit(last.download))}</span><span title="Upload">↑ ${esc(mbit(last.upload))}</span>` +
        (last.latency_ms != null ? `<span title="Lowest round-trip time to the M-Lab server">${esc(last.latency_ms)} ms ping</span>` : "") + `</span>
        <small>${last.server ? flagHTML(last.server.country) : ""}M-Lab${where ? " " + esc(where) : ""} · ${esc(ago(Math.max(0, Date.now() / 1000 - last.at)))}` +
        (portMbps && last.download ? ` · ${Math.round(Math.min(last.download, portMbps) / portMbps * 100)}% of the port` : "") + `</small>`;
    } else if (st) h += `<span class="muted">Not run yet</span>`;
    else h += `<span class="muted">…</span>`;
    if (st && st.error && !st.running) h += `<small class="st-err">${esc(st.error)}</small>`;
    if (st && !st.running) {
      const wait = st.cooldown > 0;
      h += `<span class="st-act"><button class="pill pop-mini" type="button" data-speedrun ${wait ? "disabled" : ""}>${last ? "Run again" : "Run speed test"}</button>` +
        (wait ? `<small>available in ${Math.ceil(st.cooldown / 60)} min</small>` : "") + `</span>`;
      h += `<small class="st-note">Runs from the server to the nearest M-Lab site for about 20&nbsp;s and moves up to ${
        portMbps ? "about " + Math.max(1, Math.round(portMbps * 20 / 8 / 1000 * 10) / 10) + " GB" : "a few GB"}. M-Lab publishes every result, including this server's IP address.</small>`;
    }
    return h;
  }
  // the same status in the Specs popover, the Network page and the System page's hardware list
  function paintSpeed() {
    const html = speedHTML();
    document.querySelectorAll("[data-speedtest]").forEach((el) => {
      const had = el.contains(document.activeElement);
      el.innerHTML = html;
      if (had) { const b = el.querySelector("[data-speedrun]"); if (b) b.focus({ preventScroll: true }); }
    });
    buildSpecsText();
  }
  function pollSpeed(ms) {
    clearTimeout(speedTimer);
    speedTimer = setTimeout(loadSpeed, ms);
  }
  async function loadSpeed() {
    try { speed = await getJSON(S.api.speedtest); }
    catch (_) { if (!speed) speed = { running: false, error: "Couldn't read the speed test status.", cooldown: 0 }; }
    paintSpeed();
    if (speed.running) pollSpeed(1000);
    else if (speed.cooldown > 0 && ((openPop && openPop.pop.id === "popSpecs") || page.cur === "network" || page.cur === "system")) pollSpeed(30000);
  }
  async function runSpeed(btn) {
    btn.disabled = true;
    try {
      const r = await fetch(S.api.speedtest, { method: "POST", credentials: "same-origin", headers: { "X-Requested-With": "XMLHttpRequest" } });
      if (r.status === 401) { location.reload(); return; }
      const d = await r.json();
      if (d.error) throw new Error(d.error);
      speed = d;
      if (!d.started_now && d.message) toast(d.message);
    } catch (e) { toast("Couldn't start the speed test" + (e.message ? ": " + e.message : "")); }
    paintSpeed();
    if (speed && speed.running) pollSpeed(800);
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-speedrun]");
    if (b) { e.stopPropagation(); runSpeed(b); }
  });
  async function loadSpecs() {
    try { renderSpecs(await getJSON(S.api.specs)); }
    catch (_) { if (!specsText) $("specs").innerHTML = `<div class="empty">Couldn't read the server's specifications.</div>`; }
  }
  if (S.admin && $("specsCopy")) $("specsCopy").addEventListener("click", async (e) => {
    e.stopPropagation();
    try { await navigator.clipboard.writeText(specsText); toast("Specifications copied"); }
    catch (_) { toast("Copy needs https — select the text instead"); }
  });

  /* ------------------------------------------------------------ fail2ban */
  function ago(sec) {
    if (sec < 60) return "just now";
    if (sec < 3600) return Math.floor(sec / 60) + " min ago";
    if (sec < 86400) return Math.floor(sec / 3600) + " h ago";
    return Math.floor(sec / 86400) + " d ago";
  }
  const REGION = (() => { try { return new Intl.DisplayNames(undefined, { type: "region" }); } catch (_) { return null; } })();
  const countryName = (cc) => { try { return (REGION && REGION.of(cc.toUpperCase())) || cc.toUpperCase(); } catch (_) { return cc.toUpperCase(); } };
  let banLookupTimer = 0;
  function renderBanCountries(c) {
    const wrap = $("f2bCcWrap");
    if (!c || (!c.top.length && !c.unknown)) { wrap.hidden = true; return; }
    wrap.hidden = false;
    $("f2bCcTitle").textContent = c.window === "7d" ? "Bans by country · 7 days" : "Recent bans by country";
    const max = Math.max(1, ...c.top.map((r) => r.bans));
    const rows = c.top.slice(0, 6).map((r) => `<div class="ccrow" title="${esc(countryName(r.cc))}: ${r.bans} bans from ${r.ips} address${r.ips === 1 ? "" : "es"}">
        <span class="ccname">${flagHTML(r.cc, countryName(r.cc))}${esc(countryName(r.cc))}</span>
        <span class="ccbar"><i style="width:${Math.max(3, (r.bans / max) * 100).toFixed(1)}%"></i></span>
        <b>${r.bans}</b></div>`).join("");
    const rest = c.top.slice(6).reduce((a, r) => a + r.bans, 0) + c.other;
    $("f2bCountries").innerHTML = rows || `<div class="empty">Looking up countries…</div>`;
    const notes = [];
    if (rest) notes.push(`${rest} more elsewhere`);
    if (c.unknown) notes.push(c.lookups ? `${c.unknown} being looked up` : `${c.unknown} unknown (lookups off)`);
    $("f2bCcNote").textContent = notes.join(" · ");
    // lookups run in the background a batch at a time: check back soon while some are pending
    clearTimeout(banLookupTimer);
    if (c.unknown && c.lookups) banLookupTimer = setTimeout(loadF2b, 15000);
  }
  // "Recent bans" fills whatever height the grid row gives the card (Memory & storage beside it is often
  // taller) and scrolls past that. Its own share is at most 262px and never more than its bans need, so it
  // never makes the row taller.
  function fitF2bList() {
    const l = $("f2bList");
    l.style.minHeight = "";
    l.style.minHeight = `${Math.min(262, l.scrollHeight)}px`;
  }
  async function loadF2b() {
    const d = await getJSON(S.api.fail2ban), st = $("f2bState");
    if (!d.available) {
      st.className = "badge"; st.textContent = "";
      $("f2bNote").textContent = "fail2ban";
      $("f2bStats").innerHTML = "";
      $("f2bList").innerHTML = `<div class="empty">Ban data appears once <code>swizzin-f2b.timer</code> is running (installed with the panel; run <code>box update</code>).</div>`;
      fitF2bList();
      return;
    }
    const nowS = Date.now() / 1000;
    st.className = "badge " + (d.running ? "good" : "crit"); st.textContent = d.running ? "Protecting" : "Not running";
    $("f2bNote").textContent = `fail2ban · updated ${ago(d.age)}`;
    const failed = d.jails.reduce((a, j) => a + j.currently_failed, 0);
    $("f2bStats").innerHTML = [["Banned now", d.banned_now ?? 0], ["Bans 24 h", d.bans_24h], ["Bans 7 d", d.bans_7d], ["Failing now", failed]]
      .map(([k, v]) => `<div class="metric"><small>${k}</small><b>${v}</b></div>`).join("");
    $("f2bJails").textContent = d.jails.map((j) => `${jailName(j.name)} ${j.currently_banned}`).join(" · ");
    // which addresses are behind "Failing now" (collector sheergood-14 and later)
    const failing = Array.isArray(d.failing) ? d.failing : [];
    $("f2bFailWrap").hidden = !failing.length;
    $("f2bFailing").innerHTML = failing.slice(0, 25).map((f) => `<div class="ban"><code title="${esc(f.ip)}${f.cc ? " · " + esc(countryName(f.cc)) : ""}">${f.cc ? flagHTML(f.cc, countryName(f.cc)) : ""}${esc(f.ip)}</code>
        <span class="when" title="${new Date(Number(f.last) * 1000).toLocaleString()}">${ago(Math.max(0, nowS - Number(f.last)))}</span>
        <span class="meta"><span class="jail" title="${esc(f.jail)}">${esc(jailName(f.jail))}</span>${Number(f.count) || 0} of ${Number(f.maxretry) || "?"} tries before a ban</span>
        <span class="st off">Watching</span></div>`).join("");
    const fTile = $("f2bStats").querySelectorAll(".metric")[3];
    if (fTile) fTile.title = failing.length ? failing.map((f) => `${f.ip} · ${jailName(f.jail)} · ${f.count}/${f.maxretry}`).join("\n")
      : "Addresses with a failed login that haven't reached the ban limit";
    renderBanCountries(d.countries);
    $("f2bList").innerHTML = d.recent.length ? d.recent.slice(0, 25).map((b) => {
      const left = b.active && b.bantime > 0 ? b.time + b.bantime - nowS : null;
      const status = b.active ? (b.bantime < 0 ? "Banned forever" : left > 0 ? `Banned · ${dur(left)} left` : "Banned") : "Expired";
      return `<div class="ban"><code title="${esc(b.ip)}${b.cc ? " · " + esc(countryName(b.cc)) : ""}">${b.cc ? flagHTML(b.cc, countryName(b.cc)) : ""}${esc(b.ip)}</code>
        <span class="when" title="${new Date(b.time * 1000).toLocaleString()}">${ago(nowS - b.time)}</span>
        <span class="meta"><span class="jail" title="${esc(b.jail)}">${esc(jailName(b.jail))}</span>${b.failures ? b.failures + " failures" : ""}${b.count > 1 ? ` · ban #${b.count}` : ""}</span>
        <span class="st ${b.active ? "on" : "off"}">${status}</span></div>`;
    }).join("") : `<div class="empty">No bans recorded yet</div>`;
    fitF2bList();
  }

  document.addEventListener("click", async (e) => {
    const b = e.target.closest(".copy"); if (!b) return;
    const txt = $(b.dataset.copy).textContent;
    try { await navigator.clipboard.writeText(txt); b.classList.add("done"); b.textContent = "✓"; toast(`Copied ${txt}`); }
    catch (_) { toast("Copy not allowed on plain http — select the IP instead"); }
    setTimeout(() => { b.classList.remove("done"); b.textContent = "⧉"; }, 1500);
  });

  /* ============================================================ data transferred */
  let traffic = null;
  const DAY = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const DATE = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "short" });
  const SINCE = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
  const parseDay = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d); };
  const ratio = (t) => (t.rx ? (t.tx / t.rx).toFixed(2) : "–");

  async function loadTraffic() {
    const t = await getJSON(S.api.traffic);
    traffic = t;
    $("trafficCard").classList.toggle("no-data", !t.available);
    if (!t.available) {
      $("trafficNote").textContent = t.reason || "vnstat unavailable";
      $("periods").innerHTML = `<div class="empty" style="grid-column:1/-1">No traffic history yet — vnstat collects it every 5 minutes once it's running (<code>systemctl enable --now vnstat</code>).</div>`;
      $("bars").innerHTML = ""; return;
    }
    $("trafficNote").textContent = `${t.iface} · counted by vnstat${t.since ? " since " + SINCE.format(parseDay(t.since)) : ""}`;
    const periods = [
      ["Today", t.today, true], ["Yesterday", t.yesterday], ["This week", t.week],
      ["Last 7 days", t.last7], ["This month", t.month], ["All time", t.all, true],
    ];
    $("periods").innerHTML = periods.map(([label, v, hl]) => `
      <div class="period${hl ? " hl" : ""}">
        <div class="p-label">${label}</div>
        <div class="p-up"><span class="arrow" aria-label="Uploaded">▲</span><b>${bytes(v.tx, 2)}</b></div>
        <div class="p-sub"><span>▼ <b>${bytes(v.rx, 2)}</b></span><span>ratio <b>${ratio(v)}</b></span></div>
      </div>`).join("");
    renderBars(t.days);
    renderHours(t.hours);
    renderMonth(t);
    renderWeekTable(t.days, t.last7);
  }

  function niceMax(m) {
    if (m <= 0) return 1;
    const p = Math.pow(1024, Math.floor(Math.log(m) / Math.log(1024)));
    for (const s of [1, 2, 4, 8, 10, 20, 40, 80, 100, 200, 400, 800, 1000]) if (s * p >= m * 1.08) return s * p;
    return m * 1.2;
  }

  const HOUR = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
  const HOUR_LONG = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
  function renderBarChart(el, items, labelOf, isNow, labelEvery) {
    const max = niceMax(Math.max(...items.map((d) => Math.max(d.tx, d.rx))));
    const best = items.reduce((a, d, i) => (d.tx > items[a].tx ? i : a), 0);
    let html = "";
    for (let k = 0; k <= 4; k++) {
      html += `<div class="gl${k ? "" : " base"}" style="bottom:${24 + (186 * k) / 4}px"><span>${k ? bytes((max * k) / 4, 0) : "0"}</span></div>`;
    }
    html += `<div class="cols" style="grid-template-columns:repeat(${items.length},1fr)">` + items.map((d, i) => {
      const up = (d.tx / max) * 100, down = (d.rx / max) * 100, now = isNow(i);
      // direct label only on the busiest upload bar and the current one, never on every bar
      const label = (i === best || now) && d.tx > 0 ? `<span class="vl" style="bottom:calc(${up}% + 6px)">${bytes(d.tx, 1)}</span>` : "";
      const xl = i % labelEvery === 0 || now ? `<span class="xl">${labelOf(d, i)}</span>` : "";
      return `<div class="col${now ? " today" : ""}" data-i="${i}">${label}<i class="up" style="height:${up}%"></i><i class="down" style="height:${down}%"></i>${xl}</div>`;
    }).join("") + `</div>`;
    el.innerHTML = html;
  }
  function renderBars(days) {
    renderBarChart($("bars"), days, (d, i) => (i === days.length - 1 ? "Today" : DAY.format(parseDay(d.date))), (i) => i === days.length - 1, 1);
  }
  function renderHours(hours) {
    if (!hours || !hours.length) { $("hourBars").innerHTML = `<div class="empty">No hourly data from vnstat yet</div>`; return; }
    renderBarChart($("hourBars"), hours, (d, i) => (i === hours.length - 1 ? "Now" : HOUR.format(new Date(d.time))), (i) => i === hours.length - 1, 3);
  }

  const MON = new Intl.DateTimeFormat(undefined, { month: "short" });
  const MONLONG = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
  function renderMonth(t) {
    const md = t.month_days || [], ms = t.months || [];
    if (md.length) renderBarChart($("monthBars"), md, (d) => String(+d.date.slice(8)), (i) => i === md.length - 1, md.length > 16 ? 3 : 1);
    else $("monthBars").innerHTML = `<div class="empty">No daily data for this month yet</div>`;
    if (ms.length) renderBarChart($("yearBars"), ms, (m) => MON.format(new Date(+m.month.slice(0, 4), +m.month.slice(5) - 1, 1)), (i) => i === ms.length - 1, 1);
    else $("yearBars").innerHTML = `<div class="empty">No monthly data yet</div>`;
    const best = md.reduce((a, d) => (!a || d.tx + d.rx > a.tx + a.rx ? d : a), null), p = t.month_projection;
    $("monthFoot").innerHTML = [
      `<span>${esc(MONLONG.format(new Date()))}: <b>▲ ${bytes(t.month.tx, 2)}</b> · ▼ ${bytes(t.month.rx, 2)}</span>`,
      best && best.tx + best.rx > 0 ? `<span>Busiest day: <b>${esc(DATE.format(parseDay(best.date)))}</b> · ${bytes(best.tx + best.rx, 2)}</span>` : "",
      p ? `<span title="Straight-line estimate from the days so far">On pace for <b>▲ ${bytes(p.tx, 1)}</b> · ▼ ${bytes(p.rx, 1)} this month</span>` : "",
    ].filter(Boolean).join("");
  }

  function renderWeekTable(days, sum) {
    const row = (name, d) => `<tr><td>${name}</td><td>${bytes(d.tx, 2)}</td><td>${bytes(d.rx, 2)}</td><td>${bytes(d.tx + d.rx, 2)}</td><td>${ratio(d)}</td></tr>`;
    $("weekTable").innerHTML = `<table><thead><tr><th>Day</th><th>Upload</th><th>Download</th><th>Total</th><th>Ratio</th></tr></thead>
      <tbody>${days.slice().reverse().map((d, i) => row(i === 0 ? "Today" : DATE.format(parseDay(d.date)), d)).join("")}</tbody>
      <tfoot>${row("7-day total", sum)}</tfoot></table>`;
  }

  if (S.admin) {
    $("hourBars").addEventListener("pointermove", (e) => {
      const col = e.target.closest(".col"); if (!col || !traffic || !traffic.hours) return hideTip();
      const d = traffic.hours[+col.dataset.i], end = new Date(new Date(d.time).getTime() + 3600000);
      showTip(`<div class="t-title">${HOUR_LONG.format(new Date(d.time))} – ${HOUR.format(end)}</div>
        <div class="t-row"><span><i class="dot s2"></i>Upload</span><b>${bytes(d.tx, 2)}</b></div>
        <div class="t-row"><span><i class="dot s1"></i>Download</span><b>${bytes(d.rx, 2)}</b></div>
        <div class="t-row"><span>Average up</span><b>${mbps(d.tx / 3600)}</b></div>`, e.clientX, e.clientY);
    });
    $("hourBars").addEventListener("pointerleave", hideTip);
    $("bars").addEventListener("pointermove", (e) => {
      const col = e.target.closest(".col"); if (!col || !traffic) return hideTip();
      const d = traffic.days[+col.dataset.i];
      showTip(`<div class="t-title">${DATE.format(parseDay(d.date))}</div>
        <div class="t-row"><span><i class="dot s2"></i>Upload</span><b>${bytes(d.tx, 2)}</b></div>
        <div class="t-row"><span><i class="dot s1"></i>Download</span><b>${bytes(d.rx, 2)}</b></div>
        <div class="t-row"><span>Ratio</span><b>${ratio(d)}</b></div>`, e.clientX, e.clientY);
    });
    $("bars").addEventListener("pointerleave", hideTip);
    const monthTip = (el, list, title) => {
      el.addEventListener("pointermove", (e) => {
        const col = e.target.closest(".col"); if (!col || !traffic) return hideTip();
        const d = list()[+col.dataset.i]; if (!d) return hideTip();
        showTip(`<div class="t-title">${esc(title(d))}</div>
          <div class="t-row"><span><i class="dot s2"></i>Upload</span><b>${bytes(d.tx, 2)}</b></div>
          <div class="t-row"><span><i class="dot s1"></i>Download</span><b>${bytes(d.rx, 2)}</b></div>
          <div class="t-row"><span>Ratio</span><b>${ratio(d)}</b></div>`, e.clientX, e.clientY);
      });
      el.addEventListener("pointerleave", hideTip);
    };
    monthTip($("monthBars"), () => traffic.month_days || [], (d) => DATE.format(parseDay(d.date)) + (d.known === false ? " · not recorded" : ""));
    monthTip($("yearBars"), () => traffic.months || [], (m) => MONLONG.format(new Date(+m.month.slice(0, 4), +m.month.slice(5) - 1, 1)));
    document.querySelectorAll("#trafficCard .seg button").forEach((b) => b.addEventListener("click", () => {
      document.querySelectorAll("#trafficCard .seg button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
      const v = b.dataset.view;
      $("bars").hidden = v !== "chart"; $("hourBars").hidden = v !== "hours"; $("weekTable").hidden = v !== "table";
      $("monthBars").hidden = v !== "month"; $("yearBars").hidden = v !== "year"; $("monthFoot").hidden = v !== "month" && v !== "year";
      $("weekTitle").textContent = { hours: "Last 24 hours", month: "This month, day by day", year: "Last 12 months" }[v] || "Last 7 days";
    }));

  }

  /* App icons: the letter is always drawn underneath (CSS ::before); a broken image is simply removed,
     so the tile never ends up empty. One capture listener works for every <img>, no inline handlers. */
  const iconHTML = (cls, p) => `<span class="${cls}" data-letter="${esc((p.pretty_name || "?")[0])}"><img src="${S.iconBase}${encodeURIComponent(p.img)}.png" alt="" decoding="async"></span>`;
  document.addEventListener("load", (e) => {
    const t = e.target;
    if (t && t.tagName === "IMG" && t.parentElement && t.parentElement.dataset.letter != null) t.parentElement.classList.add("has-img");
  }, true);
  document.addEventListener("error", (e) => {
    const t = e.target;
    if (t && t.tagName === "IMG" && t.parentElement && t.parentElement.dataset.letter != null) t.remove();
  }, true);

  /* ============================================================ sidebar */
  function applySide() {
    const mini = store.get("side", "full") === "mini";
    document.documentElement.dataset.side = mini ? "mini" : "full";
    const t = $("sideToggle"); t.setAttribute("aria-expanded", String(!mini));
    t.title = mini ? "Expand sidebar" : "Collapse sidebar"; t.setAttribute("aria-label", t.title);
  }
  function setDrawer(open) {
    document.documentElement.dataset.drawer = open ? "open" : "closed"; $("sideBackdrop").hidden = !open;
  }
  (function buildSide() {
    const list = $("sideApps");
    S.pages.filter((p) => p.url).sort((a, b) => a.pretty_name.localeCompare(b.pretty_name)).forEach((p) => {
      const a = document.createElement("a");
      a.className = "side-item"; a.href = p.url; a.target = "_blank"; a.rel = "noopener"; a.title = p.pretty_name; a.dataset.app = p.name;
      a.innerHTML = iconHTML("side-ico", p).replace("</span>", '<i class="side-dot"></i></span>') + `<span class="side-label">${esc(p.pretty_name)}</span>`;
      list.appendChild(a);
    });
    applySide();
    $("sideToggle").addEventListener("click", () => { store.set("side", store.get("side", "full") === "mini" ? "full" : "mini"); applySide(); });
    $("sideOpen").addEventListener("click", () => setDrawer(true));
    $("sideBackdrop").addEventListener("click", () => setDrawer(false));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") setDrawer(false); });
  })();
  /* ============================================================ pages (sections)
     One grid; each card lists the pages it's on (data-section="overview network"), and only the current
     page's cards are shown. A class hides the others, never the hidden attribute: cards with nothing to show
     (Plex, GPU, uptime…) already use hidden for themselves, and both have to keep working. The page is in the
     address (#/storage), so Back, Forward and reload land on it. Loaders keep running for every page, so a
     page is current the moment it opens; Processes and Plex poll only while their card is on screen. */
  const navLinks = [...document.querySelectorAll(".side-sec")];
  const SECS = navLinks.map((a) => ({ id: a.dataset.sec, name: a.querySelector(".side-label").textContent.trim(), desc: a.dataset.desc || "", link: a }));
  const page = { cur: null, booted: false };
  const SEC_SHOWN = {};                                       // page id -> what to do when it opens
  const onSection = (id, fn) => (SEC_SHOWN[id] = SEC_SHOWN[id] || []).push(fn);
  const inSec = (el, id) => (el.dataset.section || "").split(" ").includes(id);
  const secName = (id) => (SECS.find((x) => x.id === id) || {}).name || id;
  const EMPTY = {
    thermals: "This server has no temperature sensors the panel can read. Virtual machines usually have none.",
    performance: "Nothing to show yet.",
  };
  function secFromHash() {
    const m = /^#\/([a-z]+)\/?$/.exec(location.hash || "");
    return m && SECS.some((x) => x.id === m[1]) ? m[1] : null;
  }
  function setTitle() {
    if (!hostName) return;
    document.title = (page.cur && page.cur !== SECS[0].id ? secName(page.cur) + " · " : "") + hostName + " · swizzin";
  }
  // cards rise into place (fade, 14 px, a little blur), one after another
  function rise(list) {
    if (calm()) return;
    list.forEach((el) => el.classList.remove("rise"));
    void $("grid").offsetWidth;
    list.forEach((el, i) => { el.style.setProperty("--i", Math.min(i, 9)); el.classList.add("rise"); });
  }
  document.addEventListener("animationend", (e) => { if (e.animationName === "rise") e.target.classList.remove("rise"); });
  function movePill(instant) {
    const pill = $("sidePill"), a = navLinks.find((x) => x.dataset.sec === page.cur);
    if (!pill || !a) return;
    const first = !pill.classList.contains("on");
    if (first || instant) pill.style.transition = "none";
    pill.style.transform = `translateY(${a.offsetTop}px)`; pill.style.height = a.offsetHeight + "px";
    pill.classList.add("on");
    if (first || instant) { void pill.offsetWidth; pill.style.transition = ""; }
  }
  function checkEmpty() {
    const box = $("secEmpty"); if (!box || !page.cur) return;
    const any = [...document.querySelectorAll("#grid [data-section]")].some((el) => !el.hidden && inSec(el, page.cur));
    box.hidden = any;
    if (!any) $("secEmptyText").textContent = page.booted ? EMPTY[page.cur] || "Nothing to show here yet." : "Loading…";
  }
  function showSection(id, opt) {
    opt = opt || {};
    const s = SECS.find((x) => x.id === id) || SECS[0]; if (!s) return;
    const changed = page.cur !== s.id;
    page.cur = s.id;
    document.documentElement.dataset.sec = s.id;
    const shown = [$("pageHead")];
    document.querySelectorAll("#grid [data-section]").forEach((el) => {
      const on = inSec(el, s.id);
      el.classList.toggle("off-section", !on);
      if (on && !el.hidden) shown.push(el);
      else el.classList.remove("rise");                       // hidden mid-animation: no animationend comes
    });
    $("phTitle").textContent = s.name; $("phDesc").textContent = s.desc;
    navLinks.forEach((a) => { if (a === s.link) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    movePill();
    setTitle();
    checkEmpty();
    if (changed) {
      closePop(); hideTip();
      window.scrollTo(0, 0);
      if (opt.animate !== false) rise(shown);
      (SEC_SHOWN[s.id] || []).forEach((fn) => { try { fn(); } catch (e) { console.warn(e); } });
    }
    if (opt.target) {
      const t = opt.target;
      requestAnimationFrame(() => { t.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" }); t.classList.remove("flash"); void t.offsetWidth; t.classList.add("flash"); });
    } else if (opt.focus) $("phTitle").focus({ preventScroll: true });
  }
  // open a page: a new history entry (Back returns), and keyboard focus on its heading
  function go(id, opt) {
    if (!SECS.some((x) => x.id === id)) id = SECS[0].id;
    if (location.hash !== "#/" + id) history.pushState(null, "", "#/" + id);
    showSection(id, Object.assign({ focus: true }, opt || {}));
  }
  addEventListener("popstate", () => showSection(secFromHash() || SECS[0].id, { focus: true }));
  addEventListener("hashchange", () => {
    const id = secFromHash();
    if (!id) history.replaceState(null, "", "#/" + SECS[0].id);
    showSection(id || SECS[0].id, { focus: true });
  });
  // links to a page (sidebar, top bar, "Open Storage" buttons): no page load; a new tab still works
  document.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="#/"], [data-go]');
    if (!a || e.defaultPrevented || e.button > 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const id = a.dataset.go || a.getAttribute("href").slice(2);
    e.preventDefault();
    if (a.closest("#side")) setDrawer(false);
    go(id);
  });
  if ($("sideNav") && window.ResizeObserver) new ResizeObserver(() => movePill(true)).observe($("sideNav"));
  // a card that appears or goes away on the current page (Plex starts playing, a GPU is found)
  if (window.MutationObserver) new MutationObserver((recs) => {
    let changed = false;
    recs.forEach((r) => {
      const el = r.target;
      if (!el.dataset || el.dataset.section === undefined || (r.oldValue !== null) === el.hidden) return;
      changed = true;
      if (!el.hidden && inSec(el, page.cur)) rise([el]);
    });
    if (changed) checkEmpty();
  }).observe($("grid"), { subtree: true, attributes: true, attributeFilter: ["hidden"], attributeOldValue: true });

  function sideDots() {
    document.querySelectorAll(".side-item[data-app]").forEach((a) => {
      const st = statusMap[a.dataset.app], dot = a.querySelector(".side-dot");
      dot.className = "side-dot" + (st ? (st.active ? " on" : " off") : "");
      a.title = a.querySelector(".side-label").textContent + (st ? (st.active ? " · running" : " · stopped") : "");
    });
  }

  /* ============================================================ processes (btop-style) */
  let procSort = "cpu", procData = null, procVisible = false;
  function renderProcs() {
    if (!procData) return;
    const q = ($("procSearch").value || "").toLowerCase();
    let list = procData.procs.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.cmd || "").toLowerCase().includes(q) || p.user.includes(q) || String(p.pid) === q);
    list.sort((a, b) => procSort === "cpu" ? (b.cpu - a.cpu) || (b.rss - a.rss) : b.rss - a.rss);
    list = list.slice(0, 20);
    const maxCpu = Math.max(100, ...list.map((p) => p.cpu)), memTotal = (lastLive && lastLive.mem.total) || 1;
    $("procs").innerHTML = list.map((p) => {
      const cl = lvl(p.cpu, 80, 200);
      return `<div class="proc-row" role="row" title="${esc(p.cmd || p.name)}">
        <span class="num mono">${p.pid}</span>
        <span class="pname"><b>${esc(p.name)}</b><small>${esc((p.cmd || "").replace(/^\S*\//, ""))}</small></span>
        <span class="puser">${esc(p.user)}</span>
        <span class="num">${p.threads}</span>
        <span class="pbar"><span class="bar"><i style="width:${Math.min(100, (p.cpu / maxCpu) * 100)}%;background:${cl === "good" ? css("--s1") : levelColor(cl)}"></i></span><b>${p.cpu.toFixed(1)}%</b></span>
        <span class="pbar"><span class="bar"><i style="width:${Math.min(100, (p.rss / memTotal) * 100 * 4)}%;background:${css("--s3")}"></i></span><b>${bytes(p.rss)}</b></span>
      </div>`;
    }).join("") || `<div class="empty">No matching processes</div>`;
    $("procNote").textContent = `${procData.count} processes · top ${list.length} by ${procSort === "cpu" ? "CPU (100 % = one core)" : "memory"}${procData.warming ? " · measuring…" : ""}`;
  }
  async function loadProcs() {
    if (!procVisible || document.hidden) return;
    procData = await getJSON(S.api.procs); renderProcs();
  }
  if (S.admin) {
    new IntersectionObserver((ents) => { procVisible = ents.some((e) => e.isIntersecting); if (procVisible) loadProcs().catch(() => {}); }).observe($("procCard"));
    document.querySelectorAll("[data-psort]").forEach((b) => b.addEventListener("click", () => {
      procSort = b.dataset.psort; document.querySelectorAll("[data-psort]").forEach((x) => x.setAttribute("aria-selected", String(x === b))); renderProcs();
    }));
    $("procSearch").addEventListener("input", renderProcs);
  }

  /* ============================================================ Plex: now playing */
  let plexVisible = true, plexInstalled = null;
  const kbps = (k) => (k == null ? "–" : k >= 1000 ? (k / 1000).toFixed(k >= 10000 ? 0 : 1) + " Mbps" : Math.round(k) + " kbps");
  const mediaTime = (ms) => { if (ms == null) return "–"; const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0"); };
  const PLEX_MSG = {
    no_token: "Plex is installed, but the panel doesn't have its local token yet. The panel's host scan copies it hourly; run <code>systemctl start swizzin-host</code> to do it now, or set <code>PLEX_TOKEN</code> in swizzin.cfg.",
    unreachable: "Plex isn't answering on this server right now (is <code>plexmediaserver</code> running?).",
    unauthorized: "Plex refused the panel's token. It refreshes hourly; run <code>systemctl start swizzin-host</code> to refresh it now.",
    error: "Plex returned an error. Try again in a moment.",
  };
  function renderPlex(d) {
    const card = $("plexCard");
    plexInstalled = !!d.installed; card.hidden = !d.installed;
    if (!d.installed) return;
    if (d.status !== "ok") {
      $("plexNote").textContent = "Plex Media Server"; $("plexStats").innerHTML = "";
      $("plexList").innerHTML = `<div class="empty">${PLEX_MSG[d.status] || PLEX_MSG.error}</div>`; return;
    }
    $("plexNote").textContent = d.count ? `${d.count} stream${d.count > 1 ? "s" : ""} · refreshes every 5 s` : "Nothing playing right now";
    $("plexStats").innerHTML = [["Streams", d.count], ["Transcoding", d.transcodes + (d.hw_transcodes ? ` <small>(${d.hw_transcodes} HW)</small>` : "")], ["Bandwidth", kbps(d.bandwidth)]]
      .map(([k, v]) => `<div class="metric"><small>${k}</small><b>${v}</b></div>`).join("");
    $("plexList").innerHTML = d.sessions.length ? d.sessions.map((x) => {
      const dec = x.decision === "transcode" ? "warn" : x.decision === "direct stream" ? "info" : "good";
      const decText = x.decision === "transcode" ? `Transcode${x.hw ? " (HW)" : ""}` : x.decision === "direct stream" ? "Direct stream" : "Direct play";
      const why = x.reasons && x.reasons.length ? x.reasons.join(" · ") : "";
      const icon = x.type === "track" ? "♪" : x.type === "episode" ? "▤" : "▶";
      return `<div class="np ${x.state}">
        <div class="np-ico" aria-hidden="true">${icon}</div>
        <div class="np-main">
          <div class="np-title"><b title="${esc(x.title)}">${esc(x.title)}</b>${x.subtitle ? `<span>${esc(x.subtitle)}</span>` : ""}</div>
          <div class="np-who"><span class="np-user">${esc(x.user)}</span> on ${esc(x.device || x.product || "a device")}${x.product && x.device && x.product !== x.device ? ` <small>${esc(x.product)}</small>` : ""}
            <span class="np-loc ${x.location === "LAN" ? "lan" : "wan"}">${x.location}${x.relayed ? " · relay" : ""}</span>
            ${x.state !== "playing" ? `<span class="np-state">${esc(x.state)}</span>` : ""}</div>
          <div class="np-prog"><span class="bar"><i style="width:${x.progress || 0}%"></i></span><small>${mediaTime(x.offset)} / ${mediaTime(x.duration)}</small></div>
        </div>
        <div class="np-side">
          <span class="np-dec ${dec}" title="${esc(why)}">${decText}</span>
          <small>${esc([x.quality && (x.out_quality && x.out_quality !== x.quality ? `${x.quality} → ${x.out_quality}` : x.quality), kbps(x.bandwidth)].filter(Boolean).join(" · "))}</small>
          ${why ? `<small class="np-why">${esc(why)}${x.throttled ? " · throttled" : x.speed ? ` · ${x.speed.toFixed(1)}×` : ""}</small>` : ""}
        </div>
      </div>`;
    }).join("") : `<div class="empty">Nobody is watching right now.</div>`;
  }
  async function loadPlex() {
    if (plexInstalled === false && !loadPlex.recheck) return;      // not installed: re-checked once a minute
    if (plexInstalled && (!plexVisible || document.hidden)) return;
    loadPlex.recheck = false;
    renderPlex(await getJSON(S.api.plex));
  }
  if (S.admin) {
    new IntersectionObserver((ents) => { plexVisible = ents.some((e) => e.isIntersecting); }).observe($("plexCard"));
    setInterval(() => { loadPlex.recheck = true; }, 60000);
  }

  /* ============================================================ apps */
  let statusMap = {}, updReady = false;
  const apps = S.pages.slice().sort((a, b) => a.pretty_name.localeCompare(b.pretty_name));

  const cardCache = new Map();
  function appCard(a) {
    let card = cardCache.get(a.name);
    if (card) return card;
    card = document.createElement("div");
    card.className = "app"; card.dataset.app = a.name;
    const name = a.url ? `<a class="app-name" href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.pretty_name)}</a>` : `<span class="app-name">${esc(a.pretty_name)}</span>`;
    card.innerHTML = `${iconHTML("app-icon", a)}<div style="min-width:0">${name}<span class="app-state"></span></div><div class="app-actions"></div>`;
    cardCache.set(a.name, card);
    return card;
  }
  function paintApp(card, a) {
    const st = statusMap[a.name], ctrl = a.systemd && st;
    const stEl = card.querySelector(".app-state"), act = card.querySelector(".app-actions");
    stEl.className = "app-state " + (!st ? "" : st.active ? "on" : "off");
    stEl.textContent = !st ? (a.systemd ? "Checking…" : "Web app") : st.active ? "Running" : "Stopped";
    const sig = ctrl ? `c${st.enabled ? 1 : 0}` : "-";
    if (act.dataset.sig === sig || act.contains(document.activeElement)) return;   // unchanged, or user is interacting
    act.dataset.sig = sig;
    act.innerHTML = ctrl ? `
      <button class="icon-btn" data-act="restart" title="Restart ${esc(a.pretty_name)}" aria-label="Restart ${esc(a.pretty_name)}">↻</button>
      <label class="switch" title="${st.enabled ? "Enabled at boot — click to stop & disable" : "Disabled — click to enable & start"}">
        <input type="checkbox" data-act="toggle" ${st.enabled ? "checked" : ""} aria-label="Enable ${esc(a.pretty_name)}"><i></i></label>` : "";
  }
  function renderApps() {
    const q = ($("svcSearch").value || "").toLowerCase();
    const list = apps.filter((a) => !q || a.pretty_name.toLowerCase().includes(q) || a.name.includes(q));
    const box = $("apps"), want = list.map(appCard);
    // only touch the DOM order when the visible set changed (filtering); otherwise just repaint states
    if (box.children.length !== want.length || want.some((c, i) => box.children[i] !== c)) {
      if (box.replaceChildren) box.replaceChildren(...want);
      else { box.textContent = ""; want.forEach((c) => box.appendChild(c)); }   // Safari < 14, old TV browsers
      if (!want.length) box.innerHTML = `<div class="empty">No matching applications</div>`;
    }
    list.forEach((a) => paintApp(appCard(a), a));
    const tracked = Object.values(statusMap);
    const up = tracked.filter((s) => s.active).length;
    $("svcSummary").textContent = (tracked.length ? `${up} of ${tracked.length} services running · ${apps.length} installed` : `${apps.length} installed`)
      + ($("svcSummary").dataset.upd || "");
    if (S.admin && updReady) paintUpdates();
    renderGlance();
  }

  /* Overview: every app as a small chip with its state; a click opens the app */
  const GL_WORD = { on: "Running", down: "Down", off: "Stopped", web: "Web app", "": "Checking" };
  function renderGlance() {
    const box = $("glance"); if (!box) return;
    let up = 0, down = 0, tracked = 0;
    const html = apps.map((a) => {
      const st = statusMap[a.name];
      const cls = !st ? (a.systemd ? "" : "web") : st.active ? "on" : st.enabled ? "down" : "off";
      if (st) { tracked++; up += st.active ? 1 : 0; down += cls === "down" ? 1 : 0; }
      const word = GL_WORD[cls], attrs = a.url ? `href="${esc(a.url)}" target="_blank" rel="noopener"` : "";
      const tag = a.url ? "a" : "span";
      return `<${tag} class="gl ${cls}" ${attrs} title="${esc(a.pretty_name)}: ${word}${cls === "down" ? " (enabled at boot, but not running)" : ""}">`
        + `${iconHTML("app-icon gl-ico", a)}<span class="gl-name">${esc(a.pretty_name)}</span><span class="gl-st ${cls}">${word}</span></${tag}>`;
    }).join("") || `<div class="empty">No apps installed yet</div>`;
    if (box.dataset.sig !== html) { box.dataset.sig = html; box.innerHTML = html; }
    $("glanceNote").textContent = tracked ? `${up} of ${tracked} services running${down ? ` · ${down} down` : ""} · ${apps.length} installed` : `${apps.length} installed`;
  }

  async function loadStatus() {
    try {
      const list = await getJSON(S.api.status);
      statusMap = {}; list.forEach((s) => (statusMap[s.name] = s));
    } catch (_) { /* keep previous */ }
    renderApps();
    sideDots();
  }

  async function service(app, fn) {
    const r = await fetch(S.api.service, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
      body: JSON.stringify({ application: app, function: fn, user: S.user }),
    });
    const txt = (await r.text()).trim();
    if (!r.ok || (txt !== "0" && txt !== "")) throw new Error(txt || r.status);
  }

  $("apps").addEventListener("click", async (e) => {
    const btn = e.target.closest('[data-act="restart"]'); if (!btn) return;
    const app = btn.closest(".app").dataset.app; btn.classList.add("spin"); btn.disabled = true;
    try { await service(app, "restart"); toast(`Restarted ${app}`); } catch (err) { toast(`Restart failed: ${err.message}`); }
    finally { btn.classList.remove("spin"); btn.disabled = false; }   // a restart doesn't change the card, so nothing repaints it
    setTimeout(loadStatus, 1500);
  });
  $("apps").addEventListener("change", async (e) => {
    const inp = e.target.closest('[data-act="toggle"]'); if (!inp) return;
    const app = inp.closest(".app").dataset.app, fn = inp.checked ? "enable" : "disable";
    try { await service(app, fn); toast(`${fn === "enable" ? "Enabled & started" : "Stopped & disabled"} ${app}`); }
    catch (err) { inp.checked = !inp.checked; toast(`Failed: ${err.message}`); }
    setTimeout(loadStatus, 1500);
  });
  $("svcSearch").addEventListener("input", renderApps);

  /* ============================================================ app updates
     The server checks every 6 hours (and on "Check now"); this shows the result on each app card.
     autobrr / Filebrowser / Plex are upgraded by swizzin as root, Sonarr / Radarr / Prowlarr by
     their own updater, qBittorrent only says a newer version exists. One upgrade at a time, always
     after a confirmation; "Update all" works down the list one by one. */
  const upd = { data: null, timer: null, queue: [], dlg: null, prevJobs: {} };
  const hist = { filter: "all", app: "", entries: [], expanded: null, back: null };
  const histOpen = () => page.cur === "updates" && !!$("histCard") && !$("histCard").hidden;
  updReady = true;
  const UPD_HOW = {
    autobrr: "The server runs swizzin's autobrr upgrade: it downloads the official release and restarts autobrr for each user (a few seconds). If autobrr doesn't come back up, the previous version is put back.",
    filebrowser: "The server runs swizzin's Filebrowser upgrade: it downloads the official release and restarts Filebrowser. If it doesn't come back up, the previous version is put back.",
    fbquantum: "The server runs swizzin's FileBrowser Quantum upgrade, which checks the new release, keeps the old one and rolls back if it doesn't start.",
    plex: "The server upgrades only the Plex Media Server package from Plex's own repository. Plex restarts, so anyone watching is interrupted for about a minute.",
    sonarr: "Sonarr installs the update with its own updater and restarts itself, usually within a minute.",
    radarr: "Radarr installs the update with its own updater and restarts itself, usually within a minute.",
    prowlarr: "Prowlarr installs the update with its own updater and restarts itself, usually within a minute.",
    lidarr: "Lidarr installs the update with its own updater and restarts itself, usually within a minute.",
    navidrome: "The server runs swizzin's Navidrome upgrade: it downloads the official release and restarts Navidrome. If it doesn't come back up, the previous version is put back.",
    netronome: "The server runs swizzin's Netronome upgrade: it downloads the official release and restarts Netronome for each user. If it doesn't come back up, the previous version is put back.",
    emby: "The server installs the new Emby Server package from Emby's official releases. Emby restarts, so anyone watching is interrupted for about a minute.",
    lounge: "The server updates The Lounge with swizzin's upgrade (yarn) and restarts it; IRC connections reconnect.",
    jellyfin: "The server upgrades only the Jellyfin packages from Jellyfin's own repository. Jellyfin restarts, so anyone watching is interrupted for about a minute.",
    ombi: "The server upgrades only the Ombi package from Ombi's own repository and restarts Ombi.",
  };
  const vtxt = (v) => (v ? (/^\d/.test(v) ? "v" + v : v) : "?");
  // 1.41.5.9522 → 1.41.6.9606 reads as v1.41.5 → v1.41.6 (build numbers only when they're the difference)
  const vpair = (a, b) => {
    const pa = String(a || "").split("."), pb = String(b || "").split(".");
    const cut = pa.length > 3 && pb.length > 3 && pa.slice(0, 3).join(".") !== pb.slice(0, 3).join(".");
    return cut ? [pa.slice(0, 3).join("."), pb.slice(0, 3).join(".")] : [a, b];
  };
  // release notes: plain text made a little friendlier (headings bold, bullets, `code`); escaped first
  const vshort = (v) => { const p = String(v || "").split("."); return p.length > 3 ? p.slice(0, 3).join(".") : v; };
  const notesHTML = (t) => esc(String(t || "").replace(/\n{3,}/g, "\n\n")).split("\n").map((l) => {
    const h = l.match(/^\s*#{1,6}\s+(.*)$/);
    if (h) return `<b class="nh">${h[1]}</b>`;
    return l.replace(/^(\s*)[-*]\s+/, "$1• ").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
  }).join("\n");
  const prettyApp2 = (n) => (apps.find((a) => a.name === n) || {}).pretty_name || n;
  const upgradable = (a) => a && a.available && a.action === "upgrade" && !(a.job && a.job.state === "running");
  const inUpdateAll = (a) => upgradable(a) && !a.major;     // major versions are confirmed one by one
  const RB_APPS = ["autobrr", "filebrowser", "fbquantum", "navidrome", "netronome", "plex", "jellyfin", "sonarr", "radarr", "prowlarr", "lidarr"];
  const hasF = (f) => !!(upd.data && (upd.data.features || []).includes(f));
  const canManage = (a) => !!(a && (a.can_hold || a.rollback) && a.action !== "notify");
  const moreBtn = (a, P) => canManage(a) ? `<button class="more" type="button" data-upd="manage" aria-label="Roll back, hold or history for ${P}" title="Roll back, hold, history">⋯</button>` : "";
  function updRow(name) {
    const a = upd.data && upd.data.apps[name];
    if (!a || (!a.installed && !a.latest && !a.job)) return null;
    const busy = upd.data.busy, j = a.job, P = esc(prettyApp2(name)), more = moreBtn(a, P);
    const [vi, vl] = vpair(a.installed, a.latest);
    const vers = `<span class="vi">${esc(vtxt(vi))}<span class="arrow">→</span></span><b>${esc(vtxt(vl))}</b>`;
    const notesBtn = (inner, title) => `<button class="uv" type="button" data-upd="notes" title="${esc(title)}">${inner}</button>`;
    const rb = j && j.kind === "rollback";
    if (j && j.state === "running") {
      const what = rb ? `Rolling back to <b>${esc(vtxt(vshort(a.rollback ? a.rollback.previous : "")))}</b>…` : `Updating to <b>${esc(vtxt(vpair(a.installed, a.latest)[1]))}</b>…`;
      return { cls: "run", html: `<span class="spin" aria-hidden="true"></span><span class="uv" role="status" title="${esc(j.message || "")}">${what}</span><button class="ghost" type="button" data-upd="log">Log</button><span class="bar" aria-hidden="true"><i></i></span>` };
    }
    if (j && j.state === "failed")
      return { cls: "fail", html: `<span class="dot"></span><span class="uv" title="${esc(j.message || "")}">${rb ? "Rollback failed" : "Update failed"}</span><button class="ghost" type="button" data-upd="log">Log</button>${!rb && upgradable(a) ? `<button class="go" type="button" data-upd="go" ${busy ? "disabled" : ""}>Retry</button>` : ""}` };
    if (j && j.state === "done" && rb)
      return { cls: "held", html: `<span class="pin" aria-hidden="true">↶</span><span class="uv" title="${esc(j.message || "")}">Rolled back to <b>${esc(vtxt(vshort(a.installed)))}</b> · held</span><button class="ghost" type="button" data-upd="log">Log</button>${more}` };
    if (j && j.state === "done")
      return { cls: "done", html: `<span class="dot"></span><span class="uv" title="${esc(vtxt(a.installed))}${j.finished ? " · " + esc(agoTs(j.finished)) : ""}">Updated to <b>${esc(vtxt(vshort(a.installed)))}</b></span><button class="ghost" type="button" data-upd="log">Log</button>${a.rollback ? `<button class="ghost" type="button" data-upd="rollback" ${busy ? "disabled" : ""} title="Go back to ${esc(vtxt(a.rollback.previous))}">Roll back</button>` : ""}` };
    if (!a.installed && a.error) return { cls: "err", html: `<span class="dot"></span><span class="uv" title="${esc(a.error)}">Couldn't check for updates</span>${more}` };
    if (a.held) {
      const newer = a.available ? `<span class="hn"> · ${esc(vtxt(vshort(a.latest)))} available</span>` : "";
      return { cls: "held", html: `<span class="pin" aria-hidden="true">📌</span><span class="uv" title="Held at ${esc(vtxt(a.held.version || a.installed))}${a.held.by ? " by " + esc(a.held.by) : ""}${a.held.since ? " · " + esc(agoTs(a.held.since)) : ""}${a.available ? " · " + esc(vtxt(a.latest)) + " available" : ""}">Held · <b>${esc(vtxt(vshort(a.held.version || a.installed)))}</b>${newer}</span><button class="ghost" type="button" data-upd="release" ${busy === name ? "disabled" : ""}>Release</button>${a.rollback ? more : ""}` };
    }
    if (a.hidden)
      return { cls: "ok", html: `<span class="dot"></span>${notesBtn(`<b>${esc(vtxt(vshort(a.installed)))}</b> · ${esc(vtxt(vshort(a.latest)))} hidden`, "You hid this update; it shows again when a newer version comes out")}` };
    if (!a.available) return { cls: "ok", html: `<span class="dot"></span><span class="uv"${a.error ? ` title="Last check failed: ${esc(a.error)}"` : ""}>Up to date · <b title="${esc(vtxt(a.installed))}">${esc(vtxt(vshort(a.installed)))}</b></span>${more}` };
    if (a.action === "notify")
      return { cls: "avail", html: `<span class="dot"></span>${notesBtn(`${vers} available`, `Torrent apps are updated by you, not from the panel`)}` };
    if (a.action === "needs-update")
      return { cls: "avail", html: `<span class="dot"></span>${notesBtn(vers, "Run box update on the server once to enable upgrades from the panel")}` };
    if (a.action === "blocked")
      return { cls: "avail", html: `<span class="dot"></span>${notesBtn(vers, `Install this update from ${P} itself`)}${more}` };
    return { cls: "avail" + (a.major ? " major" : ""), html: `<span class="dot"></span>${notesBtn(vers + `<span class="vn"> available</span>`, `${vtxt(a.installed)} → ${vtxt(a.latest)}${a.major ? " · new major version" : ""} · release notes`)}<button class="go" type="button" data-upd="go" ${busy ? `disabled title="${esc(prettyApp2(busy))} is updating"` : ""} aria-label="Update ${P} to ${esc(vtxt(a.latest))}">Update</button>${more}` };
  }
  // narrow cards: "v1.41.5 → v1.41.6" becomes "v1.41.6 available" rather than being cut off
  function fitUpdRows() {
    // step 1 drops the old version ("v4.0.20 →"), step 2 the words after the new one ("available")
    const over = (uv) => { const r = document.createRange(); r.selectNodeContents(uv);   // buttons don't report scrollWidth
      return r.getBoundingClientRect().width > uv.getBoundingClientRect().width + 1; };
    document.querySelectorAll("#apps .upd .uv, #updList .upd .uv").forEach((uv) => {
      const row = uv.closest(".upd");
      row.classList.remove("tight", "tighter");
      if (!uv.querySelector(".vi, .vn, .hn")) return;
      if (uv.querySelector(".vi") && over(uv)) row.classList.add("tight");
      if (uv.querySelector(".vn, .hn") && over(uv)) row.classList.add("tighter");
    });
  }
  if (window.ResizeObserver) {
    let fitT;
    const ro = new ResizeObserver(() => { clearTimeout(fitT); fitT = setTimeout(fitUpdRows, 80); });
    ro.observe($("apps")); if ($("updList")) ro.observe($("updList"));
  }
  // "x min ago" from a unix time (the other ago() above takes an age in seconds)
  function agoTs(t) {
    const m = Math.max(0, Math.round((Date.now() / 1000 - t) / 60));
    return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
  }
  function paintUpdates() {
    if (!upd.data) return;
    apps.forEach((a) => {
      const card = cardCache.get(a.name); if (!card) return;
      const r = updRow(a.name);
      let el = card.querySelector(".upd");
      if (!r) { if (el) el.remove(); card.classList.remove("has-upd"); return; }
      if (!el) { el = document.createElement("div"); card.appendChild(el); card.classList.add("has-upd"); }
      const sig = r.cls + "|" + r.html;
      if (el.dataset.sig === sig) return;
      const had = el.contains(document.activeElement);
      el.dataset.sig = sig; el.className = "upd " + r.cls; el.innerHTML = r.html;
      if (had) { const f = el.querySelector("button"); if (f) f.focus({ preventScroll: true }); }   // keyboard users keep their place
    });
    fitUpdRows();
    const d = upd.data, list = Object.entries(d.apps);
    const avail = list.filter(([, a]) => a.available && !a.held && !a.hidden).length;
    const ready = list.filter(([, a]) => inUpdateAll(a)).map(([n]) => n);
    $("updHead").hidden = !list.length && !d.supported;
    $("updPill").hidden = !avail; $("updPill").textContent = `${avail} update${avail === 1 ? "" : "s"}`;
    $("histCard").hidden = !hasF("history");
    updCounts(avail);
    $("updNote").textContent = !d.supported && !list.length ? "Run box update on the server to enable update checks"
      : d.checking ? "Checking every app now…" : d.checked ? `Checked ${agoTs(d.checked)} · the server checks every 6 hours` : "Not checked yet";
    const chk = $("updCheck");
    chk.disabled = d.checking || !d.supported; chk.textContent = d.checking ? "Checking…" : "Check now";
    chk.title = !d.supported ? "Run box update on the server to enable update checks" : d.cooldown && !d.checking ? `Checked recently; available again in ${Math.ceil(d.cooldown / 60)} min` : "Check every app for updates now";
    const all = $("updAll");
    all.hidden = ready.length < 2 && !upd.queue.length;
    all.disabled = !!d.busy || !!upd.queue.length;
    all.textContent = upd.queue.length ? `Updating… (${upd.queue.length} left)` : `Update all (${ready.length})`;
    const sum = $("svcSummary"), extra = d.checked ? ` · updates checked ${agoTs(d.checked)}` : "";
    sum.dataset.upd = extra;
    sum.textContent = sum.textContent.replace(/ · updates checked .*$/, "") + extra;
    renderUpdList();
    renderInventory();
  }
  // how many updates wait: the top bar's Updates button, the sidebar and the Applications card
  function updCounts(n) {
    const t = $("topUpdN"); t.hidden = !n; t.textContent = n;
    $("topUpd").setAttribute("aria-label", n ? `Updates: ${n} waiting` : "Updates");
    const link = navLinks.find((a) => a.dataset.sec === "updates");
    if (link) sideCount(link, n, n ? `${n} update${n === 1 ? "" : "s"} waiting` : "", "");
    const a = $("appsUpd"); a.hidden = !n; a.textContent = `${n} update${n === 1 ? "" : "s"} →`;
  }
  // the Updates page: what waits, what's held, what's up to date; the same rows (and buttons) as the app cards
  function renderUpdList() {
    const box = $("updList"); if (!box || !upd.data) return;
    const groups = { wait: [], held: [], ok: [] };
    Object.keys(upd.data.apps).sort((x, y) => prettyApp2(x).localeCompare(prettyApp2(y))).forEach((n) => {
      const r = updRow(n); if (!r) return;
      groups[r.cls === "held" ? "held" : r.cls === "ok" ? "ok" : "wait"].push([n, r]);
    });
    const row = ([n, r]) => {
      const p = apps.find((a) => a.name === n) || { name: n, pretty_name: prettyApp2(n), img: n };
      return `<div class="ul-row" data-app="${esc(n)}">${iconHTML("app-icon ul-ico", p)}<span class="ul-name">${esc(prettyApp2(n))}</span><div class="upd ${r.cls}">${r.html}</div></div>`;
    };
    const head = (t, note) => `<div class="sub-head"><span>${t}</span><span class="muted">${note}</span></div>`;
    const d = upd.data;
    let html = groups.wait.length ? head("Waiting", `${groups.wait.length}`) + `<div class="ul-list">${groups.wait.map(row).join("")}</div>`
      : `<p class="ul-empty">${!d.supported && !Object.keys(d.apps).length ? "Update checks start once the server has run <code>box update</code>." : d.checked ? "Every app is up to date." : "No update check yet: the server checks every 6 hours, or press Check now."}</p>`;
    if (groups.held.length) html += head("Held", "kept at their version until you release them") + `<div class="ul-list">${groups.held.map(row).join("")}</div>`;
    if (groups.ok.length) html += head("Up to date", `${groups.ok.length}`) + `<div class="ul-list">${groups.ok.map(row).join("")}</div>`;
    if (box.dataset.sig === html) return;
    const f = box.contains(document.activeElement) && document.activeElement.closest("[data-app]");
    const key = f && [f.dataset.app, document.activeElement.dataset.upd];
    box.dataset.sig = html; box.innerHTML = html;
    if (key) { const again = box.querySelector(`[data-app="${CSS.escape(key[0])}"] [data-upd="${CSS.escape(key[1] || "")}"]`) || box.querySelector(`[data-app="${CSS.escape(key[0])}"] button`); if (again) again.focus({ preventScroll: true }); }
    fitUpdRows();
  }
  function noteJobChanges() {
    Object.entries(upd.data.apps).forEach(([n, a]) => {
      const st = a.job && a.job.state, was = upd.prevJobs[n];
      const rbk = a.job && a.job.kind === "rollback";
      if (was === "running" && st === "done") toast(rbk ? `${prettyApp2(n)} rolled back and held` : `${prettyApp2(n)} updated to ${vtxt(a.installed)}`);
      if (was === "running" && st === "failed") toast(`${prettyApp2(n)} ${rbk ? "rollback" : "update"} failed`);
      if (was === "running" && st !== "running" && histOpen()) loadHistory();
      upd.prevJobs[n] = st;
    });
  }
  async function loadUpdates() {
    clearTimeout(upd.timer);
    try {
      upd.data = await getJSON(S.api.updates);
      noteJobChanges(); paintUpdates();
      if (!upd.data.busy && upd.queue.length) nextInQueue();
    } catch (e) { console.warn(e); }
    const fast = upd.data && (upd.data.busy || upd.data.checking || upd.queue.length);
    upd.timer = setTimeout(loadUpdates, fast ? 3000 : document.hidden ? 300000 : 60000);
  }
  async function updPost(body) {
    const r = await fetch(S.api.updates, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify(body),
    });
    if (r.status === 401) { location.reload(); throw new Error("auth"); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || r.status);
    return d;
  }
  async function startUpgrade(name, major) {
    try {
      const d = await updPost({ action: "upgrade", app: name, major: !!major });
      upd.data = d; if (d.ok) upd.prevJobs[name] = "running";
      toast(d.ok ? `Updating ${prettyApp2(name)}…` : d.message);
      if (!d.ok) upd.queue = [];
      paintUpdates();
    } catch (e) { toast(`Couldn't start the update: ${e.message}`); upd.queue = []; }
    loadUpdates();
  }
  function nextInQueue() {
    while (upd.queue.length) {
      const n = upd.queue.shift(), a = upd.data.apps[n];
      if (inUpdateAll(a)) { startUpgrade(n); return; }
    }
    paintUpdates();
  }
  // small action buttons inside the dialog (Hold / Release / History / Hide)
  function dlgActs(list) {
    const box = $("updActs"); box.textContent = "";
    list.forEach(([label, act, title]) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "ghost"; b.textContent = label; b.dataset.dact = act;
      if (title) b.title = title;
      box.appendChild(b);
    });
  }
  const whenTs = (t) => {
    if (!t) return "";
    const d = new Date(t * 1000), n = new Date(), y = new Date(n); y.setDate(n.getDate() - 1);
    const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (d.toDateString() === n.toDateString()) return `Today ${hm}`;
    if (d.toDateString() === y.toDateString()) return `Yesterday ${hm}`;
    const opt = { day: "numeric", month: "short" };
    if (d.getFullYear() !== n.getFullYear()) opt.year = "numeric";
    return `${d.toLocaleDateString([], opt)} ${hm}`;
  };
  function openUpd(mode, name, extra) {
    const a = upd.data && upd.data.apps[name], dlg = $("updDlg"), P = prettyApp2(name);
    if (!a && mode !== "all" && mode !== "hlog") return;
    const go = $("updGo"), link = $("updLink"), notes = $("updNotes");
    const ba = document.activeElement, bRow = ba && ba.closest && ba.closest("[data-app]");
    upd.dlg = { mode, name, back: ba, backKey: bRow && ba.dataset.upd ? [bRow.closest("#updList") ? "#updList" : "#apps", bRow.dataset.app, ba.dataset.upd] : null };
    notes.classList.toggle("log", mode === "log" || mode === "hlog"); notes.textContent = "";
    link.hidden = true; go.hidden = false; go.disabled = !!(upd.data && upd.data.busy);
    $("updCancel").textContent = "Cancel";
    dlgActs([]);
    if (mode === "all") {
      const ready = Object.entries(upd.data.apps).filter(([, x]) => inUpdateAll(x));
      $("updTitle").textContent = `Update ${ready.length} apps?`;
      $("updWhat").textContent = "They're updated one after another, each with its own backup and check. Keep this page open until the list is done; an update that's already running always finishes. Held apps are left alone.";
      notes.textContent = ready.map(([n, x]) => `${prettyApp2(n)}  ${vtxt(x.installed)} → ${vtxt(x.latest)}`).join("\n");
      go.textContent = "Update all";
    } else if (mode === "log" || mode === "hlog") {
      const e = extra || {};
      $("updTitle").textContent = mode === "hlog" ? `${P} · ${histLabel(e)[0].toLowerCase()} log` : `${P} · ${a.job && a.job.kind === "rollback" ? "rollback" : "update"} log`;
      $("updWhat").textContent = mode === "hlog" ? [whenTs(e.finished), e.message].filter(Boolean).join(" · ") : a.job && a.job.message ? a.job.message : "";
      notes.textContent = "Loading…"; go.hidden = true; $("updCancel").textContent = "Close";
      const url = mode === "hlog" ? S.api.updates + "?hlog=" + encodeURIComponent(e.id) : S.api.updates + "?log=" + encodeURIComponent(name);
      const tok = upd.dlg;   // a log that arrives after this dialog closed or changed is dropped
      getJSON(url)
        .then((d) => { if (upd.dlg === tok) { notes.textContent = d.log || "No log was kept."; notes.scrollTop = notes.scrollHeight; } })
        .catch(() => { if (upd.dlg === tok) notes.textContent = "Couldn't load the log."; });
    } else if (mode === "manage") {
      const prev = a.rollback && a.rollback.previous;
      $("updTitle").textContent = `${P} ${vtxt(vshort(a.installed))}`;
      const lines = [];
      if (a.held) lines.push(`Held at ${vtxt(a.held.version || a.installed)}${a.held.by ? ` by ${a.held.by}` : ""}${a.held.since ? `, ${agoTs(a.held.since)}` : ""}. Its updates aren't offered and Update all skips it.`);
      if (prev) lines.push(`Roll back puts back ${P} ${vtxt(prev)} and its data exactly as they were before the last update${a.rollback.at ? ` (${whenTs(a.rollback.at)})` : ""}. Anything changed in ${P} since then is lost, and ${P} is held at ${vtxt(prev)} afterwards so it doesn't update straight back.`);
      else lines.push(`There's no earlier version to go back to. One is kept after each update made from the panel${a.action === "upgrade" || a.action === "held" ? "" : " (this app can't be rolled back here)"}.`);
      if (!a.held && a.can_hold) lines.push(`Hold keeps ${P} at ${vtxt(a.installed)}: the panel stops offering its updates${["plex", "jellyfin", "ombi", "emby"].includes(name) ? " and apt won't upgrade it either" : ""}.`);
      $("updWhat").textContent = lines.join(" ");
      const acts = [];
      if (hasF("history")) acts.push(["History", "history", `Everything that happened to ${P}`]);
      if (a.can_hold) acts.push(a.held ? ["Release", "release", "Offer its updates again"] : ["Hold", "hold", `Keep ${P} at this version`]);
      dlgActs(acts);
      go.hidden = !prev; go.textContent = prev ? `Roll back to ${vtxt(vshort(prev))}` : ""; $("updCancel").textContent = "Close";
      upd.dlg.go = "rollback";
    } else if (mode === "rollback") {
      const prev = a.rollback && a.rollback.previous;
      if (!prev) return;
      $("updTitle").textContent = `Roll ${P} back to ${vtxt(vshort(prev))}?`;
      $("updWhat").textContent = `This puts back ${P} ${vtxt(prev)} and its data exactly as they were before the update${a.rollback.at ? ` (${whenTs(a.rollback.at)})` : ""}. `
        + `Anything changed in ${P} since then (settings, history, new items) is lost. ${P} restarts, and is held at ${vtxt(vshort(prev))} afterwards so it doesn't update straight back; release it any time. `
        + `A copy of the current version is taken first, so if ${P} doesn't start, it's put back.`;
      go.textContent = "Roll back"; upd.dlg.go = "rollback";
    } else {
      const can = upgradable(a);
      $("updTitle").textContent = can ? `Update ${P} to ${vtxt(a.latest)}?` : `${P} ${vtxt(a.latest)}`;
      const keeps = can && hasF("rollback") && RB_APPS.includes(name) ? " A copy of the current version and its data is kept, so you can roll back afterwards." : "";
      $("updWhat").textContent = can ? (UPD_HOW[name] || "") + keeps : a.action === "notify"
        ? `You're on ${vtxt(a.installed)}. Torrent apps are updated by you (for example with box upgrade over SSH, at a quiet moment), not from the panel.`
        : a.action === "needs-update" ? "Run box update on the server once to enable upgrades from the panel."
        : a.action === "held" ? `${P} is held at ${vtxt(a.held && a.held.version || a.installed)}. Release it to install this update.`
        : a.action === "blocked" ? `${P} says its built-in updater can't install this one; update it from ${P} itself.` : "";
      if (a.notes) notes.innerHTML = notesHTML(a.notes);
      else notes.textContent = a.url ? "" : "No release notes were published with this version.";
      go.hidden = !can; go.textContent = "Update now"; $("updCancel").textContent = can ? "Cancel" : "Close";
      if (a.action === "notify" && a.available) dlgActs([a.hidden ? ["Show again", "unhide", "Show this update on the card again"] : ["Hide this update", "hide", "Stop showing it until a newer version comes out"]]);
      if (can && a.major) {
        const from = String(a.installed || "").split(".")[0], to = String(a.latest || "").split(".")[0];
        $("updTitle").textContent = `Install ${P} ${vtxt(a.latest)}? (major version)`;
        $("updWhat").textContent = `This moves ${P} from version ${from} to version ${to}. Major versions can change settings, `
          + `drop older systems or need other apps updated too, so ${P} won't install it unless you confirm. `
          + `Read the notes first; ${P} keeps its own backup and restarts itself.`;
        go.textContent = "Install major update";
        upd.dlg.major = true;
      }
    }
    if (mode !== "all" && mode !== "hlog" && mode !== "manage" && mode !== "rollback" && a && a.url) { link.href = a.url; link.hidden = false; }
    dlg.hidden = false;
    (go.hidden ? $("updCancel") : go).focus();
  }
  async function updAction(action, name) {
    try {
      const d = await updPost({ action, app: name });
      upd.data = d;
      if (d.ok && action === "rollback") upd.prevJobs[name] = "running";
      toast(d.message || (d.ok ? "Done" : "Didn't work"));
      paintUpdates();
      if (histOpen()) loadHistory();
    } catch (e) { toast(`Couldn't do that: ${e.message}`); }
    loadUpdates();
  }
  /* ---------------------------------------------------------- update history (the History button)
     Every update, rollback, hold and change made outside the panel, newest first, from the server's
     own record. Shown in place of the app grid; a row opens to say who, how long, why, and its log. */
  function histLabel(e) {
    const r = e.result, act = e.action;
    if (act === "rollback") return r === "done" ? ["Rolled back", "held"] : ["Rollback failed", "bad"];
    if (act === "hold") return ["Held", "held"];
    if (act === "release") return ["Released", "info"];
    if (act === "detected") return [e.message && /Changed/.test(e.message) ? "Changed outside the panel" : "Updated outside the panel", "info"];
    if (r === "done") return ["Updated", "ok"];
    if (r === "restored") return ["Failed · restored", "bad"];
    if (r === "unchanged") return ["Not installed", "warn"];
    return ["Failed", "bad"];
  }
  function histVers(e) {
    const f = e.from ? vtxt(vshort(e.from)) : "", t = e.to ? vtxt(vshort(e.to)) : "";
    if (e.action === "hold" || e.action === "release") return t ? `at ${t}` : "";
    if (f && t && f !== t) return `${f} → ${t}`;
    return t || f;
  }
  function renderHistory() {
    const list = $("uhList"); if (!list) return;
    const shown = hist.entries.filter((e) => (!hist.app || e.app === hist.app) && (hist.filter !== "failed" || ["failed", "restored"].includes(e.result) || (e.action === "rollback" && e.result !== "done")));
    $("uhNote").textContent = hist.entries.length ? `${shown.length} of ${hist.entries.length} · last 200 kept` : "";
    if (!shown.length) {
      list.innerHTML = `<p class="uh-empty">${hist.entries.length ? "Nothing matches." : "No updates yet. Updates, rollbacks and holds from the panel show up here, and so do updates made some other way."}</p>`;
      return;
    }
    list.innerHTML = shown.map((e) => {
      const [label, cls] = histLabel(e), open = hist.expanded === e.id;
      const dur = e.finished && e.started && ["upgrade", "rollback"].includes(e.action) && e.finished - e.started >= 1
        ? ` · ${e.finished - e.started < 60 ? `${e.finished - e.started} s` : `${Math.floor((e.finished - e.started) / 60)} min ${(e.finished - e.started) % 60} s`}` : "";
      const how = e.action === "detected" ? "Found by the update check (box, apt or the app itself)" : `${e.by ? `By ${esc(e.by)}` : "From the panel"}`;
      return `<div class="uh-row${open ? " open" : ""}" role="listitem"><button class="uh-main" type="button" data-hid="${esc(e.id)}" aria-expanded="${open}">`
        + `<span class="uh-app">${esc(prettyApp2(e.app))}</span><span class="uh-v">${esc(histVers(e))}</span>`
        + `<span class="uh-when">${esc(whenTs(e.finished || e.started))}${esc(dur)}</span><span class="hp ${cls}">${esc(label)}</span></button>`
        + (open ? `<div class="uh-det"><p>${how}${e.message ? ` · ${esc(e.message)}` : ""}</p>${e.log ? `<button class="ghost" type="button" data-hlog="${esc(e.id)}">Log</button>` : ""}</div>` : "")
        + `</div>`;
    }).join("");
  }
  async function loadHistory() {
    try {
      const d = await getJSON(S.api.updates + "?history=1");
      hist.entries = Array.isArray(d.entries) ? d.entries : [];
      const sel = $("uhApp"), keep = hist.app;
      const names = [...new Set(hist.entries.map((e) => e.app))].sort((x, y) => prettyApp2(x).localeCompare(prettyApp2(y)));
      if (keep && !names.includes(keep)) names.unshift(keep);
      sel.innerHTML = `<option value="">All apps</option>` + names.map((n) => `<option value="${esc(n)}">${esc(prettyApp2(n))}</option>`).join("");
      sel.value = keep;
      renderHistory();
    } catch (e) { $("uhList").innerHTML = `<p class="uh-empty">Couldn't load the history (${esc(e.message)}).</p>`; }
  }
  // the History action in an app's ⋯ dialog: the Updates page, scrolled to the history of that app
  function showHistory(app) {
    if (!$("histCard")) return;
    hist.app = app || "";
    go("updates", { target: $("histCard") });
    loadHistory();
  }
  if (S.admin && S.api.updates && $("updHistory")) {
    $("updHistory").addEventListener("click", (e) => {
      const f = e.target.closest("[data-uhf]");
      if (f) {
        hist.filter = f.dataset.uhf;
        $("updHistory").querySelectorAll("[data-uhf]").forEach((x) => { x.classList.toggle("on", x === f); x.setAttribute("aria-pressed", String(x === f)); });
        renderHistory(); return;
      }
      const l = e.target.closest("[data-hlog]");
      if (l) { const en = hist.entries.find((x) => x.id === l.dataset.hlog); if (en) openUpd("hlog", en.app, en); return; }
      const m = e.target.closest("[data-hid]");
      if (m) { hist.expanded = hist.expanded === m.dataset.hid ? null : m.dataset.hid; renderHistory(); const again = $("uhList").querySelector(`[data-hid="${CSS.escape(m.dataset.hid)}"]`); if (again) again.focus(); }
    });
    $("uhApp").addEventListener("change", (e) => { hist.app = e.target.value; renderHistory(); });
  }
  function closeUpd() {
    const dlg = $("updDlg"); if (dlg.hidden) return;
    dlg.hidden = true;
    const back = upd.dlg && upd.dlg.back, key = upd.dlg && upd.dlg.backKey; upd.dlg = null;
    if (back && back.isConnected) back.focus();
    else if (key) { const f = document.querySelector(`${key[0]} [data-app="${CSS.escape(key[1])}"] [data-upd="${CSS.escape(key[2])}"]`); if (f) f.focus(); }
  }
  if (S.admin && S.api.updates) {
    // update rows on the app cards and on the Updates page: one set of actions and one dialog for both
    const onUpdClick = (e) => {
      const b = e.target.closest("[data-upd]"); if (!b) return;
      const name = b.closest("[data-app]").dataset.app, act = b.dataset.upd;
      if (act === "release") { updAction("release", name); return; }
      openUpd({ log: "log", manage: "manage", rollback: "rollback" }[act] || "notes", name);
    };
    $("apps").addEventListener("click", onUpdClick);
    $("updList").addEventListener("click", onUpdClick);
    $("updActs").addEventListener("click", (e) => {
      const b = e.target.closest("[data-dact]"); if (!b || !upd.dlg) return;
      const name = upd.dlg.name, act = b.dataset.dact;
      closeUpd();
      if (act === "history") { showHistory(name); return; }
      updAction(act, name);
    });
    $("updCheck").addEventListener("click", async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = "Checking…";
      try { const d = await updPost({ action: "check" }); upd.data = d; if (!d.ok) toast(d.message); paintUpdates(); }
      catch (err) { toast(`Couldn't start the check: ${err.message}`); }
      loadUpdates();
    });
    $("updAll").addEventListener("click", () => openUpd("all"));
    $("updGo").addEventListener("click", () => {
      const st = upd.dlg; if (!st) return;
      closeUpd();
      if (st.go === "rollback") {
        if (st.mode === "manage") openUpd("rollback", st.name);     // always the full warning first
        else updAction("rollback", st.name);
        return;
      }
      if (st.mode === "all") {
        upd.queue = Object.entries(upd.data.apps).filter(([, x]) => inUpdateAll(x)).map(([n]) => n);
        nextInQueue();
      } else startUpgrade(st.name, st.major);
    });
    $("updCancel").addEventListener("click", closeUpd);
    $("updDlg").addEventListener("click", (e) => { if (e.target === e.currentTarget) closeUpd(); });
    $("updDlg").addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeUpd(); return; }
      if (e.key !== "Tab") return;                       // keep focus inside the dialog
      const f = [...$("updDlg").querySelectorAll("button:not([hidden]):not(:disabled), a:not([hidden]), pre")];
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) loadUpdates(); });
  }

  /* ============================================================ server health (Overview)
     The score, the areas and the list come from /api/health (core/health.py has the rules); this draws them.
     Every state has a word as well as a colour. */
  const H_STATE = { ok: ["good", "OK"], warn: ["warn", "Watch"], crit: ["crit", "Problem"], unknown: ["", "No data"] };
  const H_LEVEL = { crit: ["✕", "Problem"], warn: ["!", "Watch"], info: ["i", "Note"] };
  const AREA_SEC = { cpu: "performance", memory: "performance", drives: "storage", raid: "storage", space: "storage",
    temps: "thermals", services: "services", fail2ban: "security" };
  const health = { data: null, fresh: false };
  const every_ = (sec) => (sec < 3600 ? `${sec / 60} min` : `${+(sec / 3600).toFixed(1)} h`);
  // a count next to a sidebar page (and a dot on its icon when the sidebar is narrow)
  function sideCount(link, n, label, level) {
    const c = link.querySelector(".side-count"), dot = link.querySelector(".side-badge"); if (!c) return;
    c.hidden = dot.hidden = !n; c.textContent = n || "";
    c.className = "side-count" + (level ? " " + level : ""); dot.className = "side-badge" + (level ? " " + level : "");
    link.title = secName(link.dataset.sec) + (n ? ` · ${label}` : "");
    link.setAttribute("aria-label", secName(link.dataset.sec) + (n ? `, ${label}` : ""));
  }
  async function loadHealth() {
    if (!S.admin || !S.api.health) return;
    const fresh = health.fresh; health.fresh = false;
    health.data = await getJSON(S.api.health + (fresh ? "?fresh=1" : ""));
    renderHealth(health.data);
  }
  function renderHealth(h) {
    const all = h.areas || [], items = h.attention || [], known = all.some((a) => a.state !== "unknown");
    const lv = h.state === "crit" ? "crit" : h.state === "warn" ? "warn" : "good";
    tween($("healthScore"), known ? h.score : null);
    const arc = $("healthArc");
    arc.style.strokeDashoffset = CIRC * (1 - (known ? h.score : 0) / 100);
    arc.style.stroke = levelColor(lv); arc.style.filter = `drop-shadow(0 0 6px ${levelColor(lv)}88)`;
    const badge = $("healthBadge");
    badge.className = "badge " + (known ? lv : ""); badge.textContent = !known ? "" : lv === "good" ? "Healthy" : lv === "warn" ? "Needs a look" : "Needs attention";
    const n = { crit: 0, warn: 0, info: 0 };
    items.forEach((i) => { n[i.level] = (n[i.level] || 0) + 1; });
    $("healthNote").textContent = `Checked ${agoTs(h.t)} · ${all.filter((a) => a.state !== "unknown").length} of ${all.length} areas reporting`;
    const bad = all.filter((a) => a.state === "crit"), watch = all.filter((a) => a.state === "warn");
    const names = (l) => l.map((a) => a.name.toLowerCase()).join(", ");
    $("healthSum").textContent = !known ? "The panel can't read this server's health yet."
      : bad.length ? `Problem with ${names(bad)}${watch.length ? `; keep an eye on ${names(watch)}` : ""}.`
      : watch.length ? `Keep an eye on ${names(watch)}. Everything else is fine.`
      : "Everything the panel can see is fine.";
    $("healthAreas").innerHTML = all.map((a) => {
      const [cls, word] = H_STATE[a.state] || H_STATE.unknown, sec = AREA_SEC[a.id];
      return `<li><a class="ha" href="#/${sec}" title="${esc(a.name)}: ${esc(word)} · ${esc(a.text)} (opens ${esc(secName(sec))})">`
        + `<span class="ha-dot ${cls}" aria-hidden="true"></span><span class="ha-name">${esc(a.name)}</span><span class="ha-text">${esc(a.text)}</span>`
        + `<span class="ha-state ${cls}">${word}</span></a></li>`;
    }).join("");
    // needs attention: worst first, each with the page that has the details
    $("attnNote").textContent = !items.length ? "Nothing needs a look right now"
      : [n.crit && `${n.crit} problem${n.crit > 1 ? "s" : ""}`, n.warn && `${n.warn} to watch`, n.info && `${n.info} note${n.info > 1 ? "s" : ""}`].filter(Boolean).join(" · ");
    const list = $("attnList"), html = items.length ? items.map((i) => {
      const [ico, word] = H_LEVEL[i.level] || H_LEVEL.info;
      return `<li class="at ${esc(i.level)}"><span class="at-ico" aria-hidden="true">${ico}</span>`
        + `<div class="at-main"><b><span class="sr">${word}: </span>${esc(i.title)}</b><p>${esc(i.detail)}</p></div>`
        + `<a class="pill pop-mini at-go" href="#/${esc(i.section)}" aria-label="Open ${esc(secName(i.section))}">${esc(secName(i.section))} →</a></li>`;
    }).join("") : `<li class="at-none"><span class="at-ok" aria-hidden="true">✓</span><span>Everything the panel checks looks fine: drives, arrays, space, temperatures, memory, services and its data sources.</span></li>`;
    if (list.dataset.sig !== html) { list.dataset.sig = html; list.innerHTML = html; }
    renderSources(h.sources || []);
    const ov = navLinks.find((a) => a.dataset.sec === "overview");
    if (ov) sideCount(ov, n.crit + n.warn, `${n.crit + n.warn} need${n.crit + n.warn === 1 ? "s" : ""} attention`, n.crit ? "crit" : "warn");
    if (page.cur === "system") buildDiag();
  }
  const SRC_WORD = { ok: "", warn: "late", crit: "stopped", unknown: "no data yet" };
  function renderSources(list) {
    const late = list.filter((x) => x.state === "warn" || x.state === "crit").length;
    $("srcNote").textContent = !list.length ? "None installed yet" : late ? `${late} of ${list.length} late: their cards show older numbers` : `All ${list.length} up to date`;
    const html = list.length ? list.map((x) => {
      const [cls] = H_STATE[x.state] || H_STATE.unknown, word = SRC_WORD[x.state];
      return `<li class="src" title="${esc(x.name)} · ${esc(x.unit)}${word ? " · " + esc(word) : ""}"><span class="ha-dot ${cls}" aria-hidden="true"></span>`
        + `<span class="src-name">${esc(x.name)}</span><span class="src-age ${cls}">${x.age_s == null ? "no data yet" : esc(ago(x.age_s))}${word && x.age_s != null ? ` · ${word}` : ""}</span>`
        + `<span class="src-every">every ${esc(every_(x.every_s))}</span></li>`;
    }).join("") : `<li class="empty">The panel's background collectors aren't installed: run <code>box update</code> on the server.</li>`;
    const box = $("srcList");
    if (box.dataset.sig !== html) { box.dataset.sig = html; box.innerHTML = html; }
  }

  /* ------------------------------------------------------------ diagnostics
     A plain-text summary to paste into a support request: versions, health, what needs attention, the data
     sources and the specifications. IP addresses and user names are taken out; the host name stays. */
  const pad = (t, n) => (t + " ".repeat(n)).slice(0, Math.max(n, t.length));
  function scrubDiag(t) {
    t = t.replace(/\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g, "[IPv4]")
      // full (8 groups) or shortened with "::"; never a clock time like 14:32:05 (no lookbehind: older Safari)
      .replace(/(^|[\s(=,;[])((?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?)(?=$|[\s\]),;/%])/gim, "$1[IPv6]")
      .replace(/\/home\/[^/\s)]+/g, "/home/[user]");
    if (S.user && S.user.length > 1) t = t.replace(new RegExp(`\\b${S.user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), "[user]");
    return t;
  }
  function diagText() {
    const L = [], h = health.data, d = specsData || {}, v = d.versions || {};
    const host = hostName || d.hostname || $("host").textContent;
    L.push(`swizzin panel diagnostics · ${host} · ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`);
    if (d.versions) L.push(`Panel ${verText(v.panel) || "unknown"} · swizzin ${verText(v.swizzin) || "unknown"} · Python ${v.python || "?"}`);
    if (sys) L.push(`${sys.os} · kernel ${sys.kernel} ${sys.arch || ""}`.trim() + (lastLive ? ` · up ${dur(lastLive.uptime)}` : ""));
    L.push("");
    if (h) {
      L.push(`Health ${h.score}/100`);
      (h.areas || []).forEach((a) => L.push(`  ${pad(a.name, 13)} ${pad((H_STATE[a.state] || H_STATE.unknown)[1], 8)} ${a.text}`));
      L.push("", "Needs attention");
      if (!(h.attention || []).length) L.push("  nothing");
      (h.attention || []).forEach((i) => L.push(`  [${i.level}] ${i.title}. ${i.detail}`));
      L.push("", "Data sources");
      if (!(h.sources || []).length) L.push("  none installed");
      (h.sources || []).forEach((x) => L.push(`  ${pad(x.name, 16)} ${pad(x.age_s == null ? "no data yet" : ago(x.age_s), 12)} every ${every_(x.every_s)}${x.state !== "ok" ? " · " + (SRC_WORD[x.state] || x.state) : ""}`));
    } else L.push("Health: not loaded yet");
    L.push("", "Specifications");
    if (specsText) specsText.split("\n").forEach((l) => L.push("  " + l));
    else L.push("  not loaded yet");
    // the host name is kept even when it contains the user name
    return L.join("\n").split(host).map(scrubDiag).join(host);
  }
  function buildDiag() { const pre = $("diagText"); if (pre) pre.textContent = diagText(); }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (_) { /* plain http: the old way below */ }
    const ta = document.createElement("textarea");
    ta.value = t; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
    ta.remove();
    return ok;
  }
  async function copyDiag() {
    const t = diagText(); buildDiag();
    toast(await copyText(t) ? "Diagnostics copied: no IP addresses or user names" : "Couldn't copy: select the text on the System page instead");
  }
  // Refresh: every card's loader runs now instead of at its next turn
  async function refreshAll() {
    const b = $("refreshBtn");
    if (b) { b.disabled = true; b.classList.add("spin"); }
    health.fresh = true;
    loops.forEach((run) => run());
    if (S.api.updates) loadUpdates();
    if (specsData) loadSpecs();
    if (histOpen()) loadHistory();
    setTimeout(() => { if (b) { b.disabled = false; b.classList.remove("spin"); } toast("Refreshed"); }, 700);
  }
  if (S.admin) {
    $("refreshBtn").addEventListener("click", refreshAll);
    $("diagBtn").addEventListener("click", copyDiag);
    $("diagCopy").addEventListener("click", copyDiag);
    onSection("security", () => requestAnimationFrame(fitF2bList));
    onSection("updates", () => { if (hasF("history")) loadHistory(); requestAnimationFrame(fitUpdRows); });
    onSection("services", () => requestAnimationFrame(fitUpdRows));
    onSection("network", () => { if (!specsData) loadSpecs(); loadSpeed(); });
    onSection("system", () => { if (!specsData) loadSpecs(); loadSpeed(); renderInventory(); buildDiag(); });
  }

  /* ============================================================ command palette (Ctrl+K)
     Everything the page can do, by typing: open an app, jump to a card, start / stop / restart a
     service, switch theme, run the speed test, copy the IP. Stopping or restarting asks for a
     second Enter, so a slip of the keyboard never takes Plex down mid-stream. */
  const cmdk = { el: $("cmdk"), input: $("cmdkInput"), list: $("cmdkList"), foot: $("cmdkFoot"), items: [], shown: [], sel: 0, arm: null, back: null };
  if (/Mac|iPhone|iPad/.test(navigator.platform || "")) $("cmdKbd").textContent = "⌘K";
  function cmdItems() {
    const out = [];
    const add = (group, label, run, extra) => out.push(Object.assign({ group, label, run, keys: label.toLowerCase() }, extra || {}));
    apps.filter((a) => a.url).forEach((a) => add("Apps", `Open ${a.pretty_name}`, () => window.open(a.url, "_blank", "noopener"), { hint: a.url }));
    apps.filter((a) => a.systemd && statusMap[a.name]).forEach((a) => {
      const st = statusMap[a.name], doIt = (fn, done) => async () => {
        try { await service(a.name, fn); toast(`${done} ${a.pretty_name}`); } catch (err) { toast(`${a.pretty_name}: ${err.message}`); }
        setTimeout(loadStatus, 1500);
      };
      add("Services", `Restart ${a.pretty_name}`, doIt("restart", "Restarted"), { confirm: true, hint: st.active ? "running" : "stopped" });
      if (st.active) add("Services", `Stop ${a.pretty_name}`, doIt("disable", "Stopped and disabled"), { confirm: true, hint: "stops and disables at boot" });
      else add("Services", `Start ${a.pretty_name}`, doIt("enable", "Started and enabled"), { hint: "starts and enables at boot" });
    });
    SECS.forEach((x) => add("Pages", `Go to ${x.name}`, () => go(x.id), { hint: x.id === page.cur ? "this page" : x.desc }));
    document.querySelectorAll("main section.card[data-section]:not([hidden]) h2").forEach((h) => {
      const sec = h.closest("section"), name = (h.childNodes[0] && h.childNodes[0].textContent || h.textContent).trim();
      const on = sec.dataset.section.split(" "), where = on.includes(page.cur) ? page.cur : on[0];
      if (name) add("Go to", name, () => go(where, { target: sec }), { hint: secName(where) });
    });
    if (S.admin) {
      add("Server", "Show server specifications", () => document.querySelector('[data-pop="popSpecs"]').click());
      add("Server", "Run speed test", async () => {
        go("network", { target: $("speedCard") });
        await loadSpeed();
        const b = $("speedCard").querySelector("[data-speedrun]");
        if (b && !b.disabled) runSpeed(b); else if (speed && speed.cooldown > 0) toast(`The speed test is available again in ${Math.ceil(speed.cooldown / 60)} min`);
      }, { hint: "M-Lab, about 20 s" });
      add("Server", "Copy diagnostics", copyDiag, { hint: "no IP addresses or user names" });
      add("Server", "Refresh every card", refreshAll);
      if (S.api.updates) add("Server", "Check for app updates", () => { go("updates"); const b = $("updCheck"); if (b && !b.disabled) b.click(); });
      add("Server", "Copy IPv4 address", () => { const b = document.querySelector('[data-copy="ip4"]'); if (b && !b.hidden) b.click(); });
    }
    [["auto", "Auto (Obsidian & Porcelain, follows the sun)"], ["day", "Light (Porcelain)"], ["night", "Dark (Obsidian)"]].forEach(([m, n]) => add("Theme", `Theme: ${n}`, () => { SKY.setMode(m); savePrefs(); }));
    return out;
  }
  function score(q, it) {
    if (!q) return 1;
    const k = it.keys, words = q.split(/\s+/).filter(Boolean);
    let total = 0;
    for (const w of words) {
      const i = k.indexOf(w);
      if (i >= 0) { total += 10 + (i === 0 || k[i - 1] === " " ? 6 : 0) - i * 0.01; continue; }
      let j = 0, gaps = 0, last = -1;                       // subsequence fallback ("rsplx" -> "restart plex")
      for (const ch of w) { const f = k.indexOf(ch, j); if (f < 0) return 0; if (last >= 0 && f > last + 1) gaps++; last = f; j = f + 1; }
      total += Math.max(1, 6 - gaps);
    }
    return total + (it.group === "Apps" ? 0.5 : 0);
  }
  function cmdRender() {
    const q = cmdk.input.value.trim().toLowerCase();
    cmdk.shown = cmdk.items.map((it) => [score(q, it), it]).filter(([sc]) => sc > 0)
      .sort((a, b) => (q ? b[0] - a[0] : 0)).map(([, it]) => it).slice(0, 60);
    cmdk.sel = Math.min(cmdk.sel, Math.max(0, cmdk.shown.length - 1));
    let last = "";
    cmdk.list.innerHTML = cmdk.shown.length ? cmdk.shown.map((it, i) => {
      const head = !q && it.group !== last ? `<li class="cmdk-group" role="presentation">${esc(it.group)}</li>` : "";
      last = it.group;
      const armed = cmdk.arm === it;
      return `${head}<li role="option" id="cmdk-${i}" data-i="${i}" aria-selected="${i === cmdk.sel}" class="${armed ? "armed" : ""}">
        <span class="cmdk-label">${esc(armed ? `Press Enter again to ${it.label[0].toLowerCase() + it.label.slice(1)}` : it.label)}</span>
        <span class="cmdk-hint">${esc(q && !armed ? it.group : it.hint || "")}</span></li>`;
    }).join("") : `<li class="cmdk-empty" role="presentation">Nothing matches “${esc(cmdk.input.value)}”</li>`;
    cmdk.input.setAttribute("aria-activedescendant", cmdk.shown.length ? `cmdk-${cmdk.sel}` : "");
    const cur = $("cmdk-" + cmdk.sel); if (cur) cur.scrollIntoView({ block: "nearest" });
  }
  function cmdOpen() {
    if (!cmdk.el.hidden) return;
    cmdk.back = document.activeElement;
    cmdk.items = cmdItems(); cmdk.sel = 0; cmdk.arm = null; cmdk.input.value = "";
    cmdk.el.hidden = false; cmdRender(); cmdk.input.focus();
  }
  function cmdClose() {
    if (cmdk.el.hidden) return;
    cmdk.el.hidden = true; cmdk.arm = null;
    if (cmdk.back && cmdk.back.focus) cmdk.back.focus();
  }
  function cmdRun(i) {
    const it = cmdk.shown[i]; if (!it) return;
    if (it.confirm && cmdk.arm !== it) { cmdk.arm = it; cmdk.sel = i; cmdRender(); cmdk.foot.dataset.msg = "confirm"; return; }
    cmdClose(); it.run();
  }
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); cmdk.el.hidden ? cmdOpen() : cmdClose(); return; }
    if (cmdk.el.hidden) return;
    if (e.key === "Escape") { e.preventDefault(); cmdClose(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); const n = cmdk.shown.length; if (!n) return;
      cmdk.sel = (cmdk.sel + (e.key === "ArrowDown" ? 1 : n - 1)) % n; cmdk.arm = null; cmdRender();
    } else if (e.key === "Enter") { e.preventDefault(); cmdRun(cmdk.sel); }
    else if (e.key === "Tab") { e.preventDefault(); cmdk.input.focus(); }
  });
  cmdk.input.addEventListener("input", () => { cmdk.sel = 0; cmdk.arm = null; cmdRender(); });
  // stopPropagation: an item that opens a popover (Specs, speed test) would otherwise be closed by this same click
  cmdk.list.addEventListener("click", (e) => { const li = e.target.closest("[data-i]"); if (li) { e.stopPropagation(); cmdRun(+li.dataset.i); } });
  cmdk.list.addEventListener("mousemove", (e) => { const li = e.target.closest("[data-i]"); if (li && +li.dataset.i !== cmdk.sel && !cmdk.arm) { cmdk.sel = +li.dataset.i; cmdRender(); } });
  cmdk.el.addEventListener("mousedown", (e) => { if (e.target === cmdk.el) cmdClose(); });
  $("cmdOpen").addEventListener("click", cmdOpen);

  /* ============================================================ quota */
  async function loadQuota() {
    try {
      const d = (await getJSON(S.api.quota)).quota, p = Number(d.perutil), l = lvl(p, 75, 90);
      $("quota").innerHTML = barRow("Home", [{ v: p, c: l === "good" ? css("--s1") : levelColor(l) }], `${d.diskused} / ${d.disktotal}`);
      $("quotaLine").textContent = `${d.diskfree} free`;
    } catch (_) { /* quota not installed */ }
  }

  /* ============================================================ media queue (Sonarr / Radarr) */
  const APPNAME = { sonarr: "Sonarr", radarr: "Radarr" };
  const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "long" });
  const HM = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  function dayLabel(d) {
    const a = new Date(); a.setHours(0, 0, 0, 0);
    const b = new Date(d); b.setHours(0, 0, 0, 0);
    const n = Math.round((b - a) / 86400000);
    return n <= 0 ? "Today" : n === 1 ? "Tomorrow" : WEEKDAY.format(d);
  }
  function etaText(q) {
    if (!q.eta) return "";
    const s = (new Date(q.eta) - Date.now()) / 1000;
    return s > 0 ? `${dur(s)} left` : "";
  }
  async function loadMedia() {
    const d = await getJSON(S.api.media), card = $("mediaCard");
    if (!d.available) { card.hidden = true; return; }
    card.hidden = false;
    const bad = d.apps.filter((a) => !a.ok);
    $("mediaNote").textContent = d.apps.map((a) => APPNAME[a.name] || a.name).join(" and ") +
      (bad.length ? ` · ${bad.map((a) => `${APPNAME[a.name]} ${a.error}`).join(", ")}` : " · updates every minute");
    $("mediaLinks").innerHTML = d.apps.map((a) => {
      const p = (S.pages || []).find((x) => x.name === a.name);
      return p && p.url ? `<a class="pill pop-mini" href="${esc(p.url)}" target="_blank" rel="noopener">${esc(APPNAME[a.name])}</a>` : "";
    }).join("");
    $("mqCount").textContent = d.queue.length ? String(d.queue.length) : "";
    $("mediaQueue").innerHTML = d.queue.length ? d.queue.slice(0, 8).map((q) => `
      <div class="mq-row${q.warn ? " warn" : ""}" title="${esc(q.client ? "Download client: " + q.client : "")}">
        <div class="mq-top"><span class="mq-title">${esc(q.title)}${q.sub ? ` <small>${esc(q.sub)}</small>` : ""}</span>
          <span class="mq-pct">${q.pct == null ? esc(q.state || "queued") : q.pct.toFixed(0) + "%"}</span></div>
        <div class="mq-bar"><i style="width:${q.pct == null ? 0 : Math.max(1, q.pct)}%"></i></div>
        <div class="mq-meta"><span>${esc(APPNAME[q.app])}${q.state && q.pct != null ? " · " + esc(q.state) : ""}${q.warn ? " · needs attention" : ""}</span>
          <span>${q.left > 0 ? esc(bytes(q.left, 1)) + " to go" : ""}${etaText(q) ? " · " + esc(etaText(q)) : ""}</span></div>
      </div>`).join("") : `<div class="empty">Nothing downloading</div>`;
    $("mcTitle").textContent = `Coming up · next ${d.days} days`;
    $("mcCount").textContent = d.upcoming.length ? String(d.upcoming.length) : "";
    let last = "";
    $("mediaCal").innerHTML = d.upcoming.length ? d.upcoming.slice(0, 12).map((u) => {
      const t = new Date(u.when), lab = dayLabel(t), head = lab !== last ? `<div class="mc-day">${esc(lab)}</div>` : "";
      last = lab;
      return `${head}<div class="mc-row"><span class="mc-time">${u.app === "sonarr" ? esc(HM.format(t)) : ""}</span>
        <span class="mc-title">${esc(u.title)}${u.sub ? ` <small>${esc(u.sub)}</small>` : ""}</span>
        <span class="mc-st ${u.has_file ? "got" : ""}">${u.has_file ? "Downloaded" : esc(APPNAME[u.app])}</span></div>`;
    }).join("") : `<div class="empty">Nothing scheduled this week</div>`;
  }

  /* ============================================================ app uptime (24 h) */
  let uptimeData = null;
  const HR = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric" });
  const prettyApp = (n) => ((S.pages || []).find((p) => p.name === n) || {}).pretty_name || n;
  function cellClass(c) {
    if (!c || !c.expected) return "off";
    const r = c.up / c.expected;
    return r >= 0.999 ? "ok" : r >= 0.5 ? "part" : "down";
  }
  async function loadUptime() {
    const d = await getJSON(S.api.uptime);
    uptimeData = d;
    const card = $("uptimeCard");
    if (!d.apps || !d.apps.length) { card.hidden = true; return; }
    card.hidden = false;
    const sampled = d.panel_samples.reduce((a, b) => a + b, 0);
    $("uptimeNote").textContent = sampled < 60 ? "Collecting — the strips fill in over the next 24 hours" : "Last 24 hours · checked every minute";
    $("uptimeGrid").innerHTML = d.apps.map((a, ai) => {
      const pct = a.pct == null ? "–" : a.pct >= 99.995 ? "100%" : a.pct.toFixed(a.pct >= 99 ? 2 : 1) + "%";
      const nowCls = a.now === "up" ? "on" : a.now === "down" ? "off" : "";
      return `<div class="up-row" data-a="${ai}">
        <span class="up-name"><i class="side-dot ${nowCls}" aria-hidden="true"></i>${esc(prettyApp(a.name))}</span>
        <span class="up-strip" role="img" aria-label="${esc(prettyApp(a.name))}: ${esc(pct)} up in the last 24 hours">${a.hours.map((c, i) =>
          `<i class="uc ${cellClass(c)}" data-h="${i}"></i>`).join("")}</span>
        <b class="up-pct${a.pct != null && a.pct < 99 ? " warn" : ""}">${pct}</b></div>`;
    }).join("");
  }
  if (S.admin && $("uptimeGrid")) {
    $("uptimeGrid").addEventListener("pointermove", (e) => {
      const cell = e.target.closest(".uc"), row = e.target.closest(".up-row");
      if (!cell || !row || !uptimeData) return hideTip();
      const a = uptimeData.apps[+row.dataset.a], i = +cell.dataset.h, c = a.hours[i];
      const t0 = new Date((uptimeData.start + i * 3600) * 1000), t1 = new Date(t0.getTime() + 3600000);
      const what = !c ? "No data (panel wasn't running)" : !c.expected ? "Stopped and disabled on purpose"
        : `Running ${c.up} of ${c.expected} minutes checked`;
      showTip(`<div class="t-title">${esc(prettyApp(a.name))} · ${HR.format(t0)} – ${HOUR.format(t1)}</div><div class="t-row"><span>${esc(what)}</span></div>`, e.clientX, e.clientY);
    });
    $("uptimeGrid").addEventListener("pointerleave", hideTip);
  }

  /* ============================================================ loops */
  // Loops slow down 5x in a hidden tab. Coming back runs each slowed loop at once instead of leaving the
  // page up to 25 minutes stale.
  // Refresh runs every loop at once (one that's already running just finishes).
  const wakers = [], loops = [];
  function every(ms, fn) {
    let t, slow = false, busy = false;
    const run = async () => {
      clearTimeout(t); if (busy) return;
      busy = true; slow = false;
      try { await fn(); } catch (e) { console.warn(e); }
      busy = false; slow = document.hidden; t = setTimeout(run, slow ? ms * 5 : ms);
    };
    wakers.push(() => { if (slow) run(); });
    loops.push(run);
    run(); return () => clearTimeout(t);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) wakers.forEach((w) => w()); });
  renderApps();
  // the page in the address, or the first one (an unknown address is replaced, so Back doesn't return to it)
  {
    const first = secFromHash();
    if (!first && location.hash) history.replaceState(null, "", location.pathname + location.search + "#/" + SECS[0].id);
    showSection(first || SECS[0].id);
    setTimeout(() => { page.booted = true; checkEmpty(); }, 4000);
  }
  every(10000, loadStatus);
  if (S.quota) every(60000, loadQuota);
  if (S.admin) {
    loadSystem().catch(console.warn);
    every(LIVE_MS, async () => renderLive(await getJSON(S.api.live)));
    every(60000, loadStorage);
    every(300000, loadDiskUse);
    every(120000, loadTemps);
    every(300000, loadTraffic);
    every(3000, loadProcs);
    every(300000, loadPlace);
    if (store.get("wxMode", "server") === "device") setTimeout(() => deviceWeather(false), 400);
    every(600000, () => store.get("wxMode", "server") === "device" ? deviceWeather(false) : null);
    every(60000, loadF2b);
    every(60000, loadUptime);
    every(60000, loadMedia);
    every(30000, loadHealth);
    setTimeout(() => { if (!specsData) loadSpecs(); }, 1500);   // the inventory, the speed test's port speed, diagnostics
    if (S.api.updates) loadUpdates();
    loadPlex.recheck = true;
    every(5000, loadPlex);
    setInterval(() => { tickClock(); liveState(); }, 1000);
  }
})();

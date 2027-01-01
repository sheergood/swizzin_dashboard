/* swizzin glass — Telemetry: the panel's one main chart.
 *
 * CPU, memory or network over time, from swizzin's metrics collector (/api/metrics: 5-second readings kept
 * 48 hours, minute buckets 30 days, hour buckets 400 days), extended live by the readings glass.js already
 * takes every 2 seconds (the "swz-live" event). Without the collector, Live still works and the longer
 * ranges say how to get the history.
 *
 * The chart's motion follows the animation principles, and its feel (monotone curves, a soft fill under the
 * lead series, a live line that scrolls with a pulsing head, a crosshair that springs after the pointer,
 * digits that roll) follows bklit ui (github.com/bklit/bklit-ui, MIT), rebuilt here without a framework:
 *   - slow in and slow out: one curve, cubic-bezier(.22, 1, .36, 1), for every tween
 *   - staging: the first time the chart draws, the line reveals from left to right
 *   - pose to pose: changing the view or the range cross-fades the old drawing into the new one while the
 *     scale glides to its new top, instead of jumping
 *   - straight-ahead action: the live line scrolls continuously with the clock, not in 2-second steps
 *   - follow-through: the crosshair is on a critically damped spring, so it settles after the pointer
 *   - secondary action: the newest live point breathes a ring, because it is live (and only then)
 *   - timing: 160 ms for feedback, 360 to 700 ms for things that change the picture
 *   - arcs: the figures above the chart roll digit by digit to their new value
 * Under reduced motion (the system setting, or the panel's Ambient motion switch) every change is instant.
 *
 * window.SWZ_ROLL(el, text) rolls any element's digits to `text` (glass.js uses it for the tiles).
 */
(function () {
  "use strict";
  const S = window.SWZ || {};
  const root = document.documentElement;
  const $ = (id) => document.getElementById(id);
  const css = (name) => getComputedStyle(root).getPropertyValue(name).trim();
  const still = () => root.dataset.motion === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ease = (t) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3.2);    // ~ cubic-bezier(.22, 1, .36, 1)

  /* ------------------------------------------------------------ rolling digits */
  function roll(el, text) {
    if (!el) return;
    text = String(text);
    // plain text names itself: drop a label left from a roll, or a screen reader keeps the old value
    if (still() || el.dataset.roll === undefined && el.textContent === text) { el.textContent = text; el.dataset.roll = text; el.removeAttribute("aria-label"); return; }
    const prev = el.dataset.roll;
    const shape = (t) => t.replace(/\d/g, "0");
    // rebuild for a new shape, and when the columns aren't there (the value was written as plain text)
    if (prev == null || shape(prev) !== shape(text) || /\d/.test(text) && !el.querySelector(".rd-s")) {
      // a different shape (more digits, a new unit): rebuild, with each digit column starting at 0 and rolling in
      el.textContent = "";
      for (const ch of text) {
        if (/\d/.test(ch)) {
          const col = document.createElement("span"); col.className = "rd";
          const strip = document.createElement("span"); strip.className = "rd-s";
          for (let d = 0; d < 10; d++) { const n = document.createElement("span"); n.textContent = d; strip.appendChild(n); }
          col.appendChild(strip); el.appendChild(col);
        } else { const c = document.createElement("span"); c.className = "rd-c"; c.textContent = ch; el.appendChild(c); }
      }
      el.setAttribute("aria-label", text);
      requestAnimationFrame(() => setDigits(el, text));
    } else setDigits(el, text);
    el.dataset.roll = text;
  }
  function setDigits(el, text) {
    const strips = el.querySelectorAll(".rd-s"), digits = text.replace(/\D/g, "");
    strips.forEach((s, i) => { s.style.transform = `translateY(${-Number(digits[i] || 0)}em)`; });
    el.setAttribute("aria-label", text);
  }
  window.SWZ_ROLL = roll;

  if (!S.admin || !$("teleChart")) return;

  /* ------------------------------------------------------------ formats */
  const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"];
  function bytes(n, dp) {
    if (n == null || !isFinite(n)) return "–";
    let i = 0; n = Math.abs(n);
    while (n >= 1024 && i < UNITS.length - 1) { n /= 1024; i++; }
    return n.toFixed(dp != null ? dp : n >= 100 || i === 0 ? 0 : n >= 10 ? 1 : 2) + " " + UNITS[i];
  }
  const rate = (n) => (n == null ? "–" : bytes(n) + "/s");
  // axis labels: as few decimals as tell the lines apart (512 KiB, 1 MiB, 1.5 MiB, 2 MiB; a 7.75 GiB top stays 7.75)
  function axisBytes(n) {
    if (!n) return "0";
    let i = 0;
    while (n >= 1024 && i < UNITS.length - 1) { n /= 1024; i++; }
    const dp = Math.abs(n - Math.round(n)) < .005 ? 0 : Math.abs(n * 10 - Math.round(n * 10)) < .05 ? 1 : 2;
    return Number(n.toFixed(dp)) + " " + UNITS[i];
  }
  const num2 = (n) => (n == null || !isFinite(n) ? "–" : n.toFixed(2));
  const pct = (n) => (n == null || !isFinite(n) ? "–" : (n >= 10 ? n.toFixed(0) : n.toFixed(1)) + "%");
  const HM = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
  const DAYHM = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
  const FULL = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  /* ------------------------------------------------------------ what each view shows */
  // lead: the one series in the accent, with the fill; second: a quiet neutral line for context
  const METRICS = {
    cpu: { title: "CPU", label: "CPU use over time", series: "cpu", fmt: pct, apps: "cpu", axis: (v) => v.toFixed(0) + "%",
      lead: { col: "cpu_total", peak: "cpu_total_max", name: "CPU used" }, second: { col: "cpu_iowait", name: "Waiting on disk" },
      max: () => 100, live: (d) => [d.cpu.total, d.cpu.iowait] },
    mem: { title: "Memory", label: "Memory use over time", series: "mem", roundTop: true, apps: "mem", fmt: (v) => bytes(v), axis: axisBytes,
      // file cache as the live reading counts it: page cache (less shared memory) plus buffers
      lead: { col: "mem_used", name: "Used by apps" }, second: { col: "mem_cached", plus: "mem_buffers", name: "File cache" },
      max: (h, live) => (live && live.mem && live.mem.total) || lastOf(h, "mem_total"),
      live: (d) => [d.mem.used, d.mem.cache] },
    net: { title: "Network", label: "Network traffic over time", series: "net", fmt: rate, axis: (v) => (v ? axisBytes(v) + "/s" : "0"),
      lead: { col: "net_rx", peak: "net_rx_max", name: "Download" }, second: { col: "net_tx", name: "Upload" },
      max: null, live: (d) => { const i = d.net.ifaces[d.net.iface] || Object.values(d.net.ifaces)[0] || {}; return [i.rx, i.tx]; } },
    // whole physical disks together, as the collector counts them (no partitions, md arrays or LVM volumes)
    disk: { title: "Disk", label: "Disk throughput over time", series: "disk", fmt: rate, axis: (v) => (v ? axisBytes(v) + "/s" : "0"),
      lead: { col: "disk_read", peak: "disk_read_max", name: "Read" }, second: { col: "disk_write", name: "Write" },
      max: null, live: (d) => {
        let r = null, w = null;
        // the live feed adds md arrays for their own cards; their bytes are already their member disks' bytes
        for (const [dev, x] of Object.entries(d.disk_io || {})) {
          if (dev.startsWith("md")) continue;
          if (x.read != null) r = (r || 0) + x.read; if (x.write != null) w = (w || 0) + x.write; }
        return [r, w];
      } },
    // the scale reaches at least the number of CPUs, so a load near it reads as a busy server at a glance
    load: { title: "Load", label: "Load average over time", series: "load", fmt: num2, axis: (v) => String(Number(v.toFixed(2))),
      lead: { col: "load1", name: "1 minute" }, second: { col: "load15", name: "15 minutes" },
      max: null, nice: niceNum,
      floor: (h, live) => (live && live.cpu && live.cpu.cores && live.cpu.cores.length) || (h && h.meta && h.meta.ncpu) || 0,
      live: (d) => [d.load[0], d.load[2]] },
  };
  const RANGES = { live: { api: "5m", span: 300, refresh: 0 }, "1h": { api: "1h", span: 3600, refresh: 30 },
    "24h": { api: "24h", span: 86400, refresh: 120 }, "7d": { api: "7d", span: 604800, refresh: 600 }, "30d": { api: "30d", span: 2592000, refresh: 1800 },
    "90d": { api: "90d", span: 7776000, refresh: 3600 }, "1y": { api: "365d", span: 31536000, refresh: 3600 } };
  const lastOf = (h, col) => { const a = h && h.data && h.data[col]; if (!a) return null; for (let i = a.length - 1; i >= 0; i--) if (a[i] != null) return a[i]; return null; };

  const st = {
    metric: "cpu", range: "live", hist: null, live: { t: [], a: [], b: [] }, lastLive: null, missing: null,
    shown: null, prev: null, fade: 1, fadeAt: 0, yTop: null, yFrom: null, yTo: null, yAt: 0, reveal: still() ? 1 : 0, revealAt: 0,
    hover: null, spring: { x: null, v: 0 }, raf: 0, timer: 0, w: 0, h: 0, seq: 0, skew: 0,
  };
  // the server's clock, as its readings are stamped: the viewer's clock may be minutes off
  const serverNow = () => Date.now() / 1000 + st.skew;
  try { st.metric = localStorage.getItem("swz.tele.metric") || "cpu"; st.range = localStorage.getItem("swz.tele.range") || "live"; } catch (_) { /* storage off */ }
  if (!METRICS[st.metric]) st.metric = "cpu";
  if (!RANGES[st.range]) st.range = "live";

  const box = $("teleChart"), cv = document.createElement("canvas"), ctx = cv.getContext("2d");
  const tip = document.createElement("div"); tip.className = "tele-tip"; tip.hidden = true;
  const empty = document.createElement("div"); empty.className = "tele-empty"; empty.hidden = true;
  box.append(cv, tip, empty);

  /* ------------------------------------------------------------ data for the current view */
  // points [{t, a, b, p}] in seconds: a = lead, b = second, p = lead's peak (or a)
  function points() {
    const m = METRICS[st.metric], out = [];
    const h = st.hist;
    if (h && h.available && h.t && h.data) {
      const A = h.data[m.lead.col] || [], B = h.data[m.second.col] || [], P = m.lead.peak ? h.data[m.lead.peak] || A : A;
      const B2 = m.second.plus ? h.data[m.second.plus] || [] : [];
      for (let i = 0; i < h.t.length; i++) {
        const b = B[i] != null ? B[i] + (B2[i] || 0) : B[i];
        out.push({ t: h.t[i], a: A[i], b, p: P[i] != null ? P[i] : A[i] });
      }
    }
    if (st.range === "live") {
      const L = st.live, t0 = out.length ? out[out.length - 1].t : 0;
      for (let i = 0; i < L.t.length; i++) if (L.t[i] > t0) out.push({ t: L.t[i], a: L.a[i], b: L.b[i], p: L.a[i] });
    }
    return out;
  }
  function domain() {
    const span = RANGES[st.range].span;
    if (st.range === "live") { const now = serverNow(); return [now - span, now]; }
    const h = st.hist;
    return h && h.start ? [h.start, h.end] : [Date.now() / 1000 - span, Date.now() / 1000];
  }
  // bytes divide into four clean quarters in binary units (128 MiB, not 143 MiB)
  function niceBytes(v, headroom = 1.06) {
    if (!(v > 0)) return 1024;
    const p = Math.pow(1024, Math.floor(Math.log(v) / Math.log(1024)));
    for (const s of [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024]) if (s * p >= v * headroom) return s * p;
    return 1024 * p;
  }
  // plain numbers (load) divide into four clean quarters too: 1, 1.2, 1.6, 2, 4, 8 times a power of ten
  function niceNum(v) {
    if (!(v > 0)) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const s of [1, 1.2, 1.6, 2, 4, 8, 10]) if (s * p >= v * 1.06) return s * p;
    return 10 * p;
  }
  // the points inside the window: on Live the window moves with the clock, past the history fetched at the start
  function inView(pts) {
    if (st.range !== "live") return pts;
    const from = serverNow() - RANGES.live.span;
    return pts.filter((q) => q.t >= from);
  }
  // the figures count only the chosen window: the history starts at a bucket edge, so its first point can be a
  // reading from just before the range, which the line keeps so it enters from the left edge
  function inWindow(pts) {
    const h = st.hist;
    if (st.range === "live" || !h || !h.start) return inView(pts);
    return pts.filter((q) => q.t >= h.start);
  }
  function topFor(pts) {
    const m = METRICS[st.metric], fixed = m.max && m.max(st.hist, st.lastLive);
    // a known total is the top: 100%, or the RAM size rounded up to the next binary size, so the lines fall on
    // round figures (15.7 GiB of RAM: 0, 4, 8, 12, 16 GiB)
    if (fixed) return m.roundTop ? niceBytes(fixed, 1) : fixed;
    let top = m.floor ? m.floor(st.hist, st.lastLive) : 0;
    for (const q of inView(pts)) { if (q.p > top) top = q.p; if (q.b > top) top = q.b; }
    return (m.nice || niceBytes)(top);
  }

  /* ------------------------------------------------------------ geometry */
  const PAD = { l: 56, r: 16, t: 12, b: 28 };
  function resize() {
    const z = root.currentCSSZoom || 1, dpr = devicePixelRatio || 1;
    st.w = box.clientWidth; st.h = box.clientHeight;
    cv.width = Math.round(st.w * dpr * z); cv.height = Math.round(st.h * dpr * z);
    cv.style.width = st.w + "px"; cv.style.height = st.h + "px";
    ctx.setTransform(dpr * z, 0, 0, dpr * z, 0, 0);
    paint();
  }
  // monotone cubic through the points (the same curve as d3's curveMonotoneX): never overshoots a value
  function monotone(path, xs, ys) {
    const n = xs.length;
    if (n < 3) { xs.forEach((x, i) => (i ? path.lineTo(x, ys[i]) : path.moveTo(x, ys[i]))); return; }
    const d = [], m = [], sgn = (v) => (v < 0 ? -1 : 1);
    for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / ((xs[i + 1] - xs[i]) || 1e-9));
    // d3's slope3: the tangent at each inner point, clamped so the curve never overshoots a reading
    for (let i = 1; i < n - 1; i++) {
      const h0 = xs[i] - xs[i - 1] || 1e-9, h1 = xs[i + 1] - xs[i] || 1e-9, s0 = d[i - 1], s1 = d[i];
      const p = (s0 * h1 + s1 * h0) / (h0 + h1);
      m[i] = (sgn(s0) + sgn(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0;
    }
    // the ends: d3's slope2
    m[0] = n > 1 ? (3 * d[0] - m[1]) / 2 : 0; m[n - 1] = (3 * d[n - 2] - m[n - 2]) / 2;
    path.moveTo(xs[0], ys[0]);
    for (let i = 0; i < n - 1; i++) {
      const h = (xs[i + 1] - xs[i]) / 3;
      path.bezierCurveTo(xs[i] + h, ys[i] + h * m[i], xs[i + 1] - h, ys[i + 1] - h * m[i + 1], xs[i + 1], ys[i + 1]);
    }
  }
  // split into runs where the collector kept writing (a gap longer than three steps is left empty)
  function runs(pts, key, maxGap) {
    const out = []; let cur = [];
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i], v = q[key];
      if (v == null || (cur.length && q.t - cur[cur.length - 1].t > maxGap)) { if (cur.length) out.push(cur); cur = []; if (v == null) continue; }
      cur.push(q);
    }
    if (cur.length) out.push(cur);
    return out;
  }

  /* ------------------------------------------------------------ drawing */
  function drawSet(set, alpha, top, now) {
    const { w, h } = st, pw = w - PAD.l - PAD.r, ph = h - PAD.t - PAD.b;
    const [t0, t1] = set.domain, X = (t) => PAD.l + ((t - t0) / (t1 - t0)) * pw, Y = (v) => PAD.t + ph - (Math.min(v, top) / top) * ph;
    const accent = css("--accent") || "#4a9bf2", neutral = css("--ink-3") || "#9aa5bd";
    const gap = Math.max(set.step * 3.5, st.range === "live" ? 12 : 0);
    ctx.save(); ctx.globalAlpha = alpha;
    ctx.beginPath(); ctx.rect(PAD.l, PAD.t - 4, pw * st.reveal, ph + 8); ctx.clip();
    // second series first: a quiet neutral line underneath
    for (const r of runs(set.pts, "b", gap)) {
      const p = new Path2D(); monotone(p, r.map((q) => X(q.t)), r.map((q) => Y(q.b)));
      ctx.strokeStyle = neutral; ctx.globalAlpha = alpha * .7; ctx.lineWidth = 1.5; ctx.lineJoin = "round"; ctx.stroke(p);
    }
    ctx.globalAlpha = alpha;
    // lead: a soft fill that fades to nothing, then a 2px line in the accent (no glow)
    for (const r of runs(set.pts, "a", gap)) {
      const xs = r.map((q) => X(q.t)), ys = r.map((q) => Y(q.a));
      const line = new Path2D(); monotone(line, xs, ys);
      const area = new Path2D(line); area.lineTo(xs[xs.length - 1], PAD.t + ph); area.lineTo(xs[0], PAD.t + ph); area.closePath();
      const g = ctx.createLinearGradient(0, PAD.t, 0, PAD.t + ph);
      g.addColorStop(0, accent + "3d"); g.addColorStop(1, accent + "00");
      ctx.fillStyle = g; ctx.fill(area);
      ctx.strokeStyle = accent; ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.stroke(line);
    }
    ctx.restore();
    // the live head: the newest point, with a ring that breathes out from it (secondary action)
    if (st.range === "live" && set === st.shown && set.pts.length && st.reveal >= 1) {
      const q = set.pts[set.pts.length - 1];
      if (q.a != null) {
        const x = Math.min(X(q.t), PAD.l + pw), y = Y(q.a);
        if (!still()) {
          const ph2 = (now % 1800) / 1800;
          ctx.beginPath(); ctx.arc(x, y, 4 + ph2 * 10, 0, Math.PI * 2);
          ctx.strokeStyle = accent; ctx.globalAlpha = (1 - ph2) * .55 * alpha; ctx.lineWidth = 1.5; ctx.stroke(); ctx.globalAlpha = 1;
        }
        ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fillStyle = accent; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = css("--knob-ring") || "#151826"; ctx.stroke();
      }
    }
    return { X, Y, pw, ph };
  }
  function axes(top, dom) {
    const m = METRICS[st.metric];
    ctx.font = "12px " + (css("--mono") || "monospace"); ctx.textBaseline = "middle"; ctx.textAlign = "right";
    let widest = 0;
    for (let k = 0; k <= 4; k++) widest = Math.max(widest, ctx.measureText(m.axis((top * k) / 4)).width);
    PAD.l = Math.ceil(widest / 4) * 4 + 16;
    const { w, h } = st, pw = w - PAD.l - PAD.r, ph = h - PAD.t - PAD.b;
    for (let k = 0; k <= 4; k++) {
      const y = Math.round(PAD.t + ph - (ph * k) / 4) + .5;
      ctx.strokeStyle = k === 0 ? css("--grid-strong") : css("--grid"); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(PAD.l, y); ctx.lineTo(w - PAD.r, y); ctx.stroke();
      ctx.fillStyle = css("--ink-3"); ctx.fillText(m.axis((top * k) / 4), PAD.l - 8, y);
    }
    // time labels on round times (every minute, every 6 hours, every 2 days...), in local time
    const [t0, t1] = dom, span = t1 - t0, fmt = span <= 86400 ? HM : span <= 8 * 86400 ? DAYHM : DAY;
    const STEPS = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 345600, 604800,
      1209600, 2592000, 5184000, 7776000];
    // the smallest round step whose labels keep a 24px gap between them at this width
    const room = ctx.measureText(fmt.format(new Date(t1 * 1000))).width + 24;
    const stepT = STEPS.find((x) => span / x <= 6 && (pw * x) / span >= room) || STEPS[STEPS.length - 1], off = -new Date(t1 * 1000).getTimezoneOffset() * 60;
    ctx.textBaseline = "alphabetic"; ctx.textAlign = "center";
    const X = (t) => PAD.l + ((t - t0) / span) * pw;
    for (let t = Math.ceil((t0 + off) / stepT) * stepT - off; t <= t1; t += stepT) {
      const x = X(t), label = fmt.format(new Date(t * 1000)), half = ctx.measureText(label).width / 2;
      const right = st.range === "live" ? w - PAD.r - 40 : w - PAD.r + 8;      // leave room for "now"
      if (x - half < PAD.l - 8 || x + half > right) continue;
      ctx.strokeStyle = css("--grid"); ctx.beginPath(); ctx.moveTo(Math.round(x) + .5, PAD.t + ph); ctx.lineTo(Math.round(x) + .5, PAD.t + ph + 4); ctx.stroke();
      ctx.fillText(label, x, h - 8);
    }
    if (st.range === "live") { ctx.textAlign = "right"; ctx.fillStyle = css("--ink-2"); ctx.fillText("now", w - PAD.r, h - 8); }
  }
  function paint(now) {
    now = now || performance.now();
    const { w, h } = st; if (!w || !h) return;
    ctx.clearRect(0, 0, w, h);
    if (!st.shown) return;
    const yT = st.yTo == null ? 1 : st.yFrom == null || still() ? st.yTo : st.yFrom + (st.yTo - st.yFrom) * ease((now - st.yAt) / 420);
    st.yTop = yT;
    axes(yT, st.shown.domain);
    if (st.prev && st.fade < 1) drawSet(st.prev, 1 - st.fade, st.prev.top || yT, now);
    const g = drawSet(st.shown, st.prev ? st.fade : 1, yT, now);
    crosshair(g, yT);
  }

  /* ------------------------------------------------------------ crosshair (follow-through on a spring) */
  function crosshair(g, top) {
    const hv = st.hover, set = st.shown;
    if (!hv || !set || !set.pts.length) { tip.hidden = true; return; }
    const x = st.spring.x == null ? hv.x : st.spring.x;
    const [t0, t1] = set.domain, t = t0 + ((x - PAD.l) / g.pw) * (t1 - t0);
    // the nearest point to where the crosshair is now
    let best = set.pts[0], bd = Infinity;
    for (const q of set.pts) { const d = Math.abs(q.t - t); if (d < bd) { bd = d; best = q; } }
    const qx = g.X(best.t);
    ctx.strokeStyle = css("--cursor"); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(Math.round(x) + .5, PAD.t); ctx.lineTo(Math.round(x) + .5, PAD.t + g.ph); ctx.stroke();
    const ring = css("--knob-ring") || "#151826";
    [["b", css("--ink-3")], ["a", css("--accent")]].forEach(([k, c]) => {
      if (best[k] == null) return;
      ctx.beginPath(); ctx.arc(qx, g.Y(best[k]), 4, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = ring; ctx.stroke();
    });
    const m = METRICS[st.metric];
    tip.innerHTML = `<div class="tt-time">${FULL.format(new Date(best.t * 1000))}</div>` +
      `<div class="tt-row"><span><i class="sw lead"></i>${m.lead.name}</span><b>${m.fmt(best.a)}</b></div>` +
      (best.p != null && best.p !== best.a && RANGES[st.range].api !== "5m" ? `<div class="tt-row"><span><i class="sw peak"></i>Peak</span><b>${m.fmt(best.p)}</b></div>` : "") +
      `<div class="tt-row"><span><i class="sw second"></i>${m.second.name}</span><b>${m.fmt(best.b)}</b></div>`;
    tip.hidden = false;
    const tw = tip.offsetWidth, left = Math.max(PAD.l, Math.min(st.w - PAD.r - tw, x + 12 > st.w - PAD.r - tw ? x - tw - 12 : x + 12));
    tip.style.transform = `translate(${left}px, ${PAD.t}px)`;
  }
  box.addEventListener("pointermove", (e) => {
    const r = box.getBoundingClientRect(), z = root.currentCSSZoom || 1, x = (e.clientX - r.left) / z;
    if (x < PAD.l || x > st.w - PAD.r) { st.hover = null; } else st.hover = { x };
    wake();
  });
  box.addEventListener("pointerleave", () => { st.hover = null; st.spring.x = null; wake(); });

  /* ------------------------------------------------------------ the frame loop (only while something moves) */
  function wake() { if (!st.raf) st.raf = requestAnimationFrame(frame); }
  let lastFrame = 0;
  function frame(now) {
    st.raf = 0;
    const dt = Math.min(48, now - (lastFrame || now)) / 1000; lastFrame = now;
    let moving = false;
    if (st.reveal < 1) { st.reveal = still() ? 1 : ease((now - st.revealAt) / 700); moving = st.reveal < 1; }
    if (st.prev && st.fade < 1) { st.fade = still() ? 1 : ease((now - st.fadeAt) / 360); if (st.fade >= 1) st.prev = null; else moving = true; }
    if (st.yFrom != null && now - st.yAt < 420 && !still()) moving = true;
    if (st.hover) {
      const sp = st.spring;
      if (sp.x == null || still()) { sp.x = st.hover.x; sp.v = 0; } else {
        // critically damped spring, k = 260, c = 2√k: settles in ~200 ms without overshoot
        const k = 260, c = 2 * Math.sqrt(k), f = -k * (sp.x - st.hover.x) - c * sp.v;
        sp.v += f * dt; sp.x += sp.v * dt;
        if (Math.abs(sp.x - st.hover.x) > .3 || Math.abs(sp.v) > 2) moving = true; else { sp.x = st.hover.x; sp.v = 0; }
      }
    }
    // the live view scrolls with the clock, continuously (and the head breathes)
    if (st.range === "live" && !document.hidden) {
      st.shown && (st.shown.domain = domain());
      if (!still()) moving = true;
    }
    paint(now);
    if (moving && !document.hidden) wake();
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) wake(); });
  document.addEventListener("swz-redraw", () => wake());

  /* ------------------------------------------------------------ switching (pose to pose) */
  function show() {
    const pts = points(), top = topFor(pts), step = st.hist && st.hist.step ? st.hist.step : 2;
    const next = { pts, domain: domain(), step, top };
    const changed = !st.shown || st.shown.key !== st.metric + st.range;
    next.key = st.metric + st.range;
    if (changed && st.shown && !still()) { st.prev = st.shown; st.fade = 0; st.fadeAt = performance.now(); }
    if (st.yTo !== top) { st.yFrom = st.yTop == null ? top : st.yTop; st.yTo = top; st.yAt = performance.now(); }
    st.shown = next;
    figures(pts);
    note();
    appList();
    wake();
  }
  function figures(pts) {
    const m = METRICS[st.metric], el = $("teleFigs");
    const vals = inWindow(pts).filter((q) => q.a != null);
    const nowV = st.lastLive ? m.live(st.lastLive)[0] : vals.length ? vals[vals.length - 1].a : null;
    const avg = vals.length ? vals.reduce((s, q) => s + q.a, 0) / vals.length : null;
    const peak = vals.length ? Math.max(...vals.map((q) => q.p != null ? q.p : q.a)) : null;
    const span = { live: "the last 5 minutes", "1h": "the last hour", "24h": "the last 24 hours", "7d": "the last 7 days", "30d": "the last 30 days",
      "90d": "the last 90 days", "1y": "the last year" }[st.range];
    if (!el.dataset.built) {
      el.innerHTML = `<div class="fig fig-now"><span class="fig-k">Now</span><b class="fig-v" id="tfNow">–</b></div>
        <div class="fig"><span class="fig-k">Average</span><b class="fig-v" id="tfAvg">–</b></div>
        <div class="fig"><span class="fig-k">Peak</span><b class="fig-v" id="tfPeak">–</b></div>
        <span class="fig-span muted" id="tfSpan"></span>`;
      el.dataset.built = "1";
    }
    roll($("tfNow"), m.fmt(nowV)); roll($("tfAvg"), m.fmt(avg)); roll($("tfPeak"), m.fmt(peak));
    $("tfSpan").textContent = "over " + span;
    $("teleLegend").innerHTML = `<span><i class="sw lead"></i>${m.lead.name}</span><span><i class="sw second"></i>${m.second.name}</span>`;
    box.setAttribute("aria-label", `${m.label}, ${span}. Now ${m.fmt(nowV)}, average ${m.fmt(avg)}, peak ${m.fmt(peak)}.`);
  }
  function note() {
    const h = st.hist, n = $("teleNote");
    let msg = "", blank = "";
    if (h && !h.available) {
      if (st.range === "live") msg = "Live readings from this page. " + (h.message || "");
      else blank = h.message || "History isn't available yet.";
    } else if (h && h.empty && st.range !== "live") blank = h.message || "No readings in this window yet.";
    else if (h && h.available) msg = h.stale ? "Showing the last answer: the history is busy" : "";
    n.textContent = msg; n.hidden = !msg;
    empty.textContent = blank; empty.hidden = !blank;
  }

  /* ------------------------------------------------------------ what each app used (CPU and Memory views) */
  const escH = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const APP_ROWS = 6;          // the busiest few; the rest join "Everything else"
  const APP_FRESH = 30000;     // ms: the list is asked for again this often (Live too), and reused when switching CPU and Memory
  let appSeq = 0;
  async function loadApps(r) {
    if (!S.api.metricsApps) return;
    const key = r.api, my = ++appSeq;       // only the latest request may paint
    clearTimeout(st.appTimer);
    st.appsAsked = key;
    try {
      const res = await fetch(`${S.api.metricsApps}?range=${r.api}`, { credentials: "same-origin" });
      const a = await res.json();
      if (my === appSeq && RANGES[st.range].api === key) { st.apps = { key, data: a, fresh: Date.now() + APP_FRESH }; appList(); }
    } catch (_) { /* keep the last list */ }
    if (my === appSeq) { st.appsAsked = null; st.appTimer = setTimeout(refreshApps, APP_FRESH); }
  }
  function refreshApps() {
    if (METRICS[st.metric].apps && !document.hidden) loadApps(RANGES[st.range]);
    else st.appTimer = setTimeout(refreshApps, APP_FRESH);
  }
  function appList() {
    const el = $("teleApps"), m = METRICS[st.metric], got = st.apps && st.apps.key === RANGES[st.range].api && st.apps.data;
    if (!el) return;
    if (!m.apps || !got) { el.hidden = true; return; }
    el.hidden = false;
    if (!got.available) { el.innerHTML = `<p class="ta-empty">${escH(got.message || "Per-app history isn't available.")}</p>`; return; }
    const k = m.apps, fmt = k === "cpu" ? pct : (v) => bytes(v);
    const all = (got.apps || []).filter((r) => r[k] > 0).sort((x, y) => y[k] - x[k]);
    const shown = all.slice(0, APP_ROWS);
    let other = got.other && got.other[k] != null ? got.other[k] : null;
    if (other != null) for (const r of all.slice(APP_ROWS)) other += r[k];
    if (!shown.length && !(other > 0)) { el.innerHTML = `<p class="ta-empty">No app was busy in this window.</p>`; return; }
    const top = Math.max(...shown.map((r) => r[k]), other || 0) || 1;
    const row = (name, v, peak, cls) => `<div class="ta-row${cls || ""}" role="row"><span class="ta-name" role="cell" title="${escH(name)}">${escH(name)}</span>` +
      `<span class="ta-bar" aria-hidden="true"><i style="width:${Math.max(1, (100 * v) / top).toFixed(1)}%"></i></span>` +
      `<span class="ta-v" role="cell">${fmt(v)}</span><span class="ta-peak" role="cell">${peak == null ? "" : "peak " + fmt(peak)}</span></div>`;
    el.innerHTML = `<div class="ta-head"><span>By app</span><span>Average and peak</span></div><div role="table" aria-label="${k === "cpu" ? "CPU" : "Memory"} by app">` +
      shown.map((r) => row(r.name || r.unit, r[k], r[k + "_peak"])).join("") +
      (other != null && other > 0 ? row("Everything else", other, null, " ta-other") : "") + `</div>`;
  }

  async function load() {
    clearTimeout(st.timer);
    const my = ++st.seq, r = RANGES[st.range], m = METRICS[st.metric];
    if (m.apps && st.appsAsked !== r.api && !(st.apps && st.apps.key === r.api && st.apps.fresh > Date.now())) loadApps(r);
    try {
      const res = await fetch(`${S.api.metrics}?range=${r.api}&series=${m.series}`, { credentials: "same-origin" });
      const h = await res.json();
      if (my !== st.seq) return;
      st.hist = h;
      if (h && h.now) st.skew = h.now - Date.now() / 1000;
    } catch (e) {
      if (my !== st.seq) return;
      st.hist = { available: false, message: "Couldn't load the history: " + e.message };
    }
    show();
    if (r.refresh) st.timer = setTimeout(load, r.refresh * 1000);
  }

  function pick(kind, value) {
    if (kind === "metric") st.metric = value; else st.range = value;
    try { localStorage.setItem("swz.tele." + kind, value); } catch (_) { /* storage off */ }
    document.querySelectorAll("#teleMetric [data-metric]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.metric === st.metric)));
    document.querySelectorAll("#teleRange [data-range]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.range === st.range)));
    if (kind === "metric") { st.live = { t: [], a: [], b: [] }; seedLive(); }
    load();
  }
  $("teleMetric").addEventListener("click", (e) => { const b = e.target.closest("[data-metric]"); if (b && b.dataset.metric !== st.metric) pick("metric", b.dataset.metric); });
  $("teleRange").addEventListener("click", (e) => { const b = e.target.closest("[data-range]"); if (b && b.dataset.range !== st.range) pick("range", b.dataset.range); });

  /* ------------------------------------------------------------ live readings (every 2 s from glass.js) */
  const liveBuf = [];   // the raw readings, so switching the view doesn't start the live line from empty
  function seedLive() { liveBuf.forEach((d) => addLive(d, true)); }
  function addLive(d, quiet) {
    const m = METRICS[st.metric], v = m.live(d), L = st.live, t = d.ts || Date.now() / 1000;
    L.t.push(t); L.a.push(v[0]); L.b.push(v[1]);
    while (L.t.length && L.t[0] < t - 330) { L.t.shift(); L.a.shift(); L.b.shift(); }
    if (quiet) return;
    if (d.ts) st.skew = d.ts - Date.now() / 1000;    // a fresh reading: how far the server's clock is from ours
    st.lastLive = d;
    if (st.range === "live") show();
    else { const el = $("tfNow"); if (el) roll(el, m.fmt(v[0])); }
  }
  document.addEventListener("swz-live", (e) => {
    liveBuf.push(e.detail); while (liveBuf.length > 180) liveBuf.shift();
    addLive(e.detail);
  });

  new ResizeObserver(resize).observe(box);
  st.revealAt = performance.now();
  pick("range", st.range);
  document.querySelectorAll("#teleMetric [data-metric]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.metric === st.metric)));
})();

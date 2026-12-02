/* swizzin panel charts — SWZ.TimeChart (one SVG time-series chart) and SWZ.MetricPanel (a card with the
   telemetry toolbar that feeds one or more TimeCharts from /api/metrics and /api/live). No library.
   API and examples: static/js/README.md. */
(() => {
  "use strict";
  const S = window.SWZ, { esc, fmt, store, icon, ui, bus } = S;
  const NS = "http://www.w3.org/2000/svg";
  let uid = 0;

  /* ------------------------------------------------------------ units
     pct (0-100), bytes, rate (bytes per second), load, count. axis() is short, full() is for the tooltip. */
  const UNIT = {
    pct: { axis: (v) => Math.round(v) + "%", full: (v) => fmt.pct(v, 1), csv: "%" },
    bytes: { axis: (v) => (v ? fmt.bytes(v, v < 10 * 2 ** 30 ? 1 : 0).replace(/\.0 /, " ") : "0"), full: (v) => fmt.bytes(v, 2), csv: "bytes" },
    rate: { axis: (v) => (v ? fmt.bytes(v, 0) + "/s" : "0"), full: (v) => (v == null ? "–" : `${fmt.rate(v)} · ${fmt.bits(v)}`), csv: "bytes/s" },
    load: { axis: (v) => (v >= 10 ? Math.round(v) : +v.toFixed(1)) + "", full: (v) => fmt.load(v), csv: "load" },
    count: { axis: (v) => Math.round(v) + "", full: (v) => fmt.num(v), csv: "count" },
    // speed tests: megabits per second (decimal, as links are sold) and milliseconds
    mbps: { axis: (v) => (v >= 1000 ? +(v / 1000).toFixed(2) + " Gbit/s" : +v.toFixed(v && v < 10 ? 1 : 0) + " Mbit/s"),
      full: (v) => (v == null ? "–" : v >= 1000 ? (v / 1000).toFixed(2) + " Gbit/s" : (v >= 100 ? Math.round(v) : (+v).toFixed(1)) + " Mbit/s"), csv: "Mbit/s" },
    ms: { axis: (v) => +v.toFixed(v && v < 10 ? 1 : 0) + " ms", full: (v) => (v == null ? "–" : (+v).toFixed(1) + " ms"), csv: "ms" },
  };

  // a round axis top and step: binary for bytes, decimal otherwise; about 4 gridlines
  function niceScale(max, unit, fixed) {
    if (fixed) return { top: fixed, step: fixed / 4 };
    const binary = unit === "bytes" || unit === "rate";
    if (!(max > 0)) max = binary ? 1024 : unit === "pct" ? 10 : 1;
    const base = binary ? 1024 : 10;
    const p = Math.pow(base, Math.floor(Math.log(max) / Math.log(base)));
    const mults = binary ? [1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000] : [.1, .2, .25, .5, 1, 2, 2.5, 5, 10];
    for (const m of mults) {
      const step = m * p;
      if (Math.ceil(max / step - 1e-9) <= 4) return { top: Math.ceil(max / step - 1e-9) * step, step };
    }
    return { top: max * 1.2, step: max * .3 };
  }

  // time axis: the step that fits, ticks on round local times (the browser's own time zone)
  const XSTEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800, 1209600, 2592000];
  function timeTicks(t0, t1, width) {
    const want = Math.max(2, Math.floor(width / 96)), span = Math.max(t1 - t0, 1);
    const iv = XSTEPS.find((s) => span / s <= want) || XSTEPS[XSTEPS.length - 1];
    const off = -new Date(t0 * 1000).getTimezoneOffset() * 60;   // seconds east of UTC
    const out = [];
    for (let t = Math.ceil((t0 + off) / iv) * iv - off; t <= t1 && out.length < 60; t += iv) out.push(t);
    return { iv, ticks: out };
  }
  const F_HMS = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const F_HM = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });
  // "Tue 1": some locales put the day first when weekday and day share one format
  const F_WDAY = new Intl.DateTimeFormat([], { weekday: "short" }), F_DAY = new Intl.DateTimeFormat([], { day: "numeric" });
  const F_WD = { format: (d) => `${F_WDAY.format(d)} ${F_DAY.format(d)}` };
  const F_DM = new Intl.DateTimeFormat([], { day: "numeric", month: "short" });
  const F_FULL = new Intl.DateTimeFormat([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const F_FULLS = new Intl.DateTimeFormat([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  function tickLabel(t, iv) {
    const d = new Date(t * 1000);
    if (iv >= 604800) return F_DM.format(d);
    if (iv >= 86400) return F_WD.format(d);
    if (d.getHours() === 0 && d.getMinutes() === 0 && iv >= 3600) return F_WD.format(d);
    return iv < 60 ? F_HMS.format(d) : F_HM.format(d);
  }
  const stepWord = (s) => (s <= 5 ? "5-second samples" : s < 60 ? `${s}-second averages` : s < 3600 ? `${s / 60}-minute averages`
    : s < 86400 ? `${s / 3600}-hour averages` : `${s / 86400}-day averages`);
  const spanWord = (s) => (s < 3600 ? `${Math.round(s / 60)} minutes` : s < 86400 ? `${+(s / 3600).toFixed(1)} hour${s === 3600 ? "" : "s"}` : `${+(s / 86400).toFixed(1)} day${s === 86400 ? "" : "s"}`);

  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  const bsearch = (arr, x) => { let lo = 0, hi = arr.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < x) lo = m + 1; else hi = m; } return lo; };

  /* ============================================================ TimeChart
     new SWZ.TimeChart(element, {
       id, label, unit: "pct"|"bytes"|"rate"|"load"|"count", height: 200, max: 100 (fixed top) | null,
       stacked: false, legend: true, compact: false, points: false (separate readings at uneven times, e.g. speed
       tests: a dot on each, the line never breaks, the tooltip doesn't call them averages),
       series: [{ key, name, color: "--c-user", type: "area"|"line", peak: "cpu_total_max", dash: false, info }],
       refLines: [{ value, label }], onHover(t|null) })
     .setData({ t: [...unix], data: { key: [...] }, step }, [start, end])   .append(t, { key: v }, [start, end])
     .message(text|null)   .hoverAt(t)   .csv()   .draw() */
  class TimeChart {
    constructor(host, o) {
      this.o = o = Object.assign({ unit: "pct", height: 200, stacked: false, legend: true, series: [], refLines: [] }, o);
      this.id = o.id || "tc" + ++uid; this.uid = "tc" + ++uid;
      this.frame = { t: [], data: {}, step: 5 }; this.domain = null; this.hoverI = null;
      let saved = [];
      try { saved = JSON.parse(store.get("tc." + this.id + ".off", "[]")) || []; } catch (_) { saved = []; }
      this.off = new Set(saved.filter((k) => o.series.some((s) => s.key === k)));
      host.classList.add("tc"); if (o.compact) host.classList.add("tc-compact");
      host.innerHTML = (o.legend ? `<div class="tc-legend" role="group" aria-label="${esc(o.label || "Series")}: show or hide"></div>` : "")
        + `<div class="tc-plot" tabindex="0" role="img" style="height:${o.height}px"><div class="tc-msg" hidden></div></div>`;
      this.host = host; this.plot = host.querySelector(".tc-plot"); this.msgEl = host.querySelector(".tc-msg");
      this.legendEl = host.querySelector(".tc-legend");
      const svg = this.svg = el("svg", { class: "tc-svg", "aria-hidden": "true" }, this.plot);
      const defs = el("defs", {}, svg);
      o.series.forEach((s) => {
        const g = el("linearGradient", { id: `${this.uid}-${s.key}`, x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
        el("stop", { offset: "0", style: `stop-color:var(${s.color});stop-opacity:.34` }, g);
        el("stop", { offset: "1", style: `stop-color:var(${s.color});stop-opacity:.02` }, g);
      });
      this.gGrid = el("g", { class: "tc-grid" }, svg);
      this.gPeak = el("g", { class: "tc-peaks" }, svg);
      this.gArea = el("g", { class: "tc-areas" }, svg);
      this.gLine = el("g", { class: "tc-lines" }, svg);
      this.gDots = el("g", { class: "tc-dots" }, svg);
      this.gRef = el("g", { class: "tc-ref" }, svg);
      this.gX = el("g", { class: "tc-x" }, svg);
      this.gCur = el("g", { class: "tc-cursor" }, svg);
      this.paths = {};
      o.series.forEach((s) => {
        this.paths[s.key] = {
          peak: s.peak ? el("path", { class: "tc-peak", style: `fill:var(${s.color})` }, this.gPeak) : null,
          area: s.type !== "line" ? el("path", { class: "tc-area" + (o.stacked ? " stacked" : ""), style: o.stacked ? `fill:var(${s.color})` : `fill:url(#${this.uid}-${s.key})` }, this.gArea) : null,
          line: el("path", { class: "tc-line" + (s.dash ? " dash" : "") + (s.type === "line" ? " only" : ""), style: `stroke:var(${s.color})` }, this.gLine),
        };
      });
      this.renderLegend();
      if (window.ResizeObserver) new ResizeObserver(() => this.draw()).observe(this.plot);
      this.plot.addEventListener("pointermove", (e) => this.onPointer(e));
      this.plot.addEventListener("pointerdown", (e) => this.onPointer(e));
      this.plot.addEventListener("pointerleave", () => this.clearHover(true));
      this.plot.addEventListener("keydown", (e) => this.onKey(e));
      this.plot.addEventListener("blur", () => this.clearHover(true));
      if (this.legendEl) this.legendEl.addEventListener("click", (e) => {
        const b = e.target.closest("[data-k]"); if (!b) return;
        const k = b.dataset.k, on = !this.off.has(k);
        if (on && this.o.series.filter((s) => !this.off.has(s.key)).length <= 1) { S.toast("At least one series stays on"); return; }
        if (on) this.off.add(k); else this.off.delete(k);
        store.set("tc." + this.id + ".off", JSON.stringify([...this.off]));
        this.renderLegend(); this.draw();
      });
    }
    visible() { return this.o.series.filter((s) => !this.off.has(s.key)); }
    renderLegend() {
      if (!this.legendEl) return;
      this.legendEl.innerHTML = this.o.series.map((s) => {
        const on = !this.off.has(s.key);
        return `<button type="button" class="tc-key${on ? "" : " off"}${s.dash ? " dash" : ""}" data-k="${esc(s.key)}" aria-pressed="${on}" title="${on ? "Hide" : "Show"} ${esc(s.name)}">`
          + `<i style="--k:var(${s.color})"></i><span>${esc(s.name)}</span><b class="tc-kv" data-kv="${esc(s.key)}"></b></button>`
          + (s.info ? ui.info(s.info, s.name) : "");
      }).join("");
      this.paintLegendValues();
    }
    paintLegendValues(i) {
      if (!this.legendEl) return;
      const t = this.frame.t, n = t.length; if (!n) return;
      const idx = i == null ? n - 1 : i, U = UNIT[this.o.unit];
      this.o.series.forEach((s) => {
        const b = this.legendEl.querySelector(`[data-kv="${s.key}"]`); if (!b) return;
        const v = (this.frame.data[s.key] || [])[idx];
        b.textContent = v == null ? "" : (s.unitFmt || U.full)(v).split(" · ")[0];
      });
    }
    setData(frame, domain) {
      this.frame = { t: frame.t || [], data: frame.data || {}, step: frame.step || 5 };
      this.domain = domain || (this.frame.t.length ? [this.frame.t[0], this.frame.t[this.frame.t.length - 1]] : null);
      this.draw(); this.paintLegendValues();
      if (this.hoverI != null) this.hoverI = Math.min(this.hoverI, this.frame.t.length - 1);
    }
    // a live point (from /api/live); points older than the window are dropped
    append(t, values, domain) {
      const f = this.frame, n = f.t.length;
      if (n && t <= f.t[n - 1]) return;
      f.t.push(t);
      this.o.series.forEach((s) => {
        const arr = f.data[s.key] || (f.data[s.key] = new Array(n).fill(null));
        arr.push(values[s.key] == null ? null : values[s.key]);
        if (s.peak) { const pk = f.data[s.peak] || (f.data[s.peak] = new Array(n).fill(null)); pk.push(values[s.peak] == null ? values[s.key] : values[s.peak]); }
      });
      Object.keys(f.data).forEach((k) => { while (f.data[k].length < f.t.length) f.data[k].push(null); });
      if (domain) {
        this.domain = domain;
        let cut = 0; while (cut < f.t.length - 2 && f.t[cut] < domain[0] - f.step) cut++;
        if (cut) { f.t.splice(0, cut); Object.keys(f.data).forEach((k) => f.data[k].splice(0, cut)); if (this.hoverI != null) this.hoverI = Math.max(0, this.hoverI - cut); }
      }
      this.draw(); if (this.hoverI == null) this.paintLegendValues();
    }
    message(text) {
      this.msgEl.hidden = !text; this.msgEl.textContent = text || "";
      this.host.classList.toggle("tc-empty", !!text);
    }
    geom() {
      const W = this.plot.clientWidth, H = this.plot.clientHeight;
      const c = this.o.compact;
      const left = c ? 0 : this.o.unit === "rate" ? 66 : this.o.unit === "mbps" ? 78 : this.o.unit === "bytes" ? 58 : this.o.unit === "ms" ? 48 : 38;
      return { W, H, l: left, r: c ? 0 : 8, t: c ? 4 : 10, b: c ? 2 : 22 };
    }
    // y value of each visible series at index i (stacked: the running total)
    stackAt(i) {
      const out = {}; let acc = 0;
      this.visible().forEach((s) => {
        const v = (this.frame.data[s.key] || [])[i];
        if (this.o.stacked && s.type !== "line") { acc += v || 0; out[s.key] = v == null ? null : acc; }
        else out[s.key] = v == null ? null : v;
      });
      return out;
    }
    scaleMax() {
      const f = this.frame, vis = this.visible(); let m = 0;
      const lo = this.domain ? bsearch(f.t, this.domain[0]) : 0;
      for (let i = lo; i < f.t.length; i++) {
        const st = this.stackAt(i);
        vis.forEach((s) => {
          const v = st[s.key]; if (v != null && v > m) m = v;
          if (s.peak && !this.o.stacked) { const p = (f.data[s.peak] || [])[i]; if (p != null && p > m) m = p; }
        });
      }
      (this.o.refLines || []).forEach((r) => { if (r.value != null && r.value <= m * 1.6 && r.value > m) m = r.value; });
      return niceScale(m * 1.04, this.o.unit, this.o.max);
    }
    draw() {
      const g = this.geom(); if (!g.W || !g.H) return;
      const f = this.frame, n = f.t.length;
      this.svg.setAttribute("viewBox", `0 0 ${g.W} ${g.H}`); this.svg.setAttribute("width", g.W); this.svg.setAttribute("height", g.H);
      const [d0, d1] = this.domain || (n ? [f.t[0], f.t[n - 1]] : [0, 1]);
      const pw = g.W - g.l - g.r, ph = g.H - g.t - g.b, sc = this.scaleMax();
      const X = (t) => g.l + ((t - d0) / Math.max(d1 - d0, 1)) * pw;
      const Y = (v) => g.t + ph - (Math.max(0, Math.min(v, sc.top)) / sc.top) * ph;
      this.X = X; this.Y = Y; this.g = g; this.sc = sc;
      // grid + y labels
      let grid = "";
      for (let v = 0; v <= sc.top + 1e-9; v += sc.step) {
        const y = Math.round(Y(v)) + .5;
        grid += `<line x1="${g.l}" x2="${g.W - g.r}" y1="${y}" y2="${y}" class="${v === 0 ? "base" : ""}"/>`;
        if (!this.o.compact) grid += `<text x="${g.l - 8}" y="${y}" class="tc-yl">${esc(UNIT[this.o.unit].axis(v))}</text>`;
      }
      this.gGrid.innerHTML = grid;
      // time axis
      let xs = "";
      if (!this.o.compact) {
        // labels are about 6.3 px a character: thin the ticks so none overlap or leave the chart
        const probe = tickLabel(d0, timeTicks(d0, d1, pw).iv).length * 6.3 + 16;
        const { iv, ticks } = timeTicks(d0, d1, Math.min(pw, pw * 96 / probe));
        let right = -1e9;
        ticks.forEach((t) => {
          const x = Math.round(X(t)) + .5, lab = tickLabel(t, iv), w = lab.length * 6.3;
          let left = x - w / 2, anchor = "middle";
          if (left < g.l - 6) { anchor = "start"; left = x; }
          if (left + w > g.W) { anchor = "end"; left = x - w; }
          xs += `<line x1="${x}" x2="${x}" y1="${g.t}" y2="${g.t + ph}"/>`;
          if (left < right + 10) return;
          right = left + w;
          xs += `<text x="${x}" y="${g.H - 6}" text-anchor="${anchor}">${esc(lab)}</text>`;
        });
      }
      this.gX.innerHTML = xs;
      // reference lines (e.g. the number of CPU threads on the load chart)
      this.gRef.innerHTML = (this.o.refLines || []).filter((r) => r.value != null && r.value <= sc.top).map((r) => {
        const y = Math.round(Y(r.value)) + .5;
        return `<line x1="${g.l}" x2="${g.W - g.r}" y1="${y}" y2="${y}"/><text x="${g.W - g.r - 4}" y="${y - 5}">${esc(r.label)}</text>`;
      }).join("");
      // series: segments break at gaps (collector stopped) and missing values
      const gap = this.o.points ? Infinity : Math.max(f.step || 5, 2) * 2.6;
      const segs = [];
      let s0 = 0;
      for (let i = 1; i <= n; i++) if (i === n || f.t[i] - f.t[i - 1] > gap) { segs.push([s0, i - 1]); s0 = i; }
      const vis = new Set(this.visible().map((s) => s.key));
      const st = []; for (let i = 0; i < n; i++) st.push(this.stackAt(i));
      let below = null;
      this.o.series.forEach((s) => {
        const p = this.paths[s.key], on = vis.has(s.key);
        [p.area, p.line, p.peak].forEach((e) => { if (e) e.style.display = on ? "" : "none"; });
        if (!on) return;
        let line = "", area = "", peak = "";
        const stacked = this.o.stacked && s.type !== "line";
        this._k = s.key;
        segs.forEach(([a, b]) => {
          let pts = [];
          for (let i = a; i <= b; i++) {
            const v = st[i][s.key];
            if (v == null) { if (pts.length) { ({ line, area } = this.emit(pts, line, area, stacked, below, st, Y, g)); pts = []; } continue; }
            pts.push(i);
          }
          if (pts.length) ({ line, area } = this.emit(pts, line, area, stacked, below, st, Y, g));
          if (s.peak && !this.o.stacked) {
            const pk = f.data[s.peak] || [];
            let top = "", bot = "";
            for (let i = a; i <= b; i++) {
              const v = (f.data[s.key] || [])[i], q = pk[i];
              if (v == null || q == null) continue;
              top += (top ? "L" : "M") + X(f.t[i]).toFixed(1) + "," + Y(Math.max(q, v)).toFixed(1);
              bot = "L" + X(f.t[i]).toFixed(1) + "," + Y(v).toFixed(1) + bot;
            }
            if (top) peak += top + bot + "Z";
          }
        });
        p.line.setAttribute("d", line || "M0,0");
        if (p.area) p.area.setAttribute("d", area || "M0,0");
        if (p.peak) p.peak.setAttribute("d", peak || "M0,0");
        if (stacked) below = s.key;
      });
      let dots = "";
      if (this.o.points && n <= 800) this.visible().forEach((s) => {
        for (let i = 0; i < n; i++) {
          const v = st[i][s.key];
          if (v != null) dots += `<circle cx="${X(f.t[i]).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="${n > 120 ? 2 : 3}" style="fill:var(${s.color})"/>`;
        }
      });
      this.gDots.innerHTML = dots;
      this.drawCursor();
      this.plot.setAttribute("aria-label", this.summary());
    }
    // one run of consecutive points of series this._k -> its line and area path pieces
    emit(idx, line, area, stacked, below, st, Y) {
      const X = this.X, t = this.frame.t, key = this._k;
      let l = "";
      idx.forEach((i, j) => { l += (j ? "L" : "M") + X(t[i]).toFixed(1) + "," + Y(st[i][key]).toFixed(1); });
      line += l;
      if (this.paths[key].area) {
        let base = "";
        for (let j = idx.length - 1; j >= 0; j--) {
          const i = idx[j], b = stacked && below ? st[i][below] || 0 : 0;
          base += "L" + X(t[i]).toFixed(1) + "," + Y(b).toFixed(1);
        }
        area += l + base + "Z";
      }
      return { line, area };
    }
    summary() {
      const U = UNIT[this.o.unit], f = this.frame, d = this.domain;
      const parts = this.visible().map((s) => {
        const vals = (f.data[s.key] || []).filter((v, i) => v != null && (!d || f.t[i] >= d[0]));
        if (!vals.length) return null;
        const avg = vals.reduce((a, b) => a + b, 0) / vals.length, mx = Math.max(...vals);
        return `${s.name} average ${U.full(avg).split(" · ")[0]}, peak ${U.full(mx).split(" · ")[0]}`;
      }).filter(Boolean);
      return `${this.o.label || "Chart"}${d ? `, ${spanWord(d[1] - d[0])} to ${F_FULL.format(new Date(d[1] * 1000))}` : ""}. ${parts.join("; ") || "No data."}`
        + " Use the arrow keys to read values.";
    }
    onPointer(e) {
      const n = this.frame.t.length; if (!n || !this.g) return;
      const z = S.zoom(), r = this.plot.getBoundingClientRect();
      const x = (e.clientX - r.left) / z, g = this.g;
      if (x < g.l - 4 || x > g.W - g.r + 4) { this.clearHover(true); return; }
      const [d0, d1] = this.domain || [this.frame.t[0], this.frame.t[n - 1]];
      const t = d0 + ((x - g.l) / (g.W - g.l - g.r)) * (d1 - d0);
      this.setHover(this.nearest(t), e.clientX, e.clientY);
    }
    nearest(t) {
      const ts = this.frame.t; let i = bsearch(ts, t);
      if (i > 0 && Math.abs(ts[i - 1] - t) < Math.abs(ts[i] - t)) i--;
      return i;
    }
    setHover(i, cx, cy, quiet) {
      this.hoverI = i; this.drawCursor(); this.paintLegendValues(i);
      if (!quiet) {
        if (cx == null) { const r = this.plot.getBoundingClientRect(), z = S.zoom(); cx = r.left + this.X(this.frame.t[i]) * z; cy = r.top + 20 * z; }
        S.tip.show(this.tipHTML(i), cx, cy);
        if (this.o.onHover) this.o.onHover(this.frame.t[i]);
      }
    }
    hoverAt(t) { if (t == null || !this.frame.t.length) { this.clearHover(false); return; } this.setHover(this.nearest(t), null, null, true); }
    clearHover(own) {
      if (this.hoverI == null) return;
      this.hoverI = null; this.drawCursor(); this.paintLegendValues();
      if (own) { S.tip.hide(); if (this.o.onHover) this.o.onHover(null); }
    }
    drawCursor() {
      const i = this.hoverI, f = this.frame;
      if (i == null || i >= f.t.length || !this.g) { this.gCur.innerHTML = ""; return; }
      const x = this.X(f.t[i]), g = this.g, st = this.stackAt(i);
      let h = `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${g.t}" y2="${g.H - g.b}"/>`;
      this.visible().forEach((s) => { const v = st[s.key]; if (v != null) h += `<circle cx="${x.toFixed(1)}" cy="${this.Y(v).toFixed(1)}" r="4" style="fill:var(${s.color})"/>`; });
      this.gCur.innerHTML = h;
    }
    tipHTML(i) {
      const f = this.frame, U = UNIT[this.o.unit], t = f.t[i];
      const when = (f.step || 5) < 60 && !this.o.points ? F_FULLS.format(new Date(t * 1000)) : F_FULL.format(new Date(t * 1000));
      let h = `<div class="t-title">${esc(this.o.when ? this.o.when(t, i) : when)}${f.step > 5 && !this.o.points ? ` · ${esc(stepWord(f.step).replace(" averages", " average"))}` : ""}</div>`;
      let total = 0, any = false;
      this.visible().forEach((s) => {
        const v = (f.data[s.key] || [])[i];
        if (v != null && this.o.stacked && s.type !== "line") { total += v; any = true; }
        const pk = s.peak ? (f.data[s.peak] || [])[i] : null;
        h += `<div class="t-row"><span><i class="dot" style="background:var(${s.color})"></i>${esc(s.name)}</span><b>${esc((s.unitFmt || U.full)(v))}</b></div>`;
        if (pk != null && v != null && pk > v * 1.05 && f.step > 5) h += `<div class="t-row t-peak"><span>peak</span><b>${esc(U.full(pk).split(" · ")[0])}</b></div>`;
      });
      if (this.o.stacked && any && this.visible().length > 1) h += `<div class="t-row t-total"><span>Total</span><b>${esc(U.full(total))}</b></div>`;
      return h;
    }
    onKey(e) {
      const n = this.frame.t.length; if (!n) return;
      let i = this.hoverI == null ? n - 1 : this.hoverI;
      if (e.key === "ArrowLeft") i -= e.shiftKey ? 10 : 1;
      else if (e.key === "ArrowRight") i += e.shiftKey ? 10 : 1;
      else if (e.key === "Home") i = 0;
      else if (e.key === "End") i = n - 1;
      else if (e.key === "Escape") { this.clearHover(true); return; }
      else return;
      e.preventDefault();
      this.setHover(Math.max(0, Math.min(n - 1, i)));
    }
    csv(name) {
      const f = this.frame, d = this.domain, U = UNIT[this.o.unit];
      const cols = this.o.series.map((s) => s.key).concat(this.o.series.filter((s) => s.peak).map((s) => s.peak));
      const names = this.o.series.map((s) => `${s.name} (${U.csv})`).concat(this.o.series.filter((s) => s.peak).map((s) => `${s.name} peak (${U.csv})`));
      const rows = [["time_utc", "local_time"].concat(names).map(csvCell).join(",")];
      f.t.forEach((t, i) => {
        if (d && (t < d[0] - (f.step || 0) || t > d[1])) return;
        const dt = new Date(t * 1000);
        rows.push([dt.toISOString(), dt.toLocaleString()].concat(cols.map((k) => { const v = (f.data[k] || [])[i]; return v == null ? "" : +(+v).toFixed(3); })).map(csvCell).join(","));
      });
      return (name ? `# ${name}\n` : "") + rows.join("\n") + "\n";
    }
  }
  const csvCell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

  /* ============================================================ MetricPanel
     A card with the telemetry toolbar (pause, earlier / later, zoom, range, updated, CSV, full screen) over
     one or more TimeCharts that share the time window. Data: /api/metrics (history) and, for windows of an
     hour or less, the 2-second /api/live numbers glass.js already loads (bus "live").
     new SWZ.MetricPanel({ id, title, subtitle, info, icon, tone, span, series: "cpu,load", range: "1h",
       charts: [TimeChart options + { title, info }], derive(row) -> extra keys, live(liveData) -> { key: v },
       footer(el) -> called once with a container below the charts }) .card .start() .stop() .load() */
  const RANGES = [["5m", 300, "5 minutes"], ["15m", 900, "15 minutes"], ["1h", 3600, "1 hour"], ["6h", 21600, "6 hours"],
    ["24h", 86400, "24 hours"], ["7d", 604800, "7 days"], ["30d", 2592000, "30 days"]];
  const MIN_SPAN = 60, MAX_SPAN = 400 * 86400;
  const tok = (span) => { const r = RANGES.find((x) => x[1] === span); return r ? r[0] : span % 60 ? span + "s" : span / 60 + "m"; };

  class MetricPanel {
    constructor(o) {
      this.o = o;
      const saved = +store.get("mp." + o.id + ".span", 0);
      this.span = saved >= MIN_SPAN && saved <= MAX_SPAN ? saved : (RANGES.find((r) => r[0] === (o.range || "1h")) || RANGES[2])[1];
      this.end = null; this.paused = false; this.timer = 0; this.req = 0; this.resp = null; this.running = false;
      const tb = (act, name, title, extra) => `<button type="button" class="tb" data-act="${act}" title="${esc(title)}" aria-label="${esc(title)}"${extra || ""}>${icon(name, 16)}</button>`;
      const tools = `<div class="mp-tools" role="toolbar" aria-label="${esc(o.title)} chart controls">`
        + `<span class="tb-grp">${tb("pause", "pause", "Pause live updates", ' aria-pressed="false"')}${tb("back", "back", "Earlier: move back one window")}${tb("fwd", "forward", "Later: move forward one window")}</span>`
        + `<span class="tb-grp">${tb("zin", "zoomin", "Zoom in: half the time range")}${tb("zout", "zoomout", "Zoom out: twice the time range")}</span>`
        + `<span class="mp-ranges" role="radiogroup" aria-label="Time range">${RANGES.map(([k, , name]) => `<button type="button" role="radio" data-r="${k}" aria-label="${name}" aria-checked="false">${k}</button>`).join("")}</span>`
        + `<span class="tb-grp">${tb("csv", "download", "Download the data shown (CSV)")}${tb("fs", "expand", "Full screen")}</span></div>`;
      const card = this.card = ui.card({ id: o.id, title: o.title, subtitle: o.subtitle, info: o.info, icon: o.icon, tone: o.tone, span: o.span || 12, tools, cls: "mp" });
      card.body.innerHTML = `<div class="mp-win"><span class="mp-wtext"></span><button type="button" class="mp-live pill pop-mini" hidden>Back to live</button><span class="grow"></span><span class="mp-src muted"></span></div>`
        + o.charts.map((c, i) => `<div class="mp-chart">${c.title ? `<div class="sub-head mp-sub"><span>${esc(c.title)}${c.info ? ui.info(c.info, c.title) : ""}</span>${c.note ? `<span class="muted">${esc(c.note)}</span>` : ""}</div>` : ""}<div class="mp-c" data-i="${i}"></div></div>`).join("")
        + `<div class="mp-foot"></div>`;
      this.charts = o.charts.map((c, i) => new TimeChart(card.body.querySelector(`.mp-c[data-i="${i}"]`), Object.assign({}, c, {
        id: o.id + "-" + i, label: c.label || c.title || o.title,
        onHover: (t) => this.charts.forEach((ch, j) => { if (j !== i) ch.hoverAt(t); }),
      })));
      this.wText = card.querySelector(".mp-wtext"); this.src = card.querySelector(".mp-src");
      this.liveBtn = card.querySelector(".mp-live");
      this.liveBtn.addEventListener("click", () => { this.end = null; this.paused = false; this.load(); });
      if (o.footer) o.footer(card.querySelector(".mp-foot"), this);
      card.querySelector(".mp-tools").addEventListener("click", (e) => this.onTool(e));
      card.addEventListener("keydown", (e) => { if (e.key === "Escape" && card.classList.contains("mp-fs")) this.fullscreen(false); });
      document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && card.classList.contains("mp-fs") && this.fsApi) this.fullscreen(false, true); });
      this.paintTools();
    }
    get live() { return this.end == null; }
    onTool(e) {
      const b = e.target.closest("button"); if (!b) return;
      const now = this.now();
      if (b.dataset.r) { this.span = RANGES.find((r) => r[0] === b.dataset.r)[1]; this.end = null; this.paused = false; this.saveSpan(); }
      else switch (b.dataset.act) {
        case "pause":
          this.paused = !this.paused;
          if (this.paused && this.live) this.end = this.lastT() || now;   // freeze the window where it is
          else if (!this.paused && this.end != null && now - this.end < this.span / 4) this.end = null;
          S.toast(this.paused ? "Paused: the chart stays as it is" : "Live updates on"); break;
        case "back": this.end = (this.end == null ? now : this.end) - this.span; this.paused = false; break;
        case "fwd":
          if (this.end == null) return;
          this.end += this.span; if (this.end >= now - 5) this.end = null; break;
        case "zin": case "zout": {
          const mid = (this.end == null ? now : this.end) - this.span / 2;
          this.span = Math.round(Math.max(MIN_SPAN, Math.min(MAX_SPAN, b.dataset.act === "zin" ? this.span / 2 : this.span * 2)));
          if (this.end != null) { this.end = Math.round(mid + this.span / 2); if (this.end >= now - 5) this.end = null; }
          this.saveSpan(); break;
        }
        case "csv": this.download(); return;
        case "fs": this.fullscreen(!this.card.classList.contains("mp-fs")); return;
        default: return;
      }
      this.paintTools(); this.load();
    }
    saveSpan() { store.set("mp." + this.o.id + ".span", String(this.span)); }
    now() { const r = this.resp; return r && r.now ? r.now + (Date.now() - this.fetchedAt) / 1000 : Date.now() / 1000; }
    lastT() { const t = this.charts[0].frame.t; return t.length ? t[t.length - 1] : null; }
    paintTools() {
      const q = (s) => this.card.querySelector(s);
      const p = q('[data-act="pause"]');
      p.setAttribute("aria-pressed", String(this.paused)); p.innerHTML = icon(this.paused ? "play" : "pause", 16);
      p.title = this.paused ? "Resume live updates" : "Pause live updates"; p.setAttribute("aria-label", p.title);
      q('[data-act="fwd"]').disabled = this.end == null;
      q('[data-act="zin"]').disabled = this.span <= MIN_SPAN;
      q('[data-act="zout"]').disabled = this.span >= MAX_SPAN;
      this.card.querySelectorAll(".mp-ranges [data-r]").forEach((b) => {
        const on = RANGES.find((r) => r[0] === b.dataset.r)[1] === this.span && this.end == null;
        b.setAttribute("aria-checked", String(on));
      });
      this.liveBtn.hidden = this.end == null && !this.paused;
      this.card.classList.toggle("mp-paused", this.paused || this.end != null);
    }
    windowText(r) {
      const step = r && r.step ? " · " + stepWord(r.step) : "";
      if (this.end == null && !this.paused) return `Last ${spanWord(this.span)}${step}`;
      const a = new Date((this.end - this.span) * 1000), b = new Date(this.end * 1000);
      const same = a.toDateString() === b.toDateString();
      return `${F_FULL.format(a)} – ${same ? F_HM.format(b) : F_FULL.format(b)}${this.paused ? " · paused" : ""}${step}`;
    }
    // start / stop with the page (onShow / onHide): no requests while the page isn't open
    start() {
      if (this.running) return;
      this.running = true;
      this.subs = [S.bus.on("live", (d) => this.onLive(d)), S.bus.on("refresh", () => this.load())];
      this.load();
    }
    stop() { this.running = false; clearTimeout(this.timer); (this.subs || []).forEach((off) => off()); this.subs = null; }
    async load() {
      clearTimeout(this.timer);
      const my = ++this.req;
      this.paintTools();
      const q = `range=${encodeURIComponent(tok(this.span))}&series=${encodeURIComponent(this.o.series)}` + (this.end != null ? `&end=${Math.round(this.end)}` : "");
      let r;
      try { r = await S.getJSON((S.api.metrics || S.url("api/metrics")) + "?" + q); }
      catch (e) { if (my !== this.req) return; this.charts.forEach((c) => c.message(`Couldn't load the history (${e.message}).`)); this.schedule(30000); return; }
      if (my !== this.req) return;              // a newer request (range changed) is on its way
      this.resp = r; this.fetchedAt = Date.now();
      const domain = [r.start, r.end];
      if (!r.available) {
        this.charts.forEach((c) => { c.setData({ t: [], data: {}, step: 5 }, domain); c.message(r.message || "History isn't available."); });
        this.src.textContent = "";
      } else {
        const frame = { t: r.t, data: Object.assign({}, r.data), step: r.step };
        if (this.o.derive) {
          const keys = Object.keys(r.data);
          r.t.forEach((_, i) => {
            const row = {}; keys.forEach((k) => (row[k] = r.data[k][i]));
            const extra = this.o.derive(row, r);
            Object.keys(extra).forEach((k) => { (frame.data[k] = frame.data[k] || []).push(extra[k]); });
          });
        }
        this.charts.forEach((c) => { c.setData(frame.t.length ? JSON.parse(JSON.stringify(frame)) : frame, domain); c.message(r.empty ? r.message : null); });
        this.src.textContent = r.stale ? "showing the last answer: the history is busy" : `${r.t.length} points`;
        this.src.title = `Read from the ${r.tier === "raw" ? "5-second" : r.tier === "m1" ? "1-minute" : r.tier === "h1" ? "1-hour" : "1-day"} history`;
      }
      this.wText.textContent = this.windowText(r);
      ui.setStamp(this.card.stampEl, r.available && r.last ? r.last : Math.round(this.now()));
      if (this.o.onData) this.o.onData(r, this);
      // live windows refresh; a window in the past or a paused one stays as it is
      if (this.end == null && !this.paused) this.schedule(this.span <= 3600 ? 30000 : this.span <= 86400 ? 60000 : 300000);
    }
    schedule(ms) { clearTimeout(this.timer); if (this.running) this.timer = setTimeout(() => this.load(), ms); }
    onLive(d) {
      if (!this.running || this.paused || this.end != null || this.span > 3600 || !this.o.live || !this.resp || !this.resp.available) return;
      const v = this.o.live(d); if (!v || !d.ts) return;
      const t = d.ts, domain = [t - this.span, t];
      this.charts.forEach((c) => c.append(t, v, domain));
      ui.setStamp(this.card.stampEl, t);
    }
    download() {
      const name = `${this.o.title} · ${this.windowText(this.resp)}`;
      const text = this.charts.map((c, i) => c.csv(this.o.charts[i].title || this.o.title)).join("\n");
      const blob = new Blob([text], { type: "text/csv" }), a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `swizzin-${this.o.id}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      S.toast(`Downloaded ${name}`);
    }
    fullscreen(on, fromApi) {
      const c = this.card, b = c.querySelector('[data-act="fs"]');
      c.classList.toggle("mp-fs", on);
      b.innerHTML = icon(on ? "collapse" : "expand", 16); b.title = on ? "Leave full screen" : "Full screen"; b.setAttribute("aria-label", b.title);
      if (on) {
        this.fsApi = false;
        if (c.requestFullscreen) c.requestFullscreen().then(() => { this.fsApi = true; }).catch(() => {});
        b.focus();
      } else if (!fromApi && document.fullscreenElement === c && document.exitFullscreen) document.exitFullscreen().catch(() => {});
      requestAnimationFrame(() => this.charts.forEach((ch) => ch.draw()));
    }
  }

  Object.assign(S, { TimeChart, MetricPanel, chartUnits: UNIT, niceScale, timeTicks, METRIC_RANGES: RANGES });

  /* ------------------------------------------------------------ the standard history panels
     SWZ.telemetry.panel("cpu" | "mem" | "net" | "disk", overrides) builds a MetricPanel from these: CPU & Memory,
     Storage (disk I/O) and Network use them, so a chart reads the same wherever it is. */
  const threads = () => (((bus.last("system") || {}).data || {}).cpu_threads) || null;
  const disksSum = (io, k) => Object.keys(io || {}).filter((n) => !/^md/.test(n)).reduce((a, n) => a + (io[n][k] || 0), 0);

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

  // Disk I/O: right now and the busiest disks under the chart (Storage)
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
  S.telemetry = { panel, DEF, diskFooter };
})();

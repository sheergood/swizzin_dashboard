/* Network, Speed tests tab (#/network/speed; #/netperf is an alias): speed tests from the server to M-Lab, by hand
   or on a schedule, with live gauges and a console while one runs, and the history of every test. Speed tests are
   run only here: the Specs popover and the Dashboard show the last result and link here. Data: /api/netperf (core/netperf.py); the test itself is
   core/speedtest.py + core/ndt7.py. #/network/speed/run starts one. The tab itself is drawn by page-network.js. */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages, { esc, fmt, ui, bus, icon, store } = S;
  if (!S.admin) return;

  const API = S.url("api/netperf");
  const PHASES = [["locate", "Connecting"], ["download", "Download"], ["upload", "Upload"], ["done", "Done"]];
  const PHASE_TEXT = { locate: "Connecting: asking M-Lab for a test server…", download: "Testing download…", upload: "Testing upload…" };
  const RANGES = [["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"], ["365d", "1 year"], ["all", "All"]];
  const st = {
    el: null, data: null, run: null, shown: false, timer: 0, runTimer: 0, loadingRun: false, servers: null,
    page: 1, per: +store.get("np.per", 25) || 25, trigger: "", range: store.get("np.range", "30d"),
    logCut: 0, charts: [], dirty: false, pending: false, justRan: false,
  };
  const q = (sel) => st.el && st.el.querySelector(sel);

  /* ------------------------------------------------------------ formatting */
  const mbit = (v) => (v == null ? "–" : v >= 1000 ? (v / 1000).toFixed(2) : v >= 100 ? String(Math.round(v)) : (+v).toFixed(1));
  const mbitUnit = (v) => (v != null && v >= 1000 ? "Gbit/s" : "Mbit/s");
  const mbitFull = (v) => (v == null ? "–" : `${mbit(v)} ${mbitUnit(v)}`);
  const msFull = (v) => (v == null ? "–" : `${(+v).toFixed(v < 10 ? 1 : 0)} ms`);
  const when = (t) => (t ? new Date(t * 1000).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "–");
  const clock = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const until = (t) => { const s = t - Date.now() / 1000; return s <= 60 ? "within a minute" : "in " + fmt.dur(s); };
  const place = (r) => [r && r.city, r && r.country].filter(Boolean).join(", ");
  const flag = (cc) => (S.flags && /^[A-Za-z]{2}$/.test(cc || "") ? `<img class="flag" src="${esc(S.flags + cc.toLowerCase())}.svg" width="16" height="12" alt="" aria-hidden="true">` : "");
  const shortMachine = (m) => String(m || "").replace(/\.(mlab-oti|mlab-staging|mlab-sandbox)?\.?measurement-lab\.org$/, "").replace(/\.measurement-lab\.org$/, "");
  const portMbps = () => { const s = (bus.last("system") || {}).data || {}; return s.link_speed > 0 ? s.link_speed : null; };

  /* ------------------------------------------------------------ gauges (270° arcs) */
  const ARC = 2 * Math.PI * 50, SWEEP = ARC * 0.75;
  const STEPS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 40000, 100000];
  const LAT_STEPS = [10, 25, 50, 100, 250, 500, 1000, 2500];
  function gaugeHTML(id, label, unit, color, info) {
    return `<div class="spd-gauge" id="${id}" style="--g:var(${color})">
      <div class="spd-g-dial"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="spd-g-track" cx="60" cy="60" r="50" stroke-dasharray="${SWEEP.toFixed(2)} ${ARC.toFixed(2)}"/>`
      + `<circle class="spd-g-arc" cx="60" cy="60" r="50" stroke-dasharray="0 ${ARC.toFixed(2)}"/></svg>`
      + `<div class="spd-g-val"><b>–</b><small>${esc(unit)}</small></div></div>`
      + `<div class="spd-g-label">${esc(label)}${ui.info(info, label)}</div><div class="spd-g-sub">&nbsp;</div></div>`;
  }
  function setGauge(id, v, top, unit, sub, live) {
    const g = q("#" + id); if (!g) return;
    const frac = v == null || !top ? 0 : Math.max(0, Math.min(1, v / top));
    g.querySelector(".spd-g-arc").setAttribute("stroke-dasharray", `${(SWEEP * frac).toFixed(2)} ${ARC.toFixed(2)}`);
    g.querySelector(".spd-g-arc").style.opacity = frac > 0.002 ? "" : "0";     // a zero-length round cap would still draw a dot
    g.querySelector(".spd-g-val b").textContent = v == null ? "–" : unit === "ms" ? (+v).toFixed(v < 10 ? 1 : 0) : mbit(v);
    g.querySelector(".spd-g-val small").textContent = unit === "ms" ? "ms" : mbitUnit(v);
    g.querySelector(".spd-g-sub").innerHTML = sub || "&nbsp;";
    g.classList.toggle("live", !!live);
    g.setAttribute("aria-label", `${g.querySelector(".spd-g-label").textContent.trim()}: ${v == null ? "no value" : unit === "ms" ? msFull(v) : mbitFull(v)}`);
  }
  const topFor = (v, steps, fixed) => (fixed && (v || 0) <= fixed ? fixed : steps.find((s) => s >= (v || 0) * 1.08) || steps[steps.length - 1]);

  /* ------------------------------------------------------------ the run card */
  function paintRun() {
    const r = st.run; if (!r || !q("#npRun")) return;
    const last = r.last, running = !!r.running, elsewhere = !!r.running_elsewhere;
    const btn = q("#npRunBtn"), sel = q("#npServer");
    btn.disabled = running || elsewhere || r.cooldown > 0 || st.pending;
    btn.innerHTML = `${icon("speed", 16)}<span>${running ? "Testing…" : "Run test now"}</span>`;
    sel.disabled = running;
    q("#npWait").textContent = !running && !elsewhere && r.cooldown > 0 ? `Available again in ${Math.ceil(r.cooldown / 60)} min (at most one test every ${Math.round(((st.data && st.data.limits.cooldown) || 600) / 60)} minutes).` : "";
    // phase line and steps
    const ph = running ? r.phase : r.finished && !r.error && st.justRan ? "done" : null;
    let text;
    if (running) text = PHASE_TEXT[r.phase] || "Starting…";
    else if (elsewhere) text = "A test started from another panel window or process is running.";
    else if (r.error) text = `Last test failed: ${r.error}`;
    else if (ph === "done") text = "Done.";
    else text = last ? `Idle. Last test ${fmt.agoTs(last.at)}: press Run test now to measure again.` : "Idle: press Run test now to begin.";
    const pt = q("#npPhase");
    pt.textContent = text; pt.classList.toggle("err", !running && !!r.error);
    const idx = PHASES.findIndex((p) => p[0] === ph);
    q("#npSteps").querySelectorAll("li").forEach((li, i) => {
      li.className = idx < 0 ? "" : i < idx ? "on" : i === idx ? (ph === "done" ? "on" : "now") : "";
      li.setAttribute("aria-current", i === idx && running ? "step" : "false");
    });
    // gauges: live while running; the last result otherwise
    const port = portMbps();
    if (running) {
      const d = r.down != null ? r.down : null, u = r.up != null ? r.up : null;
      setGauge("npGDown", d, topFor(d, STEPS, port), "mbps", r.phase === "download" ? "measuring…" : d != null ? "measured" : "waiting", r.phase === "download");
      setGauge("npGUp", u, topFor(u, STEPS, port), "mbps", r.phase === "upload" ? "measuring…" : "waiting", r.phase === "upload");
      setGauge("npGLat", r.rtt, topFor(r.rtt, LAT_STEPS), "ms", r.rtt != null ? "round trip now" : "waiting", r.phase !== "locate");
    } else if (last) {
      const ago = `last test · ${fmt.agoTs(last.at)}`;
      setGauge("npGDown", last.download, topFor(last.download, STEPS, port), "mbps", port ? `${Math.round(Math.min(last.download || 0, port) / port * 100)}% of the ${port >= 1000 ? port / 1000 + " Gbit/s" : port + " Mbit/s"} port` : ago);
      setGauge("npGUp", last.upload, topFor(last.upload, STEPS, port), "mbps", ago);
      setGauge("npGLat", last.latency_ms, topFor(last.latency_ms, LAT_STEPS), "ms", last.jitter_ms != null ? `jitter ${msFull(last.jitter_ms)}` : "lowest round trip");
    } else ["npGDown", "npGUp", "npGLat"].forEach((id) => setGauge(id, null, 1, id === "npGLat" ? "ms" : "mbps", "no test yet"));
    // result summary
    const res = q("#npResult");
    const srv = running ? r.server : last && last.server;
    if (running) {
      res.innerHTML = ui.kv([
        ["Server", srv ? `${flag(srv.country)}<code>${esc(shortMachine(srv.machine))}</code>` : r.requested ? `<code>${esc(shortMachine(r.requested))}</code> (asked for)` : "finding one…"],
        ["Location", srv ? esc(place(srv) || "–") : "–"],
        ["Started", `${esc(clock(r.started))} · ${r.trigger === "scheduled" ? "scheduled" : "manual"}`],
      ]);
    } else if (last) {
      res.innerHTML = ui.kv([
        ["Server", srv ? `${flag(srv.country)}<code title="${esc(srv.machine || "")}">${esc(shortMachine(srv.machine))}</code>` : "–", "The M-Lab machine that answered. Each test uses one nearby server; M-Lab's locate service picks it unless you choose one."],
        ["Location", esc(place(srv) || "–")],
        ["Time", `${esc(when(last.at))} <span class="muted">${esc(fmt.agoTs(last.at))}</span>`],
        ["Started by", last.trigger === "scheduled" ? "the schedule" : "you (manual)"],
        ["Data moved", last.bytes ? fmt.bytes(last.bytes) : "–", "Download and upload together. A test runs about 10 seconds each way at full speed."],
        ["Upload measured by", last.upload_measured_by === "server" ? "the M-Lab server" : last.upload_measured_by === "client" ? "this server (sent)" : "–",
          "The upload speed is what the M-Lab server says arrived, when it reports it; otherwise what this server sent."],
      ]);
    } else res.innerHTML = "";
    res.hidden = !running && !last;
    paintLog();
  }
  function logLines() {
    const r = st.run || {};
    return (r.log || []).filter((l) => l[0] > st.logCut);
  }
  function paintLog() {
    const pre = q("#npLog"); if (!pre) return;
    const lines = logLines();
    const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8;
    const text = lines.map((l) => `[${clock(l[0])}] ${l[1]}`).join("\n");
    if (pre.dataset.sig !== text) {
      pre.dataset.sig = text;
      pre.innerHTML = lines.length ? lines.map((l) => `<span class="spd-l"><time>${esc(clock(l[0]))}</time> ${esc(l[1])}</span>`).join("")
        : `<span class="spd-l-empty">No console output yet. Run a test to see its progress here.</span>`;
      if (atEnd || st.run.running) pre.scrollTop = pre.scrollHeight;
    }
    q("#npLogCount").textContent = lines.length ? `${lines.length} line${lines.length === 1 ? "" : "s"}` : "";
  }

  /* ------------------------------------------------------------ KPIs and empty state */
  function paintTop() {
    const d = st.data; if (!d) return;
    const total = d.history.total, running = st.run && st.run.running;
    q("#npEmpty").hidden = total > 0 || running;
    q("#npKpis").hidden = total === 0 && !running;
    const last = (st.run && st.run.last) || null, sm = d.summary || {};
    const k = (id, v, f, s1, s2) => {
      const el = q("#spd-k-" + id); if (!el) return;
      el.querySelector(".kpi-num").textContent = v == null ? "–" : f(v);
      el.querySelector(".kpi-s1").innerHTML = s1 || "&nbsp;"; el.querySelector(".kpi-s2").innerHTML = s2 || "&nbsp;";
    };
    k("down", last && last.download, mbit, last ? `<b>${mbitUnit(last.download)}</b> · last test` : "no test yet", sm.down_median != null ? `30-day median ${mbitFull(sm.down_median)}` : "");
    q("#spd-k-down .kpi-unit").textContent = "";
    k("up", last && last.upload, mbit, last ? `<b>${mbitUnit(last.upload)}</b> · last test` : "no test yet", sm.up_median != null ? `30-day median ${mbitFull(sm.up_median)}` : "");
    q("#spd-k-up .kpi-unit").textContent = "";
    k("lat", last && last.latency_ms, (v) => (+v).toFixed(v < 10 ? 1 : 0), last ? "lowest round trip" : "no test yet", sm.latency_median != null ? `30-day median ${msFull(sm.latency_median)}` : "");
    k("jit", last && last.jitter_ms, (v) => (+v).toFixed(v < 10 ? 1 : 0), last && last.jitter_ms != null ? "RTT change between readings" : last ? "not reported by this test" : "no test yet",
      sm.jitter_median != null ? `30-day median ${msFull(sm.jitter_median)}` : "");
    k("best", sm.down_best, mbit, sm.down_best != null ? `<b>${mbitUnit(sm.down_best)}</b> download` : "no tests in 30 days", sm.up_best != null ? `best upload ${mbitFull(sm.up_best)}` : "");
    q("#spd-k-best .kpi-unit").textContent = "";
    k("count", sm.tests, (v) => String(v), `${d.history.total} in the history`, sm.failed ? `<span class="lv warn">${sm.failed} failed</span> in 30 days` : "none failed in 30 days");
    q("#spd-k-count .kpi-unit").textContent = "";
  }

  /* ------------------------------------------------------------ schedule card */
  function paintSchedule(force) {
    const d = st.data; if (!d || !q("#npSched")) return;
    const s = d.schedule;
    if (force || !st.dirty) {
      q("#npEnabled").checked = !!s.enabled;
      q("#npInterval").value = s.interval_h;
      q("#npRetention").value = s.retention_d;
      st.dirty = false;
    }
    syncForm();
    const lastRow = (d.history.rows || [])[0];
    const sch = d.scheduler || {};
    q("#npSchedKv").innerHTML = ui.kv([
      ["Last run", d.last_run ? `${esc(when(d.last_run))} <span class="muted">${esc(fmt.agoTs(d.last_run))}</span>` : "Never",
        "The last test of any kind. The schedule counts its interval from here, so a test you run by hand moves the next scheduled one back."],
      ["Next run", !s.enabled ? "Off" : !s.interval_h ? "Manual only" : d.next_run ? `${esc(when(d.next_run))} <span class="muted">${esc(until(d.next_run))}</span>` : "–"],
      ["Scheduler", sch.active ? `<span class="badge good">${sch.here ? "Running in the panel" : "Running in another panel process"}</span>`
        : `<span class="badge warn">Not running</span>`, "The schedule is kept by the panel itself (every 30 seconds it checks whether a test is due), so the panel service has to be running. Only one panel process runs it, however many there are."],
      lastRow && lastRow.trigger === "scheduled" && !lastRow.ok ? ["Last scheduled test", `<span class="lv warn">failed</span> <span class="muted">${esc(lastRow.error || "")}</span>`] : null,
    ]);
  }
  function readForm() {
    const n = (id) => { const v = q(id).value.trim(); return v === "" ? NaN : Number(v); };
    return { enabled: q("#npEnabled").checked, interval_h: n("#npInterval"), retention_d: n("#npRetention") };
  }
  function syncForm() {
    const d = st.data; if (!d) return;
    const v = readForm(), s = d.schedule;
    const badI = !(Number.isInteger(v.interval_h) && v.interval_h >= 0 && v.interval_h <= 168);
    const badR = !(Number.isInteger(v.retention_d) && v.retention_d >= 0 && v.retention_d <= 3650);
    q("#npInterval").setAttribute("aria-invalid", String(badI)); q("#npRetention").setAttribute("aria-invalid", String(badR));
    st.dirty = v.enabled !== !!s.enabled || v.interval_h !== s.interval_h || v.retention_d !== s.retention_d;
    q("#npSave").disabled = !st.dirty || badI || badR || st.pending;
    q("#npSchedForm").classList.toggle("off", !v.enabled);
    const bytes = st.run && st.run.last && st.run.last.bytes;
    q("#npUsage").textContent = v.enabled && v.interval_h > 0 && !badI
      ? `About ${Math.round(24 / v.interval_h * 10) / 10} test${24 / v.interval_h === 1 ? "" : "s"} a day${bytes ? `, roughly ${fmt.bytes(bytes * 24 / v.interval_h, 0)} of traffic a day at the last test's speed` : ""}.`
      : v.enabled ? "Interval 0: tests only run when you press Run test now." : "";
    q("#npIntervalStep").querySelectorAll("button").forEach((b) => { b.disabled = b.dataset.d < 0 ? !(v.interval_h > 0) : !(v.interval_h < 168); });
    q("#npRetentionStep").querySelectorAll("button").forEach((b) => { b.disabled = b.dataset.d < 0 ? !(v.retention_d > 0) : !(v.retention_d < 3650); });
  }
  function step(input, d, max) {
    const cur = Number(input.value) || 0;
    const steps = input.id === "npInterval" ? [0, 1, 2, 3, 4, 6, 8, 12, 24, 48, 72, 168] : [0, 7, 14, 30, 60, 90, 180, 365, 730, 1825, 3650];
    let next;
    if (d > 0) next = steps.find((s) => s > cur); else next = steps.slice().reverse().find((s) => s < cur);
    input.value = Math.max(0, Math.min(max, next == null ? cur : next));
    syncForm();
  }
  async function saveSchedule() {
    const v = readForm(), d = st.data;
    if (v.retention_d > 0 && d.oldest && d.oldest < Date.now() / 1000 - v.retention_d * 86400) {
      const ok = await S.confirm({ title: "Delete older tests?", danger: true, confirm: "Save and delete",
        body: `Tests older than ${v.retention_d} day${v.retention_d === 1 ? "" : "s"} will be deleted from the history now, and from then on as they age. This can't be undone.` });
      if (!ok) return;
    }
    const msg = q("#npSchedMsg");
    st.pending = true; syncForm();
    try {
      const r = await S.postJSON(API, Object.assign({ action: "schedule" }, v));
      st.data = r; st.dirty = false;
      msg.className = "spd-msg good"; msg.textContent = `Saved.${r.removed ? ` ${r.removed} older test${r.removed === 1 ? "" : "s"} deleted.` : ""}`;
      S.toast(v.enabled && v.interval_h ? `Scheduled: a test every ${v.interval_h} h` : "Schedule saved");
      paintAll(true); loadChart();
    } catch (e) {
      msg.className = "spd-msg err"; msg.textContent = `Couldn't save: ${e.message}`;
    }
    st.pending = false; syncForm();
  }

  /* ------------------------------------------------------------ history: chart and table */
  function paintTable() {
    const d = st.data; if (!d || !q("#npTable")) return;
    const h = d.history, rows = h.rows || [];
    const tb = q("#npTable");
    if (!h.total) {
      tb.innerHTML = `<div class="empty">${h.trigger ? `No ${h.trigger} tests yet.` : "No tests yet. Every test, by hand or scheduled, is kept here."}</div>`;
    } else {
      tb.innerHTML = `<div class="spd-tscroll" tabindex="0" role="region" aria-label="Speed test history"><table class="spd-table"><thead><tr>`
        + `<th scope="col">Time</th><th scope="col">Started by</th><th scope="col">Server</th><th scope="col" class="num">Download</th><th scope="col" class="num">Upload</th>`
        + `<th scope="col" class="num">Latency</th><th scope="col" class="num">Jitter</th><th scope="col">Result</th></tr></thead><tbody>`
        + rows.map((r) => `<tr class="${r.ok ? "" : "bad"}"><td title="${esc(new Date(r.t * 1000).toString())}">${esc(when(r.t))}</td>`
          + `<td><span class="spd-trig ${esc(r.trigger)}">${r.trigger === "scheduled" ? "Scheduled" : "Manual"}</span></td>`
          + `<td class="srv">${r.server ? `${flag(r.country)}<code title="${esc(r.server)}">${esc(shortMachine(r.server))}</code>${place(r) ? ` <span class="muted">${esc(place(r))}</span>` : ""}` : "–"}</td>`
          + `<td class="num">${r.ok ? `<b>${esc(mbitFull(r.down))}</b>` : "–"}</td><td class="num">${r.ok ? esc(mbitFull(r.up)) : "–"}</td>`
          + `<td class="num">${esc(msFull(r.latency))}</td><td class="num">${esc(msFull(r.jitter))}</td>`
          + `<td>${r.ok ? `<span class="badge good">OK</span>` : `<span class="badge crit" title="${esc(r.error || "")}">Failed</span> <span class="spd-err">${esc(r.error || "")}</span>`}</td></tr>`).join("")
        + `</tbody></table></div>`;
    }
    const from = h.total ? (h.page - 1) * h.per + 1 : 0, to = Math.min(h.total, h.page * h.per);
    q("#npPageInfo").textContent = h.total ? `${from}–${to} of ${h.total}` : "";
    q("#npPageNum").textContent = `Page ${h.page} of ${h.pages}`;
    q("#npPrev").disabled = h.page <= 1; q("#npNext").disabled = h.page >= h.pages;
    q("#npPager").hidden = !h.total;
    q("#npTrig").querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.t === (h.trigger || ""))));
    q("#npCsv").hidden = !d.history.total && !h.trigger;
  }
  async function loadChart() {
    if (!st.charts.length) return;
    try {
      const r = await S.getJSON(`${API}?chart=${encodeURIComponent(st.range)}`);
      const c = r.chart, dom = [c.start, c.end];
      const frame = { t: c.t, step: 3600, data: { down: c.down, up: c.up, latency: c.latency, jitter: c.jitter } };
      st.charts.forEach((ch) => { ch.setData(JSON.parse(JSON.stringify(frame)), dom); ch.message(c.t.length ? null : `No successful tests in ${st.range === "all" ? "the history" : "the last " + RANGES.find((x) => x[0] === st.range)[1]}.`); });
      q("#npChartNote").textContent = c.t.length ? `${c.t.length} test${c.t.length === 1 ? "" : "s"}` : "";
    } catch (e) { st.charts.forEach((ch) => ch.message(`Couldn't load the history (${e.message}).`)); }
    q("#npRange").querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.r === st.range)));
  }

  /* ------------------------------------------------------------ server picker */
  async function loadServers(fresh) {
    const sel = q("#npServer"), btn = q("#npSrvRefresh");
    btn.disabled = true; btn.classList.add("spin");
    const want = store.get("np.server", "");
    try {
      st.servers = await S.getJSON(`${API}?servers=1${fresh ? "&fresh=1" : ""}`);
    } catch (e) { st.servers = { servers: [], error: e.message }; }
    btn.disabled = false; btn.classList.remove("spin");
    const list = st.servers.servers || [];
    const cur = sel.value || want;
    sel.innerHTML = `<option value="">Auto: nearest M-Lab server</option>` + list.map((s, i) =>
      `<option value="${esc(s.machine)}">${esc(place(s) || s.site || "M-Lab")} · ${esc(shortMachine(s.machine))}${i === 0 ? " (nearest)" : ""}</option>`).join("")
      + (cur && !list.some((s) => s.machine === cur) ? `<option value="${esc(cur)}">${esc(shortMachine(cur))} (not offered right now)</option>` : "");
    sel.value = cur;
    q("#npSrvNote").textContent = st.servers.error ? `Couldn't list servers: ${st.servers.error}. Auto still works if M-Lab answers when the test starts.`
      : list.length ? `${list.length} server${list.length === 1 ? "" : "s"} offered by M-Lab's locate service · checked ${fmt.agoTs(st.servers.t)}` : "";
  }

  /* ------------------------------------------------------------ loading and polling */
  async function load() {
    clearTimeout(st.timer);
    try {
      const r = await S.getJSON(`${API}?page=${st.page}&per=${st.per}${st.trigger ? "&trigger=" + st.trigger : ""}`);
      st.data = r; st.run = r.run;
      paintAll();
    } catch (e) {
      if (!st.data && q("#npPhase")) { q("#npPhase").textContent = `Couldn't read the speed test status (${e.message}).`; q("#npPhase").classList.add("err"); }
    }
    meta();
    if (st.run && (st.run.running || st.run.running_elsewhere)) pollRun(1000);
    else if (st.shown) st.timer = setTimeout(load, 60000);
  }
  function pollRun(ms) { clearTimeout(st.runTimer); st.runTimer = setTimeout(loadRun, ms); }
  async function loadRun() {
    if (!st.shown && !st.justRan) return;
    let r;
    try { r = await S.getJSON(`${API}?only=run`); } catch (_) { pollRun(3000); return; }
    const was = st.run && (st.run.running || st.run.running_elsewhere);
    st.run = r.run;
    paintRun(); paintTop();
    if (r.run.running || r.run.running_elsewhere) { pollRun(r.run.running ? 700 : 3000); return; }
    if (was) {                                     // it just finished: the history, chart and the other cards
      if (!r.run.error) S.toast(`Speed test done: ↓ ${mbitFull(r.run.last && r.run.last.download)} · ↑ ${mbitFull(r.run.last && r.run.last.upload)}`);
      else S.toast("The speed test failed: " + r.run.error);
      st.page = 1; load(); loadChart();
      if (S.reloadSpeed) S.reloadSpeed();
    }
  }
  async function runTest() {
    const btn = q("#npRunBtn"); if (!btn || btn.disabled) return;
    const server = q("#npServer").value || null;
    store.set("np.server", server || "");
    st.pending = true; paintRun();
    try {
      const r = await S.postJSON(API, { action: "run", server });
      st.run = r.run;
      if (!r.ok) S.toast(r.message || "The test didn't start");
      else { st.justRan = true; st.logCut = 0; }
    } catch (e) { S.toast("Couldn't start the speed test: " + e.message); }
    st.pending = false;
    paintRun(); paintTop();
    if (st.run && st.run.running) pollRun(600);
  }
  function paintAll(force) { paintRun(); paintTop(); paintSchedule(force); paintTable(); meta(); }
  function meta() {
    if (P.tabNow("network") !== "speed") return;
    const d = st.data, r = st.run, parts = [];
    if (r && r.running) parts.push("Test running");
    else if (r && r.last) parts.push(`Last test ${fmt.agoTs(r.last.at)}`);
    else parts.push("No test yet");
    if (d && d.schedule.enabled && d.schedule.interval_h && d.next_run) parts.push(`next scheduled ${until(d.next_run)}`);
    else if (d) parts.push("schedule off");
    parts.push("M-Lab ndt7");
    P.setMeta("network", parts.join(" · "));
  }

  /* ------------------------------------------------------------ drawing the page */
  const KPI = [
    ["down", "Download", "download", "blue", "The last test's download speed: the M-Lab server sending to this server for about 10 seconds."],
    ["up", "Upload", "network", "orange", "The last test's upload speed: this server sending to the M-Lab server."],
    ["lat", "Latency", "pulse", "teal", "The lowest round-trip time the M-Lab server measured during the last test, in milliseconds."],
    ["jit", "Jitter", "chart", "violet", "How much the round-trip time moved between readings (about four a second) during the download. Low and steady is good for calls and streaming."],
    ["best", "Best, 30 days", "speed", "green", "The fastest download of the last 30 days."],
    ["count", "Tests, 30 days", "calendar", "pink", "Successful tests in the last 30 days, by hand and scheduled."],
  ];
  function render(el) {
    st.el = el;
    const kpis = KPI.map(([id, label, ic, tone, info]) => `<section class="glass kpi tone-${tone}" data-span="2" id="spd-k-${id}" aria-labelledby="spd-k-${id}-l">
      <div class="kpi-top"><span class="kpi-ico" aria-hidden="true">${icon(ic, 17)}</span><span class="kpi-label" id="spd-k-${id}-l">${esc(label)}</span>${ui.info(info, label)}</div>
      <div class="kpi-val"><b class="kpi-num">–</b><small class="kpi-unit">${id === "lat" || id === "jit" ? "ms" : ""}</small></div>
      <div class="kpi-sub kpi-s1">&nbsp;</div><div class="kpi-sub kpi-s2">&nbsp;</div></section>`).join("");
    el.innerHTML = `<section class="glass card spd-empty" data-span="12" id="npEmpty" hidden><div class="spd-empty-in">${icon("speed", 30)}<h2>No speed tests yet</h2>`
      + `<p>Run a test to fill in throughput and latency, or turn on scheduled tests to measure the line regularly.</p></div></section>`
      + `<div class="spd-kpis" id="npKpis" hidden>${kpis}</div>`;

    const run = ui.card({ id: "npRun", span: 8, icon: "speed", tone: "green", title: "Run a speed test", stamp: false,
      subtitle: "Throughput and latency from this server to an M-Lab test server",
      info: "The test runs on the server, never in your browser, so it measures the server's own connection: about 10 seconds of download, then 10 of upload, with M-Lab's ndt7 protocol." });
    run.body.innerHTML = `<div class="spd-ctl">
        <label class="spd-field"><span class="spd-flabel">Test server ${ui.info("Auto lets M-Lab's locate service pick the nearest free server when the test starts. M-Lab offers a few nearby servers at a time; if the one you pick isn't offered when the test starts, the test uses another at the same site or the nearest one, and the console says so.", "Test server")}</span>
          <span class="spd-select"><select id="npServer"><option value="">Auto: nearest M-Lab server</option></select>${icon("chevron", 14)}</span></label>
        <button type="button" class="spd-icon-btn" id="npSrvRefresh" title="Ask M-Lab for the servers again" aria-label="Ask M-Lab for the servers again">${icon("refresh", 16)}</button>
        <button type="button" class="spd-go" id="npRunBtn">${icon("speed", 16)}<span>Run test now</span></button>
      </div>
      <p class="spd-srvnote muted" id="npSrvNote"></p>
      <div class="spd-status"><p class="spd-phase" id="npPhase" role="status" aria-live="polite">Loading…</p>
        <ol class="spd-steps" id="npSteps" aria-label="Test steps">${PHASES.map(([, l]) => `<li><i aria-hidden="true"></i>${esc(l)}</li>`).join("")}</ol></div>
      <p class="spd-wait muted" id="npWait"></p>
      <div class="spd-gauges">${gaugeHTML("npGDown", "Download", "Mbit/s", "--s1", "Megabits per second from the M-Lab server to this one. The dial's end is the port speed when the network card reports it.")}
        ${gaugeHTML("npGUp", "Upload", "Mbit/s", "--s2", "Megabits per second from this server to the M-Lab server.")}
        ${gaugeHTML("npGLat", "Latency", "ms", "--s3", "Round-trip time to the M-Lab server. While the test runs: the server's smoothed reading; afterwards: the lowest it saw.")}</div>
      <div class="spd-result" id="npResult" hidden></div>
      <div class="spd-console" id="npConsole">
        <div class="spd-con-head"><span class="spd-con-title">${icon("logs", 15)}Console <span class="muted" id="npLogCount"></span></span><span class="grow"></span>
          <button type="button" class="spd-tbtn" data-con="copy">${icon("copy", 14)}<span>Copy</span></button>
          <button type="button" class="spd-tbtn" data-con="hide" aria-expanded="true" aria-controls="npLog">${icon("collapse", 14)}<span>Hide</span></button>
          <button type="button" class="spd-tbtn" data-con="clear">${icon("refresh", 14)}<span>Clear</span></button></div>
        <pre class="spd-log" id="npLog" role="log" aria-label="Speed test console" tabindex="0"></pre>
      </div>
      <p class="spd-where">${icon("info", 15)}<span>Tests go to <b>M-Lab</b> (Measurement Lab), a public research platform, using its ndt7 protocol; each one moves a few GB.
        M-Lab publishes every result, including this server's IP address, as open data. Nothing runs unless you press the button or turn on the schedule.</span></p>`;

    const sched = ui.card({ id: "npSched", span: 4, icon: "calendar", tone: "violet", title: "Scheduled tests", stamp: false,
      subtitle: "Run tests automatically and keep their history",
      info: "The panel runs a test every so many hours and keeps each result. Scheduled tests use the same test as the button and never start while another test is running." });
    sched.body.innerHTML = `<div class="spd-sched-on"><label class="spd-swlabel" for="npEnabled">Enable scheduled tests</label>
        <label class="switch"><input type="checkbox" id="npEnabled" role="switch"><i aria-hidden="true"></i></label></div>
      <div class="spd-sched-form" id="npSchedForm">
        <div class="spd-num"><label for="npInterval">Interval (hours)</label>
          <div class="spd-stepper" id="npIntervalStep"><button type="button" data-d="-1" aria-label="Shorter interval">−</button><input id="npInterval" type="number" inputmode="numeric" min="0" max="168" step="1" aria-describedby="npIntervalHelp"><button type="button" data-d="1" aria-label="Longer interval">+</button></div>
          <small id="npIntervalHelp">0 = no interval (manual only). Max 168 h.</small></div>
        <div class="spd-num"><label for="npRetention">Retention (days)</label>
          <div class="spd-stepper" id="npRetentionStep"><button type="button" data-d="-1" aria-label="Keep fewer days">−</button><input id="npRetention" type="number" inputmode="numeric" min="0" max="3650" step="1" aria-describedby="npRetentionHelp"><button type="button" data-d="1" aria-label="Keep more days">+</button></div>
          <small id="npRetentionHelp">0 = keep forever. Older results are deleted.</small></div>
      </div>
      <p class="spd-usage muted" id="npUsage"></p>
      <div id="npSchedKv" class="spd-sched-kv"></div>
      <div class="spd-save"><p class="spd-msg" id="npSchedMsg" role="status" aria-live="polite"></p><button type="button" class="spd-go" id="npSave" disabled>Save schedule</button></div>`;

    const hist = ui.card({ id: "npHist", span: 12, icon: "chart", tone: "blue", title: "History", stamp: false,
      subtitle: "Every test, by hand and scheduled", info: "Download, upload and latency of each successful test over time, and every test (failed ones too) in the table. The CSV has the whole history.",
      tools: `<span class="spd-range" id="npRange" role="radiogroup" aria-label="Chart range">${RANGES.map(([k, l]) => `<button type="button" role="radio" data-r="${k}" aria-checked="false">${esc(l)}</button>`).join("")}</span>`
        + `<a class="pill pop-mini spd-csv" id="npCsv" href="${esc(S.url("api/netperf/history.csv"))}" download>${icon("download", 14)} CSV</a>` });
    hist.body.innerHTML = `<div class="spd-charts"><div><div class="sub-head"><span>Throughput</span><span class="muted" id="npChartNote"></span></div><div id="npChT"></div></div>`
      + `<div><div class="sub-head"><span>Latency &amp; jitter</span></div><div id="npChL"></div></div></div>`
      + `<div class="spd-tbar"><div class="sub-head"><span>Tests</span></div><span class="grow"></span>`
      + `<span class="seg spd-trig-seg" id="npTrig" role="radiogroup" aria-label="Show tests started by">${[["", "All"], ["manual", "Manual"], ["scheduled", "Scheduled"]].map(([k, l]) => `<button type="button" role="radio" data-t="${k}" aria-checked="false">${l}</button>`).join("")}</span></div>`
      + `<div id="npTable"></div>`
      + `<div class="spd-pager" id="npPager" hidden><span class="muted" id="npPageInfo"></span><span class="grow"></span>`
      + `<label class="spd-per">Per page <select id="npPer">${[10, 25, 50, 100].map((n) => `<option${n === st.per ? " selected" : ""}>${n}</option>`).join("")}</select></label>`
      + `<button type="button" class="spd-tbtn" id="npPrev">${icon("back", 14)}<span>Newer</span></button><span class="spd-pagenum" id="npPageNum"></span>`
      + `<button type="button" class="spd-tbtn" id="npNext"><span>Older</span>${icon("forward", 14)}</button></div>`;
    [run, sched, hist].forEach((c) => el.appendChild(c));

    st.charts = [
      new S.TimeChart(hist.querySelector("#npChT"), { id: "spd-thr", label: "Speed test throughput", unit: "mbps", height: 190, points: true,
        series: [{ key: "down", name: "Download", color: "--s1", type: "line" }, { key: "up", name: "Upload", color: "--s2", type: "line" }],
        when: (t) => when(t) }),
      new S.TimeChart(hist.querySelector("#npChL"), { id: "spd-lat", label: "Speed test latency and jitter", unit: "ms", height: 190, points: true,
        series: [{ key: "latency", name: "Latency", color: "--s3", type: "line" }, { key: "jitter", name: "Jitter", color: "--c7", type: "line", dash: true }],
        when: (t) => when(t) }),
    ];

    // events
    q("#npRunBtn").addEventListener("click", runTest);
    q("#npSrvRefresh").addEventListener("click", () => loadServers(true));
    q("#npServer").addEventListener("change", (e) => store.set("np.server", e.target.value));
    q("#npConsole").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-con]"); if (!b) return;
      const pre = q("#npLog");
      if (b.dataset.con === "copy") {
        const text = logLines().map((l) => `[${new Date(l[0] * 1000).toISOString()}] ${l[1]}`).join("\n");
        if (!text) { S.toast("Nothing to copy yet"); return; }
        let ok = false;
        try { await navigator.clipboard.writeText(text); ok = true; } catch (_) {
          const r = document.createRange(); r.selectNodeContents(pre); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
          try { ok = document.execCommand("copy"); } catch (__) { ok = false; }
          s.removeAllRanges();
        }
        S.toast(ok ? "Console copied" : "Couldn't copy: select the text instead");
      } else if (b.dataset.con === "hide") {
        const hide = !pre.hidden; setLogHidden(hide); store.set("np.logHidden", hide ? "1" : "");
      } else if (b.dataset.con === "clear") {
        const lines = (st.run && st.run.log) || [];
        st.logCut = lines.length ? lines[lines.length - 1][0] : Date.now() / 1000;
        pre.dataset.sig = "\u0000"; paintLog();
      }
    });
    setLogHidden(store.get("np.logHidden", "") === "1");
    const sf = sched.body;
    sf.addEventListener("input", (e) => { if (e.target.matches("input")) { q("#npSchedMsg").textContent = ""; syncForm(); } });
    sf.addEventListener("change", (e) => { if (e.target.matches("input")) syncForm(); });
    [["#npIntervalStep", "#npInterval", 168], ["#npRetentionStep", "#npRetention", 3650]].forEach(([box, inp, max]) =>
      q(box).addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { step(q(inp), +b.dataset.d, max); q("#npSchedMsg").textContent = ""; } }));
    q("#npSave").addEventListener("click", saveSchedule);
    q("#npRange").addEventListener("click", (e) => { const b = e.target.closest("[data-r]"); if (!b) return; st.range = b.dataset.r; store.set("np.range", st.range); loadChart(); });
    q("#npTrig").addEventListener("click", (e) => { const b = e.target.closest("[data-t]"); if (!b) return; st.trigger = b.dataset.t; st.page = 1; load(); });
    q("#npPrev").addEventListener("click", () => { st.page = Math.max(1, st.page - 1); load(); });
    q("#npNext").addEventListener("click", () => { st.page += 1; load(); });
    q("#npPer").addEventListener("change", (e) => { st.per = +e.target.value; store.set("np.per", st.per); st.page = 1; load(); });
    bus.on("refresh", () => { if (st.shown) { load(); loadChart(); } });
    bus.on("system", () => { if (st.shown) paintRun(); });
  }
  function setLogHidden(hide) {
    const pre = q("#npLog"), b = q('[data-con="hide"]');
    pre.hidden = hide;
    b.setAttribute("aria-expanded", String(!hide));
    b.innerHTML = `${icon(hide ? "expand" : "collapse", 14)}<span>${hide ? "Show" : "Hide"}</span>`;
  }

  P.tab("network", {
    id: "speed", title: "Speed tests", order: 20, icon: "speed", hint: "run one, schedule them, every result",
    render,
    onShow(el, arg) {
      if (!st.shown) {
        st.shown = true;
        load(); loadChart(); meta();
        if (!st.servers) loadServers(false);
        st.meta = setInterval(() => { meta(); if (st.data && !(st.run && st.run.running)) paintSchedule(); }, 15000);
      }
      if (arg === "run") {                          // once: a reload of the page mustn't start another test
        if (P.current() === "network") history.replaceState(null, "", "#/network/speed");
        setTimeout(runTest, 400);
      }
    },
    onHide() { st.shown = false; clearTimeout(st.timer); clearInterval(st.meta); if (!(st.run && st.run.running)) clearTimeout(st.runTimer); },
    commands: () => [{ group: "Server", label: "Run speed test", hint: "Network, Speed tests · M-Lab, about 20 s", run: () => {
      if (P.tabNow("network") === "speed") runTest(); else S.go("network", { arg: "speed/run" });
    } }],
  });
})();

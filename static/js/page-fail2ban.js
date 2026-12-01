/* Fail2Ban Protection (System Dashboard): what fail2ban is blocking, from where, and its settings.
   Figures come from /api/f2b (core/f2b.py), which reads swizzin's fail2ban collector (every 2 minutes) and the
   all-time ban record; the two tables are searched and paged on the server (/api/f2b/active, /api/f2b/top).
   Changes (unban, ban, jail settings, never-ban list) go through POST /api/f2b/action -> panel-f2b, each
   after a confirm dialog. Replaces the old Security card; #/security and #/fail2ban open this page. */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages, { esc, fmt, ui, icon, store } = S;
  if (!S.admin) return;

  const API = (p) => S.url("api/f2b" + (p || ""));
  const RANGES = [["24h", "24 h", "24 hours"], ["7d", "7 d", "7 days"], ["30d", "30 d", "30 days"]];
  const ICO = {
    finger: '<path d="M7.5 18.5c1-2 1.5-4.2 1.5-6.5a3 3 0 0 1 6 0c0 1 0 2-.2 3"/><path d="M5 15.5c.6-1.2 1-2.3 1-3.5a6 6 0 0 1 10.4-4.1"/><path d="M12 12c0 3.2-.8 6-2.2 8.5"/><path d="M18 11.5c.1 2.9-.4 5.8-1.6 8.5"/><path d="M14.6 18c-.3 1-.7 1.9-1.1 2.8"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/><path d="M12 14.5v2.5"/>',
    ban: '<path d="M12 3.2l7.5 2.9v5.8c0 4.4-3.2 8.1-7.5 8.9-4.3-.8-7.5-4.5-7.5-8.9V6.1z"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    gavel: '<path d="M13.5 4.5l6 6M11 7l6 6M12.2 5.8l-3.4 3.4 6 6 3.4-3.4"/><path d="M10.5 11.5L4 18l2 2 6.5-6.5"/><path d="M13 20.5h7.5"/>',
    users: '<circle cx="9" cy="8.5" r="3.5"/><path d="M2.8 19.5c.6-3.3 3.2-5.2 6.2-5.2s5.6 1.9 6.2 5.2"/><path d="M15.5 5.2a3.4 3.4 0 0 1 0 6.6M17.5 14.6c2 .6 3.4 2.3 3.8 4.9"/>',
    inf: '<path d="M12 12c-2-2.7-3.6-4-5.3-4a4 4 0 0 0 0 8c1.7 0 3.3-1.3 5.3-4zm0 0c2 2.7 3.6 4 5.3 4a4 4 0 0 0 0-8c-1.7 0-3.3 1.3-5.3 4z"/>',
    cog: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M4.7 4.7l1.7 1.7M17.6 17.6l1.7 1.7M2.8 12h2.4M18.8 12h2.4M4.7 19.3l1.7-1.7M17.6 6.4l1.7-1.7"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5c-2.4-2.4-3.6-5.2-3.6-8.5S9.6 5.9 12 3.5z"/>',
    list: '<path d="M8.5 6.5h11M8.5 12h11M8.5 17.5h11"/><path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01"/>',
    vector: '<path d="M4 19.5h16"/><rect x="5.5" y="11" width="3" height="6" rx="1"/><rect x="10.5" y="6" width="3" height="11" rx="1"/><rect x="15.5" y="9" width="3" height="8" rx="1"/>',
    x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    plus: '<path d="M12 5.5v13M5.5 12h13"/>',
    unlock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 7.6-1.7"/>',
  };
  const ic = (n, s) => icon(ICO[n] || n, s || 16);

  /* ------------------------------------------------------------ formatting */
  const REGION = (() => { try { return new Intl.DisplayNames(undefined, { type: "region" }); } catch (_) { return null; } })();
  const countryName = (cc) => { if (!cc) return "Unknown"; try { return (REGION && REGION.of(cc)) || cc; } catch (_) { return cc; } };
  // every region code whose name (in the browser's language) the search could mean; built once
  let ALL_CC = null;
  function codesFor(q) {
    q = (q || "").trim().toLowerCase();
    if (q.length < 3 || /^[0-9a-f:.]+$/.test(q) && /[0-9:.]/.test(q)) return "";
    if (!ALL_CC) {
      ALL_CC = [];
      const A = 65;
      for (let i = 0; i < 26; i++) for (let j = 0; j < 26; j++) {
        const cc = String.fromCharCode(A + i, A + j), n = countryName(cc);
        if (n && n !== cc) ALL_CC.push([cc, n.toLowerCase()]);
      }
    }
    return ALL_CC.filter(([, n]) => n.includes(q)).slice(0, 60).map(([c]) => c).join(",");
  }
  const flag = (cc) => (cc && S.flags && /^[A-Z]{2}$/.test(cc)
    ? `<img class="flag" src="${esc(S.flags + cc.toLowerCase())}.svg" width="18" height="13" alt="" data-cc="${esc(cc)}">`
    : `<span class="f2b-noflag" aria-hidden="true">?</span>`);
  const country = (cc) => `<span class="f2b-ctry" title="${esc(countryName(cc))}">${flag(cc)}<span>${esc(countryName(cc))}</span></span>`;
  const tag = (j, extra) => `<span class="f2b-tag"${extra || ""}>${esc(j)}</span>`;
  const exact = (t) => (t ? new Date(t * 1000).toLocaleString([], { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
  const dateOnly = (t) => (t ? new Date(t * 1000).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) : "–");
  const nowS = () => Date.now() / 1000;
  // 3600 -> "1 h", 5400 -> "1 h 30 min", -1 -> "permanent"
  function human(s) {
    if (s == null || isNaN(s)) return "–";
    s = Number(s);
    if (s < 0) return "permanent";
    const parts = [];
    for (const [n, u] of [[86400, "d"], [3600, "h"], [60, "min"], [1, "s"]]) {
      if (parts.length === 2) break;
      if (s >= n) { parts.push(Math.floor(s / n) + " " + u); s %= n; } else if (parts.length) break;
    }
    return parts.join(" ") || "0 s";
  }
  const left = (sec) => (sec >= 86400 ? `${Math.floor(sec / 86400)} d ${Math.floor((sec % 86400) / 3600)} h` : sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.floor((sec % 3600) / 60)} min` : sec >= 60 ? `${Math.round(sec / 60)} min` : `${Math.max(0, Math.round(sec))} s`);
  const ends = (a) => (a.end == null
    ? `<span class="f2b-perm">${ic("lock", 13)}permanent</span>`
    : a.end - nowS() > 0 ? `<span title="${esc(exact(a.end))}">in ${esc(left(a.end - nowS()))}</span>` : `<span class="muted">ending</span>`);
  const n0 = (v) => (v == null ? "–" : fmt.num(v));
  const plural = (n, w, ws) => `${fmt.num(n)} ${n === 1 ? w : ws || w + "s"}`;

  /* ------------------------------------------------------------ state */
  const st = {
    el: null, data: null, range: ["24h", "7d", "30d"].includes(store.get("f2b.range")) ? store.get("f2b.range") : "7d",
    timer: 0, chart: null, shown: false, busy: false,
    active: { q: "", page: 1, per: +store.get("f2b.perA", 10) || 10, seq: 0 },
    top: { q: "", page: 1, per: +store.get("f2b.perT", 10) || 10, seq: 0 },
  };
  const q = (sel) => st.el && st.el.querySelector(sel);
  const rangeWords = () => (RANGES.find((r) => r[0] === st.range) || RANGES[1])[2];
  const canAct = () => !!(st.data && st.data.actions && st.data.actions.available);

  /* ------------------------------------------------------------ building the page */
  function kpi(id, label, ico, tone, info) {
    return `<section class="glass kpi f2b-kpi tone-${tone}" id="f2bK-${id}" aria-labelledby="f2bK-${id}-l">
      <div class="kpi-top"><span class="kpi-ico" aria-hidden="true">${ic(ico, 17)}</span><span class="kpi-label" id="f2bK-${id}-l">${esc(label)}</span>${ui.info(info, label)}</div>
      <div class="kpi-val"><b class="kpi-num">–</b></div><div class="kpi-sub">&nbsp;</div></section>`;
  }
  function pagerHTML(id) {
    return `<div class="f2b-foot"><span class="muted f2b-count" id="${id}Count" aria-live="polite"></span><span class="grow"></span>
      <label class="f2b-per"><span>Rows</span><select id="${id}Per" aria-label="Rows per page"><option>10</option><option>25</option><option>50</option></select></label>
      <div class="f2b-pager" role="group" aria-label="Pages"><button type="button" class="tb" data-pg="-1" aria-label="Previous page">${icon("back", 16)}</button>
      <span class="f2b-pg" id="${id}Pg">1/1</span><button type="button" class="tb" data-pg="1" aria-label="Next page">${icon("forward", 16)}</button></div></div>`;
  }
  function searchHTML(id, ph) {
    return `<label class="f2b-search">${icon("search", 15)}<span class="sr">Search</span><input type="search" id="${id}Q" placeholder="${esc(ph)}" autocomplete="off" spellcheck="false" maxlength="64"></label>`;
  }

  function render(el) {
    st.el = el;
    el.classList.add("f2b-page");
    const bar = document.createElement("section");
    bar.className = "glass f2b-head"; bar.dataset.span = "12"; bar.setAttribute("aria-label", "fail2ban status and range");
    bar.innerHTML = `<div class="f2b-head-l"><span class="live f2b-live stale" id="f2bLive"><i class="live-dot" aria-hidden="true"></i><span class="live-txt" id="f2bLiveTxt">Loading</span></span>
        <span class="stamp" id="f2bStamp" data-prefix="Collector ran"></span><span class="badge" id="f2bState"></span></div>
      <div class="f2b-head-r"><div class="mp-ranges f2b-ranges" role="radiogroup" aria-label="Time window for the figures below">${RANGES.map(([k, s, w]) => `<button type="button" role="radio" data-r="${k}" aria-checked="${k === st.range}" title="Last ${w}">${s}</button>`).join("")}</div>
      <button type="button" class="pill ph-btn" id="f2bCfgBtn">${ic("cog", 15)}<span>Configure</span></button></div>`;
    el.appendChild(bar);

    const notice = document.createElement("section");
    notice.className = "glass card f2b-notice"; notice.dataset.span = "12"; notice.id = "f2bNotice"; notice.hidden = true;
    notice.setAttribute("role", "status");
    el.appendChild(notice);

    const add = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); [...t.content.children].forEach((c) => el.appendChild(c)); };
    add(`<h2 class="f2b-sec" data-span="12">${ic("inf", 16)}<span>Permanent record</span><small>· all-time, never resets</small></h2>`);
    add(`<div class="f2b-row f2b-row3" data-span="12">${[
      kpi("ever", "Offending IPs ever seen", "finger", "pink", "Different addresses fail2ban has ever banned on this server, counted from swizzin's ban record. Kept for good: it never resets, not even when fail2ban restarts or forgets old bans."),
      kpi("perm", "Permanent bans", "lock", "orange", "Addresses banned right now with no end (a ban time of -1, e.g. the recidive jail for repeat offenders). They stay banned until you unban them."),
      kpi("first", "First ban recorded", "calendar", "violet", "The oldest ban in the record: how far back the all-time figures go."),
    ].join("")}</div>`);
    add(`<h2 class="f2b-sec" data-span="12">${icon("pulse", 16)}<span>Live &amp; recent activity</span><small id="f2bSecLive">· live count vs 7 days window</small></h2>`);
    add(`<div class="f2b-row f2b-row4" data-span="12">${[
      kpi("now", "Banned right now", "ban", "pink", "Addresses blocked at this moment in any jail, from fail2ban itself (updated every 2 minutes). Not limited to the window."),
      kpi("bans", "Bans in window", "clock", "amber", "Ban events in the selected window: every time fail2ban banned an address, so one address banned three times counts three."),
      kpi("busy", "Busiest jail", "gavel", "teal", "The jail with the most bans in the selected window: what attackers try most (sshd = SSH logins, swizzin-panel = this panel's login)."),
      kpi("ips", "Unique IPs", "users", "violet", "Different addresses banned at least once in the selected window."),
    ].join("")}</div>`);

    // active bans
    const act = ui.card({ id: "f2bActive", span: 12, icon: "shield", tone: "pink", title: "Active bans", cls: "f2b-card f2b-act", stamp: false,
      subtitle: "Every address blocked right now, with when its ban ends",
      info: "From fail2ban itself, every 2 minutes. Search by the start of an address, a country (name or code) or a jail. Unban lifts the ban at once; an address that keeps failing is banned again.",
      tools: searchHTML("f2bA", "Search IP, country or jail…") });
    act.body.innerHTML = `<div class="f2b-warnline" id="f2bActWarn" hidden></div><div class="f2b-tw" tabindex="0" role="region" aria-label="Active bans table"><table class="f2b-t f2b-stack" id="f2bActT">
      <thead><tr><th scope="col">IP address</th><th scope="col">Country</th><th scope="col">Jail</th><th scope="col">Banned</th><th scope="col">Ends</th><th scope="col" class="num">Failures</th><th scope="col"><span class="sr">Actions</span></th></tr></thead>
      <tbody></tbody></table></div>${pagerHTML("f2bA")}`;
    el.appendChild(act);

    const cc = ui.card({ id: "f2bCc", span: 6, icon: ICO.globe, tone: "blue", title: "Bans by country", cls: "f2b-card",
      subtitle: "Distinct addresses · 7 days · ban record",
      info: "Each address counts once per country, however often it was banned. Countries come from a cached lookup (api.country.is); private addresses have none." });
    cc.body.innerHTML = `<div class="f2b-bars" id="f2bCcRows"></div><p class="muted f2b-note" id="f2bCcNote"></p>`;
    const top = ui.card({ id: "f2bTop", span: 6, icon: ICO.list, tone: "orange", title: "Top blocked IPs", cls: "f2b-card", stamp: false,
      subtitle: "Ban events per address · 7 days · ban record",
      info: "Addresses ranked by how many times they were banned in the window, across every jail.",
      tools: searchHTML("f2bT", "Search IP, jail or country…") });
    top.body.innerHTML = `<div class="f2b-tw" tabindex="0" role="region" aria-label="Top blocked addresses table"><table class="f2b-t f2b-stack" id="f2bTopT">
      <thead><tr><th scope="col">IP address · last ban</th><th scope="col">Country</th><th scope="col">Jails</th><th scope="col" class="num">Bans</th></tr></thead><tbody></tbody></table></div>${pagerHTML("f2bT")}`;
    el.appendChild(cc); el.appendChild(top);

    const vec = ui.card({ id: "f2bVec", span: 6, icon: ICO.vector, tone: "teal", title: "Access-vector breakdown", cls: "f2b-card",
      subtitle: "Bans per jail · 7 days window vs banned now",
      info: "Each jail watches one way in (SSH, this panel's login, app logins…). The first bar is its bans in the window, the second how many addresses it blocks right now. Pick a jail to see and change its settings." });
    vec.body.innerHTML = `<div class="f2b-legend" aria-hidden="true"><span><i class="k-win"></i><span id="f2bVecWin">7 days</span></span><span><i class="k-now"></i>Banned now</span></div><div class="f2b-vec" id="f2bVecRows"></div>`;
    const tl = ui.card({ id: "f2bTl", span: 6, icon: "chart", tone: "amber", title: "Ban events", cls: "f2b-card",
      subtitle: "Timeline · 7 days", info: "Bans per hour (24 hours) or per day (7 and 30 days, your local days), stacked by jail. Point at the chart or use the arrow keys for exact numbers." });
    tl.body.innerHTML = `<div id="f2bChart"></div><p class="muted f2b-note" id="f2bTlNote"></p>`;
    el.appendChild(vec); el.appendChild(tl);

    const jt = ui.card({ id: "f2bJails", span: 12, icon: ICO.gavel, tone: "green", title: "Jails", cls: "f2b-card",
      subtitle: "Every jail fail2ban runs, with its settings",
      info: "Banned / failing now and the totals since fail2ban last started come from fail2ban; the window and all-time columns from swizzin's ban record. Ban time: how long a ban lasts. Find time: the window failures are counted in. Max retry: failures in that window that trigger a ban." });
    jt.body.innerHTML = `<div class="f2b-tw" tabindex="0" role="region" aria-label="Jails table"><table class="f2b-t f2b-jt" id="f2bJailT"><thead><tr>
      <th scope="col">Jail</th><th scope="col">Status</th><th scope="col" class="num">Banned now</th><th scope="col" class="num">Failing now</th>
      <th scope="col" class="num" id="f2bJwin">Bans 7 d</th><th scope="col" class="num">Since start</th><th scope="col" class="num">All-time</th>
      <th scope="col">Ban time</th><th scope="col">Find time</th><th scope="col" class="num">Max retry</th><th scope="col">Filter · backend</th><th scope="col"><span class="sr">Settings</span></th>
      </tr></thead><tbody></tbody></table></div>`;
    el.appendChild(jt);

    // events
    bar.querySelector(".f2b-ranges").addEventListener("click", (e) => {
      const b = e.target.closest("[data-r]"); if (!b || b.dataset.r === st.range) return;
      st.range = b.dataset.r; store.set("f2b.range", st.range);
      bar.querySelectorAll("[data-r]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
      st.top.page = 1; load();
    });
    bar.querySelector(".f2b-ranges").addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const bs = [...bar.querySelectorAll("[data-r]")], i = bs.findIndex((x) => x.dataset.r === st.range);
      const nb = bs[(i + (e.key === "ArrowRight" ? 1 : bs.length - 1)) % bs.length];
      e.preventDefault(); nb.focus(); nb.click();
    });
    q("#f2bCfgBtn").addEventListener("click", () => openDrawer());
    wireTable("active", "f2bA", loadActive);
    wireTable("top", "f2bT", loadTop);
    q("#f2bActT").addEventListener("click", (e) => { const b = e.target.closest("[data-unban]"); if (b) unban(b.dataset.unban, b.dataset.jail); });
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-jailcfg]"); if (b) openDrawer(b.dataset.jailcfg);
    });
  }

  function wireTable(key, id, loader) {
    const t = st[key], input = q(`#${id}Q`), per = q(`#${id}Per`);
    per.value = String(t.per);
    let deb = 0;
    input.addEventListener("input", () => { clearTimeout(deb); deb = setTimeout(() => { t.q = input.value.trim(); t.page = 1; loader(); }, 250); });
    input.addEventListener("keydown", (e) => { if (e.key === "Escape" && input.value) { e.stopPropagation(); input.value = ""; t.q = ""; t.page = 1; loader(); } });
    per.addEventListener("change", () => { t.per = +per.value; t.page = 1; store.set(key === "active" ? "f2b.perA" : "f2b.perT", per.value); loader(); });
    per.closest(".f2b-foot").querySelector(".f2b-pager").addEventListener("click", (e) => {
      const b = e.target.closest("[data-pg]"); if (!b || b.disabled) return;
      t.page += +b.dataset.pg; loader();
    });
  }

  /* ------------------------------------------------------------ loading */
  async function load() {
    if (!st.el) return;
    const tz = -new Date().getTimezoneOffset();
    try {
      const d = await S.getJSON(API(`?range=${st.range}&tz=${tz}`));
      st.data = d; paint(d);
    } catch (e) {
      showNotice("error", "Couldn't load fail2ban data", e.message);
    }
    loadActive(); loadTop();
  }
  function schedule() {
    clearTimeout(st.timer);
    if (!st.shown) return;
    st.timer = setTimeout(() => { if (!document.hidden && !st.busy) load(); schedule(); }, 30000);
  }

  async function loadActive() {
    const t = st.active, seq = ++t.seq;
    try {
      const r = await S.getJSON(API(`/active?q=${encodeURIComponent(t.q)}&cc=${codesFor(t.q)}&page=${t.page}&per=${t.per}`));
      if (seq !== t.seq) return;
      t.page = r.page; paintActive(r);
    } catch (e) { if (seq === t.seq) q("#f2bActT tbody").innerHTML = `<tr><td colspan="7">${ui.empty("Couldn't load the active bans: " + e.message)}</td></tr>`; }
  }
  async function loadTop() {
    const t = st.top, seq = ++t.seq;
    try {
      const r = await S.getJSON(API(`/top?range=${st.range}&q=${encodeURIComponent(t.q)}&cc=${codesFor(t.q)}&page=${t.page}&per=${t.per}`));
      if (seq !== t.seq) return;
      t.page = r.page; paintTop(r);
    } catch (e) { if (seq === t.seq) q("#f2bTopT tbody").innerHTML = `<tr><td colspan="4">${ui.empty("Couldn't load the top addresses: " + e.message)}</td></tr>`; }
  }

  /* ------------------------------------------------------------ painting */
  const NOTICE = {
    not_installed: ["crit", "fail2ban isn't installed"],
    no_collector: ["warn", "fail2ban data isn't available yet"],
    not_running: ["crit", "fail2ban isn't running"],
    old: ["warn", "This page needs a newer swizzin"],
    stale: ["warn", "The figures are out of date"],
    error: ["crit", "fail2ban data couldn't be read"],
  };
  function showNotice(kind, title, text, extra) {
    const n = q("#f2bNotice");
    if (!title) { n.hidden = true; return; }
    n.hidden = false; n.dataset.kind = kind;
    n.innerHTML = `<div class="f2b-nt">${icon(kind === "crit" ? "alert" : "info", 20)}<div><b>${esc(title)}</b><p>${esc(text || "")}</p>${extra || ""}</div></div>`;
  }
  function setKpi(id, html, sub, numeric) {
    const k = q("#f2bK-" + id); if (!k) return;
    const b = k.querySelector(".kpi-num");
    if (numeric != null && typeof numeric === "number") ui.tween(b, numeric, (v) => fmt.num(Math.round(v)));
    else { b.dataset.v = ""; b.innerHTML = html; }
    k.querySelector(".kpi-sub").innerHTML = sub || "&nbsp;";
  }

  function paint(d) {
    const live = q("#f2bLive"), age = d.updated ? nowS() - d.updated : null;
    const fresh = age != null && age < 300 && d.state !== "error";
    live.classList.toggle("stale", !fresh);
    q("#f2bLiveTxt").textContent = fresh ? "Live" : d.updated ? "Delayed" : "Offline";
    live.title = fresh ? "fail2ban's collector runs every 2 minutes" : "The collector hasn't reported recently";
    ui.setStamp(q("#f2bStamp"), d.updated);
    const badge = q("#f2bState");
    const [bk, bt] = d.state === "not_installed" ? ["crit", "Not installed"] : d.state === "not_running" ? ["crit", "Not running"]
      : d.state === "no_collector" ? ["warn", "No data yet"] : d.running ? ["good", "Protecting"] : ["warn", "Unknown"];
    badge.className = "badge " + bk; badge.textContent = bt;
    const words = rangeWords();
    P.setMeta("fail2ban", d.updated ? `fail2ban collector ${fmt.agoTs(d.updated)} · window: last ${words}` : "fail2ban collector hasn't reported yet");

    // banner
    const nt = NOTICE[d.state];
    let extra = "";
    if (d.state === "not_running") extra = `<p class="muted">The all-time record and past bans below still show.</p>`;
    if (nt) showNotice(nt[0], nt[1], d.message, extra);
    else if (d.ledger && !d.ledger.available && d.ledger.message) showNotice(d.ledger.busy ? "info" : "warn", d.ledger.busy ? "The ban record is busy" : "The all-time ban record isn't available", d.ledger.message);
    else showNotice();
    const gone = d.state === "not_installed" || d.state === "no_collector";
    st.el.classList.toggle("f2b-off", gone);

    // permanent record
    const at = d.alltime || {}, led = d.ledger && d.ledger.available;
    setKpi("ever", null, led ? (at.first ? `distinct attackers since ${esc(dateOnly(at.first))}` : "none recorded yet") : esc(noLedger(d)), led ? at.ips : null);
    if (!led) setKpi("ever", "–", esc(noLedger(d)));
    if (at.permanent == null) setKpi("perm", "–", "needs box update");
    else setKpi("perm", null, at.permanent ? "banned until you unban them" : "no address is banned for ever", at.permanent);
    if (led && at.first) {
      const days = Math.max(1, Math.round((nowS() - at.first) / 86400));
      setKpi("first", esc(dateOnly(at.first)), `${plural(days, "day")} of record · ${plural(at.bans, "ban")} in total`);
      q("#f2bK-first .kpi-num").title = exact(at.first);
    } else setKpi("first", "–", led ? "no ban recorded yet" : esc(noLedger(d)));

    // live & recent
    q("#f2bSecLive").textContent = `· live count vs ${words} window`;
    const lv = d.live || {};
    setKpi("now", null, `live — ${plural(lv.failing || 0, "address", "addresses")} failing now`, lv.banned_now || 0);
    q("#f2bK-bans .kpi-label").textContent = `Bans (${words})`;
    if (lv.bans == null) setKpi("bans", "–", esc(noLedger(d)));
    else setKpi("bans", null, `ban events in the last ${words}`, lv.bans);
    if (lv.busiest) setKpi("busy", `<span class="f2b-kpi-txt">${esc(lv.busiest.jail)}</span>`, `${plural(lv.busiest.bans, "ban")} in ${words}`);
    else setKpi("busy", "–", lv.bans == null ? esc(noLedger(d)) : `no bans in ${words}`);
    q("#f2bK-ips .kpi-label").textContent = `Unique IPs (${words})`;
    if (lv.ips == null) setKpi("ips", "–", esc(noLedger(d)));
    else setKpi("ips", null, "distinct attackers in the window", lv.ips);

    const sub = (id, t) => { const c = q("#" + id); if (c) c.setSub(t); };
    sub("f2bCc", `Distinct addresses · ${words} · ban record`);
    sub("f2bTop", `Ban events per address · ${words} · ban record`);
    sub("f2bVec", `Bans per jail · ${words} window vs banned now`);
    q("#f2bVecWin").textContent = words;
    q("#f2bJwin").textContent = `Bans ${(RANGES.find((r) => r[0] === st.range) || RANGES[1])[1]}`;
    ["f2bCc", "f2bVec", "f2bTl", "f2bJails"].forEach((id) => ui.setStamp(q("#" + id).stampEl, d.updated));

    paintCountries(d); paintVectors(d); paintTimeline(d); paintJails(d);
    const w = q("#f2bActWarn");
    w.hidden = canAct();
    w.innerHTML = canAct() ? "" : `${icon("info", 15)}<span>${esc(d.actions && d.actions.message || "Changes aren't available from the panel")}.</span>`;
    if (st.drawer) paintDrawer();
  }
  const noLedger = (d) => (d.ledger && d.ledger.busy ? "record busy, retrying" : d.state === "old" ? "needs box update" : "no ban record yet");

  // why some addresses have no country: private ones never get one; public ones wait for the background lookup
  function unknownWhy(c) {
    const parts = [];
    if (c.pending) parts.push(c.lookups ? `${fmt.num(c.pending)} still being looked up` : `${fmt.num(c.pending)} not looked up (location lookups are off in swizzin.cfg)`);
    if (c.private) parts.push(`${fmt.num(c.private)} private or reserved`);
    return parts.join(", ");
  }
  function paintCountries(d) {
    const c = d.countries || { rows: [] }, box = q("#f2bCcRows"), note = q("#f2bCcNote");
    if (!d.ledger || !d.ledger.available) { box.innerHTML = ui.empty(d.ledger && d.ledger.message || "No ban record yet."); note.textContent = ""; return; }
    if (!c.total_ips) { box.innerHTML = ui.empty(`No bans in the last ${rangeWords()}.`); note.textContent = ""; return; }
    const rows = c.rows.map((r) => [r.cc, r.ips, r.bans]);
    if (c.other && c.other.ips) rows.push(["~other", c.other.ips, c.other.bans]);
    if (c.unknown) rows.push(["", c.unknown, null]);
    const max = Math.max(1, ...rows.map((r) => r[1]));
    box.innerHTML = rows.map(([cc, ips, bans]) => {
      const name = cc === "~other" ? `${plural(c.other.countries, "other country", "other countries")}` : cc ? countryName(cc) : "Unknown";
      const why = cc === "" ? unknownWhy(c) : "";
      const label = `${name}: ${plural(ips, "address", "addresses")}${bans != null ? `, ${plural(bans, "ban")}` : ""}${why ? ` (${why})` : ""}`;
      return `<div class="f2b-brow" title="${esc(label)}"><span class="f2b-bname">${cc === "~other" ? `<span class="f2b-noflag" aria-hidden="true">+</span>` : flag(cc)}<span>${esc(name)}</span></span>
        <span class="f2b-bar" aria-hidden="true"><i style="width:${Math.max(2, (ips / max) * 100).toFixed(1)}%"></i></span><b>${fmt.num(ips)}</b><span class="sr">${esc(label)}</span></div>`;
    }).join("");
    const lead = c.rows[0];
    note.textContent = (lead ? `${countryName(lead.cc)} accounts for ${Math.round((lead.ips / c.total_ips) * 100)}% of banned sources in this window · ${plural(c.total_ips, "address", "addresses")} from ${plural(c.countries, "country", "countries")}` : "")
      + (c.unknown ? `${lead ? ". " : ""}Unknown: ${unknownWhy(c)}.` : "");
  }

  function paintVectors(d) {
    const box = q("#f2bVecRows");
    const js = (d.jails || []).filter((j) => j.window_bans || j.active || j.running), led = d.ledger && d.ledger.available;
    if (!js.length) { box.innerHTML = ui.empty(d.running ? "No jails are running." : "fail2ban isn't running any jails."); return; }
    const max = Math.max(1, ...js.map((j) => Math.max(j.window_bans || 0, j.active || 0)));
    box.innerHTML = js.map((j) => {
      const lab = `${j.name}: ${led ? plural(j.window_bans || 0, "ban") : "bans unknown (no ban record)"} in ${rangeWords()}, ${plural(j.active || 0, "address", "addresses")} banned now. Open its settings.`;
      return `<button type="button" class="f2b-vrow" data-jailcfg="${esc(j.name)}" aria-label="${esc(lab)}" title="${esc(lab)}">
        <span class="f2b-vname">${tag(j.name)}</span>
        <span class="f2b-vbars" aria-hidden="true"><span class="f2b-bar win"><i style="width:${((j.window_bans || 0) / max * 100).toFixed(1)}%"></i></span><span class="f2b-bar now"><i style="width:${((j.active || 0) / max * 100).toFixed(1)}%"></i></span></span>
        <span class="f2b-vnum" aria-hidden="true"><b>${led ? fmt.num(j.window_bans || 0) : "–"}</b><small>${fmt.num(j.active || 0)} now</small></span></button>`;
    }).join("");
  }

  const SERIES_COLORS = ["--c1", "--c2", "--c3", "--c4", "--c5"];
  function paintTimeline(d) {
    const tl = d.timeline, note = q("#f2bTlNote"), host = q("#f2bChart");
    q("#f2bTl").setSub(`${tl && tl.step === 3600 ? "Per hour" : "Per day"} · ${rangeWords()}`);
    const series = tl ? tl.series.map((s, i) => ({ key: s.key, name: s.name, color: s.key === "other" ? "--c7" : SERIES_COLORS[i % 5],
      info: s.jails ? "Together: " + s.jails.join(", ") : null })) : [{ key: "total", name: "Bans", color: "--c1" }];
    const sig = series.map((s) => s.key + s.name).join("|");
    if (sig !== st.chartSig) {
      st.chartSig = sig;
      st.chart = new S.TimeChart(host, { id: "f2b-timeline", label: "Ban events", unit: "count", height: 210, stacked: true, legend: true, series });
    }
    host.hidden = !tl;
    let empty = q("#f2bTlEmpty");
    if (!empty) { empty = document.createElement("div"); empty.id = "f2bTlEmpty"; host.after(empty); }
    empty.hidden = !!tl; empty.innerHTML = tl ? "" : ui.empty(d.ledger && d.ledger.message || "No ban record yet.");
    if (!tl) { note.textContent = ""; return; }
    st.chart.o.max = tl.peak < 4 ? 4 : null;          // whole numbers on the axis for a quiet window
    st.chart.setData({ t: tl.t, data: tl.data, step: tl.step }, [tl.start, tl.end]);
    const total = tl.total.reduce((a, b) => a + b, 0);
    st.chart.message(total ? null : `No bans in the last ${rangeWords()}.`);
    note.textContent = total ? `${plural(total, "ban")} · busiest ${tl.step === 3600 ? "hour" : "day"}: ${plural(tl.peak, "ban")}${tl.step === 86400 ? " · days in your time zone" : ""}` : "";
  }

  function paintJails(d) {
    const tb = q("#f2bJailT tbody"), js = d.jails || [];
    if (!js.length) { tb.innerHTML = `<tr><td colspan="12">${ui.empty(d.state === "ok" ? "No jails are running." : "No jails to show.")}</td></tr>`; return; }
    tb.innerHTML = js.map((j) => {
      const on = j.running && j.enabled;
      return `<tr><th scope="row">${tag(j.name)}</th>
        <td><span class="badge ${on ? "good" : ""}">${on ? "Enabled" : j.running ? "Disabled" : "Not running"}</span></td>
        <td class="num">${n0(j.currently_banned)}</td><td class="num">${n0(j.currently_failed)}</td><td class="num">${n0(j.window_bans)}</td>
        <td class="num" title="${j.total_banned != null ? esc(`${j.total_banned} bans and ${j.total_failed} failures since fail2ban started`) : ""}">${n0(j.total_banned)}</td>
        <td class="num">${n0(j.alltime_bans)}</td>
        <td>${j.bantime != null ? (j.bantime < 0 ? `<span class="f2b-perm">${ic("lock", 13)}permanent</span>` : esc(human(j.bantime))) : "–"}</td>
        <td>${esc(human(j.findtime))}</td><td class="num">${n0(j.maxretry)}</td>
        <td><code>${esc(j.filter || "–")}</code> <span class="muted">·</span> <code>${esc(j.backend || "–")}</code></td>
        <td class="act"><button type="button" class="f2b-btn" data-jailcfg="${esc(j.name)}" ${j.running ? "" : "disabled"} aria-label="Settings of ${esc(j.name)}">${ic("cog", 14)}<span>Settings</span></button></td></tr>`;
    }).join("");
  }

  function pager(id, r, what, whatAll) {
    q(`#${id}Pg`).textContent = `${r.page}/${r.pages}`;
    const [prev, next] = q(`#${id}Pg`).parentNode.querySelectorAll("[data-pg]");
    prev.disabled = r.page <= 1; next.disabled = r.page >= r.pages;
    const from = r.total ? (r.page - 1) * r.per + 1 : 0, to = Math.min(r.total, r.page * r.per);
    q(`#${id}Count`).textContent = r.total ? `${fmt.num(from)}–${fmt.num(to)} of ${plural(r.total, what, whatAll)}${r.all !== r.total ? ` (${fmt.num(r.all)} without the search)` : ""}` : "";
  }

  function paintActive(r) {
    const tb = q("#f2bActT tbody"), can = canAct();
    pager("f2bA", r, "ban", "bans");
    if (!r.items.length) {
      const why = st.active.q ? `Nothing matches "${st.active.q}".` : r.available === false ? "The list of every active ban needs a newer swizzin (run box update)." : "No address is banned right now.";
      tb.innerHTML = `<tr><td colspan="7">${ui.empty(why)}</td></tr>`; return;
    }
    tb.innerHTML = r.items.map((a) => `<tr${a.pending ? ' class="f2b-pending"' : ""}>
      <th scope="row" class="c-ip"><code class="f2b-ip">${esc(a.ip)}</code>${a.pending ? `<small class="muted"> · just banned</small>` : ""}</th>
      <td class="c-cc">${country(a.cc)}</td><td class="c-jail">${tag(a.jail)}</td>
      <td class="c-when" data-l="Banned">${a.start ? `<span title="${esc(exact(a.start))}">${esc(fmt.agoTs(a.start))}</span>` : `<span class="muted">unknown</span>`}</td>
      <td class="c-ends" data-l="Ends">${ends(a)}</td><td class="num c-fail" data-l="Failures">${a.failures != null ? fmt.num(a.failures) : "–"}</td>
      <td class="act"><button type="button" class="f2b-btn" data-unban="${esc(a.ip)}" data-jail="${esc(a.jail)}" ${can ? "" : `disabled title="${esc((st.data && st.data.actions && st.data.actions.message) || "")}"`} aria-label="Unban ${esc(a.ip)} from ${esc(a.jail)}">${ic("unlock", 14)}<span>Unban</span></button></td></tr>`).join("");
  }

  function paintTop(r) {
    const tb = q("#f2bTopT tbody");
    pager("f2bT", r, "address", "addresses");
    if (!r.items.length) {
      const why = st.top.q ? `Nothing matches "${st.top.q}".` : r.ledger && !r.ledger.available ? (r.ledger.message || "No ban record yet.") : `No bans in the last ${rangeWords()}.`;
      tb.innerHTML = `<tr><td colspan="4">${ui.empty(why)}</td></tr>`; return;
    }
    tb.innerHTML = r.items.map((a) => `<tr><th scope="row" class="c-ip"><code class="f2b-ip">${esc(a.ip)}</code><small class="f2b-sub" title="${esc(exact(a.last))}">last ${esc(fmt.agoTs(a.last))}</small></th><td class="c-cc">${country(a.cc)}</td>
      <td class="c-jail f2b-tags">${tag(a.jails[0])}${a.jails.length > 1 ? `<span class="f2b-more" title="Also: ${esc(a.jails.slice(1).join(", "))}">+${a.jails.length - 1}<span class="sr"> more: ${esc(a.jails.slice(1).join(", "))}</span></span>` : ""}</td>
      <td class="num c-bans" data-l="Bans"><b>${fmt.num(a.bans)}</b></td></tr>`).join("");
  }

  /* ------------------------------------------------------------ actions */
  async function act(body) {
    st.busy = true;
    try {
      const r = await S.postJSON(API("/action"), body);
      S.toast(r.message || "Done");
      return r;
    } catch (e) {
      S.toast(e.message || "That didn't work", "crit");
      if (e.data && e.data.needs_update && st.data) { st.data.actions = { available: false, message: e.message }; paint(st.data); }
      throw e;
    } finally { st.busy = false; }
  }
  async function unban(ip, jail) {
    const ok = await S.confirm({ title: `Unban ${ip}?`, confirm: "Unban",
      html: `<p><code>${esc(ip)}</code> can reach the server again through <b>${esc(jail)}</b> straight away. If it keeps failing to log in, fail2ban bans it again.</p>` });
    if (!ok) return;
    try { await act({ action: "unban", ip, jail }); load(); } catch (_) { /* toast shown */ }
  }

  /* ------------------------------------------------------------ configure drawer */
  const UNITS = [["s", 1, "seconds"], ["min", 60, "minutes"], ["h", 3600, "hours"], ["d", 86400, "days"], ["w", 604800, "weeks"]];
  function split(sec) {
    if (sec == null || sec < 0) return [1, 3600];
    for (let i = UNITS.length - 1; i >= 0; i--) if (sec % UNITS[i][1] === 0) return [sec / UNITS[i][1], UNITS[i][1]];
    return [sec, 1];
  }
  const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  function checkAddr(s, net) {
    s = (s || "").trim();
    if (!s) return "Type an address";
    let [a, p, more] = s.split("/");
    if (more !== undefined || (p !== undefined && !net)) return net ? "Not an address or network" : "One address, without /";
    const v4 = IPV4.test(a), v6 = !v4 && /^[0-9a-f:.]+$/i.test(a) && a.includes(":") && (a.match(/::/g) || []).length <= 1;
    if (!v4 && !v6) return net ? "Not an IP address or network (e.g. 203.0.113.0/24)" : "Not an IP address";
    if (p !== undefined) {
      if (!/^\d{1,3}$/.test(p) || +p > (v4 ? 32 : 128)) return "The /prefix isn't valid";
      if (+p < (v4 ? 8 : 32)) return v4 ? "Too wide: /8 is the widest IPv4 network" : "Too wide: /32 is the widest IPv6 network";
    }
    return "";
  }

  function openDrawer(jail) {
    if (!st.data) return;
    if (!st.drawer) buildDrawer();
    const dr = st.drawer;
    dr.prev = document.activeElement;
    dr.back.hidden = false;
    document.documentElement.classList.add("f2b-drawer-open");
    requestAnimationFrame(() => dr.back.classList.add("open"));
    if (jail) dr.jail = jail;
    dr.el.querySelector(".f2b-dbody").scrollTop = 0;
    paintDrawer();
    loadIgnore();
    (jail ? dr.el.querySelector("#f2bDJail") : dr.el.querySelector(".f2b-dclose")).focus();
  }
  function closeDrawer() {
    const dr = st.drawer; if (!dr || dr.back.hidden) return;
    dr.back.classList.remove("open");
    document.documentElement.classList.remove("f2b-drawer-open");
    setTimeout(() => { dr.back.hidden = true; }, S.calm() ? 0 : 220);
    if (dr.prev && dr.prev.focus && dr.prev.isConnected) dr.prev.focus();
  }
  function buildDrawer() {
    const back = document.createElement("div");
    back.className = "f2b-dback"; back.hidden = true;
    back.innerHTML = `<aside class="f2b-drawer glass" role="dialog" aria-modal="true" aria-labelledby="f2bDT">
      <header class="f2b-dhead"><div><h2 id="f2bDT">Configure fail2ban</h2><p class="muted">Changes apply at once; fail2ban reloads only the jail you change.</p></div>
        <button type="button" class="tb f2b-dclose" aria-label="Close">${ic("x", 18)}</button></header>
      <div class="f2b-dbody">
        <div class="f2b-warnline" id="f2bDWarn" hidden></div>
        <section class="f2b-dsec" id="f2bDSet" aria-labelledby="f2bDSetH"><h3 id="f2bDSetH">Jail settings</h3>
          <label class="f2b-field"><span>Jail</span><select id="f2bDJail"></select></label>
          <div class="f2b-fgrid">
            <fieldset class="f2b-f" data-k="bantime"><legend>Ban time ${ui.info("How long an address stays banned: 1 minute to 365 days, or permanent (until you unban it).", "Ban time")}</legend>
              <div class="f2b-in"><input type="number" min="1" step="1" inputmode="numeric" aria-label="Ban time amount"><select aria-label="Ban time unit">${UNITS.map(([u, n, w]) => `<option value="${n}">${w}</option>`).join("")}</select></div>
              <label class="f2b-chk"><input type="checkbox" class="f2b-permchk"> Permanent</label><small class="f2b-now"></small><small class="f2b-err" role="alert"></small></fieldset>
            <fieldset class="f2b-f" data-k="findtime"><legend>Find time ${ui.info("The window failures are counted in: 1 minute to 365 days. Max retry failures inside it trigger a ban.", "Find time")}</legend>
              <div class="f2b-in"><input type="number" min="1" step="1" inputmode="numeric" aria-label="Find time amount"><select aria-label="Find time unit">${UNITS.map(([u, n, w]) => `<option value="${n}">${w}</option>`).join("")}</select></div>
              <small class="f2b-now"></small><small class="f2b-err" role="alert"></small></fieldset>
            <fieldset class="f2b-f" data-k="maxretry"><legend>Max retry ${ui.info("Failures within the find time that trigger a ban: 1 to 100.", "Max retry")}</legend>
              <div class="f2b-in"><input type="number" min="1" max="100" step="1" inputmode="numeric" aria-label="Max retry"><span class="f2b-unit">failures</span></div>
              <small class="f2b-now"></small><small class="f2b-err" role="alert"></small></fieldset>
          </div>
          <div class="f2b-dact"><span class="muted f2b-dinfo" id="f2bDInfo"></span><span class="grow"></span><button type="button" class="f2b-go" id="f2bDSave" disabled>Save changes</button></div>
        </section>
        <section class="f2b-dsec" aria-labelledby="f2bDIgH"><h3 id="f2bDIgH">Never ban ${ui.info("Addresses and networks fail2ban must never ban: added to swizzin's web jails and to sshd. The widest network allowed is /8 (IPv4) or /32 (IPv6).", "Never ban")}</h3>
          <p class="muted f2b-you" id="f2bDYou"></p>
          <form class="f2b-addrow" id="f2bDIgForm" novalidate><label class="sr" for="f2bDIgIn">Address or network to never ban</label><input id="f2bDIgIn" type="text" placeholder="IP or network, e.g. 198.51.100.0/24" autocomplete="off" spellcheck="false" maxlength="49"><button type="submit" class="f2b-go">${ic("plus", 14)}Add</button></form>
          <small class="f2b-err" id="f2bDIgErr" role="alert"></small>
          <div id="f2bDIgLists"></div>
        </section>
        <section class="f2b-dsec" aria-labelledby="f2bDBanH"><h3 id="f2bDBanH">Ban an address now ${ui.info("Bans the address in one jail at once, for that jail's ban time. The panel refuses the address you're browsing from, the server's own addresses and anything on a never-ban list.", "Ban an address")}</h3>
          <form class="f2b-addrow" id="f2bDBanForm" novalidate><label class="sr" for="f2bDBanIn">Address to ban</label><input id="f2bDBanIn" type="text" placeholder="IP address" autocomplete="off" spellcheck="false" maxlength="45">
            <label class="sr" for="f2bDBanJ">Jail</label><select id="f2bDBanJ"></select><button type="submit" class="f2b-go danger">${ic("ban", 14)}Ban</button></form>
          <small class="f2b-err" id="f2bDBanErr" role="alert"></small>
        </section>
      </div></aside>`;
    document.body.appendChild(back);
    const el = back.querySelector(".f2b-drawer");
    st.drawer = { back, el, jail: null, ignore: null };
    back.addEventListener("mousedown", (e) => { if (e.target === back) closeDrawer(); });
    el.querySelector(".f2b-dclose").addEventListener("click", closeDrawer);
    back.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.stopPropagation(); closeDrawer(); return; }
      if (e.key !== "Tab") return;
      const f = [...el.querySelectorAll("button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex='0']")].filter((x) => x.offsetParent);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    });
    el.querySelector("#f2bDJail").addEventListener("change", (e) => { st.drawer.jail = e.target.value; fillJail(); });
    el.querySelectorAll(".f2b-f input, .f2b-f select").forEach((x) => x.addEventListener("input", checkForm));
    el.querySelector(".f2b-permchk").addEventListener("change", checkForm);
    el.querySelector("#f2bDSave").addEventListener("click", saveJail);
    el.querySelector("#f2bDIgForm").addEventListener("submit", (e) => { e.preventDefault(); ignoreAdd(); });
    el.querySelector("#f2bDIgIn").addEventListener("input", () => { el.querySelector("#f2bDIgErr").textContent = ""; });
    el.querySelector("#f2bDBanForm").addEventListener("submit", (e) => { e.preventDefault(); banNow(); });
    el.querySelector("#f2bDBanIn").addEventListener("input", () => { el.querySelector("#f2bDBanErr").textContent = ""; });
    el.querySelector("#f2bDIgLists").addEventListener("click", (e) => { const b = e.target.closest("[data-rm]"); if (b) ignoreRemove(b.dataset.rm); });
  }
  const running = () => ((st.data && st.data.jails) || []).filter((j) => j.running);
  function paintDrawer() {
    const dr = st.drawer, d = st.data, el = dr.el, js = running(), can = canAct();
    const w = el.querySelector("#f2bDWarn");
    w.hidden = can; w.innerHTML = can ? "" : `${icon("info", 15)}<span>${esc((d.actions && d.actions.message) || "Changes aren't available")}. Until then this shows the settings without changing them.</span>`;
    if (!dr.jail || !js.some((j) => j.name === dr.jail)) dr.jail = js.length ? (js.find((j) => j.name === "sshd") || js[0]).name : null;
    const opts = js.map((j) => `<option value="${esc(j.name)}">${esc(j.name)}</option>`).join("");
    const sel = el.querySelector("#f2bDJail"), bsel = el.querySelector("#f2bDBanJ"), bprev = bsel.value;
    sel.innerHTML = opts || `<option value="">No running jails</option>`; sel.value = dr.jail || "";
    bsel.innerHTML = opts || `<option value="">No running jails</option>`; if (bprev && js.some((j) => j.name === bprev)) bsel.value = bprev; else if (dr.jail) bsel.value = dr.jail;
    const you = d.you_all && d.you_all.length ? d.you_all : [];
    el.querySelector("#f2bDYou").innerHTML = you.length ? `You're browsing from <code>${esc(you[0])}</code>${you.length > 1 ? ` (through ${you.slice(1).map((x) => `<code>${esc(x)}</code>`).join(", ")})` : ""}: the panel never bans ${you.length > 1 ? "these" : "it"}. Add it here so fail2ban never does either.` : "";
    el.querySelectorAll("#f2bDBanForm input, #f2bDBanForm select, #f2bDBanForm button, #f2bDIgForm input, #f2bDIgForm button").forEach((x) => { x.disabled = !can || (x.closest("#f2bDBanForm") && !js.length); });
    fillJail();
  }
  function fillJail() {
    const dr = st.drawer, el = dr.el, j = running().find((x) => x.name === dr.jail);
    el.querySelectorAll(".f2b-f").forEach((f) => {
      const k = f.dataset.k, v = j ? j[k] : null, num = f.querySelector('input[type="number"]'), unit = f.querySelector("select"), perm = f.querySelector(".f2b-permchk");
      f.dataset.cur = v == null ? "" : String(v);
      if (k === "maxretry") num.value = v == null ? "" : v;
      else { const [n, u] = split(v); num.value = v == null ? "" : n; unit.value = String(u); }
      if (perm) perm.checked = v != null && v < 0;
      f.querySelector(".f2b-now").textContent = v == null ? "Not reported" : `Now: ${k === "maxretry" ? plural(v, "failure") : human(v)}`;
      f.querySelector(".f2b-err").textContent = "";
    });
    const ig = j && j.ignoreip && j.ignoreip.length ? j.ignoreip : [];
    el.querySelector("#f2bDInfo").innerHTML = j ? `Filter <code>${esc(j.filter || "–")}</code> · backend <code>${esc(j.backend || "–")}</code>${ig.length ? ` · never bans ${ig.slice(0, 4).map((x) => `<code>${esc(x)}</code>`).join(" ")}${ig.length > 4 ? ` +${ig.length - 4}` : ""}` : ""}` : "No running jail to change.";
    checkForm();
  }
  // the form's values in seconds, with an error per field; null where unchanged
  function formValues() {
    const out = [], el = st.drawer.el;
    let bad = false;
    el.querySelectorAll(".f2b-f").forEach((f) => {
      const k = f.dataset.k, num = f.querySelector('input[type="number"]'), unit = f.querySelector("select"), perm = f.querySelector(".f2b-permchk"), err = f.querySelector(".f2b-err");
      let v = null, msg = "";
      if (perm) { num.disabled = unit.disabled = perm.checked || !canAct(); perm.disabled = !canAct(); } else { num.disabled = !canAct(); if (unit) unit.disabled = !canAct(); }
      if (perm && perm.checked) v = -1;
      else if (num.value.trim() === "") msg = f.dataset.cur ? "Enter a value" : "";
      else if (!/^\d+$/.test(num.value.trim()) || +num.value < 1) msg = "A whole number, 1 or more";
      else {
        v = +num.value * (unit ? +unit.value : 1);
        if (k === "maxretry" && (v < 1 || v > 100)) msg = "1 to 100 failures";
        else if (k !== "maxretry" && (v < 60 || v > 31536000)) msg = `1 minute to 365 days${k === "bantime" ? ", or permanent" : ""} (this is ${human(v)})`;
      }
      err.textContent = msg; f.classList.toggle("bad", !!msg);
      num.setAttribute("aria-invalid", msg ? "true" : "false");
      if (msg) bad = true;
      else if (v != null && String(v) !== f.dataset.cur) out.push({ key: k, value: v, from: f.dataset.cur === "" ? null : +f.dataset.cur });
    });
    return { changes: out, bad };
  }
  function checkForm() {
    const { changes, bad } = formValues();
    st.drawer.el.querySelector("#f2bDSave").disabled = bad || !changes.length || !canAct() || !st.drawer.jail;
  }
  const NAMES = { bantime: "Ban time", findtime: "Find time", maxretry: "Max retry" };
  const showVal = (k, v) => (v == null ? "–" : k === "maxretry" ? String(v) : human(v));
  async function saveJail() {
    const { changes, bad } = formValues(), jail = st.drawer.jail;
    if (bad || !changes.length) return;
    const ok = await S.confirm({ title: `Change ${jail}?`, confirm: "Save",
      html: `<ul class="f2b-chg">${changes.map((c) => `<li>${esc(NAMES[c.key])}: <b>${esc(showVal(c.key, c.from))}</b> → <b>${esc(showVal(c.key, c.value))}</b></li>`).join("")}</ul>`
        + `<p>fail2ban checks the new settings and reloads <b>${esc(jail)}</b>; if it doesn't accept them the old ones are put back. Addresses banned now stay banned.</p>` });
    if (!ok) return;
    const btn = st.drawer.el.querySelector("#f2bDSave"); btn.disabled = true; btn.textContent = "Saving…";
    let done = 0;
    try {
      for (const c of changes) { await act({ action: "set", jail, key: c.key, value: c.value }); done++; }
      S.toast(`Saved ${jail}: ${changes.map((c) => `${NAMES[c.key].toLowerCase()} ${showVal(c.key, c.value)}`).join(", ")}`);
      // the collector reports the new values within 2 minutes; show them now
      const j = running().find((x) => x.name === jail); if (j) changes.forEach((c) => { j[c.key] = c.value; });
    } catch (_) {
      if (done) { const j = running().find((x) => x.name === jail); if (j) changes.slice(0, done).forEach((c) => { j[c.key] = c.value; }); }
    }
    btn.textContent = "Save changes";
    fillJail(); paintJails(st.data);
  }

  async function loadIgnore() {
    const box = st.drawer.el.querySelector("#f2bDIgLists");
    if (!st.drawer.ignore) box.innerHTML = `<p class="muted">Loading the never-ban list…</p>`;
    try { st.drawer.ignore = await S.getJSON(API("/ignore")); } catch (e) { st.drawer.ignore = { available: false, message: e.message, web: [], sshd: [] }; }
    paintIgnore();
  }
  function paintIgnore() {
    const ig = st.drawer.ignore || { web: [], sshd: [] }, box = st.drawer.el.querySelector("#f2bDIgLists"), can = canAct() && ig.available;
    if (!ig.available) { box.innerHTML = `<p class="muted">${esc(ig.message || "Not available")}</p>`; return; }
    const list = (title, info, xs) => `<div class="f2b-iglist"><h4>${esc(title)} ${ui.info(info, title)}<span class="muted">${fmt.num(xs.length)}</span></h4>${xs.length
      ? `<ul>${xs.map((x) => `<li><code>${esc(x)}</code><button type="button" class="f2b-btn" data-rm="${esc(x)}" ${can ? "" : "disabled"} aria-label="Remove ${esc(x)} from the never-ban list">${ic("x", 13)}<span>Remove</span></button></li>`).join("")}</ul>`
      : `<p class="muted">Nothing added yet.</p>`}</div>`;
    box.innerHTML = list("Web jails", "swizzin's jails for this panel and the apps' logins (swizzin_ignoreip in jail.d/swizzin-web.local).", ig.web)
      + list("SSH (sshd)", "Added to sshd's own ignoreip by the panel (jail.d/zz-swizzin-panel.local).", ig.sshd);
  }
  async function ignoreAdd() {
    const el = st.drawer.el, input = el.querySelector("#f2bDIgIn"), err = el.querySelector("#f2bDIgErr"), v = input.value.trim();
    const bad = checkAddr(v, true); if (bad) { err.textContent = bad; input.focus(); return; }
    const ok = await S.confirm({ title: "Never ban this?", confirm: "Add",
      html: `<p>fail2ban will never ban <code>${esc(v)}</code> in swizzin's web jails or in sshd, however often it fails to log in.</p>` });
    if (!ok) return;
    try { await act({ action: "ignore_add", net: v }); input.value = ""; await loadIgnore(); } catch (e) { err.textContent = e.message; }
  }
  async function ignoreRemove(v) {
    const ok = await S.confirm({ title: `Remove ${v}?`, confirm: "Remove", danger: true,
      html: `<p><code>${esc(v)}</code> can be banned again like any other address if it keeps failing to log in.</p>` });
    if (!ok) return;
    try { await act({ action: "ignore_remove", net: v }); await loadIgnore(); } catch (_) { /* toast shown */ }
  }
  async function banNow() {
    const el = st.drawer.el, input = el.querySelector("#f2bDBanIn"), err = el.querySelector("#f2bDBanErr"), ip = input.value.trim(), jail = el.querySelector("#f2bDBanJ").value;
    let bad = checkAddr(ip, false);
    if (!bad && (st.data.you_all || []).includes(ip.toLowerCase().replace(/^::ffff:/, ""))) bad = "That's the address you're using the panel from: banning it would lock you out.";
    if (!bad && !jail) bad = "Pick a jail";
    if (bad) { err.textContent = bad; input.focus(); return; }
    const j = running().find((x) => x.name === jail);
    const ok = await S.confirm({ title: `Ban ${ip}?`, confirm: "Ban", danger: true,
      html: `<p><code>${esc(ip)}</code> is blocked from <b>${esc(jail)}</b> straight away${j && j.bantime != null ? `, ${j.bantime < 0 ? "permanently (until you unban it)" : `for ${esc(human(j.bantime))}`}` : ""}.</p>` });
    if (!ok) return;
    try { await act({ action: "ban", ip, jail }); input.value = ""; load(); } catch (e) { err.textContent = e.message; }
  }

  /* ------------------------------------------------------------ page */
  P.register({
    id: "fail2ban", group: "system", order: 70, icon: "shield", title: "Fail2Ban Protection",
    subtitle: "Who fail2ban is blocking, from where and through which jail, with its settings.",
    render,
    onShow() { st.shown = true; load(); schedule(); },
    onHide() { st.shown = false; clearTimeout(st.timer); closeDrawer(); },
    commands: () => [
      { label: "Fail2Ban: configure jails", hint: "ban time, never-ban list", run() { S.go("fail2ban"); setTimeout(() => openDrawer(), 300); } },
      { label: "Fail2Ban: ban an address", hint: "fail2ban", run() { S.go("fail2ban"); setTimeout(() => { openDrawer(); const i = document.getElementById("f2bDBanIn"); if (i) i.focus(); }, 300); } },
    ],
  });
  P.alias("security", "fail2ban");
  document.addEventListener("visibilitychange", () => { if (!document.hidden && st.shown) load(); });
})();

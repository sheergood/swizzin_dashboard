/* Streaming (#/streaming), in three tabs: Now playing (who's watching right now on Plex, the stats strip, the
   libraries, the GPU and the media servers), Recently added, and Watch history (Plex's own history, last 7 or 30
   days). Data: /api/streaming and /api/streaming?history=1 (core/streaming.py, which reuses core/plex.py and its
   token; the token never reaches the browser), asked for only while their tab is open. The GPU comes from
   /api/live, which glass.js already polls (SWZ.bus). */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages, { esc, fmt, icon, ui, bus, store } = S;
  if (!S.admin) return;

  const IC = {
    tv: '<rect x="3" y="5.5" width="18" height="12" rx="2.2"/><path d="M8 20.5h8"/><path d="M10 9.2v5l4.2-2.5z"/>',
    history: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4.5V9h4.5"/><path d="M12 8v4.3l2.8 1.7"/>',
    gpu: '<rect x="3" y="6.5" width="18" height="11" rx="2"/><circle cx="9" cy="12" r="2.6"/><path d="M14.5 10h3.5M14.5 14h3.5M6 17.5V20M10 17.5V20"/>',
    film: '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M7.5 4v16M16.5 4v16M3.5 8h4M3.5 12h4M3.5 16h4M16.5 8h4M16.5 12h4M16.5 16h4"/>',
    series: '<rect x="3" y="6" width="18" height="12.5" rx="2"/><path d="M7 3.5l5 2.5 5-2.5"/>',
    music: '<path d="M9 17.5V6l10-2v11.5"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>',
    user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>',
  };
  const ico = (k, n = 16) => icon(IC[k] || k, n);
  const kbps = (k) => (k == null ? "–" : k >= 1000 ? (k / 1000).toFixed(k >= 10000 ? 0 : 1) + " Mbit/s" : Math.round(k) + " kbit/s");
  const clock = (ms) => { if (ms == null) return "–"; const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0"); };
  const appUrl = (name) => ((S.apps || []).find((a) => a.name === name) || {}).url || null;
  const TYPE_ICON = { movie: "film", episode: "series", season: "series", show: "series", track: "music", album: "music", artist: "music" };
  // a poster stand-in: Plex artwork isn't proxied by the panel, so a tile in the item's own colour with its initial
  function hue(s) { let h = 0; for (const c of String(s || "")) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
  const poster = (it, cls) => `<span class="${cls || "sd-poster"}" style="--h:${hue(it.title)}" aria-hidden="true"><b>${esc((it.title || "?").trim()[0] || "?")}</b>${ico(TYPE_ICON[it.type] || "tv", 14)}</span>`;

  const PLEX_MSG = {
    no_token: "Plex is installed, but the panel doesn't have its local token yet. The panel's host scan copies it hourly; run <code>systemctl start swizzin-host</code> to do it now, or set <code>PLEX_TOKEN</code> in swizzin.cfg.",
    unreachable: "Plex isn't answering on this server right now. Is <code>plexmediaserver</code> running? (The Dashboard's Application Control shows it.)",
    unauthorized: "Plex refused the panel's token. It refreshes hourly; run <code>systemctl start swizzin-host</code> to refresh it now.",
    error: "Plex returned an error. The next try is in a few seconds.",
  };

  /* ============================================================ Now playing and Recently added (one /api/streaming) */
  const st = { el: null, data: null, timer: 0, recentOpen: store.get("stream.recent", "0") === "1", libsOpen: false };
  const q = (sel) => st.el && st.el.querySelector(sel);       // st.el: the page, so either tab's cards are found
  const live = () => P.tabNow("streaming") === "now" || P.tabNow("streaming") === "recent";

  function renderNow(el) {
    el.innerHTML = `
      <section class="glass card sd-hero" data-span="12" aria-label="Streaming now">
        <div class="sd-stats">
          <div class="sd-live" id="sdLive"><i class="sd-pulse" aria-hidden="true"></i><span>Live</span></div>
          <div class="sd-stat big"><b id="sdActive">–</b><span>Active streams</span></div>
          <div class="sd-sep" aria-hidden="true"></div>
          <div class="sd-stat"><b id="sdPlaying">–</b><span>Playing</span></div>
          <div class="sd-stat"><b id="sdPaused">–</b><span>Paused</span></div>
          <div class="sd-stat"><b id="sdTrans">–</b><span>Transcoding ${ui.info("Streams Plex is converting on the fly (video or audio) because the player can't use the file as it is. Hardware transcodes use the GPU; the rest use the CPU.", "Transcoding")}</span></div>
          <div class="sd-stat"><b id="sdBw">–</b><span>Bandwidth ${ui.info("What Plex reports the active streams are using together.", "Bandwidth")}</span></div>
          <div class="sd-chips" id="sdChips"></div>
        </div>
        <div class="sd-libs" id="sdLibs"></div>
      </section>
      <section class="glass card sd-now" data-span="12" aria-labelledby="sdNow-h">
        <div class="card-head"><div class="ch-main"><h2 id="sdNow-h"><span class="ch-ico tone-orange">${ico("tv", 16)}</span><span class="ch-title">Now playing</span>${ui.info("Every stream on this server's Plex, refreshed every 5 seconds: who, on what, how (direct play, direct stream or transcode) and how far in.", "Now playing")}</h2><p class="muted ch-sub" id="sdNowSub">Loading…</p></div>
          <div class="card-tools">${ui.stamp(null)}</div></div>
        <div class="sd-streams" id="sdStreams"><div class="ac-skel tall"></div></div>
      </section>`;
    q("#sdLibs").addEventListener("click", (e) => { if (e.target.closest("#sdLibBtn")) { st.libsOpen = !st.libsOpen; paintLibs(); } });
    if (st.data) paint(st.data);
  }
  function renderRecent(el) {
    el.innerHTML = `
      <section class="glass card sd-recent" data-span="12" id="sdRecentCard" aria-labelledby="sdRec-h">
        <div class="card-head"><div class="ch-main"><h2 id="sdRec-h"><span class="ch-ico tone-violet">${icon("calendar", 16)}</span><span class="ch-title">Recently added</span><span class="sd-count" id="sdRecN"></span></h2><p class="muted ch-sub">Newest first, from every Plex library</p></div>
          <div class="card-tools"><button type="button" class="pill pop-mini" id="sdRecMore" aria-expanded="false" aria-controls="sdRecent">Show all</button></div></div>
        <div class="sd-strip" id="sdRecent" role="list"><div class="ac-skel tall"></div></div>
      </section>`;
    q("#sdRecMore").addEventListener("click", () => { st.recentOpen = !st.recentOpen; store.set("stream.recent", st.recentOpen ? "1" : "0"); paintRecent(); });
    if (st.data) paintRecent();
  }

  function paintGpu() {
    const box = q("#sdGpu"); if (!box) return;
    const gpus = (((bus.last("live") || {}).data || {}).gpus) || [];
    const g = gpus.find((x) => x.hw_transcode) || gpus.find((x) => !x.integrated) || gpus[0];
    // a link to the GPU card on Hardware, which has the rest (VRAM, temperature, the transcoding fix)
    const tip = !g ? "The panel found no graphics card or integrated GPU, so Plex transcodes with the CPU."
      : `${g.name || "GPU"}: clock speed and how busy it is now${g.hw_transcode === false ? ". Plex can't use it for hardware transcoding (it isn't in the GPU's group): Hardware shows the fix." : g.hw_transcode ? ". Plex can use it for hardware transcoding." : "."} Opens Hardware.`;
    box.dataset.info = tip;
    box.setAttribute("aria-label", `${g ? `GPU ${g.clock != null ? fmt.mhz(g.clock) : ""} ${g.util != null ? fmt.pct(g.util) + " busy" : ""}` : "No GPU"}. ${tip}`);
    if (!g) { box.innerHTML = `${ico("gpu", 15)}<span>No GPU</span>`; box.className = "sd-chip muted"; return; }
    box.className = "sd-chip sd-gpu";
    box.innerHTML = `${ico("gpu", 15)}<span>GPU</span><b>${g.clock != null ? esc(fmt.mhz(g.clock)) : "–"}</b><b class="sd-gpu-u">${g.util != null ? fmt.pct(g.util) : "–"}</b>`;
  }
  function paintChips(d) {
    const box = q("#sdChips"); if (!box) return;
    const sv = d.servers || [];
    const chips = sv.map((s) => {
      const lv = !s.reachable ? "crit" : s.connected ? "good" : "warn";
      const word = !s.reachable ? "not answering" : s.connected ? "connected" : s.id === "plex" ? "no token" : "connect";
      const tip = !s.reachable ? `${s.name} is installed but isn't answering on this server.` : s.connected ? `${s.name}${s.version ? " " + s.version : ""}: the panel reads its streams and libraries.`
        : s.id === "plex" ? `${s.name} is up, but the panel can't sign in to it yet (no token).`
        : `${s.name}${s.version ? " " + s.version : ""} is up. The panel can't read its API key (${s.name} keeps it in its own database), so its streams and libraries aren't counted here: open ${s.name} to see them.`;
      const url = appUrl(s.id);
      const inner = `<i class="ac-dot ${lv}" aria-hidden="true"></i><span>${esc(s.name)}</span><small>${esc(word)}</small>`;
      return url ? `<a class="sd-chip" href="${esc(url)}" target="_blank" rel="noopener" data-info="${esc(tip)}" aria-label="${esc(s.name)}: ${esc(word)}. ${esc(tip)}">${inner}</a>`
        : `<span class="sd-chip" tabindex="0" data-info="${esc(tip)}">${inner}</span>`;
    }).join("");
    box.innerHTML = `<a class="sd-chip" id="sdGpu" href="#/hardware"></a>${chips || `<span class="sd-chip muted">No media server installed</span>`}`;
    paintGpu();
  }
  function paintLibs() {
    const box = q("#sdLibs"), d = st.data; if (!box || !d) return;
    const L = d.libraries;
    if (!L || !L.ok) { box.innerHTML = d.plex && d.plex.status === "ok" ? `<span class="muted">Library counts aren't available right now${L && L.error ? ` (${esc(L.error)})` : ""}.</span>` : ""; box.hidden = !box.innerHTML; return; }
    box.hidden = false;
    const t = L.totals || {};
    const parts = [["Movies", t.movies, "film"], ["Series", t.shows, "series"], ["Episodes", t.episodes, "tv"], ["Artists", t.artists, "music"], ["Tracks", t.tracks, "music"], ["Photos", t.photos, "calendar"]]
      .filter((p, i) => i < 3 || p[1]);
    box.innerHTML = `<div class="sd-libtot">${parts.map(([k, v, ic]) => `<span class="sd-lt">${ico(ic, 15)}<span>${k}</span><b>${fmt.num(v)}</b></span>`).join("")}
      <button type="button" class="ac-link" id="sdLibBtn" aria-expanded="${st.libsOpen}" aria-controls="sdLibList">${L.libraries.length} librar${L.libraries.length === 1 ? "y" : "ies"} ${icon("chevron", 14)}</button></div>
      <div class="sd-liblist" id="sdLibList"${st.libsOpen ? "" : " hidden"}>${L.libraries.map((l) => `<div class="sd-lib">${ico(TYPE_ICON[l.type === "show" ? "show" : l.type === "artist" ? "artist" : "movie"] || "tv", 15)}<b>${esc(l.title)}</b>
        <span>${fmt.num(l.count)} ${l.type === "movie" ? "movies" : l.type === "show" ? "series" : l.type === "artist" ? "artists" : "items"}${l.items != null ? ` · ${fmt.num(l.items)} ${l.type === "show" ? "episodes" : "tracks"}` : ""}</span></div>`).join("")}</div>`;
  }
  function streamCard(x) {
    const dec = x.decision === "transcode" ? ["warn", `Transcode${x.hw ? " (HW)" : ""}`] : x.decision === "direct stream" ? ["info", "Direct stream"] : ["good", "Direct play"];
    const why = (x.reasons || []).join(" · ");
    const q1 = x.quality && (x.out_quality && x.out_quality !== x.quality ? `${x.quality} → ${x.out_quality}` : x.quality);
    const left = x.duration && x.offset != null ? x.duration - x.offset : null;
    return `<article class="sd-card ${esc(x.state)}" aria-label="${esc(x.user)} ${x.state === "paused" ? "paused" : "watching"} ${esc(x.title)}">
      ${poster(x)}
      <div class="sd-c-main">
        <div class="sd-c-top"><div class="sd-c-title"><b title="${esc(x.title)}">${esc(x.title)}</b>${x.subtitle ? `<span>${esc(x.subtitle)}</span>` : ""}</div>
          <span class="sd-state ${esc(x.state)}">${x.state === "playing" ? icon("play", 12) : x.state === "paused" ? icon("pause", 12) : ""}${esc(x.state)}</span></div>
        <div class="sd-c-who">${ico("user", 14)}<b>${esc(x.user)}</b><span>on ${esc(x.device || x.product || "a device")}${x.platform && x.platform !== x.device ? ` · ${esc(x.platform)}` : ""}</span>
          <span class="sd-loc ${x.location === "LAN" ? "lan" : "wan"}">${esc(x.location)}${x.relayed ? " · relay" : ""}</span></div>
        <div class="sd-c-tags"><span class="np-dec ${dec[0]}" ${why ? `title="${esc(why)}"` : ""}>${dec[1]}</span>${q1 ? `<span class="sd-tag">${esc(q1)}</span>` : ""}<span class="sd-tag">${esc(kbps(x.bandwidth))}</span>
          ${x.decision === "transcode" && x.speed ? `<span class="sd-tag">${x.throttled ? "throttled" : x.speed.toFixed(1) + "×"}</span>` : ""}</div>
        ${why ? `<p class="sd-why">${esc(why)}</p>` : ""}
        <div class="sd-prog"><span class="bar" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(x.progress || 0)}"><i style="width:${x.progress || 0}%"></i></span>
          <small>${clock(x.offset)} / ${clock(x.duration)}${left != null ? ` · ${clock(left)} left` : ""}</small></div>
      </div></article>`;
  }
  function paintStreams(d) {
    const box = q("#sdStreams"), sub = q("#sdNowSub"), np = d.plex || {};
    if (!np.installed) {
      const others = (d.servers || []).filter((s) => s.id !== "plex");
      sub.textContent = "Plex isn't installed";
      box.innerHTML = `<div class="sd-empty">${ico("tv", 30)}<b>No Plex on this server</b><p>${others.length ? `The panel shows live streams for Plex. ${others.map((s) => esc(s.name)).join(" and ")} keep${others.length === 1 ? "s" : ""} ${others.length === 1 ? "its" : "their"} API key where the panel can't read it, so open ${others.length === 1 ? "it" : "them"} to see who's watching.` : "Install Plex (Dashboard › Application Control › Packages) to see who's watching here."}</p></div>`;
      return;
    }
    if (np.status !== "ok") { sub.textContent = "Plex Media Server"; box.innerHTML = `<div class="sd-empty">${ico("tv", 30)}<b>Can't see Plex's streams</b><p>${PLEX_MSG[np.status] || PLEX_MSG.error}</p></div>`; return; }
    const s = d.stats || {};
    sub.textContent = s.active ? `${s.lan} on the local network · ${s.remote} remote · refreshes every 5 s` : "Nothing playing right now · refreshes every 5 s";
    box.innerHTML = (np.sessions || []).length ? np.sessions.map(streamCard).join("")
      : `<div class="sd-empty">${ico("tv", 30)}<b>No active streams</b><p>Streams appear here as soon as someone starts playing something on Plex.</p></div>`;
  }
  const ADDED = (t) => (t ? fmt.agoTs(t) : "");
  function paintRecent() {
    const card = q("#sdRecentCard"), d = st.data; if (!card || !d) return;
    const r = d.recent, np = d.plex || {}, btn = q("#sdRecMore");
    if (!(r && r.ok)) {
      q("#sdRecN").textContent = ""; btn.hidden = true;
      q("#sdRecent").innerHTML = `<div class="sd-empty">${icon("calendar", 30)}<b>${np.installed ? "Can't read Plex's libraries" : "No Plex on this server"}</b><p>${!np.installed
        ? "Install Plex (Dashboard › Application Control › Packages) to see what's new in your libraries here."
        : np.status !== "ok" ? PLEX_MSG[np.status] || PLEX_MSG.error : `Plex didn't send its newest items${r && r.error ? ` (${esc(r.error)})` : ""}. The next try is in a minute.`}</p></div>`;
      return;
    }
    const items = r.items || [];
    q("#sdRecN").textContent = items.length ? String(items.length) : "";
    btn.hidden = items.length <= 8; btn.textContent = st.recentOpen ? "Show fewer" : `Show all ${items.length}`; btn.setAttribute("aria-expanded", String(st.recentOpen));
    const box = q("#sdRecent");
    box.classList.toggle("open", st.recentOpen);
    box.innerHTML = items.length ? items.map((it) => `<div class="sd-ra" role="listitem">${poster(it, "sd-poster tall")}
      <b title="${esc(it.title)}">${esc(it.title)}</b><span>${esc(it.subtitle || it.library || "")}</span><small>${esc(ADDED(it.added))}${it.library && it.subtitle ? ` · ${esc(it.library)}` : ""}</small></div>`).join("")
      : ui.empty("Nothing added yet.");
  }
  function paint(d) {
    st.data = d;
    const s = d.stats || {}, ok = d.plex && d.plex.status === "ok";
    if (q("#sdActive")) {                    // the Now playing tab is drawn
      const set = (id, v) => { const e = q(id); if (e) ui.tween(e, ok ? v : null, (x) => String(Math.round(x))); };
      set("#sdActive", s.active); set("#sdPlaying", s.playing + (s.buffering || 0)); set("#sdPaused", s.paused); set("#sdTrans", s.transcoding);
      q("#sdTrans").title = s.hw ? `${s.hw} with the GPU` : "";
      q("#sdBw").textContent = ok ? kbps(s.bandwidth) : "–";
      q("#sdLive").classList.toggle("off", !ok);
      paintChips(d); paintLibs(); paintStreams(d);
      ui.setStamp(q(".sd-now .stamp"), d.t);
    }
    paintRecent();
    const t = d.libraries && d.libraries.ok ? d.libraries.totals : null;
    // the line under the title: whether Plex answers; the library counts only where the stats strip isn't (Recently added)
    const lib = t && P.tabNow("streaming") !== "now" ? `Movies: ${fmt.num(t.movies)} · Series: ${fmt.num(t.shows)} · Episodes: ${fmt.num(t.episodes)}` : "";
    if (live()) P.setMeta("streaming", [ok ? "" : "Plex: not connected", lib].filter(Boolean).join(" · "));
    S.nav.badge("streaming", ok ? s.active : 0, `${s.active} watching now`, "");
  }
  // every 5 seconds on Now playing, every minute on Recently added, not at all on another tab or page
  async function load() {
    clearTimeout(st.timer);
    try { paint(await S.getJSON(S.url("api/streaming"))); }
    catch (e) {
      const box = q("#sdStreams") || q("#sdRecent");
      if (!st.data && box) box.innerHTML = ui.empty("Couldn't load the streams: " + e.message);
    }
    if (live()) st.timer = setTimeout(load, P.tabNow("streaming") === "now" ? (document.hidden ? 30000 : 5000) : 60000);
  }
  const stop = () => clearTimeout(st.timer);

  /* ============================================================ Watch history */
  const hs = { el: null, data: null, days: +store.get("hist.days", "7") === 30 ? 30 : 7, q: "", page: 1, per: 25, user: "" };
  const hq = (sel) => hs.el && hs.el.querySelector(sel);
  const DAY = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric" });
  const WHEN = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  function hRender(el) {
    hs.el = el;
    el.innerHTML = `
      <section class="glass card" data-span="12" id="whSum" aria-labelledby="whSum-h">
        <div class="card-head"><div class="ch-main"><h2 id="whSum-h"><span class="ch-ico tone-blue">${ico("history", 16)}</span><span class="ch-title">Watch history</span>${ui.info("What was played on this server's Plex, from Plex's own history (it counts an item once it was watched past about 90%, or listened to). Refreshed every minute.", "Watch history")}</h2><p class="muted ch-sub" id="whSub">Loading…</p></div>
          <div class="card-tools"><div class="seg" role="radiogroup" aria-label="Period" id="whDays"><button type="button" role="radio" data-d="7">7 days</button><button type="button" role="radio" data-d="30">30 days</button></div>${ui.stamp(null)}</div></div>
        <div class="wh-kpis" id="whKpis"></div>
        <div class="wh-cols"><div><div class="sub-head"><span>Plays per day</span></div><div class="wh-days" id="whChart"></div></div>
          <div><div class="sub-head"><span>Who watched</span></div><div class="wh-users" id="whUsers"></div></div></div>
      </section>
      <section class="glass card" data-span="12" id="whList" aria-labelledby="whList-h">
        <div class="card-head"><div class="ch-main"><h2 id="whList-h"><span class="ch-title">Plays</span></h2><p class="muted ch-sub" id="whListSub"></p></div>
          <div class="card-tools"><label class="sr" for="whSearch">Search plays</label><input class="search" id="whSearch" type="search" placeholder="Search titles, people…" autocomplete="off"></div></div>
        <div class="ac-tablewrap"><table class="ac-table wh-table"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Library</th></tr></thead><tbody id="whRows"></tbody></table></div>
        <div class="ac-foot" id="whFoot"></div>
      </section>`;
    hq("#whDays").addEventListener("click", (e) => { const b = e.target.closest("[data-d]"); if (!b) return; hs.days = +b.dataset.d; store.set("hist.days", String(hs.days)); hs.page = 1; hLoad(); });
    hq("#whSearch").addEventListener("input", (e) => { hs.q = e.target.value.trim().toLowerCase(); hs.page = 1; hPaintList(); });
    hq("#whFoot").addEventListener("click", (e) => { const b = e.target.closest("[data-pg]"); if (b && !b.disabled) { hs.page = +b.dataset.pg; hPaintList(); } });
    hq("#whUsers").addEventListener("click", (e) => { const b = e.target.closest("[data-user]"); if (!b) return; hs.user = hs.user === b.dataset.user ? "" : b.dataset.user; hs.page = 1; hPaint(); });
  }
  function hPaint() {
    const d = hs.data; if (!d || !hs.el) return;
    hs.el.querySelectorAll("#whDays [data-d]").forEach((b) => b.setAttribute("aria-checked", String(+b.dataset.d === hs.days)));
    if (!d.available) {
      const why = { "not-installed": "Plex isn't installed on this server, so there's no watch history to show.", no_token: PLEX_MSG.no_token,
        unauthorized: PLEX_MSG.unauthorized, unreachable: PLEX_MSG.unreachable }[d.reason] || PLEX_MSG.error;
      hq("#whSub").textContent = "Plex"; hq("#whKpis").innerHTML = `<div class="sd-empty">${ico("history", 28)}<b>No history to show</b><p>${why}</p></div>`;
      hq("#whChart").innerHTML = ""; hq("#whUsers").innerHTML = ""; hq("#whList").hidden = true; hq(".wh-cols").hidden = true; return;
    }
    hq("#whList").hidden = false; hq(".wh-cols").hidden = false;
    const plays = d.plays || [];
    hq("#whSub").textContent = `Last ${d.days} days · from Plex`;
    ui.setStamp(hs.el.querySelector("#whSum .stamp"), d.t);
    // per day, in the browser's time zone
    const days = [], start = new Date(); start.setHours(0, 0, 0, 0);
    for (let i = d.days - 1; i >= 0; i--) { const t = new Date(start); t.setDate(t.getDate() - i); days.push({ t, n: 0 }); }
    plays.forEach((p) => { const t = new Date(p.viewed * 1000); t.setHours(0, 0, 0, 0); const x = days.find((y) => y.t.getTime() === t.getTime()); if (x) x.n++; });
    const max = Math.max(1, ...days.map((x) => x.n));
    const busiest = days.slice().sort((a, b) => b.n - a.n)[0];
    const titles = {}; plays.forEach((p) => { titles[p.title] = (titles[p.title] || 0) + 1; });
    const top = Object.keys(titles).sort((a, b) => titles[b] - titles[a])[0];
    hq("#whKpis").innerHTML = [["Plays", fmt.num(d.count), `in the last ${d.days} days`], ["Viewers", fmt.num((d.users || []).length), "people who played something"],
      ["Most played", top ? esc(top) : "–", top ? `${titles[top]} play${titles[top] === 1 ? "" : "s"}` : ""], ["Busiest day", busiest && busiest.n ? esc(DAY.format(busiest.t)) : "–", busiest && busiest.n ? `${busiest.n} plays` : ""]]
      .map(([k, v, s]) => `<div class="wh-kpi"><span>${k}</span><b title="${v}">${v}</b><small>${s}</small></div>`).join("");
    const every = d.days > 10 ? 5 : 1;
    hq("#whChart").innerHTML = `<div class="wh-bars" role="img" aria-label="Plays per day: ${days.map((x) => `${DAY.format(x.t)} ${x.n}`).join(", ")}">${days.map((x, i) =>
      `<div class="wh-bar" title="${esc(DAY.format(x.t))}: ${x.n} play${x.n === 1 ? "" : "s"}"><b>${x.n || ""}</b><i style="height:${(x.n / max * 100).toFixed(1)}%"></i><span>${i % every === 0 || i === days.length - 1 ? esc(DAY.format(x.t)) : ""}</span></div>`).join("")}</div>`;
    const umax = Math.max(1, ...(d.users || []).map((u) => u.plays));
    hq("#whUsers").innerHTML = (d.users || []).length ? (d.users || []).slice(0, 8).map((u) => `<button type="button" class="wh-user${hs.user === u.user ? " on" : ""}" data-user="${esc(u.user)}" aria-pressed="${hs.user === u.user}">
      <span class="wh-av" style="--h:${hue(u.user)}" aria-hidden="true">${esc(u.user[0] || "?")}</span><span class="wh-un">${esc(u.user)}</span>
      <span class="bar"><i style="width:${(u.plays / umax * 100).toFixed(1)}%"></i></span><b>${u.plays}</b></button>`).join("") : ui.empty("Nobody played anything in this period.");
    hPaintList();
  }
  function hPaintList() {
    const d = hs.data; if (!d || !d.available) return;
    const list = (d.plays || []).filter((p) => (!hs.user || p.user === hs.user) && (!hs.q || `${p.title} ${p.subtitle || ""} ${p.user} ${p.library || ""}`.toLowerCase().includes(hs.q)));
    const pages = Math.max(1, Math.ceil(list.length / hs.per)); hs.page = Math.min(hs.page, pages);
    const rows = list.slice((hs.page - 1) * hs.per, hs.page * hs.per);
    hq("#whListSub").textContent = `${list.length} play${list.length === 1 ? "" : "s"}${hs.user ? ` by ${hs.user}` : ""}${hs.q ? ` matching “${hs.q}”` : ""}`;
    hq("#whRows").innerHTML = rows.length ? rows.map((p) => `<tr><td class="wh-when">${esc(WHEN.format(new Date(p.viewed * 1000)))}</td><td>${esc(p.user)}</td>
      <td><span class="wh-what">${poster(p, "sd-poster mini")}<span><b>${esc(p.title)}</b>${p.subtitle ? `<small>${esc(p.subtitle)}</small>` : ""}</span></span></td><td class="muted">${esc(p.library || "–")}</td></tr>`).join("")
      : `<tr><td colspan="4">${ui.empty("No plays match.")}</td></tr>`;
    const a = list.length ? (hs.page - 1) * hs.per + 1 : 0, b = Math.min(hs.page * hs.per, list.length);
    hq("#whFoot").innerHTML = `<span class="ac-show" role="status">Showing <b>${a}–${b}</b> of <b>${list.length}</b></span><span class="ac-pager">
      <button type="button" class="ac-pb" data-pg="${hs.page - 1}" aria-label="Previous page"${hs.page <= 1 ? " disabled" : ""}>‹</button><span class="ac-pn">Page ${hs.page} / ${pages}</span>
      <button type="button" class="ac-pb" data-pg="${hs.page + 1}" aria-label="Next page"${hs.page >= pages ? " disabled" : ""}>›</button></span>`;
  }
  let hTimer = 0;
  async function hLoad() {
    clearTimeout(hTimer);
    try { hs.data = await S.getJSON(S.url(`api/streaming?history=1&days=${hs.days}`)); hPaint(); }
    catch (e) { if (!hs.data) hq("#whKpis").innerHTML = ui.empty("Couldn't load the history: " + e.message); }
    if (P.tabNow("streaming") === "history") hTimer = setTimeout(hLoad, 60000);
  }

  /* ============================================================ the page: #/streaming/now | recent | history */
  P.tab("streaming", { id: "now", title: "Now playing", order: 10, icon: IC.tv, hint: "who's watching on Plex",
    render: renderNow, onShow: load, onHide: stop });
  P.tab("streaming", { id: "recent", title: "Recently added", order: 20, icon: "calendar", hint: "what's new in the Plex libraries",
    render: renderRecent, onShow: load, onHide: stop });
  P.tab("streaming", { id: "history", title: "Watch history", order: 30, icon: IC.history, hint: "what was watched, by whom, and when",
    render: hRender, onShow() { hLoad(); }, onHide() { clearTimeout(hTimer); } });
  const tabs = P.tabbed("streaming", { label: "Streaming", first: "now" });
  P.register(Object.assign({ id: "streaming", group: "streaming", order: 10, icon: IC.tv, title: "Streaming",
    subtitle: "Who's watching right now, what's new in your libraries, and what was watched." }, tabs,
  { render(el) { st.el = el; tabs.render(el); } }));
  bus.on("live", paintGpu);
  bus.on("refresh", () => { if (live()) load(); if (P.tabNow("streaming") === "history") hLoad(); });
})();

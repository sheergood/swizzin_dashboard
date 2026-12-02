/* Application Control, the Dashboard's app card (page-dashboard.js puts it on the page), in three tabs:
   - Applications: every installed app (state, version, address, what its service uses, its last 24 hours, start /
     stop / restart, start at boot), filtered, searched, sorted and paged by the server;
   - Downloads: what Sonarr and Radarr are downloading, and what's coming in the next 7 days;
   - Install apps (id "packages"): every app swizzin can install, with the command.
   Data: /api/apps/overview and /api/apps/catalogue (core/appdash.py), asked for only while their tab is open; the
   media queue from what glass.js already loads (SWZ.bus "media"). Actions go through /apps/service
   (panel-systemctl). For page-dashboard.js: SWZ.appControl = { card(), show(arg), hide(), commands() }. */
(() => {
  "use strict";
  const S = window.SWZ, P = S.pages, { esc, fmt, icon, ui, bus, store } = S;
  if (!S.admin) return;

  const IC = {
    stop: '<rect x="5.5" y="5.5" width="13" height="13" rx="2.5"/>',
    external: '<path d="M13.5 4.5h6v6"/><path d="M19.5 4.5L11 13"/><path d="M18 13.5v5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6h5"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    eyeOff: '<path d="M4 4l16 16"/><path d="M9.9 5.8A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6.3 7.4A16.6 16.6 0 0 0 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.3-1"/><path d="M10 10.1a2.8 2.8 0 0 0 3.9 3.9"/>',
    box: '<path d="M12 3l8.5 4.6v8.8L12 21l-8.5-4.6V7.6z"/><path d="M3.5 7.6L12 12.3l8.5-4.7M12 12.3V21"/>',
    sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    sort: '<path d="M8 9.5l4-4 4 4M8 14.5l4 4 4-4"/>',
    up: '<path d="M8 13.5l4-4 4 4"/>',
    down: '<path d="M8 10.5l4 4 4-4"/>',
  };
  const ico = (k, n = 16) => icon(IC[k] || k, n);
  const STATE = {
    running: ["Running", "good"], stopped: ["Stopped", ""], failed: ["Failed", "crit"], web: ["Web app", "info"], unknown: ["Checking", ""],
  };
  const st = {
    el: null, shown: false, data: null, timer: 0, seq: 0, firstCpu: false, tab: "applications", sub: {},
    flt: "all", q: "", sort: store.get("apps.sort", "name"), desc: store.get("apps.desc", "0") === "1", page: 1,
    per: +store.get("apps.per", "10") || 10, open: new Set(), reveal: new Set(), busy: {},
    cat: null, pkg: { flt: "all", q: "", cat: "all" },
  };
  const q = (sel) => st.el && st.el.querySelector(sel);
  // the app's picture, or its first letter when the panel has none (has = false: don't ask for a missing file)
  const iconBox = (cls, name, img, has) => `<span class="${cls}" data-letter="${esc((name || "?")[0])}">${has === false ? "" : `<img src="${S.iconBase}${encodeURIComponent(img)}.png" alt="" decoding="async" loading="lazy">`}</span>`;

  const TABS = [
    { id: "applications", title: "Applications", icon: "sliders", hint: "start, stop and restart your apps" },
    { id: "downloads", title: "Downloads", icon: "download", hint: "Sonarr and Radarr's queues and calendars" },
    { id: "packages", title: "Install apps", icon: "box", hint: "every app swizzin can install, with its command" },
  ];
  const FILTERS = ["all", "running", "stopped", "updates"];
  { const t = store.get("apps.tab", ""); st.tab = t === "control" ? "applications" : TABS.some((x) => x.id === t) ? t : "applications"; }

  /* ------------------------------------------------------------ copy */
  async function copy(text, what) {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const t = document.createElement("textarea"); t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
        document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove();
      }
      S.toast(`Copied ${what || "to the clipboard"}`);
    } catch (_) { S.toast("Couldn't copy: select the text and copy it yourself"); }
  }

  /* ============================================================ Applications tab */
  function appsPanelHTML() {
    return `<div class="ac-bar"><div class="ac-filters" role="group" aria-label="Show" id="acFilters"></div>
        <div class="ac-tools"><label class="sr" for="acSearch">Search apps</label><input class="search" id="acSearch" type="search" placeholder="Search apps, categories, ports…" autocomplete="off">${ui.stamp(null)}</div></div>
      <div class="ac-tablewrap" tabindex="-1"><table class="ac-table" aria-label="Installed apps">
        <thead><tr><th class="c-x"><span class="sr">Details</span></th>
          <th class="c-app" data-sort="name">${sortBtn("name", "Application")}</th>
          <th class="c-st" data-sort="status">${sortBtn("status", "Status")}</th>
          <th class="c-ver" data-sort="version">${sortBtn("version", "Version")}</th>
          <th class="c-addr">Address ${ui.info("Where the app is: its port on this server (nginx passes the app's web address to it) and the path under your domain. Hidden until you show it, so screenshots don't give it away.", "Address")}</th>
          <th class="c-up" data-sort="uptime">${sortBtn("uptime", "Last 24 h")} ${ui.info("Whether the app was running, checked once a minute by the panel: one bar per hour, oldest on the left. Green: running all hour; amber: down part of the hour; red: down most of it; grey: stopped on purpose, or no samples. Sorting puts the apps that were down most first. Open a row for the full strip.", "Last 24 hours")}</th>
          <th class="c-use" data-sort="mem">${sortBtn("mem", "Uses")} ${ui.info("Memory the app's service uses (its working set: without file cache the kernel can drop at once) and CPU since the last check, where 100% is one thread fully busy.", "Uses")}</th>
          <th class="c-act"><span>Actions</span></th></tr></thead>
        <tbody id="acRows"><tr><td colspan="8"><div class="ac-skel tall"></div></td></tr></tbody></table></div>
      <div class="ac-foot" id="acFoot"></div>`;
  }
  function sortBtn(key, label) {
    return `<button type="button" class="ac-sort" data-sort="${key}">${esc(label)}<span class="ac-sort-i" aria-hidden="true"></span></button>`;
  }
  function paintSortHeads() {
    st.el.querySelectorAll("th[data-sort]").forEach((th) => {
      const on = th.dataset.sort === st.sort, i = th.querySelector(".ac-sort-i");
      th.setAttribute("aria-sort", on ? (st.desc !== (th.dataset.sort === "mem") ? "descending" : "ascending") : "none");
      i.innerHTML = on ? ico(st.desc !== (th.dataset.sort === "mem") ? "down" : "up", 13) : ico("sort", 13);
      th.classList.toggle("on", on);
    });
  }
  const FLT = [["all", "All"], ["running", "Running"], ["stopped", "Stopped"], ["updates", "Updates"]];
  function paintFilters(c) {
    const box = q("#acFilters"); if (!box) return;
    const html = FLT.map(([k, l]) => `<button type="button" class="ac-f ac-f-${k}" data-f="${k}" aria-pressed="${st.flt === k}"><i class="ac-dot ${k === "running" ? "good" : k === "stopped" ? (c && c.failed ? "crit" : "") : k === "updates" ? "warn" : "info"}" aria-hidden="true"></i>${l}<span class="ac-fc">${c ? c[k] : "–"}</span></button>`).join("")
      + (c && c.failed ? `<span class="ac-failnote" role="status">${ico("alert", 14)} ${c.failed} failed</span>` : "");
    if (box.dataset.sig !== html) { box.dataset.sig = html; box.innerHTML = html; }
  }
  function verText(v) { return v ? (/^\d/.test(v) ? v : v) : ""; }
  function addrHTML(r) {
    if (!r.port && !r.path && !r.socket) return `<span class="muted">–</span>`;
    const shown = st.reveal.has(r.name);
    const val = [r.port ? `:${r.port}` : r.socket ? "socket" : "", r.path || ""].filter(Boolean).join(" ");
    return `<span class="ac-addr"><span class="ac-addr-v${shown ? "" : " masked"}" ${shown ? "" : 'aria-hidden="true"'}>${shown ? esc(val) : "•••••"}</span>${shown ? "" : `<span class="sr">hidden</span>`}
      <button type="button" class="ac-ib" data-a="reveal" data-fk="${esc(r.name)}:reveal" aria-pressed="${shown}" aria-label="${shown ? "Hide" : "Show"} the address of ${esc(r.pretty)}" title="${shown ? "Hide" : "Show"}">${ico(shown ? "eyeOff" : "eye", 15)}</button>
      <button type="button" class="ac-ib" data-a="copy" data-fk="${esc(r.name)}:copy" aria-label="Copy the address of ${esc(r.pretty)}" title="Copy ${r.url ? "the link" : "the port"}">${icon("copy", 15)}</button></span>`;
  }
  function useHTML(r) {
    if (!r.measured) return `<span class="muted" title="${r.state === "web" ? "A page nginx serves: no service of its own" : r.state === "running" ? "No cgroup to read for this service" : "Not running"}">–</span>`;
    const cpu = r.cpu == null ? (r.state === "running" ? `<span class="muted">measuring…</span>` : "") : `<b>${fmt.pct(r.cpu, r.cpu < 10 ? 1 : 0)}</b> CPU`;
    return `<span class="ac-use"><span><b>${esc(fmt.bytes(r.mem))}</b></span><small>${cpu}</small></span>`;
  }
  /* the table's Last 24 h column: a small hourly strip and the share of the day the app was up */
  function pctText(p) { return p == null ? "–" : p >= 99.995 ? "100%" : p.toFixed(p >= 99 ? 2 : 1) + "%"; }
  function upHTML(r) {
    const u = r.uptime;
    if (!u || !u.hours || !u.hours.length || u.hours.every((c) => !c)) {
      return `<span class="muted" title="${r.state === "web" ? "A page nginx serves: no service to check" : "No samples yet: the panel checks every minute, and the strip fills in over a day"}">–</span>`;
    }
    const pct = pctText(u.pct);
    return `<span class="ac-up"><span class="up-strip ac-mini" data-app="${esc(r.name)}" role="img" aria-label="${esc(r.pretty)}: ${pct} up in the last 24 hours">${u.hours.map((c, i) => `<i class="uc ${cellClass(c)}" data-h="${i}"></i>`).join("")}</span>`
      + `<b class="ac-up-p${u.pct != null && u.pct < 99 ? " warnc" : ""}">${pct}</b></span>`;
  }
  function actHTML(r) {
    const b = st.busy[r.name], P2 = esc(r.pretty);
    const open = r.url ? `<a class="ac-ab" href="${esc(r.url)}" target="_blank" rel="noopener" data-fk="${esc(r.name)}:open" aria-label="Open ${P2} in a new tab" title="Open in a new tab">${ico("external", 16)}</a>` : `<span class="ac-ab ghost" aria-hidden="true"></span>`;
    if (!r.controllable) return `<span class="ac-acts"><span class="ac-ab ghost" aria-hidden="true"></span><span class="ac-ab ghost" aria-hidden="true"></span>${open}</span>`;
    if (b) return `<span class="ac-acts" role="status"><span class="ac-spin" aria-hidden="true"></span><span class="ac-busy">${esc({ start: "Starting", stop: "Stopping", restart: "Restarting", enable: "Enabling", disable: "Disabling" }[b] || "Working")}…</span>${open}</span>`;
    const run = r.state === "running";
    return `<span class="ac-acts">
      ${run ? `<button type="button" class="ac-ab stop" data-a="stop" data-fk="${esc(r.name)}:stop" aria-label="Stop ${P2}" title="Stop">${ico("stop", 16)}</button>`
        : `<button type="button" class="ac-ab start" data-a="start" data-fk="${esc(r.name)}:start" aria-label="Start ${P2}" title="Start">${icon("play", 16)}</button>`}
      <button type="button" class="ac-ab" data-a="restart" data-fk="${esc(r.name)}:restart" aria-label="Restart ${P2}" title="${run ? "Restart" : "Start it first"}"${run ? "" : " disabled"}>${icon("refresh", 16)}</button>
      ${open}</span>`;
  }
  function rowHTML(r) {
    const s = STATE[r.state] || STATE.unknown, open = st.open.has(r.name), id = "acD-" + r.name;
    const upd = r.job === "running" ? `<span class="ac-tag info">Updating…</span>` : r.update ? `<a class="ac-tag warn" href="#/updates" title="${esc(r.latest ? "Newest: " + r.latest : "")}">Update</a>` : r.held ? `<span class="ac-tag" title="Held at ${esc(r.held.version || "")}">Held</span>` : "";
    return `<tr class="ac-row${open ? " open" : ""}${r.state === "failed" ? " failed" : ""}" data-app="${esc(r.name)}">
      <td class="c-x"><button type="button" class="ac-x" data-a="expand" data-fk="${esc(r.name)}:expand" aria-expanded="${open}" aria-controls="${id}" aria-label="${open ? "Hide" : "Show"} details for ${esc(r.pretty)}">${icon("chevron", 16)}</button></td>
      <td class="c-app"><span class="ac-app">${iconBox("app-icon ac-ico", r.pretty, r.img, r.icon)}<span class="ac-app-t"><b>${esc(r.pretty)}</b><span class="ac-cat cat-${esc(r.category)}">${esc(r.category_label)}</span></span></span></td>
      <td class="c-st"><span class="badge ${s[1]}">${s[0]}</span>${r.state === "stopped" && r.enabled ? `<span class="ac-sub warnc" title="Set to start at boot, but not running">should be running</span>` : ""}</td>
      <td class="c-ver"><span class="ac-ver">${r.version ? `<code>${esc(verText(r.version))}</code>` : `<span class="muted" title="The update check doesn't follow this app's version">–</span>`}${upd}</span></td>
      <td class="c-addr">${addrHTML(r)}</td>
      <td class="c-up">${upHTML(r)}</td>
      <td class="c-use">${useHTML(r)}</td>
      <td class="c-act">${actHTML(r)}</td></tr>
      ${open ? `<tr class="ac-detail" id="${id}"><td colspan="8">${detailHTML(r)}</td></tr>` : ""}`;
  }

  /* expanded row: last 24 hours, what the service uses, the service itself, updates */
  function cellClass(c) {
    if (!c || !c.expected) return "off";
    const x = c.up / c.expected;
    return x >= 0.999 ? "ok" : x >= 0.5 ? "part" : "down";
  }
  function detailHTML(r) {
    const u = r.uptime, s = STATE[r.state] || STATE.unknown;
    const pct = u ? pctText(u.pct) : "–";
    const strip = u && u.hours && u.hours.length ? `<span class="up-strip ac-strip" data-app="${esc(r.name)}" role="img" aria-label="${esc(r.pretty)}: ${pct} up in the last 24 hours">${u.hours.map((c, i) => `<i class="uc ${cellClass(c)}" data-h="${i}"></i>`).join("")}</span>
      <div class="ac-strip-x" aria-hidden="true"><span>24 h ago</span><span>now</span></div>` : `<p class="ac-fine">No samples yet: the panel checks every minute, and the strip fills in over a day.</p>`;
    const since = r.since ? `${fmt.time(r.since, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} <span class="muted">(${esc(fmt.agoTs(r.since))})</span>` : "–";
    const verRow = r.version || r.latest ? [
      ["Installed", r.version ? `<code>${esc(r.version)}</code>` : "–"],
      ["Newest", r.latest ? `<code>${esc(r.latest)}</code>` : "–"],
      ["Status", r.job === "running" ? "Updating now" : r.held ? `Held at <code>${esc(r.held.version || r.version || "")}</code>` : r.update ? (r.update_action === "notify" ? "Newer version out (update it yourself)" : `<b class="warnc">Update available</b>`) : "Up to date"],
      ["Checked", r.checked ? esc(fmt.agoTs(r.checked)) : "–"],
    ] : null;
    return `<div class="ac-det">
      <div class="ac-det-b"><div class="ac-det-h">Last 24 hours ${ui.info("Whether the app was running, checked once a minute by the panel. Green: running all hour; amber: down part of the hour; red: down most of it; grey: stopped on purpose, or the panel wasn't running.", "Last 24 hours")}<b class="ac-det-pct">${pct}</b></div>${strip}</div>
      <div class="ac-det-b"><div class="ac-det-h">Uses now</div>${ui.kv([
        ["CPU", r.cpu != null ? `<b>${fmt.pct(r.cpu, 1)}</b> <span class="muted">of one thread</span>` : r.measured && r.state === "running" ? `<span class="muted">measuring…</span>` : "–", "CPU time the service used since the last check (about 10 seconds), as a share of one thread."],
        ["Memory", r.mem != null ? `<b>${esc(fmt.bytes(r.mem))}</b>` : "–", "The service's working set: its memory without the file cache the kernel can drop at once."],
        ["File cache", r.cache != null ? esc(fmt.bytes(r.cache)) : "–", "File data the kernel cached for this service (a torrent client's can be large). It's freed as soon as anything else needs the memory."],
        ["Processes", r.tasks != null ? fmt.num(r.tasks) : "–", "Tasks (processes and threads) in the service's cgroup."],
      ])}${r.measured ? "" : `<p class="ac-fine">${r.state === "web" ? "A page nginx serves: it has no service of its own." : "Nothing to measure while the service isn't running."}</p>`}</div>
      <div class="ac-det-b"><div class="ac-det-h">Service</div>${ui.kv([
        ["Unit", r.unit ? `<code title="${esc(r.unit)}">${esc(r.unit.replace(/\.service$/, ""))}</code>` : "none (web app)", "The systemd service that runs the app (.service)."],
        ["State", `${esc(s[0])}${r.sub && r.sub !== "running" && r.sub !== "dead" ? ` <span class="muted">(${esc(r.sub)})</span>` : ""}`],
        [r.state === "running" ? "Running since" : "Stopped since", since, "When systemd last started (or stopped) the service: the last restart."],
        ["Restarted by systemd", r.restarts != null ? fmt.num(r.restarts) : "–", "How often systemd restarted the service by itself after it stopped unexpectedly, since it was last started by hand or the server booted."],
      ])}${r.controllable ? `<label class="ac-boot"><span>Start at boot</span><span class="switch"><input type="checkbox" data-a="boot" data-fk="${esc(r.name)}:boot"${r.enabled ? " checked" : ""} aria-label="Start ${esc(r.pretty)} at boot"><i></i></span></label>` : ""}</div>
      <div class="ac-det-b"><div class="ac-det-h">Updates</div>${verRow ? ui.kv(verRow) : `<p class="ac-fine">swizzin's update check doesn't follow this app. <code>box update</code> keeps swizzin's own scripts current; the app updates itself or with its packages.</p>`}
        <a class="ac-link" href="#/updates">Open in Updates <span aria-hidden="true">›</span></a></div>
    </div>`;
  }

  function paintControl() {
    const d = st.data; if (!d || !st.el) return;
    const sm = d.summary || {};
    st.sub.applications = `${sm.installed || 0} installed · ${sm.running || 0} running · ${(sm.stopped || 0) + (sm.failed || 0)} stopped${sm.failed ? ` (${sm.failed} failed)` : ""}${sm.updates ? ` · ${sm.updates} update${sm.updates === 1 ? "" : "s"}` : ""}${sm.below99 ? ` · ${sm.below99} up less than 99% of the last 24 h` : ""}`;
    paintSub(); paintFilters(d.counts); paintSortHeads();
    const fk = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.fk;
    const body = q("#acRows");
    body.innerHTML = d.rows.length ? d.rows.map(rowHTML).join("") : `<tr><td colspan="8">${ui.empty(st.q ? `No app matches “${st.q}”.` : st.flt === "updates" ? "Every app is up to date (as of the last update check)." : st.flt === "stopped" ? "Nothing is stopped." : st.flt === "running" ? "Nothing is running." : "No apps installed yet: see the Install apps tab.")}</td></tr>`;
    if (fk) { const el = body.querySelector(`[data-fk="${CSS.escape(fk)}"]`); if (el) el.focus({ preventScroll: true }); }
    const a = d.total ? (d.page - 1) * d.per + 1 : 0, b = Math.min(d.page * d.per, d.total);
    q("#acFoot").innerHTML = `<span class="ac-show" role="status">Showing <b>${a}–${b}</b> of <b>${d.total}</b> ${d.total === 1 ? "app" : "apps"}</span>
      <span class="ac-pager"><label>Per page <select id="acPer">${[10, 25, 50].map((n) => `<option${n === d.per ? " selected" : ""}>${n}</option>`).join("")}</select></label>
      <button type="button" class="ac-pb" data-pg="1" aria-label="First page"${d.page <= 1 ? " disabled" : ""}>«</button>
      <button type="button" class="ac-pb" data-pg="${d.page - 1}" aria-label="Previous page"${d.page <= 1 ? " disabled" : ""}>‹</button>
      <span class="ac-pn">Page ${d.page} / ${d.pages}</span>
      <button type="button" class="ac-pb" data-pg="${d.page + 1}" aria-label="Next page"${d.page >= d.pages ? " disabled" : ""}>›</button>
      <button type="button" class="ac-pb" data-pg="${d.pages}" aria-label="Last page"${d.page >= d.pages ? " disabled" : ""}>»</button></span>`;
    ui.setStamp(q("#acP-applications .stamp"), d.t);
  }

  async function load(soon) {
    clearTimeout(st.timer);
    if (!st.shown || st.tab !== "applications") return;   // only while the Applications tab is on screen
    const my = ++st.seq;
    const qs = new URLSearchParams({ filter: st.flt, q: st.q, sort: st.sort, desc: st.desc ? "1" : "0", page: st.page, per: st.per });
    try {
      const d = await S.getJSON(S.url("api/apps/overview?" + qs));
      if (my !== st.seq) return;                    // a newer request (typing, paging) is on its way
      st.data = d; st.page = d.page;
      paintControl();
      // CPU needs two reads of the service's counter: ask again soon the first time
      if (!st.firstCpu) { st.firstCpu = true; st.timer = setTimeout(load, 4600); return; }
    } catch (e) {
      if (my !== st.seq) return;
      if (!st.data) q("#acRows").innerHTML = `<tr><td colspan="8">${ui.empty("Couldn't load the apps: " + e.message)}</td></tr>`;
      else S.toast("Couldn't refresh the apps: " + e.message);
    }
    if (st.shown && st.tab === "applications") st.timer = setTimeout(load, soon || (document.hidden ? 60000 : 10000));
  }

  /* start / stop / restart / start at boot: /apps/service (panel-systemctl); Ctrl+K's Start, Stop and Restart
     (commands() below) come here too, so they ask and behave the same as the row's buttons */
  const VERB = {
    start: ["Start", "started", "It starts now; it'll be up in a few seconds."],
    stop: ["Stop", "stopped", "It stops until you start it again (or the server restarts, if it starts at boot). Anyone using it is cut off."],
    restart: ["Restart", "restarted", "It stops and starts again; anyone using it is cut off for a moment."],
    enable: ["Enable", "set to start at boot and started", "It starts now and every time the server boots."],
    disable: ["Disable", "stopped and won't start at boot", "It stops now and won't start when the server boots."],
  };
  async function service(app, fn) {
    const r = await fetch(S.api.service, { method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
      body: JSON.stringify({ application: app, function: fn }) });
    if (r.status === 401) { location.reload(); throw new Error("signed out"); }
    const txt = (await r.text()).trim();
    if (!r.ok) throw new Error(r.status === 403 ? "the panel refused the request: reload the page and try again" : `the panel answered ${r.status}`);
    if (txt === "0" || txt === "") return;
    const code = /^\d+$/.test(txt) ? +txt : null;
    if (code === null) throw new Error(txt.slice(0, 160));
    throw new Error({
      1: "it didn't work. If it keeps failing, run box update on the server to enable app control from the panel",
      2: "the server refused this request",
      3: "this service is managed outside the panel",
      4: "systemd is busy with this service: try again in a moment",
      5: "systemd doesn't know this service (is it installed?)",
    }[code] || `systemctl ended with code ${code}`);
  }
  async function act(r, fn) {
    const [verb, past, what] = VERB[fn];
    const ok = await S.confirm({ title: `${verb} ${r.pretty}?`, html: `<p>${esc(what)}</p><p class="muted">Service <code>${esc(r.unit || r.name)}</code></p>`,
      confirm: verb, danger: fn === "stop" || fn === "disable" });
    if (!ok) return false;
    st.busy[r.name] = fn; paintControl();
    let done = false;
    try { await service(r.name, fn); S.toast(`${r.pretty} ${past}`); done = true; }
    catch (e) { S.toast(`Couldn't ${verb.toLowerCase()} ${r.pretty}: ${e.message}`, "crit"); }
    delete st.busy[r.name];
    load(4000);
    if (S.reloadStatus) setTimeout(S.reloadStatus, 1500);
    return done;
  }
  const rowOf = (name) => st.data && st.data.rows.find((r) => r.name === name);
  // Ctrl+K: Start / Stop / Restart each app with a service, from the status glass.js checks every 10 seconds
  function appCommands() {
    const list = (bus.last("status") || {}).data || [], on = {};
    list.forEach((x) => { on[x.name] = x; });
    return (S.apps || []).filter((a) => a.systemd && on[a.name]).sort((a, b) => (a.pretty_name || a.name).localeCompare(b.pretty_name || b.name)).reduce((out, a) => {
      const run = !!on[a.name].active, nm = a.pretty_name || a.name, r = () => rowOf(a.name) || { name: a.name, pretty: nm };
      const cmd = (fn, hint) => ({ group: "Services", label: `${VERB[fn][0]} ${nm}`, hint, run() { act(r(), fn); } });
      if (run) out.push(cmd("restart", "running · asks first"), cmd("stop", "until you start it again · asks first"));
      else out.push(cmd("start", "stopped · asks first"));
      return out;
    }, []);
  }

  /* ============================================================ Downloads tab (the *arr queues glass.js loads) */
  const ARRN = { sonarr: "Sonarr", radarr: "Radarr" };
  const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "long" });
  const HM = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  function dayLabel(d) {
    const a = new Date(); a.setHours(0, 0, 0, 0);
    const b = new Date(d); b.setHours(0, 0, 0, 0);
    const n = Math.round((b - a) / 86400000);
    return n <= 0 ? "Today" : n === 1 ? "Tomorrow" : WEEKDAY.format(d);
  }
  function etaText(x) {
    if (!x.eta) return "";
    const s = (new Date(x.eta) - Date.now()) / 1000;
    return s > 0 ? `${fmt.dur(s)} left` : "";
  }
  function dlPanelHTML() {
    return `<div class="ac-bar"><p class="ac-fine">Only what Sonarr and Radarr sent to a download client ${ui.info("What Sonarr and Radarr are downloading, from their queues, and what their calendars expect next. Updated every minute. The panel can't sign in to the torrent and Usenet clients themselves, so downloads you added there directly aren't listed.", "Downloads")}</p><div class="media-links" id="acMediaLinks"></div></div>
      <div class="media-cols" id="acMediaCols">
        <div><div class="sub-head"><span>Downloading</span><span class="muted" id="acMqN"></span></div><div class="mq" id="acMq"><div class="ac-skel"></div></div></div>
        <div><div class="sub-head"><span id="acMcT">Coming up</span><span class="muted" id="acMcN"></span></div><div class="mc" id="acMc"></div></div>
      </div>
      <div id="acMediaWhy" hidden></div>`;
  }
  function onMedia(d) {
    if (!st.el || !d) return;
    const n = d.available ? (d.queue || []).length : 0, badge = q("#acTab-downloads .ac-count");
    badge.hidden = !n; badge.innerHTML = n ? `${n}<span class="sr"> in the queue</span>` : "";
    const why = q("#acMediaWhy");
    q("#acMediaCols").hidden = !d.available; why.hidden = !!d.available;
    if (!d.available) {
      st.sub.downloads = "Sonarr and Radarr";
      q("#acMediaLinks").innerHTML = "";
      why.innerHTML = d.reason === "not-configured"
        ? ui.empty("The panel reads Sonarr and Radarr's queues with the API keys swizzin shares with it. Run box update on the server to set that up.")
        : `<div class="empty">Neither Sonarr nor Radarr is installed. Install one (see <button type="button" class="ac-link" data-tab-go="packages">Install apps</button>) to see downloads and upcoming episodes here.</div>`;
      paintSub(); return;
    }
    const bad = d.apps.filter((a) => !a.ok);
    st.sub.downloads = d.apps.map((a) => ARRN[a.name] || a.name).join(" and ")
      + (bad.length ? ` · ${bad.map((a) => `${ARRN[a.name] || a.name} ${a.error}`).join(", ")}` : " · updates every minute");
    paintSub();
    q("#acMediaLinks").innerHTML = d.apps.map((a) => {
      const p = (S.apps || []).find((x) => x.name === a.name);
      return p && p.url ? `<a class="pill pop-mini" href="${esc(p.url)}" target="_blank" rel="noopener">${esc(ARRN[a.name] || a.name)}</a>` : "";
    }).join("");
    q("#acMqN").textContent = d.queue.length ? String(d.queue.length) : "";
    q("#acMq").innerHTML = d.queue.length ? d.queue.slice(0, 8).map((x) => `
      <div class="mq-row${x.warn ? " warn" : ""}" title="${esc(x.client ? "Download client: " + x.client : "")}">
        <div class="mq-top"><span class="mq-title">${esc(x.title)}${x.sub ? ` <small>${esc(x.sub)}</small>` : ""}</span>
          <span class="mq-pct">${x.pct == null ? esc(x.state || "queued") : x.pct.toFixed(0) + "%"}</span></div>
        <div class="mq-bar"><i style="width:${x.pct == null ? 0 : Math.max(1, x.pct)}%"></i></div>
        <div class="mq-meta"><span>${esc(ARRN[x.app] || x.app)}${x.state && x.pct != null ? " · " + esc(x.state) : ""}${x.warn ? " · needs attention" : ""}${x.client ? " · " + esc(x.client) : ""}</span>
          <span>${x.left > 0 ? esc(fmt.bytes(x.left, 1)) + " to go" : ""}${etaText(x) ? " · " + esc(etaText(x)) : ""}</span></div>
      </div>`).join("") : `<div class="empty">Nothing downloading</div>`;
    q("#acMcT").textContent = `Coming up · next ${d.days} days`;
    q("#acMcN").textContent = d.upcoming.length ? String(d.upcoming.length) : "";
    let last = "";
    q("#acMc").innerHTML = d.upcoming.length ? d.upcoming.slice(0, 12).map((u) => {
      const t = new Date(u.when), lab = dayLabel(t), head = lab !== last ? `<div class="mc-day">${esc(lab)}</div>` : "";
      last = lab;
      return `${head}<div class="mc-row"><span class="mc-time">${u.app === "sonarr" ? esc(HM.format(t)) : ""}</span>
        <span class="mc-title">${esc(u.title)}${u.sub ? ` <small>${esc(u.sub)}</small>` : ""}</span>
        <span class="mc-st ${u.has_file ? "got" : ""}">${u.has_file ? "Downloaded" : esc(ARRN[u.app] || u.app)}</span></div>`;
    }).join("") : `<div class="empty">Nothing scheduled this week</div>`;
  }

  /* ============================================================ Install apps tab (id "packages") */
  function pkgPanelHTML() {
    return `<div class="ac-howto">${icon("info", 16)}<p>To install an app, sign in to the server over SSH and run its command: <code>sudo box install &lt;app&gt;</code>. swizzin sets it up behind nginx with your login, and it appears under Applications and in Apps. <code>sudo box remove &lt;app&gt;</code> takes it off again.</p></div>
      <div class="ac-bar"><div class="ac-filters" role="group" aria-label="Show" id="acPkgF"></div>
        <div class="ac-tools"><label class="ac-catpick">Category <select id="acPkgCat"><option value="all">All categories</option></select></label>
        <label class="sr" for="acPkgSearch">Search the catalogue</label><input class="search" id="acPkgSearch" type="search" placeholder="Search apps…" autocomplete="off"></div></div>
      <div class="ac-pkgs" id="acPkgList" role="list"><div class="ac-skel tall"></div></div>`;
  }
  async function loadCatalogue() {
    if (st.cat) return paintPkgs();
    try { st.cat = await S.getJSON(S.url("api/apps/catalogue")); }
    catch (e) { st.cat = null; q("#acPkgList").innerHTML = ui.empty("Couldn't load the catalogue: " + e.message); return; }
    q("#acPkgCat").innerHTML = `<option value="all">All categories</option>` + st.cat.categories.map((c) => `<option value="${esc(c.key)}">${esc(c.label)} (${c.count})</option>`).join("");
    paintPkgs();
  }
  function paintPkgs() {
    const c = st.cat; if (!c || !st.el) return;
    const f = st.pkg, qq = f.q.toLowerCase();
    const inCat = c.apps.filter((a) => (f.cat === "all" || a.category === f.cat) && (!qq || (a.name + " " + a.pretty + " " + a.desc + " " + a.category_label).toLowerCase().includes(qq)));
    const n = { all: inCat.length, installed: inCat.filter((a) => a.installed).length, available: inCat.filter((a) => !a.installed).length };
    const list = inCat.filter((a) => f.flt === "all" || (f.flt === "installed") === a.installed);
    st.sub.packages = `${c.installed} installed · ${c.available} available${c.source === "builtin" ? " · the panel's own list (it can't read swizzin's install scripts here)" : ""}`;
    paintSub();
    q("#acPkgF").innerHTML = [["all", "All"], ["installed", "Installed"], ["available", "Available"]].map(([k, l]) =>
      `<button type="button" class="ac-f" data-pf="${k}" aria-pressed="${f.flt === k}"><i class="ac-dot ${k === "installed" ? "good" : k === "available" ? "info" : ""}" aria-hidden="true"></i>${l}<span class="ac-fc">${n[k]}</span></button>`).join("");
    q("#acPkgList").innerHTML = list.length ? list.map((a) => `<div class="ac-pk${a.installed ? " inst" : ""}" role="listitem">
      <div class="ac-pk-top">${iconBox("app-icon ac-ico", a.pretty, a.name, a.icon)}<div class="ac-pk-t"><b>${esc(a.pretty)}</b><span class="ac-cat cat-${esc(a.category)}">${esc(a.category_label)}</span></div>
        ${a.installed ? `<span class="badge good">Installed</span>` : `<span class="badge">Available</span>`}</div>
      <p class="ac-pk-d">${esc(a.desc || "")}</p>
      ${a.installed ? `<div class="ac-pk-row">${a.url ? `<a class="ac-link" href="${esc(a.url)}" target="_blank" rel="noopener">Open ${ico("external", 13)}</a>` : ""}${(S.apps || []).some((x) => x.name === a.name) ? `<button type="button" class="ac-link" data-manage="${esc(a.name)}">In Applications <span aria-hidden="true">›</span></button>` : `<span class="ac-fine">Part of the server's setup</span>`}</div>`
        : `<div class="ac-cmd"><code>${esc(a.command)}</code><button type="button" class="ac-ib" data-copy="${esc(a.command)}" aria-label="Copy: ${esc(a.command)}" title="Copy the command">${icon("copy", 15)}</button></div>`}
    </div>`).join("") : ui.empty(qq ? `Nothing in the catalogue matches “${f.q}”.` : "Nothing here.");
  }

  /* ============================================================ the card */
  const INFO = "Applications: every app installed for you. Status is checked every 10 seconds; CPU and memory come from the app's own systemd service (its cgroup), so they include every process it started. Starting, stopping and restarting asks first, and goes through swizzin's panel-systemctl. Downloads: Sonarr and Radarr's queues and calendars. Install apps: every app swizzin can install (swizzin leaves a /install/.<app>.lock for each); installing needs root, so it's done in a terminal on the server.";
  function cardHTML() {
    return `<div class="card-head"><div class="ch-main"><h2 id="acCtl-h"><span class="ch-ico tone-violet">${ico("sliders", 16)}</span><span class="ch-title">Application Control</span>${ui.info(INFO, "Application Control")}</h2><p class="muted ch-sub" id="acCtlSub" aria-live="off">Loading…</p></div>
        <div class="card-tools"><div class="ac-tabs" role="tablist" aria-label="Application Control">${TABS.map((t) =>
          `<button type="button" class="ac-tab" role="tab" id="acTab-${t.id}" data-tab="${t.id}" aria-controls="acP-${t.id}" aria-selected="false" tabindex="-1">${ico(t.icon, 16)}<span>${t.title}</span>${t.id === "downloads" ? `<b class="ac-count" hidden></b>` : ""}</button>`).join("")}</div></div></div>
      ${TABS.map((t) => `<div class="ac-panel" role="tabpanel" id="acP-${t.id}" aria-labelledby="acTab-${t.id}" tabindex="0" hidden>${{ applications: appsPanelHTML, downloads: dlPanelHTML, packages: pkgPanelHTML }[t.id]()}</div>`).join("")}`;
  }
  function paintSub() { const e = q("#acCtlSub"); if (e) e.textContent = st.sub[st.tab] || "Loading…"; }
  // user: picked here, so the address follows (#/dashboard/downloads)
  function setTab(tab, focus, user) {
    if (!TABS.some((t) => t.id === tab)) tab = "applications";
    const was = st.tab; st.tab = tab; store.set("apps.tab", tab);
    TABS.forEach((t) => {
      const b = q("#acTab-" + t.id), on = t.id === tab;
      b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus();
      q("#acP-" + t.id).hidden = !on;
    });
    paintSub();
    if (tab === "packages" && st.shown) loadCatalogue();
    if (tab === "applications") { if (was !== tab || !st.data) load(); } else clearTimeout(st.timer);
    if (user && P.current() === "dashboard") history.replaceState(null, "", "#/dashboard/" + tab);
  }
  let qTimer = 0;
  function build() {
    const el = document.createElement("section");
    el.className = "glass card ac-ctl"; el.id = "acCtl"; el.dataset.span = "12"; el.setAttribute("aria-labelledby", "acCtl-h");
    st.el = el;
    el.innerHTML = cardHTML();
    const tabs = q(".ac-tabs");
    tabs.addEventListener("click", (e) => { const b = e.target.closest(".ac-tab"); if (b && b.dataset.tab !== st.tab) setTab(b.dataset.tab, false, true); });
    tabs.addEventListener("keydown", (e) => {
      const ids = TABS.map((t) => t.id), i = ids.indexOf(st.tab), n = ids.length;
      const j = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
      if (j < 0) return;
      e.preventDefault(); setTab(ids[j], true, true);
    });
    el.addEventListener("click", (e) => { const b = e.target.closest("[data-tab-go]"); if (b) setTab(b.dataset.tabGo, false, true); });
    q("#acSearch").addEventListener("input", (e) => {
      clearTimeout(qTimer); qTimer = setTimeout(() => { st.q = e.target.value.trim(); st.page = 1; load(); }, 220);
    });
    q("#acFilters").addEventListener("click", (e) => { const b = e.target.closest("[data-f]"); if (!b) return; st.flt = b.dataset.f; st.page = 1; load(); });
    q("#acP-applications thead").addEventListener("click", (e) => {
      const b = e.target.closest("button.ac-sort"); if (!b) return;
      const k = b.dataset.sort;
      if (st.sort === k) st.desc = !st.desc; else { st.sort = k; st.desc = false; }
      store.set("apps.sort", st.sort); store.set("apps.desc", st.desc ? "1" : "0"); load();
    });
    q("#acFoot").addEventListener("click", (e) => { const b = e.target.closest("[data-pg]"); if (!b || b.disabled) return; st.page = +b.dataset.pg; load(); });
    q("#acFoot").addEventListener("change", (e) => { if (e.target.id === "acPer") { st.per = +e.target.value; store.set("apps.per", String(st.per)); st.page = 1; load(); } });
    const rows = q("#acRows");
    rows.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-a]"); if (!b || b.tagName === "INPUT") return;
      const tr = b.closest("tr"), name = tr && (tr.dataset.app || (tr.previousElementSibling && tr.previousElementSibling.dataset.app));
      const r = rowOf(name); if (!r) return;
      const a = b.dataset.a;
      if (a === "expand") { if (st.open.has(name)) st.open.delete(name); else st.open.add(name); paintControl(); return; }
      if (a === "reveal") { if (st.reveal.has(name)) st.reveal.delete(name); else st.reveal.add(name); paintControl(); return; }
      if (a === "copy") { copy(r.url || (r.port ? String(r.port) : r.path || ""), r.url ? "the link" : "the port"); return; }
      if (a === "start" || a === "stop" || a === "restart") act(r, a);
    });
    rows.addEventListener("change", async (e) => {
      const inp = e.target.closest('[data-a="boot"]'); if (!inp) return;
      const name = inp.closest("tr").previousElementSibling.dataset.app, r = rowOf(name), want = inp.checked;
      inp.checked = !want;                        // only flips once it really happened
      if (r && await act(r, want ? "enable" : "disable")) inp.checked = want;
    });
    // the uptime strip: what each hour was
    const HR = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric" });
    rows.addEventListener("pointermove", (e) => {
      const cell = e.target.closest(".ac-strip .uc, .ac-mini .uc"); if (!cell) { S.tip.hide(); return; }
      const r = rowOf(cell.parentElement.dataset.app); if (!r || !r.uptime) return;
      const i = +cell.dataset.h, c = r.uptime.hours[i], start = Math.floor(Date.now() / 3600000) * 3600 - (23 - i) * 3600;
      const what = !c ? "No data (the panel wasn't running)" : !c.expected ? "Stopped and disabled on purpose" : `Running ${c.up} of ${c.expected} minutes checked`;
      S.tip.show(`<div class="t-title">${esc(r.pretty)} · ${esc(HR.format(new Date(start * 1000)))}</div><div class="t-row"><span>${esc(what)}</span></div>`, e.clientX, e.clientY);
    });
    rows.addEventListener("pointerleave", () => S.tip.hide());

    const pk = q("#acP-packages");
    q("#acPkgSearch").addEventListener("input", (e) => { st.pkg.q = e.target.value.trim(); paintPkgs(); });
    q("#acPkgCat").addEventListener("change", (e) => { st.pkg.cat = e.target.value; paintPkgs(); });
    pk.addEventListener("click", (e) => {
      const f = e.target.closest("[data-pf]"); if (f) { st.pkg.flt = f.dataset.pf; paintPkgs(); return; }
      const c = e.target.closest("[data-copy]"); if (c) { copy(c.dataset.copy, "the command"); return; }
      const m = e.target.closest("[data-manage]");
      if (m) { const a = (st.cat.apps.find((x) => x.name === m.dataset.manage) || {}).pretty || m.dataset.manage;
        st.q = a; st.flt = "all"; st.page = 1; q("#acSearch").value = a; setTab("applications", false, true); q("#acSearch").focus(); }
    });

    bus.on("media", onMedia);
    bus.on("refresh", () => { if (st.shown) { st.cat = null; if (st.tab === "applications") load(); if (st.tab === "packages") loadCatalogue(); } });
    const m = bus.last("media"); if (m) onMedia(m.data);
    TABS.forEach((t) => { q("#acP-" + t.id).hidden = t.id !== st.tab; });
    return el;
  }

  S.appControl = {
    card: () => st.el || build(),
    // arg: a tab ("downloads"), or a filter of Applications ("stopped"); true when it named one
    show(arg) {
      if (!st.el) build();
      st.shown = true;
      const a = String(arg || "").split("/")[0], f = FILTERS.includes(a);
      if (f) { st.flt = a; st.page = 1; }
      const tab = a === "control" ? "applications" : f ? "applications" : TABS.some((t) => t.id === a) ? a : st.tab;
      st.tab = null;                         // draw the tab and load it, even when it's the one already open
      setTab(tab);
      return f || tab === a || a === "control";
    },
    hide() { st.shown = false; clearTimeout(st.timer); S.tip.hide(); },
    commands: () => TABS.map((t) => ({ label: `Go to Dashboard: ${t.title}`, hint: t.hint, run() { S.go("dashboard", { arg: t.id }); } })).concat([
      { label: "Show stopped apps", hint: "Dashboard · Applications", run() { S.go("dashboard", { arg: "stopped" }); } },
      { label: "Show apps with updates", hint: "Dashboard · Applications", run() { S.go("dashboard", { arg: "updates" }); } },
      { label: "Install an app", hint: "Dashboard · Install apps", run() { S.go("dashboard", { arg: "packages" }); } },
    ]).concat(appCommands()),
  };
})();
